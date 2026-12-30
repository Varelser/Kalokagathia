#!/usr/bin/env node
// weak13-operator-generated-starters.test.mjs — テスト強化単位
// #341 WEAK13-OPERATORGENERATEDSTARTERS
//
// 目的: lib/operatorGeneratedStarters.ts（生成スターター
// プリセット群を作るロジック＋データ）のうち、変異実測
// （WEAK13-TRIAGE）で「本物の穴」と確定した25件を殺す。出力は
// 決定的なデータ（生成プリセット群）なので、生成結果の assert
// で殺す形。
//
// 殺す形:
// - 全生成プリセットの createdAt / updatedAt が
//   OPERATOR_TIMESTAMP（2026-03-29T00:00:00.000Z）であること。
// - cameraControlMode / renderQuality の index 偶奇・剰余に
//   よる選択パターン（先頭標本）。
// - 全生成プリセットで ambientEnabled が false、combo /
//   dedicated 系で layer3Enabled が true であること。
// - エクスポート配列ごとの生成結果ダイジェスト（sha256、
//   id / name / timestamps / config 全体）で、レシピ選択述語
//   （getRecipe、dedicated の layer2 / layer3 検索、collision
//   review の find）と上限クランプの効きを固定する。
//
// 注記: optimizeStarterConfig の上限のうち、現行レシピデータで
// 実際に効くのは layer3Count の 4500 のみ（生成結果に上限値
// ちょうどのプリセットが12件ある）。他の上限は現行データの
// 最大値が上限未満のため、+1 の num_shift は生成結果からは
// 観測できない（データが上限を超えた時点でダイジェスト側の
// assert が効くようになる。本テストのダイジェストは上限を
// 超えた値の混入も検出する）。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/weak13-operator-generated-starters.test.mjs

import { createHash } from 'node:crypto';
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

const M = await load('lib/operatorGeneratedStarters.ts');
const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

// 2026-12-26 に再記録（U7-7 P-3: 新規キー1件 gpgpuRuleGroupSplitEnabled 既定 false が
// 全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。新規キーを
// 除いた生成結果が再記録前のピンと全件一致することを確認済み）。
// PRESETS 側のダイジェストは 2026-12-20 に再記録（U2-3: 新規キー
// gpgpuPyroSpeciesEnabled 既定 false が全プリセットの config へ
// 入ったため。件数と SEQUENCES 側は不変）。
// 同日に再々記録（U2-5: 新規キー gpgpuPyroShapes 既定 '' が全
// プリセットの config へ入ったため。件数と SEQUENCES 側は不変）。
// 2026-12-21 に再記録（U1-7: 新規キー3件 gpgpuSdfStickEnabled 既定 false／
// gpgpuSdfStickHoldSeconds 既定 2.0／gpgpuSdfStickCaptureDistance 既定 0.5 が
// 全プリセットの config へ入ったため。件数と SEQUENCES 側は不変）。
// 2026-12-22 に再記録（#465 着地窓: 新規キー11件 gpgpuWhitewaterSeparationEnabled 既定 false／
// gpgpuWhitewaterSplashEnabled 既定 true／gpgpuWhitewaterSplashAmount 既定 1.0／
// gpgpuWhitewaterSplashThreshold 既定 1.2／gpgpuWhitewaterSplashLife 既定 1.1／
// gpgpuWhitewaterSplashSize 既定 1.3／gpgpuWhitewaterMistEnabled 既定 true／
// gpgpuWhitewaterMistAmount 既定 1.0／gpgpuWhitewaterMistThreshold 既定 2.2／
// gpgpuWhitewaterMistLife 既定 4.0／gpgpuWhitewaterMistSize 既定 3.4 が
// 全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。再実測は
// 着地窓の組成形で本テストと同じ読み込み方式のプローブによる）。
// 2026-12-22 に再記録（U3-1 着地窓: 新規キー gpgpuRigidFreeReaction 既定 false が
// 全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。再実測は
// 着地窓の組成形で本テストと同じ読み込み方式のプローブによる）。
// 2026-12-22 に再記録（U3-5 着地窓: 新規キー5件 gpgpuShapeCollisionEnabled 既定 false／
// gpgpuShapeCollisionData 既定 ''／gpgpuShapeCollisionRestitution 既定 0.2／
// gpgpuShapeCollisionFriction 既定 0.4／gpgpuShapeCollisionProjection 既定 1 が
// 全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。再実測は
// 着地窓の組成形で本テストと同じ読み込み方式のプローブによる）。
// 2026-12-23 に再記録（U4-5 着地窓: 新規キー11件 gpgpuWhitewaterGroupsEnabled 既定 false／
// gpgpuWhitewaterBubbleEnabled 既定 true／gpgpuWhitewaterBubbleAmount 既定 1.0／
// gpgpuWhitewaterBubbleThreshold 既定 0.9／gpgpuWhitewaterBubbleLife 既定 1.6／
// gpgpuWhitewaterBubbleSize 既定 0.9／gpgpuWhitewaterSprayEnabled 既定 true／
// gpgpuWhitewaterSprayAmount 既定 1.0／gpgpuWhitewaterSprayThreshold 既定 1.6／
// gpgpuWhitewaterSprayLife 既定 0.9／gpgpuWhitewaterSpraySize 既定 1.0 が
// 全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。再実測は
// 着地窓の組成形で本テストと同じ読み込み方式のプローブによる）。
// 2026-12-23 に再記録（#477 実施形: 新規キー gpgpuRigidJointAuthored 既定 '' が
// 全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。再実測は
// 実施形で本テストと同じ読み込み方式のプローブによる。同プローブで、新規キーを
// 除去した実施形の生成結果が土台と完全一致することも確認した）。
// 2026-12-23 に再記録（#480 着地窓: 新規キー gpgpuNBodyTreeMode 既定 false が
// 全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。再実測は
// 着地窓の組成形で本テストと同じ読み込み方式のプローブによる）。
// 2026-12-23 に再記録（U4-3a 実施形: 新規キー gpgpuFlip3dExtendedResolutionEnabled
// 既定 false が全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。
// 再実測は実施形で本テストと同じ読み込み方式のプローブによる。同プローブの
// 生成結果 JSON の土台との差分は、新規キーの追加行 201 件のみ（他の差分行・
// 削除行は 0 件）であることを確認した）。
// 2026-12-24 に再記録（#502 U4-6 第2単位 実施形: 新規キー3件
// gpgpuOceanModifierEnabled 既定 false／gpgpuOceanChop 既定 1／
// gpgpuOceanTimeScale 既定 1 が全プリセットの config へ入ったため。件数と
// SEQUENCES 側は不変。再実測は実施形で本テストと同じ読み込み方式の
// プローブによる。同プローブで、新規キー3件を除去した実施形の生成結果が
// 土台のピンと全件一致することも確認した）。
// 2026-12-26 に再記録（U7-7 B 第2段 実施形: 新規キー20件 gpgpuSurfacePaint* 9件と
// gpgpuSurfaceBrush* 11件（既定は lib/appStateDefaultGpgpu.ts）が全プリセットの
// config へ入ったため。件数と SEQUENCES 側は不変。再実測は実施形で本テストと同じ
// 読み込み方式のプローブによる。同プローブで、新規キー20件を除去した実施形の
// 生成結果が土台のピンと全件一致することも確認した）。
// 2026-12-26 に再記録（U7-7 M 第2段 実施形: 新規キー3件
// gpgpuStreakletCount 既定 8／gpgpuStreakletSize 既定 4／
// gpgpuStreakletSeed 既定 1 が全プリセットの config へ入ったため。件数と
// SEQUENCES 側は不変。再実測は実施形で本テストと同じ読み込み方式の
// プローブによる。同プローブで、新規キー3件を除去した実施形の生成結果が
// 土台のピンと全件一致することも確認した）。
// 2026-12-28 に再記録（#555 X-26 実施形: 新規キー stateCacheTrailWeaveEnabled
// 既定 false が全プリセットの config へ入ったため。件数と SEQUENCES 側は不変。
// 再実測は実施形で本テストと同じ読み込み方式のプローブによる。同プローブで、
// 新規キーを除去した実施形の生成結果が土台のピンと全件一致することも確認した）。
// 2026-12-29 に再記録（#532 U7-4 V9 着地窓: 新規キー3件
// gpgpuPyroUprezEnabled 既定 false／gpgpuPyroUprezStrength 既定 0.5／
// gpgpuPyroUprezSeed 既定 0 が全プリセットの config へ入ったため。件数と
// SEQUENCES 側は不変。再実測は着地窓の組成形で本テストと同じ読み込み方式の
// プローブによる。同プローブで、新規キー3件を除去した組成形の生成結果が
// 土台のピンと全件一致することも確認した）。
const EXPECTED = {
  OPERATOR_STARTER_PRESETS: [160, '23f21650027207cc1a9adef2d47a868583b5034d04ddf501e54bd58da9be7aee'],
  OPERATOR_STARTER_SEQUENCES: [160, '2b065fbd9b16b70a1f36b376f9f501bcc864b6b6c15bbc6237b902010bbee698'],
  OPERATOR_COMBO_PRESETS: [5, '7a56cd237a3924d7b3bc3becb74fb3863116baff4a7dd9492fb57f4ea37abc0c'],
  OPERATOR_COMBO_SEQUENCES: [5, 'eac1a7c5c43242648be47a2c849c890ebe06d082d34c656b5404369b195adfd1'],
  OPERATOR_DEDICATED_AXIS_PRESETS: [6, '301d8ea83531c638afdb9df5cf77f637f217087675c9eeaae66cef8aca59ca36'],
  OPERATOR_DEDICATED_AXIS_SEQUENCES: [6, '8cfd110a717fd835e82a7c595ffcfeae51e8e89d74a905a72824a0b3fb170a7c'],
  OPERATOR_DEDICATED_SUBAXIS_PRESETS: [12, 'ecc8a0c03c8a71ac778839757047bd1181382091c75ce1f37be8bcf128f396a6'],
  OPERATOR_DEDICATED_SUBAXIS_SEQUENCES: [12, '58628c7174590d3642fe40c27a6e6cb8a4210e85329f0cb6cfd690fa6c690960'],
  OPERATOR_COLLISION_REVIEW_PRESETS: [6, '893c12c8d01b1d6608e5f51b0f9cf15332c787f62e5f26db54d06846e607a9b0'],
  OPERATOR_COLLISION_REVIEW_SEQUENCES: [6, '43d027f791e13c73ed4aa801f08dc0b13f88c715b2168b2eaeeb216ec01f037c'],
  OPERATOR_ATLAS_STACK_PRESETS: [12, '46007652da165c5e2dd07989207012a7ddd47a7b7626cf91c1ec81a246d50699'],
  OPERATOR_ATLAS_STACK_SEQUENCES: [12, '1f2eba6351b3ef76822822d8a91dfb5c5819b0ed41fcfde189c16b1e1842cfcf'],
};

for (const [key, [len, hex]] of Object.entries(EXPECTED)) {
  const v = M[key];
  check(`${key}: 件数 ${len}`, Array.isArray(v) && v.length === len);
  check(`${key}: 生成結果ダイジェスト`, digest(v) === hex);
}

const ALL_PRESETS = [
  ...M.OPERATOR_STARTER_PRESETS, ...M.OPERATOR_COMBO_PRESETS,
  ...M.OPERATOR_DEDICATED_AXIS_PRESETS, ...M.OPERATOR_DEDICATED_SUBAXIS_PRESETS,
  ...M.OPERATOR_COLLISION_REVIEW_PRESETS, ...M.OPERATOR_ATLAS_STACK_PRESETS,
];

// OPERATOR_TIMESTAMP（L7）
check('全プリセットの createdAt / updatedAt は固定タイムスタンプ',
  ALL_PRESETS.every((p) => p.createdAt === '2026-03-29T00:00:00.000Z' && p.updatedAt === '2026-03-29T00:00:00.000Z'));

// cameraControlMode / renderQuality の選択（L60 / L61、標本）
{
  const s = M.OPERATOR_STARTER_PRESETS;
  const modes = s.slice(0, 6).map((p) => `${p.config.cameraControlMode}/${p.config.renderQuality}`);
  check('スターター先頭6件の mode/quality パターン',
    JSON.stringify(modes) === JSON.stringify([
      'hybrid/cinematic', 'auto/balanced', 'hybrid/balanced',
      'auto/cinematic', 'hybrid/balanced', 'auto/balanced',
    ]));
}

// ambientEnabled（L63 / L96 / L119 / L145 ほか基礎 config）
check('全プリセットで ambientEnabled は false',
  ALL_PRESETS.every((p) => p.config.ambientEnabled === false));

// layer3Enabled（L99 / L123 ほか）
check('combo 系で layer3Enabled は true',
  M.OPERATOR_COMBO_PRESETS.every((p) => p.config.layer3Enabled === true));
check('dedicated 系で layer3Enabled は true',
  M.OPERATOR_DEDICATED_AXIS_PRESETS.every((p) => p.config.layer3Enabled === true)
  && M.OPERATOR_DEDICATED_SUBAXIS_PRESETS.every((p) => p.config.layer3Enabled === true));

// 上限クランプの効き（layer3Count 4500 が現行データで効く分）
check('layer3Count が 4500 を超えるプリセットは無い',
  ALL_PRESETS.every((p) => (p.config.layer3Count ?? 0) <= 4500));
check('layer3Count 4500 ちょうどのプリセットが存在する（上限が効いている）',
  ALL_PRESETS.some((p) => p.config.layer3Count === 4500));

console.log(`weak13-operator-generated-starters: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
