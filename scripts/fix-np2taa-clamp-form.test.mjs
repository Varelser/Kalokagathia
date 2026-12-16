// FIX-NP2TAA-CLAMP-FORM — the TAA accumulation stage's clamp
// form (NP2-TAA (c) ghost residual, second stage after
// FIX-NP2TAA-AGE-ON-CLAMP). What this test pins:
//   - the YCoCg (luma / chroma) CPU twins (lib/taa.ts): the
//     transform's known values and its exact invertibility,
//     including HDR colours;
//   - the combined clamp twin: the history colour is limited
//     first to the neighbourhood's RGB min/max box and then
//     to the same neighbourhood's YCoCg min/max box (a
//     sequential projection, not the two boxes'
//     intersection) — a
//     colour the RGB box alone passes unchanged is moved
//     when it sits off the neighbourhood's colour direction
//     (the point-cloud ghost case), the clamped colour lies
//     inside both boxes in that pinned case (a property of
//     the case, not a guarantee of the sequential form), a
//     collapsed neighbourhood collapses the result onto the
//     single colour, and a colour that
//     differs only along the neighbourhood's direction (a
//     pure brightness step at the same chromaticity) is NOT
//     moved beyond the RGB clamp — the recorded limit of
//     this form;
//   - the composition with the age-on-clamp discount: the
//     form's movement feeds the keep factor, while a static
//     in-box pixel is untouched and matures to the cap
//     exactly as before (the flicker guard);
//   - the shader form (source pins on TAA_ACCUM_FRAG): both
//     boxes are built from the current frame's 3x3 samples,
//     the RGB clamp line is unchanged, the YCoCg clamp is
//     applied to its result before the age discount reads
//     the movement, and the shared base's variance clamp is
//     still never called by this stage (that remains the
//     SVGF stage's form);
//   - the shared base is untouched by the unit: the variance
//     gamma constant is not consumed here and the sample cap
//     still comes from lib/temporalHistory.ts.
// GPU-side image behaviour (the (c) re-verification frame)
// is the definition lead's real-GPU frame after landing; it
// is not judged here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-np2taa-clamp-form-bundle-${process.pid}.mjs`);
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

// --- YCoCg transform: known values ----------------------------------------------
check('ycocg: pure red maps to (0.25, 0.5, -0.25)',
  vecNear(M.taaToYCoCg([1, 0, 0]), [0.25, 0.5, -0.25]));
check('ycocg: pure green maps to (0.5, 0, 0.5)',
  vecNear(M.taaToYCoCg([0, 1, 0]), [0.5, 0, 0.5]));
check('ycocg: pure blue maps to (0.25, -0.5, -0.25)',
  vecNear(M.taaToYCoCg([0, 0, 1]), [0.25, -0.5, -0.25]));
check('ycocg: grey has zero chroma',
  vecNear(M.taaToYCoCg([0.4, 0.4, 0.4]), [0.4, 0, 0]));
for (const c of [[0.9, 0.85, 0.75], [2.5, 1.2, 0.3], [0.01, 0.02, 0.03], [1, 1, 1], [0.13, 0.57, 0.91]]) {
  check(`ycocg: round trip is exact for [${c}]`,
    vecNear(M.taaFromYCoCg(M.taaToYCoCg(c)), c, 1e-12));
}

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

// Point-cloud neighbourhood: dark gaps and one warm bright point.
const cloudSamples = [
  [0, 0, 0], [0, 0, 0], [0, 0, 0],
  [0, 0, 0], [0, 0, 0], [0, 0, 0],
  [0, 0, 0], [0, 0, 0], [1.0, 0.9, 0.8],
];
const cloud = boxesOf(cloudSamples);
check('cloud neighbourhood: RGB box spans gap black to the bright point',
  vecNear(cloud.nMin, [0, 0, 0]) && vecNear(cloud.nMax, [1.0, 0.9, 0.8]));
check('cloud neighbourhood: YCoCg box is (0,0,0)..(0.9,0.1,0)',
  vecNear(cloud.cMin, [0, 0, 0]) && vecNear(cloud.cMax, [0.9, 0.1, 0]));

// --- the ghost case: inside the RGB box, off the colour direction ----------------
const ghost = [0.95, 0.6, 0.7];
const legacy = M.taaClampToNeighbourhood(ghost, cloud.nMin, cloud.nMax);
check('ghost colour: the legacy RGB clamp leaves it unmoved (the defect)',
  vecNear(legacy, ghost));
const formed = M.taaClampToNeighbourhoodForm(ghost, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax);
check('ghost colour: the clamp form moves it to (0.8125, 0.7125, 0.6125)',
  vecNear(formed, [0.8125, 0.7125, 0.6125]), JSON.stringify(formed));
check('ghost colour: the formed colour lies inside both boxes',
  inBox(formed, cloud.nMin, cloud.nMax) && inBox(M.taaToYCoCg(formed), cloud.cMin, cloud.cMax));
const move = Math.hypot(formed[0] - ghost[0], formed[1] - ghost[1], formed[2] - ghost[2]);
check('ghost colour: the form movement is substantial (> 0.15)', move > 0.15, String(move));

// Slightly off-hue bright colour: moved only through its chroma excess.
const nearGhost = [0.9, 0.85, 0.75];
const nearFormed = M.taaClampToNeighbourhoodForm(nearGhost, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax);
check('near-hue colour: the form moves it to (0.9125, 0.8375, 0.7625)',
  vecNear(nearFormed, [0.9125, 0.8375, 0.7625]), JSON.stringify(nearFormed));

// --- the recorded limit: a pure brightness step on the same direction ------------
const greySamples = [
  [0, 0, 0], [0, 0, 0], [0, 0, 0],
  [0, 0, 0], [0.5, 0.5, 0.5], [0, 0, 0],
  [0, 0, 0], [0, 0, 0], [1, 1, 1],
];
const grey = boxesOf(greySamples);
const greyHist = [0.6, 0.6, 0.6];
check('pure-luma colour: the form does not move it beyond the RGB clamp (recorded limit)',
  vecNear(M.taaClampToNeighbourhoodForm(greyHist, grey.nMin, grey.nMax, grey.cMin, grey.cMax),
    M.taaClampToNeighbourhood(greyHist, grey.nMin, grey.nMax)));

// --- collapsed neighbourhood ------------------------------------------------------
const flatSamples = Array.from({ length: 9 }, () => [0.3, 0.2, 0.1]);
const flat = boxesOf(flatSamples);
check('collapsed neighbourhood: any history colour clamps onto the single colour',
  vecNear(M.taaClampToNeighbourhoodForm([0.9, 0.1, 0.5], flat.nMin, flat.nMax, flat.cMin, flat.cMax),
    [0.3, 0.2, 0.1], 1e-12));

// --- composition with the age-on-clamp discount ------------------------------------
const keepForm = M.taaClampAgeKeepFactor(ghost, formed, cloud.nMin, cloud.nMax);
check('composition: the form movement discounts the keep factor below 1',
  keepForm < 1 && keepForm > 0.8, String(keepForm));
const staticHist = [1.0, 0.9, 0.8];
const staticFormed = M.taaClampToNeighbourhoodForm(staticHist, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax);
check('composition: a history colour equal to a neighbourhood sample is unmoved',
  vecNear(staticFormed, staticHist, 1e-12));
const staticGrey = [0.5, 0.5, 0.5];
const staticGreyFormed = M.taaClampToNeighbourhoodForm(staticGrey, cloud.nMin, cloud.nMax, cloud.cMin, cloud.cMax);
check('composition: a static in-box colour is unmoved exactly',
  vecNear(staticGreyFormed, staticGrey, 0));
check('composition: the static pixel matures to the cap exactly as before',
  M.taaSampleCountAfterClamp(23, M.taaClampAgeKeepFactor(staticGrey, staticGreyFormed, cloud.nMin, cloud.nMax))
    === M.temporalSampleCountAfter(23)
    && M.temporalSampleCountAfter(23) === 24);

// Ghost convergence: one blend step from a matured count, current = dark gap.
const blend = (clampedColour, hist, count, cur) => {
  const keep = M.taaClampAgeKeepFactor(hist, clampedColour, cloud.nMin, cloud.nMax);
  const newCount = M.taaSampleCountAfterClamp(count, keep);
  const alpha = 1 / newCount;
  return clampedColour.map((c, i) => c + (cur[i] - c) * alpha);
};
const cur = [0, 0, 0];
const legacyStep = blend(legacy, ghost, 24, cur);
const formStep = blend(formed, ghost, 24, cur);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
check('ghost convergence: one formed step lands closer to the current frame than one legacy step',
  dist(formStep, cur) < dist(legacyStep, cur) - 0.005,
  `legacy ${dist(legacyStep, cur)} vs form ${dist(formStep, cur)}`);

// --- shader form pins ----------------------------------------------------------------
const frag = M.TAA_ACCUM_FRAG;
check('shader: YCoCg helpers are defined',
  frag.includes('vec3 kaloTaaToYCoCg(vec3 c)') && frag.includes('vec3 kaloTaaFromYCoCg(vec3 c)'));
check('shader: YCoCg transform coefficients match the CPU twins',
  frag.includes('0.25 * c.r + 0.5 * c.g + 0.25 * c.b')
  && frag.includes('0.5 * c.r - 0.5 * c.b')
  && frag.includes('-0.25 * c.r + 0.5 * c.g - 0.25 * c.b')
  && frag.includes('vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z)'));
check('shader: the RGB neighbourhood clamp line is unchanged',
  frag.includes('vec3 clamped = clamp(histColor, nMin, nMax);'));
check('shader: the YCoCg box accumulates over the same neighbourhood samples',
  frag.includes('cMin = min(cMin, sYcocg);') && frag.includes('cMax = max(cMax, sYcocg);'));
// Re-pinned by FIX-NP2TAA-CLAMP-FORM-B2 (#286): the YCoCg
// clamp's Y range is now the variance interval J_Y, so the
// application takes the component form below. The pinned
// properties are the same (the YCoCg clamp applies to the
// RGB-clamped colour, before the age-on-clamp movement is
// read); the B2 unit's own test pins the J_Y construction.
check('shader: the YCoCg clamp is applied to the RGB-clamped colour',
  frag.includes('vec3 clampedYcocg = kaloTaaToYCoCg(clamped);')
  && frag.includes('clamped = kaloTaaFromYCoCg(vec3(')
  && frag.includes('clamp(clampedYcocg.x, jyLo, jyHi)'));
check('shader: the form clamp runs before the age-on-clamp movement is read',
  frag.indexOf('clamp(clampedYcocg.x, jyLo, jyHi)') >= 0
  && frag.indexOf('clamp(clampedYcocg.x, jyLo, jyHi)') < frag.indexOf('float clampMove'));
check('shader: the variance clamp of the shared base is never called on the history colour (SVGF stage form)',
  !frag.includes('kaloTemporalClampToBox(histColor') && !frag.includes('kaloTemporalClampToBox(clamped')
  && frag.split('kaloTemporalClampToBox').length - 1 === 1
  && frag.includes('vec3 kaloTemporalClampToBox(vec3 value'));

// --- base untouched ---------------------------------------------------------------------
check('base: the sample cap still comes from the shared base (24)',
  M.TAA_MAX_SAMPLES === M.TEMPORAL_HISTORY_MAX_SAMPLES && M.TAA_MAX_SAMPLES === 24);
check('base: lib/taa.ts does not consume the variance gamma constant',
  !read('lib/taa.ts').includes('TEMPORAL_HISTORY_CLAMP_GAMMA'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
