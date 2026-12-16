// FIX-NP2TAA-NEGATIVE-COLOR — the TAA accumulation stage's
// clamp form must not produce a negative linear colour.
// What this test pins:
//   - the recorded counterexamples of the two-step form
//     (RGB box -> YCoCg box, FIX-NP2TAA-CLAMP-FORM): on the
//     cloud neighbourhood, a history of (0.05, 0, 0) comes
//     back from the YCoCg step with a blue of -0.0125 (below
//     the RGB box's floor) and (0.8, 0.9, 0.8) comes back
//     with a blue of 0.85 (above the box's ceiling of 0.8).
//     The two-step composition is recomputed inline from
//     the public twins so the defect itself stays pinned;
//   - the landed form's third step (the RGB box once more):
//     both counterexamples land inside the RGB box, the
//     negative is gone, and the stored blend that follows
//     from the clamped colour is non-negative as well;
//   - the boundary case from the downstream survey (a pure
//     blue / green boundary, history (0.037, 0.886, 0.998)):
//     the two-step form's red of about -0.2495 is pulled
//     back to the box floor by the third step;
//   - the guarantee as a property: over a deterministic
//     sweep of non-negative neighbourhoods, the form's
//     result always lies inside the RGB box (hence no
//     negative component), and wherever the two-step result
//     already lies inside the RGB box the third step is a
//     no-op (the form is unchanged there — the CLAMP-FORM
//     ghost movement and the static-pixel invariance the
//     flicker lock rests on are preserved exactly);
//   - the composition with the age-on-clamp discount: the
//     discount still reads the final clamped colour, an
//     unmoved history keeps its count whole, and a static
//     pixel matures to the cap exactly as before;
//   - the shader form (source pins on TAA_ACCUM_FRAG): the
//     re-clamp line sits after the YCoCg clamp and before
//     the age-on-clamp movement is read, and the first RGB
//     clamp line is unchanged;
//   - the shared base is untouched by the unit.
// GPU-side image behaviour (what a downstream ACES grade
// makes of the stored colour) is not judged here; this test
// pins that the stage itself no longer writes the negative.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-np2taa-negative-color-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const vecNear = (a, b, eps = 1e-9) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

await build({
  stdin: {
    contents: `
      export {
        taaClampToNeighbourhood,
        taaToYCoCg,
        taaFromYCoCg,
        taaClampToNeighbourhoodForm,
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
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- neighbourhood boxes (mirrors the shader's 3x3 loop) -------------------------
const boxesOf = (samples) => {
  const nMin = [...samples[0]]; const nMax = [...samples[0]];
  const c0 = M.taaToYCoCg(samples[0]); const cMin = [...c0]; const cMax = [...c0];
  for (const s of samples.slice(1)) {
    for (let i = 0; i < 3; i++) { nMin[i] = Math.min(nMin[i], s[i]); nMax[i] = Math.max(nMax[i], s[i]); }
    const y = M.taaToYCoCg(s);
    for (let i = 0; i < 3; i++) { cMin[i] = Math.min(cMin[i], y[i]); cMax[i] = Math.max(cMax[i], y[i]); }
  }
  return { nMin, nMax, cMin, cMax };
};
const inBox = (v, lo, hi) => v.every((x, i) => x >= lo[i] - 1e-12 && x <= hi[i] + 1e-12);

// The two-step form (RGB box -> YCoCg box), recomputed from
// the public twins: the pre-fix shape whose outputs are the
// recorded counterexamples.
const twoStep = (value, b) => {
  const rgb = M.taaClampToNeighbourhood(value, b.nMin, b.nMax);
  const y = M.taaToYCoCg(rgb);
  const clamped = [
    Math.min(Math.max(y[0], b.cMin[0]), b.cMax[0]),
    Math.min(Math.max(y[1], b.cMin[1]), b.cMax[1]),
    Math.min(Math.max(y[2], b.cMin[2]), b.cMax[2]),
  ];
  return M.taaFromYCoCg(clamped);
};

// Point-cloud neighbourhood: dark gaps and one warm bright point
// (the same neighbourhood as the CLAMP-FORM pins).
const cloudSamples = [
  [0, 0, 0], [0, 0, 0], [0, 0, 0],
  [0, 0, 0], [0, 0, 0], [0, 0, 0],
  [0, 0, 0], [0, 0, 0], [1.0, 0.9, 0.8],
];
const cloud = boxesOf(cloudSamples);

// --- counterexample 1: the negative blue -----------------------------------------
const ce1Hist = [0.05, 0, 0];
const ce1Two = twoStep(ce1Hist, cloud);
check('counterexample 1: the two-step form returns (0.0375, 0.0125, -0.0125) (the defect)',
  vecNear(ce1Two, [0.0375, 0.0125, -0.0125]), JSON.stringify(ce1Two));
const ce1Form = M.taaClampToNeighbourhoodForm(ce1Hist, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax);
check('counterexample 1: the form returns (0.0375, 0.0125, 0) — the negative is gone',
  vecNear(ce1Form, [0.0375, 0.0125, 0]), JSON.stringify(ce1Form));
check('counterexample 1: the form result lies inside the RGB box',
  inBox(ce1Form, cloud.nMin, cloud.nMax));

// --- counterexample 2: above the box ceiling --------------------------------------
const ce2Hist = [0.8, 0.9, 0.8];
const ce2Two = twoStep(ce2Hist, cloud);
check('counterexample 2: the two-step form returns (0.85, 0.85, 0.85), above the ceiling 0.8',
  vecNear(ce2Two, [0.85, 0.85, 0.85]), JSON.stringify(ce2Two));
const ce2Form = M.taaClampToNeighbourhoodForm(ce2Hist, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax);
check('counterexample 2: the form returns (0.85, 0.85, 0.8) — back inside the RGB box',
  vecNear(ce2Form, [0.85, 0.85, 0.8]), JSON.stringify(ce2Form));

// --- the downstream survey's boundary case -----------------------------------------
// Pure blue / green boundary; the two-step form's red is
// about -0.2495 (the deepest negative the survey found).
const boundarySamples = [
  [0, 0, 1], [0, 0.635, 0], [0, 0, 1],
  [0, 0.635, 0], [0, 0, 1], [0, 0.635, 0],
  [0, 0, 1], [0, 0.635, 0], [0, 0, 1],
];
const boundary = boxesOf(boundarySamples);
const boundaryHist = [0.037, 0.886, 0.998];
const boundaryTwo = twoStep(boundaryHist, boundary);
check('boundary case: the two-step form returns a red of about -0.2495 (the defect)',
  near(boundaryTwo[0], -0.2495, 1e-9) && vecNear(boundaryTwo, [-0.2495, 0.3855, 0.7485]),
  JSON.stringify(boundaryTwo));
const boundaryForm = M.taaClampToNeighbourhoodForm(
  boundaryHist, boundary.nMin, boundary.nMax, boundary.cMin, boundary.cMax);
check('boundary case: the form returns (0, 0.3855, 0.7485) — no negative component',
  vecNear(boundaryForm, [0, 0.3855, 0.7485]), JSON.stringify(boundaryForm));

// --- the stored blend stays non-negative --------------------------------------------
const blendFrom = (clampedColour, hist, count, cur, b) => {
  const keep = M.taaClampAgeKeepFactor(hist, clampedColour, b.nMin, b.nMax);
  const newCount = M.taaSampleCountAfterClamp(count, keep);
  const alpha = 1 / newCount;
  return clampedColour.map((c, i) => c + (cur[i] - c) * alpha);
};
const gap = [0, 0, 0];
const ce1BlendTwo = blendFrom(ce1Two, ce1Hist, 24, gap, cloud);
const ce1BlendForm = blendFrom(ce1Form, ce1Hist, 24, gap, cloud);
check('stored blend: from the two-step colour the stored blue stays negative (the defect reaches the history)',
  ce1BlendTwo[2] < 0, JSON.stringify(ce1BlendTwo));
check('stored blend: from the form colour every stored component is non-negative',
  ce1BlendForm.every((v) => v >= 0), JSON.stringify(ce1BlendForm));

// --- the guarantee as a property ------------------------------------------------------
let rngState = 0x9e3779b9;
const rand = () => {
  rngState |= 0; rngState = (rngState + 0x6d2b79f5) | 0;
  let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
let sweepOk = true;
let noopOk = true;
let sweepDetail = '';
for (let trial = 0; trial < 2000; trial++) {
  const samples = [];
  for (let s = 0; s < 9; s++) samples.push([rand() * 2, rand() * 2, rand() * 2]);
  const b = boxesOf(samples);
  const hist = [rand() * 3 - 0.5, rand() * 3 - 0.5, rand() * 3 - 0.5];
  const formed = M.taaClampToNeighbourhoodForm(hist, b.nMin, b.nMax, b.cMin, b.cMax);
  if (!inBox(formed, b.nMin, b.nMax) || formed.some((v) => v < -1e-12)) {
    sweepOk = false;
    sweepDetail = `trial ${trial}: hist ${JSON.stringify(hist)} -> ${JSON.stringify(formed)}`;
    break;
  }
  const two = twoStep(hist, b);
  if (inBox(two, b.nMin, b.nMax) && !vecNear(formed, two, 1e-12)) {
    noopOk = false;
    sweepDetail = `trial ${trial}: two-step in box ${JSON.stringify(two)} but form ${JSON.stringify(formed)}`;
    break;
  }
}
check('property sweep (2000 cases): the form result always lies inside the RGB box of a non-negative neighbourhood',
  sweepOk, sweepDetail);
check('property sweep: where the two-step result is already inside the RGB box, the form is identical (third step is a no-op)',
  noopOk, sweepDetail);

// --- preserved behaviour: the CLAMP-FORM movement and the static pixel ----------------
const ghost = [0.95, 0.6, 0.7];
check('preserved: the CLAMP-FORM ghost movement is unchanged (0.8125, 0.7125, 0.6125)',
  vecNear(M.taaClampToNeighbourhoodForm(ghost, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax),
    [0.8125, 0.7125, 0.6125]));
const staticHist = [1.0, 0.9, 0.8];
check('preserved: a history colour equal to a neighbourhood sample is unmoved',
  vecNear(M.taaClampToNeighbourhoodForm(staticHist, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax),
    staticHist, 1e-12));
const staticGrey = [0.5, 0.5, 0.5];
const staticGreyFormed = M.taaClampToNeighbourhoodForm(
  staticGrey, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax);
check('preserved: a static in-box colour is unmoved exactly, so its keep factor is 1',
  vecNear(staticGreyFormed, staticGrey, 0)
    && M.taaClampAgeKeepFactor(staticGrey, staticGreyFormed, cloud.nMin, cloud.nMax) === 1);
check('preserved: the static pixel matures to the cap exactly as before',
  M.taaSampleCountAfterClamp(23, 1) === M.temporalSampleCountAfter(23)
    && M.temporalSampleCountAfter(23) === 24);

// --- shader form pins -------------------------------------------------------------------
const frag = M.TAA_ACCUM_FRAG;
check('shader: the first RGB neighbourhood clamp line is unchanged',
  frag.includes('vec3 clamped = clamp(histColor, nMin, nMax);'));
// Re-pinned by FIX-NP2TAA-CLAMP-FORM-B2 (#286): the YCoCg
// clamp's Y range is now the variance interval J_Y, so the
// clamp takes the component form below. The pinned
// property is the same (the YCoCg clamp is present and
// applies in sequence, before the re-clamp); the B2 unit's
// own test pins the J_Y construction.
check('shader: the YCoCg clamp is present in its current (B2) form',
  frag.includes('vec3 clampedYcocg = kaloTaaToYCoCg(clamped);')
  && frag.includes('clamped = kaloTaaFromYCoCg(vec3(')
  && frag.includes('clamp(clampedYcocg.x, jyLo, jyHi)'));
check('shader: the RGB re-clamp line is present',
  frag.includes('clamped = clamp(clamped, nMin, nMax);'));
check('shader: the re-clamp runs after the YCoCg clamp and before the age-on-clamp movement is read',
  frag.indexOf('clamped = kaloTaaFromYCoCg(') >= 0
  && frag.indexOf('clamped = kaloTaaFromYCoCg(') < frag.indexOf('clamped = clamp(clamped, nMin, nMax);')
  && frag.indexOf('clamped = clamp(clamped, nMin, nMax);') < frag.indexOf('float clampMove'));

// --- base untouched -----------------------------------------------------------------------
check('base: the sample cap still comes from the shared base (24)',
  M.TAA_MAX_SAMPLES === M.TEMPORAL_HISTORY_MAX_SAMPLES && M.TAA_MAX_SAMPLES === 24);
check('base: lib/taa.ts does not consume the variance gamma constant',
  !read('lib/taa.ts').includes('TEMPORAL_HISTORY_CLAMP_GAMMA'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
