/**
 * Per-particle layer materials as draw textures
 * (mask evaluation unit 3, raster path).
 *
 * The PT path packs the evaluated materials into its own
 * texture in cloud order; the points draw instead samples
 * by the particle's texel in the global particle layout
 * (the same layout as the position / attribute textures),
 * so this module packs the SAME 6-float records into two
 * RGBA float arrays in texel order: A = baseColor rgb +
 * metallic, B = roughness + envIntensity + unused + unused.
 * Texel i holds particle i; particles past the texture's
 * capacity are dropped by the caller (the draw's texSize
 * always covers the active count in practice).
 *
 * Pure data layout — the THREE.DataTexture objects are
 * built by the caller.
 */

export interface PackedLayerMaterialTextures {
  a: Float32Array;
  b: Float32Array;
  texSize: number;
}

/** Pack the 6-float-per-particle records (the layout of
 *  computeParticleLayerMaterials) into texel-order RGBA
 *  arrays of texSize x texSize. Returns null when there is
 *  nothing to pack. */
import { buildPbrParticleGrid, pbrParticlesFromDiagPositions } from './gpgpuPbrRender';
import {
  pbrExportAgesFromPositions,
  pbrExportParticleRadius,
  pbrExportSpeedsFromVelocities,
  requestPbrExportParticleData,
  type PbrExportConfig,
} from './gpgpuPbrExport';
import type { MaterialLayerDef } from './gpgpuMaterialLayers';
import type { PbrMaterialParams } from './gpgpuPbrMaterial';
import { computeParticleLayerMaterials } from './gpgpuMaterialLayerMasks';

export function packLayerMaterialTextures(
  mats: Float32Array,
  particleCount: number,
  texSize: number,
): PackedLayerMaterialTextures | null {
  if (particleCount <= 0 || texSize <= 0) return null;
  const cap = texSize * texSize;
  const n = Math.min(particleCount, cap, Math.floor(mats.length / 6));
  if (n <= 0) return null;
  const a = new Float32Array(cap * 4);
  const b = new Float32Array(cap * 4);
  for (let i = 0; i < n; i++) {
    const src = i * 6;
    const dst = i * 4;
    a[dst] = mats[src];
    a[dst + 1] = mats[src + 1];
    a[dst + 2] = mats[src + 2];
    a[dst + 3] = mats[src + 3];
    b[dst] = mats[src + 4];
    b[dst + 1] = mats[src + 5];
    b[dst + 2] = 0;
    b[dst + 3] = 0;
  }
  return { a, b, texSize };
}

/**
 * Full build for the raster path (mask unit 3): ask the
 * export bridge for the diag snapshot, rebuild the same
 * particle grid the PT path uses, evaluate the layer
 * materials on the CPU core and pack them. Null when the
 * snapshot is unavailable (WebGL engine route), the cloud
 * is empty, or no layer carries an evaluated mask. Kept
 * out of the scene component on purpose: the scene must
 * not import the PT renderer (stock invariance), so the
 * grid building lives here.
 */
export async function buildLayerMaterialTexturesFromSnapshot(
  config: PbrExportConfig,
  base: PbrMaterialParams,
  layers: MaterialLayerDef[],
  texSize: number,
): Promise<{ a: Float32Array; b: Float32Array; texSize: number } | null> {
  const data = await requestPbrExportParticleData(4000);
  if (!data) return null;
  const centers = pbrParticlesFromDiagPositions(data.positions);
  const count = Math.floor(centers.length / 3);
  if (count <= 0) return null;
  const grid = buildPbrParticleGrid(centers, pbrExportParticleRadius(config), {
    speeds: data.velocities ? pbrExportSpeedsFromVelocities(data.velocities) : undefined,
    ages: pbrExportAgesFromPositions(data.positions),
  });
  const mats = computeParticleLayerMaterials(base, layers, grid);
  if (!mats) return null;
  return packLayerMaterialTextures(mats, count, texSize);
}
