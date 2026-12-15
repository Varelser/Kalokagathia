// FIX-G3-VEL-PIPELINE-DEPS dedicated test.
//
// The defect: the velocity shader swap effect in
// components/useGpgpuSimulationAssets.ts re-runs only when
// a key in its dependency array changes, and rebuilds the
// velocity fragment only when variantKeyOf moves. The
// velocity variant's ruleVelEffects flag is decided by
// buildRuleVelEffectsFragments, which reads
// config.gpgpuPipelineGraph as the aggregate-supply
// material (collectPipelineAggregateBindings): when every
// fx rule's condition reads an aggregate variable
// (agg_<nodeId>), adding or removing the group-aggregate
// node alone flips whether the fragments stand — yet the
// graph key was missing from the velocity deps array, so
// the flag flipped while the effect never re-ran and the
// velocity fragment kept the stale variant. (The
// position-side twin already carries the key;
// FIX-G3-VEL-EFFECT-DEPS covered the two sibling keys
// gpgpuRuleSets / gpgpuCrowdStates.)
//
// This test proves the fix at the mechanism level:
//   Part 1 — the key is in the velocity deps array, every
//     pre-existing dep is kept, and the tails other tests
//     pin verbatim (layer1-wp5) are byte-identical.
//   Part 2 — React's deps comparison (Object.is per entry)
//     over the array extracted from the source: changing
//     exactly gpgpuPipelineGraph changes the projection,
//     so the effect re-runs. (On the pre-fix source this
//     part fails: the recurrence.)
//   Part 3 — with the real lib predicate, the flag
//     actually flips on a lone graph edit, in the exact
//     reproduction shape (all fx rules aggregate-
//     conditioned), plus the two boundaries where the
//     graph cannot flip the flag. The fixtures are the
//     ones scripts/defect-f-agg-fx-supply.test.mjs pins at
//     the lib level; here the predicate is exercised
//     through ruleVelEffectsActive.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'fix-g3-vel-pipelinegraph-deps-entry.ts');
fs.writeFileSync(entry, `
export { ruleVelEffectsActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuRuleVelEffects.ts'))};
`);
const out = join(tmpdir(), 'fix-g3-vel-pipelinegraph-deps-bundle.mjs');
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
ok('deps cover gpgpuPipelineGraph', depKeys.includes('gpgpuPipelineGraph'));
// Placement: right after gpgpuLocalTimeGroups, mid-array
// (the wp5-pinned tail starts later, at
// gpgpuSphSurfaceTensionAkinci, and is untouched below).
ok('gpgpuPipelineGraph sits right after gpgpuLocalTimeGroups',
  depKeys[depKeys.indexOf('gpgpuLocalTimeGroups') + 1] === 'gpgpuPipelineGraph');
// No pre-existing dep was dropped: the rest of the
// fragments-signature material and the downgrade material
// the predicate reads.
for (const key of ['gpgpuParticleRulesLive', 'gpgpuPredationEnabled', 'gpgpuPredationOutcome', 'gpgpuPredationStrike', 'gpgpuPredationStrikeFrames', 'gpgpuPredationGraceSeconds', 'gpgpuGroupsData', 'gpgpuGroupRef', 'gpgpuAttrNames', 'gpgpuAttrNames2', 'gpgpuFlowForceEnabled', 'gpgpuLocalTimeGroups', 'gpgpuSphEnabled']) {
  ok(`pre-existing dep kept: ${key}`, depKeys.includes(key));
}
// The tails layer1-wp5 pins verbatim are byte-identical.
ok('pinned deps tail intact (layer1-wp5, from SphSurfaceTensionAkinci)',
  assets.includes('config.gpgpuSphSurfaceTensionAkinci, config.gpgpuSphSurfaceTensionAkinciMode, config.gpgpuSheeterStrength, config.gpgpuSheeterSurfaceThreshold, config.gpgpuSheeterRange, config.gpgpuFlipParkedHoldEnabled, config.gpgpuNBodyEnabled, config.gpgpuNBodyPhysicsMode, config.gpgpuFlowForceEnabled, config.gpgpuPathFollowEnabled, config.gpgpuPathFollowAttachEnabled, config.gpgpuCurveAssets, config.gpgpuAttrNames, config.gpgpuAttrNames2, config.glslSharedSnippets, config.gpgpuSpawnKinEnabled, config.gpgpuSpawnKinMaxTotal, config.gpgpuCrowdVariation, config.gpgpuOceanEnabled, config.gpgpuMeshSdfEnabled, config.gpgpuMorphObjSource, config.gpgpuMeshSdfMultiEnabled, config.gpgpuMeshSdfBody2ObjSource, config.gpgpuMeshSdfBody3ObjSource, config.gpgpuMeshSdfBody4ObjSource, gl, velSimMat]'));
// The key was NOT also added to the position array by
// this unit (that side already carries it; here we only
// assert the position array is not this unit's edit).
const posClose = assets.indexOf('posSimMat]);');
const posOpen = assets.lastIndexOf('}, [', posClose);
const posEntries = assets.slice(posOpen + 4, posClose + 'posSimMat]'.length).split(',').map((s) => s.trim()).filter(Boolean);
ok('position deps array located for contrast', posEntries.length >= 40);

// ── Part 2: React deps semantics over the projection ──
const GRAPH_DOC = JSON.stringify({
  format: 'pipeline-graph-v1',
  nodes: [
    { id: 'gdef', kind: 'group-def', label: 'GA', enabled: true, params: { id: 'ga' } },
    { id: 'aggCount', kind: 'group-aggregate', label: 'Count', enabled: true, params: { kind: 'count' } },
  ],
  edges: [{ id: 'e1', from: 'gdef', to: 'aggCount', kind: 'data', fromPort: 'group', toPort: 'group' }],
});
const base = { gpgpuPipelineGraph: '', gpgpuParticleRulesLive: '' };
const projection = (c) => depEntries.map((e) => (e.startsWith('config.') ? c[e.slice('config.'.length)] : '<mat>'));
const differs = (a, b) => a.some((v, i) => !Object.is(v, b[i]));
const baseProj = projection(base);
ok('lone change of gpgpuPipelineGraph re-runs the velocity effect',
  differs(baseProj, projection({ ...base, gpgpuPipelineGraph: GRAPH_DOC })));
// Controls: the simulation discriminates — a covered key
// re-runs, an unrelated key does not.
ok('control: covered key re-runs', differs(baseProj, projection({ ...base, gpgpuParticleRulesLive: 'x' })));
ok('control: unrelated key does not re-run', !differs(baseProj, projection({ ...base, gpgpuGravity: 9 })));

// ── Part 3: the flag actually flips (real predicate) ──
// Fixtures follow scripts/defect-f-agg-fx-supply.test.mjs.
const GROUPS = JSON.stringify([{ id: 'ga', name: 'A', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } } }]);
const GRAPH_WITH_AGG = GRAPH_DOC;
const GRAPH_NO_AGG = JSON.stringify({
  format: 'pipeline-graph-v1',
  nodes: [
    { id: 'gdef', kind: 'group-def', label: 'GA', enabled: true, params: { id: 'ga' } },
  ],
  edges: [],
});
const AGG_FX_RULE = { id: 'aggfx', enabled: true, target: { type: 'all' }, condition: 'agg_aggcount > 100', action: { type: 'vel-scale', factor: 0.05 } };
const PLAIN_FX_RULE = { id: 'plainfx', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } };
const NON_FX_RULE = { id: 'rep', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'set-state', state: 1 } };
const cfg = (rules, graph) => ({
  gpgpuGroupsData: GROUPS,
  gpgpuAttrNames: ['a', 'b', 'c', 'd'],
  gpgpuAttrNames2: ['', '', '', ''],
  gpgpuParticleRulesLive: JSON.stringify(rules),
  gpgpuPipelineGraph: graph,
});
// (a) The reproduction shape: the only fx rule is
// aggregate-conditioned, so the graph alone decides.
ok('flag stands when the graph supplies the aggregate the only fx rule reads',
  M.ruleVelEffectsActive(cfg([AGG_FX_RULE], GRAPH_WITH_AGG)) === true);
ok('flag falls when the graph is emptied (rules untouched)',
  M.ruleVelEffectsActive(cfg([AGG_FX_RULE], '')) === false);
ok('flag falls when the group-aggregate node is removed (rules untouched)',
  M.ruleVelEffectsActive(cfg([AGG_FX_RULE], GRAPH_NO_AGG)) === false);
// (b) Boundary 1: a non-aggregate fx rule stands the flag
// regardless of the graph, so a graph edit cannot flip it.
ok('boundary: plain fx rule stands regardless of the graph',
  M.ruleVelEffectsActive(cfg([AGG_FX_RULE, PLAIN_FX_RULE], GRAPH_WITH_AGG)) === true
  && M.ruleVelEffectsActive(cfg([AGG_FX_RULE, PLAIN_FX_RULE], '')) === true);
// (c) Boundary 2: no fx rule at all — the flag never
// stands, whatever the graph does.
ok('boundary: no fx rule, no flag, whatever the graph',
  M.ruleVelEffectsActive(cfg([NON_FX_RULE], GRAPH_WITH_AGG)) === false
  && M.ruleVelEffectsActive(cfg([NON_FX_RULE], '')) === false
  && M.ruleVelEffectsActive(cfg([], GRAPH_WITH_AGG)) === false);

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
