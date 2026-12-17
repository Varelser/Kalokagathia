#!/usr/bin/env node
// perfect-ts-shadow-occlusion.test.mjs — 単位 #380
// PERFECT-TS-SHADOWOCCLUSION
//
// 対象: lib/shadowOcclusion.ts（影の遮蔽）のテスト強化。
// 変異実測（2026-12-15）で生き残った20件を対象に、
// 丸め関数と遮蔽の基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-shadow-occlusion.test.mjs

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

const M = await load('lib/shadowOcclusion.ts');

check('柔らかさ 非有限', M.clampShadowSoftness(NaN) === 0.5);
check('柔らかさ 丸め', M.clampShadowSoftness(2) === 1 && M.clampShadowSoftness(-1) === 0);
check('強さ 非有限', M.clampShadowStrength(NaN) === 0);
check('霧 非有限', M.clampFogSelfShadow(NaN) === 0);
check('霧 丸め', M.clampFogSelfShadow(-1) === 0 && M.clampFogSelfShadow(9) === 2 && M.clampFogSelfShadow(0.5) === 0.5);
check('段数', M.clampFogShadowSteps(NaN) === 4 && M.clampFogShadowSteps(99) === 16);
check('地形高さ スケール0', M.terrainWorldHeightAt(0, 0, { worldScale: 0 }) === 0);

console.log(`perfect-ts-shadow-occlusion: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
