/**
 * Tests for the Ki-4 M-2 Hermite sampler (isolated).
 * Run: ../run-tests.sh  (esbuild bundle + node)
 *
 * Cases required by the slice brief:
 *   (1) endpoint agreement at integer frames
 *   (2) uniform straight-line motion: hermite == linear == analytic
 *   (3) accelerating trajectory: hermite closer to the analytic
 *       truth than linear (errors reported numerically)
 *   (4) morton_sorted forces nearest
 * Plus one extra guard:
 *   (5) id_preserved without a velocity channel falls back to linear
 */
import {
  sampleHermiteAtFrame, resolveSamplerMode,
  type HermiteCacheLike,
} from '../lib/hermiteSampler.ts';

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) failures++;
}
function maxAbsDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

/* ---------- (1) endpoint agreement ---------- */
{
  const count = 5; const fps = 30; const frames = 7;
  const positions: Float32Array[] = []; const velocities: Float32Array[] = [];
  const orientations: Float32Array[] = [];
  for (let f = 0; f < frames; f++) {
    const p = new Float32Array(count * 3); const v = new Float32Array(count * 3);
    const q = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      p[i * 3] = Math.sin(f * 1.3 + i); p[i * 3 + 1] = f * 0.7 - i * 2; p[i * 3 + 2] = Math.cos(f + i * 0.5) * 3;
      v[i * 3] = Math.cos(f * 1.3 + i) * 1.3 * fps / fps; v[i * 3 + 1] = 0.7; v[i * 3 + 2] = -Math.sin(f + i * 0.5) * 3;
      const ang = f * 0.11 + i * 0.05;
      q[i * 4] = 0; q[i * 4 + 1] = Math.sin(ang / 2); q[i * 4 + 2] = 0; q[i * 4 + 3] = Math.cos(ang / 2);
    }
    positions.push(p); velocities.push(v); orientations.push(q);
  }
  const cache: HermiteCacheLike = {
    fps, count, ordering: 'id_preserved', interpolation: 'hermite',
    positions, velocities, orientations,
  };
  let worstP = 0; let worstV = 0; let worstQ = 0;
  for (let f = 0; f < frames; f++) {
    const s = sampleHermiteAtFrame(cache, f);
    worstP = Math.max(worstP, maxAbsDiff(s.positions, positions[f]));
    worstV = Math.max(worstV, maxAbsDiff(s.velocities, velocities[f]));
    worstQ = Math.max(worstQ, maxAbsDiff(s.orientations, orientations[f]));
  }
  check('(1) endpoints: positions', worstP < 1e-5, `max|diff| over all frames = ${worstP.toExponential(3)}`);
  check('(1) endpoints: velocities (hermite derivative)', worstV < 1e-4, `max|diff| = ${worstV.toExponential(3)}`);
  check('(1) endpoints: orientations (slerp)', worstQ < 1e-5, `max|diff| = ${worstQ.toExponential(3)}`);
}

/* ---------- (2) uniform straight-line motion ---------- */
{
  const count = 3; const fps = 24; const frames = 9;
  const p0 = [1, -2, 0.5]; const vel = [2.5, -1, 4]; // per second, constant
  const positions: Float32Array[] = []; const velocities: Float32Array[] = [];
  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    const p = new Float32Array(count * 3); const v = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < 3; c++) {
        p[i * 3 + c] = p0[c] + vel[c] * t + i * 10;
        v[i * 3 + c] = vel[c];
      }
    }
    positions.push(p); velocities.push(v);
  }
  const base: HermiteCacheLike = {
    fps, count, ordering: 'id_preserved', interpolation: 'hermite',
    positions, velocities, orientations: null,
  };
  let worstVsAnalytic = 0; let worstVsLinear = 0;
  for (let k = 0; k <= 200; k++) {
    const ff = (frames - 1) * (k / 200);
    const t = ff / fps;
    const sH = sampleHermiteAtFrame(base, ff);
    const sL = sampleHermiteAtFrame({ ...base, interpolation: 'linear' }, ff);
    worstVsLinear = Math.max(worstVsLinear, maxAbsDiff(sH.positions, sL.positions));
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < 3; c++) {
        const truth = p0[c] + vel[c] * t + i * 10;
        worstVsAnalytic = Math.max(worstVsAnalytic, Math.abs(sH.positions[i * 3 + c] - truth));
      }
    }
  }
  check('(2) uniform motion: hermite == analytic', worstVsAnalytic < 1e-5, `max err over 201 subframe samples = ${worstVsAnalytic.toExponential(3)}`);
  check('(2) uniform motion: hermite == linear', worstVsLinear < 1e-5, `max|diff| = ${worstVsLinear.toExponential(3)}`);
}

/* ---------- (3) accelerating trajectory: hermite vs linear ---------- */
{
  // Analytic truth: x = t^2, y = 0.25*t^4, z = 2*sin(t)  (per particle,
  // offset/scaled). Quartic + sinusoid => hermite is NOT exact, so the
  // comparison is honest; quadratic alone would be reproduced exactly.
  const fps = 8; const duration = 2; const frames = Math.round(fps * duration) + 1;
  const count = 4;
  const truth = (t: number, i: number): [number, number, number] => [
    t * t + i * 3,
    0.25 * t ** 4 - i,
    2 * Math.sin(t + i * 0.7),
  ];
  const truthVel = (t: number, i: number): [number, number, number] => [
    2 * t,
    t ** 3,
    2 * Math.cos(t + i * 0.7),
  ];
  const positions: Float32Array[] = []; const velocities: Float32Array[] = [];
  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    const p = new Float32Array(count * 3); const v = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const [x, y, z] = truth(t, i); const [vx, vy, vz] = truthVel(t, i);
      p.set([x, y, z], i * 3); v.set([vx, vy, vz], i * 3);
    }
    positions.push(p); velocities.push(v);
  }
  const base: HermiteCacheLike = {
    fps, count, ordering: 'id_preserved', interpolation: 'hermite',
    positions, velocities, orientations: null,
  };
  let sumLin = 0; let sumHer = 0; let maxLin = 0; let maxHer = 0; let n = 0;
  // Sub-frame instants only (skip exact frame times, where both are exact).
  for (let k = 0; k < 800; k++) {
    const ff = (frames - 1) * ((k + 0.5) / 800);
    const t = ff / fps;
    const sH = sampleHermiteAtFrame(base, ff);
    const sL = sampleHermiteAtFrame({ ...base, interpolation: 'linear' }, ff);
    for (let i = 0; i < count; i++) {
      const [x, y, z] = truth(t, i);
      const eH = Math.hypot(sH.positions[i * 3] - x, sH.positions[i * 3 + 1] - y, sH.positions[i * 3 + 2] - z);
      const eL = Math.hypot(sL.positions[i * 3] - x, sL.positions[i * 3 + 1] - y, sL.positions[i * 3 + 2] - z);
      sumHer += eH; sumLin += eL; maxHer = Math.max(maxHer, eH); maxLin = Math.max(maxLin, eL); n++;
    }
  }
  const meanLin = sumLin / n; const meanHer = sumHer / n;
  console.log(`      (3) samples=${n}  linear: mean=${meanLin.toExponential(4)} max=${maxLin.toExponential(4)}  hermite: mean=${meanHer.toExponential(4)} max=${maxHer.toExponential(4)}  improvement mean=${(meanLin / meanHer).toFixed(2)}x max=${(maxLin / maxHer).toFixed(2)}x`);
  check('(3) accelerating: hermite mean error < linear', meanHer < meanLin, `mean hermite=${meanHer.toExponential(4)} vs linear=${meanLin.toExponential(4)}`);
  check('(3) accelerating: hermite max error < linear', maxHer < maxLin, `max hermite=${maxHer.toExponential(4)} vs linear=${maxLin.toExponential(4)}`);
  check('(3) accelerating: hermite at least 3x better (mean)', meanHer * 3 < meanLin, `ratio=${(meanLin / meanHer).toFixed(2)}x`);
}

/* ---------- (4) morton_sorted forces nearest ---------- */
{
  const count = 2; const fps = 30; const frames = 6;
  const positions: Float32Array[] = []; const velocities: Float32Array[] = [];
  for (let f = 0; f < frames; f++) {
    const p = new Float32Array(count * 3); const v = new Float32Array(count * 3);
    for (let i = 0; i < count * 3; i++) { p[i] = f * 100 + i; v[i] = 1; }
    positions.push(p); velocities.push(v);
  }
  const cache: HermiteCacheLike = {
    fps, count, ordering: 'morton_sorted', interpolation: 'hermite',
    positions, velocities, orientations: null,
  };
  const resolved = resolveSamplerMode('morton_sorted', 'hermite', true);
  check('(4) morton_sorted: resolver forces nearest', resolved.mode === 'nearest', `mode=${resolved.mode}, reason given=${resolved.fallbackReason !== null}`);
  let worst = 0;
  for (const ff of [0.2, 1.49, 2.5, 3.8, 4.4]) {
    const s = sampleHermiteAtFrame(cache, ff);
    const nearest = positions[Math.round(ff)];
    worst = Math.max(worst, maxAbsDiff(s.positions, nearest));
    if (s.effectiveInterpolation !== 'nearest') worst = Math.max(worst, 999);
  }
  check('(4) morton_sorted: output == nearest frame exactly', worst === 0, `max|diff| vs rounded frame = ${worst}`);
  const linReq = resolveSamplerMode('morton_sorted', 'linear', true);
  check('(4) morton_sorted: linear request also forced', linReq.mode === 'nearest', `mode=${linReq.mode}`);
}

/* ---------- (5) no velocity channel -> linear fallback ---------- */
{
  const resolved = resolveSamplerMode('id_preserved', 'hermite', false);
  check('(5) hermite without velocity channel falls back to linear', resolved.mode === 'linear' && resolved.fallbackReason !== null, `mode=${resolved.mode}`);
  const okReq = resolveSamplerMode('id_preserved', 'hermite', true);
  check('(5) hermite with velocity channel is honoured', okReq.mode === 'hermite' && okReq.fallbackReason === null, `mode=${okReq.mode}`);
}

console.log(failures === 0 ? '\nALL TESTS PASS' : `\n${failures} TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
