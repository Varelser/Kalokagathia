// R2-SETTINGS-INDEX high findings 1-1 / 2-1 / 4-1 dedicated test.
//
// 1-1: the settings page's own 環境-tab rows that are not config keys
//      (S1 8 groups, S2 video 3, B4 perf presets, B6 user parameters)
//      were not in the search index. They are now declared once in
//      lib/settingsDeclarations ENV_ROWS; the page renders its
//      data-settings-anchor from the same ids. This test fails when a
//      rendered env anchor is undeclared, a declared one is not
//      rendered, or a row sits in a different group than declared.
// 2-1: the 7 config-key rows were reachable only by English key name;
//      they now match the ja/en label and aliases, and the result
//      title is the localized label.
// 4-1: panel sections without a config key get entries from
//      PLAY_SECTION_ENTRIES; each titleId must be rendered by the
//      declared component file and the reveal label must be a prefix
//      of the visible heading in both languages (the panel's reveal
//      pass matches by exact / startsWith).
//
// Run: node scripts/settings-index-declarations.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.settings-index-decl-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { searchSettingsIndex, ENV_NATIVE_KEYS } from './lib/settingsIndex.ts';
      export { ENV_ROWS, PLAY_SECTION_ENTRIES } from './lib/settingsDeclarations.ts';
      export { translate, setUiLanguageNow } from './lib/i18n.ts';
      export { UI_STRINGS } from './lib/uiStrings.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const page = readFileSync(join(ROOT, 'components/controlPanelSettingsPage.tsx'), 'utf8');
const ext = readFileSync(join(ROOT, 'components/controlPanelSettingsExtensions.tsx'), 'utf8');

// ---- 1-1 static: rendered anchors <=> declared rows -------------------
const anchorRe = /data-settings-anchor="(env-[^"]+)"/g;
const rendered = new Map(); // anchor -> source label
for (const m of page.matchAll(anchorRe)) rendered.set(m[1], 'page');
for (const m of ext.matchAll(anchorRe)) rendered.set(m[1], 'ext');
const declared = new Set(M.ENV_ROWS.map((r) => r.anchor));
check('(1-1) every rendered env anchor is declared',
  [...rendered.keys()].every((a) => declared.has(a)),
  `undeclared=${[...rendered.keys()].filter((a) => !declared.has(a)).join(',')}`);
check('(1-1) every declared env row is rendered',
  [...declared].every((a) => rendered.has(a)),
  `unrendered=${[...declared].filter((a) => !rendered.has(a)).join(',')}`);
check('(1-1) declared anchors are unique', declared.size === M.ENV_ROWS.length);

// group placement: anchor must sit in its declared `case 'sN':` block
const renderStart = page.indexOf('const renderEnvGroup');
const caseAt = (id) => page.indexOf(`case '${id}':`, renderStart);
const bounds = ['s1', 's2', 's3', 'b4', 'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5', 'b6', 'b18'].map((id) => [id, caseAt(id)]); // 'b18' added by #493 (2026-12-23): the renderEnvGroup case order gains 'b18' between 'b6' and default (B7)
const defaultAt = page.indexOf('default:', bounds[bounds.length - 1][1]);
bounds.push(['b7', defaultAt]);
const groupOfPos = (pos) => {
  let g = null;
  for (const [id, at] of bounds) if (at >= 0 && pos > at) g = id;
  return g;
};
for (const row of M.ENV_ROWS) {
  if (row.group === 'b7') continue; // rendered in SettingsExtensionsSection
  const pos = page.indexOf(`data-settings-anchor="${row.anchor}"`);
  check(`(1-1) ${row.anchor} sits in group ${row.group}`,
    pos > renderStart && groupOfPos(pos) === row.group, `found in ${groupOfPos(pos)}`);
}

// ---- 1-1 / 2-1 dynamic ------------------------------------------------
const NON_CONFIG = M.ENV_ROWS.filter((r) => !r.configKey);
check('(1-1) 26 non-config env rows are declared (S1 9 + S2 video 3 + S2 stream 1 + B4 1 + B6 1 + B8 1 + B9 1 + B10 1 + B11 1 + B12 1 + B13 1 + B14 1 + B15 1 + B16 1 + B17 1 + B18 1; B8 added by UI-RELOC-1, B9 by UI-RELOC-2, B10 by UI-RELOC-3, B11 by UI-RELOC-4, B12 by UI-RELOC-5, B13 by UI-RELOC-6, B14 by UI-RELOC-7, B15 by UI-RELOC-8, B16 by UI-RELOC-9, B17 by UI-RELOC-10, 2026-12-22; S1 9th row env-homeField added by #482 H-1, 2026-12-23; B18 added by #493, 2026-12-23)',
  NON_CONFIG.length === 26, `count=${NON_CONFIG.length}`);
const ANCHOR_QUERIES = {
  'env-deckMode': ['表示モード', 'Display mode'],
  'env-edgePins': ['辺のピン留め', 'Edge pinning'],
  'env-sheetHeight': ['シートの高さ', 'Sheet height'],
  'env-font': ['フォント', 'Font'],
  'env-monochrome': ['白黒', 'Monochrome'],
  'env-language': ['言語', 'Language'],
  'env-density': ['密度', 'density'],
  'env-homeField': ['Home フィールド', 'Home field'],
  'env-workspaces': ['ワークスペース', '作業環境の保存'],
  'env-videoFps': ['動画 fps', 'Video fps'],
  'env-videoDuration': ['動画の長さ', 'Video length'],
  'env-videoTarget': ['動画の対象', 'Video target'],
  'env-perfPresets': ['パフォーマンスプリセット', 'Performance presets'],
  'env-userParameters': ['ユーザーパラメータ', 'User parameter'],
  'env-gpuDiagnostics': ['GPU診断', 'GPU Diagnostics'],
  'env-keyboardShortcuts': ['ショートカット', 'Keyboard Shortcuts'],
  'env-designer': ['ブロック構成', 'Block Composition'],
  'env-eventRules': ['イベントルール', 'Event Rules'],
  'env-dataSource': ['データ発生源', 'Data Source'],
  'env-texturePack': ['質感パック', 'Texture Pack'],
  'env-pointCache': ['ポイントキャッシュ', 'Point Cache'],
  'env-liveBridge': ['ライブ橋', 'Live Bridge'],
  'env-stateCacheExport': ['状態キャッシュ', 'State Cache'],
  'env-modulation': ['モジュレーション', 'Modulation'],
  'env-appUpdates': ['アップデート', 'Updates'],
};

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const [anchor, queries] of Object.entries(ANCHOR_QUERIES)) {
    for (const q of queries) {
      const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === anchor);
      check(`(1-1) [${lang}] "${q}" -> ${anchor}`, !!hit && hit.pageTab === 'env');
    }
  }
}

// ---- 2-1: config-key rows reachable by ja/en label, titled by label --
const KEY_QUERIES = [
  ['exportScale', '書き出し倍率', 'Export scale'],
  ['exportTransparent', '透過', 'transparency'],
  ['gpgpuDeterministicMode', '決定性モード', 'Deterministic mode'],
  ['gpgpuDeterministicFps', '決定性の固定', 'fixed fps'],
  ['deterministicBackgroundMode', '決定性背景', 'Deterministic background'],
  ['renderQuality', '描画品質', 'Render quality'],
  ['gpgpuExtensionsEnabled', '拡張', 'Extensions'],
];
for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const [key, ja, en] of KEY_QUERIES) {
    for (const q of [ja, en]) {
      const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === `env-${key}`);
      check(`(2-1) [${lang}] "${q}" -> env-${key}`, !!hit);
      if (hit) check(`(2-1) [${lang}] title of env-${key} is the label, not the key`, hit.title !== key && hit.title.length > 0, `title=${hit.title}`);
    }
    // English key name still works
    check(`(2-1) [${lang}] key name "${key}" still hits`,
      M.searchSettingsIndex(key).some((r) => r.kind === 'page-row' && r.anchor === `env-${key}`));
  }
}
M.setUiLanguageNow('ja');
// BP-1 (b) (CC-3 R2): the anchor env-gpgpuExtensionsEnabled is shared by the
// master row and the 4 extension operation rows (CC-3 R2), so the count is
// taken by line identity (result id) instead of by anchor — the master row
// itself must still yield exactly one result.
check('(2-1) extensions master row yields exactly one result (line identity)',
  M.searchSettingsIndex('拡張').filter((r) => r.id === 'env:gpgpuExtensionsEnabled').length === 1);

// changed-only: config rows filtered by key, non-config rows hidden
const onlyScale = M.searchSettingsIndex('書き出し', 40, new Set(['exportScale']));
check('(1-1) changed-only keeps changed config row, hides non-config rows',
  onlyScale.some((r) => r.anchor === 'env-exportScale') && !onlyScale.some((r) => r.anchor === 'env-videoFps'));

// ---- 4-1: section entries ---------------------------------------------
const compSrc = new Map();
const comp = (f) => compSrc.get(f) ?? (compSrc.set(f, readFileSync(join(ROOT, 'components', f), 'utf8')), compSrc.get(f));
check('(4-1) 18 play-section entries declared (Parameter Search removed by UI-RELOC-2: covered by the settings search; Designer removed by UI-RELOC-3, 2026-12-20: moved to the settings page env B10 pane; Event Rules removed by UI-RELOC-4, 2026-12-20: moved to the settings page env B11 pane; Data Source removed by UI-RELOC-5, 2026-12-20: moved to the settings page env B12 pane; Texture Pack removed by UI-RELOC-6, 2026-12-21: moved to the settings page env B13 pane; Point Cache removed by UI-RELOC-7, 2026-12-21: moved to the settings page env B14 pane)', M.PLAY_SECTION_ENTRIES.length === 18, `count=${M.PLAY_SECTION_ENTRIES.length}`);
check('(4-1) section labels are unique',
  new Set(M.PLAY_SECTION_ENTRIES.map((e) => e.label)).size === M.PLAY_SECTION_ENTRIES.length);
for (const e of M.PLAY_SECTION_ENTRIES) {
  check(`(4-1) ${e.label}: heading id is rendered by ${e.component}`,
    comp(e.component).includes(`'${e.titleId}'`));
  for (const lang of ['ja', 'en']) {
    const heading = M.translate(lang, e.titleId).trim().toLowerCase();
    check(`(4-1) ${e.label}: reveal label is a prefix of the [${lang}] heading`,
      heading.startsWith(e.label.toLowerCase()), `heading=${heading}`);
  }
  for (const lang of ['ja', 'en']) {
    M.setUiLanguageNow(lang);
    for (const q of [e.label, M.translate(lang, e.titleId)]) {
      const hit = M.searchSettingsIndex(q, 200).find((r) => r.kind === 'reveal-section' && r.label === e.label);
      check(`(4-1) [${lang}] "${q}" -> section ${e.label}`, !!hit && hit.tab === 'play');
    }
  }
}
M.setUiLanguageNow('ja');
for (const [label, q] of [['Curves', 'ドープシート'], ['MIDI Control', 'midi'], ['OSC Control', 'osc'], ['Named Groups', '表示ルール'], ['PBR Lights', 'pbr lights']]) {
  check(`(4-1) pre-existing section "${label}" still searchable ("${q}")`,
    M.searchSettingsIndex(q, 200).some((r) => r.kind === 'reveal-section' && r.label === label));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
