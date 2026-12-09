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
// Second stage (WC-KI9P2 SVGF2) extension:
//   - the splat-normal derivation twins (lib/splatNormals.ts):
//     minor axis, anisotropy strength, view transform,
//     camera-facing orientation, and the à-trous normal
//     guide weight's edge rules;
//   - the albedo separation (components/gpgpuShaderPyroVolume.ts
//     albedo variant + the pyroVolumeShadeMarch twin fields):
//     the separated albedo of a marched field is the medium
//     colour, with the temperature emission kept out;
//   - the demodulated guide (lib/svgfAlbedo.ts): an albedo
//     step no longer stops the à-trous luminance weight
//     while an illumination step still does (the cleaning
//     effect and the non-softening half, at twin level);
//   - the untouched-core pins: the accumulation fragment
//     carries neither new guide, the shared history base
//     file is byte-identical to the passed form, and every
//     pre-stage-2 shader string (splat stock, pyro stock)
//     is byte-identical under the new builder options.
// GPU-side image behaviour (convergence / ghosting /
// flicker on the real frame) is the real-GPU gate's
// territory, preregistered separately; it is not judged
// here (the unit's stop point).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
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
      export {
        svgfOn, resolveSvgfSettings, SVGF_ATROUS_ITERATIONS,
        SVGF_ATROUS_FRAG, SVGF_ACCUM_FRAG, SVGF_ATROUS_PHI_NORMAL, SVGF_ATROUS_PHI_LUMA,
      } from './lib/svgf.ts';
      export {
        splatNormalAxisIndex,
        splatAnisotropyStrength,
        splatNormalFromScaleQuat,
        splatNormalToView,
        splatNormalOrientView,
        splatNormalGuideWeight,
      } from './lib/splatNormals.ts';
      export { svgfDemodulatedGuideColor } from './lib/svgfAlbedo.ts';
      export { pyroVolumeShadeMarch } from './lib/pyroVolumeMath.ts';
      export { buildPyroVolumeFrag, PYRO_VOLUME_FRAG } from './components/gpgpuShaderPyroVolume.ts';
      export { buildSplatVert, buildSplatFrag, SPLAT_VERT, SPLAT_FRAG } from './components/gpgpuShaderSplats.ts';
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
// PIN RE-RECORDED 2026-12-08 (NP2-TAA-T2): the two capture mount
// predicates gained the TAA stage's term — the stage reads the same
// depth / velocity supplies, so it mounts the captures while it
// stands (the SVGF terms are unchanged).
check('depth capture mounts for the stage', read('components/AppScene.tsx').includes('gpgpuOitEnabled || svgfOn(effectiveConfig) || taaOn(effectiveConfig)'));
check('velocity capture mounts for the stage', read('components/AppScene.tsx').includes('(motionBlurOn(effectiveConfig) || svgfOn(effectiveConfig) || taaOn(effectiveConfig))'));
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

// --- second stage: splat normal derivation twins --------------------------
const v3near = (v, x, y, z) => near(v[0], x, 1e-9) && near(v[1], y, 1e-9) && near(v[2], z, 1e-9);
check('normal axis: smallest scale wins', M.splatNormalAxisIndex([1, 3, 2]) === 0
  && M.splatNormalAxisIndex([3, 1, 2]) === 1 && M.splatNormalAxisIndex([3, 2, 1]) === 2);
check('normal axis: ties resolve x then y', M.splatNormalAxisIndex([1, 1, 2]) === 0
  && M.splatNormalAxisIndex([2, 1, 1]) === 1);
check('anisotropy strength: flat / isotropic / zero',
  near(M.splatAnisotropyStrength([1, 3, 2]), 1 - 1 / 3, 1e-12)
  && M.splatAnisotropyStrength([2, 2, 2]) === 0
  && M.splatAnisotropyStrength([0, 0, 0]) === 0);
{
  const id = M.splatNormalFromScaleQuat([2, 1, 3], [0, 0, 0, 1]);
  check('normal derivation: identity rotation picks the minor column',
    v3near(id.normal, 0, 1, 0) && near(id.strength, 1 - 1 / 3, 1e-12), JSON.stringify(id));
  // 90 degrees about Y: q = (0, sin45, 0, cos45) maps the
  // local x axis to world (0, 0, -1).
  const s = Math.SQRT1_2;
  const rot = M.splatNormalFromScaleQuat([1, 3, 2], [0, s, 0, s]);
  check('normal derivation: rotation carries the minor axis',
    v3near(rot.normal, 0, 0, -1) && near(rot.strength, 1 - 1 / 3, 1e-12), JSON.stringify(rot));
}
check('normal view transform: identity view keeps the normal',
  v3near(M.splatNormalToView([1, 0, 0], [1, 0, 0, 0, 1, 0, 0, 0, 1]), 1, 0, 0));
check('normal view transform: view rotation applies column-wise',
  v3near(M.splatNormalToView([1, 0, 0], [0, 0, -1, 0, 1, 0, 1, 0, 0]), 0, 0, -1));
check('normal orient: away-facing flips toward the camera',
  v3near(M.splatNormalOrientView([0, 0, -1]), 0, 0, 1)
  && v3near(M.splatNormalOrientView([0, 0, 1]), 0, 0, 1));

// --- second stage: the normal guide weight --------------------------------
const PHI_N = M.SVGF_ATROUS_PHI_NORMAL;
check('normal phi is the registered 32', PHI_N === 32);
check('normal weight: identical full-strength normals pass',
  near(M.splatNormalGuideWeight([0, 0, 1, 1], [0, 0, 1, 1], PHI_N), 1, 1e-12));
check('normal weight: perpendicular full-strength normals stop',
  near(M.splatNormalGuideWeight([0, 0, 1, 1], [1, 0, 0, 1], PHI_N), 0, 1e-12));
check('normal weight: no coverage degrades to 1',
  M.splatNormalGuideWeight([0, 0, 0, 0], [0, 0, 1, 1], PHI_N) === 1
  && M.splatNormalGuideWeight([0, 0, 1, 1], [0, 0, 0, 0], PHI_N) === 1);
check('normal weight: half strength halves the stop',
  near(M.splatNormalGuideWeight([0, 0, 0.5, 1], [0.5, 0, 0, 1], PHI_N), 0.5, 1e-12));
check('normal weight: stored sums decode by their coverage',
  near(M.splatNormalGuideWeight([0, 0, 2, 2], [0, 0, 3, 3], PHI_N), 1, 1e-12));

// --- second stage: albedo separation in the march twin ---------------------
{
  const opt = { segLen: 1, norm: 1, color: [0.2, 0.4, 0.6] };
  const uni = M.pyroVolumeShadeMarch([1, 1], [0, 0], opt);
  check('albedo march: a uniform field separates to the medium colour',
    near(uni.albedo[0], 0.2) && near(uni.albedo[1], 0.4) && near(uni.albedo[2], 0.6),
    JSON.stringify(uni.albedo));
  check('albedo march: at unit shading the albedo shares the colour weights',
    near(uni.albedoAcc[0], uni.colorAcc[0]) && near(uni.albedoAcc[1], uni.colorAcc[1])
    && near(uni.albedoAcc[2], uni.colorAcc[2]),
    `${uni.albedoAcc} vs ${uni.colorAcc}`);
  const hot = M.pyroVolumeShadeMarch([1, 1], [3, 0], { ...opt, tempAmount: 0.5 });
  check('albedo march: temperature emission stays out of the albedo',
    near(hot.albedo[0], 0.2) && near(hot.albedo[1], 0.4) && hot.color[0] > hot.albedo[0] + 0.1,
    `albedo=${hot.albedo} color=${hot.color}`);
  const sparse = M.pyroVolumeShadeMarch([0, 2, 0.5], [0, 0, 0], opt);
  check('albedo march: the weights telescope over gated samples',
    near(sparse.albedo[0], 0.2) && near(sparse.albedo[1], 0.4) && near(sparse.albedo[2], 0.6),
    JSON.stringify(sparse.albedo));
}

// --- second stage: the demodulated guide's effect --------------------------
{
  // One illumination (1.0) under two medium colours (0.2 /
  // 0.8 grey): the raw luminance difference nearly stops
  // the à-trous weight; the demodulated guide recognises
  // one illumination and the weight passes (the cleaning
  // effect). One albedo (0.5) under two illuminations
  // (0.2 / 0.8): the guide keeps the step and the weight
  // still stops (the non-softening half).
  const sigma = 0.1;
  const kw = 0.25;
  const wOf = (dl) => kw * Math.exp(-Math.abs(dl) / (M.SVGF_ATROUS_PHI_LUMA * sigma + 0.0001));
  const lum = (c) => M.temporalLuminance(c[0], c[1], c[2]);
  const cA = [0.2, 0.2, 0.2];
  const cB = [0.8, 0.8, 0.8];
  const rawDl = Math.abs(lum(cB) - lum(cA));
  const gA = M.svgfDemodulatedGuideColor(cA, [0.2, 0.2, 0.2, 1]);
  const gB = M.svgfDemodulatedGuideColor(cB, [0.8, 0.8, 0.8, 1]);
  const guideDl = Math.abs(lum(gB) - lum(gA));
  check('demodulated guide: an albedo step no longer stops the filter',
    wOf(rawDl) < 0.01 * kw && near(guideDl, 0) && near(wOf(guideDl), kw),
    `raw=${wOf(rawDl)} guide=${wOf(guideDl)}`);
  const cC = [0.1, 0.1, 0.1];
  const cD = [0.4, 0.4, 0.4];
  const gC = M.svgfDemodulatedGuideColor(cC, [0.5, 0.5, 0.5, 1]);
  const gD = M.svgfDemodulatedGuideColor(cD, [0.5, 0.5, 0.5, 1]);
  check('demodulated guide: an illumination step still stops the filter',
    wOf(Math.abs(lum(gD) - lum(gC))) < 0.01 * kw,
    `w=${wOf(Math.abs(lum(gD) - lum(gC)))}`);
  check('demodulated guide: no coverage returns the colour',
    JSON.stringify(M.svgfDemodulatedGuideColor(cA, [0, 0, 0, 0])) === JSON.stringify(cA));
  check('demodulated guide: half coverage mixes the factor',
    near(M.svgfDemodulatedGuideColor([0.4, 0.4, 0.4], [0.1, 0.1, 0.1, 0.5])[0], 0.4 / 0.6));
}

// --- second stage: untouched core + string invariance ----------------------
check('accumulation core carries neither stage-2 guide',
  !M.SVGF_ACCUM_FRAG.includes('tNormal') && !M.SVGF_ACCUM_FRAG.includes('tAlbedo')
  && M.SVGF_ACCUM_FRAG.includes('kaloTemporalClampToBox'));
check('atrous carries the two stage-2 guides with their ready flags',
  M.SVGF_ATROUS_FRAG.includes('kaloSplatNormalWeight')
  && M.SVGF_ATROUS_FRAG.includes('kaloSvgfDemodulatedGuide')
  && M.SVGF_ATROUS_FRAG.includes('uNormalReady') && M.SVGF_ATROUS_FRAG.includes('uAlbedoReady'));
check('history base file is byte-identical to the passed form',
  createHash('sha256').update(read('lib/temporalHistory.ts')).digest('hex')
    === '15f1ee67c234c6b7ed36ca86a97eaedb982ad5d0beba87ae6ca130626b0c5a60');
check('splat stock strings stay byte-identical under the new option',
  M.buildSplatVert() === M.SPLAT_VERT && M.buildSplatFrag() === M.SPLAT_FRAG);
check('splat normal variant derives the minor axis in the vertex',
  M.buildSplatVert({ normalCapture: true }).includes('splatNormalAxis')
  && M.buildSplatVert({ normalCapture: true }).includes('vNormal')
  && !M.buildSplatVert({ normalCapture: true }).includes('vColor'));
check('splat normal fragment accumulates (normal * w, w)',
  M.buildSplatFrag({ normalCapture: true }).includes('vec4(vNormal * w, w)'));
check('pyro stock fragment stays byte-identical under the new option',
  M.buildPyroVolumeFrag() === M.PYRO_VOLUME_FRAG
  && M.buildPyroVolumeFrag({ gradTemp: true }) !== M.PYRO_VOLUME_FRAG);
check('pyro albedo variant accumulates the base colour with the march weights',
  M.buildPyroVolumeFrag({ albedo: true }).includes('albedoAcc += transmittance * a * uColor;')
  && M.buildPyroVolumeFrag({ gradTemp: true, albedo: true }).includes('albedoAcc += transmittance * a * pyroBase;')
  && M.buildPyroVolumeFrag({ albedo: true }).includes('vec3 color = albedoAcc / max(alpha, 1e-4);'));

// --- second stage: wiring pins ----------------------------------------------
check('pass feeds the two guides from the shared stores',
  read('components/svgfPass.ts').includes('getSplatNormalSource()')
  && read('components/svgfPass.ts').includes('getSvgfAlbedoSource()'));
check('normal capture mounts for the stage',
  read('components/AppScene.tsx').includes('svgfOn(effectiveConfig) && <SplatNormalCapture'));
check('albedo capture mounts beside the volume system',
  read('components/AppSceneLayerContent.tsx').includes('<VolumeAlbedoCapture'));
check('draw assets publish the normal supply while the key stands',
  read('components/useGpgpuDrawAssets.ts').includes('setSplatNormalDrawSupply')
  && read('components/useGpgpuDrawAssets.ts').includes('normalCapture: true'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
