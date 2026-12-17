#!/usr/bin/env node
// perfect-ts-aux-chain.test.mjs — 単位 #382
// PERFECT-TS-AUXCHAIN
//
// 対象: lib/auxChain.ts（補助チェーン）のテスト強化。
// 変異実測（2026-12-15）で生き残った14件を対象に、
// 深さの丸め・塩・レベル解決・生存判定を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-aux-chain.test.mjs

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

const M = await load('lib/auxChain.ts');
const D = await load('lib/appStateConfigDefaults.ts');

check('最大深さ', M.AUX_CHAIN_MAX_DEPTH === 3);
check('深さ 非有限は1', M.clampAuxDepth(NaN) === 1);
check('深さ 下限', M.clampAuxDepth(0) === 1 && M.clampAuxDepth(1) === 1);
check('深さ 上限', M.clampAuxDepth(3) === 3 && M.clampAuxDepth(9) === 3);
check('深さ 2', M.clampAuxDepth(2) === 2);
check('塩', M.auxChainSalt(1) === 0 && M.auxChainSalt(2) === 101.73 && M.auxChainSalt(3) === 202.41);
const base = { ...D.DEFAULT_CONFIG, gpgpuAuxMode: 'deathBurst', gpgpuAux2Mode: 'deathBurst', gpgpuAuxDepth: 3 };
check('レベル3段', M.resolveAuxChainLevels(base).length === 3);
check('深さ1は1段', M.resolveAuxChainLevels({ ...base, gpgpuAuxDepth: 1 }).length === 1);
check('第2モード無効は1段', M.resolveAuxChainLevels({ ...base, gpgpuAux2Mode: 'none' }).length === 1);
check('第1モード無効は0段', M.resolveAuxChainLevels({ ...base, gpgpuAuxMode: 'none' }).length === 0);
check('色 第1段', M.resolveAuxLevelColor({ gpgpuColor: '#111', gpgpuAuxColor: '#222', gpgpuAux2Color: '#333' }, 1) === '#222');
check('色 第2段', M.resolveAuxLevelColor({ gpgpuColor: '#111', gpgpuAuxColor: '#222', gpgpuAux2Color: '#333' }, 2) === '#333');
check('生存', M.auxSourceAlive(0.5, 1) === true && M.auxSourceAlive(1, 1) === false && M.auxSourceAlive(0, 0) === false);
check('死亡イベント', M.auxChainDeathEvent(0.9, 1, 0.2) === true && M.auxChainDeathEvent(0.5, 1, 0.2) === false && M.auxChainDeathEvent(2, 1, 0.2) === false);

console.log(`perfect-ts-aux-chain: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
