#!/usr/bin/env node
// perfect-ts-gpgpu-pbr-bvh.test.mjs — 単位 #374
// PERFECT-TS-GPGPUPBRBVH
//
// 対象: lib/gpgpuPbrBvh.ts（PBR レンダーの BVH）の
// テスト強化。変異実測（2026-12-15）で生き残った22件を対象に、
// 定数・構築・CPU レイキャストを固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-pbr-bvh.test.mjs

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

const M = await load('lib/gpgpuPbrBvh.ts');

// ---- 定数 ---------------------------------------------------------------------
check('テクスチャ幅', M.BVH_TEX_W === 4096);
check('ノード容量', M.BVH_NODES_TEXELS === 4096 * 64);
check('三角形容量', M.BVH_TRIS_TEXELS === 4096 * 64);
check('トップ容量', M.BVH_TOP_TEXELS === 4096 * 16);
check('インスタンス容量', M.BVH_INST_TEXELS === 4096 * 4);
check('曲線容量', M.BVH_CURVES_TEXELS === 4096 * 16);
check('葉の最大', M.BVH_LEAF_MAX === 4);

// ---- 構築 -----------------------------------------------------------------------
const item = (x) => ({ min: [x, 0, 0], max: [x + 1, 1, 1], cent: [x + 0.5, 0.5, 0.5] });
check('葉上限ちょうどは1ノード', (() => {
  const b = M.buildBVH([item(0), item(2), item(4), item(6)], 4, 1);
  return b.nodes.length === 1 && b.nodes[0].b === 4 && b.order.length === 4;
})());
check('空はノードなし', M.buildBVH([], 4, 1).nodes.length === 0);
check('分割される', (() => {
  const b = M.buildBVH([item(0), item(2), item(4), item(6), item(8), item(10)], 4, 1);
  return b.nodes.length === 3 && b.order.length === 6;
})());
check('境界ボックス', (() => {
  const b = M.buildBVH([item(0), item(2)], 4, 1);
  return JSON.stringify(b.nodes[0].mn) === '[0,0,0]' && JSON.stringify(b.nodes[0].mx) === '[3,1,1]';
})());

// ---- CPU レイキャスト ---------------------------------------------------------------
const tri = [[-1, -1, 5], [1, -1, 5], [0, 1, 5]];
const blas = {
  nodes: [{ mn: [-1, -1, 5], mx: [1, 1, 5], a: 0, b: 1, typ: 1 }],
  order: [0],
};
const payload = () => ({ kind: 'tri', v: tri });
check('三角形ヒット', (() => {
  const hit = M.raycastBlasCpu(blas, payload, [0, 0, 0], [0, 0, 1]);
  return hit !== null && hit.t === 5 && hit.prim === 0 && hit.curve === false;
})());
check('三角形ミス', M.raycastBlasCpu(blas, payload, [5, 5, 0], [0, 0, 1]) === null);
check('AABB ミスは打ち切る', (() => {
  const far = { nodes: [{ mn: [10, 10, 10], mx: [11, 11, 11], a: 0, b: 1, typ: 1 }], order: [0] };
  return M.raycastBlasCpu(far, payload, [0, 0, 0], [0, 0, 1]) === null;
})());
check('曲線ヒット', M.curveHitCpu([0, 0, 0], [0, 0, 1], [0, 0, 5], [0, 0, 5], 1, 100) === 4);
check('曲線 tMax 超過は無効', M.curveHitCpu([0, 0, 0], [0, 0, 1], [0, 0, 5], [0, 0, 5], 1, 3) === -1);
check('曲線ミス', M.curveHitCpu([5, 5, 0], [0, 0, 1], [0, 0, 5], [0, 0, 5], 1, 100) === -1);

check('境界は3成分', M.buildBVH([item(0), item(2)], 4, 1).nodes[0].mn.length === 3);
check('近い三角形が勝つ', (() => {
  const near = [[-1, -1, 5], [1, -1, 5], [0, 1, 5]];
  const far = [[-2, -2, 10], [2, -2, 10], [0, 2, 10]];
  const b = { nodes: [{ mn: [-2, -2, 5], mx: [2, 2, 10], a: 0, b: 2, typ: 1 }], order: [0, 1] };
  const hit = M.raycastBlasCpu(b, (slot) => ({ kind: 'tri', v: slot === 0 ? near : far }), [0, 0, 0], [0, 0, 1]);
  return hit !== null && hit.t === 5 && hit.prim === 0;
})());
check('曲線の延長上は無効', M.curveHitCpu([3, 0, 0], [0, 0, 1], [-1, 0, 5], [1, 0, 5], 1, 100) === -1);

console.log(`perfect-ts-gpgpu-pbr-bvh: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
