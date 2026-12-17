#!/usr/bin/env node
// perfect-ts-pipeline-list-eval.test.mjs — 単位 #396
// PERFECT-TS-PIPELINELISTEVAL
//
// 対象: lib/pipelineListEval.ts（パイプライン評価）の
// テスト強化。変異実測（2026-12-15）で生き残った16件を対象に、
// 定数と空グラフの評価を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-pipeline-list-eval.test.mjs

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

const M = await load('lib/pipelineListEval.ts');

check('結果上限', M.SCRIPT_RESULT_MAX_VALUES === 8192);
check('空グラフ', JSON.stringify(M.evaluatePipelineLists({ nodes: [], edges: [] }))
  === '{"values":{},"problems":[]}');

console.log(`perfect-ts-pipeline-list-eval: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
