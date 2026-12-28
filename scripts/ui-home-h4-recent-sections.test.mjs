// Unit #485 (H-4, 2026-12-24) dedicated test: the shelf Home
// field's "よく使う" row — sections opened from the field are
// recorded into the shared recent-items list (kind 'section')
// and shown most-recent first. Brief:
// expanded-ruler/brief-485-h4-recent-sections-20261224.md §6
// (the five completion conditions) and §4 (the fourteen
// dispositions).
//
// Pins, by condition:
//  1. three sections opened from the field list in reverse
//     order; the same section opened twice stays one item —
//     recorded at the lib layer (recordRecentItem kind
//     'section': order + dedup), and the recording call site is
//     the H-2 handler, gated on acceptance, before the reveal;
//  2. the favorites tab never sees section records: its three
//     reads all pass the explicit four-kind list, so within the
//     shared cap the tab's count and order are untouched by
//     section records and no section reaches applyRecent's
//     macro branch. (The shared 12-item cap itself — sections
//     competing with the existing kinds — is brief §2's known
//     constraint and is pinned as such at the lib layer.)
//  3. the order survives a reload (the list is re-read from
//     storage verbatim); unknown section ids stay in storage
//     but drop out of the field's derivation, and broken stored
//     values are dropped by the load guard without breaking
//     the screen; with the field switch off nothing records
//     (the only section recording call site is the field's
//     receiver handler, and the field renders only behind the
//     switch);
//  4. the existing four kinds record and re-apply exactly as
//     before (lib behaviour + the tab's apply branches), and
//     the row's name and the rows' names follow the UI language
//     (the row name is a uiStrings key; row names come from
//     PLAY_SECTIONS via the descriptor, never the stored label);
//  5. (suite-level: this dedicated test, the related tests and
//     the full run are recorded in the unit's implementation
//     record; validate-keys runs in the suite and pins the
//     no-new-config-keys part.)
//
// The field's derivation is pinned statically (the suite's
// convention for components) and its data-layer semantics are
// exercised here against real storage contents.
//
// Run: node scripts/ui-home-h4-recent-sections.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-home-h4-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const recentItemsSrc = read('lib/recentItems.ts');
const playTab = read('components/controlPanelPlayTab.tsx');
const chrome = read('components/controlPanelChrome.tsx');
const panel = read('components/ControlPanel.tsx');
const shelf = read('components/controlPanelPlayTabShelf.tsx');

// The 21 section ids, from the shared descriptor list.
const sectionIds = [];
for (const m of playTab.matchAll(/\bid: '([^']+)',\n\s+category: '[^']+',\n\s+titleId: '([^']+)'/g)) {
  sectionIds.push(m[1]);
}
check('(1) the shared list still holds 21 sections', sectionIds.length === 21, `${sectionIds.length}`);

// ---------- lib/recentItems: the kind and the read filter ----------
check("(1) the kind union gains 'section'",
  recentItemsSrc.includes("export type RecentItemKind = 'preset' | 'generated' | 'mode' | 'macro' | 'section';"));
check('(1) the load guard accepts section records',
  recentItemsSrc.includes("item.kind === 'section'"));
check('(2) the storage key and the shared cap are unchanged (brief §2)',
  recentItemsSrc.includes("RECENT_ITEMS_STORAGE_KEY = 'kalokagathia.recentPresets.v1'")
  && recentItemsSrc.includes('RECENT_ITEMS_LIMIT = 12'));
check('(2) loadRecentItems takes an explicit kinds list and filters by it',
  recentItemsSrc.includes('loadRecentItems = (kinds?: readonly RecentItemKind[]): RecentItem[] =>')
  && recentItemsSrc.includes('items.filter((item) => kinds.includes(item.kind))'));

// ---------- the recording call site (conditions 1, 3) ----------
const handlerStart = panel.indexOf('const handleOpenHomeSection');
const handlerEnd = handlerStart >= 0 ? panel.indexOf('[dispatchReveal]', handlerStart) : -1;
const handler = handlerStart >= 0 && handlerEnd > handlerStart ? panel.slice(handlerStart, handlerEnd) : '';
check('(1) the H-2 handler records the section with the resolved heading as label',
  handler.includes("recordRecentItem({ kind: 'section', id: sectionId, label: detail.label });"));
check('(1) the recording is gated on acceptance and precedes the reveal',
  handler.indexOf("recordRecentItem({ kind: 'section'") > handler.indexOf('const detail = buildPlaySectionReveal(sectionId);')
  && handler.indexOf("recordRecentItem({ kind: 'section'") < handler.indexOf('if (detail) dispatchReveal(detail);')
  && handler.includes('if (detail) recordRecentItem('));
const dispatchStart = panel.indexOf('const dispatchReveal');
const dispatchEnd = dispatchStart >= 0 ? panel.indexOf('const handleSettingsRevealEntry', dispatchStart) : -1;
const dispatch = dispatchStart >= 0 && dispatchEnd > dispatchStart ? panel.slice(dispatchStart, dispatchEnd) : '';
check('(1) the shared reveal path itself records nothing (brief §1-2)',
  dispatch.length > 0 && !dispatch.includes('recordRecentItem'));
check("(3) the section recording exists exactly once in ControlPanel (the field's receiver handler)",
  panel.split("recordRecentItem({ kind: 'section'").length - 1 === 1);
check('(3) with the switch off the field never renders, so nothing records (brief §5)',
  chrome.includes('{homeFieldEnabled && <ControlPanelHomeField onOpenSection={onOpenHomeSection} />'));

// ---------- the field's frequent row (conditions 1, 3, 4) ----------
const fieldStart = chrome.indexOf('export const ControlPanelHomeField');
const fieldEnd = chrome.indexOf('export const ControlPanelShelf');
const field = fieldStart >= 0 ? chrome.slice(fieldStart, fieldEnd) : '';
check('(4) the row is named by the determined uiStrings key',
  field.includes("{ value: 'recent', label: t('home.categoryFrequent') }"));
const deriveStart = chrome.indexOf('const deriveHomeFieldRecentSections');
const deriveEnd = deriveStart >= 0 ? chrome.indexOf('export const ControlPanelHomeField', deriveStart) : -1;
const derive = deriveStart >= 0 && deriveEnd > deriveStart ? chrome.slice(deriveStart, deriveEnd) : '';
check('(1) the derivation reads the shared list and keeps section records only',
  derive.length > 0
  && derive.includes('loadRecentItems()')
  && derive.includes("if (item.kind !== 'section') continue;"));
check('(3) ids the section list no longer holds drop out of the display derivation',
  derive.includes('PLAY_SECTIONS.find((entry) => entry.id === item.id)')
  && derive.includes('if (section) out.push(section);'));
check('(1) the row shows at most 6 records (brief §4-5)',
  chrome.includes('HOME_FIELD_RECENT_LIMIT = 6')
  && derive.includes('if (out.length >= HOME_FIELD_RECENT_LIMIT) break;'));
check('(4) row names come from the section list, never the stored label',
  !field.includes('item.label')
  && field.includes('{section.shortName}')
  && field.includes('aria-label={t(section.titleId)}'));
check('(1) the snapshot is re-taken on row re-selection, not on click (brief §4-6)',
  field.includes('React.useState<PlaySectionDescriptor[]>(deriveHomeFieldRecentSections)')
  && field.includes('setRecentSections(deriveHomeFieldRecentSections())')
  && !field.includes('subscribeRecentItems'));
check('(3) an empty record list keeps the row and shows the empty note (brief §4-7)',
  field.includes("t('home.recentEmpty')"));
check('(1) recent rows report through the same receiver as category rows',
  field.includes('{recentSections.map(renderSectionRow)}')
  && field.includes('{sections.map(renderSectionRow)}')
  && field.includes('onClick={() => onOpenSection(section.id)}'));

// ---------- the favorites tab read side (conditions 2, 4) ----------
const favStart = shelf.indexOf('export const ShelfFavorites');
const favEnd = shelf.indexOf('export const PIN_STORAGE_KEY');
const fav = favStart >= 0 ? shelf.slice(favStart, favEnd) : '';
check('(2) the tab names the four kinds it can re-apply, sections excluded',
  shelf.includes("const FAVORITE_RECENT_KINDS: readonly RecentItemKind[] = ['preset', 'generated', 'mode', 'macro'];"));
check('(2) every read in the tab passes the kind list (no unfiltered read remains)',
  shelf.split('loadRecentItems(FAVORITE_RECENT_KINDS)').length - 1 === 3
  && !shelf.includes('loadRecentItems()'));
check('(4) the re-apply branches for the four kinds are untouched',
  fav.includes("if (item.kind === 'preset') onLoadPreset(item.id);")
  && fav.includes("else if (item.kind === 'generated') void onLoadGeneratedPreset?.(item.id);")
  && fav.includes("else if (item.kind === 'mode') onApplyMode(")
  && fav.includes('else onApplyMacro(item.id, item.macroPosition ?? 0.5);'));

// ---------- runtime: storage stubs, then the bundled lib ----------
const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: (key) => { store.delete(key); },
};
globalThis.window = {
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};

await build({
  stdin: {
    contents: `
      export { recordRecentItem, loadRecentItems, RECENT_ITEMS_STORAGE_KEY, RECENT_ITEMS_LIMIT } from './lib/recentItems.ts';
      export { t, setUiLanguageNow } from './lib/i18n.ts';
      export { UI_STRINGS } from './lib/uiStrings.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const KEY = M.RECENT_ITEMS_STORAGE_KEY;
const sectionsOf = (items) => items.filter((item) => item.kind === 'section').map((item) => item.id);
const FAV_KINDS = ['preset', 'generated', 'mode', 'macro'];

// (1) three sections opened in order list in reverse order; a
// repeat open stays one item, moved to the front.
store.clear();
M.recordRecentItem({ kind: 'section', id: 'stage', label: 'Stage' });
M.recordRecentItem({ kind: 'section', id: 'wedge', label: 'Wedge' });
M.recordRecentItem({ kind: 'section', id: 'csg', label: 'CSG' });
check('(1) three opened sections list most-recent first',
  JSON.stringify(sectionsOf(M.loadRecentItems())) === JSON.stringify(['csg', 'wedge', 'stage']),
  JSON.stringify(sectionsOf(M.loadRecentItems())));
M.recordRecentItem({ kind: 'section', id: 'wedge', label: 'Wedge' });
const afterRepeat = sectionsOf(M.loadRecentItems());
check('(1) the same section opened twice stays one item, at the front',
  JSON.stringify(afterRepeat) === JSON.stringify(['wedge', 'csg', 'stage']),
  JSON.stringify(afterRepeat));

// (3) reload: the stored JSON re-read verbatim reproduces the order.
const rawStored = JSON.parse(store.get(KEY));
check('(3) the records persist in storage in display order',
  JSON.stringify(rawStored.filter((item) => item.kind === 'section').map((item) => item.id))
    === JSON.stringify(['wedge', 'csg', 'stage']));
store.set(KEY, JSON.stringify(rawStored));
check('(3) a fresh read after reload reproduces the same order',
  JSON.stringify(sectionsOf(M.loadRecentItems())) === JSON.stringify(['wedge', 'csg', 'stage']));

// (2) the favorites data (four-kind read) is untouched by section
// records within the shared cap, and carries no sections.
store.clear();
M.recordRecentItem({ kind: 'preset', id: 'p-one', label: 'P1' });
M.recordRecentItem({ kind: 'generated', id: 'g-one', label: 'G1' });
M.recordRecentItem({ kind: 'mode', id: 'perspective', label: '3D (Persp)' });
M.recordRecentItem({ kind: 'macro', id: 'm-one', label: 'M1', macroPosition: 0.25 });
const favBefore = M.loadRecentItems(FAV_KINDS);
M.recordRecentItem({ kind: 'section', id: 'stage', label: 'Stage' });
M.recordRecentItem({ kind: 'section', id: 'wedge', label: 'Wedge' });
M.recordRecentItem({ kind: 'section', id: 'csg', label: 'CSG' });
const favAfter = M.loadRecentItems(FAV_KINDS);
check('(2) section records leave the favorites count and order unchanged',
  JSON.stringify(favAfter) === JSON.stringify(favBefore),
  `before=${favBefore.length} after=${favAfter.length}`);
check('(2) the favorites read contains no section records',
  favAfter.every((item) => item.kind !== 'section'));

// (4) the existing four kinds behave exactly as before: dedup by
// kind+id, macro position carried through.
check('(4) macro position survives the round trip',
  favAfter.find((item) => item.kind === 'macro')?.macroPosition === 0.25);
M.recordRecentItem({ kind: 'preset', id: 'p-one', label: 'P1' });
const favDedup = M.loadRecentItems(FAV_KINDS);
check('(4) re-recording a preset keeps one item, moved to the front',
  favDedup.filter((item) => item.id === 'p-one').length === 1 && favDedup[0].id === 'p-one');

// (2/§2) the shared cap: 12 items across all kinds, oldest out —
// sections compete with the existing kinds (known constraint).
store.clear();
for (let i = 0; i < 10; i += 1) M.recordRecentItem({ kind: 'preset', id: `p-${i}`, label: `P${i}` });
for (let i = 0; i < 5; i += 1) M.recordRecentItem({ kind: 'section', id: sectionIds[i], label: sectionIds[i] });
const capped = M.loadRecentItems();
check('(2) the whole list is capped at 12 across kinds (brief §2)',
  M.RECENT_ITEMS_LIMIT === 12 && capped.length === 12, `${capped.length}`);
check('(2) the oldest records are the ones evicted by the shared cap',
  !capped.some((item) => item.id === 'p-0') && !capped.some((item) => item.id === 'p-2')
  && capped.some((item) => item.id === 'p-9'));

// (3) broken stored values and unknown ids: the guard drops the
// malformed, the unknown section id stays stored but drops out
// of the field's derivation (replicated here on real contents).
store.set(KEY, JSON.stringify([
  { kind: 'section', id: 'no-such-section', label: 'Ghost', at: 5 },
  { kind: 'sectoin', id: 'stage', label: 'Typo kind', at: 4 },
  { kind: 'section', id: 'stage', at: 3 },
  { kind: 'section', id: 42, label: 'Bad id', at: 2 },
  'garbage',
  null,
  { kind: 'section', id: 'wedge', label: 'Wedge', at: 1 },
]));
const guarded = M.loadRecentItems();
check('(3) broken values and unknown kinds are dropped at load',
  JSON.stringify(guarded.map((item) => item.id)) === JSON.stringify(['no-such-section', 'wedge']),
  JSON.stringify(guarded.map((item) => item.id)));
const derived = [];
for (const item of guarded) {
  if (item.kind !== 'section') continue;
  if (sectionIds.includes(item.id)) derived.push(item.id);
  if (derived.length >= 6) break;
}
check('(3) an id outside the section list stays stored but leaves the display',
  guarded.some((item) => item.id === 'no-such-section')
  && JSON.stringify(derived) === JSON.stringify(['wedge']));
store.set(KEY, '{"not":"an array"}');
check('(3) a non-array stored value reads as empty', M.loadRecentItems().length === 0);
store.set(KEY, 'not json');
check('(3) an unparseable stored value reads as empty', M.loadRecentItems().length === 0);

// (1/§4-5) the derivation cap at the data layer: eight recorded
// sections derive to the first six, in order.
store.clear();
for (let i = 0; i < 8; i += 1) M.recordRecentItem({ kind: 'section', id: sectionIds[i], label: sectionIds[i] });
const derivedCapped = sectionsOf(M.loadRecentItems()).slice(0, 6);
check('(1) eight recorded sections derive to the newest six',
  JSON.stringify(derivedCapped) === JSON.stringify(sectionIds.slice(0, 8).reverse().slice(0, 6)),
  JSON.stringify(derivedCapped));

// (4) strings: the row name and the empty note exist in both
// languages and resolve through t().
check('(4) the row name is よく使う / Frequent (brief §4-8)',
  M.UI_STRINGS['home.categoryFrequent']?.ja === 'よく使う'
  && M.UI_STRINGS['home.categoryFrequent']?.en === 'Frequent');
check('(4) the empty note exists in both languages (brief §4-7)',
  M.UI_STRINGS['home.recentEmpty']?.ja === 'まだ記録がありません'
  && typeof M.UI_STRINGS['home.recentEmpty']?.en === 'string'
  && M.UI_STRINGS['home.recentEmpty'].en.length > 0);
for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  check(`(4) ${lang}: the row name and empty note resolve through t()`,
    M.t('home.categoryFrequent') === M.UI_STRINGS['home.categoryFrequent'][lang]
    && M.t('home.recentEmpty') === M.UI_STRINGS['home.recentEmpty'][lang]);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
