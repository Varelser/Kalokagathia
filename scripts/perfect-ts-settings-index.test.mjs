#!/usr/bin/env node
// perfect-ts-settings-index.test.mjs — 単位 #376
// PERFECT-TS-SETTINGSINDEX
//
// 対象: lib/settingsIndex.ts（設定ページの索引と検索）の
// テスト強化。変異実測（2026-12-15）で生き残った19件を対象に、
// タブ・行の絞り込み・検索を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-settings-index.test.mjs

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

const M = await load('lib/settingsIndex.ts');

// ---- タブと表示名 ---------------------------------------------------------------------
check('タブラベル', JSON.stringify(M.SETTINGS_PAGE_TABS.map((t) => t.label))
  === JSON.stringify(['環境', '共通', 'Layer 1', 'Layer 2', 'Layer 3', '音']));
check('ソルバー名 英語', M.solverDisplayName(M.SOLVER_ENTRIES[0], 'en') === 'Liquid');
check('ソルバー名 日本語', M.solverDisplayName(M.SOLVER_ENTRIES[0], 'ja') === '液体 Liquid');

// ---- 行の絞り込み -----------------------------------------------------------------------
check('ソルバー行は global かつ接頭辞一致', (() => {
  const rows = M.solverCatalogRows('gpgpuLiquid');
  return rows.length === 8 && rows.every((e) => e.tab === 'global' && String(e.key).startsWith('gpgpuLiquid'));
})());
check('ページ行 layer1', (() => {
  const rows = M.pageRowsForTab('layer1');
  return rows.length === 8 && rows.every((e) => e.tab === 'layer1');
})());
check('目録行 global', M.catalogRowsForTab('global').length === 660 // 660 = 657 + 3 (U7-7 M stage 2 streaklet numeric keys, 2026-12-26); 657 = 643 + 14 (U7-7 B numeric keys, 2026-12-26); 643 = 635 + 8 (U4-5 numeric keys, 2026-12-22); 635 = 627 + 8 (#465 numeric keys, 2026-12-21)
  && M.catalogRowsForTab('global').every((e) => e.tab === 'global'));
check('アンカー layer1 主要行', (() => {
  const entry = M.pageRowsForTab('layer1')[0];
  const anchor = M.pageAnchorForCatalogEntry(entry);
  return anchor !== null && anchor.pageTab === 'layer1' && anchor.anchor === `row-${entry.key}`;
})());
check('アンカー global は null', M.pageAnchorForCatalogEntry(M.catalogRowsForTab('global')[0]) === null);

// ---- タブ推測 -----------------------------------------------------------------------------
check('guess layer2', M.guessPanelTab('layer2Foo') === 'layer2');
check('guess baseSize', M.guessPanelTab('baseSize') === 'layer1');
check('guess sphereRadius', M.guessPanelTab('sphereRadius') === 'layer1');
check('guess audio', M.guessPanelTab('audioFoo') === 'audio');
check('guess synth', M.guessPanelTab('synthFoo') === 'audio');
check('guess ambient', M.guessPanelTab('ambientFoo') === 'ambient');
check('guess 既定は global', M.guessPanelTab('gpgpuFoo') === 'global');

// ---- 検索 -----------------------------------------------------------------------------------
check('クエリ形 レイヤー1', JSON.stringify(M.settingsSearchQueryForms('レイヤー1')) === '["レイヤー1","Layer 1"]');
check('クエリ形 レイヤー0', JSON.stringify(M.settingsSearchQueryForms('レイヤー0')) === '["レイヤー0","Layer 0"]');
check('クエリ形 通常', JSON.stringify(M.settingsSearchQueryForms('abc')) === '["abc"]');
check('検索の既定上限は 40', M.searchSettingsIndex('gpgpu').length === 40);
check('検索 xpbd は日本語説明の英字に当たる', M.searchSettingsIndex('xpbd').some((r) => r.id === 'reveal:gpgpuStrandStretch'));
check('検索 extensions は拡張セクションに当たる', M.searchSettingsIndex('extensions').some((r) => r.id === 'env:gpgpuExtensionsEnabled'));

console.log(`perfect-ts-settings-index: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
