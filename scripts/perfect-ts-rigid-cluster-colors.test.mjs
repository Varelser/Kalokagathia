#!/usr/bin/env node
// perfect-ts-rigid-cluster-colors.test.mjs — 単位 #379
// PERFECT-TS-RIGIDCLUSTERCOLORS
//
// 対象: lib/rigidClusterColors.ts（クラスター色）のテスト強化。
// 変異実測（2026-12-15）で生き残った14件を対象に、
// パレット・色変換・LUT を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-rigid-cluster-colors.test.mjs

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
const nearArr = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-6);

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/rigidClusterColors.ts');

check('色数', M.RIGID_CLUSTER_COLOR_COUNT === 256);
check('色相ステップ', M.CLUSTER_COLOR_PALETTE.hueStepDeg === 137.508);
check('色0', nearArr(M.clusterColorForIndex(0), [0.7396, 0.4204, 0.4204, 1]));
check('色1', nearArr(M.clusterColorForIndex(1), [0.4204, 0.7396, 0.51354256, 1]));
check('負は中立色', nearArr(M.clusterColorForIndex(-1), [0.5, 0.5, 0.5, 1]));
check('非整数は中立色', nearArr(M.clusterColorForIndex(1.5), [0.5, 0.5, 0.5, 1]));
check('LUT 長さ', M.buildClusterColorLut(3).length === 12 && M.buildClusterColorLut(0).length === 0);
check('LUT 先頭は色0', nearArr(Array.from(M.buildClusterColorLut(1)), [0.7396, 0.4204, 0.4204, 1]));
check('本体LUT 空', (() => {
  const lut = M.buildBodyClusterColorLut({ bodyCount: 0, cellCounts: new Uint32Array(0) });
  return lut.length === 1024 && lut[0] === 0.5 && lut[3] === 1;
})());

console.log(`perfect-ts-rigid-cluster-colors: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
