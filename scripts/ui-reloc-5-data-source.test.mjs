// UI-RELOC-5 (2026-12-20) dedicated test: the Data Source section
// (CSV / JSON text and file intake; registrations into the in-memory
// dataSource / dataTable / attrPointCloud / splat-columns stores;
// streamed-SOG intake; splat GLB export) moved from the Play (Home)
// tab to the settings page's 環境 B12 pane. The section was extracted
// from controlPanelPlayTabTools.tsx into its own file
// (controlPanelDataSourceSection.tsx) with its body byte-identical.
//
// Pins:
//  - the Play tab no longer renders or imports DataSourceSection and
//    the Tools file no longer defines it; the DeferredMount boundary
//    is untouched (Data Source sat inside it, between Source Editor
//    and Point Cache, which both stay);
//  - the extracted section file keeps the section's surface: same
//    heading strings, same store registrations and clears, same
//    splat load gate wiring, same config writes through
//    updateConfig, same isPublicLibrary disabling and public note;
//  - the Tools file kept getDataSourceUpdates while Texture Pack
//    still applied through it (UI-RELOC-6, 2026-12-21: Texture Pack
//    moved to its own file and the import went with it) while the
//    moved stores' imports are gone;
//  - the settings page carries the section as env group 'b12' with
//    the declared anchor env-dataSource, passing config /
//    updateConfig / isPublicLibrary through as the Play tab did;
//  - PLAY_SECTION_ENTRIES no longer declares Data Source (the
//    panel-side reveal entry is gone) and the single index reaches
//    env-dataSource as a page row in both languages, hidden under
//    changed-only like any non-config row.
//
// Run: node scripts/ui-reloc-5-data-source.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-5-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const tools = read('components/controlPanelPlayTabTools.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const section = read('components/controlPanelDataSourceSection.tsx');

// ================= Play side: section removed =================
check('play tab no longer renders DataSourceSection',
  !playTab.includes('<DataSourceSection'));
check('play tab no longer imports DataSourceSection',
  !playTab.includes('DataSourceSection,') && !playTab.includes('{ DataSourceSection }'));
check('tools file no longer defines DataSourceSection',
  !tools.includes('export const DataSourceSection'));
check('play tab keeps Stage and CleanOutput ahead of DeferredMount',
  playTab.indexOf('<StageSection') >= 0
  && playTab.indexOf('<StageSection') < playTab.indexOf('<DeferredMount>')
  && playTab.indexOf('<CleanOutputSection') < playTab.indexOf('<DeferredMount>'));
check('play tab keeps the neighbouring section (Source Editor stays; Point Cache moved out in UI-RELOC-7)',
  playTab.includes('<SourceEditorSection') && !playTab.includes('<PointCacheSection'));

// ================= Tools file: import clean-up =================
check('tools file no longer imports getDataSourceUpdates (Texture Pack, its last Tools-side user, moved out in UI-RELOC-6)',
  !tools.includes('getDataSourceUpdates'));
for (const gone of ['../lib/dataTable', '../lib/attrPointCloud', '../lib/attrPointCloudBin',
  '../lib/gpgpuSplatColumns', '../lib/gaussianSplatIngest', '../lib/gaussianSplatStream',
  '../lib/splatLoadGate']) {
  check(`tools file no longer imports ${gone}`, !tools.includes(`from '${gone}'`));
}

// ================= Section file: unchanged surface =================
check('section file exports DataSourceSection with the Play-tab props',
  section.includes('export const DataSourceSection')
  && section.includes('config: ParticleConfig')
  && section.includes("updateConfig: ControlPanelContentProps['updateConfig']")
  && section.includes('isPublicLibrary: boolean'));
check('section keeps its heading and description',
  section.includes("t('play.tools.dataSourceTitle')") && section.includes("t('play.tools.dataSourceDescription')"));
for (const fn of ['parseDataPoints', 'buildDataLumaMap', 'getDataSourceUpdates', 'parseDataTable',
  'setDataTable', 'parseAttrPointCloud', 'setAttrPointCloud', 'parseAttrPointCloudBin',
  'buildSplatColumns', 'setSplatColumns', 'parseGaussianSplatFileAsync', 'classifySplatSpzFailure',
  'startStreamedSplatSession', 'destroyStreamedSplatSession', 'splatLoadGate']) {
  check(`section still uses ${fn}`, section.includes(fn));
}
check('section keeps the store clears',
  section.includes('setDataTable(null)') && section.includes('setAttrPointCloud(null)')
  && section.includes('setSplatColumns(null)'));
check('section writes config only through the updateConfig alias',
  section.includes('const write = updateConfig as') && section.includes('write(key, value)'));
check('section keeps the apply button isPublicLibrary disabling',
  section.includes('disabled={!parsed || isPublicLibrary}'));
check('section keeps the public-build note',
  section.includes("t('play.tools.publicBuildUnavailable')"));

// ================= Settings page: B12 pane =================
check('settings page imports DataSourceSection from the section file',
  settingsPage.includes("import { DataSourceSection } from './controlPanelDataSourceSection';"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b11CaseAt = settingsPage.indexOf("case 'b11':", renderStart);
const b12CaseAt = settingsPage.indexOf("case 'b12':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("settings page has a 'b12' env case between 'b11' and 'b5'",
  b11CaseAt >= 0 && b12CaseAt > b11CaseAt && b12CaseAt < b5CaseAt);
const b12Block = b12CaseAt >= 0 ? settingsPage.slice(b12CaseAt, b5CaseAt) : '';
check('b12 case renders the dataSource anchor', b12Block.includes('data-settings-anchor="env-dataSource"'));
check('b12 case renders DataSourceSection', b12Block.includes('<DataSourceSection'));
check('b12 case passes config / updateConfig / isPublicLibrary through',
  b12Block.includes('config={config}') && b12Block.includes('updateConfig={updateConfig}')
  && b12Block.includes('isPublicLibrary={isPublicLibrary}'));
check("nav lists 'b13' between 'b12' and 'b5'",
  /ENV_GROUP_IDS[^;]*'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));
check('settings page summary and title wire b12 strings',
  settingsPage.includes("t('settings.b12Summary')") && settingsPage.includes("b12: 'settings.b12Title'"));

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

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-dataSource');
check('ENV_ROWS declares env-dataSource as a non-config b12 row',
  !!row && row.group === 'b12' && row.configKey === null && row.labelId === 'play.tools.dataSourceTitle',
  row ? JSON.stringify(row) : 'missing');
check('PLAY_SECTION_ENTRIES no longer declares Data Source',
  !M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Data Source' || e.titleId === 'play.tools.dataSourceTitle'));

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const q of ['データ発生源', 'Data Source', 'csv', 'splat']) {
    const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === 'env-dataSource');
    check(`[${lang}] "${q}" -> env-dataSource page row`, !!hit && hit.pageTab === 'env');
  }
  const stale = M.searchSettingsIndex('データ発生源').find((r) => r.kind === 'reveal-section' && r.label === 'Data Source');
  check(`[${lang}] no stale panel reveal-section for Data Source`, !stale);
}
M.setUiLanguageNow('ja');
check('changed-only hides the non-config data source row',
  !M.searchSettingsIndex('データ発生源', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-dataSource'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
