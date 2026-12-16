// FIX-NP2TAA-CLAMP-FORM-B2 (#286) dedicated checks.
//
// The unit narrows the clamp form's second box (YCoCg) on
// the Y axis only: the Y range is no longer the
// neighbourhood's Y min/max (I_Y) itself but the variance
// interval J_Y — I_Y intersected with the current frame's
// neighbourhood Y mean ± k·σ (population standard
// deviation), widened to always contain the centre pixel's
// own current-frame Y (Yc). Co / Cg and the RGB stages are
// the base form unchanged — the base form here is the
// composed sequential projection (RGB box, YCoCg box, RGB
// box again) of #252 + FIX-NP2TAA-NEGATIVE-COLOR (#268),
// onto which this unit was re-based (#268 lands first;
// #286 reads its landed form as the base). The re-pin (the commander's
// determined text): a variance application to the TAA
// history is admitted only on the Y axis of YCoCg, only
// with the current-frame min/max as the mandatory outer
// frame and only inside it; statistics come from the
// current frame's neighbourhood alone; calling the SVGF
// base's clamp functions remains prohibited.
//
// What is pinned here (design §5):
//   - the CPU twin's J_Y against an independent two-pass
//     recomputation of μ / σ / both ends on known
//     neighbourhoods, and the shader's J_Y construction by
//     source pins (the same formula, the same samples);
//   - J_Y always contains Yc and lies inside I_Y, and is
//     never empty (seeded random property checks);
//   - a history colour equal to the current colour is not
//     moved (bit-identical), and σ = 0 reproduces the #252
//     form exactly;
//   - the two-level neighbourhood: a bright history over a
//     dark centre is pulled down to μ + kσ, a dark history
//     under a bright centre is pulled up to μ − kσ, and a
//     centre that is itself the bright point is not
//     narrowed;
//   - Co / Cg and the RGB stages agree with the base form
//     wherever the final RGB re-clamp is a no-op (only the
//     Y component of the clamped colour differs there),
//     and the composed result always lies inside the RGB
//     box (the base form's guarantee, kept);
//   - non-finite statistics fall back to I_Y.
//
// Run: node scripts/fix-np2taa-clamp-form-b2.test.mjs

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let failures = 0;
function check(name, cond) {
  if (cond) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL ${name}`);
  }
}
function near(a, b, eps) {
  return Math.abs(a - b) <= eps;
}
function vecNear(a, b, eps) {
  return near(a[0], b[0], eps) && near(a[1], b[1], eps) && near(a[2], b[2], eps);
}
function vecEq(a, b) {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

// Bundle lib/taa.ts (pure TS, no runtime deps besides the
// two GLSL modules it imports as strings) with esbuild.
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'np2taa-b2-'));
const bundle = join(dir, 'taa.mjs');
try {
  const entry = join(dir, 'entry.ts');
  writeFileSync(
    entry,
    [
      'export {',
      '  taaToYCoCg, taaFromYCoCg,',
      '  taaClampToNeighbourhoodForm, taaClampToNeighbourhoodFormB2,',
      '  taaLumaVarianceInterval, TAA_VARIANCE_CLAMP_K,',
      '  TAA_ACCUM_FRAG,',
      `} from ${JSON.stringify(join(root, 'lib/taa.ts'))};`,
    ].join('\n'),
  );
  execFileSync(
    join(root, 'node_modules/.bin/esbuild'),
    [entry, '--bundle', '--format=esm', `--outfile=${bundle}`],
    { stdio: 'pipe' },
  );
} catch (e) {
  console.log(`FAIL bundle lib/taa.ts: ${e.message}`);
  process.exit(1);
}
const M = await import(bundle);
rmSync(dir, { recursive: true, force: true });

const K = M.TAA_VARIANCE_CLAMP_K;
check('k is one of the design candidates {0.5, 1.0, 1.5}',
  K === 0.5 || K === 1.0 || K === 1.5);
check('k is pinned to the fixed value 0.5 (revision 2026-12-14: median reading of the composed form)',
  K === 0.5);

// ---------------------------------------------------------------------------
// J_Y on known neighbourhoods: the twin against an
// independent two-pass recomputation of the design formula.

function expectedInterval(samplesY, centreY, boxLo, boxHi) {
  const n = samplesY.length;
  const mean = samplesY.reduce((a, y) => a + y, 0) / n;
  const variance = samplesY.reduce((a, y) => a + (y - mean) * (y - mean), 0) / n;
  const sigma = Math.sqrt(variance);
  return {
    mean,
    sigma,
    lo: Math.max(boxLo, Math.min(mean - K * sigma, centreY)),
    hi: Math.min(boxHi, Math.max(mean + K * sigma, centreY)),
  };
}

{
  // Point-cloud luma set: eight dark samples and one bright
  // point (the column-98 neighbourhood shape in Y).
  const samples = [0, 0, 0, 0, 0, 0, 0, 0, 0.9];
  const exp = expectedInterval(samples, 0, 0, 0.9);
  const got = M.taaLumaVarianceInterval(samples, 0, 0, 0.9);
  check('interval: cloud neighbourhood mean is 0.1', near(exp.mean, 0.1, 1e-15));
  check('interval: cloud neighbourhood sigma is sqrt(0.08)',
    near(exp.sigma, Math.sqrt(0.08), 1e-15));
  check('interval: twin matches the recomputed ends (cloud)',
    near(got[0], exp.lo, 1e-12) && near(got[1], exp.hi, 1e-12));
  check('interval: cloud J_Y is strictly inside I_Y on the bright side',
    got[1] < 0.9 && got[1] > 0);
}
{
  // Two-level set: five dark, four bright.
  const samples = [0.1, 0.1, 0.1, 0.1, 0.1, 1.0, 1.0, 1.0, 1.0];
  const exp = expectedInterval(samples, 0.1, 0.1, 1.0);
  const got = M.taaLumaVarianceInterval(samples, 0.1, 0.1, 1.0);
  check('interval: two-level mean 0.5 / sigma sqrt(0.2)',
    near(exp.mean, 0.5, 1e-15) && near(exp.sigma, Math.sqrt(0.2), 1e-15));
  check('interval: twin matches the recomputed ends (two-level)',
    near(got[0], exp.lo, 1e-12) && near(got[1], exp.hi, 1e-12));
}
{
  // Edge-sized neighbourhood (fewer than 9 samples, the
  // design's edge convention): n = 4.
  const samples = [0.2, 0.4, 0.4, 0.8];
  const exp = expectedInterval(samples, 0.4, 0.2, 0.8);
  const got = M.taaLumaVarianceInterval(samples, 0.4, 0.2, 0.8);
  check('interval: twin matches the recomputed ends (n = 4)',
    near(got[0], exp.lo, 1e-12) && near(got[1], exp.hi, 1e-12));
  check('interval: empty sample set falls back to I_Y',
    vecEq(M.taaLumaVarianceInterval([], 0.5, 0.2, 0.8), [0.2, 0.8]));
}

// ---------------------------------------------------------------------------
// Property checks (seeded): J_Y always contains Yc, lies
// inside I_Y and is never empty.

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
{
  const rand = mulberry32(0x286b2);
  let okContains = true;
  let okInside = true;
  let okNonEmpty = true;
  for (let i = 0; i < 600; i++) {
    const n = 1 + Math.floor(rand() * 9);
    const samples = [];
    for (let j = 0; j < n; j++) samples.push(-1 + rand() * 5);
    const centreY = samples[Math.floor(rand() * n)];
    const boxLo = Math.min(...samples);
    const boxHi = Math.max(...samples);
    const [lo, hi] = M.taaLumaVarianceInterval(samples, centreY, boxLo, boxHi);
    if (!(lo <= centreY && centreY <= hi)) okContains = false;
    if (!(boxLo <= lo && hi <= boxHi)) okInside = false;
    if (!(lo <= hi)) okNonEmpty = false;
  }
  check('property: J_Y always contains Yc (600 random neighbourhoods)', okContains);
  check('property: J_Y always lies inside I_Y', okInside);
  check('property: J_Y is never empty', okNonEmpty);
}

// ---------------------------------------------------------------------------
// Boxes helper (the #252 test's form): build both boxes and
// the Y sample list from one sample set.

function boxesOf(samples) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const cMin = [Infinity, Infinity, Infinity];
  const cMax = [-Infinity, -Infinity, -Infinity];
  const samplesY = [];
  for (const s of samples) {
    const y = M.taaToYCoCg(s);
    samplesY.push(y[0]);
    for (let i = 0; i < 3; i++) {
      if (s[i] < min[i]) min[i] = s[i];
      if (s[i] > max[i]) max[i] = s[i];
      if (y[i] < cMin[i]) cMin[i] = y[i];
      if (y[i] > cMax[i]) cMax[i] = y[i];
    }
  }
  return { min, max, cMin, cMax, samplesY };
}
const grey = (v) => [v, v, v];

// ---------------------------------------------------------------------------
// No movement: history == current colour, and σ = 0.

{
  // A static bright point: the centre is the bright sample
  // of a dark neighbourhood; the history colour equals the
  // current colour, so neither clamp stage may move it.
  const samples = [grey(0.05), grey(0.1), grey(0.05), grey(0.1), [2.0, 1.5, 1.0],
    grey(0.05), grey(0.1), grey(0.05), grey(0.1)];
  const { min, max, cMin, cMax, samplesY } = boxesOf(samples);
  const centre = samples[4];
  const centreY = M.taaToYCoCg(centre)[0];
  const out = M.taaClampToNeighbourhoodFormB2(centre, min, max, cMin, cMax, samplesY, centreY);
  check('static: a bright point equal to its history is bit-identical',
    vecEq(out, centre));
}
{
  // A static dark pixel among bright neighbours.
  const samples = [grey(1.0), grey(1.2), grey(1.0), grey(1.2), grey(0.25),
    grey(1.0), grey(1.2), grey(1.0), grey(1.2)];
  const { min, max, cMin, cMax, samplesY } = boxesOf(samples);
  const centre = samples[4];
  const centreY = M.taaToYCoCg(centre)[0];
  const out = M.taaClampToNeighbourhoodFormB2(centre, min, max, cMin, cMax, samplesY, centreY);
  check('static: a dark pixel equal to its history is bit-identical',
    vecEq(out, centre));
}
{
  // σ = 0 (a flat neighbourhood): J_Y coincides with I_Y
  // and the B2 form reproduces the #252 form bit for bit.
  const samples = Array.from({ length: 9 }, () => grey(0.4));
  const { min, max, cMin, cMax, samplesY } = boxesOf(samples);
  check('sigma = 0: the interval is I_Y itself',
    vecEq(M.taaLumaVarianceInterval(samplesY, 0.4, cMin[0], cMax[0]), [0.4, 0.4]));
  const hist = [0.9, 0.2, 0.7];
  const b2 = M.taaClampToNeighbourhoodFormB2(hist, min, max, cMin, cMax, samplesY, 0.4);
  const base = M.taaClampToNeighbourhoodForm(hist, min, max, cMin, cMax);
  check('sigma = 0: B2 reproduces the base form bit for bit', vecEq(b2, base));
}

// ---------------------------------------------------------------------------
// The two-level neighbourhood: the clamp actually narrows.

{
  // Eight mid-dark samples and one bright one; the centre
  // is dark. A bright history the RGB box and the #252 form
  // both pass is pulled down to μ + kσ.
  const samples = [grey(0.2), grey(0.2), grey(0.2), grey(0.2), grey(0.2),
    grey(0.2), grey(0.2), grey(0.2), grey(1.0)];
  const { min, max, cMin, cMax, samplesY } = boxesOf(samples);
  const exp = expectedInterval(samplesY, 0.2, cMin[0], cMax[0]);
  check('two-level: μ + kσ is below the box top for the shipped k', exp.hi < 1.0);
  const hist = grey(1.0);
  const base = M.taaClampToNeighbourhoodForm(hist, min, max, cMin, cMax);
  check('two-level: the base form passes the bright history unchanged',
    vecEq(base, hist));
  const b2 = M.taaClampToNeighbourhoodFormB2(hist, min, max, cMin, cMax, samplesY, 0.2);
  check('two-level: B2 pulls the bright history down to μ + kσ',
    vecNear(b2, [exp.hi, exp.hi, exp.hi], 1e-12));
  check('two-level: the pull is substantial (> 0.1)', 1.0 - b2[0] > 0.1);
}
{
  // The mirror image: eight bright samples and one dark
  // one; the centre is bright. A dark history is pulled up
  // to μ − kσ.
  const samples = [grey(1.0), grey(1.0), grey(1.0), grey(1.0), grey(1.0),
    grey(1.0), grey(1.0), grey(1.0), grey(0.2)];
  const { min, max, cMin, cMax, samplesY } = boxesOf(samples);
  const exp = expectedInterval(samplesY, 1.0, cMin[0], cMax[0]);
  check('two-level (mirror): μ − kσ is above the box bottom for the shipped k',
    exp.lo > 0.2);
  const hist = grey(0.2);
  const b2 = M.taaClampToNeighbourhoodFormB2(hist, min, max, cMin, cMax, samplesY, 1.0);
  check('two-level (mirror): B2 pulls the dark history up to μ − kσ',
    vecNear(b2, [exp.lo, exp.lo, exp.lo], 1e-12));
}
{
  // The centre is itself the bright point: Yc widens J_Y to
  // the box top, so a bright history is not narrowed.
  const samples = [grey(0.2), grey(0.2), grey(0.2), grey(0.2), grey(1.0),
    grey(0.2), grey(0.2), grey(0.2), grey(0.2)];
  const { min, max, cMin, cMax, samplesY } = boxesOf(samples);
  const [lo, hi] = M.taaLumaVarianceInterval(samplesY, 1.0, cMin[0], cMax[0]);
  check('self-bright: J_Y reaches the box top (hi = I_Y.hi)', hi === cMax[0] && lo <= 1.0);
  const hist = grey(1.0);
  const b2 = M.taaClampToNeighbourhoodFormB2(hist, min, max, cMin, cMax, samplesY, 1.0);
  check('self-bright: the bright history is bit-identical', vecEq(b2, hist));
}

// ---------------------------------------------------------------------------
// Co / Cg and the RGB stages agree with the base form
// wherever the final re-clamp does not bind; the composed
// result always lies inside the RGB box.

{
  const rand = mulberry32(0x5eed);
  let okChroma = true;
  let okYInJ = true;
  let okBox = true;
  let qualified = 0;
  const strictlyInside = (c, min, max) =>
    c[0] > min[0] + 1e-9 && c[0] < max[0] - 1e-9
    && c[1] > min[1] + 1e-9 && c[1] < max[1] - 1e-9
    && c[2] > min[2] + 1e-9 && c[2] < max[2] - 1e-9;
  for (let i = 0; i < 600; i++) {
    const samples = [];
    for (let j = 0; j < 9; j++) {
      samples.push([rand() * 1.6, rand() * 1.6, rand() * 1.6]);
    }
    const { min, max, cMin, cMax, samplesY } = boxesOf(samples);
    const centreY = samplesY[4];
    const hist = [rand() * 2 - 0.25, rand() * 2 - 0.25, rand() * 2 - 0.25];
    const base = M.taaClampToNeighbourhoodForm(hist, min, max, cMin, cMax);
    const b2 = M.taaClampToNeighbourhoodFormB2(hist, min, max, cMin, cMax, samplesY, centreY);
    // The composed form's guarantee (the base form's third
    // step, kept): the result always lies inside the RGB box.
    for (let ch = 0; ch < 3; ch++) {
      if (!(b2[ch] >= min[ch] && b2[ch] <= max[ch])) okBox = false;
    }
    // Where the final RGB re-clamp is a no-op for both forms
    // (both results strictly inside the box), the second
    // stage is the only difference, so Co / Cg must agree
    // with the base form and the clamped Y must land in J_Y.
    // (Where the re-clamp binds it may move Y back out of
    // J_Y — the composed form guarantees the RGB box, not
    // J_Y, exactly as the base form records.)
    if (strictlyInside(base, min, max) && strictlyInside(b2, min, max)) {
      qualified += 1;
      const baseY = M.taaToYCoCg(base);
      const b2Y = M.taaToYCoCg(b2);
      if (!near(baseY[1], b2Y[1], 1e-9) || !near(baseY[2], b2Y[2], 1e-9)) okChroma = false;
      const [lo, hi] = M.taaLumaVarianceInterval(samplesY, centreY, cMin[0], cMax[0]);
      if (!(b2Y[0] >= lo - 1e-9 && b2Y[0] <= hi + 1e-9)) okYInJ = false;
    }
  }
  check('agreement: the composed result always lies inside the RGB box (600 random)',
    okBox);
  check('agreement: enough re-clamp-free cases to read the second stage (>= 60 of 600)',
    qualified >= 60);
  check('agreement: Co / Cg of the clamped colour match the base form (re-clamp-free cases)',
    okChroma);
  check('agreement: the clamped Y lands inside J_Y (re-clamp-free cases)', okYInJ);
}
{
  // The Yc widening, distinct from the self-bright identity:
  // the centre is the bright point, and a history just
  // below the box top — above μ + kσ — still passes,
  // because J_Y's top is widened to Yc (= the box top).
  // With a dark centre over the same sample set the same
  // history is pulled down to μ + kσ (the two-level case).
  const samples = [grey(0.2), grey(0.2), grey(0.2), grey(0.2), grey(1.0),
    grey(0.2), grey(0.2), grey(0.2), grey(0.2)];
  const { min, max, cMin, cMax, samplesY } = boxesOf(samples);
  const hist = grey(0.95);
  const b2 = M.taaClampToNeighbourhoodFormB2(hist, min, max, cMin, cMax, samplesY, 1.0);
  check('self-bright: a history above μ + kσ but below Yc passes unclamped',
    vecEq(b2, hist));
  const exp = expectedInterval(samplesY, 0.2, cMin[0], cMax[0]);
  const b2Dark = M.taaClampToNeighbourhoodFormB2(hist, min, max, cMin, cMax, samplesY, 0.2);
  check('self-bright: the same history over a dark centre is pulled to μ + kσ',
    vecNear(b2Dark, [exp.hi, exp.hi, exp.hi], 1e-12));
}

// ---------------------------------------------------------------------------
// Non-finite statistics fall back to I_Y.

{
  check('non-finite: a NaN sample falls back to I_Y',
    vecEq(M.taaLumaVarianceInterval([0.1, NaN, 0.3], 0.1, 0.1, 0.3), [0.1, 0.3]));
  check('non-finite: an infinite sample falls back to I_Y',
    vecEq(M.taaLumaVarianceInterval([0.1, Infinity, 0.3], 0.1, 0.1, 0.3), [0.1, 0.3]));
  check('non-finite: a NaN centre falls back to I_Y',
    vecEq(M.taaLumaVarianceInterval([0.1, 0.2, 0.3], NaN, 0.1, 0.3), [0.1, 0.3]));
  const samples = [grey(0.2), grey(0.4), grey(0.2), grey(0.4), grey(0.3),
    grey(0.2), grey(0.4), grey(0.2), grey(0.4)];
  const { min, max, cMin, cMax } = boxesOf(samples);
  const badY = [0.2, 0.4, 0.2, 0.4, NaN, 0.2, 0.4, 0.2, 0.4];
  const hist = [0.85, 0.15, 0.55];
  const b2 = M.taaClampToNeighbourhoodFormB2(hist, min, max, cMin, cMax, badY, 0.3);
  const base = M.taaClampToNeighbourhoodForm(hist, min, max, cMin, cMax);
  check('non-finite: the B2 form falls back to the base form bit for bit',
    vecEq(b2, base));
}

// ---------------------------------------------------------------------------
// Shader source pins: the same formula, from the same
// samples, inside the TAA path only.

{
  const frag = M.TAA_ACCUM_FRAG;
  check('shader: the luma statistics accumulate in the neighbourhood loop',
    frag.includes('ySum += sYcocg.x;')
    && frag.includes('ySqSum += sYcocg.x * sYcocg.x;')
    && frag.includes('yCount += 1.0;'));
  check('shader: the centre sample seeds the statistics',
    frag.includes('float ySum = curY;') && frag.includes('float yCount = 1.0;'));
  check('shader: mean and population sigma are computed in the TAA path',
    frag.includes('float yMean = ySum / yCount;')
    && frag.includes('float ySigma = sqrt(max(ySqSum / yCount - yMean * yMean, 0.0));'));
  check('shader: the shipped k is baked into both interval ends',
    frag.includes(`yMean - ${K.toFixed(1)} * ySigma`)
    && frag.includes(`yMean + ${K.toFixed(1)} * ySigma`));
  check('shader: J_Y is the min/max frame intersected with the widened interval',
    frag.includes('jyLo = max(cMin.x, min(') && frag.includes('jyHi = min(cMax.x, max(')
    && frag.includes('min(yMean - ') && frag.includes(', curY))'));
  check('shader: the non-finite guard falls back to the min/max range',
    frag.includes('float jyLo = cMin.x;') && frag.includes('float jyHi = cMax.x;')
    && frag.includes('yMean - yMean == 0.0 && ySigma - ySigma == 0.0 && curY - curY == 0.0'));
  check('shader: Y is clamped to J_Y while Co / Cg keep the box ranges',
    frag.includes('clamp(clampedYcocg.x, jyLo, jyHi)')
    && frag.includes('clamp(clampedYcocg.y, cMin.y, cMax.y)')
    && frag.includes('clamp(clampedYcocg.z, cMin.z, cMax.z)'));
  check('shader: the old full-box Y clamp line is gone',
    !frag.includes('clamp(kaloTaaToYCoCg(clamped), cMin, cMax)'));
  check('shader: the YCoCg clamp still applies to the RGB-clamped colour, before the discount',
    frag.includes('vec3 clampedYcocg = kaloTaaToYCoCg(clamped);')
    && frag.indexOf('vec3 clamped = clamp(histColor, nMin, nMax);')
      < frag.indexOf('vec3 clampedYcocg = kaloTaaToYCoCg(clamped);')
    && frag.indexOf('clamp(clampedYcocg.x, jyLo, jyHi)')
      < frag.indexOf('float clampMove'));
  check('shader: the RGB stage is the plain min/max clamp, unchanged',
    frag.includes('vec3 clamped = clamp(histColor, nMin, nMax);'));
  check('shader: the base form third step (RGB re-clamp) follows the J_Y clamp, before the discount',
    frag.includes('clamped = clamp(clamped, nMin, nMax);')
    && frag.indexOf('clamp(clampedYcocg.x, jyLo, jyHi)')
      < frag.indexOf('clamped = clamp(clamped, nMin, nMax);')
    && frag.indexOf('clamped = clamp(clamped, nMin, nMax);')
      < frag.indexOf('float clampMove'));
  check('shader: the SVGF base clamp is never called on the history colour',
    !frag.includes('kaloTemporalClampToBox(histColor')
    && !frag.includes('kaloTemporalClampToBox(clamped'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
