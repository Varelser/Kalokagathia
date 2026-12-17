#!/usr/bin/env node
// perfect-ts-voronoi-fracture.test.mjs — 単位 #391
// PERFECT-TS-VORONOIFRACTURE
//
// 対象: lib/voronoiFracture.ts（ボロノイ破砕）のテスト強化。
// 変異実測（2026-12-15）で生き残った18件を対象に、
// 設定解決・丸め・母点選択・割り当てを固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-voronoi-fracture.test.mjs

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

const M = await load('lib/voronoiFracture.ts');

check('無効は null', M.fractureOptionFromConfig({}) === null);
check('既定値', JSON.stringify(M.fractureOptionFromConfig({ gpgpuMorphFractureEnabled: true }))
  === '{"cells":12,"seed":1,"gap":0.25}');
check('セル数丸め', M.clampFractureCells(NaN) === 12 && M.clampFractureCells(1000) === 256
  && M.clampFractureCells(1) === 2);
check('隙間丸め', M.clampFractureGap(NaN) === 0 && M.clampFractureGap(2) === 1);
const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0]);
check('母点選択', M.buildFractureSites(positions, 4, 2, 1).length === 6);
check('母点 空', M.buildFractureSites(positions, 0, 2, 1).length === 0);
check('割り当て', (() => {
  const sites = new Float32Array([0, 0, 0, 10, 10, 0]);
  const r = M.assignFractureCells(positions, 4, sites, 2);
  return r.assignment.length === 4 && r.cellCounts[0] + r.cellCounts[1] === 4;
})());

console.log(`perfect-ts-voronoi-fracture: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
