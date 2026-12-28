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
// U4-6 unit 1 (F12 guide field): the guide supply —
// the packed guide texture data (water velocity +
// height, from packOceanGuideTextureData) registered
// alongside the stage-2 supply, read back by the
// FLIP 3D guide pass through getOceanGuideTexture.
// Registered and cleared with the supply, so a stale
// guide can never outlive the sea it came from.
let guideTexture: THREE.DataTexture | null = null;
let displayHeights: Float32Array | null = null;
let displaySize = 0;
// U4-6 unit 2 ((B) modifier stage): while a modifier
// supply is registered, the display's displacement
// (per-texel horizontal displacement, before the chop
// multiplier) rides alongside the heights so the mesh
// shows the same displaced surface the particles
// sample. A plain supply clears it.
let displayDispX: Float32Array | null = null;
let displayDispZ: Float32Array | null = null;
let displayChop = 0;
// S2-8: bumped on every registration so the display mesh
// can skip its per-frame copy on the frames where the
// supply did not regenerate (the supply runs on a
// cadence; the mesh renders every frame).
let supplyVersion = 0;

/** Register one regenerated field (packed RGBA data from
 *  buildOceanTextureData plus the raw heights for the
 *  display). Reuses the texture while the size holds.
 *  A modifier supply also passes its displacement; a
 *  registration without one clears any displacement a
 *  previous supply registered. */
export function registerOceanSupply(
  data: Float32Array,
  heights: Float32Array,
  size: number,
  modifier?: { dispX: Float32Array; dispZ: Float32Array; chop: number },
): void {
  displayHeights = heights;
  displaySize = size;
  displayDispX = modifier ? modifier.dispX : null;
  displayDispZ = modifier ? modifier.dispZ : null;
  displayChop = modifier ? modifier.chop : 0;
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

/** Register one regenerated guide field (packed RGBA
 *  data from packOceanGuideTextureData). Reuses the
 *  texture while the size holds, like the supply. */
export function registerOceanGuideSupply(data: Float32Array, size: number): void {
  if (guideTexture && guideTexture.image.width === size && guideTexture.image.height === size) {
    (guideTexture.image.data as Float32Array).set(data);
    guideTexture.needsUpdate = true;
    return;
  }
  if (guideTexture) guideTexture.dispose();
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
  // Same float-linear discipline as the stage-2
  // supply (S2-6): nearest sampling when the GPU
  // diagnostics have landed and report the capability
  // absent; the legacy linear path while undecided.
  const floatLinearAbsent = (() => {
    const s = getPyroGridSupport();
    return s.status === 'ready' && !s.floatLinearFiltering;
  })();
  tex.minFilter = floatLinearAbsent ? THREE.NearestFilter : THREE.LinearFilter;
  tex.magFilter = floatLinearAbsent ? THREE.NearestFilter : THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  guideTexture = tex;
}

/** The FLIP 3D guide pass's texture: null unless the
 *  ocean stands AND a guide field has been
 *  registered — so the guide's disabled path is the
 *  exact legacy path (the runner draws nothing). */
export function getOceanGuideTexture(
  config: Pick<ParticleConfig, 'gpgpuOceanEnabled'>,
): THREE.Texture | null {
  if (!oceanActive(config)) return null;
  return guideTexture;
}

/** Drop the supply (the ocean was switched off). */
export function clearOceanSupply(): void {
  displayHeights = null;
  displaySize = 0;
  displayDispX = null;
  displayDispZ = null;
  displayChop = 0;
  if (oceanTexture) {
    oceanTexture.dispose();
    oceanTexture = null;
  }
  if (guideTexture) {
    guideTexture.dispose();
    guideTexture = null;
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
): {
  heights: Float32Array; size: number; extent: number; version: number;
  dispX: Float32Array | null; dispZ: Float32Array | null; chop: number;
} | null {
  if (!oceanActive(config) || !displayHeights || displaySize === 0) return null;
  return {
    heights: displayHeights, size: displaySize, extent: resolveOceanParams(config).extent, version: supplyVersion,
    dispX: displayDispX, dispZ: displayDispZ, chop: displayChop,
  };
}
