#!/usr/bin/env node
// perfect-ts-post-fx-stack.test.mjs — 単位 #392
// PERFECT-TS-POSTFXSTACK
//
// 対象: lib/postFxStack.ts（ポストFX スタック）のテスト強化。
// 変異実測（2026-12-15）で生き残った18件を対象に、
// 有効段の判定と順序解決を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-post-fx-stack.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/postFxStack.ts');
const D = await load('lib/appStateConfigDefaults.ts');
const base = { ...D.DEFAULT_CONFIG };

check('既定は有効段なし', JSON.stringify(M.getActivePostFxStageIds(base)) === '[]');
const on = {
  ...base, postBrightnessContrastEnabled: true, postBrightness: 0.5, postContrastAmount: 0,
  postNoiseEnabled: true, postNoiseOpacity: 0.5,
  postVignetteEnabled: true, postVignetteDarkness: 0.5, postVignetteOffset: 0,
};
check('有効段', JSON.stringify(M.getActivePostFxStageIds(on))
  === '["brightness-contrast","noise","vignette"]');
check('無効なら値があっても出ない', !M.getActivePostFxStageIds(
  { ...on, postBrightnessContrastEnabled: false }).includes('brightness-contrast'));
check('値ゼロは出ない', !M.getActivePostFxStageIds(
  { ...on, postBrightness: 0 }).includes('brightness-contrast'));
check('境界ちょうどは出ない', !M.getActivePostFxStageIds(
  { ...on, postBrightness: 0.001 }).includes('brightness-contrast'));
check('順序 null はプロファイル扱い', M.isProfilePostFxStackOrder(null, 'default') === true);

const on2 = {
  ...base, postChromaticAberrationEnabled: true, postChromaticAberrationOffset: 0.5,
  postMicroContrastEnabled: true, postMicroContrastStrength: 0.5,
  postFractalEnabled: true, postFractalMix: 0.5,
  postGlitchEnabled: true, postGlitchAmount: 0.5,
  postMoireEnabled: true, postMoireMix: 0.5,
  postCompositeEnabled: true, postCompositeMix: 0.5,
};
check('有効段2', JSON.stringify(M.getActivePostFxStageIds(on2))
  === '["chromatic-aberration","micro-contrast","fractal","glitch","moire","composite"]');
check('境界ちょうどは出ない2', (() => {
  const ids = M.getActivePostFxStageIds({ ...base,
    postBrightnessContrastEnabled: true, postBrightness: 0.5, postContrastAmount: 0,
    postNoiseEnabled: true, postChromaticAberrationEnabled: true,
    postMicroContrastEnabled: true, postVignetteEnabled: true, postVignetteOffset: 0,
    postFractalEnabled: true, postGlitchEnabled: true,
    postMoireEnabled: true, postCompositeEnabled: true,
    postNoiseOpacity: 0.001, postChromaticAberrationOffset: 0.00001,
    postMicroContrastStrength: 0.001, postVignetteDarkness: 0.001,
    postFractalMix: 0.001, postGlitchAmount: 0.0001,
    postMoireMix: 0.001, postCompositeMix: 0.001 });
  return ids.length === 1 && ids[0] === 'brightness-contrast';
})());

console.log(`perfect-ts-post-fx-stack: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
