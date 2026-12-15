// PERF-PRESET-CATALOG-MEMO: presetCatalog memoisation — twin test.
//
// lib/presetCatalog.ts memoises getPresetCategories /
// getPresetPerformanceTier / getPresetSearchText per preset object
// identity (WeakMap). This test pins the two properties that make the
// memoisation safe:
//   1. Output equivalence: for every bundled starter preset (and for
//      renamed / config-edited copies), the memoised functions return
//      exactly what a faithful port of the original un-memoised logic
//      computes (category arrays compared in order).
//   2. No staleness: a repeat call on the same object returns the
//      cached array itself (reference identity), while a new object
//      (the product's immutable-update shape: rename / overwrite build
//      a fresh record) is recomputed and never inherits the previous
//      object's cached values.
//
// Run: node scripts/preset-catalog-memo.test.mjs  (exit 0 = pass)
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

async function bundleTo(entry, tag) {
  const outfile = join(ROOT, `.preset-catalog-memo-${tag}-${process.pid}.mjs`);
  await build({
    entryPoints: [entry],
    bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
  });
  const mod = await import(outfile);
  const { unlinkSync } = await import('node:fs');
  unlinkSync(outfile);
  return mod;
}

const catalog = await bundleTo(join(ROOT, 'lib/presetCatalog.ts'), 'catalog');
const { getMotionGroupName } = await bundleTo(join(ROOT, 'components/motionCatalog.ts'), 'motion');
const { getConfigPerformanceTier } = await bundleTo(join(ROOT, 'lib/performanceHints.ts'), 'hints');
const { STARTER_PRESETS } = await bundleTo(join(ROOT, 'lib/starterLibrary.ts'), 'starter');

// ---------- Faithful port of the ORIGINAL (pre-memoisation) logic ----------
function refGetMotionIds(preset) {
  const motions = new Set();
  motions.add(preset.config.layer2Type);
  motions.add(preset.config.layer3Type);
  preset.config.layer2Motions.forEach((motion) => motions.add(motion));
  preset.config.layer3Motions.forEach((motion) => motions.add(motion));
  return [...motions];
}

function refGetPresetCategories(preset) {
  const categories = new Set();
  refGetMotionIds(preset).forEach((motion) => {
    categories.add(getMotionGroupName(motion));
  });
  if (preset.config.audioEnabled) categories.add('Audio');
  if (preset.config.layer2ConnectionEnabled || preset.config.layer3ConnectionEnabled) categories.add('Plexus');
  if (
    preset.config.layer2Burst > 0.4 ||
    preset.config.layer3Burst > 0.4 ||
    preset.config.layer2SparkEnabled ||
    preset.config.layer3SparkEnabled
  ) {
    categories.add('Burst');
  }
  if (getConfigPerformanceTier(preset.config) === 'heavy') categories.add('Heavy');
  return [...categories];
}

function refGetPresetPerformanceTier(preset) {
  return getConfigPerformanceTier(preset.config);
}

function refGetPresetSearchText(preset) {
  return [
    preset.name,
    preset.config.layer2Type,
    preset.config.layer3Type,
    ...preset.config.layer2Motions,
    ...preset.config.layer3Motions,
    ...refGetPresetCategories(preset),
  ].join(' ').toLowerCase();
}

// ---------- 1. Output equivalence over the whole bundled library ----------
assert.ok(STARTER_PRESETS.length > 0, 'starter library must not be empty');
for (const preset of STARTER_PRESETS) {
  assert.deepEqual(
    catalog.getPresetCategories(preset),
    refGetPresetCategories(preset),
    `categories mismatch for ${preset.id}`,
  );
  assert.equal(
    catalog.getPresetPerformanceTier(preset),
    refGetPresetPerformanceTier(preset),
    `tier mismatch for ${preset.id}`,
  );
  assert.equal(
    catalog.getPresetSearchText(preset),
    refGetPresetSearchText(preset),
    `search text mismatch for ${preset.id}`,
  );
}
console.log(`equivalence: ${STARTER_PRESETS.length} starter presets x 3 functions OK`);

// ---------- 2. Cache behaviour: identity hit, no staleness ----------
for (const preset of STARTER_PRESETS) {
  const first = catalog.getPresetCategories(preset);
  const second = catalog.getPresetCategories(preset);
  assert.equal(second, first, `repeat call must return the cached array for ${preset.id}`);
}

// Renamed copy (new object identity, as usePresetLibrary builds it):
// search text must follow the new name, categories stay as computed.
for (const preset of STARTER_PRESETS.slice(0, 25)) {
  const renamed = { ...preset, name: `${preset.name} ZZQXRenameProbe` };
  assert.equal(catalog.getPresetSearchText(renamed), refGetPresetSearchText(renamed));
  assert.ok(catalog.getPresetSearchText(renamed).includes('zzqxrenameprobe'));
  assert.deepEqual(catalog.getPresetCategories(renamed), refGetPresetCategories(renamed));
  assert.notEqual(catalog.getPresetCategories(renamed), catalog.getPresetCategories(preset));
}

// Config-edited copy: toggling audioEnabled must be reflected, never
// served from the original object's cache entry.
for (const preset of STARTER_PRESETS.slice(0, 25)) {
  const edited = {
    ...preset,
    config: { ...preset.config, audioEnabled: !preset.config.audioEnabled },
  };
  assert.deepEqual(catalog.getPresetCategories(edited), refGetPresetCategories(edited));
  assert.equal(catalog.getPresetSearchText(edited), refGetPresetSearchText(edited));
  assert.equal(
    catalog.getPresetCategories(edited).includes('Audio'),
    refGetPresetCategories(edited).includes('Audio'),
  );
}

console.log('cache behaviour: reference identity + recompute-on-new-object OK');
console.log('preset-catalog-memo: ALL PASS');
