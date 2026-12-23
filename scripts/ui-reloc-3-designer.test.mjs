// UI-RELOC-3 (2026-12-20) dedicated test: the Designer section
// (read-only block composition diagram + named save / load / delete of
// compositions) moved from the Play (Home) tab to the settings page's
// 環境 B10 pane.
//
// Pins:
//  - the Play tab no longer renders or imports DesignerSection; the
//    DeferredMount boundary is untouched (Designer sat inside it);
//  - the section component file itself is unchanged: same storage
//    (designer-blocks records), same write-back keys, same
//    isPublicLibrary disabling on input / save / apply / delete;
//  - the settings page carries it as env group 'b10' with the declared
//    anchor env-designer, passing config / updateConfig /
//    isPublicLibrary through;
//  - PLAY_SECTION_ENTRIES no longer declares Designer (the panel-side
//    reveal entry is gone) and the single index reaches env-designer
//    as a page row in both languages, hidden under changed-only like
//    any non-config row;
//  - the preset-groups note that pointed readers at the Home tab's
//    Designer section now points at the settings page.
//
// Run: node scripts/ui-reloc-3-designer.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-3-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const designer = read('components/controlPanelDesignerSection.tsx');
const uiStrings = read('lib/uiStrings.ts');

// ================= Play side: section removed =================
check('play tab no longer renders DesignerSection',
  !playTab.includes('<DesignerSection'));
check('play tab no longer imports DesignerSection',
  !playTab.includes("from './controlPanelDesignerSection'"));
check('play tab keeps Stage and CleanOutput ahead of DeferredMount',
  playTab.indexOf('<StageSection') >= 0
  && playTab.indexOf('<StageSection') < playTab.indexOf('<DeferredMount>')
  && playTab.indexOf('<CleanOutputSection') < playTab.indexOf('<DeferredMount>'));
check('play tab keeps the neighbouring sections (Wedge / Pipeline Canvas stay)',
  playTab.includes('<WedgeSection') && playTab.includes('<PipelineCanvasSection'));

// ================= Section component: unchanged surface =================
check('designer section still exports DesignerSection',
  designer.includes('export const DesignerSection'));
for (const fn of ['buildDesignerBlockModelFromConfig', 'loadDesignerBlockRecords', 'persistDesignerBlockRecords', 'createDesignerBlockRecord', 'designerBlockModelToConfigUpdates']) {
  check(`designer section still uses ${fn}`, designer.includes(fn));
}
for (const key of ['gpgpuParticleRules', 'gpgpuGroupsData', 'gpgpuEmitters', 'gpgpuEmitDeform', 'gpgpuNamedLists', 'gpgpuAttrDefinitions', 'gpgpuCurveAssets', 'gpgpuPipelineGroupAssets']) {
  check(`designer section still reads/writes ${key}`, designer.includes(key));
}
check('designer section keeps its save / apply / delete handlers',
  designer.includes('const handleSave') && designer.includes('const handleApply') && designer.includes('const handleDelete'));
check('designer section keeps isPublicLibrary disabling (7 controls)',
  // #476 (2026-12-23) added three controls to the section —
  // send live model to canvas, import from canvas, and
  // per-record send to canvas — each carrying the same
  // isPublicLibrary disabling, so the count moved 4 -> 7.
  // The pin's purpose (every control disables in the public
  // library) is unchanged; the dedicated #476 test pins the
  // wiring itself.
  (designer.match(/disabled=\{isPublicLibrary\}/g) ?? []).length === 7,
  `count=${(designer.match(/disabled=\{isPublicLibrary\}/g) ?? []).length}`);
check('designer section keeps its heading and flow diagram',
  designer.includes("t('design.heading')") && designer.includes('FlowDiagram'));

// ================= Settings page: B10 pane =================
check('settings page imports DesignerSection from the section file',
  settingsPage.includes("import { DesignerSection } from './controlPanelDesignerSection';"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b9CaseAt = settingsPage.indexOf("case 'b9':", renderStart);
const b10CaseAt = settingsPage.indexOf("case 'b10':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("settings page has a 'b10' env case between 'b9' and 'b5'",
  b9CaseAt >= 0 && b10CaseAt > b9CaseAt && b10CaseAt < b5CaseAt);
const b10Block = b10CaseAt >= 0 ? settingsPage.slice(b10CaseAt, b5CaseAt) : '';
check('b10 case renders the designer anchor', b10Block.includes('data-settings-anchor="env-designer"'));
check('b10 case renders DesignerSection', b10Block.includes('<DesignerSection'));
check('b10 case passes config / updateConfig / isPublicLibrary through',
  b10Block.includes('config={config}') && b10Block.includes('updateConfig={updateConfig}') && b10Block.includes('isPublicLibrary={isPublicLibrary}'));
check("nav lists 'b10' between 'b9' and 'b5'",
  // UI-RELOC-6 (2026-12-21): 'b13' now sits between 'b12' and 'b5'.
  /ENV_GROUP_IDS[^;]*'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));
check('settings page summary and title wire b10 strings',
  settingsPage.includes("t('settings.b10Summary')") && settingsPage.includes("b10: 'settings.b10Title'"));

// ================= Wording: templates note =================
check('templates note now points at the settings page (ja)',
  uiStrings.includes('一覧は設定ページの Designer セクションにあります。'));
check('templates note now points at the settings page (en)',
  uiStrings.includes('The list is in the Designer section on the settings page.'));
check('templates note no longer points at the Home tab',
  !uiStrings.includes('Home タブの Designer セクション') && !uiStrings.includes('Designer section of the Home tab'));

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

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-designer');
check('ENV_ROWS declares env-designer as a non-config b10 row',
  !!row && row.group === 'b10' && row.configKey === null && row.labelId === 'design.heading',
  row ? JSON.stringify(row) : 'missing');
check('PLAY_SECTION_ENTRIES no longer declares Designer',
  !M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Designer' || e.titleId === 'design.heading'));

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const q of ['ブロック構成', 'Block Composition', 'Designer', 'designer']) {
    const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === 'env-designer');
    check(`[${lang}] "${q}" -> env-designer page row`, !!hit && hit.pageTab === 'env');
  }
  const stale = M.searchSettingsIndex('ブロック構成').find((r) => r.kind === 'reveal-section' && r.label === 'Designer');
  check(`[${lang}] no stale panel reveal-section for Designer`, !stale);
}
M.setUiLanguageNow('ja');
check('changed-only hides the non-config designer row',
  !M.searchSettingsIndex('ブロック構成', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-designer'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
