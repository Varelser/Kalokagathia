/**
 * Ocean live supply registry (OCEAN stage 2).
 *
 * The scene's frame loop regenerates the ocean field on
 * the supply cadence and registers the packed texture
 * data here (the flow-field supply's registry shape,
 * lib/mapSourceSupply.ts); the velocity passes read the
 * texture back through getOceanTexture, which returns
 * null unless the ocean stands — so the disabled path is
 * the exact legacy path. The display mesh reads the same
 * registered heights, so what is shown is what the
 * particles feel.
 */

import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { oceanActive, resolveOceanParams } from './gpgpuOcean';
import { getPyroGridSupport } from './pyroGridSupport';

let oceanTexture: THREE.DataTexture | null = null;
let displayHeights: Float32Array | null = null;
let displaySize = 0;
// S2-8: bumped on every registration so the display mesh
// can skip its per-frame copy on the frames where the
// supply did not regenerate (the supply runs on a
// cadence; the mesh renders every frame).
let supplyVersion = 0;

/** Register one regenerated field (packed RGBA data from
 *  buildOceanTextureData plus the raw heights for the
 *  display). Reuses the texture while the size holds. */
export function registerOceanSupply(data: Float32Array, heights: Float32Array, size: number): void {
  displayHeights = heights;
  displaySize = size;
  supplyVersion += 1;
  if (oceanTexture && oceanTexture.image.width === size && oceanTexture.image.height === size) {
    (oceanTexture.image.data as Float32Array).set(data);
    oceanTexture.needsUpdate = true;
    return;
  }
  if (oceanTexture) oceanTexture.dispose();
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
  // S2-6: float linear filtering is not universal. The GPU
  // diagnostics (the pyro grid's support probe) decide: only
  // when they have landed AND report the capability absent
  // does the supply fall back to nearest sampling. While the
  // diagnostics are undecided the legacy linear path stands.
  const floatLinearAbsent = (() => {
    const s = getPyroGridSupport();
    return s.status === 'ready' && !s.floatLinearFiltering;
  })();
  tex.minFilter = floatLinearAbsent ? THREE.NearestFilter : THREE.LinearFilter;
  tex.magFilter = floatLinearAbsent ? THREE.NearestFilter : THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  oceanTexture = tex;
}

/** Drop the supply (the ocean was switched off). */
export function clearOceanSupply(): void {
  displayHeights = null;
  displaySize = 0;
  if (oceanTexture) {
    oceanTexture.dispose();
    oceanTexture = null;
  }
}

/** The velocity pass's texture: null unless the ocean
 *  stands AND a field has been registered. */
export function getOceanTexture(config: Pick<ParticleConfig, 'gpgpuOceanEnabled'>): THREE.Texture | null {
  if (!oceanActive(config)) return null;
  return oceanTexture;
}

/** The display's view of the current field. */
export function getOceanDisplayField(
  config: Pick<ParticleConfig, 'gpgpuOceanEnabled' | 'gpgpuOceanWindSpeed' | 'gpgpuOceanWindDirection' | 'gpgpuOceanWaveHeight' | 'gpgpuOceanGridSize' | 'gpgpuOceanExtent' | 'gpgpuSeed'>,
): { heights: Float32Array; size: number; extent: number; version: number } | null {
  if (!oceanActive(config) || !displayHeights || displaySize === 0) return null;
  return { heights: displayHeights, size: displaySize, extent: resolveOceanParams(config).extent, version: supplyVersion };
}
