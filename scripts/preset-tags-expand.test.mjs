#!/usr/bin/env node
// preset-tags-expand.test.mjs — PRESET-TAGS-EXPAND: eight new derived
// impression tags for the preset shelf (Liquid / Fog / Volumetric / PBR /
// Boids / Curl / Cellular / Growth), added to lib/presetTags.ts.
//
// Pins:
// (a) each new tag attaches when its driving config is on, and only then
//     (defaults-off config yields no tags at all);
// (b) Fog is the union of the depth-fog and PBR-fog switches;
// (c) Growth follows the active-temporal semantics of
//     lib/depictionCoverageFamilyResolvers.ts: the layer's temporal
//     profile must be 'growth' AND the layer must be enabled — a growth
//     profile parked on a disabled layer does not attach;
// (d) ordering: every new tag precedes the generic 'GPGPU' / 'WebGPU'
//     tags, family neighbours stay adjacent (FLIP before Liquid,
//     Reaction before Growth), and the four-tag cap is a display-side
//     rule only (getPresetDisplayTags) — the derivation returns the
//     full list (#498 re-pin: the cap expectation moved from the
//     derivation to the display function);
// (e) derivation stays pure (input record is not mutated) and the
//     pre-existing tags still derive as before;
// (f) library level: getPresetTagCounts over STARTER_PRESET_LIBRARY
//     agrees with an independent recomputation via getPresetTags, and
//     the newly reachable tags (Fog / Curl / Growth / Boids /
//     Volumetric / Cellular) actually occur in the shipped library.
//
// Run: node scripts/preset-tags-expand.test.mjs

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
const N = await load('lib/appStateConfigNormalization.ts');
const S = await load('lib/starterLibrary.ts');

const cfg = (patch) => N.normalizeConfig(patch);
const tagsOf = (patch) => T.getPresetTags({ config: cfg(patch) });

// ---- (a) attach / detach per tag --------------------------------
check('defaults-off config yields no tags', tagsOf({}).length === 0);

const SIMPLE = [
  // re-pinned by #492 PRESET-TAGS-EXPAND (2026-12-23): the liquid
  // switch now derives its DFSPH sibling tag as well, so Liquid's
  // lone-switch expectation is the exact pair (the check below is
  // an exact-array match — stricter than the old length check,
  // nothing dropped).
  ['Liquid', { gpgpuLiquidEnabled: true }, ['Liquid', 'DFSPH']],
  ['Volumetric', { gpgpuLightVolumeEnabled: true }],
  ['PBR', { gpgpuPbrEnabled: true }],
  ['Boids', { gpgpuBoidsEnabled: true }],
  ['Curl', { gpgpuCurlEnabled: true }],
  ['Cellular', { postCellularEnabled: true }],
];
for (const [tag, patch, expected] of SIMPLE) {
  check(`${tag} attaches when its switch is on`, tagsOf(patch).includes(tag));
  check(`${tag} is the only tag for its lone switch`,
    JSON.stringify(tagsOf(patch)) === JSON.stringify(expected ?? [tag]));
}

// ---- (b) Fog union ----------------------------------------------
check('Fog attaches from depth fog alone', tagsOf({ depthFogEnabled: true }).includes('Fog'));
check('Fog attaches from PBR fog alone', tagsOf({ gpgpuPbrFogEnabled: true }).includes('Fog'));
check('Fog absent when both fog switches are off', !tagsOf({}).includes('Fog'));

// ---- (c) Growth gating ------------------------------------------
check('Growth attaches for enabled layer2 with growth profile',
  tagsOf({ layer2Enabled: true, layer2TemporalProfile: 'growth' }).includes('Growth'));
check('Growth attaches for enabled layer3 with growth profile',
  tagsOf({ layer3Enabled: true, layer3TemporalProfile: 'growth' }).includes('Growth'));
check('Growth does NOT attach for growth profile on a disabled layer2',
  !tagsOf({ layer2TemporalProfile: 'growth' }).includes('Growth'));
check('Growth does NOT attach for growth profile on a disabled layer3',
  !tagsOf({ layer3TemporalProfile: 'growth' }).includes('Growth'));
check('Growth does NOT attach for an enabled layer with a steady profile',
  !tagsOf({ layer2Enabled: true, layer2TemporalProfile: 'steady' }).includes('Growth'));

// ---- (d) ordering and the four-tag cap ---------------------------
check('Curl precedes the generic GPGPU tag',
  JSON.stringify(tagsOf({ gpgpuEnabled: true, gpgpuCurlEnabled: true })) === JSON.stringify(['Curl', 'GPGPU']));
check('Cellular precedes GPGPU and WebGPU',
  JSON.stringify(tagsOf({ gpgpuEnabled: true, gpgpuWebGPUEnabled: true, postCellularEnabled: true }))
    === JSON.stringify(['Cellular', 'GPGPU', 'WebGPU']));
check('Liquid follows FLIP (liquid-solver neighbours)',
  // re-pinned by #492 PRESET-TAGS-EXPAND (2026-12-23): the liquid
  // solver's DFSPH sibling tag now derives from the same switch,
  // so the exact array gains 'DFSPH' after 'Liquid' (same
  // strictness — exact match, nothing dropped).
  JSON.stringify(tagsOf({ gpgpuFlipEnabled: true, gpgpuLiquidEnabled: true })) === JSON.stringify(['FLIP', 'Liquid', 'DFSPH']));
check('Growth follows Reaction (layer-family neighbours)',
  JSON.stringify(tagsOf({ layer2Enabled: true, layer2Type: 'reaction_diffusion', layer2TemporalProfile: 'growth' }))
    === JSON.stringify(['Reaction', 'Growth']));
const everything = tagsOf({
  layer2Enabled: true, layer2Type: 'reaction_diffusion', layer2TemporalProfile: 'growth',
  gpgpuEnabled: true, gpgpuSphEnabled: true, gpgpuLiquidEnabled: true, gpgpuCurlEnabled: true,
  gpgpuPbrEnabled: true, depthFogEnabled: true, postCellularEnabled: true, postBloomEnabled: true,
});
check('derivation returns the full list (the cap is not on the derivation)',
  JSON.stringify(everything) === JSON.stringify([
    'Reaction', 'Growth', 'SPH', 'Liquid', 'DFSPH', 'Curl', 'PBR', 'Fog',
    'Cellular', 'GPGPU', 'Bloom',
  ]));
const everythingDisplay = T.getPresetDisplayTags({ config: cfg({
  layer2Enabled: true, layer2Type: 'reaction_diffusion', layer2TemporalProfile: 'growth',
  gpgpuEnabled: true, gpgpuSphEnabled: true, gpgpuLiquidEnabled: true, gpgpuCurlEnabled: true,
  gpgpuPbrEnabled: true, depthFogEnabled: true, postCellularEnabled: true, postBloomEnabled: true,
}) });
check('display cap is still four tags', everythingDisplay.length === 4);
check('display keeps the rule order head',
  JSON.stringify(everythingDisplay) === JSON.stringify(['Reaction', 'Growth', 'SPH', 'Liquid']));

// ---- (e) purity and pre-existing behaviour -----------------------
const record = { id: 'probe', name: 'probe', config: cfg({ gpgpuCurlEnabled: true }) };
const snapshot = JSON.stringify(record.config);
T.getPresetTags(record);
check('derivation does not mutate the preset config', JSON.stringify(record.config) === snapshot);
check('SPH still derives as before', tagsOf({ gpgpuSphEnabled: true }).includes('SPH'));
check('Bloom still derives as before', tagsOf({ postBloomEnabled: true }).includes('Bloom'));
check('generic GPGPU still derives as before', tagsOf({ gpgpuEnabled: true }).includes('GPGPU'));

// ---- (f) library level -------------------------------------------
const presets = S.STARTER_PRESET_LIBRARY.presets;
check('starter library is non-trivial', presets.length > 100);
const counts = T.getPresetTagCounts(presets);
const manual = new Map();
for (const preset of presets) {
  for (const tag of T.getPresetTags(preset)) manual.set(tag, (manual.get(tag) ?? 0) + 1);
}
check('getPresetTagCounts agrees with per-preset derivation',
  counts.every((entry) => manual.get(entry.tag) === entry.count) && counts.length === manual.size);
for (const tag of ['Fog', 'Curl', 'Growth', 'Boids', 'Volumetric', 'Cellular']) {
  check(`${tag} occurs in the shipped starter library`, (manual.get(tag) ?? 0) > 0);
}

console.log(`preset-tags-expand: ${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);
