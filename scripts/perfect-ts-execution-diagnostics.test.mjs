#!/usr/bin/env node
// perfect-ts-execution-diagnostics.test.mjs — 単位 #356
// PERFECT-TS-EXECUTIONDIAGNOSTICS
//
// 対象: lib/executionDiagnostics.ts（実行エンジン診断と要約ラベル）
// のテスト強化。変異実測（2026-12-15）で生き残った21件を対象に、
// 要約ラベルの全分岐（エンジン上書きで系統を制御）と、レイヤー
// エントリの位置・識別・ソース反映を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-execution-diagnostics.test.mjs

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

const M = await load('lib/executionDiagnostics.ts');
const A = await load('lib/appStateConfig.ts');
const BASE = A.DEFAULT_CONFIG;
const cfg = (over) => ({ ...BASE, ...over });
const sum = (over) => M.summarizeExecutionEngines(cfg(over));

// ---- 要約ラベルの全分岐（エンジン上書きで系統を制御） -----------------------
check('既定は WebGL', M.summarizeExecutionEngines(BASE) === 'WebGL');
check('両層 WebGPU は WebGPU', sum({
  layer2ExecutionEngineOverride: 'webgpu-compute',
  layer3ExecutionEngineOverride: 'webgpu-compute',
}) === 'WebGPU');
check('WebGPU + WebGL は一部WebGPU', sum({
  layer2ExecutionEngineOverride: 'webgpu-compute',
}) === '一部WebGPU');
check('hybrid-runtime は WebGPU 系統', sum({
  layer2ExecutionEngineOverride: 'hybrid-runtime',
}) === '一部WebGPU');
check('両層 hybrid は WebGPU', sum({
  layer2ExecutionEngineOverride: 'hybrid-runtime',
  layer3ExecutionEngineOverride: 'hybrid-runtime',
}) === 'WebGPU');
check('WebGPU + CPU は一部WebGPU', sum({
  layer2ExecutionEngineOverride: 'webgpu-compute',
  layer3ExecutionEngineOverride: 'cpu-geometry',
}) === '一部WebGPU');
check('WebGL + CPU', sum({
  layer3ExecutionEngineOverride: 'cpu-geometry',
}) === 'WebGL + CPU');
check('両層 CPU は CPU', sum({
  layer2ExecutionEngineOverride: 'cpu-geometry',
  layer3ExecutionEngineOverride: 'cpu-geometry',
}) === 'CPU');
check('未知エンジンのみは WebGL（空集合）', sum({
  layer2ExecutionEngineOverride: 'mystery-engine',
  layer3ExecutionEngineOverride: 'mystery-engine',
}) === 'WebGL');

// ---- エントリの位置と識別 -----------------------------------------------------
const entries = M.getExecutionDiagnostics(BASE);
check('既定は2エントリ（GPGPU 無効）', entries.length === 2);
check('1番目は layer2', entries[0].id === 'layer2' && entries[0].label === 'Layer 2');
check('2番目は layer3', entries[1].id === 'layer3' && entries[1].label === 'Layer 3');
check('モードは各層の type', entries[0].mode === BASE.layer2Type && entries[1].mode === BASE.layer3Type);
const typed = M.getExecutionDiagnostics(cfg({ layer2Type: 'crystal_aggregate', layer3Type: 'ribbon_veil' }));
check('異なる type が位置どおりに入る', typed[0].mode === 'crystal_aggregate' && typed[1].mode === 'ribbon_veil');
check('エンジンは解決結果', entries[0].engine === 'webgl-particle' && entries[1].engine === 'webgl-particle');
const overridden = M.getExecutionDiagnostics(cfg({ layer2ExecutionEngineOverride: 'webgpu-compute' }));
check('上書きが layer2 にだけ効く', overridden[0].engine === 'webgpu-compute' && overridden[1].engine === 'webgl-particle');

// ---- ソースの反映（ブリッジ側の分類） ------------------------------------------
const sourced = M.getExecutionDiagnostics(cfg({ layer2Source: 'image', layer3Source: 'sphere' }));
check('layer2 のソース分類は surface-mask', sourced[0].sourceFieldKind === 'surface-mask');
check('layer3 のソース分類は distance-field', sourced[1].sourceFieldKind === 'distance-field');

// ---- GPGPU エントリ -------------------------------------------------------------
const withGpgpu = M.getExecutionDiagnostics(cfg({ gpgpuEnabled: true }));
check('GPGPU 有効で3エントリ', withGpgpu.length === 3 && withGpgpu[2].id === 'gpgpu');
check('GPGPU のエンジン', withGpgpu[2].engine === 'webgl-gpgpu');

console.log(`perfect-ts-execution-diagnostics: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
