#!/usr/bin/env node
// perfect-ts-obj-mesh.test.mjs — テスト強化単位 #346
// PERFECT-TS-OBJMESH
//
// 目的: lib/objMesh.ts（OBJ メッシュの正規化と反復配置）の
// うち、変異実測で「本物の穴」と確定した24件のうち、観測
// 可能な10件を殺す。残り14件は等価（下記）として対象外、
// 2件はコメント中の数字（アーティファクト）。
//
// 殺す対象: OBJ_MESH_MAX_REPEAT / OBJ_MESH_REPEAT_SPACING の
// 定数、頂点走査の開始位置ずらし（i = 1）と成分ずらし
// （y / z の読み違い）、中心の /2 → /3、半径 0 のガード
// （同一点のみの形状は null）、scaleStep の有効条件
// （&& → ||）、空ガードの || → &&（describe / build の2件）。
//
// 等価として対象外（理由）: 境界ボックスと半径の比較の
// cmp_flip（< → <= 等）は、等しい値の代入が無変化なため
// 数学的に等価。走査ループの <= 化と反復グリッドの
// && → || は、Float32Array の範囲外読み（undefined →
// 比較不成立）と範囲外書き込み（無視）により結果が変わ
// らないため等価。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/perfect-ts-obj-mesh.test.mjs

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
const near = (a, b) => Math.abs(a - b) < 1e-6;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/objMesh.ts');

// ---- 定数と反復クランプ（L44 / L48） -----------------------------------
check('OBJ_MESH_MAX_REPEAT は 64', M.OBJ_MESH_MAX_REPEAT === 64);
check('OBJ_MESH_REPEAT_SPACING は 2.15', M.OBJ_MESH_REPEAT_SPACING === 2.15);
check('clampObjMeshRepeat(100) は 64', M.clampObjMeshRepeat(100) === 64);
check('clampObjMeshRepeat(65) は 64', M.clampObjMeshRepeat(65) === 64);
check('clampObjMeshRepeat(0) は 1', M.clampObjMeshRepeat(0) === 1);

// ---- 反復オフセット（L48 の間隔） ---------------------------------------
{
  const off2 = M.objMeshRepeatOffsets(2);
  check('offsets(2) の長さは 6', off2.length === 6);
  check('offsets(2) の1件目', near(off2[0], -1.075) && near(off2[1], -1.075) && near(off2[2], -1.075));
  check('offsets(2) の2件目', near(off2[3], 1.075) && near(off2[4], -1.075) && near(off2[5], -1.075));
  const off1 = M.objMeshRepeatOffsets(1);
  check('offsets(1) は原点', off1[0] === 0 && off1[1] === 0 && off1[2] === 0);
}

// ---- 正規化（走査の開始・成分・中心） ------------------------------------
// 頂点 (0,0,0) (2,0,0) (0,4,0) (0,0,8): 中心 (1,2,4)、
// 半径 sqrt(21)。正規化後の頂点0 は (-1,-2,-4)/sqrt(21)。
const OBJ = [
  'v 0 0 0',
  'v 2 0 0',
  'v 0 4 0',
  'v 0 0 8',
  'f 1 2 3',
  'f 1 3 4',
].join('\n');
{
  const data = M.buildObjMeshGeometryData(OBJ);
  check('形状が構築できる', data !== null);
  const r = Math.sqrt(21);
  check('頂点0 の正規化値', near(data.positions[0], -1 / r) && near(data.positions[1], -2 / r) && near(data.positions[2], -4 / r));
  check('頂点3 の正規化値', near(data.positions[9], -1 / r) && near(data.positions[10], -2 / r) && near(data.positions[11], 4 / r));
  check('vertexCount / triangleCount', data.vertexCount === 4 && data.triangleCount === 2);
}

// ---- 半径 0 のガード（L91） ----------------------------------------------
{
  const dot = ['v 1 1 1', 'v 1 1 1', 'v 1 1 1', 'f 1 2 3'].join('\n');
  check('同一点のみの形状は null', M.buildObjMeshGeometryData(dot) === null);
}

// ---- scaleStep の有効条件（L168） -----------------------------------------
{
  const neg = M.objMeshRepeatTransforms(3, 'grid', 0, -2);
  check('scaleStep -2 は無効として 1 扱い', neg.every((t) => t.scale === 1));
  const zero = M.objMeshRepeatTransforms(3, 'grid', 0, 0);
  check('scaleStep 0 は無効として 1 扱い', zero.every((t) => t.scale === 1));
  const two = M.objMeshRepeatTransforms(3, 'grid', 0, 2);
  check('scaleStep 2 は累乗で効く', two[0].scale === 1 && two[1].scale === 2 && two[2].scale === 4);
}

// ---- 空ガード（L231 / L257） ----------------------------------------------
{
  let threw = false;
  let described;
  try { described = M.describeObjGeomSource(null); } catch { threw = true; }
  check('describe(null) は例外なく empty', !threw && described?.state === 'empty' && described?.triangleCount === 0);
  check('describe(空白のみ) は empty', M.describeObjGeomSource('   ').state === 'empty');
  threw = false;
  let built = 'unset';
  try { built = M.buildObjGeomBaseData(null); } catch { threw = true; }
  check('buildObjGeomBaseData(null) は例外なく null', !threw && built === null);
  check('buildObjGeomBaseData(空白のみ) は null', M.buildObjGeomBaseData('   ') === null);
}

console.log(`perfect-ts-obj-mesh: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
