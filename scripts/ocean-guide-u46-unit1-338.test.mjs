// U4-6 unit 1 (CC 338) — ocean source extension + F12
// guide field + path disposal.
//
// Pins the unit's completion conditions:
//   1. the source's new fields (displacement, water
//      velocity) are the same function of (config, seed,
//      time) as the height field — same values on repeat
//      evaluation and on time-skip evaluation;
//   2. one wave's measured speed and direction match
//      the source's own dispersion (crest travels -x
//      for a +x mode), and the water velocity at the
//      crest is the orbital value -omega * height in
//      the direction of travel; the displacement's
//      time derivative IS the velocity field (the sign
//      conventions, measured);
//   3. height / velocity / displacement are continuous
//      across the patch seam (the wrap);
//   4. the guide reaches the grid under the
//      pre-registered band (full <= 2 cells, cosine
//      fade over 4, 0 from 6): band cells move toward
//      the target by the band weight, interior cells
//      and above-surface / air cells do not move, the
//      input is not mutated;
//   5. the guide moves no water: chi is untouched;
//   6. path disposal: with the ocean standing, a
//      WebGPU request resolves to the WebGL route with
//      'ocean' among the unsupported features; with
//      the ocean off the same request stays WebGPU.
// The GPU guide stage itself is pinned by the twin's
// shared form (lib/flip3dOceanGuide.ts is the shader's
// arithmetic in CPU form) plus the wiring checks in
// the related suites.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(path.join(tmpdir(), 'ocean-guide-u46-'));
const entryPath = path.join(root, 'scripts', '.ocean-guide-u46-unit1-338-entry.ts');
const bundlePath = path.join(work, 'bundle.mjs');
writeFileSync(entryPath, `
export {
  buildOceanSpectrum, resolveOceanParams, oceanActive,
  oceanHeightFieldAt, oceanDisplacementFieldAt, oceanWaterVelocityFieldAt,
  oceanTimeDerivativeSpectrumAt, sampleOceanHeight, sampleOceanDisplacement,
  sampleOceanWaterVelocity, packOceanGuideTextureData, createOceanDerivativeScratch,
} from '../lib/gpgpuOcean.ts';
export {
  flip3dOceanGuideBandWeight, buildFlip3dOceanGuideTargetAt, applyFlip3dOceanGuide,
  FLIP3D_OCEAN_GUIDE_BAND_FULL_CELLS, FLIP3D_OCEAN_GUIDE_BAND_FADE_CELLS,
} from '../lib/flip3dOceanGuide.ts';
export { getWebgpuComputeCapabilityReport } from '../lib/webgpuComputeFoundation.ts';
export { resolveGpgpuExecutionFoundation } from '../lib/gpgpuExecutionFoundation.ts';
export { DEFAULT_CONFIG } from '../lib/appStateConfigDefaults.ts';
`);
try {
  execFileSync(path.join(root, 'node_modules', '.bin', 'esbuild'), [
    entryPath, '--bundle', '--platform=node', '--format=esm', `--outfile=${bundlePath}`,
  ], { cwd: root, stdio: 'pipe' });
} finally {
  rmSync(entryPath, { force: true });
}
const M = await import(bundlePath);

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const near = (a, b, eps, msg) => ok(Math.abs(a - b) <= eps, `${msg}: |${a} - ${b}| > ${eps}`);

const params = M.resolveOceanParams({ ...M.DEFAULT_CONFIG, gpgpuOceanEnabled: true });
const spec = M.buildOceanSpectrum(params);
const size = params.size;
const cell = (arr, x, z) => arr[z * size + x];

// ---- 1. determinism / time-skip ------------------------------------------
{
  const spec2 = M.buildOceanSpectrum(params);
  const h1 = M.oceanHeightFieldAt(spec, 1.234);
  const h2 = M.oceanHeightFieldAt(spec2, 1.234);
  ok(h1.every((v, i) => v === h2[i]), 'same config+seed -> bit-identical height field');
  const v1 = M.oceanWaterVelocityFieldAt(spec, 1.234);
  // Time-skip: evaluate intermediate times first; the
  // value at t must not depend on the path taken.
  M.oceanWaterVelocityFieldAt(spec, 0.5);
  M.oceanWaterVelocityFieldAt(spec, 1.0);
  const v2 = M.oceanWaterVelocityFieldAt(spec, 1.234);
  ok(v1.velX.every((v, i) => v === v2.velX[i])
    && v1.velY.every((v, i) => v === v2.velY[i])
    && v1.velZ.every((v, i) => v === v2.velZ[i]),
    'water velocity is a pure function of time (time-skip safe)');
  const d1 = M.oceanDisplacementFieldAt(spec, 0.777);
  const d2 = M.oceanDisplacementFieldAt(spec, 0.777);
  ok(d1.dispX.every((v, i) => v === d2.dispX[i]) && d1.dispZ.every((v, i) => v === d2.dispZ[i]),
    'displacement field is deterministic');
}

// ---- 2. one wave: direction, speed, crest velocity, dD/dt = U ------------
{
  const s2 = M.buildOceanSpectrum(M.resolveOceanParams({
    ...M.DEFAULT_CONFIG, gpgpuOceanEnabled: true, gpgpuOceanGridSize: 64,
  }));
  // Single mode: (i=4, j=0) with h0 = 1, everything
  // else zeroed — the conjugate term vanishes, leaving
  // one travelling wave. (h0 is interleaved complex:
  // re at 2*zi, im at 2*zi + 1, zi = j*size + i.)
  s2.h0.fill(0);
  s2.h0[2 * (0 * 64 + 4)] = 1;
  const k = (2 * Math.PI * 4) / s2.params.extent;
  const omega = Math.sqrt(9.81 * k);
  const crestX = (t, nearX) => {
    const h = M.oceanHeightFieldAt(s2, t);
    // The mode repeats every 16 cells (four identical
    // crests), so track the crest inside a window
    // around the previous position.
    let best = nearX; let bestV = -Infinity;
    for (let o = -8; o <= 8; o += 1) {
      const x = ((nearX + o) % 64 + 64) % 64;
      if (cell(h, x, 0) > bestV) { bestV = cell(h, x, 0); best = x; }
    }
    return best;
  };
  const h0f = M.oceanHeightFieldAt(s2, 0);
  let x0 = 0;
  for (let x = 1; x < 64; x += 1) if (cell(h0f, x, 0) > cell(h0f, x0, 0)) x0 = x;
  const dt = 0.5;
  let dx = crestX(dt, x0) - x0;
  if (dx > 32) dx -= 64;
  if (dx < -32) dx += 64;
  ok(dx < 0, `the crest travels -x for a +x mode (dx=${dx} cells)`);
  const speed = Math.abs(dx) * (s2.params.extent / 64) / dt;
  near(speed, omega / k, (s2.params.extent / 64) / dt, 'crest speed matches omega/k within one cell of quantisation');
  // Crest orbital velocity: Ux = -omega * H at the
  // crest (the surface water moves with the wave).
  const h = M.oceanHeightFieldAt(s2, 0);
  const v = M.oceanWaterVelocityFieldAt(s2, 0);
  let worst = 0;
  for (let x = 0; x < 64; x += 1) {
    worst = Math.max(worst, Math.abs(cell(v.velX, x, 0) + omega * cell(h, x, 0)));
  }
  ok(worst < 1e-4, `Ux = -omega*H along the wave (worst ${worst})`);
  // dD/dt = U and dH/dt = W by finite difference.
  const ta = 0.31; const tb = 0.3105;
  const da = M.oceanDisplacementFieldAt(s2, ta);
  const db = M.oceanDisplacementFieldAt(s2, tb);
  const vm = M.oceanWaterVelocityFieldAt(s2, (ta + tb) / 2);
  const ha = M.oceanHeightFieldAt(s2, ta);
  const hb = M.oceanHeightFieldAt(s2, tb);
  let errD = 0; let errH = 0;
  for (let i = 0; i < 64 * 64; i += 1) {
    errD = Math.max(errD, Math.abs((db.dispX[i] - da.dispX[i]) / (tb - ta) - vm.velX[i]));
    errH = Math.max(errH, Math.abs((hb[i] - ha[i]) / (tb - ta) - vm.velY[i]));
  }
  ok(errD < 2e-3, `d(dispX)/dt = velX (err ${errD})`);
  ok(errH < 2e-3, `d(height)/dt = velY (err ${errH})`);
  // The packed guide texture carries exactly the
  // velocity field and the height field.
  const packed = M.packOceanGuideTextureData(s2, 0.4);
  const vv = M.oceanWaterVelocityFieldAt(s2, 0.4);
  const hh = M.oceanHeightFieldAt(s2, 0.4);
  let packOk = true;
  for (let i = 0; i < 64 * 64; i += 1) {
    if (packed.data[i * 4] !== vv.velX[i] || packed.data[i * 4 + 1] !== vv.velY[i]
      || packed.data[i * 4 + 2] !== vv.velZ[i] || packed.data[i * 4 + 3] !== hh[i]) packOk = false;
  }
  ok(packOk, 'guide pack = (velX, velY, velZ, height) texel for texel');
}

// ---- 3. seam continuity ----------------------------------------------------
{
  const maxStep = (sample) => {
    let worst = 0;
    for (let i = 0; i < 200; i += 1) {
      const u = i / 200;
      worst = Math.max(worst, Math.abs(sample(u + 1 / (2 * size)) - sample(u)));
    }
    return worst;
  };
  const seamJump = (sample) => Math.abs(sample(1 - 1 / (4 * size)) - sample(1 / (4 * size)));
  const hF = M.oceanHeightFieldAt(spec, 0.9);
  const vF = M.oceanWaterVelocityFieldAt(spec, 0.9);
  const dF = M.oceanDisplacementFieldAt(spec, 0.9);
  const at = (u) => [(u - 0.5) * params.extent, (0.37 - 0.5) * params.extent];
  for (const [name, sample] of [
    ['height', (u) => M.sampleOceanHeight(hF, size, params.extent, ...at(u))],
    ['velX', (u) => M.sampleOceanWaterVelocity(vF, size, params.extent, ...at(u)).x],
    ['velY', (u) => M.sampleOceanWaterVelocity(vF, size, params.extent, ...at(u)).y],
    ['dispX', (u) => M.sampleOceanDisplacement(dF, size, params.extent, ...at(u)).x],
  ]) {
    ok(seamJump(sample) <= 3 * maxStep(sample) + 1e-9,
      `${name} is continuous across the seam (jump ${seamJump(sample)} vs step ${maxStep(sample)})`);
  }
}

// ---- 4/5. the guide on the CPU twin ---------------------------------------
{
  ok(M.FLIP3D_OCEAN_GUIDE_BAND_FULL_CELLS === 2 && M.FLIP3D_OCEAN_GUIDE_BAND_FADE_CELLS === 4,
    'pre-registered band constants (full 2, fade 4)');
  const n = 32;
  const expectW = [1, 1, 1, 0.5 * (1 + Math.cos(Math.PI / 4)), 0.5, 0.5 * (1 + Math.cos(3 * Math.PI / 4)), 0, 0, 0];
  for (let d = 0; d <= 8; d += 1) {
    near(M.flip3dOceanGuideBandWeight(d, 16, n), expectW[d], 1e-12, `band weight at d=${d}`);
    near(M.flip3dOceanGuideBandWeight(16, d, n), expectW[d], 1e-12, `band weight at d=${d} (z side)`);
  }
  // Target from the real source at a fixed time.
  const t = 0.9;
  const heights = M.oceanHeightFieldAt(spec, t);
  const vel = M.oceanWaterVelocityFieldAt(spec, t);
  const halfExtent = 2;
  const target = M.buildFlip3dOceanGuideTargetAt(spec, heights, vel, n, halfExtent);
  const cellWorld = (2 * halfExtent) / n;
  // The target's surface and velocity at a column
  // equal the source's sampled values there.
  const cx = 3; const cz = 16;
  const wx = (cx + 0.5 - n / 2) * cellWorld;
  const wz = (cz + 0.5 - n / 2) * cellWorld;
  const sampledH = M.sampleOceanHeight(heights, size, params.extent, wx, wz);
  near(target.surfaceY[cz * n + cx], sampledH, Math.abs(sampledH) * 0.2 + 0.05,
    'guide target surface follows the source height at the column');
  const sampledV = M.sampleOceanWaterVelocity(vel, size, params.extent, wx, wz);
  near(target.velX[cz * n + cx], sampledV.x / cellWorld, Math.abs(sampledV.x / cellWorld) * 0.25 + 0.5,
    'guide target velocity is the source water velocity in cells/second');

  const total = n * n * n;
  const chi = new Float32Array(total).fill(1);
  const gridVel = new Float32Array(total * 3);
  const chiBefore = Float32Array.from(chi);
  const out = M.applyFlip3dOceanGuide(gridVel, chi, n, target);
  ok(out !== gridVel, 'the guide returns a new array');
  ok(gridVel.every((v) => v === 0), 'the input velocity is not mutated');
  ok(chi.every((v, i) => v === chiBefore[i]), 'the guide moves no water (chi untouched)');
  const idx = (x, y, z) => (z * n + y) * n + x;
  let bandNum = 0; let bandDen = 0; let bandCells = 0;
  let interiorMoved = 0; let aboveMoved = 0;
  for (let z = 0; z < n; z += 1) for (let x = 0; x < n; x += 1) {
    const w = M.flip3dOceanGuideBandWeight(x, z, n);
    const surf = target.surfaceY[z * n + x];
    for (let y = 0; y < n; y += 1) {
      const worldY = (y + 0.5 - n / 2) * cellWorld;
      const c = idx(x, y, z);
      const dv = Math.hypot(out[c * 3], out[c * 3 + 1], out[c * 3 + 2]);
      if (worldY >= surf) { if (dv !== 0) aboveMoved += 1; continue; }
      if (w > 0) {
        const tu = Math.hypot(target.velX[z * n + x], target.velY[z * n + x], target.velZ[z * n + x]);
        if (tu > 1e-6) { bandNum += dv; bandDen += tu; bandCells += 1; }
      } else if (dv !== 0) interiorMoved += 1;
    }
  }
  ok(bandCells > 100, `band cells exercised (${bandCells})`);
  ok(bandDen > 0 && bandNum / bandDen >= 0.5,
    `band reach: mean |dv| / mean |target| = ${(bandNum / bandDen).toFixed(4)} >= 0.50 (stage-1 form A line)`);
  ok(interiorMoved === 0, 'interior cells (band weight 0) do not move');
  ok(aboveMoved === 0, 'cells at/above the sea surface do not move');
  // Air cells never move even inside the band.
  const chi2 = Float32Array.from(chi);
  chi2[idx(1, 1, 16)] = 0.2;
  const out2 = M.applyFlip3dOceanGuide(gridVel, chi2, n, target);
  const ac = idx(1, 1, 16);
  ok(out2[ac * 3] === 0 && out2[ac * 3 + 1] === 0 && out2[ac * 3 + 2] === 0, 'air cells (chi < 0.5) do not move');
}

// ---- 6. path disposal -------------------------------------------------------
{
  const on = { ...M.DEFAULT_CONFIG, gpgpuEnabled: true, gpgpuExecutionPreference: 'webgpu', gpgpuOceanEnabled: true };
  ok(M.oceanActive(on), 'ocean stands with the ocean switch on');
  const report = M.getWebgpuComputeCapabilityReport(on, { webgpuAvailable: true });
  ok(report.requestedFeatures.includes('ocean'), "capability report requests 'ocean' while the ocean stands");
  ok(!report.supportedFeatures.includes('ocean'), "'ocean' is declared unsupported on the WGSL side");
  const resolved = M.resolveGpgpuExecutionFoundation(on, { webgpuAvailable: true });
  ok(resolved.requestedBackend === 'webgpu-compute', 'WebGPU was requested');
  ok(resolved.backend === 'webgl-gpgpu', 'ocean + WebGPU request falls back to the WebGL route');
  ok(resolved.unsupportedFeatures.includes('ocean'), "the fallback names 'ocean' as the unsupported feature");
  const off = { ...on, gpgpuOceanEnabled: false };
  const resolvedOff = M.resolveGpgpuExecutionFoundation(off, { webgpuAvailable: true });
  ok(!resolvedOff.unsupportedFeatures.includes('ocean'), "no 'ocean' gap with the ocean off");
  ok(resolvedOff.backend === 'webgpu-compute', 'the same request stays on WebGPU with the ocean off');
}

console.log(`ocean-guide-u46-unit1-338: ${checks} checks ALL PASS`);
