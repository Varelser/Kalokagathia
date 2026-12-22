// UI-RELOC-7 (2026-12-21) dedicated test: the Point Cache section
// (a numbered binary-PLY sequence plus a v2 manifest, imported as
// an animated attribute point cloud; playback follows the shared
// sequence clock through the lib/pointCache store; the Retimer
// block validates its configured range against the current
// source) moved from the Play (Home) tab to the settings page's
// 環境 B14 pane. The section was extracted from
// controlPanelPlayTabTools.tsx into its own file
// (controlPanelPointCacheSection.tsx) with its body
// byte-identical.
//
// Pins:
//  - the Play tab no longer renders or imports PointCacheSection
//    and the Tools file no longer defines it; the DeferredMount
//    boundary is untouched (Point Cache sat inside it, between
//    Data Source's old slot and State Cache, which both stay —
//    State Cache in place, Data Source already in B12);
//  - the extracted section file keeps the section's surface: same
//    heading strings, same lib/pointCache store surface, same
//    Retimer resolution and speed-curve editor, same config
//    writes through updateConfig, same isPublicLibrary disabling
//    and public note;
//  - the Tools file drops the imports only the section used
//    (the lib/pointCache surface except setPointCache — the State
//    Cache section still loads back through it — the
//    lib/cacheRetimer and lib/freeCurve imports, the
//    FreeCurveEditor import, the Film icon and the Toggle
//    control (the section was its last Tools-side user));
//  - the settings page carries the section as env group 'b14'
//    with the declared anchor env-pointCache, passing config /
//    updateConfig / isPublicLibrary through as the Play tab did;
//  - PLAY_SECTION_ENTRIES no longer declares Point Cache (the
//    panel-side reveal entry is gone) and the single index
//    reaches env-pointCache as a page row in both languages,
//    hidden under changed-only like any non-config row.
//
// Run: node scripts/ui-reloc-7-point-cache.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-7-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const tools = read('components/controlPanelPlayTabTools.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const section = read('components/controlPanelPointCacheSection.tsx');

// ================= Play side: section removed =================
check('play tab no longer renders PointCacheSection',
  !playTab.includes('<PointCacheSection'));
check('play tab no longer imports PointCacheSection',
  !playTab.includes('PointCacheSection,') && !playTab.includes('{ PointCacheSection }'));
check('tools file no longer defines PointCacheSection',
  !tools.includes('export const PointCacheSection'));
check('play tab keeps Stage and CleanOutput ahead of DeferredMount',
  playTab.indexOf('<StageSection') >= 0
  && playTab.indexOf('<StageSection') < playTab.indexOf('<DeferredMount>')
  && playTab.indexOf('<CleanOutputSection') < playTab.indexOf('<DeferredMount>'));
check('play tab keeps the neighbouring sections (Source Editor / State Cache stay)',
  playTab.includes('<SourceEditorSection') && playTab.includes('<StateCacheSection'));

// ================= Tools file: import clean-up =================
check('tools file no longer imports the section-only pointCache surface',
  !tools.includes('loadPointCacheFromFiles') && !tools.includes('setPointCacheError')
  && !tools.includes('usePointCache') && !tools.includes('POINT_CACHE_MAX'));
check('tools file keeps setPointCache for the State Cache section',
  tools.includes("import { setPointCache } from '../lib/pointCache';")
  && tools.includes('setPointCache(converted.data'));
check('tools file no longer imports lib/cacheRetimer or lib/freeCurve',
  !tools.includes("from '../lib/cacheRetimer'") && !tools.includes("from '../lib/freeCurve'"));
check('tools file no longer imports FreeCurveEditor or the Film icon',
  !tools.includes('FreeCurveEditor') && !tools.includes('Film'));
check('tools file drops the Toggle import (only the section used it)',
  // UI-RELOC-9 (2026-12-21): the Slider import whose presence used
  // to prove this removal was surgical is itself gone now — the
  // State Cache parameter editors were its last Tools-side user
  // and they moved to the settings page's env B16 pane, so the
  // Tools file carries neither control any more.
  !tools.includes('Toggle') && !tools.includes('Slider'));

// ================= Section file: unchanged surface =================
check('section file exports PointCacheSection with the Play-tab props',
  section.includes('export const PointCacheSection')
  && section.includes('config: ParticleConfig')
  && section.includes("updateConfig: ControlPanelContentProps['updateConfig']")
  && section.includes('isPublicLibrary: boolean'));
check('section keeps its heading and description',
  section.includes("t('play.tools.pointCacheTitle')") && section.includes("t('play.tools.pointCacheDescription'"));
for (const fn of ['loadPointCacheFromFiles', 'setPointCache', 'setPointCacheError', 'usePointCache',
  'usePointCachePlaybackState', 'usePointCacheStatus', 'POINT_CACHE_MAX_FRAMES', 'POINT_CACHE_MAX_POINTS']) {
  check(`section still uses ${fn}`, section.includes(fn));
}
check('section resolves the retimer from config and edits the speed curve',
  section.includes('resolveCacheRetimerFromConfig(config, frameTotal)') && section.includes('<FreeCurveEditor')
  && section.includes('normalizeFreeCurvePoints') && section.includes('flattenFreeCurvePoints'));
check('section writes config only through the updateConfig alias',
  section.includes('const write = updateConfig as') && section.includes("write('pointCacheEnabled', v)"));
check('section follows the pointCache* config keys',
  section.includes('config.pointCacheEnabled') && section.includes('config.pointCacheLoop')
  && section.includes('config.pointCacheRetimerRate') && section.includes('config.pointCacheBundledSample'));
check('section keeps the isPublicLibrary disabling on the file picker',
  section.includes('disabled={isPublicLibrary}'));
check('section keeps the public-build note',
  section.includes("t('play.tools.publicBuildUnavailable')"));

// ================= Settings page: B14 pane =================
check('settings page imports PointCacheSection from the section file',
  settingsPage.includes("import { PointCacheSection } from './controlPanelPointCacheSection';"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b13CaseAt = settingsPage.indexOf("case 'b13':", renderStart);
const b14CaseAt = settingsPage.indexOf("case 'b14':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("settings page has a 'b14' env case between 'b13' and 'b5'",
  b13CaseAt >= 0 && b14CaseAt > b13CaseAt && b14CaseAt < b5CaseAt);
const b14Block = b14CaseAt >= 0 ? settingsPage.slice(b14CaseAt, b5CaseAt) : '';
check('b14 case renders the pointCache anchor', b14Block.includes('data-settings-anchor="env-pointCache"'));
check('b14 case renders PointCacheSection', b14Block.includes('<PointCacheSection'));
check('b14 case passes config / updateConfig / isPublicLibrary through',
  b14Block.includes('config={config}') && b14Block.includes('updateConfig={updateConfig}')
  && b14Block.includes('isPublicLibrary={isPublicLibrary}'));
check("nav lists 'b14' between 'b13' and 'b5'",
  /ENV_GROUP_IDS[^;]*'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));
check('settings page summary and title wire b14 strings',
  settingsPage.includes("t('settings.b14Summary')") && settingsPage.includes("b14: 'settings.b14Title'"));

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

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-pointCache');
check('ENV_ROWS declares env-pointCache as a non-config b14 row',
  !!row && row.group === 'b14' && row.configKey === null && row.labelId === 'play.tools.pointCacheTitle',
  row ? JSON.stringify(row) : 'missing');
check('PLAY_SECTION_ENTRIES no longer declares Point Cache',
  !M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Point Cache' || e.titleId === 'play.tools.pointCacheTitle'));

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const q of ['ポイントキャッシュ', 'Point Cache', 'point cache']) {
    const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === 'env-pointCache');
    check(`[${lang}] "${q}" -> env-pointCache page row`, !!hit && hit.pageTab === 'env');
  }
  const stale = M.searchSettingsIndex('ポイントキャッシュ').find((r) => r.kind === 'reveal-section' && r.label === 'Point Cache');
  check(`[${lang}] no stale panel reveal-section for Point Cache`, !stale);
}
M.setUiLanguageNow('ja');
check('changed-only hides the non-config point cache row',
  !M.searchSettingsIndex('ポイントキャッシュ', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-pointCache'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
