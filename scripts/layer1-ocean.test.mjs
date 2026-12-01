// Layer-1 test: ocean generator (stage 1) — the field
// generation is deterministic; the wave height honestly
// controls the field's standard deviation; a hand-built
// single-mode spectrum reproduces the analytic wave
// (amplitude, wavelength, period); the sampling mouths
// (height / buoyancy / flow) behave as documented.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'ocean-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.ocean-entry.ts'), `
export {
  buildOceanSpectrum, oceanHeightFieldAt, sampleOceanHeight, sampleOceanSlope,
  oceanBuoyancy, oceanSurfaceFlow, resolveOceanParams, oceanActive, OCEAN_GRAVITY,
} from '${ROOT}/lib/gpgpuOcean';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.ocean-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

const PARAMS = { size: 64, extent: 20, windSpeed: 10, windDirectionDeg: 0, waveHeight: 0.5, seed: 3 };
const std = (field) => {
  let mean = 0;
  for (const v of field) mean += v;
  mean /= field.length;
  let s = 0;
  for (const v of field) s += (v - mean) * (v - mean);
  return Math.sqrt(s / field.length);
};

// ── Generation ─────────────────────────────────────────
{
  const a = M.buildOceanSpectrum(PARAMS);
  const b = M.buildOceanSpectrum(PARAMS);
  ok(a.h0.every((v, i) => v === b.h0[i]), 'the spectrum is deterministic for a parameter set');
  const field = M.oceanHeightFieldAt(a, 0);
  ok(near(std(field), 0.5, 0.03), `the wave height controls the field's standard deviation (got ${std(field).toFixed(3)})`);
  const later = M.oceanHeightFieldAt(a, 2.5);
  ok(!field.every((v, i) => v === later[i]), 'time advances the field');
  // A single finite realisation's variance oscillates in
  // time (the Phillips energy sits in a few low modes);
  // the invariant is the time/ensemble average. Assert
  // the average over times and seeds stays at the target.
  let acc = 0;
  let count = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const s = M.buildOceanSpectrum({ ...PARAMS, seed });
    for (const t of [0, 0.7, 1.9, 3.4]) { acc += std(M.oceanHeightFieldAt(s, t)); count += 1; }
  }
  ok(near(acc / count, 0.5, 0.15), `the time/ensemble average standard deviation stays at the wave height (got ${(acc / count).toFixed(3)})`);
  const calm = M.buildOceanSpectrum({ ...PARAMS, waveHeight: 0 });
  ok(std(M.oceanHeightFieldAt(calm, 0)) < 1e-6, 'wave height 0 generates a flat sea');
}

// ── Single-mode analytic wave ──────────────────────────
{
  const size = 64;
  const extent = 20;
  const spectrum = {
    params: { size, extent, windSpeed: 10, windDirectionDeg: 0, waveHeight: 1, seed: 1 },
    h0: new Float32Array(size * size * 2),
    omega: new Float32Array(size * size),
    kx: new Float32Array(size * size),
    kz: new Float32Array(size * size),
  };
  // One mode: 4 wavelengths across the patch, travelling +x.
  const i0 = 4;
  const k = (2 * Math.PI * i0) / extent;
  const C = 100;
  // One spike only: the evolution formula itself adds
  // the conjugate mirror term, giving (2C/N^2) cos(kx + wt).
  spectrum.h0[i0 * 2] = C; // cell (i=4, j=0)
  spectrum.omega[i0] = Math.sqrt(M.OCEAN_GRAVITY * k);
  spectrum.omega[size - i0] = Math.sqrt(M.OCEAN_GRAVITY * k);
  const amp = (2 * C) / (size * size);
  const field0 = M.oceanHeightFieldAt(spectrum, 0);
  let maxAbs = 0;
  for (const v of field0) maxAbs = Math.max(maxAbs, Math.abs(v));
  ok(near(maxAbs, amp, amp * 0.02), `the single mode's amplitude is 2C/N^2 (got ${maxAbs.toFixed(4)} vs ${amp.toFixed(4)})`);
  // Wavelength: sampling one wavelength apart agrees.
  const cell = extent / size;
  const x0 = -extent / 2 + 0.5 * cell;
  const wavelength = extent / i0;
  const h1 = M.sampleOceanHeight(field0, size, extent, x0, 0);
  const h2 = M.sampleOceanHeight(field0, size, extent, x0 + wavelength, 0);
  ok(near(h1, h2, 1e-4), 'the field is periodic with the mode wavelength');
  // Period: half a period later the field negates.
  const T = (2 * Math.PI) / spectrum.omega[i0];
  const fieldHalf = M.oceanHeightFieldAt(spectrum, T / 2);
  let worst = 0;
  for (let i = 0; i < field0.length; i++) worst = Math.max(worst, Math.abs(field0[i] + fieldHalf[i]));
  ok(worst < amp * 0.02, 'half a period later the wave is negated (the dispersion relation drives time)');
  // Sampling at a grid node returns the field value.
  const nodeValue = field0[3 * size + 5];
  const sampled = M.sampleOceanHeight(field0, size, extent, -extent / 2 + 5.5 * cell, -extent / 2 + 3.5 * cell);
  ok(near(sampled, nodeValue, 1e-5), 'sampling at a grid node returns the field value');
}

// ── Particle connection ────────────────────────────────
{
  const spectrum = M.buildOceanSpectrum(PARAMS);
  const field = M.oceanHeightFieldAt(spectrum, 1);
  const surface = M.sampleOceanHeight(field, 64, 20, 2, 3);
  const below = M.oceanBuoyancy(field, 64, 20, { x: 2, y: surface - 0.4, z: 3 }, 2);
  ok(near(below.depth, 0.4, 1e-6) && near(below.forceY, 0.8, 1e-6), 'a submerged point gets depth x strength of upward supply');
  const above = M.oceanBuoyancy(field, 64, 20, { x: 2, y: surface + 1, z: 3 }, 2);
  ok(above.depth < 0 && above.forceY === 0, 'a point above the surface gets no buoyancy');
  const flow = M.oceanSurfaceFlow(field, 64, 20, PARAMS, 2, 3);
  ok(flow.x > 0, 'the surface flow carries the wind drift (+x for a 0-degree wind)');
  const slope = M.sampleOceanSlope(field, 64, 20, 2, 3);
  ok(Number.isFinite(slope.dx) && Number.isFinite(slope.dz), 'the slope sampling is finite');
}

// ── Resolution + defaults ──────────────────────────────
{
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuOceanEnabled === false && M.oceanActive(d) === false, 'the ocean is off by default');
  const p = M.resolveOceanParams(d);
  ok(p.size === 128 && p.extent === 20 && p.waveHeight === 0.5, 'the defaults resolve (128 grid, extent 20, height 0.5)');
  const bad = M.resolveOceanParams({ ...d, gpgpuOceanGridSize: 100 });
  ok(bad.size === 128, 'a non-FFT grid size falls back to 128');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
