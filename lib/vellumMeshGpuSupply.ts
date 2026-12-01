/**
 * Vellum mesh topology — GPU supply (cloth unit stage 2:
 * CLOTH-GPU, the follow-up to CLOTH-S1).
 *
 * CLOTH-S1 (lib/vellumMeshTopology.ts) turned an arbitrary
 * mesh into a CONNECTION TABLE and proved it on a CPU mirror,
 * but the GPU XPBD projection still read grid adjacency. This
 * module is the supply that closes the gap:
 *
 *   - the mesh source is the shared morph OBJ text
 *     (gpgpuMorphObjSource — the same document the morph
 *     target and the OBJ mesh display read), parsed through
 *     buildObjMeshGeometryData and scaled so the mesh's
 *     bounding-sphere diameter equals the sheet span
 *     (bounceRadius × VELLUM_SHEET_SPAN);
 *   - the bake: pool texels in vertex order hold the mesh's
 *     world positions (the rest texture is the bake, exactly
 *     like the grid modes); texels past the vertex count are
 *     dormant — baked coincident with vertex 0 and pinned
 *     (inverse mass 0, no links), the strip mode's trick;
 *   - the link texture: one texel per link, (a, b, rest,
 *     bend), row-major over a fixed 1024-wide layout;
 *   - the adjacency texture: per pool texel, up to
 *     VELLUM_MESH_MAX_DEGREE slots of (linkIndex + 1,
 *     endpointFlag) — endpointFlag 0 = this texel is the
 *     link's a side, 1 = the b side; 0 in the first channel
 *     marks an empty slot. The texture mirrors the pool
 *     layout: width = texSize × maxDegree, height = texSize,
 *     texel (x + slot × texSize, y) is particle (x, y)'s
 *     slot;
 *   - the inverse-mass texture: pool-shaped, .r = w (0 for
 *     pinned and dormant texels).
 *
 * Everything is a pure function of (config, texSize) so the
 * runtime bake and the scene's pass supply — built in two
 * different components — cannot drift apart (the morph bake
 * precedent). A mesh that does not fit (no OBJ, unparseable,
 * topology out of scope, more vertices than the pool, a
 * vertex degree beyond the slot cap) resolves to null and
 * BOTH sides fall back to the grid bake / grid solve
 * verbatim: the supply never truncates silently.
 *
 * Scope of this stage: the mesh solve replaces the XPBD
 * distance-link solve only. Tear, glue, volume and the
 * stitch sweep stay grid-mode features (the mesh passes do
 * not read the state texture, and the runner skips the
 * stitch sweep while the mesh supply stands); the legacy
 * (non-XPBD) solver keeps the grid projection — its table
 * form is a later follow-up, as CLOTH-S1 recorded.
 */
import type { ParticleConfig } from '../types';
import { buildObjMeshGeometryData } from './objMesh';
import {
  buildVellumMeshTopology,
  type VellumMeshLink,
  type VellumMeshTopologyResult,
} from './vellumMeshTopology';
import { VELLUM_SHEET_SPAN } from './gpgpuVellum';
import { createSeededRng } from './seededRng';
import {
  xpbdAlphaTilde,
  xpbdDeltaLambda,
  XPBD_JACOBI_RELAXATION,
} from './xpbdConstraints';

/** Link texture layout width (texels per row). */
export const VELLUM_MESH_LINK_TEX_WIDTH = 1024;
/** Adjacency slots per particle (structural + bend degree). */
export const VELLUM_MESH_MAX_DEGREE = 24;

export interface VellumMeshGpuSupply {
  vertexCount: number;
  linkCount: number;
  links: readonly VellumMeshLink[];
  /** Face indices of the source mesh (cloth stage 2: the
   *  fracture surface's vertex normals read them). */
  indices: Uint32Array;
  /** Pool-length inverse masses (texel order). */
  invMass: Float32Array;
  /** Bake arrays (pool layout, RGBA per texel). */
  posData: Float32Array;
  velData: Float32Array;
  /** Link texture payload: (a, b, rest, bend) per link. */
  linkData: Float32Array;
  linkTexWidth: number;
  linkTexHeight: number;
  /** Adjacency payload: (linkIndex + 1, endpointFlag, 0, 0). */
  adjData: Float32Array;
  adjTexWidth: number;
  adjTexHeight: number;
  /** Inverse-mass texture payload (pool layout, .r = w). */
  invMassData: Float32Array;
  maxDegree: number;
}

/** Signature over every input of buildVellumMeshGpuSupply
 *  (FNV-1a over the OBJ text), for change detection by the
 *  owners that cache the built supply. '' while not live. */
export function vellumMeshSupplySignature(config: ParticleConfig, texSize: number): string {
  if (!vellumMeshTopologyLive(config)) return '';
  const text = config.gpgpuMorphObjSource ?? '';
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return [
    texSize, config.gpgpuBounceRadius, config.gpgpuSeed, config.gpgpuAgeMax,
    config.gpgpuVellumPin, text.length, (h >>> 0).toString(36),
  ].join('|');
}

/** The gate: mesh topology is live only while Vellum is on,
 *  the solver is XPBD and the topology source is 'mesh'. */
export function vellumMeshTopologyLive(config: ParticleConfig): boolean {
  return !!config.gpgpuVellumEnabled
    && config.gpgpuVellumSolverMode === 'xpbd'
    && config.gpgpuVellumTopologySource === 'mesh';
}

/**
 * Pin mask over the mesh's normalised positions from the
 * panel's Pin mode. A mesh has no grid top edge, so the
 * modes translate geometrically: 'top' / 'topCorners' pin
 * the top rim (vertices at the maximum y, within epsilon);
 * 'corners' pins up to four top-rim vertices nearest the
 * rim's (x, z) extreme corners; 'none' pins nothing.
 * Mask-based pinning (the attribute discipline CLOTH-S1's
 * topology builder accepts) is the general form and stays
 * available to the builder; this is the panel translation.
 */
export function buildVellumMeshPinMask(
  positions: Float32Array,
  pinMode: ParticleConfig['gpgpuVellumPin'],
): Float32Array | null {
  const count = Math.floor(positions.length / 3);
  if (pinMode === 'none' || count === 0) return null;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) maxY = Math.max(maxY, positions[i * 3 + 1]);
  const rim: number[] = [];
  for (let i = 0; i < count; i++) {
    if (positions[i * 3 + 1] >= maxY - 1e-6) rim.push(i);
  }
  const mask = new Float32Array(count);
  if (pinMode === 'top' || pinMode === 'topCorners') {
    for (const i of rim) mask[i] = 1;
    return mask;
  }
  // corners: the rim vertices nearest each (x, z) extreme.
  let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
  for (const i of rim) {
    minX = Math.min(minX, positions[i * 3]);
    maxX = Math.max(maxX, positions[i * 3]);
    minZ = Math.min(minZ, positions[i * 3 + 2]);
    maxZ = Math.max(maxZ, positions[i * 3 + 2]);
  }
  const targets: Array<[number, number]> = [[minX, minZ], [minX, maxZ], [maxX, minZ], [maxX, maxZ]];
  for (const [tx, tz] of targets) {
    let best = -1; let bestD = Infinity;
    for (const i of rim) {
      const d = Math.hypot(positions[i * 3] - tx, positions[i * 3 + 2] - tz);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) mask[best] = 1;
  }
  return mask;
}

/** World positions for the mesh: normalised (bounding-sphere
 *  radius 1) scaled so the diameter matches the sheet span. */
export function vellumMeshWorldPositions(
  normalized: Float32Array,
  bounceRadius: number,
): Float32Array {
  const scale = bounceRadius * VELLUM_SHEET_SPAN * 0.5;
  const out = new Float32Array(normalized.length);
  for (let i = 0; i < normalized.length; i++) out[i] = normalized[i] * scale;
  return out;
}

/**
 * Build the full GPU supply, or null when the mesh path is
 * not live / does not fit (the caller falls back to grid).
 */
export function buildVellumMeshGpuSupply(
  config: ParticleConfig,
  texSize: number,
): VellumMeshGpuSupply | null {
  if (!vellumMeshTopologyLive(config)) return null;
  const objText = config.gpgpuMorphObjSource ?? '';
  if (!objText) return null;
  const geometry = buildObjMeshGeometryData(objText);
  if (!geometry) return null;
  const poolCount = texSize * texSize;
  if (geometry.vertexCount > poolCount) return null;
  const world = vellumMeshWorldPositions(geometry.positions, config.gpgpuBounceRadius);
  const pinMask = buildVellumMeshPinMask(geometry.positions, config.gpgpuVellumPin);
  const topo: VellumMeshTopologyResult = buildVellumMeshTopology({
    positions: world,
    indices: geometry.indices,
    pinMask,
  });
  if (!topo.ok) return null;
  const { links, vertexCount } = topo;

  // Adjacency with the degree cap (never truncated: a vertex
  // past the cap rejects the whole supply).
  const degree = new Int32Array(vertexCount);
  for (const l of links) { degree[l.a]++; degree[l.b]++; }
  let maxDegree = 0;
  for (let i = 0; i < vertexCount; i++) maxDegree = Math.max(maxDegree, degree[i]);
  if (maxDegree > VELLUM_MESH_MAX_DEGREE) return null;

  // Bake: vertex order; dormant texels coincident with
  // vertex 0. Age draws run over every pool texel in index
  // order, exactly like the grid bake.
  const posData = new Float32Array(poolCount * 4);
  const velData = new Float32Array(poolCount * 4);
  const random = createSeededRng(config.gpgpuSeed);
  const ageMax = config.gpgpuAgeMax;
  for (let i = 0; i < poolCount; i++) {
    const src = i < vertexCount ? i : 0;
    posData[i * 4] = world[src * 3];
    posData[i * 4 + 1] = world[src * 3 + 1];
    posData[i * 4 + 2] = world[src * 3 + 2];
    posData[i * 4 + 3] = random() * ageMax;
  }

  // Inverse masses over the pool: topology values for live
  // vertices, 0 for dormant texels.
  const invMass = new Float32Array(poolCount);
  invMass.set(topo.invMass);
  const invMassData = new Float32Array(poolCount * 4);
  for (let i = 0; i < poolCount; i++) invMassData[i * 4] = invMass[i];

  // Link texture payload.
  const linkTexWidth = VELLUM_MESH_LINK_TEX_WIDTH;
  const linkTexHeight = Math.max(1, Math.ceil(links.length / linkTexWidth));
  const linkData = new Float32Array(linkTexWidth * linkTexHeight * 4);
  for (let li = 0; li < links.length; li++) {
    linkData[li * 4] = links[li].a;
    linkData[li * 4 + 1] = links[li].b;
    linkData[li * 4 + 2] = links[li].rest;
    linkData[li * 4 + 3] = links[li].bend;
  }

  // Adjacency payload (pool-mirroring layout).
  const adjTexWidth = texSize * VELLUM_MESH_MAX_DEGREE;
  const adjTexHeight = texSize;
  const adjData = new Float32Array(adjTexWidth * adjTexHeight * 4);
  const slotCursor = new Int32Array(vertexCount);
  const writeSlot = (vertex: number, linkIndex: number, endpoint: 0 | 1) => {
    const slot = slotCursor[vertex]++;
    const x = (vertex % texSize) + slot * texSize;
    const y = Math.floor(vertex / texSize);
    const o = (y * adjTexWidth + x) * 4;
    adjData[o] = linkIndex + 1;
    adjData[o + 1] = endpoint;
  };
  for (let li = 0; li < links.length; li++) {
    writeSlot(links[li].a, li, 0);
    writeSlot(links[li].b, li, 1);
  }

  return {
    vertexCount,
    linkCount: links.length,
    links,
    indices: geometry.indices,
    invMass,
    posData,
    velData,
    linkData,
    linkTexWidth,
    linkTexHeight,
    adjData,
    adjTexWidth,
    adjTexHeight,
    invMassData,
    maxDegree,
  };
}

// ---------------------------------------------------------------------------
// CPU twins of the mesh GPU passes (the pass semantics over
// plain arrays — the verification route the unit tests pin,
// and the exact formulas the GLSL carries).
// ---------------------------------------------------------------------------

/** λ pass twin: Δλ per link from the position snapshot. */
export function simulateVellumMeshLambdaPass(args: {
  links: readonly VellumMeshLink[];
  invMass: ArrayLike<number>;
  /** xyz per particle (pool layout; only link endpoints read). */
  pos: ArrayLike<number>;
  compliance: number;
  bendCompliance: number;
  dtSub: number;
}): Float32Array {
  const aT = xpbdAlphaTilde(args.compliance, args.dtSub);
  const aTB = xpbdAlphaTilde(args.bendCompliance, args.dtSub);
  const out = new Float32Array(args.links.length);
  for (let li = 0; li < args.links.length; li++) {
    const { a, b, rest, bend } = args.links[li];
    const dx = args.pos[b * 3] - args.pos[a * 3];
    const dy = args.pos[b * 3 + 1] - args.pos[a * 3 + 1];
    const dz = args.pos[b * 3 + 2] - args.pos[a * 3 + 2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-6 || rest < 1e-6) continue;
    const denom = args.invMass[a] + args.invMass[b];
    if (denom <= 0) continue;
    out[li] = xpbdDeltaLambda(dist - rest, 0, bend ? aTB : aT, denom);
  }
  return out;
}

/** Apply pass twin: Jacobi corrections + relaxation + the
 *  pin fix (w = 0 texels snap back to their rest position). */
export function simulateVellumMeshApplyPass(args: {
  links: readonly VellumMeshLink[];
  invMass: ArrayLike<number>;
  pos: ArrayLike<number>;
  rest: ArrayLike<number>;
  deltaLambda: ArrayLike<number>;
  relaxation?: number;
}): Float32Array {
  const relax = args.relaxation ?? XPBD_JACOBI_RELAXATION;
  const n = Math.floor(args.pos.length / 3);
  const corr = new Float32Array(n * 3);
  for (let li = 0; li < args.links.length; li++) {
    const dl = args.deltaLambda[li];
    if (dl === 0) continue;
    const { a, b, rest } = args.links[li];
    const dx = args.pos[b * 3] - args.pos[a * 3];
    const dy = args.pos[b * 3 + 1] - args.pos[a * 3 + 1];
    const dz = args.pos[b * 3 + 2] - args.pos[a * 3 + 2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-6 || rest < 1e-6) continue;
    const ux = dx / dist; const uy = dy / dist; const uz = dz / dist;
    corr[a * 3] -= dl * args.invMass[a] * ux;
    corr[a * 3 + 1] -= dl * args.invMass[a] * uy;
    corr[a * 3 + 2] -= dl * args.invMass[a] * uz;
    corr[b * 3] += dl * args.invMass[b] * ux;
    corr[b * 3 + 1] += dl * args.invMass[b] * uy;
    corr[b * 3 + 2] += dl * args.invMass[b] * uz;
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    if (args.invMass[i] === 0) {
      out[i * 3] = args.rest[i * 3];
      out[i * 3 + 1] = args.rest[i * 3 + 1];
      out[i * 3 + 2] = args.rest[i * 3 + 2];
    } else {
      out[i * 3] = args.pos[i * 3] + corr[i * 3] * relax;
      out[i * 3 + 1] = args.pos[i * 3 + 1] + corr[i * 3 + 1] * relax;
      out[i * 3 + 2] = args.pos[i * 3 + 2] + corr[i * 3 + 2] * relax;
    }
  }
  return out;
}
