#!/usr/bin/env node
// perfect-ts-morph-fiber.test.mjs — 単位 #355 PERFECT-TS-MORPHFIBER
//
// 対象: lib/morphFiber.ts（モーフ表面ファイバー）のテスト強化。
// 変異実測（2026-12-15）で生き残った21件を対象に、クランプ群・
// 法線フォールバックの境界・グルーミング・決定性を固定する。
// 参照値は製品形の実測値（決定的な純関数）。
//
// Run: node scripts/perfect-ts-morph-fiber.test.mjs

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
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/morphFiber.ts');

// ---- クランプ群 -----------------------------------------------------------------
check('count 非有限は 600', M.clampMorphFiberCount(NaN) === 600 && M.clampMorphFiberCount(Infinity) === 600);
check('count 下限は 1', M.clampMorphFiberCount(0) === 1 && M.clampMorphFiberCount(-5) === 1);
check('count 上限は 4000', M.clampMorphFiberCount(99999) === 4000);
check('count は切り捨て', M.clampMorphFiberCount(7.9) === 7);
check('length 非有限は 0.35', M.clampMorphFiberLength(NaN) === 0.35);
check('length 下限は 0.01', M.clampMorphFiberLength(0) === 0.01 && M.clampMorphFiberLength(0.005) === 0.01);
check('length 上限は 10', M.clampMorphFiberLength(99) === 10);
check('length 範囲内', M.clampMorphFiberLength(0.5) === 0.5);
check('curl 非有限は 0', M.clampMorphFiberCurl(NaN) === 0);
check('curl 範囲', M.clampMorphFiberCurl(-1) === 0 && M.clampMorphFiberCurl(2) === 1 && M.clampMorphFiberCurl(0.5) === 0.5);
check('groomAlign 非有限は 0', M.clampMorphFiberGroomAlign(NaN) === 0);
check('groomAlign 範囲', M.clampMorphFiberGroomAlign(-1) === 0 && M.clampMorphFiberGroomAlign(2) === 1);
check('lengthVar 非有限は 0', M.clampMorphFiberLengthVar(NaN) === 0);
check('lengthVar 範囲', M.clampMorphFiberLengthVar(-1) === 0 && M.clampMorphFiberLengthVar(2) === 1);

// ---- 空入力 -----------------------------------------------------------------------
const empty = M.buildMorphFiberStrands([], null, 0, { count: 10, length: 1, curl: 0, seed: 1 });
check('点なしは空', empty.strandCount === 0 && empty.segmentCount === 0 && empty.positions.length === 0);

// ---- 基本形と決定性 ------------------------------------------------------------------
const pts = [];
for (let i = 0; i < 10; i++) pts.push(i, 0, 0);
const r1 = M.buildMorphFiberStrands(pts, null, 10, { count: 3, length: 1, curl: 1, seed: 5 });
check('strandCount/segmentCount', r1.strandCount === 3 && r1.segmentCount === 12);
check('positions の長さ', r1.positions.length === 72 && r1.colors.length === 72);
check('参照値: 1本目の根と先端', near(r1.positions[0], 3) && near(r1.positions[70], 0.21100603) && near(r1.positions[71], 0.453295112));
check('決定性', (() => {
  const again = M.buildMorphFiberStrands(pts, null, 10, { count: 3, length: 1, curl: 1, seed: 5 });
  return again.positions.every((v, i) => v === r1.positions[i]);
})());
check('count は点数で頭打ち', M.buildMorphFiberStrands(pts, null, 10, { count: 999, length: 1, curl: 0, seed: 1 }).strandCount === 10);

// ---- 法線とフォールバック ---------------------------------------------------------------
const s = Math.SQRT1_2;
const diag = M.buildMorphFiberStrands([0, 0, 0], [s, s, 0], 1, { count: 1, length: 1, curl: 1, seed: 3, segments: 1 });
check('斜め法線の参照値', near(diag.positions[3], 0.358460635) && near(diag.positions[4], 1.05575299) && near(diag.positions[5], 0.0830163732));
// 法線長ちょうど 0.5 は「使える法線」側（放射方向へ落ちない）
const half = M.buildMorphFiberStrands([1, 0, 0, -1, 0, 0], [0, 0.5, 0, 0, 0.5, 0], 2,
  { count: 2, length: 1, curl: 0, seed: 1, segments: 1 });
check('法線長 0.5 は法線を使う', near(half.positions[4], 1) && near(half.positions[10], 1));
// 法線なし・中心からの放射方向
const radial = M.buildMorphFiberStrands([1, 0, 0, -1, 0, 0], null, 2,
  { count: 2, length: 1, curl: 0, seed: 1, segments: 1 });
check('放射方向へ伸びる', (near(radial.positions[3], 2) || near(radial.positions[3], -2)));
// 中心の点は +Y フォールバック
const centre = M.buildMorphFiberStrands([0, 0, 0], null, 1, { count: 1, length: 2, curl: 0, seed: 1, segments: 1 });
check('中心点は +Y', near(centre.positions[3], 0) && near(centre.positions[4], 2) && near(centre.positions[5], 0));
// 放射長ちょうど 1e-9 は放射方向側（+Y へ落ちない）
const tiny = M.buildMorphFiberStrands([1e-9, 0, 0, -1e-9, 0, 0], null, 2,
  { count: 2, length: 1, curl: 0, seed: 1, segments: 1 });
check('放射長 1e-9 は放射方向', Math.abs(tiny.positions[3]) > 0.9 && near(tiny.positions[4], 0));

// ---- グルーミング -----------------------------------------------------------------------
const groomed = M.buildMorphFiberStrands([0, 0, 0], [0, 1, 0], 1,
  { count: 1, length: 2, curl: 0, seed: 1, segments: 1, groom: [1, 0, 0], groomAlign: 1 });
check('グルーミングで +X へ', near(groomed.positions[3], 2) && near(groomed.positions[4], 0));
const plain = M.buildMorphFiberStrands([0, 0, 0], [0, 1, 0], 1,
  { count: 1, length: 2, curl: 0, seed: 1, segments: 1 });
check('グルーミングなしは法線方向', near(plain.positions[3], 0) && near(plain.positions[4], 2));
const alignZero = M.buildMorphFiberStrands([0, 0, 0], [0, 1, 0], 1,
  { count: 1, length: 2, curl: 0, seed: 1, segments: 1, groom: [1, 0, 0], groomAlign: 0 });
check('align 0 は従来形と同一', alignZero.positions.every((v, i) => v === plain.positions[i]));

console.log(`perfect-ts-morph-fiber: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
