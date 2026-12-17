#!/usr/bin/env node
// perfect-ts-project-execution-routing.test.mjs — テスト強化
// 単位 #347 PERFECT-TS-PROJECTEXECUTIONROUTING
//
// 目的: lib/projectExecutionRouting.ts（実行経路のスナップ
// ショット構築）のうち、変異実測で「本物の穴」と確定した
// 26件のうち観測可能な分を殺す。内訳: 型注釈のみの変異
// 3件（interface の label / layerIndex の union と関数
// シグネチャの union）は実行時に消去される型レベルの
// アーティファクトとして対象外。
//
// 殺す形: getExecutionHybridKind の対応表の全分岐、
// buildProjectExecutionRouting のレイヤー対応（ラベル・
// キー）の固定、capabilityFlags の重いポスト / 重い表面 /
// WebGPU 選好の各条件を効かせた config での固定。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/perfect-ts-project-execution-routing.test.mjs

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

// ---- getExecutionHybridKind の対応表（L96〜L102） --------------------------
check('hybrid 以外では null', M.getExecutionHybridKind('webgl-particle', '', 'volume-fog') === null);
check('volume-fog → volumetric', M.getExecutionHybridKind('hybrid-runtime', '', 'volume-fog') === 'volumetric');
check('surface-shell → sdf-shell', M.getExecutionHybridKind('hybrid-runtime', '', 'surface-shell') === 'sdf-shell');
check('surface-patch → patch', M.getExecutionHybridKind('hybrid-runtime', '', 'surface-patch') === 'patch');
check('fiber-field → fiber', M.getExecutionHybridKind('hybrid-runtime', '', 'fiber-field') === 'fiber');
check('crystal-aggregate → granular', M.getExecutionHybridKind('hybrid-runtime', '', 'crystal-aggregate') === 'granular');
check('membrane → membrane', M.getExecutionHybridKind('hybrid-runtime', '', 'membrane') === 'membrane');
check('未知の system は reason の volumetric で volumetric',
  M.getExecutionHybridKind('hybrid-runtime', 'needs volumetric pass', null) === 'volumetric');
check('どれにも当たらなければ hybrid', M.getExecutionHybridKind('hybrid-runtime', 'plain', null) === 'hybrid');

// ---- レイヤー対応（L53 / L56 / L67） ---------------------------------------
{
  const entries = M.buildProjectExecutionRouting(BASE);
  check('スナップショットは4件', entries.length === 4);
  const byKey = Object.fromEntries(entries.map((e) => [e.key, e]));
  // 位置でも固定する: 分岐反転（L53）では key 自体が入れ替わる
  // ため、key 引きだけでは殺せない。
  check('2番目は layer2', entries[1]?.key === 'layer2' && entries[1]?.label === 'Layer 2');
  check('3番目は layer3', entries[2]?.key === 'layer3' && entries[2]?.label === 'Layer 3');
  check('layer2 のラベルは Layer 2', byKey.layer2?.label === 'Layer 2');
  check('layer3 のラベルは Layer 3', byKey.layer3?.label === 'Layer 3');
  check('layer2 は layer2 のモードを引く', byKey.layer2?.mode === BASE.layer2Type);
  check('layer3 は layer3 のモードを引く', byKey.layer3?.mode === BASE.layer3Type);
  check('layer2 は layer2 の有効状態を引く', byKey.layer2?.enabled === BASE.layer2Enabled);
  check('layer3 は layer3 の有効状態を引く', byKey.layer3?.enabled === BASE.layer3Enabled);
}

// ---- capabilityFlags: 重いポスト（L115） --------------------------------------
// 挙動の記録: inferPostFxStackBundleId はバンドル id
// （'post-stack-dream-smear' 等）を返す。着地当初は比較側が
// プロファイル名（'dream-smear'）と比べていたため hasHeavyPost
// は常に false だった（実バグ）。#351 FIX-HEAVYPOST-ID-COMPARE
// で比較側をバンドル id に揃えたため、重いポストでは
// mobile-risky が正しく立つ。本ピンは #351 の着地時に、
// 現行挙動ピン（不発の固定）から修正後挙動の固定へ追随した。
{
  const plain = M.getExecutionCapabilityFlagsForLayer(BASE, 'layer2');
  check('既定では layer2 に mobile-risky は無い', !has(plain, 'mobile-risky'));
  const dream = M.getExecutionCapabilityFlagsForLayer(cfg({ postFxStackProfile: 'dream-smear' }), 'layer2');
  check('dream-smear では mobile-risky が立つ（hasHeavyPost が発火）',
    has(dream, 'mobile-risky'));
}

// ---- capabilityFlags: 重い表面（L117〜L120） -----------------------------------
{
  const crystal = M.getExecutionCapabilityFlagsForLayer(cfg({ layer2Type: 'crystal_aggregate' }), 'layer2');
  check('crystal_aggregate では mobile-risky が立つ', has(crystal, 'mobile-risky'));
  const voxel = M.getExecutionCapabilityFlagsForLayer(cfg({ layer2Type: 'voxel_lattice' }), 'layer2');
  check('voxel_lattice では mobile-risky が立つ', has(voxel, 'mobile-risky'));
  const depo = M.getExecutionCapabilityFlagsForLayer(cfg({ layer2Type: 'crystal_deposition' }), 'layer2');
  check('crystal_deposition では mobile-risky が立つ', has(depo, 'mobile-risky'));
  const fog = M.getExecutionCapabilityFlagsForLayer(cfg({ layer2Type: 'volume_fog' }), 'layer2');
  check('volume_fog では export-only が立つ', has(fog, 'export-only'));
}

// ---- capabilityFlags: WebGPU 選好（L122）と危険判定の接続（L124） ---------------
{
  const offPref = M.getExecutionCapabilityFlagsForLayer(
    cfg({ gpgpuEnabled: false, gpgpuExecutionPreference: 'webgpu', gpgpuWebGPUEnabled: false }), 'layer2');
  check('GPGPU 無効＋webgpu 選好だけでは webgpu-preferred は立たない', !has(offPref, 'webgpu-preferred'));
  const onPref = M.getExecutionCapabilityFlagsForLayer(
    cfg({ gpgpuEnabled: true, gpgpuExecutionPreference: 'webgpu', gpgpuWebGPUEnabled: false }), 'layer2');
  check('GPGPU 有効＋webgpu 選好では webgpu-preferred が立つ', has(onPref, 'webgpu-preferred'));
  // L124: 重い表面が単独で mobile-risky を立てること
  // （|| → && では hasHeavyPost（常時 false）との積になり落ちる）。
  const crystal3 = M.getExecutionCapabilityFlagsForLayer(cfg({ layer3Type: 'crystal_aggregate' }), 'layer3');
  check('layer3 でも crystal_aggregate 単独で mobile-risky', has(crystal3, 'mobile-risky'));
}

console.log(`perfect-ts-project-execution-routing: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
