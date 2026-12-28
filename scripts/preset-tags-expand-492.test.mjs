#!/usr/bin/env node
// preset-tags-expand-492.test.mjs — #492 PRESET-TAGS-EXPAND: seven new
// derived impression tags for the preset shelf (MPM / DFSPH /
// Whitewater / Foam / Bubble / Spray / Convex Hull), added to the
// derivation in lib/presetTags.ts. No tag is stored on any preset;
// every tag below must follow from the config alone.
//
// Pins:
// (a) each new tag attaches exactly under its driving config and
//     not under a defaults-off config;
// (b) DFSPH is the liquid solver's sibling tag: it attaches iff
//     gpgpuLiquidEnabled, directly after 'Liquid' (which keeps its
//     name — no existing tag is renamed or removed);
// (c) the whitewater family: the master switch alone reads as
//     Whitewater + Foam (the base population is foam points);
//     Bubble / Spray additionally need the U4-5 groups master and
//     their own switch; the #465 splash / mist separation pools
//     never read as Bubble / Spray (the systems are not folded);
// (d) Convex Hull needs the rigid solver on AND the convex mode
//     stored as 'hull' — 'obb' and the legacy true (which reads as
//     OBB) do not attach, and 'hull' parked under a disabled rigid
//     solver does not attach;
// (e) ordering: family neighbours stay adjacent (Liquid→DFSPH,
//     Whitewater→Foam→Bubble→Spray, Stereos→Convex Hull), every
//     new tag precedes the generic 'GPGPU' tag, and the four-tag
//     cap is a display-side rule only (getPresetDisplayTags) — the
//     derivation itself returns the full list (#498 re-pin: the
//     cap expectations moved from the derivation to the display
//     function, keeping the same protected facts);
// (f) derivation stays pure (input record is not mutated) and the
//     pre-existing tags still derive as before;
// (g) the shelf filter semantics (getPresetTags(preset).includes(
//     tag), the predicate components/controlPanelPlayTabShelf.tsx
//     uses) selects exactly the presets whose raw config drives
//     the tag — checked over the shipped starter library for
//     Whitewater / Foam / DFSPH and over synthetic records for
//     MPM / Bubble / Spray / Convex Hull;
// (h) library level: getPresetTagCounts over STARTER_PRESET_LIBRARY
//     agrees with an independent recomputation via getPresetTags,
//     and the tags whose operators already have shipped presets
//     (Whitewater / Foam) actually occur.
//
// Run: node scripts/preset-tags-expand-492.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const S = await load('lib/starterLibrary.ts');

// Test configs are RAW partial records — the shape the shelf
// actually reads (a PresetRecord's stored config). They are
// deliberately NOT run through normalizeConfig: that function's
// type-schema validation resets gpgpuRigidConvexEnabled to its
// boolean default (false), so a stored 'hull' would be destroyed
// before the derivation could see it. That reset is a pre-existing
// behaviour of the config layer (the U3-2 enum key kept a boolean
// default), reported in the #492 unit record — the derivation
// itself reads the stored value, which is what this file pins.
const cfg = (patch) => ({ ...patch });
const tagsOf = (patch) => T.getPresetTags({ config: cfg(patch) });
const dispOf = (patch) => T.getPresetDisplayTags({ config: cfg(patch) });
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- (a) defaults-off --------------------------------------------
check('defaults-off config yields no tags', tagsOf({}).length === 0);
for (const tag of ['MPM', 'DFSPH', 'Whitewater', 'Foam', 'Bubble', 'Spray', 'Convex Hull']) {
  check(`${tag} absent by default`, !tagsOf({}).includes(tag));
}

// ---- (a/b) MPM and DFSPH ------------------------------------------
check('MPM attaches when its switch is on', tagsOf({ gpgpuMpmEnabled: true }).includes('MPM'));
check('MPM is the only tag for its lone switch', eq(tagsOf({ gpgpuMpmEnabled: true }), ['MPM']));
check('DFSPH attaches when the liquid solver is on', tagsOf({ gpgpuLiquidEnabled: true }).includes('DFSPH'));
check('liquid alone gives Liquid then DFSPH', eq(tagsOf({ gpgpuLiquidEnabled: true }), ['Liquid', 'DFSPH']));
check('DFSPH absent when the liquid solver is off', !tagsOf({ gpgpuFlipEnabled: true }).includes('DFSPH'));
check('FLIP + liquid gives FLIP, Liquid, DFSPH in order',
  eq(tagsOf({ gpgpuFlipEnabled: true, gpgpuLiquidEnabled: true }), ['FLIP', 'Liquid', 'DFSPH']));

// ---- (c) whitewater family ----------------------------------------
check('whitewater alone gives Whitewater then Foam',
  eq(tagsOf({ gpgpuWhitewaterEnabled: true }), ['Whitewater', 'Foam']));
check('Bubble attaches with whitewater + groups + bubble on',
  eq(tagsOf({ gpgpuWhitewaterEnabled: true, gpgpuWhitewaterGroupsEnabled: true, gpgpuWhitewaterBubbleEnabled: true }),
    ['Whitewater', 'Foam', 'Bubble']));
check('Spray attaches with whitewater + groups + spray on',
  eq(tagsOf({ gpgpuWhitewaterEnabled: true, gpgpuWhitewaterGroupsEnabled: true, gpgpuWhitewaterSprayEnabled: true }),
    ['Whitewater', 'Foam', 'Spray']));
check('Bubble and Spray attach together in family order',
  eq(tagsOf({
    gpgpuWhitewaterEnabled: true, gpgpuWhitewaterGroupsEnabled: true,
    gpgpuWhitewaterBubbleEnabled: true, gpgpuWhitewaterSprayEnabled: true,
  }), ['Whitewater', 'Foam', 'Bubble', 'Spray']));
check('Bubble does not attach while the groups master is off',
  !tagsOf({ gpgpuWhitewaterEnabled: true, gpgpuWhitewaterBubbleEnabled: true }).includes('Bubble'));
check('Spray does not attach while the groups master is off',
  !tagsOf({ gpgpuWhitewaterEnabled: true, gpgpuWhitewaterSprayEnabled: true }).includes('Spray'));
check('no whitewater family tag attaches while the whitewater master is off',
  eq(tagsOf({
    gpgpuWhitewaterGroupsEnabled: true,
    gpgpuWhitewaterBubbleEnabled: true, gpgpuWhitewaterSprayEnabled: true,
  }), []));
check('#465 splash / mist never read as Bubble / Spray',
  eq(tagsOf({
    gpgpuWhitewaterEnabled: true, gpgpuWhitewaterSeparationEnabled: true,
    gpgpuWhitewaterSplashEnabled: true, gpgpuWhitewaterMistEnabled: true,
  }), ['Whitewater', 'Foam']));

// ---- (d) Convex Hull ----------------------------------------------
check('Convex Hull attaches for rigid + hull',
  eq(tagsOf({ gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: 'hull' }), ['Stereos', 'Convex Hull']));
check('Convex Hull does not attach for the obb mode',
  eq(tagsOf({ gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: 'obb' }), ['Stereos']));
check('Convex Hull does not attach for the legacy true (reads as OBB)',
  eq(tagsOf({ gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: true }), ['Stereos']));
check('Convex Hull does not attach while the rigid solver is off',
  eq(tagsOf({ gpgpuRigidConvexEnabled: 'hull' }), []));
check('Convex Hull does not attach for the off mode',
  eq(tagsOf({ gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: 'off' }), ['Stereos']));

// ---- (e) ordering and cap ------------------------------------------
check('MPM precedes the generic GPGPU tag',
  eq(tagsOf({ gpgpuEnabled: true, gpgpuMpmEnabled: true }), ['MPM', 'GPGPU']));
check('MPM follows Grains (particle-continuum neighbours)',
  eq(tagsOf({ gpgpuGrainsEnabled: true, gpgpuMpmEnabled: true }), ['Grains', 'MPM']));
check('whitewater family precedes the generic GPGPU tag (full derivation)',
  eq(tagsOf({
    gpgpuEnabled: true, gpgpuWhitewaterEnabled: true, gpgpuWhitewaterGroupsEnabled: true,
    gpgpuWhitewaterBubbleEnabled: true, gpgpuWhitewaterSprayEnabled: true,
  }), ['Whitewater', 'Foam', 'Bubble', 'Spray', 'GPGPU']));
check('display of the whitewater family preset is the family four',
  eq(dispOf({
    gpgpuEnabled: true, gpgpuWhitewaterEnabled: true, gpgpuWhitewaterGroupsEnabled: true,
    gpgpuWhitewaterBubbleEnabled: true, gpgpuWhitewaterSprayEnabled: true,
  }), ['Whitewater', 'Foam', 'Bubble', 'Spray']));
check('Convex Hull precedes the generic GPGPU tag',
  eq(tagsOf({ gpgpuEnabled: true, gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: 'hull' }),
    ['Stereos', 'Convex Hull', 'GPGPU']));
const everything = tagsOf({
  layer2Enabled: true, layer2Type: 'reaction_diffusion', layer2TemporalProfile: 'growth',
  gpgpuEnabled: true, gpgpuSphEnabled: true, gpgpuGrainsEnabled: true, gpgpuMpmEnabled: true, gpgpuLiquidEnabled: true,
  gpgpuWhitewaterEnabled: true, gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: 'hull',
  gpgpuCurlEnabled: true, gpgpuPbrEnabled: true, depthFogEnabled: true,
  postCellularEnabled: true, postBloomEnabled: true,
});
check('derivation returns the full list (the cap is not on the derivation)',
  eq(everything, [
    'Reaction', 'Growth', 'SPH', 'Grains', 'MPM', 'Liquid', 'DFSPH',
    'Whitewater', 'Foam', 'Stereos', 'Convex Hull', 'Curl', 'PBR', 'Fog',
    'Cellular', 'GPGPU', 'Bloom',
  ]));
check('display cap is still four tags', dispOf({
  layer2Enabled: true, layer2Type: 'reaction_diffusion', layer2TemporalProfile: 'growth',
  gpgpuEnabled: true, gpgpuSphEnabled: true, gpgpuGrainsEnabled: true, gpgpuMpmEnabled: true, gpgpuLiquidEnabled: true,
  gpgpuWhitewaterEnabled: true, gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: 'hull',
  gpgpuCurlEnabled: true, gpgpuPbrEnabled: true, depthFogEnabled: true,
  postCellularEnabled: true, postBloomEnabled: true,
}).length === 4);
check('display keeps the rule order head', eq(dispOf({
  layer2Enabled: true, layer2Type: 'reaction_diffusion', layer2TemporalProfile: 'growth',
  gpgpuEnabled: true, gpgpuSphEnabled: true, gpgpuGrainsEnabled: true, gpgpuMpmEnabled: true, gpgpuLiquidEnabled: true,
  gpgpuWhitewaterEnabled: true, gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: 'hull',
  gpgpuCurlEnabled: true, gpgpuPbrEnabled: true, depthFogEnabled: true,
  postCellularEnabled: true, postBloomEnabled: true,
}), ['Reaction', 'Growth', 'SPH', 'Grains']));

// ---- (f) purity and pre-existing behaviour -------------------------
const record = { id: 'probe', name: 'probe', config: cfg({ gpgpuWhitewaterEnabled: true }) };
const snapshot = JSON.stringify(record.config);
T.getPresetTags(record);
check('derivation does not mutate the preset config', JSON.stringify(record.config) === snapshot);
check('SPH still derives as before', tagsOf({ gpgpuSphEnabled: true }).includes('SPH'));
check('Liquid still derives as before', tagsOf({ gpgpuLiquidEnabled: true }).includes('Liquid'));
check('Stereos still derives as before', tagsOf({ gpgpuRigidEnabled: true }).includes('Stereos'));
check('generic GPGPU still derives as before', tagsOf({ gpgpuEnabled: true }).includes('GPGPU'));

// ---- (g) shelf filter semantics ------------------------------------
const presets = S.STARTER_PRESET_LIBRARY.presets;
check('starter library is non-trivial', presets.length > 100);
const selects = (tag) => presets.filter((p) => T.getPresetTags(p).includes(tag));
const rawCount = (pred) => presets.filter((p) => pred(p.config)).length;
check('filter by Whitewater selects exactly the whitewater presets',
  selects('Whitewater').length === rawCount((c) => !!c.gpgpuWhitewaterEnabled) &&
  selects('Whitewater').every((p) => !!p.config.gpgpuWhitewaterEnabled));
check('filter by Foam selects exactly the whitewater presets',
  selects('Foam').length === rawCount((c) => !!c.gpgpuWhitewaterEnabled));
check('filter by DFSPH selects exactly the liquid-solver presets',
  selects('DFSPH').length === rawCount((c) => !!c.gpgpuLiquidEnabled) &&
  selects('DFSPH').every((p) => !!p.config.gpgpuLiquidEnabled));
check('filter by Liquid still selects exactly the liquid-solver presets',
  selects('Liquid').length === rawCount((c) => !!c.gpgpuLiquidEnabled));
const synthetic = [
  { id: 's-mpm', name: 's-mpm', config: cfg({ gpgpuMpmEnabled: true }) },
  { id: 's-bubble', name: 's-bubble', config: cfg({ gpgpuWhitewaterEnabled: true, gpgpuWhitewaterGroupsEnabled: true, gpgpuWhitewaterBubbleEnabled: true }) },
  { id: 's-spray', name: 's-spray', config: cfg({ gpgpuWhitewaterEnabled: true, gpgpuWhitewaterGroupsEnabled: true, gpgpuWhitewaterSprayEnabled: true }) },
  { id: 's-hull', name: 's-hull', config: cfg({ gpgpuRigidEnabled: true, gpgpuRigidConvexEnabled: 'hull' }) },
  { id: 's-none', name: 's-none', config: cfg({}) },
];
const synSelects = (tag) => synthetic.filter((p) => T.getPresetTags(p).includes(tag)).map((p) => p.id);
check('filter by MPM selects only the MPM record', eq(synSelects('MPM'), ['s-mpm']));
check('filter by Bubble selects only the bubble record', eq(synSelects('Bubble'), ['s-bubble']));
check('filter by Spray selects only the spray record', eq(synSelects('Spray'), ['s-spray']));
check('filter by Convex Hull selects only the hull record', eq(synSelects('Convex Hull'), ['s-hull']));

// ---- (h) library level ----------------------------------------------
const counts = T.getPresetTagCounts(presets);
const manual = new Map();
for (const preset of presets) {
  for (const tag of T.getPresetTags(preset)) manual.set(tag, (manual.get(tag) ?? 0) + 1);
}
check('getPresetTagCounts agrees with per-preset derivation',
  counts.every((entry) => manual.get(entry.tag) === entry.count) && counts.length === manual.size);
for (const tag of ['Whitewater', 'Foam']) {
  check(`${tag} occurs in the shipped starter library`, (manual.get(tag) ?? 0) > 0);
}
check('DFSPH count equals the Liquid count over the shipped library',
  (manual.get('DFSPH') ?? 0) === (manual.get('Liquid') ?? 0));

console.log(`preset-tags-expand-492: ${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);
