#!/usr/bin/env node
// perfect-ts-gpgpu-custom-force.test.mjs — 単位 #368
// PERFECT-TS-GPGPUCUSTOMFORCE
//
// 対象: lib/gpgpuCustomForce.ts（カスタム GLSL 力）の
// テスト強化。変異実測（2026-12-15）で生き残った9件を対象に、
// 上限・検証・例文とハーネスの形を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-custom-force.test.mjs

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

const M = await load('lib/gpgpuCustomForce.ts');

// ---- 上限と検証 ---------------------------------------------------------------------
check('最大長は 4000', M.CUSTOM_FORCE_MAX_LENGTH === 4000);
check('契約の上限も 4000', M.CUSTOM_FORCE_CONTRACT.maxLength === 4000);
check('正しい断片は通る', M.validateCustomForceCode('vel.y += 1.0 * uDelta;').ok === true);
check('禁止トークンは落ちる', M.validateCustomForceCode('gl_FragColor = vec4(1.0);').ok === false);
check('長すぎる断片は落ちる', M.validateCustomForceCode('v'.repeat(4001)).ok === false);
check('ctrl 重複宣言は落ちる', M.validateCustomForceCode(
  'float a = ctrl("speed", 0.0, 5.0, 1.0); float b = ctrl("speed", 0.0, 5.0, 2.0);').ok === false);
check('ctrl 正常宣言は通る', M.validateCustomForceCode(
  'float a = ctrl("speed", 0.0, 5.0, 1.0); vel.y += a * uDelta;').ok === true);

// ---- 例文の形 -------------------------------------------------------------------------
check('例文の距離', M.CUSTOM_FORCE_EXAMPLE.includes('float dist = length(toAxis) + 0.001;'));
check('例文の引き', M.CUSTOM_FORCE_EXAMPLE.includes('float pull = clamp(1.0 - dist / 220.0, 0.0, 1.0);'));
check('例文の接線力', M.CUSTOM_FORCE_EXAMPLE.includes('vel.xz += tangent * pull * 60.0 * uDelta;'));
check('例文の上昇力', M.CUSTOM_FORCE_EXAMPLE.includes('vel.y += pull * 18.0 * uDelta;'));
check('例文自体が検証を通る', M.validateCustomForceCode(M.CUSTOM_FORCE_EXAMPLE).ok === true);

// ---- ハーネスの形 -----------------------------------------------------------------------
const harness = M.buildCustomForceHarness('vel.y += 1.0;');
check('ハーネスの pos 初期値', harness.includes('vec3 pos = vec3(0.0);'));
check('ハーネスの vel 初期値', harness.includes('vec3 vel = vec3(0.0);'));
check('ハーネスの出力', harness.includes('gl_FragColor = vec4(vel, 1.0);'));
check('ハーネスに断片が入る', harness.includes('vel.y += 1.0;'));

console.log(`perfect-ts-gpgpu-custom-force: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
