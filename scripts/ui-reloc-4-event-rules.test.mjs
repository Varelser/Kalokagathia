// UI-RELOC-4 (2026-12-20) dedicated test: the Event Rules section
// (condition -> action rule editor; rules persist to localStorage under
// their own storage key, read by the drawing-side evaluators) moved
// from the Play (Home) tab to the settings page's 環境 B11 pane.
//
// Pins:
//  - the Play tab no longer renders or imports EventRulesSection; the
//    DeferredMount boundary is untouched (Event Rules sat inside it);
//  - the section component file itself is unchanged: same storage
//    round-trip (loadEventRules / saveEventRules), same validation and
//    condition compilation, same isPublicLibrary disabling of the add
//    button and the public-locked note;
//  - the settings page carries it as env group 'b11' with the declared
//    anchor env-eventRules, passing isPublicLibrary through (the only
//    prop the section takes);
//  - PLAY_SECTION_ENTRIES no longer declares Event Rules (the panel-side
//    reveal entry is gone) and the single index reaches env-eventRules
//    as a page row in both languages, hidden under changed-only like
//    any non-config row.
//
// Run: node scripts/ui-reloc-4-event-rules.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-4-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const eventRules = read('components/controlPanelEventRules.tsx');

// ================= Play side: section removed =================
check('play tab no longer renders EventRulesSection',
  !playTab.includes('<EventRulesSection'));
check('play tab no longer imports EventRulesSection',
  !playTab.includes("from './controlPanelEventRules'"));
check('play tab keeps Stage and CleanOutput ahead of DeferredMount',
  playTab.indexOf('<StageSection') >= 0
  && playTab.indexOf('<StageSection') < playTab.indexOf('<DeferredMount>')
  && playTab.indexOf('<CleanOutputSection') < playTab.indexOf('<DeferredMount>'));
check('play tab keeps the neighbouring sections (Live Bridge stays; Modulation moved in UI-RELOC-10)',
  playTab.includes('<Ki11BridgeSection') && !playTab.includes('<ModulationSection'));

// ================= Section component: unchanged surface =================
check('event rules section still exports EventRulesSection',
  eventRules.includes('export const EventRulesSection'));
for (const fn of ['loadEventRules', 'saveEventRules', 'createEventRule', 'validateEventRule', 'compileExpression']) {
  check(`event rules section still uses ${fn}`, eventRules.includes(fn));
}
check('event rules section keeps its heading and description',
  eventRules.includes("t('event.heading')") && eventRules.includes("t('event.description'"));
check('event rules section keeps the add-rule isPublicLibrary disabling',
  eventRules.includes('disabled={isPublicLibrary || rules.length >= EVENT_RULES_MAX_RULES}'));
check('event rules section keeps the public-locked note',
  eventRules.includes("t('event.publicLocked')"));

// ================= Settings page: B11 pane =================
check('settings page imports EventRulesSection from the section file',
  settingsPage.includes("import { EventRulesSection } from './controlPanelEventRules';"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b10CaseAt = settingsPage.indexOf("case 'b10':", renderStart);
const b11CaseAt = settingsPage.indexOf("case 'b11':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("settings page has a 'b11' env case between 'b10' and 'b5'",
  b10CaseAt >= 0 && b11CaseAt > b10CaseAt && b11CaseAt < b5CaseAt);
const b11Block = b11CaseAt >= 0 ? settingsPage.slice(b11CaseAt, b5CaseAt) : '';
check('b11 case renders the eventRules anchor', b11Block.includes('data-settings-anchor="env-eventRules"'));
check('b11 case renders EventRulesSection', b11Block.includes('<EventRulesSection'));
check('b11 case passes isPublicLibrary through',
  b11Block.includes('isPublicLibrary={isPublicLibrary}'));
check("nav lists 'b11' between 'b10' and 'b5'",
  /ENV_GROUP_IDS[^;]*'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));
check('settings page summary and title wire b11 strings',
  settingsPage.includes("t('settings.b11Summary')") && settingsPage.includes("b11: 'settings.b11Title'"));

// ================= Index: declarations + reachability =================
await build({
  stdin: {
    contents: `
      export { searchSettingsIndex } from './lib/settingsIndex.ts';
      export { ENV_ROWS, PLAY_SECTION_ENTRIES } from './lib/settingsDeclarations.ts';
      export { setUiLanguageNow } from './lib/i18n.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-eventRules');
check('ENV_ROWS declares env-eventRules as a non-config b11 row',
  !!row && row.group === 'b11' && row.configKey === null && row.labelId === 'event.heading',
  row ? JSON.stringify(row) : 'missing');
check('PLAY_SECTION_ENTRIES no longer declares Event Rules',
  !M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Event Rules' || e.titleId === 'event.heading'));

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const q of ['イベントルール', 'Event Rules', 'event rules', 'ルール']) {
    const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === 'env-eventRules');
    check(`[${lang}] "${q}" -> env-eventRules page row`, !!hit && hit.pageTab === 'env');
  }
  const stale = M.searchSettingsIndex('イベントルール').find((r) => r.kind === 'reveal-section' && r.label === 'Event Rules');
  check(`[${lang}] no stale panel reveal-section for Event Rules`, !stale);
}
M.setUiLanguageNow('ja');
check('changed-only hides the non-config event rules row',
  !M.searchSettingsIndex('イベントルール', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-eventRules'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
