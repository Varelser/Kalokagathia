#!/usr/bin/env node
// perfect-ts-mesh-generate-connect.test.mjs — 単位 #395
// PERFECT-TS-MESHGENERATECONNECT
//
// 対象: lib/meshGenerateConnect.ts（生成メッシュ接続）の
// テスト強化。変異実測（2026-12-15）で生き残った16件を対象に、
// 定数と形状変換（頂点法線）を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-mesh-generate-connect.test.mjs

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

const M = await load('lib/meshGenerateConnect.ts');

check('標本種', M.GENERATED_MESH_SAMPLE_SEED === 0x6e22);
check('三角形の法線', (() => {
  const g = M.csgMeshDataToObjGeometry({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  });
  return g.vertexCount === 3 && g.triangleCount === 1
    && Math.abs(g.vertexNormals[2] - 1) < 1e-6
    && Math.abs(g.vertexNormals[5] - 1) < 1e-6;
})());
check('斜め三角形の法線', (() => {
  const g = M.csgMeshDataToObjGeometry({
    positions: new Float32Array([0, 0, 0, 1, 2, 3, 0, 1, 2]),
    indices: new Uint32Array([0, 1, 2]),
  });
  return Math.abs(g.vertexNormals[0] - 0.408248290463863) < 1e-6
    && Math.abs(g.vertexNormals[1] - -0.816496580927726) < 1e-6;
})());
check('空メッシュは拒否', M.bakeGeneratedMeshSdfGrid(
  { positions: new Float32Array(0), indices: new Uint32Array(0) }, 16) === null);

console.log(`perfect-ts-mesh-generate-connect: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
