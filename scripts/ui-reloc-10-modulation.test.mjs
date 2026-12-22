// UI-RELOC-10 (2026-12-22) dedicated test: the Play (Home) tab's
// Modulation section moved IN FULL to the settings page's env
// B17 pane (components/controlPanelSettingsModulation.tsx,
// ModulationSettingsSection). Unlike UI-RELOC-8 / 9 this is not a
// split: the whole section — LFO / audio / noise / value-noise /
// envelope / expression / data / user-parameter sources routed
// onto parameters, with the CHOP chain editor — changed homes.
//
// Pins:
//  - the Play tab no longer renders or imports ModulationSection,
//    and carries the UI-RELOC-10 relocation note where the section
//    sat, inside the unchanged DeferredMount boundary;
//  - the Stage file keeps Clean Output and Stage byte-identical
//    (verified against the base in the implementation rehearsal)
//    and no longer defines or imports anything modulation-only;
//  - the new settings component carries the constant, both
//    helpers and the section body in the Play tab's own form
//    (same play.stage.mod* strings, same public-edition wrapper),
//    and writes exactly the two config keys modulationSetup /
//    modulationGraph — the config stays the single store, read by
//    the runtime from the same config
//    (components/useAppSceneTemporalConfig.ts);
//  - the live displays moved with the section: the LFO meter's
//    120 ms interval and the Noise Link 500 ms status poll live
//    in the new file (they now start when the B17 pane opens
//    instead of when the Play tab's DeferredMount fired);
//  - the settings page carries the pane as env group 'b17' with
//    the declared anchor env-modulation, between 'b16' and 'b5',
//    passing config / updateConfig / isPublicLibrary through;
//  - PLAY_SECTION_ENTRIES is unchanged (18 entries, no Modulation
//    entry ever existed) and the single index reaches the B17
//    page row in both languages, by label and by alias; the
//    non-config row hides under changed-only like any other;
//  - settings.b17Title / settings.b17Summary exist, and the
//    simple-LFO note now points at the settings page instead of
//    the Home tab.
//
// Run: node scripts/ui-reloc-10-modulation.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-10-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const playStage = read('components/controlPanelPlayTabStage.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const editor = read('components/controlPanelSettingsModulation.tsx');
const uiStrings = read('lib/uiStrings.ts');
const temporal = read('components/useAppSceneTemporalConfig.ts');

// ================= Play side: section removed =================
check('play tab no longer renders ModulationSection',
  !playTab.includes('<ModulationSection'));
check('play tab carries no ModulationSection reference at all (import gone)',
  !playTab.includes('ModulationSection'));
check('play tab carries the UI-RELOC-10 relocation note where the section sat',
  playTab.includes('UI-RELOC-10 (2026-12-22): Modulation moved to the settings')
  && playTab.includes("page's 環境 B17 pane (components/controlPanelSettingsModulation.tsx)"));
check('relocation note sits between Ki11BridgeSection and PerformanceSection',
  playTab.indexOf('<Ki11BridgeSection') >= 0
  && playTab.indexOf('UI-RELOC-10') > playTab.indexOf('<Ki11BridgeSection')
  && playTab.indexOf('UI-RELOC-10') < playTab.indexOf('<PerformanceSection'));
check('DeferredMount boundary is unchanged around the note',
  playTab.indexOf('<DeferredMount>') >= 0
  && playTab.indexOf('<DeferredMount>') < playTab.indexOf('<Ki11BridgeSection')
  && playTab.indexOf('</DeferredMount>') > playTab.indexOf('<PerformanceSection'));

// ================= Stage file: residual =================
check('stage file no longer defines the moved pieces',
  !playStage.includes('ModulationSection') && !playStage.includes('SourceParamEditors')
  && !playStage.includes('ChainEditor') && !playStage.includes('MOD_SELECT_CLASS'));
check('stage file keeps Clean Output and Stage sections',
  playStage.includes('export const CleanOutputSection') && playStage.includes('export const StageSection')
  && playStage.includes('export interface StageDeck'));
check('stage file no longer imports the modulation-only modules',
  !playStage.includes("from '../lib/modulation'") && !playStage.includes("from '../lib/noiseLink'")
  && !playStage.includes('PARAMETER_CATALOG') && !playStage.includes('Slider')
  && !playStage.includes('getNoiseLinkStatus') && !playStage.includes('evaluateLfo'));

// ================= Settings side: the B17 component =================
check('editor defines ModulationSettingsSection with config / updateConfig / isPublicLibrary props',
  editor.includes('export const ModulationSettingsSection') && editor.includes('config: ParticleConfig')
  && editor.includes("updateConfig: ControlPanelContentProps['updateConfig']")
  && editor.includes('isPublicLibrary: boolean'));
check('editor carries the constant and both helpers',
  editor.includes('const MOD_SELECT_CLASS =') && editor.includes('const SourceParamEditors')
  && editor.includes('const ChainEditor'));
check('editor keeps the section surface (title, public wrapper, public note)',
  editor.includes("t('play.stage.modTitle')") && editor.includes('pointer-events-none opacity-60')
  && editor.includes("t('play.stage.modPublicNote')"));
check('editor funnels every edit through the modulationSetup write',
  editor.includes("const update = (next: ModulationSetup) => updateConfig('modulationSetup', serializeModulationSetup(next));"));
check('editor carry row writes modulationGraph both ways',
  editor.includes("updateConfig('modulationGraph', localCarryJson)")
  && editor.includes("updateConfig('modulationGraph', '')"));
const writtenKeys = [...new Set([...editor.matchAll(/updateConfig\('([A-Za-z]+)'/g)].map((m) => m[1]))].sort();
check('editor writes exactly the two config keys modulationSetup / modulationGraph',
  writtenKeys.length === 2 && writtenKeys[0] === 'modulationGraph' && writtenKeys[1] === 'modulationSetup',
  `keys=${writtenKeys.join(',')}`);
check('runtime reader still resolves both keys from the same config',
  temporal.includes('config.modulationSetup') && temporal.includes('config.modulationGraph'));

// ================= Live displays: placement =================
check('LFO meter 120 ms interval lives in the new file',
  editor.includes('window.setInterval(() => setNowSec(performance.now() / 1000), 120)'));
check('Noise Link 500 ms status poll lives in the new file',
  editor.includes('window.setInterval(poll, 500)') && editor.includes('getNoiseLinkStatus()'));
check('stage file carries neither live display',
  !playStage.includes('setNowSec') && !playStage.includes('getNoiseLinkStatus'));

// ================= Settings page: B17 pane =================
check('settings page imports ModulationSettingsSection from the new file',
  settingsPage.includes("import { ModulationSettingsSection } from './controlPanelSettingsModulation';"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b16CaseAt = settingsPage.indexOf("case 'b16':", renderStart);
const b17CaseAt = settingsPage.indexOf("case 'b17':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("settings page has a 'b17' env case between 'b16' and 'b5'",
  b16CaseAt >= 0 && b17CaseAt > b16CaseAt && b17CaseAt < b5CaseAt);
const b17Block = b17CaseAt >= 0 ? settingsPage.slice(b17CaseAt, b5CaseAt) : '';
check('b17 case renders the env-modulation anchor', b17Block.includes('data-settings-anchor="env-modulation"'));
check('b17 case renders ModulationSettingsSection with the three Play-side props',
  b17Block.includes('<ModulationSettingsSection') && b17Block.includes('config={config}')
  && b17Block.includes('updateConfig={updateConfig}') && b17Block.includes('isPublicLibrary={isPublicLibrary}'));
check("nav lists 'b17' between 'b16' and 'b5'",
  /ENV_GROUP_IDS[^;]*'b16', 'b17', 'b5'/.test(settingsPage));
check('settings page summary and title wire b17 strings',
  settingsPage.includes("t('settings.b17Summary')") && settingsPage.includes("b17: 'settings.b17Title'"));

// ================= Strings =================
check('settings.b17Title exists in both languages',
  uiStrings.includes("'settings.b17Title': { ja: 'B17 モジュレーション', en: 'B17 Modulation' }"));
check('settings.b17Summary exists in both languages',
  uiStrings.includes("'settings.b17Summary': { ja: '") && uiStrings.includes(", en: 'Routing modulation sources"));
const lfoAt = uiStrings.indexOf("'global.gpgpuForcesCustom.simpleLfoNote'");
const lfoLine = lfoAt >= 0 ? uiStrings.slice(lfoAt, uiStrings.indexOf('\n', lfoAt)) : '';
check('simpleLfoNote now points at the settings page (no Home tab mention left)',
  lfoLine.includes('設定ページの詳細なルーティング') && lfoLine.includes('on the settings page')
  && !lfoLine.includes('Home タブ') && !lfoLine.includes('Home tab'),
  lfoLine.slice(0, 80));

// ================= Index: declarations + reachability + single store =================
await build({
  stdin: {
    contents: `
      export { searchSettingsIndex } from './lib/settingsIndex.ts';
      export { ENV_ROWS, PLAY_SECTION_ENTRIES } from './lib/settingsDeclarations.ts';
      export { setUiLanguageNow } from './lib/i18n.ts';
      export { createDefaultModulationSetup, createStarterModulationRoutes, parseModulationSetupJson, resolveModulationSetup, serializeModulationSetup } from './lib/modulation.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-modulation');
check('ENV_ROWS declares env-modulation as a non-config b17 row reusing play.stage.modTitle',
  !!row && row.group === 'b17' && row.configKey === null && row.labelId === 'play.stage.modTitle',
  row ? JSON.stringify(row) : 'missing');
check('ENV_ROWS aliases carry modulation / モジュレーション / LFO / ルーティング',
  !!row && ['modulation', 'モジュレーション', 'LFO', 'ルーティング'].every((a) => row.aliases.includes(a)),
  row ? JSON.stringify(row.aliases) : 'missing');
check('PLAY_SECTION_ENTRIES is unchanged (18 entries, no Modulation entry)',
  M.PLAY_SECTION_ENTRIES.length === 18
  && !M.PLAY_SECTION_ENTRIES.some((e) => e.titleId === 'play.stage.modTitle'),
  `count=${M.PLAY_SECTION_ENTRIES.length}`);

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  const byLabel = M.searchSettingsIndex(lang === 'ja' ? 'モジュレーション' : 'Modulation');
  check(`[${lang}] index reaches the env-modulation page row by the section label`,
    byLabel.some((r) => r.kind === 'page-row' && r.anchor === 'env-modulation' && r.pageTab === 'env'));
}
M.setUiLanguageNow('ja');
check('[ja] index reaches the B17 row by the ルーティング alias',
  M.searchSettingsIndex('ルーティング').some((r) => r.kind === 'page-row' && r.anchor === 'env-modulation'));
M.setUiLanguageNow('en');
check('[en] index reaches the B17 row by the LFO alias',
  M.searchSettingsIndex('LFO').some((r) => r.kind === 'page-row' && r.anchor === 'env-modulation'));
M.setUiLanguageNow('ja');
check('changed-only hides the non-config modulation row',
  !M.searchSettingsIndex('モジュレーション', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-modulation'));

// The single store: what the B17 editor writes into the config
// keys is what the runtime resolves back out of them.
const carried = { ...M.createDefaultModulationSetup(), enabled: true, routes: M.createStarterModulationRoutes() };
const carriedJson = M.serializeModulationSetup(carried);
check('a non-default setup serializes to a non-empty carry string',
  typeof carriedJson === 'string' && carriedJson.length > 0);
const parsed = M.parseModulationSetupJson(carriedJson);
check('the carried setup parses back with its routes intact',
  !!parsed && parsed.enabled === true && parsed.routes.length === carried.routes.length,
  parsed ? `routes=${parsed.routes.length}` : 'null');
const resolved = M.resolveModulationSetup(carriedJson, M.createDefaultModulationSetup());
check('the runtime resolution prefers the carried (modulationGraph) setup',
  resolved.routes.length === carried.routes.length && resolved.enabled === true);
check('an empty carry resolves to the local (modulationSetup) setup',
  M.resolveModulationSetup('', carried).routes.length === carried.routes.length);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
