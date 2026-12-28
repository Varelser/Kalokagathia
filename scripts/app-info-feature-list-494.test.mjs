#!/usr/bin/env node
// app-info-feature-list-494.test.mjs — #494
// 機能一覧（「アップデートと機能」節への機能一覧の追加）
//
// 目的: brief の完了条件を固定する。
// - 生成形: 一覧は実物の登録データ（プリセットの棚のタグ導出・
//   ソルバーファミリー／描画モード／演算子／パラメータの各登録物）
//   から生成され、製品内に手で保つ固定の一覧表・手で数えた数字が
//   無い（生成モジュールと表示コンポーネントが登録名のリテラルを
//   持たないことを静的に固定する）
// - 追随: 登録データ側を変えると一覧が追随する（合成ソースで固定）
// - 実データ: 実際の登録物から生成した一覧が、各登録物の導出と
//   完全一致し、全グループが空でない
// - 置き場: 設定ページの b18 ブロック（env-appUpdates アンカーの節）
//   に機能一覧コンポーネントが #493 の節コンポーネントと並ぶ。
//   #493 のデータと表示には触っていない
//
// Run: node scripts/app-info-feature-list-494.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`); }
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const sameArray = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const uniqueInOrder = (names) => [...new Set(names)];

// ---- 追随: 合成ソースで生成形を固定 ----------------------------------
const F = await load('lib/appFeatureList.ts');
const T = await load('lib/presetTags.ts');

const synthPreset = (config) => ({ id: 'synth', name: 'synth', config });
const synthSources = {
  presets: [synthPreset({ gpgpuSphEnabled: true }), synthPreset({ gpgpuBoidsEnabled: true })],
  solverFamilies: [{ id: 'a', label: 'Family A', constraintKinds: [], summary: '' }],
  renderModes: [{ id: 'm1', label: 'Mode One', category: 'particles', support: 'stable', description: '', activeWhen: () => false }],
  operatorRecipes: [{ id: 'r1', label: 'Recipe One' }, { id: 'r2', label: 'Recipe One' }],
  parameters: [{ key: 'k1', label: 'Param One', tab: 'global', min: 0, max: 1, step: 0.1 }],
};
const synth = F.buildAppFeatureList(synthSources);
const byId = Object.fromEntries(synth.map((g) => [g.id, g]));
check('グループは5種類ある', synth.length === 5, `${synth.length}`);
check('全グループに見出しの日英がある',
  synth.every((g) => g.title.ja.length > 0 && g.title.en.length > 0));
check('表現の種類はタグ導出と一致する',
  sameArray(byId.expression.items, T.getPresetTagCounts(synthSources.presets).map((e) => e.tag)),
  JSON.stringify(byId.expression.items));
check('物理の方式は登録ラベルの導出と一致する',
  sameArray(byId.simulation.items, ['Family A']));
check('描画の方式は登録ラベルの導出と一致する',
  sameArray(byId.rendering.items, ['Mode One']));
check('演算子は登録ラベルの導出と一致し重複が除かれる',
  sameArray(byId.operators.items, ['Recipe One']));
check('調整できる項目は登録ラベルの導出と一致する',
  sameArray(byId.parameters.items, ['Param One']));

// 登録データを変えると一覧が追随する
const grown = F.buildAppFeatureList({
  ...synthSources,
  presets: [...synthSources.presets, synthPreset({ gpgpuCurlEnabled: true })],
  operatorRecipes: [...synthSources.operatorRecipes, { id: 'r3', label: 'Recipe Two' }],
});
const grownById = Object.fromEntries(grown.map((g) => [g.id, g]));
check('プリセットを足すと表現の種類が追随する',
  grownById.expression.items.includes('Curl') && !byId.expression.items.includes('Curl'));
check('演算子を足すと演算子の一覧が追随する',
  sameArray(grownById.operators.items, ['Recipe One', 'Recipe Two']));

// ---- 実データ: 実際の登録物からの生成が導出と完全一致する ------------
const SL = await load('lib/starterLibrary.ts');
const SF = await load('lib/solverFamilyRegistry.ts');
const RM = await load('lib/renderModeRegistry.ts');
const OM = await load('lib/operatorMatrix.ts');
const PC = await load('lib/parameterCatalog.ts');
const presets = SL.STARTER_PRESET_LIBRARY.presets;
const actual = F.buildAppFeatureListFromRegistries(presets);
const actualById = Object.fromEntries(actual.map((g) => [g.id, g]));
check('実データでもグループは5種類ある', actual.length === 5, `${actual.length}`);
check('実データで全グループが空でない', actual.every((g) => g.items.length > 0),
  JSON.stringify(actual.map((g) => [g.id, g.items.length])));
check('表現の種類は全プリセットのタグ導出と完全一致する',
  sameArray(actualById.expression.items, T.getPresetTagCounts(presets).map((e) => e.tag)));
check('物理の方式はソルバーファミリー登録と完全一致する',
  sameArray(actualById.simulation.items, uniqueInOrder(SF.SOLVER_FAMILIES.map((f) => f.label))));
check('描画の方式は描画モード登録と完全一致する',
  sameArray(actualById.rendering.items, uniqueInOrder(RM.RENDER_MODE_REGISTRY.map((m) => m.label))));
check('演算子は演算子レシピ登録と完全一致する',
  sameArray(actualById.operators.items, uniqueInOrder(OM.OPERATOR_RECIPE_LIBRARY.map((r) => r.label))));
check('調整できる項目はパラメータカタログ登録と完全一致する',
  sameArray(actualById.parameters.items, uniqueInOrder(PC.PARAMETER_CATALOG.map((e) => e.label))));

// ---- 固定表が製品内に無いこと（静的） --------------------------------
const featureModule = read('lib/appFeatureList.ts');
const featureComponent = read('components/controlPanelSettingsFeatureList.tsx');
const SAMPLE_NAMES = ['Vellum Mesh (cloth)', 'Metaball Surface', 'Fluid Capillary Ledger', 'Alignment', 'Reaction'];
for (const name of SAMPLE_NAMES) {
  check(`生成モジュールは登録名「${name}」のリテラルを持たない`, !featureModule.includes(name));
  check(`表示コンポーネントは登録名「${name}」のリテラルを持たない`, !featureComponent.includes(name));
}

// ---- 置き場と配線 ------------------------------------------------------
const page = read('components/controlPanelSettingsPage.tsx');
const renderStart = page.indexOf('const renderEnvGroup');
const b18CaseAt = page.indexOf("case 'b18':", renderStart);
const b18Block = b18CaseAt >= 0 ? page.slice(b18CaseAt, page.indexOf('default:', b18CaseAt)) : '';
check('b18 のブロックに機能一覧コンポーネントが並ぶ', b18Block.includes('<AppFeatureListSection'));
check('b18 のブロックに #493 の節コンポーネントが従来どおりある', b18Block.includes('<AppUpdatesSection'));
check('設定ページが機能一覧コンポーネントを取り込んでいる',
  page.includes("from './controlPanelSettingsFeatureList'"));
check('表示コンポーネントは生成モジュールから一覧を読む',
  featureComponent.includes("from '../lib/appFeatureList'") && featureComponent.includes('buildAppFeatureListFromRegistries'));

console.log(`app-info-feature-list-494: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
