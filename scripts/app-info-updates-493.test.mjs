#!/usr/bin/env node
// app-info-updates-493.test.mjs — #493
// アップデート内容（「アップデートと機能」節の新設）
//
// 目的: brief §2 の完了条件を固定する。
// - 節の存在: 設定ページの環境グループ 'b18' として通常の節の形で
//   現れる（ENV_GROUP_IDS／ENV_GROUP_TITLE／renderEnvGroup の
//   case 'b18' に env-appUpdates アンカーと節コンポーネント）
// - データ形: エントリは lib/appUpdateNotes のデータにあり、
//   表示コンポーネントはデータを読むだけ（版番号リテラルを
//   表示側に持たない）
// - 初回エントリ: 現行版（package.json の version）のエントリが
//   先頭にあり、版の新しい順に並ぶ。文言は利用者の言葉で、
//   単位番号・内部の台帳用語・内部の数字が出ていない
// - 宣言: ENV_ROWS に env-appUpdates（group 'b18'、非 config）が
//   ちょうど1行あり、見出し文字列は利用者の言葉どおり
//
// Run: node scripts/app-info-updates-493.test.mjs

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

// ---- エントリのデータ ------------------------------------------------
const N = await load('lib/appUpdateNotes.ts');
const entries = N.APP_UPDATE_ENTRIES;
check('エントリは1件以上ある', Array.isArray(entries) && entries.length >= 1, `${entries?.length}`);

const semver = (v) => v.split('.').map((n) => Number(n));
const cmpDesc = (a, b) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i += 1) { if (x[i] !== y[i]) return y[i] - x[i]; }
  return 0;
};
check('版は重複しない', new Set(entries.map((e) => e.version)).size === entries.length);
check('版の新しい順に並んでいる',
  entries.every((e, i) => i === 0 || cmpDesc(entries[i - 1].version, e.version) < 0));
for (const e of entries) {
  check(`${e.version}: 版の形が x.y.z`, /^\d+\.\d+\.\d+$/.test(e.version), e.version);
  check(`${e.version}: 日付の形が YYYY-MM-DD`, /^\d{4}-\d{2}-\d{2}$/.test(e.date), e.date);
  check(`${e.version}: 項目が1つ以上ある`, Array.isArray(e.items) && e.items.length >= 1);
  for (const item of e.items) {
    check(`${e.version}: 項目に日英両方の文がある`,
      typeof item.ja === 'string' && item.ja.length > 0 && typeof item.en === 'string' && item.en.length > 0);
  }
}
const pkg = JSON.parse(read('package.json'));
check('先頭エントリは現行版（package.json の version）', entries[0].version === pkg.version,
  `head=${entries[0].version} pkg=${pkg.version}`);

// 文言に内部用語・内部の数字が出ていないこと（利用者の言葉だけ）
const FORBIDDEN = [/#\d/, /\bU\d+-\d+/, /brief/i, /台帳/, /着地/, /マニフェスト/, /ゲート/, /司令塔/, /統合担当/, /定義担当/];
for (const e of entries) {
  const text = e.items.map((i) => `${i.ja}\n${i.en}`).join('\n');
  for (const pat of FORBIDDEN) {
    check(`${e.version}: 内部用語 ${pat} が文言に出ていない`, !pat.test(text));
  }
}

// ---- 宣言と見出し ----------------------------------------------------
const D = await load('lib/settingsDeclarations.ts');
const rows = D.ENV_ROWS.filter((r) => r.anchor === 'env-appUpdates');
check('ENV_ROWS に env-appUpdates がちょうど1行ある', rows.length === 1, `${rows.length}`);
check('env-appUpdates は group b18・非 config・見出しは settings.b18Title',
  rows.length === 1 && rows[0].group === 'b18' && rows[0].configKey === null && rows[0].labelId === 'settings.b18Title');

const S = await load('lib/uiStrings.ts');
check('見出しは利用者の言葉「アップデートと機能」',
  S.UI_STRINGS['settings.b18Title']?.ja === 'アップデートと機能' && S.UI_STRINGS['settings.b18Title']?.en === 'Updates & Features');
check('settings.b18Summary が日英ともある',
  (S.UI_STRINGS['settings.b18Summary']?.ja ?? '').length > 0 && (S.UI_STRINGS['settings.b18Summary']?.en ?? '').length > 0);

// ---- 設定ページへの配線（実文） --------------------------------------
const page = read('components/controlPanelSettingsPage.tsx');
check("ENV_GROUP_IDS に 'b18' がある", /ENV_GROUP_IDS[^;]*'b18'/.test(page));
check("ENV_GROUP_TITLE に b18 → 'settings.b18Title' がある",
  /b18:\s*'settings\.b18Title'/.test(page));
const renderStart = page.indexOf('const renderEnvGroup');
const b18CaseAt = page.indexOf("case 'b18':", renderStart);
check("renderEnvGroup に case 'b18' がある", b18CaseAt >= 0);
const b18Block = b18CaseAt >= 0 ? page.slice(b18CaseAt, page.indexOf('default:', b18CaseAt)) : '';
check('b18 のブロックに env-appUpdates アンカーがある', b18Block.includes('data-settings-anchor="env-appUpdates"'));
check('b18 のブロックが節コンポーネントを描く', b18Block.includes('<AppUpdatesSection'));
check('設定ページが節コンポーネントを取り込んでいる',
  page.includes("from './controlPanelSettingsAppUpdates'"));

// ---- 表示はデータを読むだけ ------------------------------------------
const section = read('components/controlPanelSettingsAppUpdates.tsx');
check('節コンポーネントは APP_UPDATE_ENTRIES を読む',
  section.includes("from '../lib/appUpdateNotes'") && section.includes('APP_UPDATE_ENTRIES'));
check('節コンポーネントは版番号リテラルを持たない（データは lib 側だけ）',
  !/\d+\.\d+\.\d+/.test(section));

console.log(`app-info-updates-493: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
