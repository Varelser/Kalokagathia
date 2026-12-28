import type { ParticleConfig } from '../types';
import { createFft2dScratch, fft2dInverse, isFftSize, type Fft2dScratch } from './gpgpuFft';

/**
 * Ocean generator (ocean unit, stage 1): a sea-surface
 * field as one kind of field in the field system.
 *
 * The spectrum is the Phillips spectrum (the one
 * representative distribution this stage starts with),
 * authored by wind direction / wind speed / wave height;
 * the displacement field is produced through the FFT
 * shared component (lib/gpgpuFft.ts) and time advances as
 * a field update (each component travels at the deep-
 * water dispersion omega = sqrt(g * |k|)).
 *
 * Wave height is an honest control: the spectrum is
 * normalised at build time so the generated height
 * field's standard deviation equals the authored wave
 * height (measured on the t = 0 field, then the spectrum
 * is scaled once).
 *
 * Particle connection (the sampling mouths):
 *   sampleOceanHeight — bilinear height, wrapped over
 *     the patch;
 *   sampleOceanSlope — the surface slope by central
 *     differences on the grid;
 *   oceanBuoyancy — the submerged depth of a point and
 *     the upward supply it implies;
 *   oceanSurfaceFlow — the surface flow supply: wind
 *     drift plus a slope-following term (documented
 *     approximation at this layer).
 *
 * Source extension (U4-6 unit 1): the source also
 * carries the sea's horizontal displacement and its
 * water velocity, derived from the same spectrum —
 *   oceanDisplacementFieldAt — the horizontal
 *     displacement of the surface (the Lagrangian
 *     displacement whose time derivative is the water
 *     velocity below);
 *   oceanWaterVelocityFieldAt — the water velocity at
 *     the surface plane (horizontal orbital velocity
 *     plus the vertical velocity, which is exactly the
 *     height field's time derivative);
 *   sampleOceanDisplacement / sampleOceanWaterVelocity
 *     — the wrapped bilinear mouths over those fields.
 * The F12 guide field (lib/flip3dOceanGuide.ts) reads
 * the water velocity through these mouths.
 *
 * Units: every quantity the source declares is in
 * world units — lengths (extent, heights,
 * displacement) in world units (metres), times in
 * seconds, velocities in world units per second. The
 * patch extent in particular is declared as a world-
 * unit length (OceanParams.extent).
 *
 * Everything is deterministic: amplitudes come from a
 * splitmix hash of the cell index, so a parameter set
 * always generates the same sea.
 */

export const OCEAN_GRAVITY = 9.81;
/** Wind-drift factor of the surface flow supply. */
export const OCEAN_DRIFT_FACTOR = 0.03;

export interface OceanParams {
  /** FFT grid size (one of the FFT component's sizes). */
  size: number;
  /** World extent of the square patch, declared in
   *  world units (metres): the patch spans
   *  [-extent/2, extent/2) on x and z and wraps. */
  extent: number;
  /** Wind speed (drives the spectrum's peak length). */
  windSpeed: number;
  /** Wind direction in degrees (0 = +x, toward +z at 90). */
  windDirectionDeg: number;
  /** Target standard deviation of the height field. */
  waveHeight: number;
  seed: number;
}

export interface OceanSpectrum {
  params: OceanParams;
  /** h0(k), interleaved complex, FFT grid order. */
  h0: Float32Array;
  /** Per-cell angular frequency omega. */
  omega: Float32Array;
  /** Per-cell wave vectors. */
  kx: Float32Array;
  kz: Float32Array;
}

function splitmix32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    z = (z ^ (z >>> 15)) >>> 0;
    return z / 4294967296;
  };
}

const gridK = (index: number, size: number, extent: number): number => {
  const n = index <= size / 2 ? index : index - size;
  return (2 * Math.PI * n) / extent;
};

/** Build the spectrum for a parameter set (unnormalised
 *  amplitudes first, then one normalising IFFT pass so
 *  the height field's standard deviation equals the
 *  authored wave height). */
export function buildOceanSpectrum(params: OceanParams): OceanSpectrum {
  const size = isFftSize(params.size) ? params.size : 128;
  const extent = Math.max(1, params.extent);
  const windSpeed = Math.max(0.1, params.windSpeed);
  const dirRad = (params.windDirectionDeg * Math.PI) / 180;
  const wx = Math.cos(dirRad);
  const wz = Math.sin(dirRad);
  const L = (windSpeed * windSpeed) / OCEAN_GRAVITY;
  const smallL = extent * 0.001;
  const h0 = new Float32Array(size * size * 2);
  const omega = new Float32Array(size * size);
  const kxArr = new Float32Array(size * size);
  const kzArr = new Float32Array(size * size);
  const rand = splitmix32((params.seed >>> 0) || 1);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const cell = j * size + i;
      const kx = gridK(i, size, extent);
      const kz = gridK(j, size, extent);
      kxArr[cell] = kx;
      kzArr[cell] = kz;
      const k = Math.hypot(kx, kz);
      omega[cell] = Math.sqrt(OCEAN_GRAVITY * k);
      // Two deterministic gaussians (Box-Muller) per cell.
      const u1 = Math.max(1e-12, rand());
      const u2 = rand();
      const gr = Math.sqrt(-2 * Math.log(u1));
      const xiR = gr * Math.cos(2 * Math.PI * u2);
      const xiI = gr * Math.sin(2 * Math.PI * u2);
      if (k < 1e-6) continue;
      const dot = (kx * wx + kz * wz) / k;
      const phillips = (Math.exp(-1 / (k * k * L * L)) / (k * k * k * k))
        * dot * dot
        * Math.exp(-k * k * smallL * smallL);
      const amp = Math.sqrt(Math.max(0, phillips)) / Math.SQRT2;
      h0[cell * 2] = xiR * amp;
      h0[cell * 2 + 1] = xiI * amp;
    }
  }
  const spectrum: OceanSpectrum = { params: { ...params, size, extent }, h0, omega, kx: kxArr, kz: kzArr };
  // Normalise: measure the t = 0 field's standard
  // deviation and scale the spectrum once — including
  // the target 0, which zeroes the spectrum (a flat sea).
  const target = Math.max(0, params.waveHeight);
  const field = oceanHeightFieldAt(spectrum, 0);
  let mean = 0;
  for (let i = 0; i < field.length; i++) mean += field[i];
  mean /= field.length;
  let variance = 0;
  for (let i = 0; i < field.length; i++) variance += (field[i] - mean) * (field[i] - mean);
  const std = Math.sqrt(variance / field.length);
  if (std > 1e-9) {
    const scale = target / std;
    for (let i = 0; i < h0.length; i++) h0[i] *= scale;
  }
  return spectrum;
}

/** Reusable work arrays for one ocean supply (HOTSPOT-01):
 *  the evolved spectrum, the FFT planes and the height
 *  field / packed texture data the supply produces. Held
 *  by the caller alongside the spectrum and passed back in
 *  on every supply, so a steady supply allocates nothing.
 *  The arithmetic is identical to the allocating path —
 *  only the arrays' storage location changes. When a
 *  scratch is passed, the returned field and packed data
 *  alias the scratch arrays: consume (or copy) them before
 *  the next supply that shares the scratch. A size
 *  mismatch falls back to fresh allocation. */
export interface OceanSupplyScratch {
  size: number;
  spec: Float32Array;
  fft: Fft2dScratch;
  heights: Float32Array;
  packed: Float32Array;
}

export function createOceanSupplyScratch(size: number): OceanSupplyScratch {
  return {
    size,
    spec: new Float32Array(size * size * 2),
    fft: createFft2dScratch(size),
    heights: new Float32Array(size * size),
    packed: new Float32Array(size * size * 4),
  };
}

const scratchFor = (spectrum: OceanSpectrum, scratch?: OceanSupplyScratch): OceanSupplyScratch | undefined => {
  const { size } = spectrum.params;
  if (!scratch || scratch.size !== size) return undefined;
  if (scratch.spec.length !== size * size * 2 || scratch.heights.length !== size * size
    || scratch.packed.length !== size * size * 4) return undefined;
  return scratch;
};

/** The evolved complex spectrum at a time, h(k, t) —
 *  the array oceanHeightFieldAt inverts. Exposed for
 *  the modifier stage (lib/gpgpuOceanModifier.ts),
 *  which builds the horizontal displacement from the
 *  same evolved spectrum so heights and displacement
 *  always describe the same sea. Writes into `out`
 *  when its length matches, else allocates. The FFT
 *  component copies its input, so the returned array
 *  survives any number of inversions. */
export function oceanEvolvedSpectrumAt(
  spectrum: OceanSpectrum,
  timeSeconds: number,
  out?: Float32Array,
): Float32Array {
  const { size } = spectrum.params;
  const spec = out && out.length === size * size * 2 ? out : new Float32Array(size * size * 2);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const cell = j * size + i;
      const mi = i === 0 ? 0 : size - i;
      const mj = j === 0 ? 0 : size - j;
      const mirror = mj * size + mi;
      const phase = spectrum.omega[cell] * timeSeconds;
      const cos = Math.cos(phase);
      const sin = Math.sin(phase);
      const ar = spectrum.h0[cell * 2];
      const ai = spectrum.h0[cell * 2 + 1];
      const br = spectrum.h0[mirror * 2];
      const bi = -spectrum.h0[mirror * 2 + 1];
      // h(k,t) = h0(k) e^{iwt} + conj(h0(-k)) e^{-iwt}
      spec[cell * 2] = ar * cos - ai * sin + br * cos + bi * sin;
      spec[cell * 2 + 1] = ar * sin + ai * cos - br * sin + bi * cos;
    }
  }
  return spec;
}

/** The height field at a time: evolve the spectrum by
 *  the dispersion relation and invert through the FFT
 *  component. Returns size*size heights, row-major over
 *  (x, z). */
export function oceanHeightFieldAt(spectrum: OceanSpectrum, timeSeconds: number, scratch?: OceanSupplyScratch): Float32Array {
  const { size } = spectrum.params;
  const reuse = scratchFor(spectrum, scratch);
  const spec = oceanEvolvedSpectrumAt(spectrum, timeSeconds, reuse?.spec);
  const spatial = fft2dInverse(spec, size, reuse?.fft);
  const heights = reuse ? reuse.heights : new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) heights[i] = spatial[i * 2];
  return heights;
}

const wrap01 = (v: number): number => v - Math.floor(v);

/** Bilinear height at a world (x, z), wrapped over the
 *  patch (the patch spans [-extent/2, extent/2)). */
export function sampleOceanHeight(
  field: Float32Array,
  size: number,
  extent: number,
  x: number,
  z: number,
): number {
  const u = wrap01((x + extent / 2) / extent) * size - 0.5;
  const v = wrap01((z + extent / 2) / extent) * size - 0.5;
  const x0 = Math.floor(u);
  const z0 = Math.floor(v);
  const fx = u - x0;
  const fz = v - z0;
  const at = (i: number, j: number) => field[(((j % size) + size) % size) * size + (((i % size) + size) % size)];
  return at(x0, z0) * (1 - fx) * (1 - fz)
    + at(x0 + 1, z0) * fx * (1 - fz)
    + at(x0, z0 + 1) * (1 - fx) * fz
    + at(x0 + 1, z0 + 1) * fx * fz;
}

/** The surface slope at a point, by central differences
 *  on the grid (world units). */
export function sampleOceanSlope(
  field: Float32Array,
  size: number,
  extent: number,
  x: number,
  z: number,
): { dx: number; dz: number } {
  const cell = extent / size;
  const hx1 = sampleOceanHeight(field, size, extent, x + cell, z);
  const hx0 = sampleOceanHeight(field, size, extent, x - cell, z);
  const hz1 = sampleOceanHeight(field, size, extent, x, z + cell);
  const hz0 = sampleOceanHeight(field, size, extent, x, z - cell);
  return { dx: (hx1 - hx0) / (2 * cell), dz: (hz1 - hz0) / (2 * cell) };
}

/** Buoyancy supply: how far a point sits below the
 *  surface (positive = submerged) and the upward supply
 *  it implies at the given strength. */
export function oceanBuoyancy(
  field: Float32Array,
  size: number,
  extent: number,
  pos: { x: number; y: number; z: number },
  strength: number,
): { depth: number; forceY: number } {
  const surface = sampleOceanHeight(field, size, extent, pos.x, pos.z);
  const depth = surface - pos.y;
  return { depth, forceY: Math.max(0, depth) * Math.max(0, strength) };
}

/** Surface flow supply: wind drift plus a slope-
 *  following term (the documented approximation at this
 *  layer). */
export function oceanSurfaceFlow(
  field: Float32Array,
  size: number,
  extent: number,
  params: OceanParams,
  x: number,
  z: number,
): { x: number; z: number } {
  const dirRad = (params.windDirectionDeg * Math.PI) / 180;
  const drift = Math.max(0, params.windSpeed) * OCEAN_DRIFT_FACTOR;
  const slope = sampleOceanSlope(field, size, extent, x, z);
  const follow = Math.max(0, params.waveHeight) * 0.5;
  return {
    x: Math.cos(dirRad) * drift - slope.dx * follow,
    z: Math.sin(dirRad) * drift - slope.dz * follow,
  };
}

/** Resolve the ocean parameters from the config (the
 *  single resolution point for consumers). */
export function resolveOceanParams(
  config: Pick<ParticleConfig, 'gpgpuOceanWindSpeed' | 'gpgpuOceanWindDirection' | 'gpgpuOceanWaveHeight' | 'gpgpuOceanGridSize' | 'gpgpuOceanExtent' | 'gpgpuSeed'>,
): OceanParams {
  return {
    size: isFftSize(config.gpgpuOceanGridSize) ? config.gpgpuOceanGridSize : 128,
    extent: Math.min(1000, Math.max(1, config.gpgpuOceanExtent || 20)),
    windSpeed: Math.min(60, Math.max(0.1, config.gpgpuOceanWindSpeed || 10)),
    windDirectionDeg: ((config.gpgpuOceanWindDirection % 360) + 360) % 360,
    waveHeight: Math.min(10, Math.max(0, config.gpgpuOceanWaveHeight || 0)),
    seed: (config.gpgpuSeed ?? 1) >>> 0,
  };
}

/** True while the ocean field stands. */
export function oceanActive(config: Pick<ParticleConfig, 'gpgpuOceanEnabled'>): boolean {
  return !!config.gpgpuOceanEnabled;
}

// ── Live supply (stage 2) ────────────────────────────────

/** The fixed buoyancy gain of the live supply (the
 *  oceanBuoyancy mouth's strength at this layer). */
export const OCEAN_SUPPLY_BUOYANCY = 2;

/** Regeneration cadence of the live supply, in frames
 *  (the field generation cost at the largest grid is
 *  measured in the stage-2 record). */
export const OCEAN_SUPPLY_CADENCE = 2;

/** A cheap signature of the parameters that rebuild the
 *  spectrum (everything resolveOceanParams returns). */
export function oceanSupplySignature(params: OceanParams): string {
  return [params.size, params.extent, params.windSpeed, params.windDirectionDeg, params.waveHeight, params.seed].join('|');
}

/** Whether a cadence-frame supply must regenerate the
 *  field (PERF37: the time half of the supply signature).
 *  The field is a pure function of (spectrum, time) —
 *  oceanHeightFieldAt and packOceanTextureData hold no
 *  state beyond the caller's scratch, whose contents they
 *  fully rewrite — so while the spectrum stands (the
 *  caller's signature check) and the time equals the last
 *  supplied time, a regeneration would produce
 *  byte-identical data: the supply is skipped and the
 *  previously registered field stays in place. The exact
 *  time is compared, not a quantised one: two distinct
 *  times can land in the same quantum yet evolve to
 *  different fields, so quantising would change results.
 *  `lastSuppliedTime` is null before the first supply of
 *  a spectrum; a NaN time never compares equal, so a
 *  degenerate clock keeps the legacy always-regenerate
 *  behaviour. */
export function oceanSupplyDue(lastSuppliedTime: number | null, timeSeconds: number): boolean {
  return lastSuppliedTime === null || lastSuppliedTime !== timeSeconds;
}

/**
 * The live supply's texture data at a time: RGBA per
 * texel = (height, surface flow x, surface flow z, 1).
 * The flow is the stage-1 mouth (oceanSurfaceFlow)
 * evaluated per texel — its cell centre in the patch
 * frame — so the shader needs no slope taps of its own.
 * Deterministic in (spectrum, time).
 */
export function buildOceanTextureData(
  spectrum: OceanSpectrum,
  timeSeconds: number,
  scratch?: OceanSupplyScratch,
): { data: Float32Array; size: number } {
  return packOceanTextureData(spectrum, oceanHeightFieldAt(spectrum, timeSeconds, scratch), scratch);
}

/** Pack an already-generated height field into the
 *  supply's texture data (the scene's frame loop uses
 *  this form so the field is generated once and shared
 *  with the display). */
/** The surface slope at a grid cell, by central
 *  differences on the wrapped grid (S2-9). At cell
 *  centres the world-space bilinear sampler degenerates
 *  to the centre tap, so this direct form is the same
 *  value the sampler path computed — without the 16
 *  degenerate taps per texel it used to spend. */
export function sampleOceanSlopeAtCell(
  field: Float32Array,
  size: number,
  extent: number,
  i: number,
  j: number,
): { dx: number; dz: number } {
  const cell = extent / size;
  const at = (ii: number, jj: number) => field[(((jj % size) + size) % size) * size + (((ii % size) + size) % size)];
  return {
    dx: (at(i + 1, j) - at(i - 1, j)) / (2 * cell),
    dz: (at(i, j + 1) - at(i, j - 1)) / (2 * cell),
  };
}

export function packOceanTextureData(
  spectrum: OceanSpectrum,
  field: Float32Array,
  scratch?: OceanSupplyScratch,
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
      const slope = sampleOceanSlopeAtCell(field, size, extent, i, j);
      data[cell * 4] = field[cell];
      data[cell * 4 + 1] = driftX - slope.dx * follow;
      data[cell * 4 + 2] = driftZ - slope.dz * follow;
      data[cell * 4 + 3] = 1;
    }
  }
  return { data, size };
}

// ── Source extension (U4-6 unit 1): displacement and
// water velocity ────────────────────────────────────────

/** The evolved spectrum's time derivative, dh(k, t)/dt:
 *  with h(k, t) = A + B (A = h0(k) e^{iωt},
 *  B = conj(h0(−k)) e^{−iωt}), the derivative is
 *  iω(A − B). Written into `out` when its length
 *  matches, else allocates. Inverting this spectrum
 *  gives the height field's time derivative — the
 *  surface's vertical velocity field. */
export function oceanTimeDerivativeSpectrumAt(
  spectrum: OceanSpectrum,
  timeSeconds: number,
  out?: Float32Array,
): Float32Array {
  const { size } = spectrum.params;
  const spec = out && out.length === size * size * 2 ? out : new Float32Array(size * size * 2);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const cell = j * size + i;
      const mi = i === 0 ? 0 : size - i;
      const mj = j === 0 ? 0 : size - j;
      const mirror = mj * size + mi;
      const phase = spectrum.omega[cell] * timeSeconds;
      const cos = Math.cos(phase);
      const sin = Math.sin(phase);
      const ar = spectrum.h0[cell * 2];
      const ai = spectrum.h0[cell * 2 + 1];
      const br = spectrum.h0[mirror * 2];
      const bi = -spectrum.h0[mirror * 2 + 1];
      // A = (ar + i·ai)(cos + i·sin); B = (br + i·bi)(cos − i·sin)
      const aRe = ar * cos - ai * sin;
      const aIm = ar * sin + ai * cos;
      const bRe = br * cos + bi * sin;
      const bIm = bi * cos - br * sin;
      // iω(A − B) = −ω·Im(A−B) + i·ω·Re(A−B)
      const w = spectrum.omega[cell];
      spec[cell * 2] = -w * (aIm - bIm);
      spec[cell * 2 + 1] = w * (aRe - bRe);
    }
  }
  return spec;
}

/** Reusable work arrays for the source extension's
 *  derivative fields (the displacement / water-velocity
 *  supplies). Same discipline as OceanSupplyScratch:
 *  held by the caller, passed back in, fully rewritten
 *  by every supply; a size mismatch falls back to fresh
 *  allocation. */
export interface OceanDerivativeScratch {
  size: number;
  evolved: Float32Array;
  deriv: Float32Array;
  axisSpec: Float32Array;
  fft: Fft2dScratch;
  dispX: Float32Array;
  dispZ: Float32Array;
  velX: Float32Array;
  velY: Float32Array;
  velZ: Float32Array;
  guidePacked: Float32Array;
}

export function createOceanDerivativeScratch(size: number): OceanDerivativeScratch {
  return {
    size,
    evolved: new Float32Array(size * size * 2),
    deriv: new Float32Array(size * size * 2),
    axisSpec: new Float32Array(size * size * 2),
    fft: createFft2dScratch(size),
    dispX: new Float32Array(size * size),
    dispZ: new Float32Array(size * size),
    velX: new Float32Array(size * size),
    velY: new Float32Array(size * size),
    velZ: new Float32Array(size * size),
    guidePacked: new Float32Array(size * size * 4),
  };
}

const derivativeScratchFor = (
  spectrum: OceanSpectrum,
  scratch?: OceanDerivativeScratch,
): OceanDerivativeScratch | undefined => {
  const { size } = spectrum.params;
  if (!scratch || scratch.size !== size) return undefined;
  if (scratch.evolved.length !== size * size * 2 || scratch.deriv.length !== size * size * 2
    || scratch.axisSpec.length !== size * size * 2
    || scratch.dispX.length !== size * size || scratch.velX.length !== size * size
    || scratch.guidePacked.length !== size * size * 4) {
    return undefined;
  }
  return scratch;
};

/** Invert one axis spectrum built from a base spectrum
 *  by the multiplier i·(k_axis/|k|): out = Re IFFT{
 *  i·(k_axis/|k|)·base(k) }. The DC cell (|k| = 0) has
 *  no direction and contributes 0. */
function invertAxisSpectrum(
  spectrum: OceanSpectrum,
  base: Float32Array,
  axis: 0 | 1,
  scratch: OceanDerivativeScratch | undefined,
  outField: Float32Array,
): void {
  const { size } = spectrum.params;
  const spec = scratch ? scratch.axisSpec : new Float32Array(size * size * 2);
  for (let cell = 0; cell < size * size; cell++) {
    const kx = spectrum.kx[cell];
    const kz = spectrum.kz[cell];
    const k = Math.hypot(kx, kz);
    if (k < 1e-6) {
      spec[cell * 2] = 0;
      spec[cell * 2 + 1] = 0;
      continue;
    }
    const f = (axis === 0 ? kx : kz) / k;
    // (a + bi)·(i·f) = (−b·f) + (a·f)i
    spec[cell * 2] = -base[cell * 2 + 1] * f;
    spec[cell * 2 + 1] = base[cell * 2] * f;
  }
  const spatial = fft2dInverse(spec, size, scratch?.fft);
  for (let c = 0; c < size * size; c++) outField[c] = spatial[c * 2];
}

/** The sea surface's horizontal displacement field at
 *  a time (world units): D_axis = Re IFFT{ i·(k_axis/|k|)
 *  ·ĥ(k, t) }. This is the surface particles' Lagrangian
 *  horizontal displacement for the deep-water sea the
 *  spectrum describes: its time derivative is exactly
 *  the water velocity field below (both are pinned
 *  against finite differences of the height field by
 *  the unit's dedicated test). Note the sign: this
 *  code's evolution convention (h = h0·e^{+iωt} +
 *  conj(h0(−k))·e^{−iωt}) makes the physical
 *  displacement +i·k̂·ĥ; the modifier stage's
 *  displacement (lib/gpgpuOceanModifier.ts) carries
 *  the Tessendorf −i·k̂·ĥ transcription, so the two
 *  differ by sign — the A/B agreement stage measures
 *  that relation on this landed form. */
export function oceanDisplacementFieldAt(
  spectrum: OceanSpectrum,
  timeSeconds: number,
  scratch?: OceanDerivativeScratch,
): { dispX: Float32Array; dispZ: Float32Array } {
  const { size } = spectrum.params;
  const reuse = derivativeScratchFor(spectrum, scratch);
  const evolved = oceanEvolvedSpectrumAt(spectrum, timeSeconds, reuse?.evolved);
  const dispX = reuse ? reuse.dispX : new Float32Array(size * size);
  const dispZ = reuse ? reuse.dispZ : new Float32Array(size * size);
  invertAxisSpectrum(spectrum, evolved, 0, reuse, dispX);
  invertAxisSpectrum(spectrum, evolved, 1, reuse, dispZ);
  return { dispX, dispZ };
}

/** The water velocity field at the surface plane
 *  (depth 0), in world units per second: the horizontal
 *  orbital velocity U_axis = Re IFFT{ i·(k_axis/|k|)
 *  ·ḣ(k, t) } and the vertical velocity W = Re IFFT{
 *  ḣ(k, t) } — the height field's time derivative.
 *  For a single wave the horizontal velocity at a
 *  crest points along the direction of travel with
 *  magnitude ω·(crest height); the dedicated test pins
 *  this against the measured crest motion (a +x
 *  wavenumber's crest travels −x). */
export function oceanWaterVelocityFieldAt(
  spectrum: OceanSpectrum,
  timeSeconds: number,
  scratch?: OceanDerivativeScratch,
): { velX: Float32Array; velY: Float32Array; velZ: Float32Array } {
  const { size } = spectrum.params;
  const reuse = derivativeScratchFor(spectrum, scratch);
  const deriv = oceanTimeDerivativeSpectrumAt(spectrum, timeSeconds, reuse?.deriv);
  const velX = reuse ? reuse.velX : new Float32Array(size * size);
  const velY = reuse ? reuse.velY : new Float32Array(size * size);
  const velZ = reuse ? reuse.velZ : new Float32Array(size * size);
  invertAxisSpectrum(spectrum, deriv, 0, reuse, velX);
  invertAxisSpectrum(spectrum, deriv, 1, reuse, velZ);
  const spatial = fft2dInverse(deriv, size, reuse?.fft);
  for (let c = 0; c < size * size; c++) velY[c] = spatial[c * 2];
  return { velX, velY, velZ };
}

/** The horizontal displacement at a world (x, z),
 *  wrapped over the patch (world units). Uses the
 *  height mouth's addressing (sampleOceanHeight), so
 *  every source field is sampled at the same place. */
export function sampleOceanDisplacement(
  disp: { dispX: Float32Array; dispZ: Float32Array },
  size: number,
  extent: number,
  x: number,
  z: number,
): { x: number; z: number } {
  return {
    x: sampleOceanHeight(disp.dispX, size, extent, x, z),
    z: sampleOceanHeight(disp.dispZ, size, extent, x, z),
  };
}

/** The water velocity at the surface plane over a
 *  world (x, z), wrapped over the patch (world units
 *  per second). y is the vertical component. */
export function sampleOceanWaterVelocity(
  vel: { velX: Float32Array; velY: Float32Array; velZ: Float32Array },
  size: number,
  extent: number,
  x: number,
  z: number,
): { x: number; y: number; z: number } {
  return {
    x: sampleOceanHeight(vel.velX, size, extent, x, z),
    y: sampleOceanHeight(vel.velY, size, extent, x, z),
    z: sampleOceanHeight(vel.velZ, size, extent, x, z),
  };
}

/** The F12 guide field's texture data at a time: RGBA
 *  per texel = (water velocity x, water velocity y,
 *  water velocity z, height) — the true water velocity
 *  of the source extension, NOT the surface-flow
 *  approximation the stage-2 supply packs. The FLIP 3D
 *  guide pass (components/gpgpuFlip3dPasses.ts) samples
 *  this over the fluid domain with the patch's wrap.
 *  Deterministic in (spectrum, time). */
export function packOceanGuideTextureData(
  spectrum: OceanSpectrum,
  timeSeconds: number,
  scratch?: OceanDerivativeScratch,
): { data: Float32Array; size: number } {
  const { size } = spectrum.params;
  const reuse = derivativeScratchFor(spectrum, scratch);
  const heights = oceanHeightFieldAt(spectrum, timeSeconds);
  const vel = oceanWaterVelocityFieldAt(spectrum, timeSeconds, scratch);
  const data = reuse ? reuse.guidePacked : new Float32Array(size * size * 4);
  for (let cell = 0; cell < size * size; cell++) {
    data[cell * 4] = vel.velX[cell];
    data[cell * 4 + 1] = vel.velY[cell];
    data[cell * 4 + 2] = vel.velZ[cell];
    data[cell * 4 + 3] = heights[cell];
  }
  return { data, size };
}
