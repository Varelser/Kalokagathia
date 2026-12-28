#!/usr/bin/env node
// tagcap-display-rule-498.test.mjs — #498 A-1 (#492 判定の実施単位):
// the four-tag cap is a display rule, not a derivation rule. The
// judgment (expanded-ruler/judgment-492-tag-cap-filter-20261224.md)
// fixed three invariants: (a) filtering, search and frequency counts
// judge against the FULL derivation; (b) tile display stays capped
// at four, in the current order; (c) the derivation's order and each
// tag's attach conditions do not change. getPresetTags now returns
// the full list; the new getPresetDisplayTags applies the cap for
// the tile only.
//
// Pins (brief §4-2 の実走確認に対応):
// (a) the GPGPU tag filter selects the four #489 whitewater-group
//     presets (their GPGPU sits beyond the old cap);
// (b) search: for those four presets the query 'gpgpu' matches via
//     the tag path only — their plain search text (name / layer
//     types / motions / categories) does not contain 'gpgpu', so
//     the two match paths are distinguished, not conflated;
// (c) frequency counts: the GPGPU count equals a manual recount
//     over the full derivation, and the gain over the capped
//     recount is exactly the presets whose GPGPU sat beyond
//     position four — the four #489 presets among them;
// (d) tile display: the four presets still display the pre-change
//     four tags, and the judgment's reference shape (whitewater
//     family + GPGPU) displays Whitewater / Foam / Bubble / Spray;
// (e) shelf wiring: the tile render reads getPresetDisplayTags,
//     the filter/search predicate reads getPresetTags (source pin
//     over components/controlPanelPlayTabShelf.tsx);
// (f) the protected ordering fact: in the trio preset's derivation
//     Whitewater, Foam, Bubble, Spray, GPGPU appear in that order.
//
// Run: node scripts/tagcap-display-rule-498.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const T = await load('lib/presetTags.ts');
const C = await load('lib/presetCatalog.ts');
const S = await load('lib/starterLibrary.ts');

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const presets = S.STARTER_PRESET_LIBRARY.presets;
const byId = (id) => presets.find((p) => p.id === id);
const WW4 = [
  'starter-whitewater-groups-foam',
  'starter-whitewater-groups-bubble',
  'starter-whitewater-groups-spray',
  'starter-whitewater-groups-trio',
];

// ---- the derivation / display split (judgment reference shape) ----
const ref = {
  config: {
    gpgpuEnabled: true, gpgpuWhitewaterEnabled: true, gpgpuWhitewaterGroupsEnabled: true,
    gpgpuWhitewaterBubbleEnabled: true, gpgpuWhitewaterSprayEnabled: true,
  },
};
check('reference derivation is the full list, GPGPU included',
  eq(T.getPresetTags(ref), ['Whitewater', 'Foam', 'Bubble', 'Spray', 'GPGPU']));
check('reference display is the family four',
  eq(T.getPresetDisplayTags(ref), ['Whitewater', 'Foam', 'Bubble', 'Spray']));
check('display is always the head of the derivation',
  presets.every((p) => eq(T.getPresetDisplayTags(p), T.getPresetTags(p).slice(0, 4))));

// ---- (a) GPGPU tag filter selects the four #489 presets ------------
for (const id of WW4) {
  const preset = byId(id);
  check(`${id} exists in the starter library`, Boolean(preset));
  check(`${id} derives GPGPU beyond the old cap`,
    preset !== undefined && T.getPresetTags(preset).indexOf('GPGPU') >= 4);
}
const gpgpuSelected = presets.filter((p) => T.getPresetTags(p).includes('GPGPU')).map((p) => p.id);
check('GPGPU filter selects all four #489 presets',
  WW4.every((id) => gpgpuSelected.includes(id)));

// ---- (b) search: tag match distinguished from plain text match -----
for (const id of WW4) {
  const preset = byId(id);
  const query = 'gpgpu';
  const textPath = preset !== undefined && C.getPresetSearchText(preset).includes(query);
  const tagPath = preset !== undefined
    && T.getPresetTags(preset).some((tag) => tag.toLowerCase().includes(query));
  check(`${id}: plain search text does not contain 'gpgpu'`, textPath === false);
  check(`${id}: tag path matches 'gpgpu'`, tagPath === true);
}

// ---- (c) frequency counts see the GPGPU contribution ---------------
const counts = T.getPresetTagCounts(presets);
const manualFull = new Map();
const manualCapped = new Map();
for (const preset of presets) {
  for (const tag of T.getPresetTags(preset)) manualFull.set(tag, (manualFull.get(tag) ?? 0) + 1);
  for (const tag of T.getPresetDisplayTags(preset)) manualCapped.set(tag, (manualCapped.get(tag) ?? 0) + 1);
}
const gpgpuCount = counts.find((entry) => entry.tag === 'GPGPU')?.count ?? 0;
check('GPGPU count equals the full-derivation recount', gpgpuCount === (manualFull.get('GPGPU') ?? 0));
const beyondCap = presets.filter((p) => T.getPresetTags(p).indexOf('GPGPU') >= 4).map((p) => p.id);
check('count gain over the capped recount is exactly the beyond-cap presets',
  (manualFull.get('GPGPU') ?? 0) - (manualCapped.get('GPGPU') ?? 0) === beyondCap.length);
check('the four #489 presets are among the beyond-cap contributors',
  WW4.every((id) => beyondCap.includes(id)));

// ---- (d) tile display unchanged for the four presets ---------------
const EXPECTED_DISPLAY = {
  'starter-whitewater-groups-foam': ['FLIP', 'Whitewater', 'Foam', 'Fluid Sim'],
  'starter-whitewater-groups-bubble': ['FLIP', 'Whitewater', 'Foam', 'Bubble'],
  'starter-whitewater-groups-spray': ['FLIP', 'Whitewater', 'Foam', 'Spray'],
  'starter-whitewater-groups-trio': ['FLIP', 'Whitewater', 'Foam', 'Bubble'],
};
for (const id of WW4) {
  check(`${id} display is the pre-change four`,
    eq(T.getPresetDisplayTags(byId(id)), EXPECTED_DISPLAY[id]));
}

// ---- (e) shelf wiring (source pin) ----------------------------------
const shelfSource = readFileSync(join(ROOT, 'components/controlPanelPlayTabShelf.tsx'), 'utf8');
check('tile render maps the display tags',
  shelfSource.includes('getPresetDisplayTags(preset).map'));
check('tile render guards on the display tags',
  shelfSource.includes('getPresetDisplayTags(preset).length > 0'));
check('tile render no longer maps the full derivation',
  !shelfSource.includes('getPresetTags(preset).map'));
check('filter/search predicate reads the full derivation',
  shelfSource.includes('const tags = getPresetTags(preset);'));

// ---- (f) protected ordering fact ------------------------------------
const trioTags = T.getPresetTags(byId('starter-whitewater-groups-trio'));
const order = ['Whitewater', 'Foam', 'Bubble', 'Spray', 'GPGPU'].map((tag) => trioTags.indexOf(tag));
check('trio derivation keeps Whitewater, Foam, Bubble, Spray, GPGPU in order',
  order.every((idx) => idx >= 0) && order.every((idx, i) => i === 0 || order[i - 1] < idx));

console.log(`tagcap-display-rule-498: ${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);
