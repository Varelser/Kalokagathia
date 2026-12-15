// FIX-G3-VEL-EFFECT-DEPS dedicated test.
//
// The defect: the velocity shader swap effect in
// components/useGpgpuSimulationAssets.ts re-runs only when
// a key in its dependency array changes, and rebuilds the
// velocity fragment only when variantKeyOf moves. Two of
// the variant's flags read config keys that were missing
// from the deps array:
//   - particleRules reads gpgpuRuleSets through
//     hasEffectiveRulesWithSets (a rules document that only
//     references a set flips on the sets document alone);
//   - crowdBehavior reads gpgpuCrowdStates through
//     crowdBehaviorSupplyStands (with variation = 0, a
//     group's behaviorState resolves only when the states
//     document names it).
// A lone edit of either document flipped its flag while
// the effect never re-ran, so the velocity fragment kept
// the stale variant. (The position-side twin was
// FIX-G3-POS-EFFECT-DEPS.)
//
// This test proves the fix at the mechanism level:
//   Part 1 — both keys are in the velocity deps array,
//     every pre-existing dep is kept, and the tail another
//     test pins verbatim (layer1-wp5) is byte-identical.
//   Part 2 — React's deps comparison (Object.is per entry)
//     over the array extracted from the source: changing
//     exactly one of the two keys changes the projection,
//     so the effect re-runs. (On the pre-fix source this
//     part fails for both keys: the recurrence.)
//   Part 3 — with the real lib predicates, the flags
//     actually flip on a lone document edit, in the exact
//     reproduction shapes, plus the variation > 0 boundary
//     where the states document cannot flip the flag.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'fix-g3-vel-effect-deps-entry.ts');
fs.writeFileSync(entry, `
export { hasEffectiveRulesWithSets } from ${JSON.stringify(join(ROOT, 'lib/gpgpuRuleSets.ts'))};
export { crowdBehaviorSupplyStands } from ${JSON.stringify(join(ROOT, 'lib/gpgpuCrowdBehavior.ts'))};
`);
const out = join(tmpdir(), 'fix-g3-vel-effect-deps-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// ── The velocity deps array, extracted from the source ──
const assets = fs.readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
const depsClose = assets.indexOf('gl, velSimMat]);');
ok('velocity effect deps array located', depsClose >= 0);
const depsOpen = assets.lastIndexOf('}, [', depsClose);
ok('velocity effect deps opening located', depsOpen >= 0 && depsOpen < depsClose);
const depEntries = assets.slice(depsOpen + 4, depsClose + 'gl, velSimMat]'.length).split(',').map((s) => s.trim()).filter(Boolean);
const depKeys = depEntries.filter((e) => e.startsWith('config.')).map((e) => e.slice('config.'.length));
ok('deps array extracted (70+ config entries)', depKeys.length >= 70);

// ── Part 1: coverage ───────────────────────────────────
ok('deps cover gpgpuRuleSets', depKeys.includes('gpgpuRuleSets'));
ok('deps cover gpgpuCrowdStates', depKeys.includes('gpgpuCrowdStates'));
// Placement: each key sits right after its read partner,
// mid-array (the wp5-pinned tail is untouched, see below).
ok('gpgpuRuleSets sits right after gpgpuParticleRules',
  depKeys[depKeys.indexOf('gpgpuParticleRules') + 1] === 'gpgpuRuleSets');
ok('gpgpuCrowdStates sits right after gpgpuGroupsData',
  depKeys[depKeys.indexOf('gpgpuGroupsData') + 1] === 'gpgpuCrowdStates');
// No pre-existing dep was dropped.
for (const key of ['gpgpuParticleRules', 'gpgpuParticleRulesLive', 'gpgpuSpawnRateAbsolute', 'gpgpuGroupsData', 'gpgpuGroupRef', 'gpgpuCrowdVariation', 'gpgpuOceanEnabled', 'gpgpuMeshSdfEnabled', 'gpgpuPredationGraceSeconds']) {
  ok(`pre-existing dep kept: ${key}`, depKeys.includes(key));
}
// The tail layer1-wp5 pins verbatim is byte-identical.
ok('pinned deps tail intact (layer1-wp5)', assets.includes('config.gpgpuCrowdVariation, config.gpgpuOceanEnabled, config.gpgpuMeshSdfEnabled, config.gpgpuMorphObjSource, config.gpgpuMeshSdfMultiEnabled, config.gpgpuMeshSdfBody2ObjSource, config.gpgpuMeshSdfBody3ObjSource, config.gpgpuMeshSdfBody4ObjSource, gl, velSimMat]'));
// The two keys were NOT also added to the position array
// by this unit (that side is FIX-G3-POS-EFFECT-DEPS' own
// scope; here we only assert the velocity array changed).
const posClose = assets.indexOf('posSimMat]);');
const posOpen = assets.lastIndexOf('}, [', posClose);
const posEntries = assets.slice(posOpen + 4, posClose + 'posSimMat]'.length).split(',').map((s) => s.trim()).filter(Boolean);
ok('position deps array located for contrast', posEntries.length >= 40);

// ── Part 2: React deps semantics over the projection ──
const SETS_DOC = JSON.stringify({
  sets: [{ name: 'sel', rules: [{ id: 's1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } }] }],
});
const STATES_DOC = JSON.stringify({
  states: [{ name: 'hunt', pursue: 2, evade: 0, meander: 0.5 }],
  transitions: [],
});
const base = {
  gpgpuParticleRules: '',
  gpgpuRuleSets: '',
  gpgpuCrowdStates: '',
  gpgpuCrowdVariation: 0,
  gpgpuGroupsData: '',
};
const projection = (c) => depEntries.map((e) => (e.startsWith('config.') ? c[e.slice('config.'.length)] : '<mat>'));
const differs = (a, b) => a.some((v, i) => !Object.is(v, b[i]));
const baseProj = projection(base);
ok('lone change of gpgpuRuleSets re-runs the velocity effect',
  differs(baseProj, projection({ ...base, gpgpuRuleSets: SETS_DOC })));
ok('lone change of gpgpuCrowdStates re-runs the velocity effect',
  differs(baseProj, projection({ ...base, gpgpuCrowdStates: STATES_DOC })));
// Controls: the simulation discriminates — a covered key
// re-runs, an unrelated key does not.
ok('control: covered key re-runs', differs(baseProj, projection({ ...base, gpgpuParticleRules: 'x' })));
ok('control: unrelated key does not re-run', !differs(baseProj, projection({ ...base, gpgpuGravity: 9 })));

// ── Part 3: the flags actually flip (real predicates) ──
// (a) A rules document that only references a set: the
// flag is decided by the sets document alone.
const RULES_WITH_REF = JSON.stringify([{ set: 'sel' }]);
ok('rule-set reference resolves only when the sets document lands',
  M.hasEffectiveRulesWithSets(RULES_WITH_REF, '') === false
  && M.hasEffectiveRulesWithSets(RULES_WITH_REF, SETS_DOC) === true);
// (b) variation = 0 and a group naming a behavior state:
// the supply stands only when the states document names it.
const GROUPS_WITH_STATE = JSON.stringify([
  { id: 'g1', name: 'G1', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } }, behaviorState: 'hunt' },
]);
ok('crowd states document alone stands the supply (groups already authored)',
  M.crowdBehaviorSupplyStands({ gpgpuCrowdVariation: 0, gpgpuGroupsData: GROUPS_WITH_STATE, gpgpuCrowdStates: '' }) === false
  && M.crowdBehaviorSupplyStands({ gpgpuCrowdVariation: 0, gpgpuGroupsData: GROUPS_WITH_STATE, gpgpuCrowdStates: STATES_DOC }) === true);
// (c) Boundary: with variation > 0 the flag stands on the
// variation alone, so a states-document edit cannot flip it.
ok('boundary: variation > 0 stands regardless of the states document',
  M.crowdBehaviorSupplyStands({ gpgpuCrowdVariation: 0.5, gpgpuGroupsData: GROUPS_WITH_STATE, gpgpuCrowdStates: '' }) === true
  && M.crowdBehaviorSupplyStands({ gpgpuCrowdVariation: 0.5, gpgpuGroupsData: GROUPS_WITH_STATE, gpgpuCrowdStates: STATES_DOC }) === true);

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
