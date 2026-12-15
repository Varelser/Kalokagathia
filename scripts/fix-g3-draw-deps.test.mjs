// FIX-G3-DRAW-DEPS-LIFECYCLE-ETC dedicated test.
//
// The defect: the draw variant effect in
// components/useGpgpuDrawAssets.ts re-runs only when a key
// in its dependency array changes, and swaps the draw
// strings only when one of its 22 variant terms moves. Two
// of the terms read config keys the deps array did not
// carry:
//   - ruleDisplayMerged = mergedSupplyActive(config,
//     texSize): the merged plan's null-ness is decided by
//     the plan's fragment test (over the lifecycle-merged
//     rule list, with the attribute-name options) and by
//     the column supply's existence (path asset sources +
//     emitter list). Since FIX-MERGEDSUPPLY-LIFECYCLE-
//     SIGNATURE (#254) and FIX-COLUMNSUPPLY-CURVEASSETS-
//     SIGNATURE (#256) landed, the plan recomputes on a
//     lone edit of gpgpuLifecycle / gpgpuAttrNames /
//     gpgpuAttrNames2 / gpgpuSteerSeekPath (singular) /
//     gpgpuEmitters / gpgpuCurveAssets — while the draw
//     effect never re-ran, so the draw strings kept the
//     stale merged term while the bound texture and
//     uLiveTexYScale followed the fresh plan every frame.
//   - rulePose = ruleVelEffectsActive(config): the fx
//     fragment trio is built from the predation-merged
//     list with the attribute names as options and the
//     pipeline graph as the aggregate supply. A lone edit
//     of gpgpuAttrNames / gpgpuAttrNames2 /
//     gpgpuPipelineGraph can flip the trio's null-ness
//     while the draw effect never re-ran, so the pose
//     section stayed in (or out of) the draw strings while
//     the fx pass lifecycle and the per-frame pose supply
//     resolved fresh.
// The velocity side closed the same holes in #242 / #247
// and the position side in #267; the draw side was the
// remaining consumer (delineation memo:
// expanded-ruler/unit-material-obs-lifecycle-draw-deps-
// 20261213.md).
//
// This test proves the fix at the mechanism level:
//   Part 0 — source pins: the effect's two terms resolve
//     through the real lib predicates named above.
//   Part 1 — every determined key is in the deps array,
//     no pre-existing dep was dropped, the pinned tail is
//     byte-identical.
//   Part 2 — React's deps comparison (Object.is per
//     entry) over the array extracted from the source:
//     changing exactly one determined key changes the
//     projection, so the effect re-runs. (On the pre-fix
//     source this part fails for every determined key:
//     the recurrence.)
//   Part 3 — the plan path: with the real
//     mergedSupplyActive, a lone edit of each plan-side
//     key flips the plan's standing in the reproduction
//     shapes (the fragment test and the supply existence
//     each isolated).
//   Part 4 — the rulePose path: with the real
//     ruleVelEffectsActive, a lone edit of each fx-side
//     key flips the flag — including gpgpuPipelineGraph,
//     whose flip is demonstrated at the lib-function
//     level (the aggregate bindings appear and the trio
//     stands), not merely as deps coverage.
//   Part 5 — the string layer: buildDrawVert /
//     buildDrawFrag actually change when the two terms
//     flip (and the merged difference is inert while
//     ruleDisplay does not stand — the manifestation
//     premise of the delineation memo §2 (b)).
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'fix-g3-draw-deps-entry.ts');
fs.writeFileSync(entry, `
export { mergedSupplyActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMergedSupply.ts'))};
export { ruleVelEffectsActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuRuleVelEffects.ts'))};
export { collectPipelineAggregateBindings } from ${JSON.stringify(join(ROOT, 'lib/pipelineAggregateSupply.ts'))};
export { parsePipelineGraph } from ${JSON.stringify(join(ROOT, 'lib/pipelineGraph.ts'))};
export { normalizeAttrNames } from ${JSON.stringify(join(ROOT, 'lib/gpgpuAttributes.ts'))};
export { resolvePathAsset } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPathAssets.ts'))};
export { emitterListActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuEmitterList.ts'))};
export { buildDrawVert, buildDrawFrag } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderPoints.ts'))};
`);
const out = join(tmpdir(), 'fix-g3-draw-deps-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// ── The deps array, extracted from the source ──────────
const assets = fs.readFileSync(join(ROOT, 'components/useGpgpuDrawAssets.ts'), 'utf8');
const refAt = assets.indexOf('const drawVariantRef');
ok('draw variant ref located', refAt >= 0);
const depsOpen = assets.indexOf('}, [', refAt);
const depsClose = assets.indexOf(']);', depsOpen);
ok('draw effect deps array located', depsOpen >= 0 && depsClose > depsOpen);
const depEntries = assets.slice(depsOpen + 4, depsClose).split(',').map((s) => s.trim()).filter(Boolean);
const depKeys = depEntries.filter((e) => e.startsWith('config.')).map((e) => e.slice('config.'.length));
ok('deps array extracted (48 config entries)', depKeys.length >= 48);

const TARGET_KEYS = [
  'gpgpuLifecycle',
  'gpgpuAttrNames',
  'gpgpuAttrNames2',
  'gpgpuSteerSeekPath',
  'gpgpuEmitters',
  'gpgpuCurveAssets',
  'gpgpuPipelineGraph',
];

// ── Part 0: source pins ────────────────────────────────
// The effect's merged term resolves through the real plan
// predicate, and the pose term is exactly the lib's
// standing test (the velocity variant's own resolution
// point), so Parts 3–4 exercise the effect's own inputs.
ok('effect computes ruleDisplayMerged via mergedSupplyActive',
  assets.slice(refAt, depsClose).includes('ruleDisplayMerged: mergedSupplyActive(drawConfig, texSize)'));
const poseAt = assets.indexOf('export function rulePoseVariantOn');
ok('rulePoseVariantOn is exactly ruleVelEffectsActive',
  poseAt >= 0 && assets.slice(poseAt, poseAt + 200).includes('return ruleVelEffectsActive(config);'));
// The fx fragments cache signature carries the graph key,
// so back-to-back evaluations in one process cannot serve
// a stale trio across a graph-only edit (the cache half of
// the PipelineGraph mechanism).
const rve = fs.readFileSync(join(ROOT, 'lib/gpgpuRuleVelEffects.ts'), 'utf8');
const sigAt = rve.indexOf('function fragmentsSignature');
ok('fragments signature carries gpgpuPipelineGraph',
  sigAt >= 0 && rve.slice(sigAt, sigAt + 700).includes('config.gpgpuPipelineGraph'));

// ── Part 1: coverage ───────────────────────────────────
for (const key of TARGET_KEYS) {
  ok(`deps cover ${key}`, depKeys.includes(key));
}
// No pre-existing dep was dropped.
for (const key of ['gpgpuParticleRulesLive', 'gpgpuGroupsData', 'gpgpuFieldInstances', 'gpgpuFieldLayers', 'gpgpuSteerSeekPaths', 'gpgpuSteerSeekPathSvg', 'gpgpuPredationEnabled', 'gpgpuPredationOutcome', 'gpgpuPredationStrike', 'gpgpuPredationStrikeFrames', 'gpgpuPredationGraceSeconds', 'gpgpuAttrCloudAtlasEnabled']) {
  ok(`pre-existing dep kept: ${key}`, depKeys.includes(key));
}
ok('pinned deps tail intact', assets.includes('config.gpgpuAttrCloudAtlasEnabled, drawMat, oitPointsMat]'));

// ── Fixtures ───────────────────────────────────────────
const EMITTERS_DOC = JSON.stringify([{ shape: 'sphere', pos: [0, 0, 0] }]);
const LC_DOC_FULL = JSON.stringify({
  birth: { condition: 'age < 0.05', action: { type: 'set-state', state: 1 } },
  life: null,
  death: { condition: '', action: { type: 'kill' } },
  daemons: [
    { kind: 'age', mode: 'above', threshold: 0.9 },
    { kind: 'density', mode: 'below', threshold: 0.05 },
    { kind: 'speed', mode: 'above', threshold: 30 },
  ],
});
const LC_USER_FX = JSON.stringify([
  { id: 'fx1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } },
]);
const PLAIN_REP_RULE = JSON.stringify([
  { id: 'rep', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'set-state', state: 1 } },
]);
const CURVE_DOC = JSON.stringify({
  v: 1,
  curves: [{
    name: 'arc', closed: false,
    anchors: [
      { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
      { p: [5, 2, 0], in: [0, 0, 0], out: [0, 0, 0] },
      { p: [10, 4, 0], in: [0, 0, 0], out: [0, 0, 0] },
    ],
  }],
});
const GRAPH_DOC = JSON.stringify({
  format: 'pipeline-graph-v1',
  nodes: [
    { id: 'gdef', kind: 'group-def', label: 'GA', enabled: true, params: { id: 'ga' } },
    { id: 'aggCount', kind: 'group-aggregate', label: 'Count', enabled: true, params: { kind: 'count' } },
  ],
  edges: [{ id: 'e1', from: 'gdef', to: 'aggCount', kind: 'data', fromPort: 'group', toPort: 'group' }],
});
const BASE = {
  gpgpuParticleRulesLive: '',
  gpgpuPredationEnabled: false,
  gpgpuPredationOutcome: '',
  gpgpuPredationBirth: true,
  gpgpuPredationStrike: '',
  gpgpuPredationStrikeFrames: 1,
  gpgpuPredationGraceSeconds: 0,
  gpgpuLifecycle: '',
  gpgpuGroupsData: '',
  gpgpuAttrNames: [],
  gpgpuAttrNames2: [],
  gpgpuFieldInstances: '',
  gpgpuFieldLayers: '',
  gpgpuSteerSeekPath: '',
  gpgpuSteerSeekPaths: '',
  gpgpuSteerSeekPathSvg: '',
  gpgpuSteerSeekPathSvgScale: 100,
  gpgpuSteerSeekPathSlot: -1,
  gpgpuCurveAssets: '',
  gpgpuEmitters: '',
  gpgpuEmitDeform: '',
  gpgpuPipelineGraph: '',
  gpgpuFlowForceEnabled: false,
};
const TS = 64;

// ── Part 2: React deps semantics over the projection ──
const projection = (c) => depEntries.map((e) => (e.startsWith('config.') ? c[e.slice('config.'.length)] : '<mat>'));
const differs = (a, b) => a.some((v, i) => !Object.is(v, b[i]));
const baseProj = projection(BASE);
const TOGGLES = {
  gpgpuLifecycle: LC_DOC_FULL,
  gpgpuAttrNames: ['wchan'],
  gpgpuAttrNames2: ['xchan'],
  gpgpuSteerSeekPath: '0,0,0;10,0,0',
  gpgpuEmitters: EMITTERS_DOC,
  gpgpuCurveAssets: CURVE_DOC,
  gpgpuPipelineGraph: GRAPH_DOC,
};
for (const key of TARGET_KEYS) {
  ok(`lone change of ${key} re-runs the draw effect`,
    differs(baseProj, projection({ ...BASE, [key]: TOGGLES[key] })));
}
// Controls: the simulation discriminates — a covered key
// outside the target set re-runs, an unrelated key does not.
ok('control: covered non-target key re-runs', differs(baseProj, projection({ ...BASE, gpgpuParticleRulesLive: 'x' })));
ok('control: unrelated key does not re-run', !differs(baseProj, projection({ ...BASE, gpgpuGravity: 9 })));

// ── Part 3: the plan path (real mergedSupplyActive) ────
// (a) Lifecycle: the supply stands (emitter list), the
// user rules are fx-only, so the plan's fragment test is
// decided by the lifecycle document alone.
const lcBase = { ...BASE, gpgpuEmitters: EMITTERS_DOC, gpgpuParticleRulesLive: LC_USER_FX };
ok('plan down: fx-only rules and no lifecycle document', M.mergedSupplyActive(lcBase, TS) === false);
ok('plan stands: adding the daemon document alone', M.mergedSupplyActive({ ...lcBase, gpgpuLifecycle: LC_DOC_FULL }, TS) === true);
const lcDocOnly = { ...BASE, gpgpuEmitters: EMITTERS_DOC, gpgpuLifecycle: LC_DOC_FULL };
ok('plan stands: the document alone (no user rules)', M.mergedSupplyActive(lcDocOnly, TS) === true);
ok('plan falls: clearing the document alone', M.mergedSupplyActive({ ...lcDocOnly, gpgpuLifecycle: '' }, TS) === false);
ok('control: no supply, no plan, whatever the document', M.mergedSupplyActive({ ...lcDocOnly, gpgpuEmitters: '' }, TS) === false);

// (b) AttrNames (plan path): the only consumption rule
// is a set-attr whose channel resolves only while the
// name is authored.
const SETATTR_RULE = JSON.stringify([
  { id: 'sa', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'set-attr', slot: 'wchan', expr: '0.5' } },
]);
const saBase = { ...BASE, gpgpuEmitters: EMITTERS_DOC, gpgpuParticleRulesLive: SETATTR_RULE };
ok('plan down: set-attr channel unresolvable (names empty)', M.mergedSupplyActive(saBase, TS) === false);
ok('plan stands: authoring the channel name alone', M.mergedSupplyActive({ ...saBase, gpgpuAttrNames: ['wchan'] }, TS) === true);

// (c) AttrNames2 (plan path): the only consumption rule
// is a kill whose condition reads an ext channel that
// exists only in the second name set.
const EXT_COND_RULE = JSON.stringify([
  { id: 'k', enabled: true, target: { type: 'all' }, condition: 'xchan > 0', action: { type: 'kill' } },
]);
const extBase = { ...BASE, gpgpuEmitters: EMITTERS_DOC, gpgpuParticleRulesLive: EXT_COND_RULE };
ok('plan down: condition reads an undeclared ext channel', M.mergedSupplyActive(extBase, TS) === false);
ok('plan stands: authoring the ext channel name alone', M.mergedSupplyActive({ ...extBase, gpgpuAttrNames2: ['xchan'] }, TS) === true);

// (d) Supply existence: a plain REP rule stands, so the
// plan is decided by the supply alone — each of the
// three supply-side keys flips it on its own.
const repBase = { ...BASE, gpgpuParticleRulesLive: PLAIN_REP_RULE };
ok('plan down: REP stands but no supply exists', M.mergedSupplyActive(repBase, TS) === false);
ok('plan stands: the singular legacy path alone supplies',
  M.mergedSupplyActive({ ...repBase, gpgpuSteerSeekPath: '0,0,0;10,0,0;20,0,0' }, TS) === true);
ok('path asset flips on the singular path alone',
  M.resolvePathAsset(repBase).active === false
  && M.resolvePathAsset({ ...repBase, gpgpuSteerSeekPath: '0,0,0;10,0,0' }).active === true);
ok('plan stands: the emitter list alone supplies',
  M.mergedSupplyActive({ ...repBase, gpgpuEmitters: EMITTERS_DOC }, TS) === true);
ok('emitter list flips on the document alone',
  M.emitterListActive({ gpgpuEmitters: '' }) === false
  && M.emitterListActive({ gpgpuEmitters: EMITTERS_DOC }) === true);
ok('plan stands: the curve assets alone supply',
  M.mergedSupplyActive({ ...repBase, gpgpuCurveAssets: CURVE_DOC }, TS) === true);
ok('path asset flips on the curve document alone',
  M.resolvePathAsset({ ...repBase, gpgpuCurveAssets: CURVE_DOC }).active === true);

// ── Part 4: the rulePose path (real ruleVelEffectsActive) ──
// (a) AttrNames: an fx rule whose condition reads a
// channel in the first name set.
const FX_COND_NAME = JSON.stringify([
  { id: 'fx', enabled: true, target: { type: 'all' }, condition: 'wchan > 0', action: { type: 'vel-scale', factor: 0.5 } },
]);
ok('fx down: condition reads an undeclared channel',
  M.ruleVelEffectsActive({ ...BASE, gpgpuParticleRulesLive: FX_COND_NAME }) === false);
ok('fx stands: authoring the channel name alone',
  M.ruleVelEffectsActive({ ...BASE, gpgpuParticleRulesLive: FX_COND_NAME, gpgpuAttrNames: ['wchan'] }) === true);
// (b) AttrNames2: the same through the second name set.
const FX_COND_EXT = JSON.stringify([
  { id: 'fx', enabled: true, target: { type: 'all' }, condition: 'xchan > 0', action: { type: 'vel-scale', factor: 0.5 } },
]);
ok('fx down: condition reads an undeclared ext channel',
  M.ruleVelEffectsActive({ ...BASE, gpgpuParticleRulesLive: FX_COND_EXT }) === false);
ok('fx stands: authoring the ext channel name alone',
  M.ruleVelEffectsActive({ ...BASE, gpgpuParticleRulesLive: FX_COND_EXT, gpgpuAttrNames2: ['xchan'] }) === true);

// (c) PipelineGraph — the flip at the lib-function level
// (the registration condition for this key): fixtures
// follow scripts/defect-f-agg-fx-supply.test.mjs via
// FIX-G3-VEL-PIPELINE-DEPS (#247). The only fx rule is
// aggregate-conditioned, so the graph alone decides.
const GROUPS = JSON.stringify([{ id: 'ga', name: 'A', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } } }]);
const GRAPH_NO_AGG = JSON.stringify({
  format: 'pipeline-graph-v1',
  nodes: [{ id: 'gdef', kind: 'group-def', label: 'GA', enabled: true, params: { id: 'ga' } }],
  edges: [],
});
const AGG_FX_RULE = { id: 'aggfx', enabled: true, target: { type: 'all' }, condition: 'agg_aggcount > 100', action: { type: 'vel-scale', factor: 0.05 } };
const PLAIN_FX_RULE = { id: 'plainfx', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } };
const NON_FX_RULE = { id: 'rep', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'set-state', state: 1 } };
const pgCfg = (rules, graph) => ({
  gpgpuGroupsData: GROUPS,
  gpgpuAttrNames: ['a', 'b', 'c', 'd'],
  gpgpuAttrNames2: ['', '', '', ''],
  gpgpuParticleRulesLive: JSON.stringify(rules),
  gpgpuPipelineGraph: graph,
  gpgpuFlowForceEnabled: false,
});
ok('aggregate bindings appear with the graph document',
  M.collectPipelineAggregateBindings(M.parsePipelineGraph(GRAPH_DOC), M.normalizeAttrNames(['a', 'b', 'c', 'd'])).bindings.length > 0);
ok('empty graph text parses to no graph', M.parsePipelineGraph('') === null);
ok('fx stands when the graph supplies the aggregate the only fx rule reads',
  M.ruleVelEffectsActive(pgCfg([AGG_FX_RULE], GRAPH_DOC)) === true);
ok('fx falls when the graph is emptied (rules untouched)',
  M.ruleVelEffectsActive(pgCfg([AGG_FX_RULE], '')) === false);
ok('fx falls when the group-aggregate node is removed (rules untouched)',
  M.ruleVelEffectsActive(pgCfg([AGG_FX_RULE], GRAPH_NO_AGG)) === false);
ok('control: the same rule with an empty condition stands regardless of the graph',
  M.ruleVelEffectsActive(pgCfg([{ ...AGG_FX_RULE, condition: '' }], '')) === true);
ok('boundary: plain fx rule stands regardless of the graph',
  M.ruleVelEffectsActive(pgCfg([AGG_FX_RULE, PLAIN_FX_RULE], GRAPH_DOC)) === true
  && M.ruleVelEffectsActive(pgCfg([AGG_FX_RULE, PLAIN_FX_RULE], '')) === true);
ok('boundary: no fx rule, no flag, whatever the graph',
  M.ruleVelEffectsActive(pgCfg([NON_FX_RULE], GRAPH_DOC)) === false
  && M.ruleVelEffectsActive(pgCfg([NON_FX_RULE], '')) === false);

// ── Part 5: the string layer ───────────────────────────
// The merged difference exists exactly while ruleDisplay
// stands (the manifestation premise), and the pose term
// moves both draw strings.
ok('draw vert changes when the merged term flips (ruleDisplay standing)',
  M.buildDrawVert({ ruleDisplay: true, ruleDisplayMerged: true }) !== M.buildDrawVert({ ruleDisplay: true, ruleDisplayMerged: false }));
ok('merged vert carries uLiveTexYScale, the plain vert does not',
  M.buildDrawVert({ ruleDisplay: true, ruleDisplayMerged: true }).includes('uLiveTexYScale')
  && !M.buildDrawVert({ ruleDisplay: true, ruleDisplayMerged: false }).includes('uLiveTexYScale'));
ok('merged term is inert while ruleDisplay does not stand',
  M.buildDrawVert({ ruleDisplay: false, ruleDisplayMerged: true }) === M.buildDrawVert({ ruleDisplay: false, ruleDisplayMerged: false }));
ok('draw frag changes when the pose term flips',
  M.buildDrawFrag({ rulePose: true }) !== M.buildDrawFrag({ rulePose: false }));
ok('draw vert changes when the pose term flips',
  M.buildDrawVert({ rulePose: true }) !== M.buildDrawVert({ rulePose: false }));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
