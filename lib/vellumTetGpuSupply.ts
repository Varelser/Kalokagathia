/**
 * Vellum tet volume — GPU supply (CONSTITUTIVE stage 2).
 *
 * Stage 1 (lib/vellumTetTopology.ts / vellumTetConstraints.ts)
 * built the tetrahedral split of a particle block, the XPBD
 * volume constraint with viscoelastic rest-volume relaxation,
 * and the GPU payload (buildVellumTetSupply). This module is
 * the supply that connects that payload to the live solver,
 * in the mesh supply's discipline (lib/vellumMeshGpuSupply.ts):
 *
 *   - the grid decision lives at the bake: the block is as
 *     close to cubic as the pool allows — n = floor(cbrt(
 *     texSize^2)) per side — and spans the sheet span
 *     (bounceRadius x VELLUM_SHEET_SPAN), centred on the
 *     origin;
 *   - the bake: pool texels in vertex order hold the grid
 *     positions (the rest texture is the bake, exactly like
 *     the grid modes); texels past the vertex count are
 *     dormant — baked coincident with vertex 0, inverse
 *     mass 0;
 *   - the tet texture: one texel per tet, (a, b, c, d),
 *     row-major over a fixed 1024-wide layout; the rest
 *     texture shares the layout (.r = rest volume);
 *   - the adjacency texture: per pool texel, up to
 *     maxDegree slots of (tetIndex + 1, corner) in the
 *     pool-mirroring layout (width = texSize x maxDegree);
 *   - the inverse-mass texture: pool-shaped, .r = 1 for
 *     live vertices, 0 for dormant texels. The tet stage
 *     has no pin modes — the volume constraint does not
 *     depend on them.
 *
 * Everything is a pure function of (config, texSize) so the
 * runtime bake and the scene's pass supply cannot drift
 * apart. The tet supply takes precedence over the mesh
 * supply when both stand (the explicit tet toggle wins);
 * when it does not stand, both sides fall back verbatim.
 */
import type { ParticleConfig } from '../types';
import { VELLUM_SHEET_SPAN } from './gpgpuVellum';
import { createSeededRng } from './seededRng';
import { buildVellumTetTopology, type VellumTetTopology } from './vellumTetTopology';
import { buildVellumTetSupply } from './vellumTetConstraints';

/** Tet texture layout width (texels per row). */
export const VELLUM_TET_TEX_WIDTH = 1024;

/** Widest adjacency texture the supply will build. The
 *  adjacency layout is texSize * maxDegree texels wide;
 *  past the WebGL2 texture-size ceiling a DataTexture of
 *  that width is incomplete and samples as garbage, so
 *  the supply refuses to stand instead (S2-10). */
export const VELLUM_TET_ADJ_TEX_MAX_WIDTH = 16384;

/** The adjacency texture width for a pool size and a
 *  maximum tet degree, or null when it would exceed
 *  VELLUM_TET_ADJ_TEX_MAX_WIDTH. */
export function vellumTetAdjTexWidth(texSize: number, maxDegree: number): number | null {
  const width = Math.max(0, Math.floor(texSize)) * Math.max(0, Math.floor(maxDegree));
  return width <= VELLUM_TET_ADJ_TEX_MAX_WIDTH ? width : null;
}

/** The bake-stage grid decision: the largest cubic grid
 *  whose vertex count fits the pool. */
export function resolveVellumTetGrid(texSize: number): { nx: number; ny: number; nz: number; vertexCount: number } {
  const pool = Math.max(1, Math.floor(texSize) * Math.floor(texSize));
  let n = Math.max(2, Math.floor(Math.cbrt(pool)));
  while ((n + 1) * (n + 1) * (n + 1) <= pool) n += 1;
  while (n * n * n > pool) n -= 1;
  return { nx: n, ny: n, nz: n, vertexCount: n * n * n };
}

export function vellumTetLive(config: ParticleConfig): boolean {
  return !!config.gpgpuVellumEnabled
    && config.gpgpuVellumSolverMode === 'xpbd'
    && !!config.gpgpuVellumTetEnabled;
}

export function vellumTetSupplySignature(config: ParticleConfig, texSize: number): string {
  if (!vellumTetLive(config)) return '';
  return [
    texSize, config.gpgpuBounceRadius, config.gpgpuSeed, config.gpgpuAgeMax,
  ].join('|');
}

export interface VellumTetGpuSupply {
  topology: VellumTetTopology;
  vertexCount: number;
  tetCount: number;
  maxDegree: number;
  posData: Float32Array;
  velData: Float32Array;
  invMassData: Float32Array;
  tetData: Float32Array;
  tetTexWidth: number;
  tetTexHeight: number;
  restData: Float32Array;
  adjData: Float32Array;
  adjTexWidth: number;
  adjTexHeight: number;
}

// S2-15: failure latch. The supply is a pure function of
// (config, texSize) and its signature is the scene-side
// rebuild key, so a build that failed for one signature
// fails identically until the inputs actually change.
// Failed signatures are latched (rotating, 8 entries) and
// the builder returns null at once instead of re-running
// the failing build on every frame.
const FAILED_SUPPLY_SIGNATURE_LIMIT = 8;
const failedSupplySignatures: string[] = [];

function noteFailedSupplySignature(signature: string): void {
  if (!signature || failedSupplySignatures.includes(signature)) return;
  failedSupplySignatures.push(signature);
  while (failedSupplySignatures.length > FAILED_SUPPLY_SIGNATURE_LIMIT) {
    failedSupplySignatures.shift();
  }
}

export function buildVellumTetGpuSupply(
  config: ParticleConfig,
  texSize: number,
): VellumTetGpuSupply | null {
  const signature = vellumTetSupplySignature(config, texSize);
  if (signature && failedSupplySignatures.includes(signature)) return null;
  let supply: VellumTetGpuSupply | null;
  try {
    supply = buildVellumTetGpuSupplyInner(config, texSize);
  } catch {
    noteFailedSupplySignature(signature);
    return null;
  }
  if (!supply) noteFailedSupplySignature(signature);
  return supply;
}

function buildVellumTetGpuSupplyInner(
  config: ParticleConfig,
  texSize: number,
): VellumTetGpuSupply | null {
  if (!vellumTetLive(config)) return null;
  const grid = resolveVellumTetGrid(texSize);
  const span = config.gpgpuBounceRadius * VELLUM_SHEET_SPAN;
  const spacing = span / Math.max(1, grid.nx - 1);
  const topology = buildVellumTetTopology({ nx: grid.nx, ny: grid.ny, nz: grid.nz, spacing });
  if (!topology) return null;
  const payload = buildVellumTetSupply(topology);
  const poolCount = texSize * texSize;
  const { vertexCount } = topology;

  // Bake: vertex order, centred on the origin; dormant
  // texels coincident with vertex 0; seeded age draws over
  // every pool texel in index order (the mesh bake's rule).
  const posData = new Float32Array(poolCount * 4);
  const velData = new Float32Array(poolCount * 4);
  const random = createSeededRng(config.gpgpuSeed);
  const ageMax = config.gpgpuAgeMax;
  const half = span / 2;
  for (let i = 0; i < poolCount; i++) {
    const src = i < vertexCount ? i : 0;
    posData[i * 4] = topology.positions[src * 3] - half;
    posData[i * 4 + 1] = topology.positions[src * 3 + 1] - half;
    posData[i * 4 + 2] = topology.positions[src * 3 + 2] - half;
    posData[i * 4 + 3] = random() * ageMax;
  }

  // Inverse masses over the pool.
  const invMassData = new Float32Array(poolCount * 4);
  for (let i = 0; i < vertexCount; i++) invMassData[i * 4] = 1;

  // Tet texture payload (tet-space layout).
  const tetTexWidth = VELLUM_TET_TEX_WIDTH;
  const tetTexHeight = Math.max(1, Math.ceil(topology.tetCount / tetTexWidth));
  const tetData = new Float32Array(tetTexWidth * tetTexHeight * 4);
  tetData.set(payload.tetData);
  const restData = new Float32Array(tetTexWidth * tetTexHeight * 4);
  for (let t = 0; t < topology.tetCount; t++) restData[t * 4] = payload.restData[t];

  // Adjacency payload (pool-mirroring layout): the stage-1
  // payload packs slots per vertex; repack into the mesh
  // apply pass's addressing (x + slot x texSize, y).
  const maxDegree = payload.maxDegree;
  const adjTexWidth = vellumTetAdjTexWidth(texSize, maxDegree);
  if (adjTexWidth === null) return null;
  const adjTexHeight = texSize;
  const adjData = new Float32Array(adjTexWidth * adjTexHeight * 4);
  for (let v = 0; v < vertexCount; v++) {
    const x = v % texSize;
    const y = Math.floor(v / texSize);
    for (let s = 0; s < maxDegree; s++) {
      const srcO = (v * maxDegree + s) * 4;
      const tetPlus1 = payload.adjData[srcO];
      if (tetPlus1 < 0.5) continue;
      const o = (y * adjTexWidth + (x + s * texSize)) * 4;
      adjData[o] = tetPlus1;
      adjData[o + 1] = payload.adjData[srcO + 1];
    }
  }

  return {
    topology,
    vertexCount,
    tetCount: topology.tetCount,
    maxDegree,
    posData,
    velData,
    invMassData,
    tetData,
    tetTexWidth,
    tetTexHeight,
    restData,
    adjData,
    adjTexWidth,
    adjTexHeight,
  };
}
