#!/usr/bin/env node
// perfect-ts-camera-physical-model.test.mjs — 単位 #405
// PERFECT-TS-CAMERAPHYSICALMODEL
//
// 対象: lib/cameraPhysicalModel.ts（物理カメラ）のテスト強化。
// 変異実測（2026-12-15）で生き残った6件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-camera-physical-model.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-camera-physical-model.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/cameraPhysicalModel.ts');
const D = await load('lib/appStateConfigDefaults.ts');
check('絞り範囲', M.CAMERA_APERTURE_MIN === 0.95 && M.CAMERA_APERTURE_MAX === 22);
check('感度範囲', M.CAMERA_ISO_MIN === 50 && M.CAMERA_ISO_MAX === 102400);
check('シャッター範囲', M.CAMERA_SHUTTER_MIN === 1 / 8000 && M.CAMERA_SHUTTER_MAX === 30);
check('既定解決', (() => {
  const r = M.resolvePhysicalCamera(D.DEFAULT_CONFIG);
  return r.active === false && r.aperture === 2.8 && r.iso === 100 && r.exposure === 1;
})());

console.log(`perfect-ts-camera-physical-model: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
