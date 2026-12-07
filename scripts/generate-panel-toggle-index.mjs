// Generate lib/panelToggleEntries.ts from the panel components.
//
// The settings search index needs the label each toggle shows on
// screen: catalog rows carry their own labels, but toggles whose
// key has no catalog row were findable only by exact key name,
// and the panel reveal pass (which matches rows by their visible
// label) could not land on them. This generator extracts every
// literal-label Toggle wired to updateConfig from components/*.tsx
// and writes the key -> label table the search index consumes.
//
// Run: node scripts/generate-panel-toggle-index.mjs
// The freshness of the generated file is pinned by
// scripts/panel-toggle-search.test.mjs — regenerate after adding
// or renaming a toggle.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/** Load the ja label of every entry in lib/uiStrings.ts, keyed by
 *  string id. The F1 deep-dictionary migration (F1-U1-GLOBAL,
 *  2026-12-07) moved the Global panel labels behind t('global.…')
 *  references; the extractor resolves those references through
 *  this table so a migrated toggle keeps the exact label it shows
 *  on screen (the dictionary ja text is the pre-migration literal,
 *  verbatim). Resolution covers every namespace in the dictionary
 *  (global.*, settings.*, chrome.*, …): F1-U1 scoped it to global.*
 *  — the surface that unit migrated — and FIX-PANEL-INDEX-DICT-SCOPE
 *  (2026-12-07) generalized it, which brought in the settings-page
 *  toggles behind settings.* references (migrated by the earlier
 *  stage-7 pass, before this mechanism existed) that had never
 *  entered the table. Entries are read in file order, matching the
 *  spread order of UI_STRINGS itself, so a duplicated id resolves
 *  to the same text the runtime would show. */
export function loadDictionaryLabels(root) {
  const labels = new Map();
  let src = '';
  try {
    src = readFileSync(join(root, 'lib', 'uiStrings.ts'), 'utf8');
  } catch { /* no dictionary — literal extraction only */ }
  const re = /'([A-Za-z0-9_.]+)':\s*\{\s*ja:\s*'((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    labels.set(m[1], m[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
  }
  return labels;
}

/** Extract literal-label Toggles wired to updateConfig.
 *  Returns Map<key, Map<label, count>>. A Toggle's label and its
 *  updateConfig call can sit on different lines, so the scan runs
 *  from `<Toggle` to the element's closing `/>`. A label given as
 *  label={t('…')} is resolved through lib/uiStrings.ts (see
 *  loadDictionaryLabels); an unresolvable reference is skipped,
 *  exactly like a label the literal scan cannot see. */
export function extractPanelToggles(root) {
  const found = new Map();
  const dictLabels = loadDictionaryLabels(root);
  const dir = join(root, 'components');
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.tsx')) continue;
    const src = readFileSync(join(dir, name), 'utf8');
    let i = 0;
    while (true) {
      const at = src.indexOf('<Toggle', i);
      if (at < 0) break;
      const close = src.indexOf('/>', at);
      const win = src.slice(at, close < 0 ? at + 1500 : close + 2);
      const lm = win.match(/label="([^"]+)"/);
      const km = win.match(/updateConfig\('([A-Za-z0-9]+)'/);
      let label = lm ? lm[1] : null;
      if (label === null) {
        const tm = win.match(/label=\{\s*t\(\s*'([^']+)'/) ?? win.match(/label=\{\s*t\(\s*"([^"]+)"/);
        if (tm && dictLabels.has(tm[1])) label = dictLabels.get(tm[1]);
      }
      if (label !== null && km) {
        if (!found.has(km[1])) found.set(km[1], new Map());
        const labels = found.get(km[1]);
        labels.set(label, (labels.get(label) ?? 0) + 1);
      }
      i = at + 7;
    }
  }
  return found;
}

/** Build the entry list from an extraction: one entry per key,
 *  the most-used label as the title (ties broken alphabetically),
 *  every other label, the Japanese part of each label, and the AI
 *  gloss as extra searchable words. */
export function buildPanelToggleEntries(extracted, { catalogLabels, configKeys, glossByKey }) {
  const entries = [];
  for (const key of [...extracted.keys()].sort()) {
    // Catalog keys are covered by their catalog row — except
    // when the panel shows a different label than the catalog:
    // then the panel label needs its own entry or the reveal
    // (which matches the visible label) cannot land.
    if (catalogLabels.has(key)
      && [...extracted.get(key).keys()].every((label) => label === catalogLabels.get(key))) continue;
    if (!configKeys.has(key)) continue;
    const labels = [...extracted.get(key).entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const label = labels[0][0];
    const words = new Set();
    for (const [other] of labels) {
      if (other !== label) words.add(other);
      const ja = other.match(/（([^）]*)）/)?.[1];
      if (ja) words.add(ja);
    }
    const gloss = glossByKey.get(key);
    if (gloss) words.add(gloss);
    const entry = { key, label };
    if (words.size) entry.words = [...words].sort();
    entries.push(entry);
  }
  return entries;
}

export function renderPanelToggleEntries(entries) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const lines = entries.map((e) => {
    const w = e.words ? `, words: [${e.words.map((x) => `'${esc(x)}'`).join(', ')}]` : '';
    return `  { key: '${e.key}', label: '${esc(e.label)}'${w} },`;
  });
  return `/**
 * GENERATED by scripts/generate-panel-toggle-index.mjs — do not
 * edit by hand. Regenerate after adding or renaming a toggle;
 * scripts/panel-toggle-search.test.mjs pins the freshness.
 *
 * Panel toggle entries for the settings search index: the label
 * each non-catalog toggle shows on screen, so the settings page
 * search finds it in the words on screen and the panel reveal
 * pass — which matches rows by their visible label — can land
 * on it. \`words\` holds extra searchable text (alternate labels
 * for the same key, the Japanese part of the label, the AI
 * gloss); the label and the key are always searched too.
 */
export interface PanelToggleEntry {
  key: string;
  label: string;
  words?: string[];
}

export const PANEL_TOGGLES: PanelToggleEntry[] = [
${lines.join('\n')}
];
`;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { build } = await import('esbuild');
  const bundlePath = join(root, 'scripts', `.gen-panel-toggle-${process.pid}.mjs`);
  await build({
    stdin: {
      contents: `
        export { PARAMETER_CATALOG } from './lib/parameterCatalog.ts';
        export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
        export { AI_PARAM_SPECS } from './lib/aiControlCatalog.ts';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: bundlePath, logLevel: 'silent',
  });
  const { PARAMETER_CATALOG, DEFAULT_CONFIG, AI_PARAM_SPECS } = await import(bundlePath);
  const { unlinkSync } = await import('node:fs');
  try { unlinkSync(bundlePath); } catch { /* already gone */ }
  const entries = buildPanelToggleEntries(extractPanelToggles(root), {
    catalogLabels: new Map(PARAMETER_CATALOG.map((e) => [e.key, e.label])),
    configKeys: new Set(Object.keys(DEFAULT_CONFIG)),
    glossByKey: new Map(AI_PARAM_SPECS.map((s) => [s.key, s.gloss])),
  });
  writeFileSync(join(root, 'lib', 'panelToggleEntries.ts'), renderPanelToggleEntries(entries));
  console.log(`wrote lib/panelToggleEntries.ts with ${entries.length} entries`);
}
