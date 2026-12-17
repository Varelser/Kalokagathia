#!/usr/bin/env node
// perfect-ts-state-cache-skinning.test.mjs — 単位 #398
// PERFECT-TS-STATECACHESKINNING
//
// 対象: lib/stateCacheSkinning.ts（スキニング）の
// テスト強化。変異実測（2026-12-15）で生き残った17件を対象に、
// 定数とパラメータ検証を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-state-cache-skinning.test.mjs

import { dirname, join } from 'node:path';
import { writeFileSync, unlinkSync } from 'node:fs';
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
  const tmp = join(ROOT, 'scripts', '.tmp-state-cache-skinning.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp); } finally { unlinkSync(tmp); }
}

const M = await load('lib/stateCacheSkinning.ts');

check('定数', M.SKINNING_ZIP_FILE_NAME === 'monosphere-skin-series.zip'
  && M.SKINNING_MIN_RESOLUTION === 8 && M.SKINNING_MAX_RESOLUTION === 96);
check('不正パラメータは拒否', M.validateSkinningParams(
  { extent: 0, kernelRadius: 0.1, restDensity: 1, maxParticles: 10, resolution: 16, isoLevel: 0.5 }).ok === false);
check('ファイル名', typeof M.skinningFileNameForFrame({ manifest: { startFrame: 0 } }, 0, 'obj') === 'string');

console.log(`perfect-ts-state-cache-skinning: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
