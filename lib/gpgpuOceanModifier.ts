import type { ParticleConfig } from '../types';
import {
  createFft2dScratch, fft2dInverse, type Fft2dScratch,
} from './gpgpuFft';
import {
  oceanActive, oceanEvolvedSpectrumAt, oceanHeightFieldAt, sampleOceanHeight,
  sampleOceanSlopeAtCell, OCEAN_DRIFT_FACTOR, type OceanSpectrum,
} from './gpgpuOcean';

/**
 * Ocean modifier stage (U4-6 unit 2, (B)): the sea
 * surface authored as one modifier over the landed
 * ocean source (lib/gpgpuOcean.ts).
 *
 * The modifier is a single toggleable authored stage —
 * not a layer stack: it never rewrites the source
 * field; it reads the source's evolved spectrum and
 * adds a horizontal displacement (choppiness, the
 * Tessendorf form D = IFFT{ -i * k̂ * ĥ(k, t) }) on top.
 * The displaced surface is what both consumers see:
 *
 *   - the display mesh moves its vertices to the
 *     displaced positions (x + chop * Dx, h, z + chop * Dz)
 *     — the supply registry carries the displacement
 *     alongside the heights (lib/gpgpuOceanSupply.ts);
 *   - the particle supply packs, per texel, the height
 *     of the displaced surface pulled back to the
 *     undisplaced grid (first-order inverse map: the
 *     height stored at world point q is h(q - chop*D(q))),
 *     so the velocity pass's existing sampling reads the
 *     displaced sea without a shader change.
 *
 * The two views are built from the same displacement
 * field; their residual difference (the half-cell
 * offset between display vertices and value texels,
 * plus the pull-back's first-order error) is the
 * quantity the A/B agreement verification measures —
 * that verification stage runs on unit 1's landed form
 * (determination U4-6 point 10; deferred in this unit).
 *
 * Foam is a value only (determination point 9): the
 * displacement Jacobian's compression is exposed as a
 * foam value field plus a sampling mouth. No input
 * shape toward U4-5 is decided here.
 *
 * Time follows the product clock, scaled by the
 * modifier's own time multiplier: the field the
 * modifier reads is evaluated at time * timeScale, so
 * heights and displacement always describe the same
 * sea. With the modifier off, every consumer takes the
 * exact legacy path.
 */

export interface OceanModifierParams {
  /** The modifier stage's own switch. */
  enabled: boolean;
  /** Choppiness: the horizontal displacement's
   *  strength multiplier (the modifier's 尖り). */
  chop: number;
  /** The modifier's time multiplier. */
  timeScale: number;
}

const CHOP_DEFAULT = 1;
const CHOP_MAX = 4;
const TIME_SCALE_DEFAULT = 1;
const TIME_SCALE_MAX = 4;

const clampAuthored = (value: number, fallback: number, max: number): number => (
  Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : fallback
);

/** Resolve the modifier parameters from the config (the
 *  single resolution point for consumers). */
export function resolveOceanModifierParams(
  config: Pick<ParticleConfig, 'gpgpuOceanModifierEnabled' | 'gpgpuOceanChop' | 'gpgpuOceanTimeScale'>,
): OceanModifierParams {
  return {
    enabled: !!config.gpgpuOceanModifierEnabled,
    chop: clampAuthored(config.gpgpuOceanChop, CHOP_DEFAULT, CHOP_MAX),
    timeScale: clampAuthored(config.gpgpuOceanTimeScale, TIME_SCALE_DEFAULT, TIME_SCALE_MAX),
  };
}

/** True while the modifier stage stands (the ocean
 *  itself must stand first). */
export function oceanModifierActive(
  config: Pick<ParticleConfig, 'gpgpuOceanEnabled' | 'gpgpuOceanModifierEnabled' | 'gpgpuOceanChop' | 'gpgpuOceanTimeScale'>,
): boolean {
  return oceanActive(config) && resolveOceanModifierParams(config).enabled;
}

/** A cheap signature of the modifier parameters, for
 *  the supply's rebuild check alongside the source's
 *  own signature. */
export function oceanModifierSignature(mod: OceanModifierParams): string {
  return mod.enabled ? `mod|${mod.chop}|${mod.timeScale}` : 'mod|off';
}

/** Reusable work arrays for one modifier supply: the
 *  evolved spectrum, the FFT scratch, the displacement
 *  spectrum and the produced fields. Held by the caller
 *  alongside the source's supply scratch. A size
 *  mismatch falls back to fresh allocation. */
export interface OceanModifierScratch {
  size: number;
  evolved: Float32Array;
  dispSpec: Float32Array;
  fft: Fft2dScratch;
  dispX: Float32Array;
  dispZ: Float32Array;
  packedHeights: Float32Array;
  foam: Float32Array;
  packed: Float32Array;
}

export function createOceanModifierScratch(size: number): OceanModifierScratch {
  return {
    size,
    evolved: new Float32Array(size * size * 2),
    dispSpec: new Float32Array(size * size * 2),
    fft: createFft2dScratch(size),
    dispX: new Float32Array(size * size),
    dispZ: new Float32Array(size * size),
    packedHeights: new Float32Array(size * size),
    foam: new Float32Array(size * size),
    packed: new Float32Array(size * size * 4),
  };
}

const scratchFor = (spectrum: OceanSpectrum, scratch?: OceanModifierScratch): OceanModifierScratch | undefined => {
  const { size } = spectrum.params;
  if (!scratch || scratch.size !== size) return undefined;
  if (scratch.evolved.length !== size * size * 2 || scratch.dispX.length !== size * size) return undefined;
  return scratch;
};

/** The horizontal displacement fields at a time, in
 *  world units, before the chop multiplier: per axis,
 *  D = Re IFFT{ -i * (k_axis / |k|) * ĥ(k, t) } over the
 *  evolved spectrum (the k = 0 cell contributes
 *  nothing). Deterministic in (spectrum, time). */
export function oceanDisplacementFieldsAt(
  spectrum: OceanSpectrum,
  timeSeconds: number,
  scratch?: OceanModifierScratch,
): { dx: Float32Array; dz: Float32Array } {
  const { size } = spectrum.params;
  const reuse = scratchFor(spectrum, scratch);
  const evolved = oceanEvolvedSpectrumAt(spectrum, timeSeconds, reuse?.evolved);
  const spec = reuse ? reuse.dispSpec : new Float32Array(size * size * 2);
  const dx = reuse ? reuse.dispX : new Float32Array(size * size);
  const dz = reuse ? reuse.dispZ : new Float32Array(size * size);
  for (let axis = 0; axis < 2; axis++) {
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const cell = j * size + i;
        const kx = spectrum.kx[cell];
        const kz = spectrum.kz[cell];
        const k = Math.hypot(kx, kz);
        if (k < 1e-6) {
          spec[cell * 2] = 0;
          spec[cell * 2 + 1] = 0;
          continue;
        }
        const f = (axis === 0 ? kx : kz) / k;
        // (a + bi) * (-i * f) = (b * f) + (-a * f)i
        spec[cell * 2] = evolved[cell * 2 + 1] * f;
        spec[cell * 2 + 1] = -evolved[cell * 2] * f;
      }
    }
    const spatial = fft2dInverse(spec, size, reuse?.fft);
    const target = axis === 0 ? dx : dz;
    for (let c = 0; c < size * size; c++) target[c] = spatial[c * 2];
  }
  return { dx, dz };
}

export interface OceanModifierField {
  /** The undisplaced height field at the effective
   *  time (what the display mesh raises its vertices
   *  by, before the horizontal displacement moves
   *  them). */
  heights: Float32Array;
  /** Horizontal displacement per texel (world units),
   *  before the chop multiplier. */
  dispX: Float32Array;
  dispZ: Float32Array;
  /** The height field the particle supply packs: the
   *  displaced surface's height pulled back to the
   *  undisplaced grid (first-order inverse map). */
  packedHeights: Float32Array;
  /** The foam value field in [0, 1] (value only). */
  foam: Float32Array;
  size: number;
}

/** The modifier's full field set at a product time: the
 *  source field is evaluated at time * timeScale so
 *  heights and displacement describe the same sea. */
export function oceanModifierFieldAt(
  spectrum: OceanSpectrum,
  timeSeconds: number,
  mod: OceanModifierParams,
  scratch?: OceanModifierScratch,
): OceanModifierField {
  const { size, extent } = spectrum.params;
  const reuse = scratchFor(spectrum, scratch);
  const t = timeSeconds * mod.timeScale;
  const heights = oceanHeightFieldAt(spectrum, t);
  const { dx, dz } = oceanDisplacementFieldsAt(spectrum, t, scratch);
  const packedHeights = reuse ? reuse.packedHeights : new Float32Array(size * size);
  const foam = reuse ? reuse.foam : new Float32Array(size * size);
  const cell = extent / size;
  const at = (field: Float32Array, i: number, j: number) => field[(((j % size) + size) % size) * size + (((i % size) + size) % size)];
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const c = j * size + i;
      // The texel's world position (cell centre, the
      // packed texture's convention).
      const qx = ((i + 0.5) / size) * extent - extent / 2;
      const qz = ((j + 0.5) / size) * extent - extent / 2;
      // First-order inverse map: the surface point that
      // lands on q came from q - chop * D(q).
      const sx = qx - mod.chop * dx[c];
      const sz = qz - mod.chop * dz[c];
      packedHeights[c] = sampleOceanHeight(heights, size, extent, sx, sz);
      // Foam value: the displacement Jacobian's
      // compression. J = 1 for an undisplaced surface;
      // the value grows as the surface folds (J -> 0
      // and below). Value only — no consumer shape is
      // decided here.
      const dDxDx = (at(dx, i + 1, j) - at(dx, i - 1, j)) / (2 * cell);
      const dDxDz = (at(dx, i, j + 1) - at(dx, i, j - 1)) / (2 * cell);
      const dDzDx = (at(dz, i + 1, j) - at(dz, i - 1, j)) / (2 * cell);
      const dDzDz = (at(dz, i, j + 1) - at(dz, i, j - 1)) / (2 * cell);
      const jac = (1 + mod.chop * dDxDx) * (1 + mod.chop * dDzDz)
        - (mod.chop * mod.chop) * dDxDz * dDzDx;
      foam[c] = Math.min(1, Math.max(0, 1 - jac));
    }
  }
  return { heights, dispX: dx, dispZ: dz, packedHeights, foam, size };
}

/** The foam value at a world (x, z), bilinear over the
 *  foam field (the same sampler the height mouth
 *  uses). */
export function sampleOceanFoam(
  foamField: Float32Array,
  size: number,
  extent: number,
  x: number,
  z: number,
): number {
  return sampleOceanHeight(foamField, size, extent, x, z);
}

/**
 * The modifier supply's texture data: RGBA per texel =
 * (displaced-surface height, surface flow x, surface
 * flow z, 1) — the stage-2 packing's layout, with the
 * height channel carrying the pulled-back displaced
 * height and the flow derived from that same height
 * field's slopes, so what the particles sample is the
 * surface the mesh shows. Deterministic in
 * (spectrum, time, modifier params).
 */
export function packOceanModifierTextureData(
  spectrum: OceanSpectrum,
  field: OceanModifierField,
  scratch?: OceanModifierScratch,
): { data: Float32Array; size: number } {
  const { size, extent } = spectrum.params;
  const reuse = scratchFor(spectrum, scratch);
  const data = reuse ? reuse.packed : new Float32Array(size * size * 4);
  const dirRad = (spectrum.params.windDirectionDeg * Math.PI) / 180;
  const drift = Math.max(0, spectrum.params.windSpeed) * OCEAN_DRIFT_FACTOR;
  const follow = Math.max(0, spectrum.params.waveHeight) * 0.5;
  const driftX = Math.cos(dirRad) * drift;
  const driftZ = Math.sin(dirRad) * drift;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const cell = j * size + i;
      const slope = sampleOceanSlopeAtCell(field.packedHeights, size, extent, i, j);
      data[cell * 4] = field.packedHeights[cell];
      data[cell * 4 + 1] = driftX - slope.dx * follow;
      data[cell * 4 + 2] = driftZ - slope.dz * follow;
      data[cell * 4 + 3] = 1;
    }
  }
  return { data, size };
}
