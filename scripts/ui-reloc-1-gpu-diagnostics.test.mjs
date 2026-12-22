// UI-RELOC-1 (2026-12-20) dedicated test: the GPU Diagnostics section
// moved from the Play (Home) tab to the settings page's 環境 B8 pane.
//
// Pins:
//  - the Play tab no longer renders or defines the section, and the
//    DeferredMount boundary is untouched (the section sat outside it);
//  - the moved component keeps its behavior surface verbatim (tier
//    override / redetect, CPU fallback setting, diagnostics run, and
//    the software-rendering lighten writes layer2Count / layer3Count /
//    gpgpuCount through updateConfig);
//  - the settings page carries the section as env group 'b8' with the
//    declared anchor env-gpuDiagnostics, reachable from the single
//    index (lib/settingsIndex via ENV_ROWS) in both languages, and
//    hidden under changed-only like every non-config env row.
//
// Run: node scripts/ui-reloc-1-gpu-diagnostics.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-1-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const playStage = read('components/controlPanelPlayTabStage.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const moved = read('components/controlPanelSettingsGpuDiagnostics.tsx');

// ---- Play side: the section is gone, the mount boundary is intact ---
check('play tab no longer renders GpuDiagnosticsSection', !playTab.includes('GpuDiagnosticsSection'));
check('play stage file no longer defines the section',
  !playStage.includes('GpuDiagnosticsSection') && !playStage.includes('collectGpuDiagnostics'));
check('play tab keeps Stage and CleanOutput ahead of DeferredMount',
  playTab.indexOf('<StageSection') >= 0
  && playTab.indexOf('<StageSection') < playTab.indexOf('<DeferredMount>')
  && playTab.indexOf('<CleanOutputSection') < playTab.indexOf('<DeferredMount>'));

// ---- Moved component: same behavior surface -------------------------
check('moved component exports GpuDiagnosticsSection', moved.includes('export const GpuDiagnosticsSection'));
for (const needle of [
  'collectGpuDiagnostics', 'setGpuTierOverride', 'redetectGpuTier', 'useGpuTierInfo',
  'setCpuFallbackSetting', 'useCpuFallback', 'getRaymarchDefaults', 'getMaxGpgpuTexSize',
]) {
  check(`moved component still wires ${needle}`, moved.includes(needle));
}
for (const key of ['layer2Count', 'layer3Count', 'gpgpuCount']) {
  check(`lighten action still writes ${key} via updateConfig`, moved.includes(`updateConfig('${key}'`));
}
check('moved component keeps the play.stage.* strings', moved.includes("t('play.stage.diagTitle')"));

// ---- Settings page: B8 pane -----------------------------------------
check('settings page imports the moved component',
  settingsPage.includes("from './controlPanelSettingsGpuDiagnostics'"));
const b8CaseAt = settingsPage.indexOf("case 'b8':", settingsPage.indexOf('const renderEnvGroup'));
const b5CaseAt = settingsPage.indexOf("case 'b5':", settingsPage.indexOf('const renderEnvGroup'));
check("settings page has a 'b8' env case between 'b4' and 'b5'",
  b8CaseAt > settingsPage.indexOf("case 'b4':", settingsPage.indexOf('const renderEnvGroup')) && b8CaseAt < b5CaseAt);
const b8Block = b8CaseAt >= 0 ? settingsPage.slice(b8CaseAt, b5CaseAt) : '';
check('b8 case renders the diagnostics anchor', b8Block.includes('data-settings-anchor="env-gpuDiagnostics"'));
check('b8 case renders GpuDiagnosticsSection', b8Block.includes('<GpuDiagnosticsSection'));
check("nav lists 'b8' right after 'b4'",
  // UI-RELOC-2 (2026-12-20): 'b9' now sits between 'b8' and 'b5'.
  // UI-RELOC-3 (2026-12-20): 'b10' now sits between 'b9' and 'b5'.
  // UI-RELOC-6 (2026-12-21): 'b13' now sits between 'b12' and 'b5'.
  // UI-RELOC-9 (2026-12-21): 'b16' now sits between 'b15' and 'b5'.
  // UI-RELOC-10 (2026-12-22): 'b17' now sits between 'b16' and 'b5'.
  /ENV_GROUP_IDS[^;]*'b4', 'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));

// ---- Index: declared row + search reachability ----------------------
await build({
  stdin: {
    contents: `
      export { searchSettingsIndex } from './lib/settingsIndex.ts';
      export { ENV_ROWS } from './lib/settingsDeclarations.ts';
      export { setUiLanguageNow } from './lib/i18n.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-gpuDiagnostics');
check('ENV_ROWS declares env-gpuDiagnostics as a non-config b8 row',
  !!row && row.group === 'b8' && row.configKey === null, row ? JSON.stringify(row) : 'missing');

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const q of ['GPU診断', 'GPU Diagnostics', 'gpu tier']) {
    const hit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === 'env-gpuDiagnostics');
    check(`[${lang}] "${q}" -> env-gpuDiagnostics page row`, !!hit && hit.pageTab === 'env');
  }
}
M.setUiLanguageNow('ja');
check('changed-only hides the non-config diagnostics row',
  !M.searchSettingsIndex('GPU診断', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-gpuDiagnostics'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
