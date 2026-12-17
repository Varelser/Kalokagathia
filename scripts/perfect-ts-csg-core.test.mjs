#!/usr/bin/env node
// perfect-ts-csg-core.test.mjs — 単位 #377
// PERFECT-TS-CSGCORE
//
// 対象: lib/csgCore.ts（CSG の型ガード・キー・OBJ 出力）の
// テスト強化。変異実測（2026-12-15）で生き残った19件を対象に、
// 判定・定数・文字列生成を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-csg-core.test.mjs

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

const M = await load('lib/csgCore.ts');

// ---- 型ガード ---------------------------------------------------------------------
check('finish none', M.isCsgFinishKind('none') === true);
check('finish hull', M.isCsgFinishKind('hull') === true);
check('finish refine', M.isCsgFinishKind('refine') === true);
check('finish 不正', M.isCsgFinishKind('bogus') === false && M.isCsgFinishKind(5) === false);
check('primitive cube', M.isCsgPrimitiveKind('cube') === true);
check('primitive 不正', M.isCsgPrimitiveKind('bogus') === false && M.isCsgPrimitiveKind(5) === false);
check('profile square', M.isCsgExtrudeProfileKind('square') === true);
check('profile 不正', M.isCsgExtrudeProfileKind('bogus') === false && M.isCsgExtrudeProfileKind(5) === false);
check('operation union', M.isCsgOperationKind('union') === true);
check('operation 不正', M.isCsgOperationKind('bogus') === false && M.isCsgOperationKind(5) === false);

// ---- 定数と丸め ---------------------------------------------------------------------
check('分割数の範囲', M.CSG_REFINE_DIVISIONS_MIN === 2 && M.CSG_REFINE_DIVISIONS_MAX === 3);
check('タイムアウト', M.CSG_TIMEOUT_MS === 5000);
check('分割数 3', M.clampCsgRefineDivisions(3) === 3);
check('分割数 下限', M.clampCsgRefineDivisions(1) === 2);
check('分割数 上限', M.clampCsgRefineDivisions(99) === 3);
check('分割数 非数値は 2', M.clampCsgRefineDivisions('x') === 2 && M.clampCsgRefineDivisions(NaN) === 2);

// ---- OBJ 出力とハッシュ -----------------------------------------------------------------
const obj = M.buildIndexedObjText([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], 'tri');
check('OBJ 頂点行', obj.includes('v 0 0 0') && obj.includes('v 1 0 0') && obj.includes('v 0 1 0'));
check('OBJ 面行', obj.includes('f 1 2 3'));
check('OBJ 行数', obj.trim().split('\n').length === 6);
check('ハッシュ値', M.hashTypedArray(new Float32Array([1, 2, 3])) === 'ec72a158');
check('不完全な面は出さない', !M.buildIndexedObjText([0, 0, 0, 1, 0, 0], [0, 1], 'x').includes('f '));
check('ハッシュ区別', M.hashTypedArray(new Float32Array([1, 2, 3])) !== M.hashTypedArray(new Float32Array([1, 2, 4])));

// ---- オペランドキー -----------------------------------------------------------------------
check('primitive キー', M.csgOperandKey({
  type: 'primitive',
  spec: { kind: 'cube', size: 2, segments: 4, offset: [1, 2, 3] },
}) === 'p:cube:2:4:1,2,3');
check('extrude キー', M.csgOperandKey({
  type: 'extrude',
  spec: { profile: 'square', size: 2, segments: 4, height: 3, divisions: 2, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0] },
}) === 'x:square:2:4:3:2:0:1:0,0,0');

console.log(`perfect-ts-csg-core: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
