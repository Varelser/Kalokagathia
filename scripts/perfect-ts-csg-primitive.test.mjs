#!/usr/bin/env node
// perfect-ts-csg-primitive.test.mjs — 単位 #385
// PERFECT-TS-CSGPRIMITIVE
//
// 対象: lib/csgPrimitive.ts（CSG 基本形の構築）のテスト強化。
// 変異実測（2026-12-15）で生き残った20件を対象に、
// 記録用モックで構築呼び出しの引数を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-csg-primitive.test.mjs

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

const M = await load('lib/csgPrimitive.ts');

function mockWasm() {
  const calls = [];
  const manifold = {
    translate: (v) => { calls.push(['translate', v]); return manifold; },
    hull: () => { calls.push(['hull']); return manifold; },
    refine: (n) => { calls.push(['refine', n]); return manifold; },
    add: () => { calls.push(['add']); return manifold; },
    subtract: () => { calls.push(['subtract']); return manifold; },
    intersect: () => { calls.push(['intersect']); return manifold; },
  };
  const Manifold = {
    cube: (...a) => { calls.push(['cube', ...a]); return manifold; },
    sphere: (...a) => { calls.push(['sphere', ...a]); return manifold; },
    cylinder: (...a) => { calls.push(['cylinder', ...a]); return manifold; },
    revolve: (...a) => { calls.push(['revolve', a[0].length, a[1]]); return manifold; },
  };
  return { wasm: { Manifold }, calls, manifold };
}
const spec = (kind, over = {}) => ({ kind, size: 2, segments: 24, offset: [0, 0, 0], ...over });

check('立方体', (() => {
  const { wasm, calls } = mockWasm();
  M.buildCsgPrimitive(wasm, spec('cube'));
  return JSON.stringify(calls) === '[["cube",[2,2,2],true]]';
})());
check('球', (() => {
  const { wasm, calls } = mockWasm();
  M.buildCsgPrimitive(wasm, spec('sphere'));
  return JSON.stringify(calls) === '[["sphere",1,24]]';
})());
check('円柱', (() => {
  const { wasm, calls } = mockWasm();
  M.buildCsgPrimitive(wasm, spec('cylinder'));
  return JSON.stringify(calls) === '[["cylinder",2,1,1,24,true]]';
})());
check('円錐', (() => {
  const { wasm, calls } = mockWasm();
  M.buildCsgPrimitive(wasm, spec('cone'));
  return JSON.stringify(calls) === '[["cylinder",2,0.5,1,24,true]]';
})());
check('トーラス', (() => {
  const { wasm, calls } = mockWasm();
  M.buildCsgPrimitive(wasm, spec('torus'));
  return JSON.stringify(calls) === '[["revolve",16,24]]';
})());
check('最小サイズと分割数', (() => {
  const { wasm, calls } = mockWasm();
  M.buildCsgPrimitive(wasm, spec('sphere', { size: 0, segments: 0 }));
  return JSON.stringify(calls) === '[["sphere",0.005,32]]';
})());
check('オフセット', (() => {
  const { wasm, calls } = mockWasm();
  M.buildCsgPrimitive(wasm, spec('cube', { offset: [1, 0, 0] }));
  return calls.length === 2 && calls[1][0] === 'translate';
})());
check('仕上げ hull', (() => {
  const { calls, manifold } = mockWasm();
  M.applyCsgFinish(manifold, 'hull');
  return JSON.stringify(calls) === '[["hull"]]';
})());
check('仕上げ refine', (() => {
  const { calls, manifold } = mockWasm();
  M.applyCsgFinish(manifold, 'refine', 2);
  return JSON.stringify(calls) === '[["refine",2]]';
})());
check('仕上げ なし', (() => {
  const { calls, manifold } = mockWasm();
  const r = M.applyCsgFinish(manifold, 'none');
  return r === manifold && calls.length === 0;
})());

console.log(`perfect-ts-csg-primitive: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
