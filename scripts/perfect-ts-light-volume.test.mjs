#!/usr/bin/env node
// perfect-ts-light-volume.test.mjs — 単位 #403
// PERFECT-TS-LIGHTVOLUME
//
// 対象: lib/lightVolume.ts（光ボリューム）のテスト強化。
// 変異実測（2026-12-15）で生き残った12件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-light-volume.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-light-volume.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/lightVolume.ts');
check('最大段数', M.LIGHT_VOLUME_MAX_STEPS === 32);
check('段数丸め', M.clampVolumeSteps(100) === 32 && M.clampVolumeSteps(0) >= 1);
check('柔らかさ丸め', M.clampVolumeSoftness(2) <= 1 && M.clampVolumeSoftness(-1) >= 0);
check('球密度', Number.isFinite(M.sphereDensityAt(0.5)));

console.log(`perfect-ts-light-volume: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
