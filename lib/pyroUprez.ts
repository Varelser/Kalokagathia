// U7-4 V9: Pyro grid up-resolution (uprez) — the post-solve
// detail stage. The solved scalar field (density / temperature /
// fuel / burn, the scalar atlas's four channels) is transferred
// onto the next finer existing grid configuration and procedural
// detail is added on top. The stage sits AFTER the solver as its
// own pass (determination H-6: the first form is "solve, then add
// procedural detail" — a separate stage from any in-solver
// shaping or noise), runs inside the product every frame (H-5),
// and targets the WebGL path only (determination section 5).
//
// Design (fixed at implementation time, recorded in the unit's
// start record):
//
// - Replaceable detail generation: the whole detail law lives
//   behind pyroUprezDetailNoise + pyroUprezDetailMeanField below.
//   Swapping the generator (a different noise family, a learned
//   model behind the same interface) touches only those two
//   functions and their GLSL twins; the transfer, the mean
//   correction and the pass wiring are generator-agnostic.
// - Transfer: trilinear resampling under the grid's cell-centre
//   convention (cell i's centre at grid position i, reads clamp
//   to the edge cell — the pyroSample convention of
//   components/gpgpuShaderPyroGrid.ts, mirrored here).
// - Detail: a deterministic value-noise field D in [-1, 1],
//   anchored in grid space — it takes NO time or frame input,
//   so a still field yields a still detail (V9-5) and the same
//   seed reproduces the same field bit-for-bit (V9-6). The
//   detail enters multiplicatively per channel,
//     fine_c = transfer_c * (1 + strength * clamp(D - K, -1, 1)),
//   with the SAME spatial detail for all four channels of the
//   scalar face (V9-8: density / temperature / fuel / burn are
//   handed over as components of one face at the same fineness).
//   K is the volume-weighted box average of D over the fine
//   cell's parent coarse cell, so the detail is mean-corrected
//   per coarse cell and the down-averaged result stays with the
//   transferred field up to the second-order terms the unit's
//   pre-registered tolerance derivation covers (V9-4). At
//   strength 0 the factor is exactly 1 and the result is the
//   pure transfer, bit-for-bit (V9-3). The factor stays in
//   [0, 2] at strength 1, so no channel can go negative.
// - Magnification (H-7): one step up the existing configuration
//   ladder (32 -> 48 -> 64 -> 96). 128 is layout-only in the
//   shipped tree (PYRO_GRID_RESOLUTIONS excludes it), so at 96
//   there is no target and the stage is inert; 128 is left to a
//   later unit.
//
// Everything here is pure data / arithmetic so the node
// test-suite can pin the conditions without a GPU. The GLSL
// twin is PYRO_GRID_UPREZ_FRAG in
// components/gpgpuShaderPyroGrid.ts; the pass orchestration is
// in components/gpgpuPyroGridPasses.ts.

import { PYRO_GRID_LAYOUTS, PYRO_GRID_RESOLUTIONS, pyroGridAtlasSize } from './pyroGrid';

/**
 * The grid resolution one step above `n` on the existing
 * configuration ladder, or null when there is none (n unknown,
 * or n = 96 — 128 is not selectable in the shipped tree).
 */
export function pyroUprezTargetResolution(n: number): number | null {
  const idx = PYRO_GRID_RESOLUTIONS.indexOf(n);
  if (idx < 0 || idx >= PYRO_GRID_RESOLUTIONS.length - 1) return null;
  return PYRO_GRID_RESOLUTIONS[idx + 1];
}

/** Clamp the detail strength key to [0, 1]; non-finite -> 0. */
export function clampPyroUprezStrength(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

/**
 * Resolve the detail seed key: a finite number is used as-is
 * (the hash domain is [0, 1024) per octave offset); anything
 * else resolves to 0.
 */
export function resolvePyroUprezSeed(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v;
}

// ---------------------------------------------------------------------------
// Field layout: a scalar-face field at resolution n is a
// Float32Array of n^3 * 4 values, cell index (z * n + y) * n + x,
// channels r = density, g = temperature, b = fuel, a = burn —
// the scalar atlas's channel assignment, unpicked from the
// atlas tiling.
// ---------------------------------------------------------------------------

export function pyroUprezCellIndex(n: number, x: number, y: number, z: number): number {
  return (z * n + y) * n + x;
}

function clampCellPos(p: number, n: number): number {
  return Math.min(n - 1, Math.max(0, p));
}

/** Trilinear sample of one channel under the cell-centre convention. */
export function pyroUprezSampleChannel(
  field: Float32Array,
  n: number,
  channel: number,
  px: number,
  py: number,
  pz: number,
): number {
  const cx = clampCellPos(px, n);
  const cy = clampCellPos(py, n);
  const cz = clampCellPos(pz, n);
  const bx = Math.floor(cx);
  const by = Math.floor(cy);
  const bz = Math.floor(cz);
  const fx = cx - bx;
  const fy = cy - by;
  const fz = cz - bz;
  const x1 = Math.min(bx + 1, n - 1);
  const y1 = Math.min(by + 1, n - 1);
  const z1 = Math.min(bz + 1, n - 1);
  const at = (x: number, y: number, z: number): number =>
    field[pyroUprezCellIndex(n, x, y, z) * 4 + channel];
  const c000 = at(bx, by, bz);
  const c100 = at(x1, by, bz);
  const c010 = at(bx, y1, bz);
  const c110 = at(x1, y1, bz);
  const c001 = at(bx, by, z1);
  const c101 = at(x1, by, z1);
  const c011 = at(bx, y1, z1);
  const c111 = at(x1, y1, z1);
  const x00 = c000 + (c100 - c000) * fx;
  const x10 = c010 + (c110 - c010) * fx;
  const x01 = c001 + (c101 - c001) * fx;
  const x11 = c011 + (c111 - c011) * fx;
  const y0 = x00 + (x10 - x00) * fy;
  const y1v = x01 + (x11 - x01) * fy;
  return y0 + (y1v - y0) * fz;
}

/**
 * The pure transfer: resample the coarse field (all four
 * channels) onto the fine grid. A fine cell centre at fine
 * position p sits at coarse position (p + 0.5) * (nC / nF) - 0.5.
 */
export function pyroUprezTransfer(
  coarse: Float32Array,
  nCoarse: number,
  nFine: number,
): Float32Array {
  const out = new Float32Array(nFine * nFine * nFine * 4);
  const ratio = nCoarse / nFine;
  for (let z = 0; z < nFine; z += 1) {
    const pz = (z + 0.5) * ratio - 0.5;
    for (let y = 0; y < nFine; y += 1) {
      const py = (y + 0.5) * ratio - 0.5;
      for (let x = 0; x < nFine; x += 1) {
        const px = (x + 0.5) * ratio - 0.5;
        const o = pyroUprezCellIndex(nFine, x, y, z) * 4;
        for (let c = 0; c < 4; c += 1) {
          out[o + c] = pyroUprezSampleChannel(coarse, nCoarse, c, px, py, pz);
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Detail generation (the replaceable stage — see the header).
// Deterministic value noise: an integer-lattice hash (the
// pyroShapeHash form, so the GLSL twin is the same arithmetic)
// with smoothstep interpolation, summed over octaves whose
// wavelengths are measured in COARSE cells. The noise argument
// u is the fine cell centre in coarse-cell units,
// u = (fineCell + 0.5) * (nC / nF) per axis.
// ---------------------------------------------------------------------------

// The octave table (calibrated at implementation time against
// the unit's pre-registered V9-4 tolerance — see the start
// record section 5-3 and the implementation record): the detail
// is the band the coarse grid cannot represent, so every
// wavelength is BELOW the coarse grid's Nyquist wavelength of
// 2 cells. A 2-cell octave was measured to break the V9-4 sum
// line: sitting at Nyquist, its within-cell trend couples to
// the field's own trend (the mean correction removes only the
// constant part), and it alone contributed ~1.4e-4 of sum drift
// on the F2 reference field against a 9.0e-5 line. The 0.5-cell
// octave's amplitude is trimmed for the same coupling at the
// 48 -> 64 step. The retained band (1 / 0.5 / 0.25 cells) keeps
// the detail's RMS within a few percent of the four-octave
// draft.
export const PYRO_UPREZ_OCTAVES: readonly { wavelength: number; amplitude: number; seedOffset: number }[] = [
  { wavelength: 1.0, amplitude: 0.3, seedOffset: 101 },
  { wavelength: 0.5, amplitude: 0.2, seedOffset: 202 },
  { wavelength: 0.25, amplitude: 0.16, seedOffset: 303 },
];

/** Lattice hash in [0, 1) — the GLSL twin is pyroUprezHash. */
export function pyroUprezHash(ix: number, iy: number, iz: number, seed: number): number {
  const raw = ix * 157 + iy * 311 + iz * 379 + seed * 743;
  return (((raw % 1024) + 1024) % 1024) / 1024;
}

/** One value-noise octave at position u (coarse-cell units). */
export function pyroUprezNoise(
  ux: number,
  uy: number,
  uz: number,
  wavelength: number,
  seed: number,
): number {
  const qx = ux / wavelength;
  const qy = uy / wavelength;
  const qz = uz / wavelength;
  const bx = Math.floor(qx);
  const by = Math.floor(qy);
  const bz = Math.floor(qz);
  const fx = qx - bx;
  const fy = qy - by;
  const fz = qz - bz;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const sz = fz * fz * (3 - 2 * fz);
  const at = (dx: number, dy: number, dz: number): number =>
    pyroUprezHash(bx + dx, by + dy, bz + dz, seed);
  const x00 = at(0, 0, 0) + (at(1, 0, 0) - at(0, 0, 0)) * sx;
  const x10 = at(0, 1, 0) + (at(1, 1, 0) - at(0, 1, 0)) * sx;
  const x01 = at(0, 0, 1) + (at(1, 0, 1) - at(0, 0, 1)) * sx;
  const x11 = at(0, 1, 1) + (at(1, 1, 1) - at(0, 1, 1)) * sx;
  const y0 = x00 + (x10 - x00) * sy;
  const y1 = x01 + (x11 - x01) * sy;
  return y0 + (y1 - y0) * sz;
}

/**
 * The detail field D at coarse-units position u, in [-1, 1]:
 * the centred octave sum. No time or frame input exists here
 * by construction (V9-5 / V9-6).
 */
export function pyroUprezDetailNoise(ux: number, uy: number, uz: number, seed: number): number {
  let d = 0;
  for (const octave of PYRO_UPREZ_OCTAVES) {
    d += octave.amplitude * (2 * pyroUprezNoise(ux, uy, uz, octave.wavelength, seed + octave.seedOffset) - 1);
  }
  return d;
}

/** D evaluated at every fine cell centre (length nF^3). */
export function pyroUprezDetailField(nCoarse: number, nFine: number, seed: number): Float32Array {
  const out = new Float32Array(nFine * nFine * nFine);
  const ratio = nCoarse / nFine;
  for (let z = 0; z < nFine; z += 1) {
    const uz = (z + 0.5) * ratio;
    for (let y = 0; y < nFine; y += 1) {
      const uy = (y + 0.5) * ratio;
      for (let x = 0; x < nFine; x += 1) {
        const ux = (x + 0.5) * ratio;
        out[pyroUprezCellIndex(nFine, x, y, z)] = pyroUprezDetailNoise(ux, uy, uz, seed);
      }
    }
  }
  return out;
}

// Per-axis overlap of fine cell i (covering [i/r, (i+1)/r) in
// coarse units, r = nF/nC) with coarse cell C (covering [C, C+1)).
function axisOverlap(i: number, coarseCell: number, ratio: number): number {
  const lo = Math.max(i * ratio, coarseCell);
  const hi = Math.min((i + 1) * ratio, coarseCell + 1);
  return Math.max(0, hi - lo);
}

/**
 * The mean field K: for every coarse cell, the volume-weighted
 * box average of the detail field D over that cell (weights =
 * fine-cell overlap volumes — the same box filter
 * pyroUprezDownAverage applies). Length nC^3.
 */
export function pyroUprezDetailMeanField(
  detail: Float32Array,
  nCoarse: number,
  nFine: number,
): Float32Array {
  const out = new Float32Array(nCoarse * nCoarse * nCoarse);
  const ratio = nCoarse / nFine; // coarse units per fine cell, per axis
  for (let cz = 0; cz < nCoarse; cz += 1) {
    const z0 = Math.floor(cz / ratio);
    const z1 = Math.min(nFine - 1, Math.ceil((cz + 1) / ratio) - 1);
    for (let cy = 0; cy < nCoarse; cy += 1) {
      const y0 = Math.floor(cy / ratio);
      const y1 = Math.min(nFine - 1, Math.ceil((cy + 1) / ratio) - 1);
      for (let cx = 0; cx < nCoarse; cx += 1) {
        const x0 = Math.floor(cx / ratio);
        const x1 = Math.min(nFine - 1, Math.ceil((cx + 1) / ratio) - 1);
        let sum = 0;
        let weight = 0;
        for (let z = z0; z <= z1; z += 1) {
          const wz = axisOverlap(z, cz, ratio);
          if (wz <= 0) continue;
          for (let y = y0; y <= y1; y += 1) {
            const wy = axisOverlap(y, cy, ratio);
            if (wy <= 0) continue;
            for (let x = x0; x <= x1; x += 1) {
              const wx = axisOverlap(x, cx, ratio);
              if (wx <= 0) continue;
              const w = wx * wy * wz;
              sum += w * detail[pyroUprezCellIndex(nFine, x, y, z)];
              weight += w;
            }
          }
        }
        out[pyroUprezCellIndex(nCoarse, cx, cy, cz)] = weight > 0 ? sum / weight : 0;
      }
    }
  }
  return out;
}

/**
 * K packed into the coarse atlas tiling (RGBA float data,
 * K in the r channel, other channels 0) — the DataTexture the
 * uprez pass fetches the parent cell's mean from. Null when
 * the coarse resolution has no atlas layout.
 */
export function pyroUprezDetailMeanAtlasData(
  nCoarse: number,
  nFine: number,
  seed: number,
): Float32Array | null {
  const layout = PYRO_GRID_LAYOUTS[nCoarse];
  const size = pyroGridAtlasSize(nCoarse);
  if (!layout || !size) return null;
  const mean = pyroUprezDetailMeanField(pyroUprezDetailField(nCoarse, nFine, seed), nCoarse, nFine);
  const out = new Float32Array(size.width * size.height * 4);
  for (let z = 0; z < nCoarse; z += 1) {
    const tileX = z % layout.cols;
    const tileY = Math.floor(z / layout.cols);
    for (let y = 0; y < nCoarse; y += 1) {
      for (let x = 0; x < nCoarse; x += 1) {
        const px = tileX * nCoarse + x;
        const py = tileY * nCoarse + y;
        out[(py * size.width + px) * 4] = mean[pyroUprezCellIndex(nCoarse, x, y, z)];
      }
    }
  }
  return out;
}

/**
 * The full uprez stage on CPU fields: transfer, then the
 * multiplicative mean-corrected detail at the given strength.
 * At strength 0 the result is exactly the transfer (V9-3).
 * The parent of a fine cell is the coarse cell containing the
 * fine cell's centre.
 */
export function pyroUprezApply(
  transferred: Float32Array,
  nCoarse: number,
  nFine: number,
  strength: number,
  seed: number,
): Float32Array {
  const s = clampPyroUprezStrength(strength);
  if (s === 0) return transferred;
  const detail = pyroUprezDetailField(nCoarse, nFine, seed);
  const mean = pyroUprezDetailMeanField(detail, nCoarse, nFine);
  const out = new Float32Array(transferred.length);
  const ratio = nCoarse / nFine;
  for (let z = 0; z < nFine; z += 1) {
    const parentZ = Math.min(nCoarse - 1, Math.floor((z + 0.5) * ratio));
    for (let y = 0; y < nFine; y += 1) {
      const parentY = Math.min(nCoarse - 1, Math.floor((y + 0.5) * ratio));
      for (let x = 0; x < nFine; x += 1) {
        const parentX = Math.min(nCoarse - 1, Math.floor((x + 0.5) * ratio));
        const idx = pyroUprezCellIndex(nFine, x, y, z);
        const k = mean[pyroUprezCellIndex(nCoarse, parentX, parentY, parentZ)];
        const corrected = Math.min(1, Math.max(-1, detail[idx] - k));
        const factor = 1 + s * corrected;
        const o = idx * 4;
        out[o] = transferred[o] * factor;
        out[o + 1] = transferred[o + 1] * factor;
        out[o + 2] = transferred[o + 2] * factor;
        out[o + 3] = transferred[o + 3] * factor;
      }
    }
  }
  return out;
}

/**
 * The down-average: volume-weighted box average of a fine
 * field back onto the coarse grid (the V9-4 measurement
 * operator; the weights are the fine-cell overlap volumes).
 */
export function pyroUprezDownAverage(
  fine: Float32Array,
  nCoarse: number,
  nFine: number,
): Float32Array {
  const out = new Float32Array(nCoarse * nCoarse * nCoarse * 4);
  const ratio = nCoarse / nFine;
  for (let cz = 0; cz < nCoarse; cz += 1) {
    const z0 = Math.floor(cz / ratio);
    const z1 = Math.min(nFine - 1, Math.ceil((cz + 1) / ratio) - 1);
    for (let cy = 0; cy < nCoarse; cy += 1) {
      const y0 = Math.floor(cy / ratio);
      const y1 = Math.min(nFine - 1, Math.ceil((cy + 1) / ratio) - 1);
      for (let cx = 0; cx < nCoarse; cx += 1) {
        const x0 = Math.floor(cx / ratio);
        const x1 = Math.min(nFine - 1, Math.ceil((cx + 1) / ratio) - 1);
        let weight = 0;
        const acc = [0, 0, 0, 0];
        for (let z = z0; z <= z1; z += 1) {
          const wz = axisOverlap(z, cz, ratio);
          if (wz <= 0) continue;
          for (let y = y0; y <= y1; y += 1) {
            const wy = axisOverlap(y, cy, ratio);
            if (wy <= 0) continue;
            for (let x = x0; x <= x1; x += 1) {
              const wx = axisOverlap(x, cx, ratio);
              if (wx <= 0) continue;
              const w = wx * wy * wz;
              const o = pyroUprezCellIndex(nFine, x, y, z) * 4;
              for (let c = 0; c < 4; c += 1) acc[c] += w * fine[o + c];
              weight += w;
            }
          }
        }
        const o = pyroUprezCellIndex(nCoarse, cx, cy, cz) * 4;
        if (weight > 0) {
          for (let c = 0; c < 4; c += 1) out[o + c] = acc[c] / weight;
        }
      }
    }
  }
  return out;
}

/**
 * The stage's entry point on CPU fields: the fine field and
 * its resolution, or null when the coarse resolution has no
 * step up (the stage is inert there — H-7's 128 disposition).
 */
export function pyroUprezField(
  coarse: Float32Array,
  nCoarse: number,
  strength: number,
  seed: number,
): { field: Float32Array; resolution: number } | null {
  const nFine = pyroUprezTargetResolution(nCoarse);
  if (nFine === null) return null;
  const transferred = pyroUprezTransfer(coarse, nCoarse, nFine);
  return {
    field: pyroUprezApply(transferred, nCoarse, nFine, strength, resolvePyroUprezSeed(seed)),
    resolution: nFine,
  };
}
