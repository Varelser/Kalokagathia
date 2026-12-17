#!/usr/bin/env node
// perfect-ts-gpgpu-splat-supply.test.mjs — 単位 #397
// PERFECT-TS-GPGPUSPLATSUPPLY
//
// 対象: lib/gpgpuSplatSupply.ts（スプラット供給）の
// テスト強化。変異実測（2026-12-15）で生き残った11件を対象に、
// 定数とスロット解決を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-splat-supply.test.mjs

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

const M = await load('lib/gpgpuSplatSupply.ts');
const D = await load('lib/appStateConfigDefaults.ts');

check('速度源の名前', M.SPLAT_SCALE_VELOCITY_SOURCE === 'velocity');
check('伸縮の強さ', M.SPLAT_VELOCITY_STRETCH === 1);
check('既定は均一', (() => {
  const s = M.buildSplatParamSupply(D.DEFAULT_CONFIG, 4);
  return s.scaleSlot === -1 && s.opacitySlot === -1 && s.velocityMode === false;
})());
check('スロット0解決', M.buildSplatParamSupply(
  { ...D.DEFAULT_CONFIG, gpgpuAttrNames: ['myScale'], gpgpuSplatScaleAttr: 'myScale' }, 4,
).scaleSlot === 0);
check('速度モード', (() => {
  const s = M.buildSplatParamSupply({ ...D.DEFAULT_CONFIG, gpgpuSplatScaleAttr: 'velocity' }, 4);
  return s.velocityMode === true && s.scaleSlot === -1;
})());

console.log(`perfect-ts-gpgpu-splat-supply: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
