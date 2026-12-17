#!/usr/bin/env node
// perfect-ts-gpgpu-crowd-orca-drive.test.mjs — 単位 #386
// PERFECT-TS-GPGPUCROWDORCADRIVE
//
// 対象: lib/gpgpuCrowdOrcaDrive.ts（群衆 ORCA 駆動）の
// テスト強化。変異実測（2026-12-15）で生き残った17件を対象に、
// 定数と解決結果を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-crowd-orca-drive.test.mjs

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

const M = await load('lib/gpgpuCrowdOrcaDrive.ts');
const D = await load('lib/appStateConfigDefaults.ts');

check('最大エージェント', M.CROWD_ORCA_MAX_AGENTS === 512);
check('既定解決', JSON.stringify(M.resolveCrowdOrca(D.DEFAULT_CONFIG))
  === '{"active":false,"timeHorizon":2,"radius":0.75,"maxSpeed":1}');

check('時間地平 指定', M.resolveCrowdOrca({ ...D.DEFAULT_CONFIG, gpgpuCrowdOrcaTimeHorizon: 5 }).timeHorizon === 5);
check('時間地平 不正は既定', M.resolveCrowdOrca({ ...D.DEFAULT_CONFIG, gpgpuCrowdOrcaTimeHorizon: 'x' }).timeHorizon === 2);
check('半径 指定', M.resolveCrowdOrca({ ...D.DEFAULT_CONFIG, gpgpuCrowdOrcaRadius: 2 }).radius === 2);
check('半径 0は既定', M.resolveCrowdOrca({ ...D.DEFAULT_CONFIG, gpgpuCrowdOrcaRadius: 0 }).radius === 0.75);

console.log(`perfect-ts-gpgpu-crowd-orca-drive: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
