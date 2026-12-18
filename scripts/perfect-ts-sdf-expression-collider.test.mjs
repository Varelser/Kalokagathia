#!/usr/bin/env node
// perfect-ts-sdf-expression-collider.test.mjs — 単位 #411
// PERFECT-TS-SDFEXPRESSIONCOLLIDER
//
// 対象: lib/sdfExpressionCollider.ts（式コライダー）のテスト強化。
// 変異実測（2026-12-15）で生き残った17件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-sdf-expression-collider.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-sdf-expression-collider.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/sdfExpressionCollider.ts');
const D = await load('lib/appStateConfigDefaults.ts');
check('予算', M.SDF_EXPR_PUMP_BUDGET_MS === 8);
check('既定は未要求', M.isSdfExpressionRequested(D.DEFAULT_CONFIG) === false);

console.log(`perfect-ts-sdf-expression-collider: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
