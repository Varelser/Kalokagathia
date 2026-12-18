#!/usr/bin/env node
// perfect-ts-gpgpu-neural-material.test.mjs — 単位 #409
// PERFECT-TS-GPGPUNEURALMATERIAL
//
// 対象: lib/gpgpuNeuralMaterial.ts（神経素材）のテスト強化。
// 変異実測（2026-12-15）で生き残った15件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-neural-material.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-gpgpu-neural-material.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/gpgpuNeuralMaterial.ts');
check('次元定数', M.NEURAL_MATERIAL_COND_DIM === 4 && M.NEURAL_MATERIAL_OUTPUT_DIM === 8);
check('潜在次元範囲', M.NEURAL_MATERIAL_MIN_LATENT_DIM === 4 && M.NEURAL_MATERIAL_MAX_LATENT_DIM === 16);
check('半精度往復', M.decodeFloat16Bits(M.encodeFloat16Bits(1.5)) === 1.5);

console.log(`perfect-ts-gpgpu-neural-material: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
