#!/usr/bin/env node
// perfect-ts-parameter-catalog.test.mjs — 単位 #375
// PERFECT-TS-PARAMETERCATALOG
//
// 対象: lib/parameterCatalog.ts（数値パラメータ目録）の
// テスト強化。変異実測（2026-12-15）で生き残った7件を対象に、
// 目録の範囲と検索の大小文字無視を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-parameter-catalog.test.mjs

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

const M = await load('lib/parameterCatalog.ts');
const byKey = new Map(M.PARAMETER_CATALOG.map((e) => [e.key, e]));

// ---- 目録の範囲 ---------------------------------------------------------------------
check('gpgpuBoidsAlignment の範囲', byKey.get('gpgpuBoidsAlignment').min === 0 && byKey.get('gpgpuBoidsAlignment').max === 5);
check('sdfAmbientLight の範囲', byKey.get('sdfAmbientLight').min === 0 && byKey.get('sdfAmbientLight').max === 1);
check('gpgpuAudioBlast の範囲', byKey.get('gpgpuAudioBlast').min === 0 && byKey.get('gpgpuAudioBlast').max === 4);
check('gpgpuAuxCount の範囲', byKey.get('gpgpuAuxCount').min === 256 && byKey.get('gpgpuAuxCount').max === 16384);
check('gpgpuAuxIntensity の範囲', byKey.get('gpgpuAuxIntensity').min === 0 && byKey.get('gpgpuAuxIntensity').max === 3);
check('gpgpuAuxLife の範囲', byKey.get('gpgpuAuxLife').min === 0.1 && byKey.get('gpgpuAuxLife').max === 3);
check('全項目 min <= max・step > 0', M.PARAMETER_CATALOG.every((e) => e.min <= e.max && e.step > 0));
check('キーは重複しない', byKey.size === M.PARAMETER_CATALOG.length);

// ---- 検索 -----------------------------------------------------------------------------
check('空クエリは空', M.searchParameters('').length === 0 && M.searchParameters('  ').length === 0);
check('小文字検索', M.searchParameters('alignment').some((e) => e.key === 'gpgpuBoidsAlignment'));
check('大文字検索も一致', M.searchParameters('ALIGNMENT').some((e) => e.key === 'gpgpuBoidsAlignment'));
check('混在ケース検索も一致', M.searchParameters('AlIgNmEnT').some((e) => e.key === 'gpgpuBoidsAlignment'));
check('limit を守る', M.searchParameters('gpgpu', 3).length === 3);
check('日本語説明の英字も大小文字無視', M.searchParameters('xpbd', 100).some((e) => e.key === 'gpgpuStrandStretch'));

console.log(`perfect-ts-parameter-catalog: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
