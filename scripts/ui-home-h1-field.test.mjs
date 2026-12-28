// Unit #482 (H-1, 2026-12-23) dedicated test: the preset shelf's
// Home field — a text-only index of the Play tab's sections — and
// its settings-page S1 switch. Brief:
// expanded-ruler/brief-482-h1-home-field-20261223.md §5 (the nine
// completion conditions, fixed before implementation).
//
// Pins, by condition:
//  1. switch off -> the shelf renders exactly as before: the field
//     is behind the store's value in ControlPanelShelf, the store
//     defaults to off, and the stowed (closed) shelf branch carries
//     no field;
//  2. 案A keeps the sheet unchanged: the descriptor arrays hold the
//     21 sections in sheet order with the same render JSX (props
//     included) as the pre-#482 direct JSX, the same immediate /
//     deferred split, rendered the same way by PlayTabContent;
//  3. with the switch on, the field shows the 21 sections exactly
//     once across the 4 categories (7 / 4 / 6 / 4 in sheet order);
//     a descriptor without one of the four categories fails here;
//  4. the field sits at connection point A (heading row -> field ->
//     tab row), outside the scroll area, not gated on the shelf
//     tab, so it is visible on every tab and never scrolls;
//  5. without the open-section receiver, names are plain text —
//     no button, no keyboard stop; with it, buttons;
//  6. category names and the field's spoken name exist in ja + en;
//     section short names are prefixes of both languages' heading
//     heads; the section row wraps (no horizontal scroll);
//  7. the store fails safe to off: missing value, corrupt value,
//     throwing storage, no storage at all;
//  8. no new config keys: the switch is browser storage only — the
//     store never touches updateConfig and the ENV_ROWS row is
//     declared non-config (validate-keys itself runs in the suite);
//  9. (suite-level: ui-reloc-1..10, settings index tests and the
//     full run are recorded in the unit's implementation record.)
//
// Re-pin for unit #491 (2026-12-24), applied as part of that unit
// under the commander's disposition: #491 added the materials
// section (deferred, category perform, directly after
// pipeline-canvas), so the section pins below moved 20 -> 21
// sections (deferred 18 -> 19, perform 6 -> 7) and the materials
// entries were added to the order / render / category-order pins.
// Expectation values only; no check was removed or weakened.
//
// Run: node scripts/ui-home-h1-field.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-home-h1-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const chrome = read('components/controlPanelChrome.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const storeSrc = read('lib/homeFieldStore.ts');

// ---------- descriptor arrays (案A) ----------
const parseArray = (source, marker) => {
  const start = source.indexOf(marker);
  if (start < 0) return [];
  const end = source.indexOf('];', start);
  const body = source.slice(start, end < 0 ? undefined : end);
  const entries = [];
  let current = null;
  for (const line of body.split('\n')) {
    if (line === '  {') { current = []; continue; }
    if (line === '  },' || line === '  }') { if (current) entries.push(current.join('\n')); current = null; continue; }
    if (current) current.push(line);
  }
  return entries.map((text) => {
    const grab = (re) => (text.match(re) ?? [])[1];
    let render = (text.match(/render: (?:\(props\)|\(\)) => ([\s\S]*?),\s*$/) ?? [])[1] ?? '';
    render = render.trim();
    if (render.startsWith('(') && render.endsWith(')')) render = render.slice(1, -1).trim();
    return {
      id: grab(/\bid: '([^']+)'/),
      category: grab(/\bcategory: '([^']+)'/),
      titleId: grab(/\btitleId: '([^']+)'/),
      shortName: grab(/\bshortName: '([^']+)'/),
      deferred: grab(/\bdeferred: (true|false)/) === 'true',
      render: render.replace(/\s+/g, ' '),
    };
  });
};
const immediate = parseArray(playTab, 'export const PLAY_SECTIONS_IMMEDIATE');
const deferred = parseArray(playTab, 'export const PLAY_SECTIONS_DEFERRED');
const all = [...immediate, ...deferred];

const EXPECTED_ORDER = ['stage', 'clean-output', 'xy-pad', 'source-editor', 'state-cache', 'wedge', 'pipeline-canvas', 'materials', 'midi-control', 'osc-control', 'live-bridge', 'performance', 'export', 'csg', 'history', 'breeding', 'partial-apply', 'prompt-draft', 'graph', 'similarity', 'expression-map'];
check('(2) the arrays hold the 21 sections in sheet order',
  JSON.stringify(all.map((s) => s.id)) === JSON.stringify(EXPECTED_ORDER),
  all.map((s) => s.id).join(','));
check('(2) the immediate / deferred split is unchanged (2 immediate, 19 deferred)',
  immediate.length === 2 && deferred.length === 19
  && immediate.every((s) => s.deferred === false) && deferred.every((s) => s.deferred === true));
check('(2) PLAY_SECTIONS is the immediate list followed by the deferred list',
  playTab.includes('export const PLAY_SECTIONS: PlaySectionDescriptor[] = [')
  && playTab.includes('...PLAY_SECTIONS_IMMEDIATE') && playTab.includes('...PLAY_SECTIONS_DEFERRED'));
check('(2) PlayTabContent renders the immediate array outside and the deferred array inside the DeferredMount',
  playTab.indexOf('PLAY_SECTIONS_IMMEDIATE.map') >= 0
  && playTab.indexOf('PLAY_SECTIONS_IMMEDIATE.map') < playTab.indexOf('<DeferredMount>')
  && playTab.indexOf('<DeferredMount>') < playTab.indexOf('PLAY_SECTIONS_DEFERRED.map')
  && playTab.indexOf('PLAY_SECTIONS_DEFERRED.map') < playTab.indexOf('</DeferredMount>'));

// The render JSX of every section, exactly as the pre-#482
// PlayTabContent wrote it inline (props included).
const EXPECTED_RENDER = {
  'stage': '<StageSection config={props.config} presets={props.presets} isPublicLibrary={props.isPublicLibrary} onApplyConfig={props.onApplyConfig} />',
  'clean-output': '<CleanOutputSection />',
  'xy-pad': '<XyPadSection config={props.config} updateConfig={props.updateConfig} />',
  'source-editor': '<SourceEditorSection config={props.config} updateConfig={props.updateConfig} />',
  'state-cache': '<StateCacheSection config={props.config} isPublicLibrary={props.isPublicLibrary} />',
  'wedge': '<WedgeSection config={props.config} onApplyConfig={props.onApplyConfig} />',
  'pipeline-canvas': '<PipelineCanvasSection config={props.config} updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />',
  'materials': '<MaterialCatalogSection config={props.config} updateConfig={props.updateConfig} />',
  'midi-control': '<MidiSection config={props.config} updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} presets={props.presets} activePresetId={props.activePresetId} onLoadPreset={props.onLoadPreset} onRandomize={props.onRandomize} presetSequence={props.presetSequence} activeSequenceItemId={props.activeSequenceItemId} isSequencePlaying={props.isSequencePlaying} sequenceLoopEnabled={props.sequenceLoopEnabled} onLoadSequenceItem={props.onLoadSequenceItem} onStartSequencePlayback={props.onStartSequencePlayback} onStopSequencePlayback={props.onStopSequencePlayback} />',
  'osc-control': '<OscSection updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />',
  'live-bridge': '<Ki11BridgeSection config={props.config} updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />',
  'performance': '<PerformanceSection config={props.config} onApplyConfig={props.onApplyConfig} onApplyConfigSilent={props.onApplyConfigSilent} />',
  'export': '<ExportSection captureRef={props.pointCloudCaptureRef} config={props.config} updateConfig={props.updateConfig} />',
  'csg': '<CsgSection config={props.config} updateConfig={props.updateConfig} />',
  'history': '<HistorySection entries={props.configHistoryEntries} config={props.config} onApplyConfig={props.onApplyConfig} onClearConfigHistory={props.onClearConfigHistory} />',
  'breeding': '<BreedingSection presets={props.presets} config={props.config} isPublicLibrary={props.isPublicLibrary} onApplyConfig={props.onApplyConfig} onSaveBredPreset={props.onSaveBredPreset} />',
  'partial-apply': '<PartialApplySection presets={props.presets} config={props.config} isPublicLibrary={props.isPublicLibrary} onApplyConfig={props.onApplyConfig} onSaveBredPreset={props.onSaveBredPreset} />',
  'prompt-draft': '<PromptDraftSection config={props.config} presets={props.presets} isPublicLibrary={props.isPublicLibrary} onApplyConfig={props.onApplyConfig} onSaveBredPreset={props.onSaveBredPreset} />',
  'graph': '<GraphSection config={props.config} updateConfig={props.updateConfig} updateMotionArray={props.updateMotionArray} isPublicLibrary={props.isPublicLibrary} />',
  'similarity': '<SimilaritySection presets={props.presets} activePresetId={props.activePresetId} onLoadPreset={props.onLoadPreset} />',
  'expression-map': '<ExpressionMap config={props.config} presets={props.presets} isPublicLibrary={props.isPublicLibrary} onSaveBredPreset={props.onSaveBredPreset} />',
};
for (const section of all) {
  check(`(2) ${section.id}: render JSX is the pre-#482 inline JSX (props unchanged)`,
    section.render === EXPECTED_RENDER[section.id], section.render.slice(0, 90));
}

// ---------- categories (condition 3) ----------
const CATEGORIES = ['perform', 'edit', 'create', 'output'];
check('(3) every section carries one of the four categories',
  all.every((s) => CATEGORIES.includes(s.category)),
  all.filter((s) => !CATEGORIES.includes(s.category)).map((s) => `${s.id}:${s.category}`).join(','));
const countBy = (id) => all.filter((s) => s.category === id).length;
check('(3) category counts are perform 7 / edit 4 / create 6 / output 4',
  countBy('perform') === 7 && countBy('edit') === 4 && countBy('create') === 6 && countBy('output') === 4,
  CATEGORIES.map((c) => `${c}=${countBy(c)}`).join(' '));
check('(3) section ids are unique (each section appears exactly once)',
  new Set(all.map((s) => s.id)).size === 21);
const inCategoryOrder = (id) => all.filter((s) => s.category === id).map((s) => s.id);
check('(3) sections inside a category follow sheet order',
  JSON.stringify(inCategoryOrder('perform')) === JSON.stringify(['stage', 'xy-pad', 'materials', 'midi-control', 'osc-control', 'live-bridge', 'performance'])
  && JSON.stringify(inCategoryOrder('edit')) === JSON.stringify(['source-editor', 'pipeline-canvas', 'csg', 'graph'])
  && JSON.stringify(inCategoryOrder('create')) === JSON.stringify(['wedge', 'breeding', 'partial-apply', 'prompt-draft', 'similarity', 'expression-map'])
  && JSON.stringify(inCategoryOrder('output')) === JSON.stringify(['clean-output', 'state-cache', 'export', 'history']));

// ---------- the field component (conditions 1, 4, 5, 6) ----------
const fieldStart = chrome.indexOf('export const ControlPanelHomeField');
const fieldEnd = chrome.indexOf('export const ControlPanelShelf');
const field = fieldStart >= 0 ? chrome.slice(fieldStart, fieldEnd) : '';
check('(4) ControlPanelHomeField exists in controlPanelChrome.tsx', field.length > 0);
check('(3) the field reads the shared PLAY_SECTIONS list (案A: one array for sheet and field)',
  field.includes('PLAY_SECTIONS.filter'));
check('(1) the category row reuses TextSeg (brief §1)',
  field.includes('<TextSeg') && field.includes('HOME_FIELD_CATEGORIES'));
check('(6) the field group carries the field spoken name as its aria-label',
  field.includes("aria-label={t('home.fieldLabel')}"));
check('(6) the section row wraps and never scrolls horizontally',
  field.includes('flex flex-wrap') && !field.includes('overflow-x'));
check('(5) without the receiver the names are plain spans; with it, buttons reporting the section id',
  field.includes('onOpenSection ? (') && field.includes('<button') && field.includes('onClick={() => onOpenSection(section.id)}')
  && field.includes('<span') && field.includes('data-testid={`home-field-section-${section.id}`}'));
check('(5) the field sets no tabIndex of its own (plain names are not keyboard stops)',
  !field.includes('tabIndex'));
check('(1) the first category shown is perform (演奏)',
  field.includes("React.useState<PlaySectionCategory>('perform')"));

// ---------- the shelf insertion (conditions 1, 4) ----------
const shelfStart = chrome.indexOf('export const ControlPanelShelf');
const shelf = shelfStart >= 0 ? chrome.slice(shelfStart) : '';
check('(1) the shelf reads the switch through the store hook',
  shelf.includes('const homeFieldEnabled = useHomeFieldEnabled();'));
check('(1) the field renders only when the switch is on',
  shelf.includes('{homeFieldEnabled && <ControlPanelHomeField onOpenSection={onOpenHomeSection} />}'));
const stowedStart = shelf.indexOf('if (!open)');
const stowedEnd = stowedStart >= 0 ? shelf.indexOf('\n  return (', stowedStart) : -1;
const stowedBranch = stowedStart >= 0 && stowedEnd > stowedStart ? shelf.slice(stowedStart, stowedEnd) : '';
check('(4) the stowed (closed) shelf branch carries no field',
  stowedBranch.length > 0 && !stowedBranch.includes('HomeField'));
const headingAt = shelf.indexOf('testid="shelf-close"');
const fieldAt = shelf.indexOf('{homeFieldEnabled && <ControlPanelHomeField');
const tablistAt = shelf.indexOf('role="tablist"');
const scrollAt = shelf.indexOf('overflow-y-auto');
check('(4) the field sits at connection point A: after the heading row, before the tab row, outside the scroll area',
  headingAt >= 0 && fieldAt > headingAt && tablistAt > fieldAt && scrollAt > fieldAt,
  `heading=${headingAt} field=${fieldAt} tablist=${tablistAt} scroll=${scrollAt}`);
const betweenHeadingAndField = shelf.slice(headingAt, fieldAt);
check('(4) the field is not gated on the shelf tab (visible on every tab)',
  !betweenHeadingAndField.includes('shelfTab ==='));

// ---------- the settings S1 row (conditions 7, 8) ----------
const s1Start = settingsPage.indexOf("case 's1':", settingsPage.indexOf('const renderEnvGroup'));
const s1End = settingsPage.indexOf("case 's2':", s1Start);
const s1 = s1Start >= 0 ? settingsPage.slice(s1Start, s1End) : '';
check('(8) the S1 pane renders the env-homeField row',
  s1.includes('data-settings-anchor="env-homeField"'));
check('(8) the row is a TextOptions on/off switch writing through the store (no config key)',
  s1.includes("label={t('settings.homeFieldLabel')}") && s1.includes('saveHomeFieldEnabled(value === \'on\')')
  && s1.includes("{t('settings.homeFieldNote')}"));
check('(8) the settings page takes its switch state from the store hook',
  settingsPage.includes('const homeFieldEnabled = useHomeFieldEnabled();'));

// ---------- bundled behavior (conditions 3, 6, 7, 8) ----------
await build({
  stdin: {
    contents: `
      export { loadHomeFieldEnabled, saveHomeFieldEnabled, HOME_FIELD_STORAGE_KEY } from './lib/homeFieldStore.ts';
      export { ENV_ROWS } from './lib/settingsDeclarations.ts';
      export { UI_STRINGS } from './lib/uiStrings.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-homeField');
check('(8) ENV_ROWS declares env-homeField as a non-config s1 row labelled by the switch name',
  !!row && row.group === 's1' && row.configKey === null && row.labelId === 'settings.homeFieldLabel',
  row ? JSON.stringify(row) : 'missing');

for (const id of ['home.fieldLabel', 'home.categoryPerform', 'home.categoryEdit', 'home.categoryCreate', 'home.categoryOutput', 'settings.homeFieldLabel', 'settings.homeFieldNote']) {
  check(`(6) uiStrings ${id} exists in ja and en`,
    Boolean(M.UI_STRINGS[id]?.ja) && Boolean(M.UI_STRINGS[id]?.en));
}
check('(6) the four category labels are the plan’s four categories',
  M.UI_STRINGS['home.categoryPerform'].ja === '演奏' && M.UI_STRINGS['home.categoryEdit'].ja === '編集'
  && M.UI_STRINGS['home.categoryCreate'].ja === '生成・探索' && M.UI_STRINGS['home.categoryOutput'].ja === '記録・出力');

// short names are prefixes of the heading in both languages (the
// PLAY_SECTION_ENTRIES convention), so the field's names track the
// sheet's headings.
for (const section of all) {
  const heading = M.UI_STRINGS[section.titleId];
  check(`(6) ${section.id}: short name is a prefix of the ja + en heading heads`,
    !!heading && heading.ja.toLowerCase().startsWith(section.shortName.toLowerCase())
    && heading.en.toLowerCase().startsWith(section.shortName.toLowerCase()),
    heading ? `${heading.ja} / ${heading.en}` : 'missing titleId');
}

// store behavior: drive load/save against stub storage shapes.
const withStorage = (stub, fn) => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  const prev = globalThis.localStorage;
  if (stub === undefined) delete globalThis.localStorage; else globalThis.localStorage = stub;
  try { return fn(); } finally {
    if (had) globalThis.localStorage = prev; else delete globalThis.localStorage;
  }
};
const memStorage = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map),
  };
};
check('(7) no storage at all reads as off', withStorage(undefined, () => M.loadHomeFieldEnabled()) === false);
check('(7) no stored value reads as off', withStorage(memStorage(), () => M.loadHomeFieldEnabled()) === false);
check('(7) a corrupt stored value reads as off',
  withStorage(memStorage({ [M.HOME_FIELD_STORAGE_KEY]: 'banana' }), () => M.loadHomeFieldEnabled()) === false);
check('(7) a throwing storage reads as off',
  withStorage({ getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } },
    () => M.loadHomeFieldEnabled()) === false);
check('(7) the stored value on reads as on',
  withStorage(memStorage({ [M.HOME_FIELD_STORAGE_KEY]: 'on' }), () => M.loadHomeFieldEnabled()) === true);
const saveStorage = memStorage();
const savedOk = withStorage(saveStorage, () => {
  M.saveHomeFieldEnabled(true);
  const on = saveStorage.dump()[M.HOME_FIELD_STORAGE_KEY];
  M.saveHomeFieldEnabled(false);
  return on === 'on' && saveStorage.dump()[M.HOME_FIELD_STORAGE_KEY] === 'off';
});
check('(7) save writes the on/off strings under the one key', savedOk === true);
check('(8) the store never writes config (no updateConfig anywhere in it)',
  !storeSrc.includes('updateConfig'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
