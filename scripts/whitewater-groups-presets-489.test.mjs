#!/usr/bin/env node
// whitewater-groups-presets-489.test.mjs — #489
// whitewater 三集団プリセット（U4-5 の後段）
//
// 目的: #489 で著述した三集団プリセット4件について、
// brief §2 の完了条件を固定する。
// - 登録: 4件が STARTER_PRESETS にちょうど1件ずつ入り、
//   階層（presetHierarchy）では starter-extensions /
//   ext-gpgpu に kind 'preset' で配置される（棚から選べる）
// - 描画条件: 各 config が実行時の三集団ゲート
//   （sceneGpgpuSystem / gpgpuRenderOutputs の条件式:
//   whitewater && groups && fluid && flip && flipMode '3d'）
//   を満たし、flip3dActive が true になる（WebGL 経路。
//   WebGPU は選ばない）。主役の集団だけが有効で、
//   #465 の分離（splash / mist）は全件で OFF のまま
//   （二つの仕組みを畳まない）
// - 往復: JSON の保存・復元と normalizeConfig の復元で
//   レコードが同じ形に戻る
// - 既存不変: Phase BC の whitewater 2件の値は土台のまま、
//   三集団を有効にするプリセットは新規4件だけ
// - タグ: 棚のタグは導出（presetTags）のまま付き、手書きの
//   タグ追加は無い（導出の期待値は #492 着地時の再ピンで
//   組成形の実測配列に付け替え済み。下記のタグ節を参照）
//
// Run: node scripts/whitewater-groups-presets-489.test.mjs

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

// キー順に依存しない正規化 JSON（往復の同形判定用）
const canon = (value) => {
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canon(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const S = await load('lib/starterLibrary.ts');
const H = await load('lib/presetHierarchy.ts');
const T = await load('lib/presetTags.ts');
const F = await load('lib/flip3d.ts');
const A = await load('lib/appStateConfig.ts');

const PRESETS = S.STARTER_PRESETS;
const byId = (id) => PRESETS.filter((p) => p.id === id);

const NEW_IDS = [
  'starter-whitewater-groups-foam',
  'starter-whitewater-groups-bubble',
  'starter-whitewater-groups-spray',
  'starter-whitewater-groups-trio',
];

// ---- 登録 ------------------------------------------------
for (const id of NEW_IDS) {
  check(`登録されている (${id})`, byId(id).length === 1);
}
const news = NEW_IDS.map((id) => byId(id)[0]).filter(Boolean);
check('新規4件が全て揃う', news.length === 4);

// ---- 描画条件（三集団ゲートの写し） ------------------------
const groupsGate = (c) => Boolean(
  c.gpgpuWhitewaterEnabled && c.gpgpuWhitewaterGroupsEnabled
  && c.gpgpuFluidEnabled && c.gpgpuFlipEnabled && c.gpgpuFlipMode === '3d',
);
for (const preset of news) {
  const c = preset.config;
  check(`三集団ゲートを満たす (${preset.id})`, groupsGate(c));
  check(`flip3dActive が true (${preset.id})`, F.flip3dActive(c) === true);
  check(`WebGPU を選ばない (${preset.id})`, c.gpgpuWebGPUEnabled === false);
  check(`#465 分離は OFF のまま (${preset.id})`, c.gpgpuWhitewaterSeparationEnabled === false);
}

// ---- 主役の配分 -------------------------------------------
const role = (id) => byId(id)[0]?.config;
check('foam 主役: bubble / spray は OFF',
  role('starter-whitewater-groups-foam')?.gpgpuWhitewaterBubbleEnabled === false
  && role('starter-whitewater-groups-foam')?.gpgpuWhitewaterSprayEnabled === false);
check('bubble 主役: bubble ON / spray OFF',
  role('starter-whitewater-groups-bubble')?.gpgpuWhitewaterBubbleEnabled === true
  && role('starter-whitewater-groups-bubble')?.gpgpuWhitewaterSprayEnabled === false);
check('spray 主役: spray ON / bubble OFF',
  role('starter-whitewater-groups-spray')?.gpgpuWhitewaterSprayEnabled === true
  && role('starter-whitewater-groups-spray')?.gpgpuWhitewaterBubbleEnabled === false);
check('trio: 三集団が揃う',
  role('starter-whitewater-groups-trio')?.gpgpuWhitewaterBubbleEnabled === true
  && role('starter-whitewater-groups-trio')?.gpgpuWhitewaterSprayEnabled === true);

// ---- 階層配置（棚から選べる） ------------------------------
for (const id of NEW_IDS) {
  const placement = H.getPresetHierarchyPlacement(id);
  check(`階層に配置される (${id})`,
    placement?.lineageId === 'starter-extensions' && placement?.familyId === 'ext-gpgpu' && placement?.kind === 'preset');
}
check('階層バリデータが通る', H.validatePresetHierarchy(H.PRESET_HIERARCHY).ok === true);

// ---- タグは導出のまま --------------------------------------
// #492（タグ棚の拡張）の着地に伴う再ピン（司令塔の処分）:
// whitewater 家族タグが汎用タグより前に並び表示上限4件を占める
// ため、導出は [FLIP, Whitewater, Foam, <集団タグ>] の形になる。
// 期待値は組成形の実測（導出タグ配列そのもの）へ付け替えた。
// チェックの削除・弱化はしていない（配列の完全一致で固定する）。
// #498（タグ表示上限を表示の規則に限定する改め）の着地に伴う再ピン:
// 上限4件は導出の規則ではなく表示の規則になったため、導出の期待は
// 全体の列（GPGPU を含む）へ、表示の期待は従来の先頭4件の列へ、
// それぞれ配列の完全一致で固定する。守る事実は「導出列は Whitewater,
// Foam, Bubble, Spray, GPGPU の順に並ぶ」こと（trio の導出で固定）と
// 「タイル表示は従来の4件のまま」であること。
const EXPECTED_DERIVED_TAGS = {
  'starter-whitewater-groups-foam': ['FLIP', 'Whitewater', 'Foam', 'Fluid Sim', 'GPGPU'],
  'starter-whitewater-groups-bubble': ['FLIP', 'Whitewater', 'Foam', 'Bubble', 'Fluid Sim', 'GPGPU'],
  'starter-whitewater-groups-spray': ['FLIP', 'Whitewater', 'Foam', 'Spray', 'Fluid Sim', 'GPGPU'],
  'starter-whitewater-groups-trio': ['FLIP', 'Whitewater', 'Foam', 'Bubble', 'Spray', 'Fluid Sim', 'GPGPU'],
};
const EXPECTED_DISPLAY_TAGS = {
  'starter-whitewater-groups-foam': ['FLIP', 'Whitewater', 'Foam', 'Fluid Sim'],
  'starter-whitewater-groups-bubble': ['FLIP', 'Whitewater', 'Foam', 'Bubble'],
  'starter-whitewater-groups-spray': ['FLIP', 'Whitewater', 'Foam', 'Spray'],
  'starter-whitewater-groups-trio': ['FLIP', 'Whitewater', 'Foam', 'Bubble'],
};
for (const preset of news) {
  const tags = T.getPresetTags(preset);
  check(`導出タグが期待どおり (${preset.id})`, canon(tags) === canon(EXPECTED_DERIVED_TAGS[preset.id]));
  const displayTags = T.getPresetDisplayTags(preset);
  check(`表示タグが従来の4件のまま (${preset.id})`, canon(displayTags) === canon(EXPECTED_DISPLAY_TAGS[preset.id]));
}

// ---- 著述の往復（保存・復元で同じ形） -----------------------
for (const preset of news) {
  const restored = JSON.parse(JSON.stringify(preset));
  check(`JSON 往復で同じ形 (${preset.id})`, canon(restored) === canon(preset));
  const renormalized = A.normalizeConfig(JSON.parse(JSON.stringify(preset.config)));
  check(`normalizeConfig 復元で同じ形 (${preset.id})`, canon(renormalized) === canon(preset.config));
}

// ---- 既存プリセットの不変 ----------------------------------
const vortex = byId('starter-whitewater-vortex-foam')[0];
check('既存 vortex-foam が在る', Boolean(vortex));
check('既存 vortex-foam の値は土台のまま',
  vortex?.config.gpgpuWhitewaterAmount === 1.4 && vortex?.config.gpgpuWhitewaterThreshold === 0.15
  && vortex?.config.gpgpuWhitewaterLife === 0.8 && vortex?.config.gpgpuWhitewaterSize === 1.8
  && vortex?.config.gpgpuFlipMode === '2d' && vortex?.config.gpgpuWhitewaterGroupsEnabled === false);
const churn = byId('starter-whitewater-pool-churn')[0];
check('既存 pool-churn が在る', Boolean(churn));
check('既存 pool-churn の値は土台のまま',
  churn?.config.gpgpuWhitewaterAmount === 1.0 && churn?.config.gpgpuWhitewaterThreshold === 0.2
  && churn?.config.gpgpuWhitewaterLife === 0.6 && churn?.config.gpgpuWhitewaterSize === 1.4
  && churn?.config.gpgpuFlipMode === '2d' && churn?.config.gpgpuWhitewaterGroupsEnabled === false);
const groupsOn = PRESETS.filter((p) => p.config.gpgpuWhitewaterGroupsEnabled === true).map((p) => p.id);
check('三集団を有効にするのは新規4件だけ',
  canon([...groupsOn].sort()) === canon([...NEW_IDS].sort()));

console.log(`whitewater-groups-presets-489: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
