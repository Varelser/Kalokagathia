// Wave C, foundation item 6 stage 2 — Weighted Blended OIT
// accumulation draws + composite (K6-4 / K6-7 / K6-8 / K6-9).
//
// Stage 1 (scripts/wavec-ki6-oit-foundation.test.mjs) pinned
// the base: store, size policy, float probe, weight math and
// the oitDepth varying. This suite pins stage 2's assembly:
//   - the oitAccum builder variants (points fragment output
//     swap + splat whole-string fragment): the shared OIT
//     uniform block, the weight / scene-depth twins, the
//     two-pass output forms, and the oitDepth implication on
//     both vertex builders.
//   - the default shader strings stay byte-identical (the
//     stage-1 sha256 pins), and the oitDepth-only variants
//     are unchanged by the stage-2 options.
//   - oitCompositeColor: the composite reduction's CPU twin
//     (guard -> discard, average division, alpha = 1 - rev).
//   - oitOcclusionSoftness: the fixed radius fraction.
//   - resolveOitAccumulatedDraws: the switching branch —
//     plan activity x Normal blending x splat form.
//   - the composite source's per-draw flags: a flag-only
//     change replaces the stored source (consumers re-render).
//   - the draw supply store round-trip.
//   - wiring source pins: the capture's two passes + diag
//     surface, the render outputs' hide + quad, the assets
//     hook's shared-dictionary variants + supply publish,
//     and the pool sort stop in runDepthSortPass.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki6-stage2-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

await build({
  stdin: {
    contents: `
      export {
        OIT_ACCUM_UNIFORMS_GLSL, OIT_COMPOSITE_FRAG_GLSL, OIT_COMPOSITE_MIN_ACCUM, OIT_COMPOSITE_VERT_GLSL,
        getOitCompositeSource, setOitCompositeSource, getOitDrawSupply, setOitDrawSupply,
        oitCompositeColor, oitOcclusionSoftness, resolveOitAccumulatedDraws,
      } from './lib/oitComposite.ts';
      export { buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG, DRAW_VERT_OIT_DEPTH, DRAW_FRAG_OIT_DEPTH } from './components/gpgpuShaderPoints.ts';
      export { buildSplatVert, buildSplatFrag, SPLAT_VERT, SPLAT_FRAG, SPLAT_VERT_OIT_DEPTH } from './components/gpgpuShaderSplats.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  OIT_ACCUM_UNIFORMS_GLSL, OIT_COMPOSITE_FRAG_GLSL, OIT_COMPOSITE_MIN_ACCUM, OIT_COMPOSITE_VERT_GLSL,
  getOitCompositeSource, setOitCompositeSource, getOitDrawSupply, setOitDrawSupply,
  oitCompositeColor, oitOcclusionSoftness, resolveOitAccumulatedDraws,
  buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG, DRAW_VERT_OIT_DEPTH, DRAW_FRAG_OIT_DEPTH,
  buildSplatVert, buildSplatFrag, SPLAT_VERT, SPLAT_FRAG, SPLAT_VERT_OIT_DEPTH,
} = lib;

const NORMAL = 1; // THREE.NormalBlending
const ADDITIVE = 2; // THREE.AdditiveBlending

// ----------------------------------------------------------------
// Default strings stay byte-identical (stage-1 pins)
{
  check('points vert: default hash pinned (byte-identical)', sha(DRAW_VERT) === '24ad38d4b2840ab2a41d4b9ee7e40727b6ded006a3cd8ac525ad2367b780b529', sha(DRAW_VERT));
// re-pinned by FIX-AGE-FLICKER: stock draw fragment changed (age-fade windows doubled); pins follow the measured current values. Design-value follow-up, not an assertion weakening.
  check('points frag: default hash pinned (byte-identical)', sha(DRAW_FRAG) === '3675efb509019cda1c4993066cc552f7478637cbcd077f7f327e289bdb1b5fb6', sha(DRAW_FRAG));
  check('splat vert: default hash pinned (byte-identical)', sha(SPLAT_VERT) === 'c5792ac88f553f01692f55055efce202bea44431f5a36f67cfef11fb49e80f7f', sha(SPLAT_VERT));
  check('splat frag: default hash pinned (byte-identical)', sha(SPLAT_FRAG) === 'a0aa266887491c1930533efbac350988dfbf677200d8d6aca2865b2d3ff6503a', sha(SPLAT_FRAG));
  check('points vert: oitDepth-only variant unchanged by stage 2', buildDrawVert({ oitDepth: true }) === DRAW_VERT_OIT_DEPTH);
  check('points frag: oitDepth-only variant unchanged by stage 2', buildDrawFrag({ oitDepth: true }) === DRAW_FRAG_OIT_DEPTH);
  check('splat vert: oitDepth-only variant unchanged by stage 2', buildSplatVert({ oitDepth: true }) === SPLAT_VERT_OIT_DEPTH);
  check('defaults carry no OIT accumulation surface', !DRAW_FRAG.includes('uOitMode') && !SPLAT_FRAG.includes('uOitMode') && !DRAW_VERT.includes('kaloOitWeight'));
}

// ----------------------------------------------------------------
// Points accumulation variant
{
  const vert = buildDrawVert({ oitAccum: true });
  check('points vert (accum): view-depth varying declared + written', vert.includes('varying float vViewDepth;') && vert.includes('vViewDepth = dist;'));
  check('points vert (accum): differs from stock only via the oitDepth splices', vert === buildDrawVert({ oitDepth: true }), 'accum vert should equal the oitDepth vert');
  const frag = buildDrawFrag({ oitAccum: true });
  check('points frag (accum): varying + shared uniforms present', frag.includes('varying float vViewDepth;') && frag.includes('uniform float uOitMode;') && frag.includes('uniform sampler2D uOitSceneDepth;') && frag.includes('uniform vec2 uOitResolution;'));
  check('points frag (accum): weight + scene-depth twins present', frag.includes('kaloOitWeight') && frag.includes('kaloViewDepthFromBuffer') && frag.includes('kaloDepthFadeFactor'));
  check('points frag (accum): stock output line replaced', !frag.includes('gl_FragColor = vec4(col, shapeAlpha * uOpacity'));
  check('points frag (accum): accumulation output form (col * a * W, a * W)', frag.includes('gl_FragColor = vec4(col * oitAlpha * oitW, oitAlpha * oitW);'));
  check('points frag (accum): revealage output is the plain alpha', frag.includes('gl_FragColor = vec4(oitAlpha);'));
  check('points frag (accum): alpha is the stock alpha expression', frag.includes('float oitAlpha = shapeAlpha * uOpacity * opacityMul * vPhaseMix * vDensityMul;'));
  check('points frag (accum): scene-depth fade gates on readiness', frag.includes('if (uOitDepthReady > 0.5)'));
  check('points frag (accum): composes with other variants', buildDrawFrag({ oitAccum: true, spinChannel: true }).includes('vSpinAngle') && buildDrawFrag({ oitAccum: true, vellumCrack: true }).includes('oitW'));
}

// ----------------------------------------------------------------
// Splat accumulation variant
{
  const vert = buildSplatVert({ oitAccum: true });
  check('splat vert (accum): equals the oitDepth vert (implication)', vert === SPLAT_VERT_OIT_DEPTH);
  check('splat vert (accum): composes with spin + fast path', buildSplatVert({ oitAccum: true, spinChannel: true }).includes('vViewDepth = -mvCenter.z;') && buildSplatVert({ oitAccum: true, monochromeFastPath: true }).includes('vViewDepth = -mvCenter.z;'));
  const frag = buildSplatFrag({ oitAccum: true });
  check('splat frag (accum): declarations present', frag.includes('varying float vViewDepth;') && frag.includes('uniform float uOitMode;') && frag.includes('kaloOitWeight') && frag.includes('kaloDepthFadeFactor'));
  check('splat frag (accum): gaussian alpha form kept', frag.includes('float oitAlpha = vColor.a * exp(-0.5 * d2);'));
  check('splat frag (accum): accumulation output form', frag.includes('gl_FragColor = vec4(vColor.rgb * oitAlpha * oitW, oitAlpha * oitW);'));
  check('splat frag (accum): revealage output is the plain alpha', frag.includes('gl_FragColor = vec4(oitAlpha);'));
  const fragAa = buildSplatFrag({ oitAccum: true, analyticAa: true });
  check('splat frag (accum AA): dilation form mirrored', fragAa.includes('float dil = 1.0 + foot * foot;') && fragAa.includes('exp(-0.5 * d2 / dil) / dil') && fragAa.includes('gl_FragColor = vec4(vColor.rgb * oitAlpha * oitW, oitAlpha * oitW);'));
  check('splat frag (stock/AA strings untouched)', buildSplatFrag() === SPLAT_FRAG && !buildSplatFrag({ analyticAa: true }).includes('uOitMode'));
}

// ----------------------------------------------------------------
// Composite reduction (CPU twin + GLSL pins)
{
  check('composite: guard discards at/under the epsilon', oitCompositeColor(0, 0, 0, OIT_COMPOSITE_MIN_ACCUM, 1) === null && oitCompositeColor(1, 1, 1, 0, 0.5) === null);
  const c = oitCompositeColor(0.4, 0.2, 0.1, 0.5, 0.25);
  check('composite: average division + alpha = 1 - rev', c !== null && near(c[0], 0.8) && near(c[1], 0.4) && near(c[2], 0.2) && near(c[3], 0.75), JSON.stringify(c));
  check('composite GLSL: reads revealage from the alpha channel', OIT_COMPOSITE_FRAG_GLSL.includes('texture2D(uRevealTex, vUv).a'));
  check('composite GLSL: guard + average + (avg, 1 - rev) form', OIT_COMPOSITE_FRAG_GLSL.includes('discard') && OIT_COMPOSITE_FRAG_GLSL.includes('acc.rgb / acc.a') && OIT_COMPOSITE_FRAG_GLSL.includes('1.0 - rev'));
  check('composite vert: fullscreen from uv, no camera transform', OIT_COMPOSITE_VERT_GLSL.includes('gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);'));
  check('accum uniforms block declares the full entry set', ['uOitMode', 'uOitCenterDepth', 'uOitRadius', 'uOitWeightScale', 'uOitSceneDepth', 'uOitDepthReady', 'uOitCamNear', 'uOitCamFar', 'uOitResolution', 'uOitDepthSoftness'].every((n) => OIT_ACCUM_UNIFORMS_GLSL.includes(n)));
}

// ----------------------------------------------------------------
// Occlusion softness
{
  check('softness: 10% of the radius', near(oitOcclusionSoftness(300), 30) && near(oitOcclusionSoftness(2.5), 0.25));
  check('softness: degenerate radius guarded to 1', near(oitOcclusionSoftness(0), 0.1) && near(oitOcclusionSoftness(Number.NaN), 0.1));
}

// ----------------------------------------------------------------
// Switching branch (resolveOitAccumulatedDraws)
{
  const supply = (over = {}) => ({
    pointsGeometry: {}, pointsMaterial: {}, splatGeometry: {}, splatMaterial: {},
    pointsMainMaterial: { blending: NORMAL }, splatMainMaterial: { blending: NORMAL },
    splatForm: 'pool', pointsActive: true, splatActive: true, weightScale: 1, bounceRadius: 300,
    ...over,
  });
  check('switch: no supply accumulates nothing', JSON.stringify(resolveOitAccumulatedDraws(null, NORMAL)) === '{"points":false,"splat":false}');
  check('switch: both normal + pool accumulates both', JSON.stringify(resolveOitAccumulatedDraws(supply(), NORMAL)) === '{"points":true,"splat":true}');
  check('switch: additive points stay legacy', resolveOitAccumulatedDraws(supply({ pointsMainMaterial: { blending: ADDITIVE } }), NORMAL).points === false);
  check('switch: additive splat stays legacy', resolveOitAccumulatedDraws(supply({ splatMainMaterial: { blending: ADDITIVE } }), NORMAL).splat === false);
  check('switch: columns splat stays legacy (points unaffected)', JSON.stringify(resolveOitAccumulatedDraws(supply({ splatForm: 'columns' }), NORMAL)) === '{"points":true,"splat":false}');
  check('switch: inactive draws never accumulate', JSON.stringify(resolveOitAccumulatedDraws(supply({ pointsActive: false, splatActive: false }), NORMAL)) === '{"points":false,"splat":false}');
}

// ----------------------------------------------------------------
// Composite source flags + supply store
{
  const texA = { id: 'accum' };
  const texR = { id: 'reveal' };
  setOitCompositeSource({ accumTexture: texA, revealTexture: texR, width: 64, height: 64, scale: 1, points: true, splat: false });
  const first = getOitCompositeSource();
  check('source: flags published', first?.points === true && first?.splat === false);
  setOitCompositeSource({ accumTexture: texA, revealTexture: texR, width: 64, height: 64, scale: 1, points: true, splat: false });
  check('source: identical publish deduped', getOitCompositeSource() === first);
  setOitCompositeSource({ accumTexture: texA, revealTexture: texR, width: 64, height: 64, scale: 1, points: false, splat: false });
  check('source: flag-only change replaces the stored source', getOitCompositeSource() !== first && getOitCompositeSource()?.points === false);
  setOitCompositeSource(null);
  check('source: null restores the legacy default', getOitCompositeSource() === null);

  const s = { pointsGeometry: {}, pointsMaterial: {}, splatGeometry: {}, splatMaterial: {}, pointsMainMaterial: {}, splatMainMaterial: {}, splatForm: 'pool', pointsActive: true, splatActive: false, weightScale: 2, bounceRadius: 120 };
  setOitDrawSupply(s);
  check('supply: round-trip', getOitDrawSupply() === s);
  setOitDrawSupply(null);
  check('supply: null clears', getOitDrawSupply() === null);
}

// ----------------------------------------------------------------
// Wiring source pins
{
  const capture = read('components/OitAccumulationCapture.tsx');
  check('wiring: capture resolves the accumulated set per frame', capture.includes('resolveOitAccumulatedDraws(supply, THREE.NormalBlending)'));
  check('wiring: capture runs both passes with the pinned blend factors', capture.includes('THREE.OneFactor') && capture.includes('THREE.OneMinusSrcColorFactor') && capture.includes('setOitPassMode(supply.pointsMaterial, 0)') && capture.includes('setOitPassMode(supply.pointsMaterial, 1)'));
  check('wiring: capture feeds the OIT uniforms (centre / radius / scale / depth)', capture.includes('feedOitUniforms') && capture.includes('oitDepthRange(camera.position, forward, supply.bounceRadius)'));
  check('wiring: capture publishes the per-draw flags', capture.includes('points: accumulated.points') && capture.includes('splat: accumulated.splat'));
  check('wiring: capture installs the __kaloOitDiag sibling surface', capture.includes('__kaloOitDiag') && capture.includes('captureOitStats') && capture.includes('readRenderTargetPixels'));

  const outputs = read('components/gpgpuRenderOutputs.tsx');
  check('wiring: outputs subscribe to the composite source', outputs.includes('useOitCompositeSource()'));
  check('wiring: outputs hide exactly the accumulated draws', outputs.includes('plan.pointSprites && !oitPoints') && outputs.includes('plan.splats && !oitSplat'));
  check('wiring: outputs mount the composite quad', outputs.includes('OIT_COMPOSITE_FRAG_GLSL') && outputs.includes('(oitPoints || oitSplat)'));

  const assets = read('components/useGpgpuDrawAssets.ts');
  check('wiring: assets build both variants over the shared dictionaries', assets.includes('uniforms: drawMat.uniforms') && assets.includes('uniforms: splatMat.uniforms') && assets.includes('oitAccum: true'));
  check('wiring: assets publish the draw supply only while the key stands', assets.includes('setOitDrawSupply({') && assets.includes('if (!config.gpgpuOitEnabled)'));
  check('wiring: assets declare the OIT uniform entries on both dictionaries', (assets.match(/uOitDepthSoftness/g) || []).length >= 2);

  const updates = read('components/gpgpuVisualUpdates.ts');
  check('wiring: pool sort stops while the source stands (DataTexture discriminates columns)', updates.includes("config.gpgpuOitEnabled && getOitCompositeSource() !== null && !(posTexture as THREE.DataTexture).isDataTexture"));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
