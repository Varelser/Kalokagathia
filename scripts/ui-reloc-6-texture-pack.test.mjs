// UI-RELOC-6 (2026-12-21) dedicated test: the Texture Pack section
// (monochrome texture tiles generated from lib/texturePack; the
// cloud-noise tile follows the textureNoise* config parameters;
// applying a tile writes the layer 2 / 3 luma map through
// getDataSourceUpdates) moved from the Play (Home) tab to the
// settings page's 環境 B13 pane. The section (with its TextureThumb
// helper) was extracted from controlPanelPlayTabTools.tsx into its
// own file (controlPanelTexturePackSection.tsx) with its body
// byte-identical.
//
// Pins:
//  - the Play tab no longer renders or imports TexturePackSection
//    and the Tools file no longer defines TexturePackSection or
//    TextureThumb; the DeferredMount boundary is untouched
//    (Texture Pack sat inside it, between Pipeline Canvas and
//    MIDI Control, which both stay);
//  - the extracted section file keeps the section's surface: same
//    heading strings, same tile generation from lib/texturePack,
//    same apply path through getDataSourceUpdates, same noise
//    parameter editors, same config writes through updateConfig,
//    same isPublicLibrary disabling and public note;
//  - the Tools file drops the imports only the section used
//    (getDataSourceUpdates — its last Tools-side user was this
//    section after UI-RELOC-5 — the lib/texturePack import and
//    the Grid3x3 icon);
//  - the settings page carries the section as env group 'b13' with
//    the declared anchor env-texturePack, passing config /
//    updateConfig / isPublicLibrary through as the Play tab did;
//  - PLAY_SECTION_ENTRIES no longer declares Texture Pack (the
//    panel-side reveal entry is gone) and the single index reaches
//    env-texturePack as a page row in both languages, hidden under
//    changed-only like any non-config row.
//
// Run: node scripts/ui-reloc-6-texture-pack.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-6-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const tools = read('components/controlPanelPlayTabTools.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const section = read('components/controlPanelTexturePackSection.tsx');

// ================= Play side: section removed =================
check('play tab no longer renders TexturePackSection',
  !playTab.includes('<TexturePackSection'));
check('play tab no longer imports TexturePackSection',
  !playTab.includes('TexturePackSection,') && !playTab.includes('{ TexturePackSection }'));
check('tools file no longer defines TexturePackSection or TextureThumb',
  !tools.includes('export const TexturePackSection') && !tools.includes('export const TextureThumb'));
check('play tab keeps Stage and CleanOutput ahead of DeferredMount',
  playTab.indexOf('<StageSection') >= 0
  && playTab.indexOf('<StageSection') < playTab.indexOf('<DeferredMount>')
  && playTab.indexOf('<CleanOutputSection') < playTab.indexOf('<DeferredMount>'));
check('play tab keeps the neighbouring sections (Pipeline Canvas / MIDI stay)',
  playTab.includes('<PipelineCanvasSection') && playTab.includes('<MidiSection'));

// ================= Tools file: import clean-up =================
check('tools file no longer imports getDataSourceUpdates (last user moved out)',
  !tools.includes('getDataSourceUpdates'));
check('tools file no longer imports lib/texturePack',
  !tools.includes("from '../lib/texturePack'"));
check('tools file no longer imports the Grid3x3 icon',
  !tools.includes('Grid3x3'));

// ================= Section file: unchanged surface =================
check('section file exports TexturePackSection with the Play-tab props',
  section.includes('export const TexturePackSection')
  && section.includes('config: ParticleConfig')
  && section.includes("updateConfig: ControlPanelContentProps['updateConfig']")
  && section.includes('isPublicLibrary: boolean'));
check('section file keeps the TextureThumb helper',
  section.includes('export const TextureThumb') && section.includes('TEXTURE_MAP_SIZE'));
check('section keeps its heading and description',
  section.includes("t('play.tools.texturePackTitle')") && section.includes("t('play.tools.texturePackDescription')"));
for (const fn of ['TEXTURE_DEFINITIONS', 'generateTextureMap', 'getTextureDefinition', 'getDataSourceUpdates']) {
  check(`section still uses ${fn}`, section.includes(fn));
}
check('section applies through getDataSourceUpdates for the chosen layer',
  section.includes('getDataSourceUpdates(layer, map).forEach(([key, value]) => write(key, value))'));
check('section writes config only through the updateConfig alias',
  section.includes('const write = updateConfig as') && section.includes("write('textureNoisePeriod'"));
check('section noise params follow the textureNoise* config keys',
  section.includes('config.textureNoiseKind') && section.includes('config.textureNoisePeriod')
  && section.includes('config.textureNoiseOctaves') && section.includes('config.textureNoiseSeed'));
check('section keeps the layer selector and current-source note',
  section.includes("t('play.tools.applyToLayer2')") && section.includes("t('play.tools.dataCurrentSource'"));
check('section keeps the isPublicLibrary disabling on the noise kind select',
  section.includes('disabled={isPublicLibrary}'));
check('section keeps the public-build note',
  section.includes("t('play.tools.publicBuildUnavailable')"));

// ================= Settings page: B13 pane =================
check('settings page imports TexturePackSection from the section file',
  settingsPage.includes("import { TexturePackSection } from './controlPanelTexturePackSection';"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b12CaseAt = settingsPage.indexOf("case 'b12':", renderStart);
const b13CaseAt = settingsPage.indexOf("case 'b13':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("settings page has a 'b13' env case between 'b12' and 'b5'",
  b12CaseAt >= 0 && b13CaseAt > b12CaseAt && b13CaseAt < b5CaseAt);
const b13Block = b13CaseAt >= 0 ? settingsPage.slice(b13CaseAt, b5CaseAt) : '';
check('b13 case renders the texturePack anchor', b13Block.includes('data-settings-anchor="env-texturePack"'));
check('b13 case renders TexturePackSection', b13Block.includes('<TexturePackSection'));
check('b13 case passes config / updateConfig / isPublicLibrary through',
  b13Block.includes('config={config}') && b13Block.includes('updateConfig={updateConfig}')
  && b13Block.includes('isPublicLibrary={isPublicLibrary}'));
check("nav lists 'b13' between 'b12' and 'b5'",
  /ENV_GROUP_IDS[^;]*'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));
check('settings page summary and title wire b13 strings',
  settingsPage.includes("t('settings.b13Summary')") && settingsPage.includes("b13: 'settings.b13Title'"));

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

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-texturePack');
check('ENV_ROWS declares env-texturePack as a non-config b13 row',
  !!row && row.group === 'b13' && row.configKey === null && row.labelId === 'play.tools.texturePackTitle',
  row ? JSON.stringify(row) : 'missing');
check('PLAY_SECTION_ENTRIES no longer declares Texture Pack',
  !M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Texture Pack' || e.titleId === 'play.tools.texturePackTitle'));

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const q of ['質感パック', 'Texture Pack', 'texture']) {
    const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === 'env-texturePack');
    check(`[${lang}] "${q}" -> env-texturePack page row`, !!hit && hit.pageTab === 'env');
  }
  const stale = M.searchSettingsIndex('質感パック').find((r) => r.kind === 'reveal-section' && r.label === 'Texture Pack');
  check(`[${lang}] no stale panel reveal-section for Texture Pack`, !stale);
}
M.setUiLanguageNow('ja');
check('changed-only hides the non-config texture pack row',
  !M.searchSettingsIndex('質感パック', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-texturePack'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
