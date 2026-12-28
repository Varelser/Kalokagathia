// Unit #483 (H-2, 2026-12-24) dedicated test: the shelf Home
// field's section rows open their section through the existing
// reveal path. Brief:
// expanded-ruler/brief-483-h2-reveal-path-20261223.md §4 (the
// eight completion conditions, fixed before implementation).
//
// Pins, by condition:
//  1. with the field on, every section row is a button whose click
//     reports the section id up the one chain — field button ->
//     shelf forwarding -> ControlPanel handler -> dispatchReveal —
//     and the button's accessible name is the section's full
//     heading text;
//  2. firing stays on the single dispatchReveal path: exactly one
//     reveal-event dispatch site in ControlPanel, and the new
//     builder assembles the detail only (no event, no stash);
//  3. labels are the titleId resolved in the current UI language
//     and equal the fixed heading table
//     (expanded-ruler/h2-heading-strings-agy-20261223.md §1) for
//     all 21 sections in both languages; the builder never uses
//     short names or a fixed one-language string;
//  4. deferred sections need no pre-mount: the receiver
//     (controlPanelTabs tryReveal) keeps its three layers — timed
//     retries, MutationObserver, 10s stash — and the new code adds
//     no deferred-specific handling;
//  5. with the switch off nothing changes: ControlPanel passes the
//     receiver unconditionally (it never reads the switch), the
//     field still renders only behind the switch in the shelf, and
//     PlayTabContent's rendering is untouched;
//  6. both languages hit the receiver's first stage (exact match):
//     every resolved label equals its heading text exactly, is at
//     most 60 chars, and is unique among the 21 in its language;
//  7. no new config keys and no persisted state: the new blocks
//     touch neither updateConfig nor any storage (validate-keys
//     itself runs in the suite);
//  8. (suite-level: the dedicated test itself, the related tests
//     and the full run are recorded in the unit's implementation
//     record.)
//
// Re-pin for unit #491 (2026-12-24), applied as part of that unit
// under the commander's disposition: #491 added the materials
// section (titleId play.materials.title, directly after
// pipeline-canvas), so the fixed table below gained the materials
// row (20 -> 21 pairs) and the label-count pins moved 20 -> 21.
// Expectation values only; no check was removed or weakened.
//
// Run: node scripts/ui-home-h2-reveal.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-home-h2-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const chrome = read('components/controlPanelChrome.tsx');
const panel = read('components/ControlPanel.tsx');
const tabs = read('components/controlPanelTabs.tsx');

// The fixed heading table (brief §2: this table is canonical; the
// implementation never re-creates the strings).
const TABLE = [
  ['stage', 'play.stage.stageTitle', 'Stage · A/Bデッキ', 'Stage · A/B Deck'],
  ['clean-output', 'play.stage.cleanTitle', 'Clean Output · クリーン出力', 'Clean Output'],
  ['xy-pad', 'play.tools.xyPadTitle', 'XY Pad · 演奏パッド', 'XY Pad'],
  ['source-editor', 'play.render.sourceHeading', 'Source Editor · 発生源エディタ', 'Source Editor'],
  ['state-cache', 'play.tools.stateCacheTitle', 'State Cache · 状態キャッシュ', 'State Cache'],
  ['wedge', 'play.wedge.heading', 'Wedge · パラメータ掃引', 'Wedge'],
  ['pipeline-canvas', 'graph.pipeline.title', 'Pipeline Canvas · 配線キャンバス', 'Pipeline Canvas'],
  ['materials', 'play.materials.title', 'Materials · 材料カタログ', 'Materials'],
  ['midi-control', 'play.io.midiTitle', 'MIDI Control · MIDI入出力', 'MIDI Control'],
  ['osc-control', 'play.io.oscTitle', 'OSC Control · OSC入力', 'OSC Control'],
  ['live-bridge', 'play.io.ki11Title', 'Live Bridge · ライブ橋（基-11）', 'Live Bridge (Ki-11)'],
  ['performance', 'play.render.perfHeading', 'Performance · 演奏の記録', 'Performance'],
  ['export', 'play.graph.exportTitle', 'Export · 書き出し', 'Export'],
  ['csg', 'play.graph.csgTitle', 'CSG · メッシュ演算', 'CSG'],
  ['history', 'play.tools.historyTitle', 'History · 履歴', 'History'],
  ['breeding', 'play.generation.breedingTitle', 'Breeding · 交配と突然変異（進化ラボ）', 'Breeding (Evolution Lab)'],
  ['partial-apply', 'preset.partialApply.heading', 'Partial Apply & Blend · 部分適用とブレンド', 'Partial Apply & Blend'],
  ['prompt-draft', 'play.graph.promptTitle', 'Prompt Draft · 言葉からプリセット', 'Prompt Draft'],
  ['graph', 'play.graph.nodeGraphTitle', 'Node Graph · ノードグラフ', 'Node Graph'],
  ['similarity', 'play.render.similarityHeading', 'Similarity Map · 類似マップ', 'Similarity Map'],
  ['expression-map', 'play.generation.expressionMapTitle', 'Expression Map · 表現マップ', 'Expression Map'],
];

// ---------- the builder in controlPanelPlayTab (conditions 2, 3, 4, 7) ----------
const builderStart = playTab.indexOf('export const buildPlaySectionReveal');
const builder = builderStart >= 0 ? playTab.slice(builderStart) : '';
check('(3) PlayTab exports buildPlaySectionReveal', builder.length > 0);
check('(3) the builder looks the section up in the shared PLAY_SECTIONS list',
  builder.includes('PLAY_SECTIONS.find((entry) => entry.id === sectionId)'));
check('(3) the label is the titleId resolved at call time (lib/i18n imperative t)',
  builder.includes("return { tab: 'play', label: t(section.titleId) };")
  && playTab.includes("import { t } from '../lib/i18n';"));
check('(3) the builder never passes a short name or a fixed string as the label',
  !builder.includes('shortName'));
check('(2) the builder only assembles the detail (no event, no stash, no tab jump)',
  !builder.includes('dispatchEvent') && !builder.includes('__mgPendingReveal')
  && !builder.includes('CustomEvent'));
check('(4) the builder adds no deferred-specific handling',
  !builder.includes('deferred') && !builder.includes('DeferredMount'));
check('(7) the builder persists nothing (no config write, no storage)',
  !builder.includes('updateConfig') && !builder.includes('localStorage'));
check('(3) an unknown section id builds nothing (null, no firing)',
  builder.includes('if (!section) return null;'));

// ---------- the ControlPanel call site (conditions 1, 2, 5) ----------
check('(1) ControlPanel imports the builder from controlPanelPlayTab',
  panel.includes("import { buildPlaySectionReveal } from './controlPanelPlayTab';"));
const handlerStart = panel.indexOf('const handleOpenHomeSection');
const handlerEnd = handlerStart >= 0 ? panel.indexOf('[dispatchReveal]', handlerStart) : -1;
const handler = handlerStart >= 0 && handlerEnd > handlerStart ? panel.slice(handlerStart, handlerEnd) : '';
check('(1) the Home-section handler assembles the detail and fires dispatchReveal',
  handler.includes('const detail = buildPlaySectionReveal(sectionId);')
  && handler.includes('if (detail) dispatchReveal(detail);'));
check('(1) the shelf receives the handler as onOpenHomeSection',
  panel.includes('onOpenHomeSection={handleOpenHomeSection}'));
check('(2) dispatchReveal keeps its single-path shape (stash + the one event)',
  panel.includes('__mgPendingReveal = { ...detail, at: Date.now() }')
  && panel.includes("window.dispatchEvent(new CustomEvent('kalokagathia:reveal-setting', { detail }))"));
// The base already holds exactly two reveal-event dispatch sites:
// dispatchReveal itself and CommandPalette's onRevealParameter prop
// (a pre-existing inline firing of the same event + stash, outside
// this unit's scope). The unit adds none: the Home field fires
// only through dispatchReveal.
check('(2) ControlPanel holds no new reveal-event dispatch site (the two pre-existing sites only)',
  panel.split("dispatchEvent(new CustomEvent('kalokagathia:reveal-setting'").length - 1 === 2
  && !handler.includes('dispatchEvent'));
check('(5) ControlPanel never reads the Home-field switch (the receiver is unconditional)',
  !panel.includes('useHomeFieldEnabled') && !panel.includes('homeFieldStore'));

// ---------- the field rows in controlPanelChrome (conditions 1, 5) ----------
const fieldStart = chrome.indexOf('export const ControlPanelHomeField');
const fieldEnd = chrome.indexOf('export const ControlPanelShelf');
const field = fieldStart >= 0 ? chrome.slice(fieldStart, fieldEnd) : '';
check('(1) with the receiver the row is a button reporting the section id',
  field.includes('onClick={() => onOpenSection(section.id)}') && field.includes('<button'));
check('(1) the button’s accessible name is the section’s full heading text',
  field.includes('aria-label={t(section.titleId)}'));
check('(1) the button still shows the short name and keeps the #482 look (text only)',
  field.includes('{section.shortName}')
  && field.includes('className="px-1 py-1 text-[11px] tracking-wider text-white/45 transition-colors hover:text-white/85"'));
check('(5) the shelf still renders the field only when the switch is on',
  chrome.includes('{homeFieldEnabled && <ControlPanelHomeField onOpenSection={onOpenHomeSection} />}'));

// ---------- the untouched receiver (condition 4) ----------
check('(4) tryReveal keeps the timed retry layer (200..2800ms)',
  tabs.includes('[200, 500, 1000, 1800, 2800].forEach'));
check('(4) tryReveal keeps the MutationObserver layer',
  tabs.includes('new MutationObserver'));
check('(4) tryReveal keeps the 10s stash layer',
  tabs.includes('Date.now() - stash.at < 10000'));
check('(4) tryReveal still listens for the single reveal event',
  tabs.includes("window.addEventListener('kalokagathia:reveal-setting', onReveal)"));

// ---------- bundled label resolution (conditions 3, 6) ----------
const pairs = [];
for (const m of playTab.matchAll(/\bid: '([^']+)',\n\s+category: '[^']+',\n\s+titleId: '([^']+)'/g)) {
  pairs.push([m[1], m[2]]);
}
check('(3) PLAY_SECTIONS (id, titleId) pairs equal the fixed table, in order',
  JSON.stringify(pairs) === JSON.stringify(TABLE.map(([id, titleId]) => [id, titleId])),
  JSON.stringify(pairs));

await build({
  stdin: {
    contents: `
      export { t, setUiLanguageNow } from './lib/i18n.ts';
      export { UI_STRINGS } from './lib/uiStrings.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  const labels = TABLE.map(([, titleId]) => M.t(titleId));
  check(`(6) ${lang}: all 21 resolved labels are unique (no cross-section hit)`,
    new Set(labels).size === 21);
  check(`(6) ${lang}: all 21 resolved labels fit the receiver's 60-char stage-1 window`,
    labels.every((label) => label.length > 0 && label.length <= 60),
    labels.map((label) => label.length).join(','));
}
for (const [id, titleId, ja, en] of TABLE) {
  const entry = M.UI_STRINGS[titleId];
  check(`(3) ${id}: UI_STRINGS ja/en equal the fixed table`,
    !!entry && entry.ja === ja && entry.en === en,
    entry ? `ja=${entry.ja} en=${entry.en}` : 'missing titleId');
  M.setUiLanguageNow('ja');
  const resolvedJa = M.t(titleId);
  M.setUiLanguageNow('en');
  const resolvedEn = M.t(titleId);
  check(`(6) ${id}: the label hits stage 1 (exact match) in ja and en`,
    resolvedJa === ja && resolvedEn === en
    && resolvedJa.trim().toLowerCase() === ja.trim().toLowerCase()
    && resolvedEn.trim().toLowerCase() === en.trim().toLowerCase(),
    `ja=${resolvedJa} en=${resolvedEn}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
