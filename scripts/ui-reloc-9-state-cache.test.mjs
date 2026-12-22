// UI-RELOC-9 (2026-12-21) dedicated test: the Play (Home) tab's
// State Cache section is SPLIT — its export-default parameter
// editors (the stateCacheSkinning* / stateCacheTrail* config
// keys) moved to the settings page's env B16 pane, while the
// section itself (capture / save / load, initial state,
// checkpoint, dedicated playback, and every export action with
// its format choice, save button, status and validation note)
// stays on the Play tab. This is a partial relocation: the
// section is NOT removed from the Play tab.
//
// Pins:
//  - the Play tab still renders StateCacheSection inside the
//    DeferredMount boundary, and no longer passes updateConfig
//    (the section writes no config key any more);
//  - the section span keeps the whole operation surface: capture
//    / load handlers, initial-state and checkpoint blocks,
//    playback, and for skinning / trail the title, description,
//    held-dependent validation note, format select, save button,
//    status and public-edition note — byte-identical outside the
//    editor cut; it no longer carries the editors (no Slider, no
//    write( call, no editor rows for the seven keys);
//  - the new settings component
//    (controlPanelSettingsStateCacheExport.tsx) carries the
//    seven editors with the section's own form (same labels,
//    ranges, steps, write keys) under the skinning / trail
//    titles, and carries no export operation (no handlers, no
//    resolvers, no format selects);
//  - the config stays the single store: the resolvers the Play
//    side calls at export time
//    (resolveStateCacheSkinningFromConfig /
//    resolveStateCacheTrailFromConfig) read exactly the keys
//    the B16 editors write — defaults resolve ok, and a config
//    carrying edited values resolves to those values;
//  - the settings page carries the pane as env group 'b16' with
//    the declared anchor env-stateCacheExport, between 'b15'
//    and 'b5';
//  - PLAY_SECTION_ENTRIES still declares State Cache and its
//    sub-blocks (the headings stay on the Play tab, 18 entries)
//    and the single index reaches BOTH the env-stateCacheExport
//    page row and the panel reveal entries in both languages;
//    the non-config page row hides under changed-only like any
//    other.
//
// Run: node scripts/ui-reloc-9-state-cache.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-9-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const tools = read('components/controlPanelPlayTabTools.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const editor = read('components/controlPanelSettingsStateCacheExport.tsx');
const sectionStart = tools.indexOf('export const StateCacheSection');
const section = sectionStart >= 0 ? tools.slice(sectionStart) : '';

// ================= Play side: section stays, operation surface stays =================
check('play tab still renders StateCacheSection', playTab.includes('<StateCacheSection'));
check('StateCacheSection stays inside the DeferredMount boundary',
  playTab.indexOf('<DeferredMount>') >= 0
  && playTab.indexOf('<StateCacheSection') > playTab.indexOf('<DeferredMount>'));
check('play tab no longer passes updateConfig to StateCacheSection',
  playTab.includes('<StateCacheSection config={props.config} isPublicLibrary={props.isPublicLibrary} />'));
check('tools file still defines StateCacheSection', section.length > 0);
check('section keeps the capture / save / load surface',
  section.includes("t('play.tools.captureAndSave')") && section.includes("t('play.tools.loadStateCache')")
  && section.includes('handleCapture') && section.includes('handleFiles'));
check('section keeps the initial-state / checkpoint / playback blocks',
  section.includes("t('play.tools.applyFrameAsInitialState')") && section.includes("t('play.tools.applyFrameAsInitialStateV2')")
  && section.includes("t('play.tools.ckptSaveButton')") && section.includes("t('play.tools.playbackShowFrameButton')"));
check('section keeps the PRT / Alembic / Mesh Series blocks',
  section.includes("t('play.tools.prtSaveButton')") && section.includes("t('play.tools.alembicSaveButton')")
  && section.includes("t('play.tools.meshSeriesSaveButton')"));
check('skinning block keeps title / description / validation / format / save / status / note',
  section.includes("t('play.tools.skinningTitle')") && section.includes("t('play.tools.skinningDescription')")
  && section.includes("t('play.tools.skinningApplyError'") && section.includes('skinFormat')
  && section.includes('handleSkinningExport') && section.includes("t('play.tools.skinningSaveButton')")
  && section.includes('skinStatus') && section.includes("t('play.tools.skinningPublicEditionNote')"));
check('trail block keeps title / description / validation / format / save / status / note',
  section.includes("t('play.tools.trailTitle')") && section.includes("t('play.tools.trailDescription')")
  && section.includes("t('play.tools.trailApplyError'") && section.includes('trailFormat')
  && section.includes('handleTrailExport') && section.includes("t('play.tools.trailSaveButton')")
  && section.includes('trailStatus') && section.includes("t('play.tools.trailPublicEditionNote')"));
check('section still resolves the export parameters from config at export time',
  section.includes('resolveStateCacheSkinningFromConfig(config)') && section.includes('resolveStateCacheTrailFromConfig(config)'));

// ================= Play side: editors are gone =================
check('section no longer carries any config write (no write( call, no updateConfig prop)',
  !section.includes('write(') && !section.includes('updateConfig'));
check('section no longer renders Sliders (all four moved out)',
  !section.includes('<Slider') && !tools.includes("from './controlPanelParts'"));
check('section no longer renders the seven keys’ editor rows',
  !section.includes("write('stateCacheSkinningResolution'") && !section.includes('value={config.stateCacheSkinningResolution}')
  && !section.includes('value={config.stateCacheSkinningIsoLevel}') && !section.includes('value={config.stateCacheSkinningMaxParticles}')
  && !section.includes('value={config.stateCacheTrailRadius}') && !section.includes('value={config.stateCacheTrailRadialSegments}')
  && !section.includes('value={config.stateCacheTrailMaxParticles}') && !section.includes('value={config.stateCacheTrailMaxFrames}'));
check('tools file keeps the setPointCache import for the section (point-cache intake stays)',
  tools.includes("import { setPointCache } from '../lib/pointCache';"));

// ================= Settings side: the B16 editor component =================
check('editor component defines StateCacheExportSettingsSection with config / updateConfig props',
  editor.includes('export const StateCacheExportSettingsSection') && editor.includes('config: ParticleConfig')
  && editor.includes("updateConfig: ControlPanelContentProps['updateConfig']"));
check('editor carries the skinning and trail titles',
  editor.includes("t('play.tools.skinningTitle')") && editor.includes("t('play.tools.trailTitle')"));
check('editor carries the skinning resolution slider with the section’s range',
  editor.includes("label={t('play.tools.skinningResolutionLabel')}") && editor.includes('value={config.stateCacheSkinningResolution}')
  && editor.includes('min={8}') && editor.includes('max={96}') && editor.includes("onChange={(v) => write('stateCacheSkinningResolution', v)}"));
check('editor carries the skinning iso level slider with the section’s range',
  editor.includes("label={t('play.tools.skinningIsoLevelLabel')}") && editor.includes('value={config.stateCacheSkinningIsoLevel}')
  && editor.includes('min={0.05}') && editor.includes('max={2}') && editor.includes('step={0.05}')
  && editor.includes("onChange={(v) => write('stateCacheSkinningIsoLevel', v)}"));
check('editor carries the skinning particle-cap input',
  editor.includes('value={config.stateCacheSkinningMaxParticles}')
  && editor.includes("write('stateCacheSkinningMaxParticles', Number(event.target.value))"));
check('editor carries the trail radius slider with the section’s range',
  editor.includes("label={t('play.tools.trailRadiusLabel')}") && editor.includes('value={config.stateCacheTrailRadius}')
  && editor.includes('min={0.1}') && editor.includes('max={20}') && editor.includes('step={0.1}')
  && editor.includes("onChange={(v) => write('stateCacheTrailRadius', v)}"));
check('editor carries the trail radial-segments slider with the section’s range',
  editor.includes("label={t('play.tools.trailRadialSegmentsLabel')}") && editor.includes('value={config.stateCacheTrailRadialSegments}')
  && editor.includes('min={3}') && editor.includes('max={32}') && editor.includes("onChange={(v) => write('stateCacheTrailRadialSegments', v)}"));
check('editor carries the trail particle-cap and frame-cap inputs',
  editor.includes('value={config.stateCacheTrailMaxParticles}')
  && editor.includes("write('stateCacheTrailMaxParticles', Number(event.target.value))")
  && editor.includes("t('play.tools.trailMaxFramesLabel')") && editor.includes('value={config.stateCacheTrailMaxFrames}')
  && editor.includes("write('stateCacheTrailMaxFrames', Number(event.target.value))"));
check('editor carries no export operation (no handlers, no resolver calls, no format selects)',
  !editor.includes('handleSkinningExport') && !editor.includes('handleTrailExport')
  && !editor.includes('resolveStateCacheSkinningFromConfig(') && !editor.includes('resolveStateCacheTrailFromConfig(')
  && !editor.includes('<select'));

// ================= Settings page: B16 pane =================
check('settings page imports StateCacheExportSettingsSection from the new file',
  settingsPage.includes("import { StateCacheExportSettingsSection } from './controlPanelSettingsStateCacheExport';"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b15CaseAt = settingsPage.indexOf("case 'b15':", renderStart);
const b16CaseAt = settingsPage.indexOf("case 'b16':", renderStart);
const b17CaseAt = settingsPage.indexOf("case 'b17':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("settings page has a 'b16' env case between 'b15' and 'b17'",
  b15CaseAt >= 0 && b16CaseAt > b15CaseAt && b16CaseAt < b17CaseAt && b17CaseAt < b5CaseAt);
const b16Block = b16CaseAt >= 0 ? settingsPage.slice(b16CaseAt, b17CaseAt) : '';
check('b16 case renders the stateCacheExport anchor', b16Block.includes('data-settings-anchor="env-stateCacheExport"'));
check('b16 case renders StateCacheExportSettingsSection with config / updateConfig',
  b16Block.includes('<StateCacheExportSettingsSection') && b16Block.includes('config={config}') && b16Block.includes('updateConfig={updateConfig}'));
check("nav lists 'b16' between 'b15' and 'b17'",
  /ENV_GROUP_IDS[^;]*'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));
check('settings page summary and title wire b16 strings',
  settingsPage.includes("t('settings.b16Summary')") && settingsPage.includes("b16: 'settings.b16Title'"));

// ================= Index: declarations + dual reachability + single store =================
await build({
  stdin: {
    contents: `
      export { searchSettingsIndex } from './lib/settingsIndex.ts';
      export { ENV_ROWS, PLAY_SECTION_ENTRIES } from './lib/settingsDeclarations.ts';
      export { setUiLanguageNow } from './lib/i18n.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { resolveStateCacheSkinningFromConfig } from './lib/stateCacheSkinning.ts';
      export { resolveStateCacheTrailFromConfig } from './lib/stateCacheTrailGeometry.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-stateCacheExport');
check('ENV_ROWS declares env-stateCacheExport as a non-config b16 row',
  !!row && row.group === 'b16' && row.configKey === null && row.labelId === 'play.tools.stateCacheTitle',
  row ? JSON.stringify(row) : 'missing');
check('PLAY_SECTION_ENTRIES still declares State Cache and its sub-blocks (18 entries)',
  M.PLAY_SECTION_ENTRIES.length === 18
  && M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'State Cache' && e.titleId === 'play.tools.stateCacheTitle')
  && M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Skinning')
  && M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Trail Geometry'),
  `count=${M.PLAY_SECTION_ENTRIES.length}`);

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  const byLabel = M.searchSettingsIndex(lang === 'ja' ? '状態キャッシュ' : 'State Cache');
  check(`[${lang}] index reaches the env-stateCacheExport page row by the section label`,
    byLabel.some((r) => r.kind === 'page-row' && r.anchor === 'env-stateCacheExport' && r.pageTab === 'env'));
  check(`[${lang}] index still reaches the State Cache panel reveal entry`,
    byLabel.some((r) => r.kind === 'reveal-section' && r.label === 'State Cache' && r.tab === 'play'));
}
M.setUiLanguageNow('ja');
check('[ja] index reaches the B16 row by the skinning alias',
  M.searchSettingsIndex('スキニング').some((r) => r.kind === 'page-row' && r.anchor === 'env-stateCacheExport'));
M.setUiLanguageNow('en');
check('[en] index reaches the B16 row by the trail alias',
  M.searchSettingsIndex('trail').some((r) => r.kind === 'page-row' && r.anchor === 'env-stateCacheExport'));

// The single store: the resolvers read exactly the config the B16
// editors write. Defaults resolve; edited values come back as-is.
const skinDef = M.resolveStateCacheSkinningFromConfig(M.DEFAULT_CONFIG);
check('skinning resolver accepts the default config',
  skinDef.ok === true, JSON.stringify(skinDef));
check('skinning resolver reads the three stateCacheSkinning* keys from config',
  skinDef.ok && skinDef.params.resolution === M.DEFAULT_CONFIG.stateCacheSkinningResolution
  && skinDef.params.isoLevel === M.DEFAULT_CONFIG.stateCacheSkinningIsoLevel
  && skinDef.params.maxParticles === M.DEFAULT_CONFIG.stateCacheSkinningMaxParticles);
const trailDef = M.resolveStateCacheTrailFromConfig(M.DEFAULT_CONFIG);
check('trail resolver accepts the default config and reads the four stateCacheTrail* keys',
  trailDef.ok === true && trailDef.params.radius === M.DEFAULT_CONFIG.stateCacheTrailRadius
  && trailDef.params.radialSegments === M.DEFAULT_CONFIG.stateCacheTrailRadialSegments
  && trailDef.params.maxParticles === M.DEFAULT_CONFIG.stateCacheTrailMaxParticles
  && trailDef.params.maxFrames === M.DEFAULT_CONFIG.stateCacheTrailMaxFrames,
  JSON.stringify(trailDef));
const edited = {
  ...M.DEFAULT_CONFIG,
  stateCacheSkinningResolution: 48, stateCacheSkinningIsoLevel: 0.5, stateCacheSkinningMaxParticles: 4096,
  stateCacheTrailRadius: 3.5, stateCacheTrailRadialSegments: 12, stateCacheTrailMaxParticles: 128, stateCacheTrailMaxFrames: 120,
};
const skinEdited = M.resolveStateCacheSkinningFromConfig(edited);
const trailEdited = M.resolveStateCacheTrailFromConfig(edited);
check('a config carrying B16-edited values resolves to exactly those values (one store, both surfaces)',
  skinEdited.ok && skinEdited.params.resolution === 48 && skinEdited.params.isoLevel === 0.5 && skinEdited.params.maxParticles === 4096
  && trailEdited.ok && trailEdited.params.radius === 3.5 && trailEdited.params.radialSegments === 12
  && trailEdited.params.maxParticles === 128 && trailEdited.params.maxFrames === 120,
  JSON.stringify({ skinEdited, trailEdited }));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
