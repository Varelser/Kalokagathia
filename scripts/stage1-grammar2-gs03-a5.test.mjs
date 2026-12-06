// GS-03 consumer side (leakage inventory A5): the consumers
// of the unit-1 lineage texture and the unit-2 Aux REP —
// the diag readback aggregation (lib/auxLineageStats.ts +
// captureLineageStats) and the Aux draw's cohort colour
// variant (the gpgpuAuxLineageColor mix). Design: the A5
// section of kalokagathia-pro/expanded-ruler/
// leakage-disposition-proposals-20261202.md and the unit
// record record-gs03-a5-consumer-impl.md.
//
// Cases:
//  1 new key: the cohort colour mix defaults to 0, and the
//    default config resolves the lineage variant off
//  2 activation resolution: the variant engages only while
//    the lineage texture stands AND the mix is above 0 —
//    lineage off makes the rate inert, rate 0 keeps the
//    stock strings (the auxInheritColorActive shape)
//  3 readback summarizers: the lineage summary over active
//    texels only (park-form texels ignored, unrecorded
//    active texels counted but not recorded), cohort
//    populations, generation / snapshot / parent stats,
//    the empty case; the Aux REP state distribution
//  4 cohort colour twin: deterministic, in range, key 0 is
//    the pinned hue-0 colour, neighbouring keys differ;
//    the GLSL carries the same constants
//  5 default-configuration invariance: every draw builder
//    without the lineage option returns the pre-A5 strings
//    byte-for-byte (all shadowMap / inherit / slotMix
//    combinations), and no lineage section leaks into them
//  6 lineage draw variant: the uniform + varyings are
//    declared once, the vertex samples the lineage texel
//    and gates on the generation, the fragment mixes last
//    (after the inheritance mix and the shadow scaling) in
//    every composition
//  7 wiring pins: the draw assets carry the uniforms and
//    swap on the lineage condition, the scene syncs the
//    texture + mix per level, publishes the lineage / REP
//    targets, and the diag context + capture exist
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs03a5-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const count = (s, sub) => s.split(sub).length - 1;
const near = (a, b) => Math.abs(a - b) < 1e-9;

await build({
  stdin: {
    contents: `
      export {
        AUX_DRAW_VERT, AUX_DRAW_FRAG, AUX_DRAW_VERT_PHASE30, AUX_DRAW_FRAG_PHASE30,
        buildAuxDrawVert, buildAuxDrawFrag,
      } from './components/gpgpuShaderAux.ts';
      export {
        auxLineageEnabled, auxLineageColorActive,
      } from './lib/auxInherit.ts';
      export {
        summarizeLineageTexels, summarizeAuxRepTexels, auxCohortColor,
        AUX_COHORT_HUE_STEP, AUX_COHORT_SATURATION, AUX_COHORT_VALUE,
      } from './lib/auxLineageStats.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  AUX_DRAW_VERT, AUX_DRAW_FRAG, AUX_DRAW_VERT_PHASE30, AUX_DRAW_FRAG_PHASE30,
  buildAuxDrawVert, buildAuxDrawFrag,
  auxLineageEnabled, auxLineageColorActive,
  summarizeLineageTexels, summarizeAuxRepTexels, auxCohortColor,
  AUX_COHORT_HUE_STEP, AUX_COHORT_SATURATION, AUX_COHORT_VALUE,
  APP_STATE_DEFAULT_GPGPU,
} = lib;

const D = APP_STATE_DEFAULT_GPGPU;
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// ── 1. New key default ────────────────────────────────────
check('gpgpuAuxLineageColor defaults to 0', D.gpgpuAuxLineageColor === 0,
  String(D.gpgpuAuxLineageColor));
check('default config resolves the lineage colour variant off',
  auxLineageColorActive(D) === false);

// ── 2. Activation resolution ──────────────────────────────
const cfg = (over) => ({ gpgpuAuxLineageEnabled: 0, gpgpuAuxLineageColor: 0, ...over });
check('lineage off + mix 1: variant off (the rate is inert on its own)',
  auxLineageColorActive(cfg({ gpgpuAuxLineageColor: 1 })) === false);
check('lineage on + mix 0: variant off (stock strings)',
  auxLineageColorActive(cfg({ gpgpuAuxLineageEnabled: 1 })) === false);
check('lineage on + mix 0.5: variant on',
  auxLineageColorActive(cfg({ gpgpuAuxLineageEnabled: 1, gpgpuAuxLineageColor: 0.5 })) === true);
check('lineage predicate itself is untouched by the mix key',
  auxLineageEnabled(cfg({ gpgpuAuxLineageEnabled: 1, gpgpuAuxLineageColor: 1 })) === true
  && auxLineageEnabled(cfg({})) === false);

// ── 3. Readback summarizers ───────────────────────────────
// texSize 2: texel 1 is parked (pos.y = -9999) and must be
// ignored everywhere; texel 3 is active but carries no
// lineage record (.a = 0).
const pos = new Float32Array([
  0, 0, 0, 0,
  0, -9999, 0, 0,
  1, 1, 1, 0,
  2, 2, 2, 0,
]);
const lineage = new Float32Array([
  5, 2, 2, 1,
  9, 9, 9, 9,
  7, 2, 2, 2,
  0, 0, 0, 0,
]);
const s = summarizeLineageTexels(lineage, pos, 2);
check('lineage summary: counts', s.texSize === 2 && s.count === 4 && s.activeCount === 3,
  JSON.stringify(s));
check('lineage summary: recorded over active only', s.recordedCount === 2 && near(s.recordedRate, 2 / 3),
  JSON.stringify(s));
check('lineage summary: cohort population', s.cohortKinds === 1
  && s.cohorts.length === 1 && s.cohorts[0].key === 2 && s.cohorts[0].count === 2,
  JSON.stringify(s.cohorts));
check('lineage summary: generation / snapshot / parent stats',
  s.generationMax === 2 && near(s.generationMean, 1.5) && near(s.snapshotMean, 2) && s.parentIndexMax === 7,
  JSON.stringify(s));
const empty = summarizeLineageTexels(new Float32Array(16), new Float32Array(16).fill(-9999), 2);
check('lineage summary: empty case is all zeros with parentIndexMax -1',
  empty.activeCount === 0 && empty.recordedCount === 0 && empty.recordedRate === 0
  && empty.cohortKinds === 0 && empty.cohorts.length === 0 && empty.generationMax === 0
  && empty.parentIndexMax === -1,
  JSON.stringify(empty));
// Cohort ordering: count descending, then key ascending.
const posAll = new Float32Array(16).fill(0);
const lineage2 = new Float32Array([
  0, 0, 3, 1,
  0, 0, 3, 1,
  0, 0, 5, 1,
  0, 0, 9, 1,
]);
const s2 = summarizeLineageTexels(lineage2, posAll, 2);
check('lineage summary: cohorts sort by count desc then key asc',
  s2.cohortKinds === 3 && s2.cohorts.map((c) => c.key).join(',') === '3,5,9',
  JSON.stringify(s2.cohorts));

// The REP texture carries .g as the state / 255 (the form
// the rule-eval passes write), so this case feeds the
// encoded form; the summarizer decodes it with the
// product's readback convention floor(g * 255 + 0.5)
// (FIX-GS03-AUXREP-DECODE). 3.4 / 255 sits between the
// encodings of states 3 and 4 and decodes to 3.
const rep = new Float32Array([
  0, 3 / 255, 0, 1,
  0, 9 / 255, 0, 1,
  0, 3.4 / 255, 0, 1,
  0, 7 / 255, 0, 1,
]);
const rs = summarizeAuxRepTexels(rep, pos, 2);
check('REP summary: state distribution over active texels (parked ignored, .g decoded from the /255 encoding)',
  rs.activeCount === 3 && rs.stateKinds === 2
  && rs.states.length === 2 && rs.states[0].state === 3 && rs.states[0].count === 2
  && rs.states[1].state === 7 && rs.states[1].count === 1,
  JSON.stringify(rs));
check('REP summary: meanG over active', near(rs.meanG, (Math.fround(3 / 255) + Math.fround(3.4 / 255) + Math.fround(7 / 255)) / 3), String(rs.meanG));

// ── 4. Cohort colour twin ─────────────────────────────────
check('cohort colour: deterministic', JSON.stringify(auxCohortColor(7)) === JSON.stringify(auxCohortColor(7)));
const c0 = auxCohortColor(0);
check('cohort colour: key 0 is the pinned hue-0 colour',
  near(c0[0], 0.85) && near(c0[1], 0.85 * 0.35) && near(c0[2], 0.85 * 0.35),
  JSON.stringify(c0));
let inRange = true;
for (let k = 0; k <= 64; k++) {
  for (const v of auxCohortColor(k)) if (!(v >= 0 && v <= 1)) inRange = false;
}
check('cohort colour: keys 0..64 stay in [0, 1]', inRange);
let distinct = true;
for (let k = 0; k < 8; k++) {
  const a = auxCohortColor(k);
  const b = auxCohortColor(k + 1);
  const d = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  if (d < 0.1) distinct = false;
}
check('cohort colour: neighbouring keys 0..8 are visibly distinct', distinct);
check('cohort colour: constants are the pinned ones',
  AUX_COHORT_HUE_STEP === 0.6180339887498949 && AUX_COHORT_SATURATION === 0.65 && AUX_COHORT_VALUE === 0.85);

// ── 5. Default-configuration invariance ───────────────────
check('no-option vert is the stock export', buildAuxDrawVert() === AUX_DRAW_VERT);
check('no-option frag is the stock export', buildAuxDrawFrag() === AUX_DRAW_FRAG);
check('shadow-only vert is the phase-30 export', buildAuxDrawVert({ shadowMap: true }) === AUX_DRAW_VERT_PHASE30);
check('shadow-only frag is the phase-30 export', buildAuxDrawFrag({ shadowMap: true }) === AUX_DRAW_FRAG_PHASE30);
let leakFree = true;
for (const o of [{}, { shadowMap: true }, { inherit: true }, { inherit: true, slotMix: true },
  { shadowMap: true, inherit: true }, { shadowMap: true, inherit: true, slotMix: true }]) {
  if (buildAuxDrawVert(o).includes('Lineage') || buildAuxDrawFrag(o).includes('Lineage')) leakFree = false;
}
check('no lineage section leaks into any non-lineage build', leakFree);

// ── 6. Lineage draw variant ───────────────────────────────
const lv = buildAuxDrawVert({ lineage: true });
check('lineage vert declares the texture + varyings once',
  count(lv, 'uniform sampler2D uAuxLineageTex;') === 1
  && count(lv, 'varying vec3 vLineageRgb;') === 1
  && count(lv, 'varying float vLineageRecorded;') === 1);
check('lineage vert samples the texel and gates on the generation',
  lv.includes('texture2D(uAuxLineageTex, aTexCoord)')
  && lv.includes('vLineageRecorded = step(0.5, auxLineageTexel.a);')
  && lv.includes('vLineageRgb = kaloCohortColor(auxLineageTexel.b);'));
check('lineage vert GLSL carries the twin constants',
  lv.includes('0.6180339887498949') && lv.includes('0.85 * mix(vec3(1.0), rgb, 0.65)'));
const lf = buildAuxDrawFrag({ lineage: true });
check('lineage frag mixes over the level colour, gated by the record',
  lf.includes('vec3 auxCol = mix(uColor, vLineageRgb, uAuxLineageColor * vLineageRecorded);')
  && count(lf, 'uniform float uAuxLineageColor;') === 1);
const lif = buildAuxDrawFrag({ lineage: true, inherit: true, shadowMap: true });
check('lineage frag composes with inherit + shadow, cohort mix last',
  lif.includes('mix(mix(uColor, vInheritRgb, uAuxInheritColor) * mix(1.0, vShadowMapMul, uShadowMapStrength), vLineageRgb, uAuxLineageColor * vLineageRecorded)')
  && lif.indexOf('uAuxLineageColor * vLineageRecorded') > lif.indexOf('uAuxInheritColor)'));
const lvFull = buildAuxDrawVert({ lineage: true, inherit: true, slotMix: true, shadowMap: true });
check('lineage vert composes with inherit + slotMix + shadow',
  lvFull.includes('uAuxInheritTex') && lvFull.includes('uAuxInheritSlotMix')
  && lvFull.includes('uAuxLineageTex') && lvFull.includes('kaloShadowFactor'));

// ── 7. Wiring pins ────────────────────────────────────────
const drawAssets = read('components/useGpgpuDrawAssets.ts');
check('draw assets: lineage uniforms exist on all three materials',
  count(drawAssets, 'uAuxLineageTex: { value: null }') === 3
  && count(drawAssets, 'uAuxLineageColor: { value: 0 }') === 3);
check('draw assets: creation + swap resolve the lineage condition',
  count(drawAssets, 'lineage: auxLineageColorActive(drawConfig)') === 7
  && drawAssets.includes('buildAuxDrawVert({ shadowMap, inherit, slotMix, lineage })')
  && drawAssets.includes('buildAuxDrawFrag({ shadowMap, inherit, lineage })')
  && drawAssets.includes('config.gpgpuAuxLineageEnabled, config.gpgpuAuxLineageColor,'));
const scene = read('components/sceneGpgpuSystem.tsx');
check('scene: lineage texture + mix synced per level',
  scene.includes('uAuxLineageTex.value = auxLineageRtRef.current.texture')
  && scene.includes('uAuxLineageTex.value = aux2LineageRtRef.current.texture')
  && scene.includes('uAuxLineageTex.value = aux3LineageRtRef.current.texture')
  && count(scene, 'uAuxLineageColor.value = config.gpgpuAuxLineageColor') === 3);
check('scene: diag publish carries the lineage + REP targets',
  scene.includes('auxLineageTarget: auxLineageRtRef.current ?? null')
  && scene.includes('aux2LineageTarget: aux2LineageRtRef.current ?? null')
  && scene.includes('aux3LineageTarget: aux3LineageRtRef.current ?? null')
  && scene.includes('auxRepTarget: auxRepPassRef.current?.currentTarget ?? null')
  && scene.includes('aux2RepTarget: aux2RepPassRef.current?.currentTarget ?? null')
  && scene.includes('aux3RepTarget: aux3RepPassRef.current?.currentTarget ?? null'));
check('scene: captureLineageStats reads all three levels through the summarizers',
  scene.includes('captureLineageStats: () => {')
  && scene.includes('summarizeLineageTexels(lineage, pos, size)')
  && scene.includes('summarizeAuxRepTexels(repBuf, pos, size)'));
const diag = read('components/gpgpuDiagnosticAov.ts');
check('diag context declares the lineage + REP fields',
  diag.includes('auxLineageTarget: THREE.WebGLRenderTarget | null;')
  && diag.includes('aux2LineageTarget: THREE.WebGLRenderTarget | null;')
  && diag.includes('aux3LineageTarget: THREE.WebGLRenderTarget | null;')
  && diag.includes('auxRepTarget: THREE.WebGLRenderTarget | null;')
  && diag.includes('aux2RepTarget: THREE.WebGLRenderTarget | null;')
  && diag.includes('aux3RepTarget: THREE.WebGLRenderTarget | null;')
  && diag.includes('aux3PosLatest: THREE.WebGLRenderTarget | null;'));
check('new key carries a JA description',
  read('lib/parameterDescriptions.ts').includes('gpgpuAuxLineageColor:'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
