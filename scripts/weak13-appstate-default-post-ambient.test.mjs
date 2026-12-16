#!/usr/bin/env node
// weak13-appstate-default-post-ambient.test.mjs — テスト強化単位
// #342 WEAK13-APPSTATEDEFAULTPOSTAMBIENT
//
// 目的: lib/appStateDefaultPostAmbient.ts の
// APP_STATE_DEFAULT_POST_AMBIENT（SDF・ポスト効果・アンビエント
// 系の既定値オブジェクト）のうち、変異実測（WEAK13-TRIAGE）で
// 「本物の穴」と確定した14件を殺す。既定値そのものの変更は
// 初期設定の変更として観測可能（等価は無い）。
//
// 殺す形: 対象キーの既定値の直接固定（既定値スナップショット）。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/weak13-appstate-default-post-ambient.test.mjs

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

const M = await load('lib/appStateDefaultPostAmbient.ts');
const D = M.APP_STATE_DEFAULT_POST_AMBIENT;

// bool_flip 6件
check('sdfShapeEnabled は false', D.sdfShapeEnabled === false);
check('postBloomEnabled は false', D.postBloomEnabled === false);
check('postChromaticAberrationEnabled は false', D.postChromaticAberrationEnabled === false);
check('postDofEnabled は false', D.postDofEnabled === false);
check('postMbEnabled は false', D.postMbEnabled === false);
check('postMicroContrastEnabled は false', D.postMicroContrastEnabled === false);

// num_shift 8件
check('sdfLightX は 0.5', D.sdfLightX === 0.5);
check('sdfLightY は 0.7', D.sdfLightY === 0.7);
check('sdfSpecularIntensity は 0.8', D.sdfSpecularIntensity === 0.8);
check('sdfSpecularShininess は 16.0', D.sdfSpecularShininess === 16.0);
check('sdfAmbientLight は 0.3', D.sdfAmbientLight === 0.3);
check('postBloomIntensity は 1.0', D.postBloomIntensity === 1.0);
check('postBloomRadius は 0.4', D.postBloomRadius === 0.4);
check('postBloomThreshold は 0.15', D.postBloomThreshold === 0.15);

console.log(`weak13-appstate-default-post-ambient: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
