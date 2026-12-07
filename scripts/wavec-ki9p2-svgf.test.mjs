// Wave C, foundation item 9 body (WC-KI9P2 remainder) — the
// SVGF temporal denoise stage and the shared history base.
// What this test pins:
//   - the history-base CPU twins (lib/temporalHistory.ts):
//     sample-count cap, EMA alpha, moments variance, the
//     neighbourhood clamp, the depth-rejection predicate and
//     the reprojection mapping — including the property the
//     stage exists for: a noisy alternating input's EMA
//     settles (the per-frame step shrinks to zero);
//   - the stage wiring (lib/svgf.ts + lib/postFxStack.ts):
//     the opt-in key is the only gate, the default config
//     has no 'svgf' stage, and in every profile the stage
//     sits immediately before 'bloom';
//   - the product-form pins (source text): the config field
//     and its default, the stack case, the capture mounts
//     extended for the stage, the safe-mode heavy set, the
//     stage metadata and the parameter description.
// GPU-side image behaviour (convergence / ghosting /
// flicker on the real frame) is the real-GPU gate's
// territory, preregistered separately; it is not judged
// here (the unit's stop point).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.wc-ki9p2-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export {
        TEMPORAL_HISTORY_MAX_SAMPLES,
        temporalSampleCountAfter,
        temporalBlendAlpha,
        temporalLuminance,
        temporalMomentsVariance,
        temporalClampScalar,
        temporalDepthRejects,
        temporalReproject,
      } from './lib/temporalHistory.ts';
      export { svgfOn, resolveSvgfSettings, SVGF_ATROUS_ITERATIONS } from './lib/svgf.ts';
      export { getPostFxProfileOrder, getActivePostFxStageIds } from './lib/postFxStack.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- history-base CPU twins ---------------------------------------------
check('sample count: first frame primes at 1', M.temporalSampleCountAfter(0) === 1);
check('sample count: grows by one', M.temporalSampleCountAfter(7) === 8);
check('sample count: caps at the max', M.temporalSampleCountAfter(23) === M.TEMPORAL_HISTORY_MAX_SAMPLES
  && M.temporalSampleCountAfter(1000) === M.TEMPORAL_HISTORY_MAX_SAMPLES);
check('sample count: negative history is treated as empty', M.temporalSampleCountAfter(-4) === 1);
check('blend alpha: first frame takes the sample whole', M.temporalBlendAlpha(0) === 1);
check('blend alpha: 1 / count after', near(M.temporalBlendAlpha(3), 0.25, 1e-12)
  && near(M.temporalBlendAlpha(1000), 1 / M.TEMPORAL_HISTORY_MAX_SAMPLES, 1e-12));
check('luminance: Rec.709 weights', near(M.temporalLuminance(1, 0, 0), 0.2126, 1e-12)
  && near(M.temporalLuminance(1, 1, 1), 1, 1e-12));
check('moments variance: constant signal has none', M.temporalMomentsVariance(0.5, 0.25) === 0);
check('moments variance: E[x^2] - E[x]^2', near(M.temporalMomentsVariance(0.5, 0.26), 0.01, 1e-12));
check('moments variance: never negative', M.temporalMomentsVariance(0.5, 0.2) === 0);
check('clamp: inside / below / above the mean ± gamma*sigma box',
  M.temporalClampScalar(0.5, 0, 1, 1) === 0.5
  && M.temporalClampScalar(-2, 0, 1, 1) === -1 && M.temporalClampScalar(2, 0, 1, 1) === 1);
check('clamp: a collapsed sigma collapses the box onto the mean',
  M.temporalClampScalar(0.5, 0, 0.1, 1) === 0.1 && M.temporalClampScalar(0.5, 0.25, 0, 3) === 0.25);
check('depth rejects: inside the band passes', M.temporalDepthRejects(10, 10.4, 0.05, 0.01) === false);
check('depth rejects: outside the band rejects', M.temporalDepthRejects(10, 10.6, 0.05, 0.01) === true);
check('depth rejects: non-finite always rejects', M.temporalDepthRejects(NaN, 1, 0.05, 0.01) === true
  && M.temporalDepthRejects(1, Infinity, 0.05, 0.01) === true);
check('depth rejects: behind the camera rejects', M.temporalDepthRejects(10, -1, 0.05, 0.01) === true);

// The property the stage exists for: an alternating noisy
// input's EMA settles — the running mean converges and the
// per-frame step shrinks toward zero (flicker damping),
// while the moments keep the true variance of the signal.
{
  let v = 0;
  let m1 = 0;
  let m2 = 0;
  let earlyDeviation = 0;
  let lateDeviation = 0;
  for (let i = 0; i < 200; i += 1) {
    const x = i % 2 === 0 ? 1.5 : -0.5;
    const alpha = M.temporalBlendAlpha(i);
    v += (x - v) * alpha;
    m1 += (x - m1) * alpha;
    m2 += (x * x - m2) * alpha;
    if (i < 10) earlyDeviation = Math.max(earlyDeviation, Math.abs(v - 0.5));
    if (i >= 190) lateDeviation = Math.max(lateDeviation, Math.abs(v - 0.5));
  }
  check('EMA settles on the noisy signal mean', near(v, 0.5, 0.05), `v=${v}`);
  check('EMA residual oscillation shrinks (flicker damping)',
    lateDeviation < earlyDeviation * 0.1, `${earlyDeviation} -> ${lateDeviation}`);
  const variance = M.temporalMomentsVariance(m1, m2);
  check('moments keep the signal variance', variance > 0.9 && variance < 1.1, `var=${variance}`);
}

// Reprojection round-trip on a synthetic camera pair: the
// current view-projection is the identity, the previous one
// translates +0.2 in clip x.
{
  const I = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const T = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.2, 0, 0, 1]);
  const r = M.temporalReproject(0.6, 0.4, 0.5, I, T, I, 0, 0);
  check('reprojection: camera motion shifts the sample', near(r.u, 0.7, 1e-9) && near(r.v, 0.4, 1e-9) && r.inside, JSON.stringify(r));
  const rv = M.temporalReproject(0.6, 0.4, 0.5, I, T, I, 0.1, -0.05);
  check('reprojection: particle velocity is subtracted', near(rv.u, 0.6, 1e-9) && near(rv.v, 0.45, 1e-9), JSON.stringify(rv));
  const T2 = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]);
  const ro = M.temporalReproject(0.6, 0.4, 0.5, I, T2, I, 0, 0);
  check('reprojection: off-screen history is outside', ro.inside === false, JSON.stringify(ro));
}

// --- stage wiring ---------------------------------------------------------
check('svgfOn: only the literal true stands', M.svgfOn({ postSvgfEnabled: true }) === true
  && M.svgfOn({}) === false && M.svgfOn({ postSvgfEnabled: 1 }) === false
  && M.svgfOn({ postSvgfEnabled: 'true' }) === false && M.svgfOn(null) === false);
check('resolveSvgfSettings mirrors the key', M.resolveSvgfSettings({}).enabled === false
  && M.resolveSvgfSettings({ postSvgfEnabled: true }).enabled === true);
check('atrous iterations are the registered 3', M.SVGF_ATROUS_ITERATIONS === 3);
check('default config carries the key off', M.DEFAULT_CONFIG.postSvgfEnabled === false);
check('default config has no svgf stage', !M.getActivePostFxStageIds(M.DEFAULT_CONFIG).includes('svgf'));
check('enabled config gains the svgf stage',
  M.getActivePostFxStageIds({ ...M.DEFAULT_CONFIG, postSvgfEnabled: true }).includes('svgf'));
for (const profile of ['manual', 'touch-feedback', 'particular-glow', 'retro-feedback', 'dream-smear']) {
  const order = M.getPostFxProfileOrder(profile);
  check(`profile ${profile}: svgf sits immediately before bloom`,
    order.indexOf('svgf') >= 0 && order.indexOf('bloom') === order.indexOf('svgf') + 1,
    order.join(','));
}

// --- product-form source pins ---------------------------------------------
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
check('config field declared', read('types/configCore.ts').includes('postSvgfEnabled: boolean'));
check('default is false in the post defaults', read('lib/appStateDefaultPostAmbient.ts').includes('postSvgfEnabled: false'));
check('pass case wired in the composer host', read('components/AppScenePostFx.tsx').includes("case 'svgf'")
  && read('components/AppScenePostFx.tsx').includes('new SvgfPass()'));
check('depth capture mounts for the stage', read('components/AppScene.tsx').includes('gpgpuOitEnabled || svgfOn(effectiveConfig)'));
check('velocity capture mounts for the stage', read('components/AppScene.tsx').includes('(motionBlurOn(effectiveConfig) || svgfOn(effectiveConfig))'));
check('safe mode treats the stage as heavy', read('lib/safeMode.ts').includes("'svgf',"));
check('stage metadata covers svgf', read('lib/postFxStageMeta.ts').includes("id: 'svgf'"));
check('parameter description exists (ja)', read('lib/parameterDescriptions.ts').includes('postSvgfEnabled'));
check('parameter description exists (en)', read('lib/parameterDescriptionsEn.ts').includes('postSvgfEnabled'));
check('panel toggle wired', read('components/controlPanelGlobalDisplayPostFx.tsx').includes("updateConfig('postSvgfEnabled', v)"));
check('pass reads its supplies from the shared stores',
  read('components/svgfPass.ts').includes('getSceneDepthSource()')
  && read('components/svgfPass.ts').includes('getPrevCameraMatrix()')
  && read('components/svgfPass.ts').includes('getMotionVelocitySource()'));
check('history base is a shared module with the TAA connection point',
  read('lib/temporalHistory.ts').includes('class TemporalHistory')
  && read('lib/temporalHistory.ts').includes('TEMPORAL_HISTORY_GLSL'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
