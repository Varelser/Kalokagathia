#!/usr/bin/env node
// fix-heavypost-id-compare.test.mjs — 修正単位 #351
// FIX-HEAVYPOST-ID-COMPARE の専用テスト
//
// 対象の欠陥: lib/projectExecutionRouting.ts の hasHeavyPost
// （と layer1 の mobile-risky 判定）が、inferPostFxStackBundleId
// の返り値（バンドル id: 'post-stack-dream-smear' 等）を
// プロファイル名（'dream-smear' 等）と比較していたため、
// 重いポストスタックでも mobile-risky が決して立たなかった。
// 修正は比較側をバンドル id に揃える形。
//
// 本テストは修正後の意図どおりの挙動を固定する:
// - dream-smear / retro-feedback の config では layer2 の
//   capabilityFlags に mobile-risky が立つ
// - dream-smear では layer1 にも mobile-risky が立つ
//   （layer1Count は上限以下に抑えてポスト側だけで立てる）
// - 軽いプロファイル（manual 等）では立たない
//
// Run: node scripts/fix-heavypost-id-compare.test.mjs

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

const M = await load('lib/projectExecutionRouting.ts');
const A = await load('lib/appStateConfig.ts');
const BASE = A.DEFAULT_CONFIG;
const cfg = (over) => ({ ...BASE, ...over });
const has = (flags, f) => flags.includes(f);

// ---- 重いポストでは mobile-risky が立つ（layer2） -------------------------
check('dream-smear で layer2 に mobile-risky',
  has(M.getExecutionCapabilityFlagsForLayer(cfg({ postFxStackProfile: 'dream-smear' }), 'layer2'), 'mobile-risky'));
check('retro-feedback で layer2 に mobile-risky',
  has(M.getExecutionCapabilityFlagsForLayer(cfg({ postFxStackProfile: 'retro-feedback' }), 'layer2'), 'mobile-risky'));
check('dream-smear で layer3 に mobile-risky',
  has(M.getExecutionCapabilityFlagsForLayer(cfg({ postFxStackProfile: 'dream-smear' }), 'layer3'), 'mobile-risky'));

// ---- layer1 の判定（L203）も同じく -----------------------------------------
check('dream-smear で layer1 に mobile-risky（count は上限以下）',
  has(M.getExecutionCapabilityFlagsForLayer(cfg({ postFxStackProfile: 'dream-smear', layer1Count: 100 }), 'layer1'), 'mobile-risky'));

// ---- 軽いポストでは立たない --------------------------------------------------
check('manual（既定）では layer2 に mobile-risky は無い',
  !has(M.getExecutionCapabilityFlagsForLayer(BASE, 'layer2'), 'mobile-risky'));
check('particular-glow では layer2 に mobile-risky は無い',
  !has(M.getExecutionCapabilityFlagsForLayer(cfg({ postFxStackProfile: 'particular-glow' }), 'layer2'), 'mobile-risky'));
check('touch-feedback では layer2 に mobile-risky は無い',
  !has(M.getExecutionCapabilityFlagsForLayer(cfg({ postFxStackProfile: 'touch-feedback' }), 'layer2'), 'mobile-risky'));
check('manual では layer1 に mobile-risky は無い（count は上限以下）',
  !has(M.getExecutionCapabilityFlagsForLayer(cfg({ layer1Count: 100 }), 'layer1'), 'mobile-risky'));

console.log(`fix-heavypost-id-compare: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
