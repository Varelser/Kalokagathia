#!/usr/bin/env node
// perfect-ts-age-curve.test.mjs — 単位 #388
// PERFECT-TS-AGECURVE
//
// 対象: lib/ageCurve.ts（年齢カーブ）のテスト強化。
// 変異実測（2026-12-15）で生き残った12件を対象に、
// 定数・正規化・評価・積分を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-age-curve.test.mjs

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

const M = await load('lib/ageCurve.ts');

check('点数と上限', M.AGE_CURVE_POINT_COUNT === 5 && M.AGE_CURVE_POINT_MAX === 4);
check('恒等カーブ', JSON.stringify(M.AGE_CURVE_IDENTITY) === '[1,1,1,1,1]');
check('正規化 丸め', JSON.stringify(M.normalizeAgeCurvePoints([0, 2, 9, -1, 1])) === '[0,2,4,0,1]');
check('正規化 欠けは恒等', JSON.stringify(M.normalizeAgeCurvePoints([0.5])) === '[0.5,1,1,1,1]');
check('正規化 非配列', JSON.stringify(M.normalizeAgeCurvePoints('x')) === '[1,1,1,1,1]');
check('正規化 代替値', JSON.stringify(M.normalizeAgeCurvePoints([NaN, 'x'], [2, 3, 0, 0, 0])) === '[2,3,0,0,0]');
check('正規化 代替も不正なら1', JSON.stringify(M.normalizeAgeCurvePoints([], [NaN])) === '[1,1,1,1,1]');
check('評価 端点', M.evaluateAgeCurve([0, 1, 2, 3, 4], 0) === 0 && M.evaluateAgeCurve([0, 1, 2, 3, 4], 1) === 4);
check('評価 中点', M.evaluateAgeCurve([0, 1, 2, 3, 4], 0.5) === 2);
check('評価 補間', Math.abs(M.evaluateAgeCurve([0, 0, 4, 4, 4], 0.375) - 2) < 1e-12);
check('恒等判定', M.isAgeCurveIdentity([1, 1, 1, 1, 1]) === true);
check('恒等判定 長さ違い', M.isAgeCurveIdentity([1, 1, 1]) === false);
check('恒等判定 値違い', M.isAgeCurveIdentity([1, 1, 1, 1, 2]) === false);
check('積分 恒等', M.integrateAgeCurve([1, 1, 1, 1, 1], 0.7) === 0.7);
check('積分 全体', Math.abs(M.integrateAgeCurve([0, 1, 2, 3, 4], 1) - 2) < 1e-12);
check('積分 区間境界', Math.abs(M.integrateAgeCurve([0, 1, 2, 3, 4], 0.25) - 0.125) < 1e-12);

console.log(`perfect-ts-age-curve: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
