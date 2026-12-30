// #491 — materials catalog (the constitutive-law shelf).
//
// What is pinned here:
//  (D) Derivation, not a fixed table: the shipped shelf
//      (MATERIAL_CATALOG_ENTRIES) corresponds to the layer-2
//      registry (MPM_MATERIAL_REGISTRY) entry for entry —
//      same count, same order, same preset numbers, same
//      user-facing names — and deriveMaterialCatalog follows
//      a SYNTHETIC registry (two invented laws) exactly, so
//      the shelf is a function of the registration data.
//  (L) Landed laws only: every shelf entry's preset resolves
//      in the registry, and the registry currently holds
//      exactly the landed set (sand, preset 0).
//  (W) The user's words: display names carry no internal
//      constitutive id, no formula/spec version, no digits;
//      the derivation module's source holds no material name
//      literals of its own (names live in the registry).
//  (P) The existing application path: choosing an entry
//      writes its preset through updateConfig onto the same
//      key the parameter catalog edits
//      (gpgpuMpmMaterialPreset), the Play tab mounts the
//      section, and resolveMpm resolves the written value
//      active for the shelf's entry (the path end to end).
// Run: node scripts/material-catalog-491.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'matcat491-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { deriveMaterialCatalog, MATERIAL_CATALOG_ENTRIES } from './lib/materialCatalog.ts';
      export { MPM_MATERIAL_REGISTRY, mpmMaterialByPreset } from './lib/gpgpuMpmMaterials.ts';
      export { resolveMpm } from './lib/gpgpuMpm.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: BUNDLE,
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const registry = M.MPM_MATERIAL_REGISTRY;
const shelf = M.MATERIAL_CATALOG_ENTRIES;

// (D) The shipped shelf is the registry, entry for entry.
check('D1 shelf count equals registry count', shelf.length === registry.length,
  `${shelf.length} vs ${registry.length}`);
check('D2 shelf follows registry order, presets and names',
  shelf.every((entry, i) => entry.id === registry[i].id
    && entry.preset === registry[i].preset
    && entry.nameJa === registry[i].nameJa
    && entry.nameEn === registry[i].nameEn));

// (D) A synthetic registry passes through exactly — the shelf
// is derived, so invented laws appear without any list edit.
const fakeRegistry = [
  { id: 'fake-alpha', preset: 41, nameJa: '仮の材料甲', nameEn: 'Fake Alpha' },
  { id: 'fake-beta', preset: 7, nameJa: '仮の材料乙', nameEn: 'Fake Beta' },
];
const fakeShelf = M.deriveMaterialCatalog(fakeRegistry);
check('D3 synthetic registry derives through (count and order)',
  fakeShelf.length === 2 && fakeShelf[0].id === 'fake-alpha' && fakeShelf[1].id === 'fake-beta');
check('D4 synthetic entries carry the registry values verbatim',
  fakeShelf.every((entry, i) => entry.preset === fakeRegistry[i].preset
    && entry.nameJa === fakeRegistry[i].nameJa
    && entry.nameEn === fakeRegistry[i].nameEn));

// (L) Landed laws only: the shelf is exactly the registered
// (landed) set; sand at preset 0 and, since U5-2 #531,
// snow at preset 1.
check('L1 every shelf preset resolves in the registry',
  shelf.every((entry) => M.mpmMaterialByPreset(entry.preset)?.id === entry.id));
check('L2 the landed set is exactly sand (preset 0) and snow (preset 1, U5-2 #531)',
  shelf.length === 2 && shelf[0].id === 'sand' && shelf[0].preset === 0
  && shelf[1].id === 'snow' && shelf[1].preset === 1,
  JSON.stringify(shelf.map((e) => [e.id, e.preset])));

// (W) The user's words only.
check('W1 display names carry no internal law id or version',
  shelf.every((entry, i) => !entry.nameJa.includes(registry[i].constitutiveId)
    && !entry.nameEn.includes(registry[i].constitutiveId)
    && !entry.nameJa.includes(registry[i].formulaVersion)
    && !entry.nameEn.includes(registry[i].formulaVersion)));
check('W2 display names carry no digits (no unit or preset numbers)',
  shelf.every((entry) => !/[0-9]/.test(entry.nameJa) && !/[0-9]/.test(entry.nameEn)));
const catalogSource = readFileSync(join(ROOT, 'lib/materialCatalog.ts'), 'utf8');
check('W3 the derivation module holds no material names of its own',
  !catalogSource.includes('砂') && !catalogSource.includes('Sand')
    && !catalogSource.includes('drucker'),
  'names must come from the registry, not from literals in the catalog module');
check('W4 the derivation module reads the registry',
  catalogSource.includes('MPM_MATERIAL_REGISTRY') && catalogSource.includes('.map('));

// (P) The existing application path, end to end.
const sectionSource = readFileSync(join(ROOT, 'components/controlPanelMaterialCatalogSection.tsx'), 'utf8');
check('P1 the section writes the existing key through updateConfig',
  sectionSource.includes("updateConfig('gpgpuMpmMaterialPreset', entry.preset)"));
check('P2 the section renders the derived shelf and no names of its own',
  sectionSource.includes('MATERIAL_CATALOG_ENTRIES')
    && !sectionSource.includes('砂') && !sectionSource.includes('Sand'));
const playTabSource = readFileSync(join(ROOT, 'components/controlPanelPlayTab.tsx'), 'utf8');
check('P3 the Play tab mounts the section',
  playTabSource.includes('MaterialCatalogSection'));
check('P4 the written value resolves active through resolveMpm',
  shelf.every((entry) => M.resolveMpm({
    gpgpuMpmEnabled: true,
    gpgpuMpmMaterialPreset: entry.preset,
  }).active === true));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
