#!/usr/bin/env node
// batch3-max-scene-reuse.test.mjs — Dedicated tests for Batch 3 Unit 2 (max-scene-reuse).
// Covers Candidates A–D within confirmed scope:
//   A: Bundling reuse units in ProjectData & PresetLibraryData (optional, additive)
//   B: Standalone JSON file export/import for reuse units (preset-reuse-units-v1)
//   C: Key-level authoring for reuse units (opt-in alongside default fixed groups)
//   D: Exposing project import merge mode (opt-in, default replace) + diagnostics confirmation UI
//
// Run: node scripts/batch3-max-scene-reuse.test.mjs

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) {
    failures += 1;
    console.error(`FAIL: ${name}`);
  } else {
    console.log(`PASS: ${name}`);
  }
};
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const tempDir = mkdtempSync(join(tmpdir(), 'batch3-max-scene-reuse-'));
const outfile = join(tempDir, 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export * as U from './lib/presetReuseUnits.ts';
      export * as PS from './lib/projectStateStorage.ts';
      export * as PT from './lib/projectTransferShared.ts';
      export * as AL from './lib/appStateLibrary.ts';
      export * as C from './lib/appStateConfig.ts';
      export * as D from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const { U, PS, PT, AL, C, D } = await import(pathToFileURL(outfile).href);
rmSync(tempDir, { recursive: true, force: true });

const baseConfig = C.normalizeConfig(D.DEFAULT_CONFIG);

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

// =========================================================================
// Candidate A: Bundling reuse units in ProjectData & PresetLibraryData
// =========================================================================

const unit1 = U.createPresetReuseUnit({
  id: 'u-bloom',
  name: 'Bloom Pair',
  source: { ...baseConfig, bloomStrength: 1.8, bloomRadius: 0.65 },
  keys: ['bloomStrength', 'bloomRadius'],
  createdAt: 1700000000000,
});
const unit2 = U.createPresetReuseUnit({
  id: 'u-size',
  name: 'Particle Size',
  source: { ...baseConfig, baseSize: 4.5 },
  keys: ['baseSize'],
  createdAt: 1700000001000,
});
check('A1: sample reuse units created', unit1 !== null && unit2 !== null);

const bundle = U.buildPresetReuseUnitsBundle([unit1, unit2]);
check('A2: buildPresetReuseUnitsBundle produces preset-reuse-units-v1 bundle',
  bundle !== undefined && bundle.format === U.PRESET_REUSE_UNITS_FORMAT && bundle.units.length === 2);
check('A3: buildPresetReuseUnitsBundle returns undefined for empty list',
  U.buildPresetReuseUnitsBundle([]) === undefined);
check('A4: parsePresetReuseUnitsBundle round-trips valid bundle and drops broken items',
  (() => {
    const parsed = U.parsePresetReuseUnitsBundle({
      format: U.PRESET_REUSE_UNITS_FORMAT,
      units: [unit1, { bad: true }, unit2, unit1],
    });
    return parsed !== undefined && parsed.units.length === 2 && sameJson(parsed.units, [unit1, unit2]);
  })());
check('A5: parsePresetReuseUnitsBundle rejects invalid payloads cleanly',
  U.parsePresetReuseUnitsBundle(null) === undefined
  && U.parsePresetReuseUnitsBundle({ format: 'wrong', units: [unit1] }) === undefined
  && U.parsePresetReuseUnitsBundle({ format: U.PRESET_REUSE_UNITS_FORMAT, units: [] }) === undefined);

// Storage + ProjectData bundling (sync & async deep equality)
const projectInput = {
  name: 'Reuse Test Project',
  config: baseConfig,
  activePresetId: 'p1',
  presetBlendDuration: 1.5,
  sequenceLoopEnabled: true,
  presets: [
    {
      id: 'p1',
      name: 'Alpha',
      config: baseConfig,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  presetSequence: [
    { id: 's1', presetId: 'p1', label: 'Step 1' },
  ],
};

// Without window.localStorage (or empty): reuseUnits is omitted
const noUnitsProject = PS.buildProjectData(projectInput);
check('A6: project without stored reuse units omits reuseUnits (backward compatible)',
  noUnitsProject.reuseUnits === undefined);

// Legacy project JSON without reuseUnits parses unchanged
const legacyParsed = PS.parseProjectData(JSON.parse(JSON.stringify(noUnitsProject)));
check('A7: legacy project JSON without reuseUnits parses cleanly',
  legacyParsed !== null && legacyParsed.reuseUnits === undefined);

// With stored reuse units in mock window.localStorage
const mockStorage = makeMemoryStorage();
const prevWindow = globalThis.window;
globalThis.window = { localStorage: mockStorage };
try {
  check('A8: saveStoredPresetReuseUnits persists to localStorage',
    U.saveStoredPresetReuseUnits([unit1, unit2]) === true);
  check('A9: loadStoredPresetReuseUnits reads back identically',
    sameJson(U.loadStoredPresetReuseUnits(), [unit1, unit2]));

  const syncWithUnits = PS.buildProjectData(projectInput);
  const asyncWithUnits = await PS.buildProjectDataAsync(projectInput);
  check('A10: buildProjectData embeds stored reuseUnits bundle',
    syncWithUnits.reuseUnits !== undefined && sameJson(syncWithUnits.reuseUnits.units, [unit1, unit2]));
  check('A11: buildProjectDataAsync matches buildProjectData reuseUnits',
    sameJson(syncWithUnits.reuseUnits, asyncWithUnits.reuseUnits));

  const parsedWithUnits = PS.parseProjectData(JSON.parse(JSON.stringify(syncWithUnits)));
  check('A12: parseProjectData round-trips bundled reuseUnits',
    parsedWithUnits !== null
    && parsedWithUnits.reuseUnits !== undefined
    && sameJson(parsedWithUnits.reuseUnits, syncWithUnits.reuseUnits));
} finally {
  if (prevWindow === undefined) delete globalThis.window;
  else globalThis.window = prevWindow;
}

// PresetLibraryData parsing with and without reuseUnits
const libPayloadBase = {
  version: AL.PRESET_LIBRARY_VERSION,
  exportedAt: '2026-01-01T00:00:00.000Z',
  currentConfig: baseConfig,
  activePresetId: 'p1',
  presetBlendDuration: 1.5,
  sequenceLoopEnabled: true,
  presets: projectInput.presets,
  presetSequence: projectInput.presetSequence,
};
const parsedLibNoUnits = AL.parsePresetLibraryData(libPayloadBase);
check('A13: legacy PresetLibraryData without reuseUnits parses cleanly',
  parsedLibNoUnits !== null && parsedLibNoUnits.reuseUnits === undefined);

const parsedLibWithUnits = AL.parsePresetLibraryData({ ...libPayloadBase, reuseUnits: bundle });
check('A14: PresetLibraryData with reuseUnits round-trips bundle',
  parsedLibWithUnits !== null
  && parsedLibWithUnits.reuseUnits !== undefined
  && sameJson(parsedLibWithUnits.reuseUnits, bundle));

const parsedLibBrokenUnits = AL.parsePresetLibraryData({ ...libPayloadBase, reuseUnits: { format: 'bad' } });
check('A15: PresetLibraryData with malformed reuseUnits drops bundle safely',
  parsedLibBrokenUnits !== null && parsedLibBrokenUnits.reuseUnits === undefined);

// Merging stored reuse units (merge vs replace)
{
  const mem = makeMemoryStorage();
  U.saveStoredPresetReuseUnits([unit1], mem);
  const unit1Updated = { ...unit1, name: 'Bloom Pair Updated' };
  const mergeRes = U.mergeStoredPresetReuseUnits(
    U.buildPresetReuseUnitsBundle([unit1Updated, unit2]),
    'merge',
    mem,
  );
  const afterMerge = U.loadStoredPresetReuseUnits(mem);
  check('A16: mergeStoredPresetReuseUnits(merge) updates matching ID and appends new ID',
    mergeRes.addedCount === 1
    && mergeRes.updatedCount === 1
    && afterMerge.length === 2
    && afterMerge[0].name === 'Bloom Pair Updated'
    && afterMerge[1].id === unit2.id);

  const replaceRes = U.mergeStoredPresetReuseUnits(
    U.buildPresetReuseUnitsBundle([unit2]),
    'replace',
    mem,
  );
  const afterReplace = U.loadStoredPresetReuseUnits(mem);
  check('A17: mergeStoredPresetReuseUnits(replace) replaces stored units',
    replaceRes.totalCount === 1 && afterReplace.length === 1 && afterReplace[0].id === unit2.id);
}

// =========================================================================
// Candidate B: Standalone file export/import for reuse units
// =========================================================================

{
  const exportedJson = U.serializePresetReuseUnits([unit1, unit2]);
  const imported = U.parsePresetReuseUnits(exportedJson);
  check('B1: standalone serialize/parse round-trips preset-reuse-units-v1',
    imported.length === 2 && sameJson(imported, [unit1, unit2]));

  const merged = U.mergePresetReuseUnits([unit1], imported);
  check('B2: standalone import merges cleanly without duplicating existing IDs',
    merged.units.length === 2 && merged.addedCount === 1 && merged.updatedCount === 1);

  check('B3: standalone import rejects invalid JSON as empty array',
    U.parsePresetReuseUnits('not-json').length === 0
    && U.parsePresetReuseUnits('{}').length === 0);
}

const presetsPanelSrc = read('components/controlPanelGlobalPresets.tsx');
check('B4: presets panel wires standalone reuse-unit export and import UI',
  presetsPanelSrc.includes('handleExportReuseUnits')
  && presetsPanelSrc.includes('handleImportReuseUnitsFile')
  && presetsPanelSrc.includes('saveBlobFile')
  && presetsPanelSrc.includes('PRESET_REUSE_UNITS_CHANGED_EVENT'));

// =========================================================================
// Candidate C: Key-level authoring for reuse units
// =========================================================================

{
  const allKeys = U.listReuseUnitCandidateKeys(baseConfig);
  const bloomKeys = U.listReuseUnitCandidateKeys(baseConfig, 'bloom');
  check('C1: listReuseUnitCandidateKeys lists sorted config keys and filters case-insensitively',
    allKeys.length > 20
    && bloomKeys.length > 0
    && bloomKeys.every((k) => k.toLowerCase().includes('bloom'))
    && sameJson(bloomKeys, [...bloomKeys].sort((a, b) => a.localeCompare(b))));

  const customSource = { ...baseConfig, bloomStrength: 2.25, baseSize: 6.5, layer2FlowSpeed: 3.1 };
  const customUnit = U.createPresetReuseUnit({
    name: 'Custom 2 Keys',
    source: customSource,
    keys: ['bloomStrength', 'baseSize'],
  });
  check('C2: createPresetReuseUnit captures arbitrary individual keys',
    customUnit !== null && sameJson(customUnit.keys, ['bloomStrength', 'baseSize']));

  const target = { ...baseConfig, bloomStrength: 0.2, baseSize: 1.0, layer2FlowSpeed: 0.4 };
  const applied = U.applyPresetReuseUnit(target, customUnit);
  check('C3: applying key-level unit touches only its keys and leaves others intact',
    applied.bloomStrength === 2.25 && applied.baseSize === 6.5 && applied.layer2FlowSpeed === 0.4);
}

check('C4: presets panel defaults to groups mode with opt-in key-level authoring UI',
  presetsPanelSrc.includes("useState<'groups' | 'keys'>('groups')")
  && presetsPanelSrc.includes('createPresetReuseUnit({')
  && presetsPanelSrc.includes('listReuseUnitCandidateKeys('));

// =========================================================================
// Candidate D: Project import merge mode + diagnostics confirmation UI
// =========================================================================

{
  const incomingProject = PS.buildProjectData({
    name: 'Incoming Scene',
    config: baseConfig,
    activePresetId: 'p-collide',
    presetBlendDuration: 2.0,
    sequenceLoopEnabled: false,
    presets: [
      {
        id: 'p-collide',
        name: 'Colliding Preset',
        config: baseConfig,
        createdAt: '2026-02-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      },
      {
        id: 'p-fresh',
        name: 'Fresh Preset',
        config: baseConfig,
        createdAt: '2026-02-02T00:00:00.000Z',
        updatedAt: '2026-02-02T00:00:00.000Z',
      },
    ],
    presetSequence: [
      { id: 'seq-collide', presetId: 'p-collide', label: 'Colliding Step' },
      { id: 'seq-orphan', presetId: 'p-missing', label: 'Orphan Step' },
    ],
  });

  let seq = 0;
  const prepared = PT.prepareImportedProjectData(incomingProject, {
    importMode: 'merge',
    existingPresetIds: new Set(['p-collide']),
    existingSequenceIds: new Set(['seq-collide']),
    createIdSuffix: () => `t${++seq}`,
  });

  check('D1: merge mode remaps colliding preset ID and keeps non-colliding ID',
    prepared.diagnostics.remappedPresetIdCount === 1
    && prepared.importedPresets[0].id !== 'p-collide'
    && prepared.importedPresets[1].id === 'p-fresh');
  check('D2: merge mode regenerates colliding sequence ID and drops orphan step',
    prepared.diagnostics.regeneratedSequenceIdCount === 1
    && prepared.diagnostics.droppedOrphanSequenceCount === 1
    && prepared.importedSequence.length === 1
    && prepared.importedSequence[0].presetId === prepared.importedPresets[0].id);

  const notice = PT.buildProjectMergeNotice(
    prepared.project,
    prepared.importedPresets.length,
    prepared.importedSequence.length,
    prepared.diagnostics,
  );
  check('D3: buildProjectMergeNotice includes counts and diagnostics suffix',
    notice.includes('2 presets')
    && notice.includes('1 sequence steps')
    && notice.includes('1 preset IDs remapped')
    && notice.includes('1 sequence IDs regenerated')
    && notice.includes('1 orphan sequence steps dropped'));
}

const useProjectTransferSrc = read('lib/useProjectTransfer.ts');
check('D4: useProjectTransfer defaults to replace and stages pendingProjectMerge for merge mode',
  useProjectTransferSrc.includes("useState<ProjectImportMode>('replace')")
  && useProjectTransferSrc.includes('setPendingProjectMerge({')
  && useProjectTransferSrc.includes('confirmPendingProjectMerge')
  && useProjectTransferSrc.includes('cancelPendingProjectMerge')
  && useProjectTransferSrc.includes('mergeStoredPresetReuseUnits(parsed.reuseUnits'));

const projectIOSrc = read('components/controlPanelProjectIO.tsx');
check('D5: ControlPanelProjectIO exposes Replace/Merge toggle and diagnostics confirmation UI',
  projectIOSrc.includes("label=\"Import Mode\"")
  && projectIOSrc.includes("{ label: 'Replace', val: 'replace' }, { label: 'Merge', val: 'merge' }")
  && projectIOSrc.includes('Merge Diagnostics Confirmation')
  && projectIOSrc.includes('Confirm Merge')
  && projectIOSrc.includes('remappedPresetIdCount')
  && projectIOSrc.includes('regeneratedSequenceIdCount')
  && projectIOSrc.includes('droppedOrphanSequenceCount'));

const useLibraryTransferSrc = read('lib/useLibraryTransfer.ts');
check('A18: useLibraryTransfer embeds and restores reuseUnits on export/import',
  useLibraryTransferSrc.includes('getPresetReuseUnitsBundleForExport()')
  && useLibraryTransferSrc.includes('mergeStoredPresetReuseUnits(parsed.reuseUnits'));

// =========================================================================
// Summary
// =========================================================================
if (failures > 0) {
  console.error(`batch3-max-scene-reuse: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`batch3-max-scene-reuse: ${checks}/${checks} checks passed`);
console.log('ALL PASS');
