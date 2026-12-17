#!/usr/bin/env node
// perfect-ts-verification-suite.test.mjs — 単位 #393
// PERFECT-TS-VERIFICATIONSUITE
//
// 対象: lib/verificationSuite.ts（検証スイート）の
// テスト強化。変異実測（2026-12-15）で生き残った20件を対象に、
// 既定値・記録検証・事前確認ケースを固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-verification-suite.test.mjs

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

const M = await load('lib/verificationSuite.ts');

check('安全装置の既定', M.DEFAULT_SAFETY_GUARDS.forbidNanInf === true
  && M.DEFAULT_SAFETY_GUARDS.maxSubstepsPerFrame === 20);
check('回帰ロックの既定', M.DEFAULT_REGRESSION_LOCK.enabled === true
  && M.DEFAULT_REGRESSION_LOCK.maxRelativeDegradation === 0.2);
check('記録件数', M.TRANSCRIBED_RECORDS.length === 3 && M.SPEC_RECORDS.length === 14);
check('空記録は不正', M.validateRecord({}).length >= 5);
check('事前確認ケース', M.PREFLIGHT_CASES.length === 6);
check('二重和', (() => {
  const r = M.twoSumF32(1e8, 1);
  return Number.isFinite(r.hi) && Number.isFinite(r.lo);
})());

console.log(`perfect-ts-verification-suite: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
