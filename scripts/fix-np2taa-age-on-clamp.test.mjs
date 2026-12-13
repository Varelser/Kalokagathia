// FIX-NP2TAA-AGE-ON-CLAMP — the TAA accumulation stage's
// age-on-clamp discount (NP2-TAA (c) ghost residual fix).
// What this test pins:
//   - the CPU twins (lib/taa.ts): the clamp keep factor
//     (no movement keeps the whole count; the factor is the
//     box diagonal against diagonal + movement; a collapsed
//     box with any movement keeps nothing; the factor falls
//     monotonically with the movement) and the discounted
//     sample count (keep 1 reproduces the legacy count
//     exactly, including the static cap of 24; keep 0
//     re-primes at 1; partial keeps scale the stored count);
//   - the accumulation behaviour the fix exists for, composed
//     from the twins: a pixel whose history the clamp keeps
//     having to rewrite (the ghost case) re-weights toward
//     the current frame within a few frames instead of
//     holding the replaced colour at the matured weight,
//     while a static in-box pixel matures to the cap and
//     keeps the legacy EMA exactly (the flicker guard);
//   - the shader form (source pins on TAA_ACCUM_FRAG): the
//     discount is computed from the clamped colour's movement
//     and the box diagonal, the stored count is the
//     discounted count + 1 capped by uMaxSamples, and the
//     neighbourhood clamp itself is unchanged;
//   - the shared base is untouched by the unit: the cap
//     constant still comes from lib/temporalHistory.ts and
//     lib/taa.ts does not define its own.
// GPU-side image behaviour (the (c) re-verification frame)
// is the definition lead's real-GPU frame after landing; it
// is not judged here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-np2taa-age-on-clamp-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

await build({
  stdin: {
    contents: `
      export {
        taaClampToNeighbourhood,
        taaClampAgeKeepFactor,
        taaSampleCountAfterClamp,
        TAA_MAX_SAMPLES,
        TAA_ACCUM_FRAG,
      } from './lib/taa.ts';
      export {
        temporalSampleCountAfter,
        TEMPORAL_HISTORY_MAX_SAMPLES,
      } from './lib/temporalHistory.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const BOX_MIN = [0.18, 0.18, 0.18];
const BOX_MAX = [0.22, 0.22, 0.22];

// --- keep factor -------------------------------------------------------------
check('keep: history inside the box (clamp does not move it) keeps the whole count',
  M.taaClampAgeKeepFactor([0.2, 0.2, 0.2], [0.2, 0.2, 0.2], BOX_MIN, BOX_MAX) === 1);
check('keep: history exactly on the box edge keeps the whole count',
  M.taaClampAgeKeepFactor([0.22, 0.19, 0.2], [0.22, 0.19, 0.2], BOX_MIN, BOX_MAX) === 1);
{
  // hist [2,0,0] clamped into the unit box -> clamped [1,0,0],
  // movement 1, diagonal sqrt(3): keep = sqrt(3) / (sqrt(3) + 1).
  const clamped = M.taaClampToNeighbourhood([2, 0, 0], [0, 0, 0], [1, 1, 1]);
  const keep = M.taaClampAgeKeepFactor([2, 0, 0], clamped, [0, 0, 0], [1, 1, 1]);
  check('keep: known case is extent / (extent + movement)',
    near(keep, Math.sqrt(3) / (Math.sqrt(3) + 1), 1e-12), `keep=${keep}`);
}
check('keep: a collapsed box with any movement keeps nothing',
  M.taaClampAgeKeepFactor([0.9, 0.1, 0.3], [0.3, 0.3, 0.3], [0.3, 0.3, 0.3], [0.3, 0.3, 0.3]) === 0);
check('keep: a collapsed box with no movement keeps the whole count',
  M.taaClampAgeKeepFactor([0.3, 0.3, 0.3], [0.3, 0.3, 0.3], [0.3, 0.3, 0.3], [0.3, 0.3, 0.3]) === 1);
{
  // Movements are measured from outside the box (0.22 edge):
  // every case here is clamped, so the keep factor must fall
  // strictly as the imposed movement grows.
  let monotone = true;
  let prev = 1;
  for (const d of [0.05, 0.1, 0.25, 0.5, 1, 2, 5]) {
    const keep = M.taaClampAgeKeepFactor([0.2 + d, 0.2, 0.2],
      M.taaClampToNeighbourhood([0.2 + d, 0.2, 0.2], BOX_MIN, BOX_MAX), BOX_MIN, BOX_MAX);
    if (!(keep < prev && keep > 0)) monotone = false;
    prev = keep;
  }
  check('keep: falls monotonically with the clamp movement, staying positive', monotone);
}
check('keep: non-finite input degrades to 1 (no discount on bad data)',
  M.taaClampAgeKeepFactor([Number.NaN, 0, 0], [0, 0, 0], BOX_MIN, BOX_MAX) === 1
  && M.taaClampAgeKeepFactor([2, 0, 0], [1, 0, 0], [0, 0, 0], [Number.POSITIVE_INFINITY, 1, 1]) === 1);

// --- discounted sample count ---------------------------------------------------
check('count: the stage cap is the shared cap of 24, unchanged',
  M.TAA_MAX_SAMPLES === 24 && M.TEMPORAL_HISTORY_MAX_SAMPLES === 24 && M.TAA_MAX_SAMPLES === M.TEMPORAL_HISTORY_MAX_SAMPLES);
{
  let identity = true;
  for (const prev of [0, 1, 2, 5, 17, 23, 24, 25, 40]) {
    if (M.taaSampleCountAfterClamp(prev, 1) !== M.temporalSampleCountAfter(prev)) identity = false;
  }
  check('count: keep 1 reproduces the legacy count exactly (static cap 24 included)', identity);
}
check('count: keep 0 re-primes at 1 whatever the stored count',
  M.taaSampleCountAfterClamp(24, 0) === 1 && M.taaSampleCountAfterClamp(7, 0) === 1);
check('count: a partial keep scales the stored count before the new sample',
  M.taaSampleCountAfterClamp(24, 0.5) === 13 && near(M.taaSampleCountAfterClamp(10, 0.25), 3.5, 1e-12));
check('count: the discounted count never exceeds the cap and never drops below 1',
  M.taaSampleCountAfterClamp(24, 1) === 24 && M.taaSampleCountAfterClamp(0, 0) === 1);
check('count: non-finite inputs degrade to the legacy step',
  M.taaSampleCountAfterClamp(Number.NaN, 0.5) === 1 && M.taaSampleCountAfterClamp(10, Number.NaN) === 11);

// --- accumulation behaviour composed from the twins ------------------------------
// One accumulation step in the shader's form: clamp the
// history into the current frame's box, discount the count
// by the keep factor, blend with alpha = 1 / newCount.
function step(acc, count, cur, boxMin, boxMax, legacy) {
  const clamped = M.taaClampToNeighbourhood([acc, acc, acc], boxMin, boxMax);
  const keep = legacy ? 1 : M.taaClampAgeKeepFactor([acc, acc, acc], clamped, boxMin, boxMax);
  const newCount = legacy ? M.temporalSampleCountAfter(count) : M.taaSampleCountAfterClamp(count, keep);
  const alpha = 1 / newCount;
  return { value: clamped[0] + (cur - clamped[0]) * alpha, count: newCount };
}
{
  // Ghost case: a matured history (count 24, colour 1.0) at a
  // pixel the current frame now shows as 0.2 under a tight
  // box. Legacy form: the clamped colour is pinned at the box
  // edge and the weight stays 1/24, so the value barely moves.
  let legacy = { value: 1.0, count: 24 };
  let fixed = { value: 1.0, count: 24 };
  legacy = step(legacy.value, legacy.count, 0.2, BOX_MIN, BOX_MAX, true);
  fixed = step(fixed.value, fixed.count, 0.2, BOX_MIN, BOX_MAX, false);
  const legacy1 = legacy.value;
  const fixed1 = fixed.value;
  const countAfterFirst = fixed.count;
  for (let i = 0; i < 2; i += 1) {
    legacy = step(legacy.value, legacy.count, 0.2, BOX_MIN, BOX_MAX, true);
    fixed = step(fixed.value, fixed.count, 0.2, BOX_MIN, BOX_MAX, false);
  }
  check('behaviour: the legacy form holds the replaced colour at the box edge (the defect)',
    legacy.value > 0.21, `legacy=${legacy.value}`);
  check('behaviour: the first rewritten frame already re-weights toward the current frame',
    fixed1 < legacy1 - 0.005, `fixed1=${fixed1} legacy1=${legacy1}`);
  check('behaviour: within 3 frames the value is most of the way to the current frame',
    fixed.value <= 0.21 && fixed.value < legacy.value - 0.01,
    `fixed=${fixed.value} legacy=${legacy.value}`);
  check('behaviour: the discounted count collapsed on the first rewritten frame',
    countAfterFirst < 8, `count=${countAfterFirst}`);
}
{
  // Static case: a pixel whose samples stay inside the box
  // matures exactly as before — the count reaches the cap
  // and the blend is the legacy EMA bit for bit.
  let legacy = { value: 0.2, count: 1 };
  let fixed = { value: 0.2, count: 1 };
  let identical = true;
  for (let i = 0; i < 60; i += 1) {
    const sample = i % 2 === 0 ? 0.21 : 0.19;
    legacy = step(legacy.value, legacy.count, sample, BOX_MIN, BOX_MAX, true);
    fixed = step(fixed.value, fixed.count, sample, BOX_MIN, BOX_MAX, false);
    if (legacy.value !== fixed.value || legacy.count !== fixed.count) identical = false;
  }
  check('behaviour: a static in-box pixel is bit-identical to the legacy accumulation', identical);
  check('behaviour: the static pixel still matures to the cap of 24', fixed.count === 24);
}

// --- shader form pins --------------------------------------------------------------
check('shader: the neighbourhood clamp itself is unchanged',
  M.TAA_ACCUM_FRAG.includes('vec3 clamped = clamp(histColor, nMin, nMax);'));
check('shader: the discount is measured from the clamped colour movement',
  M.TAA_ACCUM_FRAG.includes('float clampMove = length(clamped - histColor);'));
check('shader: the movement is weighed against the box diagonal',
  M.TAA_ACCUM_FRAG.includes('float boxExtent = length(nMax - nMin);')
  && M.TAA_ACCUM_FRAG.includes('boxExtent / (boxExtent + clampMove)'));
check('shader: no movement keeps the count whole',
  M.TAA_ACCUM_FRAG.includes('clampMove <= 0.0 ? 1.0'));
check('shader: the stored count is the discounted count + 1, capped by uMaxSamples',
  M.TAA_ACCUM_FRAG.includes('newCount = min(histCount * ageKeep + 1.0, uMaxSamples);'));
check('shader: the rejected / unprimed branch still primes at count 1',
  M.TAA_ACCUM_FRAG.includes('newCount = 1.0;'));
check('shader: the moments fold with the same alpha as the colour (one decision path)',
  M.TAA_ACCUM_FRAG.includes('newM1 = mix(histM1, curLuma, alpha);'));
check('base untouched: the stage cap is the shared base constant, re-exported not redefined',
  read('lib/taa.ts').includes('TAA_MAX_SAMPLES = TEMPORAL_HISTORY_MAX_SAMPLES')
  && !/TEMPORAL_HISTORY_MAX_SAMPLES\s*=\s*\d/.test(read('lib/taa.ts')));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
