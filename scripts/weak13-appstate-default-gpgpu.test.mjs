#!/usr/bin/env node
// weak13-appstate-default-gpgpu.test.mjs — テスト強化単位 #343
// WEAK13-APPSTATEDEFAULTGPGPU
//
// 目的: lib/appStateDefaultGpgpu.ts の APP_STATE_DEFAULT_GPGPU
// （GPGPU 系の既定値オブジェクト）のうち、変異実測
// （WEAK13-TRIAGE）で「本物の穴」と確定した13件を殺す。この
// オブジェクト自体が既定値の出所であり、既定値の変更はその
// まま初期設定の変更として観測可能（等価は無い）。
//
// 殺す形: 対象キーの既定値の直接固定（既定値スナップショット）。
// 対象外のキーまで固定はしない。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/weak13-appstate-default-gpgpu.test.mjs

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

const M = await load('lib/appStateDefaultGpgpu.ts');
const D = M.APP_STATE_DEFAULT_GPGPU;

// bool_flip 6件（false → true で機能が既定で有効になる）
check('gpgpuEnabled は false', D.gpgpuEnabled === false);
check('gpgpuCustomForceEnabled は false', D.gpgpuCustomForceEnabled === false);
check('gpgpuColorMasterEnabled は false', D.gpgpuColorMasterEnabled === false);
check('gpgpuSplatEnabled は false', D.gpgpuSplatEnabled === false);
check('gpgpuSplatAaEnabled は false', D.gpgpuSplatAaEnabled === false);
check('gpgpuSplatLodEnabled は false', D.gpgpuSplatLodEnabled === false);

// num_shift 7件
check('gpgpuCount は 65536', D.gpgpuCount === 65536);
check('gpgpuGravity は 0.2', D.gpgpuGravity === 0.2);
check('gpgpuTurbulence は 0.4', D.gpgpuTurbulence === 0.4);
check('gpgpuBounce は 0.65', D.gpgpuBounce === 0.65);
check('gpgpuBounceRadius は 150', D.gpgpuBounceRadius === 150);
check('gpgpuSeed は 1', D.gpgpuSeed === 1);
check('gpgpuSize は 1.5', D.gpgpuSize === 1.5);

console.log(`weak13-appstate-default-gpgpu: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
