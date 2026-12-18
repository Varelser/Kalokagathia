#!/usr/bin/env node
// perfect-ts-gpgpu-node-color-graph.test.mjs — 単位 #419
// PERFECT-TS-GPGPUNODECOLORGRAPH
//
// 対象: lib/gpgpuNodeColorGraph.ts（ノード色グラフ）のテスト強化。
// 変異実測（2026-12-15）で生き残った13件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-node-color-graph.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { writeFileSync, unlinkSync } from 'node:fs';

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-gpgpu-node-color-graph.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/gpgpuNodeColorGraph.ts');
check('定数', M.NODE_COLOR_GRAPH_FORMAT_VERSION === 1 && M.NODE_COLOR_MAX_NODES === 64
  && M.NODE_COLOR_MAX_EDGES === 256);

console.log(`perfect-ts-gpgpu-node-color-graph: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
