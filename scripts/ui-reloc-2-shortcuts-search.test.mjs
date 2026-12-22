// UI-RELOC-2 (2026-12-20) dedicated test: two unlike halves.
//  A3: the Keyboard Shortcuts reference section moved from the Play
//      (Home) tab to the settings page's 環境 B9 pane.
//  A2: the Play tab's Parameter Search section was removed; the
//      settings page's single-index search already covers every
//      catalog entry it reached, so the reachable set must not shrink.
//
// A3 pins:
//  - the Play tab no longer renders the section and the Graph file no
//    longer defines it; the DeferredMount boundary is untouched;
//  - the moved component is the same static reference list (same
//    play.graph.* strings, same keys, no state, no writes);
//  - the settings page carries it as env group 'b9' with the declared
//    anchor env-keyboardShortcuts, reachable from the single index in
//    both languages, hidden under changed-only like any non-config row.
// A2 pins:
//  - the Play tab no longer renders the section, the Tools file no
//    longer defines it, and PLAY_SECTION_ENTRIES no longer declares it;
//  - the catalog itself and searchParameters (still used by the
//    CommandPalette) are untouched;
//  - EVERY PARAMETER_CATALOG entry is reachable through the settings
//    single-index search (by key or by label) — the integration loses
//    no reachable item.
//
// Run: node scripts/ui-reloc-2-shortcuts-search.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-2-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const playGraph = read('components/controlPanelPlayTabGraph.tsx');
const playTools = read('components/controlPanelPlayTabTools.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const moved = read('components/controlPanelSettingsKeyboardShortcuts.tsx');
const palette = read('components/CommandPalette.tsx');

// ================= A3: Keyboard Shortcuts relocation =================
check('A3 play tab no longer renders KeyboardShortcutsSection',
  !playTab.includes('<KeyboardShortcutsSection'));
check('A3 graph file no longer defines the section',
  !playGraph.includes('KeyboardShortcutsSection') && !playGraph.includes('play.graph.shortcutsTitle'));
check('A3 play tab keeps Stage and CleanOutput ahead of DeferredMount',
  playTab.indexOf('<StageSection') >= 0
  && playTab.indexOf('<StageSection') < playTab.indexOf('<DeferredMount>')
  && playTab.indexOf('<CleanOutputSection') < playTab.indexOf('<DeferredMount>'));

check('A3 moved component exports KeyboardShortcutsSection',
  moved.includes('export const KeyboardShortcutsSection'));
for (const id of ['play.graph.shortcutsTitle', 'play.graph.shortcutPlayPause', 'play.graph.shortcutPrevNext',
  'play.graph.shortcutFullscreen', 'play.graph.shortcutSheet', 'play.graph.shortcutNote']) {
  check(`A3 moved component keeps string ${id}`, moved.includes(`t('${id}')`));
}
for (const glyph of ['Space', '[', ']', 'F', 'B']) {
  check(`A3 moved component keeps key glyph ${glyph}`, moved.includes(`>${glyph}<`));
}
check('A3 moved component stays a stateless reference list (no state, no writes)',
  !moved.includes('useState') && !moved.includes('updateConfig') && !moved.includes('onJumpToTab'));

check('A3 settings page imports the moved component',
  settingsPage.includes("from './controlPanelSettingsKeyboardShortcuts'"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b8CaseAt = settingsPage.indexOf("case 'b8':", renderStart);
const b9CaseAt = settingsPage.indexOf("case 'b9':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("A3 settings page has a 'b9' env case between 'b8' and 'b5'",
  b8CaseAt >= 0 && b9CaseAt > b8CaseAt && b9CaseAt < b5CaseAt);
const b9Block = b9CaseAt >= 0 ? settingsPage.slice(b9CaseAt, b5CaseAt) : '';
check('A3 b9 case renders the shortcuts anchor', b9Block.includes('data-settings-anchor="env-keyboardShortcuts"'));
check('A3 b9 case renders KeyboardShortcutsSection', b9Block.includes('<KeyboardShortcutsSection'));
check("A3 nav lists 'b9' right after 'b8'",
  // UI-RELOC-3 (2026-12-20): 'b10' now sits between 'b9' and 'b5'.
  // UI-RELOC-6 (2026-12-21): 'b13' now sits between 'b12' and 'b5'.
  /ENV_GROUP_IDS[^;]*'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));
check('A3 settings page summary and title wire b9 strings',
  settingsPage.includes("t('settings.b9Summary')") && settingsPage.includes("b9: 'settings.b9Title'"));

// ================= A2: Parameter Search integration ==================
check('A2 play tab no longer renders ParameterSearchSection',
  !playTab.includes('ParameterSearchSection'));
check('A2 tools file no longer defines the section or its strings',
  !playTools.includes('ParameterSearchSection') && !playTools.includes('parameterSearch'));
check('A2 command palette still uses searchParameters (library untouched)',
  palette.includes('searchParameters'));

// ---- Index: declarations + full-catalog reachability -----------------
await build({
  stdin: {
    contents: `
      export { searchSettingsIndex } from './lib/settingsIndex.ts';
      export { ENV_ROWS, PLAY_SECTION_ENTRIES } from './lib/settingsDeclarations.ts';
      export { PARAMETER_CATALOG, searchParameters } from './lib/parameterCatalog.ts';
      export { setUiLanguageNow } from './lib/i18n.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-keyboardShortcuts');
check('A3 ENV_ROWS declares env-keyboardShortcuts as a non-config b9 row',
  !!row && row.group === 'b9' && row.configKey === null && row.labelId === 'play.graph.shortcutsTitle',
  row ? JSON.stringify(row) : 'missing');

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const q of ['ショートカット', 'Keyboard Shortcuts', 'keyboard']) {
    const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === 'env-keyboardShortcuts');
    check(`A3 [${lang}] "${q}" -> env-keyboardShortcuts page row`, !!hit && hit.pageTab === 'env');
  }
}
M.setUiLanguageNow('ja');
check('A3 changed-only hides the non-config shortcuts row',
  !M.searchSettingsIndex('ショートカット', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-keyboardShortcuts'));

check('A2 PLAY_SECTION_ENTRIES no longer declares Parameter Search',
  !M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Parameter Search' || e.titleId === 'play.tools.parameterSearchTitle'));
check('A2 searchParameters keeps its standing contract (empty query -> no results)',
  M.searchParameters('', 100000).length === 0,
  `${M.searchParameters('', 100000).length}`);
const missedByOwnSearch = M.PARAMETER_CATALOG
  .filter((entry) => !M.searchParameters(String(entry.key), 100000).some((r) => r.key === entry.key))
  .map((entry) => String(entry.key));
check('A2 every catalog entry is still findable by its own key via searchParameters (the removed section’s engine)',
  missedByOwnSearch.length === 0, `missed=${missedByOwnSearch.slice(0, 10).join(',')}`);

const hitFor = (results, key) => results.some((r) =>
  (r.kind === 'reveal-catalog' && r.entry && r.entry.key === key)
  || (r.kind === 'reveal-key' && r.key === key)
  || (r.kind === 'page-row' && (r.anchor === `row-${key}` || r.anchor === `env-${key}`)));
for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  const unreachable = [];
  for (const entry of M.PARAMETER_CATALOG) {
    const byKey = M.searchSettingsIndex(String(entry.key), 2000);
    if (hitFor(byKey, entry.key)) continue;
    const byLabel = entry.label ? M.searchSettingsIndex(String(entry.label), 2000) : [];
    if (hitFor(byLabel, entry.key)) continue;
    unreachable.push(String(entry.key));
  }
  check(`A2 [${lang}] every PARAMETER_CATALOG entry (${M.PARAMETER_CATALOG.length}) is reachable via the settings search`,
    unreachable.length === 0, `unreachable=${unreachable.slice(0, 10).join(',')}${unreachable.length > 10 ? ` …(${unreachable.length})` : ''}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
