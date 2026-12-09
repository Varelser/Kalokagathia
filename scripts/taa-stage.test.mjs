// Next-term plan 2, TAA track (AREA3 brief candidate A) — the
// TAA temporal anti-aliasing stage and its jitter hook.
// What this test pins:
//   - the stage's CPU twins (lib/taa.ts): the Halton radical
//     inverse and the centred jitter offsets (sub-pixel range,
//     known sequence values), the neighbourhood clamp, and the
//     jitter phase store's publish / read / reset roundtrip;
//   - the accumulation property the stage exists for, composed
//     from the shared base's CPU twins: a jittered static
//     sample folded through the base EMA converges (the
//     per-frame step shrinks to zero) and the neighbourhood
//     clamp keeps every folded value inside the current
//     frame's range (the ghost guard);
//   - the stage wiring (lib/taa.ts + lib/postFxStack.ts): the
//     opt-in key is the only gate, the default config has no
//     'taa' stage, and in every profile the stage sits
//     immediately before 'output-grade';
//   - the product-form pins (source text): the config field
//     and its default, the stack case, the capture mounts
//     extended for the stage (depth / velocity / jitter, the
//     jitter hook mounted before the previous-camera capture),
//     the safe-mode heavy set, the stage metadata, the panel
//     toggle and the parameter descriptions.
// GPU-side image behaviour (aliasing ratio / ghosting /
// flicker on the real frame) is the real-GPU gate's territory,
// preregistered separately at stage T4; it is not judged here
// (the unit's stop point).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.taa-stage-bundle-${process.pid}.mjs`);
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
        resolveTaaSettings,
        taaOn,
        haltonRadicalInverse,
        taaJitterOffsetPx,
        taaClampToNeighbourhood,
        noteTaaJitterPhase,
        getTaaJitterPhase,
        resetTaaJitterPhase,
        TAA_MAX_SAMPLES,
        TAA_ACCUM_FRAG,
      } from './lib/taa.ts';
      export {
        temporalSampleCountAfter,
        temporalBlendAlpha,
      } from './lib/temporalHistory.ts';
      export { getPostFxProfileOrder, getActivePostFxStageIds, getOrderedActivePostFxStageIds } from './lib/postFxStack.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- Halton jitter twins ---------------------------------------------------
check('halton: index 0 is 0 in any base', M.haltonRadicalInverse(0, 2) === 0 && M.haltonRadicalInverse(0, 3) === 0);
check('halton base 2: 1,2,3,4 -> 1/2, 1/4, 3/4, 1/8',
  near(M.haltonRadicalInverse(1, 2), 0.5, 1e-12) && near(M.haltonRadicalInverse(2, 2), 0.25, 1e-12)
  && near(M.haltonRadicalInverse(3, 2), 0.75, 1e-12) && near(M.haltonRadicalInverse(4, 2), 0.125, 1e-12));
check('halton base 3: 1,2,3,4 -> 1/3, 2/3, 1/9, 4/9',
  near(M.haltonRadicalInverse(1, 3), 1 / 3, 1e-12) && near(M.haltonRadicalInverse(2, 3), 2 / 3, 1e-12)
  && near(M.haltonRadicalInverse(3, 3), 1 / 9, 1e-12) && near(M.haltonRadicalInverse(4, 3), 4 / 9, 1e-12));
check('halton: invalid input degrades to 0',
  M.haltonRadicalInverse(-3, 2) === 0 && M.haltonRadicalInverse(5, 1) === 0
  && M.haltonRadicalInverse(Number.NaN, 2) === 0);
check('jitter offset: index 0 / invalid is the zero offset',
  M.taaJitterOffsetPx(0).x === 0 && M.taaJitterOffsetPx(0).y === 0
  && M.taaJitterOffsetPx(-2).x === 0 && M.taaJitterOffsetPx(Number.NaN).y === 0);
check('jitter offset: first sample is (0, -1/6)',
  near(M.taaJitterOffsetPx(1).x, 0, 1e-12) && near(M.taaJitterOffsetPx(1).y, -1 / 6, 1e-12));
{
  let inRange = true;
  let distinct = new Set();
  for (let i = 1; i <= 64; i += 1) {
    const o = M.taaJitterOffsetPx(i);
    if (!(o.x >= -0.5 && o.x < 0.5 && o.y >= -0.5 && o.y < 0.5)) inRange = false;
    distinct.add(`${o.x.toFixed(6)},${o.y.toFixed(6)}`);
  }
  check('jitter offset: 64 samples stay inside ±0.5 px', inRange);
  check('jitter offset: 64 samples are pairwise distinct', distinct.size === 64);
}

// --- neighbourhood clamp twin ----------------------------------------------
check('clamp: inside the box passes through',
  JSON.stringify(M.taaClampToNeighbourhood([0.5, 0.5, 0.5], [0, 0, 0], [1, 1, 1])) === '[0.5,0.5,0.5]');
check('clamp: each channel is limited independently',
  JSON.stringify(M.taaClampToNeighbourhood([-1, 0.5, 2], [0, 0.25, 0], [1, 0.75, 1])) === '[0,0.5,1]');
check('clamp: a collapsed box (min == max) forces the value onto it',
  JSON.stringify(M.taaClampToNeighbourhood([0.9, 0.1, 0.3], [0.3, 0.3, 0.3], [0.3, 0.3, 0.3])) === '[0.3,0.3,0.3]');

// --- jitter phase store ------------------------------------------------------
M.resetTaaJitterPhase();
check('phase store: null after reset', M.getTaaJitterPhase() === null);
M.noteTaaJitterPhase({ index: 7, offsetX: 0.125, offsetY: -0.25 });
check('phase store: published phase reads back',
  M.getTaaJitterPhase()?.index === 7 && M.getTaaJitterPhase()?.offsetX === 0.125);
M.noteTaaJitterPhase(null);
check('phase store: null publish clears the phase', M.getTaaJitterPhase() === null);

// --- accumulation property (base EMA + this stage's clamp) -------------------
// A static pixel whose jittered samples alternate around the
// true value: folding with the base's EMA weight converges,
// and clamping each history value into the current frame's
// neighbourhood range first never lets the fold leave the
// range the current frame itself spans (the ghost guard).
{
  let acc = 0.2;
  let count = 1;
  let earlyDeviation = 0;
  let lateDeviation = 0;
  let insideRange = true;
  for (let i = 1; i <= 200; i += 1) {
    const sample = i % 2 === 0 ? 0.8 : 0.2;
    const clamped = M.taaClampToNeighbourhood([acc, acc, acc], [0.2, 0.2, 0.2], [0.8, 0.8, 0.8])[0];
    const alpha = M.temporalBlendAlpha(count);
    acc = clamped + (sample - clamped) * alpha;
    count = M.temporalSampleCountAfter(count);
    if (!(acc >= 0.2 && acc <= 0.8)) insideRange = false;
    if (i < 10) earlyDeviation = Math.max(earlyDeviation, Math.abs(acc - 0.5));
    if (i >= 190) lateDeviation = Math.max(lateDeviation, Math.abs(acc - 0.5));
  }
  check('accumulation: folded value never leaves the neighbourhood range', insideRange);
  check('accumulation: settles on the sample mean', near(acc, 0.5, 0.05), `acc=${acc}`);
  check('accumulation: residual oscillation shrinks (flicker damping)',
    lateDeviation < earlyDeviation * 0.1, `${earlyDeviation} -> ${lateDeviation}`);
  check('accumulation: sample count caps at the shared max', count === M.TAA_MAX_SAMPLES);
}

// --- stage wiring -------------------------------------------------------------
check('settings: literal-true only',
  M.taaOn({ postTaaEnabled: true }) === true
  && M.taaOn({ postTaaEnabled: false }) === false
  && M.taaOn({ postTaaEnabled: 1 }) === false
  && M.taaOn({}) === false
  && M.resolveTaaSettings({ postTaaEnabled: true }).enabled === true);
check('default config carries the key off', M.DEFAULT_CONFIG.postTaaEnabled === false);
check('default config has no taa stage', !M.getActivePostFxStageIds(M.DEFAULT_CONFIG).includes('taa'));
check('enabled config gains the taa stage',
  M.getActivePostFxStageIds({ ...M.DEFAULT_CONFIG, postTaaEnabled: true }).includes('taa'));
for (const profile of ['manual', 'touch-feedback', 'particular-glow', 'retro-feedback', 'dream-smear']) {
  const order = M.getPostFxProfileOrder(profile);
  check(`profile ${profile}: taa sits immediately before output-grade`,
    order[order.indexOf('output-grade') - 1] === 'taa');
}
check('ordered active stages keep taa immediately before output-grade',
  (() => {
    const ordered = M.getOrderedActivePostFxStageIds({
      ...M.DEFAULT_CONFIG, postTaaEnabled: true, postExposure: 2,
    });
    return ordered[ordered.indexOf('output-grade') - 1] === 'taa';
  })());

// --- shader form pins -----------------------------------------------------------
check('accum shader: neighbourhood min/max clamp is the clamp form',
  M.TAA_ACCUM_FRAG.includes('clamp(histColor, nMin, nMax)'));
check('accum shader: reprojection comes from the shared history chunk',
  M.TAA_ACCUM_FRAG.includes('kaloTemporalWorldFromDepth') && M.TAA_ACCUM_FRAG.includes('kaloTemporalDecodeVelocity'));
check('accum shader: the variance-clamp box is never called on the history colour (that is the SVGF stage form)',
  !M.TAA_ACCUM_FRAG.includes('kaloTemporalClampToBox(histColor'));

// --- product-form pins (source text) ---------------------------------------------
check('config field declared', read('types/configCore.ts').includes('postTaaEnabled: boolean'));
check('default is false in the post defaults', read('lib/appStateDefaultPostAmbient.ts').includes('postTaaEnabled: false'));
check('pass case wired in the composer host', read('components/AppScenePostFx.tsx').includes("case 'taa'"));
{
  const scene = read('components/AppScene.tsx');
  check('depth capture mounts for the stage', scene.includes('taaOn(effectiveConfig)') && scene.includes('<SceneDepthCapture />'));
  check('velocity capture mounts for the stage', scene.includes('<ParticleVelocityCapture config={effectiveConfig} />'));
  check('jitter hook mounts before the previous-camera capture',
    scene.indexOf('<TaaJitterCapture />') >= 0
    && scene.indexOf('<TaaJitterCapture />') < scene.indexOf('<PrevCameraMatrixCapture />'));
}
check('jitter hook offsets the projection elements and skips deterministic jobs',
  read('components/TaaJitterCapture.tsx').includes('elements[8]') && read('components/TaaJitterCapture.tsx').includes('isDeterministicJobActive'));
check('safe mode treats the stage as heavy', read('lib/safeMode.ts').includes("'taa',"));
check('stage metadata covers taa', read('lib/postFxStageMeta.ts').includes("id: 'taa'"));
check('parameter description exists (ja)', read('lib/parameterDescriptions.ts').includes('postTaaEnabled'));
check('parameter description exists (en)', read('lib/parameterDescriptionsEn.ts').includes('postTaaEnabled'));
check('panel toggle entry exists', read('lib/panelToggleEntries.ts').includes("key: 'postTaaEnabled'"));
check('ai control catalog entry exists', read('lib/aiControlCatalog.ts').includes('postTaaEnabled'));
check('panel toggle wired', read('components/controlPanelGlobalDisplayPostFx.tsx').includes("updateConfig('postTaaEnabled', v)"));
check('pass reads its supplies from the shared stores',
  read('components/taaPass.ts').includes('getSceneDepthSource')
  && read('components/taaPass.ts').includes('getMotionVelocitySource')
  && read('components/taaPass.ts').includes('getPrevCameraMatrix'));
check('pass holds its own history instance over the shared base',
  read('components/taaPass.ts').includes('new TemporalHistory()'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
