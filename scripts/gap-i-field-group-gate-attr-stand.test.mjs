// Gap I regression pin (2026-12-02): the field group
// gate read the final attribute texture through a dark
// gate — the velocity pass's enable already carried
// fieldGroupGateActive, but the attribute bake's
// standing condition had no term for it (only the
// different layer-slot condition), so a gate-only
// configuration never stood the bake, the texture
// stayed null, and the gate silently could not act
// (attr-consumer enumeration crosscheck 2026-12-01,
// gap I). The fix adds the field module's own gate
// resolution to the standing condition. This test pins
// the predicate's truth table and the wiring point.
import { build } from 'esbuild';
import {mkdtempSync,  readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gap-i-field-group-gate-attr-stand-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { fieldGroupGateActive, fieldLayerSlotAttrActive } from './lib/gpgpuFieldInstances.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const GROUPS_JSON = JSON.stringify([
  { id: 'gpred', name: 'P', source: { kind: 'predicate', predicate: { slot: 0, mode: 'band', low: 0.2, high: 0.8, invert: false } } },
  { id: 'gsnap', name: 'S', source: { kind: 'snapshot', indicesB64: 'AAAA' } },
]);
const inst = (over) => JSON.stringify([{ kind: 'vortex', pos: [10, 0, 0], radius: 50, strength: 1.5, tilt: 0.3, falloff: 'linear', ...over }]);
const layer = (over) => JSON.stringify([{ name: 'L', weight: 0.7, slot: -1, members: [0], ...over }]);

// -- the standing predicate's truth table ---------------------------------------
check('stands: instance gated by a predicate group',
  M.fieldGroupGateActive({ gpgpuFieldInstances: inst({ group: 'gpred' }), gpgpuGroupsData: GROUPS_JSON }) === true);
check('stands: layer gated by a snapshot (baked) group',
  M.fieldGroupGateActive({ gpgpuFieldLayers: layer({ group: 'gsnap' }), gpgpuGroupsData: GROUPS_JSON }) === true);
check('dark: instance without a group',
  M.fieldGroupGateActive({ gpgpuFieldInstances: inst({}), gpgpuGroupsData: GROUPS_JSON }) === false);
check('dark: instance with an unresolved group ref',
  M.fieldGroupGateActive({ gpgpuFieldInstances: inst({ group: 'nope' }), gpgpuGroupsData: GROUPS_JSON }) === false);
check('dark: gated instance but no group definitions',
  M.fieldGroupGateActive({ gpgpuFieldInstances: inst({ group: 'gpred' }) }) === false);
check('dark: defaults', M.fieldGroupGateActive({}) === false);
// The layer-slot condition is a different predicate and
// stays dark for the gated layer above (slot -1), which
// is why the gate needed its own term.
check('the layer-slot predicate stays dark for the gated layer (slot -1)',
  M.fieldLayerSlotAttrActive({ gpgpuFieldLayers: layer({ group: 'gsnap' }), gpgpuGroupsData: GROUPS_JSON }) === false);

// -- wiring point: the bake's standing condition --------------------------------
const runtime = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
check('standing: the runtime resolves the field gate predicate',
  runtime.includes('const fieldGroupGateAttrStands = fieldGroupGateActive(config);'));
check('standing: the signature carries the field gate term',
  // PIN RE-RECORDED 2026-12-02 (gap J): a further term
  // (localTimeAttrStands) was appended after the field
  // group gate term, so it is no longer the last one.
  // The pin now requires the term's presence, not its
  // position. (Same re-record as gaps G/H/I.)
  /const attrSignature = \([^)]*\|\| fieldGroupGateAttrStands(\s*\|\||\))/.test(runtime));

// The consumption side is unchanged (the velocity pass
// enable already carried the term).
const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
check('the velocity enable still carries the gate term',
  passes.includes('fieldGroupGateActive(config)'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
