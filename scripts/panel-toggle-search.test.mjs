// Panel toggles in the settings search (panel-wide index).
//
// Defect (UI-side confirmation, Sugi's decision 2026-12-06): the
// settings-page search index had no surface carrying the panel
// labels of toggles whose key has no catalog row, so they were
// findable only by exact key name — and the reveal pass, which
// matches rows by their visible label, could not land on them
// (Life System was the reported case). The Forces unit was
// fixed first (FIX-LIFE-VISIBILITY, hand-written table); Sugi
// then ordered the mechanism for the whole panel: the table is
// GENERATED from the components by
// scripts/generate-panel-toggle-index.mjs and this test pins
// its freshness and the findability of every entry.
//
// Pre-fix measurement (line-based audit, 2026-12-06): of 187
// toggle keys counted panel-wide, 159 were unreachable by their
// on-screen label. The generator's window extraction is more
// complete (it also catches label/updateConfig pairs split
// across lines): 319 keys, all of which must be reachable now.
//
// Pins: (1) the generated table equals a fresh extraction,
// (2) every entry is findable by its label's head term with the
// panel label as the result title, (3) named cases (Forces and
// beyond), (4) no duplicate results for a toggle key, (5) the
// Forces graph-view guidance from FIX-LIFE-VISIBILITY (a) is
// still in place.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractPanelToggles, buildPanelToggleEntries } from './generate-panel-toggle-index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.panel-toggle-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { searchSettingsIndex } from './lib/settingsIndex.ts';
      export { PANEL_TOGGLES } from './lib/panelToggleEntries.ts';
      export { PARAMETER_CATALOG } from './lib/parameterCatalog.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { AI_PARAM_SPECS } from './lib/aiControlCatalog.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const { searchSettingsIndex, PANEL_TOGGLES, PARAMETER_CATALOG, DEFAULT_CONFIG, AI_PARAM_SPECS } =
  await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch { /* already gone */ }

// (1) freshness: the shipped table equals a fresh extraction
const fresh = buildPanelToggleEntries(extractPanelToggles(ROOT), {
  catalogLabels: new Map(PARAMETER_CATALOG.map((e) => [e.key, e.label])),
  configKeys: new Set(Object.keys(DEFAULT_CONFIG)),
  glossByKey: new Map(AI_PARAM_SPECS.map((s) => [s.key, s.gloss])),
});
check(
  `generated table is fresh (${PANEL_TOGGLES.length} entries)`,
  JSON.stringify(fresh) === JSON.stringify(PANEL_TOGGLES),
  'run: node scripts/generate-panel-toggle-index.mjs',
);
check('every entry key is a real config key', PANEL_TOGGLES.every((e) => e.key in DEFAULT_CONFIG));

// (2) findable by the label's head term, titled with the panel label
const head = (label) => label.split('（')[0].split(' (')[0].trim();
let unreachable = 0;
for (const entry of PANEL_TOGGLES) {
  const results = searchSettingsIndex(head(entry.label), 40, null);
  const hit = results.find((r) => r.kind === 'reveal-key' && r.key === entry.key);
  if (!hit || hit.title !== entry.label) {
    unreachable += 1;
    console.log('  unreachable:', entry.key, '|', head(entry.label), hit ? `title=${JSON.stringify(hit.title)}` : 'no result');
  }
}
check(`every panel toggle is findable by its label head (${PANEL_TOGGLES.length} entries)`, unreachable === 0, `${unreachable} unreachable`);

// (3) named cases
const findKey = (q, key) => searchSettingsIndex(q, 40, null).some((r) => r.kind === 'reveal-key' && r.key === key);
check("'Life System' finds the Life System toggle", findKey('Life System', 'gpgpuAgeEnabled'));
check("'Velocity Color' finds its toggle", findKey('Velocity Color', 'gpgpuVelColorEnabled'));
check("'N-Body Gravity' finds its toggle", findKey('N-Body Gravity', 'gpgpuNBodyEnabled'));
check("'寿命' finds the Life System toggle", findKey('寿命', 'gpgpuAgeEnabled'));
check("'Ambient Dust' finds its toggle (outside Forces)", findKey('Ambient Dust', 'ambientEnabled'));

// (4) no duplicates for a toggle key
const byKeyName = searchSettingsIndex('gpgpuAgeEnabled', 40, null).filter((r) => r.kind === 'reveal-key' && r.key === 'gpgpuAgeEnabled');
check('exact key search yields exactly one result for the toggle', byKeyName.length === 1, `${byKeyName.length} results`);
check('the exact-key result is titled with the panel label', byKeyName[0]?.title === 'Life System');

// (5) Forces graph-view guidance (FIX-LIFE-VISIBILITY (a))
const forces = readFileSync(join(ROOT, 'components/controlPanelGlobalDisplayGpgpuForces.tsx'), 'utf8');
check('graph view carries the guidance text', forces.includes('スライダ設定（Life System・N-Body Gravity など）は節表示にあります。'));
check('graph view carries the back-to-section button', forces.includes('節で開く'));
check('reveal visit-switch listens for the reveal event', forces.includes("window.addEventListener('kalokagathia:reveal-setting', onReveal)"));
check('reveal visit-switch does not persist (no storage write in the listener path)', !/onReveal[\s\S]{0,400}localStorage\.setItem/.test(forces));

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASS');
process.exit(failures ? 1 : 0);
