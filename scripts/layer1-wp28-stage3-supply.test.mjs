// WP28 stage 3: the group-aggregate live supply (bindings,
// CPU supply, classification gate, REP fragment emission,
// twin agreement) and data matching (modes, correspondence
// table, group-tree branches, compiler collection).
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
function ok(name, cond) {
  if (!cond) { console.error('FAIL', name); process.exit(1); }
  passed++;
  console.log('PASS ', name);
}
function near(a, b, tol = 1e-6) { return Math.abs(a - b) <= tol; }

const dir = mkdtempSync(join(tmpdir(), 'wp28s3-'));
const root = process.cwd();
writeFileSync(join(dir, 'entry.ts'), `
export {
  collectPipelineAggregateBindings, computeAggregateSupply, aggregateSupplyVars,
  aggregateReadbackInterval, aggregateVarName, PIPELINE_AGGREGATE_MAX,
} from '${join(root, 'lib/pipelineAggregateSupply.ts')}';
export { computePipelineGroupCentroid } from '${join(root, 'lib/pipelineCross.ts')}';
export { compilePipelineGraphToLiveRules } from '${join(root, 'lib/pipelineCompiler.ts')}';
export { evaluatePipelineCrossStep } from '${join(root, 'lib/pipelineCross.ts')}';
export {
  classifyLiveRules as classifyLive, buildRuleEvalFragment as buildFrag,
} from '${join(root, 'lib/gpgpuParticleRulesLive.ts')}';
export {
  evaluateDataMatch, rewriteMatchPath, branchesFromGroupTree,
} from '${join(root, 'lib/pipelineMatching.ts')}';
export { PIPELINE_NODE_DEFINITIONS } from '${join(root, 'lib/pipelineGraph.ts')}';
`);
const out = join(dir, 'bundle.mjs');
await build({
  entryPoints: [join(dir, 'entry.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out,
  absWorkingDir: process.cwd(),
});
const M = await import(out);

const defs = [{
  id: 'ga', name: 'A',
  source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } },
}];
const attr = new Float32Array([0.9, 0, 0, 0, 0.2, 0, 0, 0, 0.8, 0, 0, 0, 0.1, 0, 0, 0]);
const graphOf = (nodes, edges) => ({ version: 1, nodes, edges });
const aggGraph = graphOf([
  { id: 'gdef', kind: 'group-def', label: 'GA', enabled: true, params: { id: 'ga' } },
  { id: 'aggCount', kind: 'group-aggregate', label: 'Count', enabled: true, params: { kind: 'count' } },
  { id: 'aggMean', kind: 'group-aggregate', label: 'Mean', enabled: true, params: { kind: 'mean-slot', slot: 0 } },
  { id: 'aggCen', kind: 'group-aggregate', label: 'Cen', enabled: true, params: { kind: 'centroid' } },
], [
  { id: 'e1', from: 'gdef', to: 'aggCount', kind: 'data', fromPort: 'group', toPort: 'group' },
  { id: 'e2', from: 'gdef', to: 'aggMean', kind: 'data', fromPort: 'group', toPort: 'group' },
  { id: 'e3', from: 'gdef', to: 'aggCen', kind: 'data', fromPort: 'group', toPort: 'group' },
]);

// ── Bindings ──
const { bindings, issues } = M.collectPipelineAggregateBindings(aggGraph, ['a']);
ok('bindings collect in document order with no issues', bindings.length === 3 && issues.length === 0);
ok('binding variables are agg_<nodeId> (lowercased like every identifier)',
  bindings[0].varName === 'agg_aggcount' && bindings[2].varName === 'agg_aggcen');
{
  const orphan = M.collectPipelineAggregateBindings(graphOf([
    { id: 'aggX', kind: 'group-aggregate', label: 'X', enabled: true, params: {} },
  ], []), []);
  ok('an aggregate without a group is an issue, not a binding',
    orphan.bindings.length === 0 && orphan.issues[0].reason === 'group-aggregate-no-group');
  const many = { version: 1, nodes: [{ id: 'gdef', kind: 'group-def', label: 'G', enabled: true, params: { id: 'ga' } }], edges: [] };
  for (let i = 0; i < M.PIPELINE_AGGREGATE_MAX + 2; i++) {
    many.nodes.push({ id: `a${i}`, kind: 'group-aggregate', label: 'A', enabled: true, params: { groupId: 'ga' } });
  }
  const capped = M.collectPipelineAggregateBindings(many, []);
  ok('bindings cap at the supply size with an issue past it',
    capped.bindings.length === M.PIPELINE_AGGREGATE_MAX
    && capped.issues.filter((i) => i.reason === 'group-aggregate-over-cap').length === 2);
}

// ── Supply ──
const positions = new Float32Array([
  1, 0, 0, 0, 1, 0, 3, 0, 0, 0, 0, 9,
]);
const supply = M.computeAggregateSupply(bindings, { groupDefs: defs, attrData: attr, count: 4, positions });
ok('count supplies through the vec4 x channel', supply[0] === 2);
ok('mean-slot supplies the member mean', near(supply[4], 0.85));
ok('centroid components carry the member position mean',
  near(supply[9], 2) && near(supply[10], 0) && near(supply[11], 0));
ok('the centroid twin entry point agrees',
  JSON.stringify(M.computePipelineGroupCentroid(defs, 'ga', attr, positions, 4)) === JSON.stringify([2, 0, 0]));
{
  const vars = M.aggregateSupplyVars(bindings, supply);
  ok('twin vars expose scalar and centroid components',
    vars.agg_aggcount === 2 && vars.aggx_aggcen === 2 && vars.aggy_aggcen === 0);
}
ok('readback interval scales with the pool',
  M.aggregateReadbackInterval(4096) === 1 && M.aggregateReadbackInterval(100000) === 4
  && M.aggregateReadbackInterval(2000000) === 16);

// ── Classification + fragment ──
const aggRule = {
  id: 'agg-rule', enabled: true, target: { type: 'all' },
  condition: 'agg_aggCount > 1', action: { type: 'kill' },
};
const classified = M.classifyLive([aggRule], {
  names: [], names2: [], groupDefs: defs,
  aggregateBindings: bindings, aggregatesAvailable: true,
});
ok('a rule reading an aggregate classifies live while the supply runs',
  classified[0].route === 'live');
const classifiedOff = M.classifyLive([aggRule], {
  names: [], names2: [], groupDefs: defs,
  aggregateBindings: bindings, aggregatesAvailable: false,
});
ok('without the supply the same rule falls back with its reason',
  classifiedOff[0].route !== 'live' && classifiedOff[0].reason === 'agg-without-supply');
const frag = M.buildFrag([aggRule], {
  names: [], names2: [], groupDefs: defs,
  aggregateBindings: bindings, aggregatesAvailable: true,
});
ok('the REP fragment declares the supply uniform and reads it',
  typeof frag === 'string' && frag.includes('uniform vec4 uAggData[16];') && frag.includes('uAggData[0].x'));
const plainRule = {
  id: 'plain', enabled: true, target: { type: 'all' },
  condition: 'age > 0.5', action: { type: 'kill' },
};
const fragPlain = M.buildFrag([plainRule], {
  names: [], names2: [], groupDefs: defs,
  aggregateBindings: bindings, aggregatesAvailable: true,
});
ok('a fragment with no aggregate rule carries no supply uniform',
  typeof fragPlain === 'string' && !fragPlain.includes('uAggData'));

// Twin agreement: the CPU twin, fed the supply vars,
// matches the same rule the REP evaluates live.
{
  const vars = M.aggregateSupplyVars(bindings, supply);
  const twinClassified = M.classifyLive([aggRule], {
    names: [], names2: [], groupDefs: defs,
    aggregateBindings: bindings, aggregatesAvailable: true,
  });
  const step = M.evaluatePipelineCrossStep(twinClassified, {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel: 0, age: 0, rad: 0, t: 0, state: 0, ...vars },
    attrData: attr, count: 4, index: 0,
  }, defs);
  ok('the twin matches the rule when fed the supply vars', step.matched.includes('agg-rule'));
}

// ── Matching ──
const branch = (path, items) => ({ path, items });
{
  const a = [branch(['r', 'a'], 2), branch(['r', 'b'], 1)];
  const b = [branch(['s', 'x'], 3)];
  const longest = M.evaluateDataMatch(a, b, { mode: 'longest', preserveOrder: true });
  ok('longest repeats the last branch and the last item',
    longest.pairs.length === 3 + 3);
  const shortest = M.evaluateDataMatch(a, b, { mode: 'shortest', preserveOrder: true });
  ok('shortest truncates branches and items', shortest.pairs.length === 2);
  const cross = M.evaluateDataMatch(a, b, { mode: 'cross', preserveOrder: true });
  ok('cross pairs every branch and item', cross.pairs.length === (2 + 1) * 3);
}
{
  const swapped = M.rewriteMatchPath(['x', 'y'], [{ match: '*/*', replace: '{1}/{0}' }]);
  ok('the table rewrites a path with captures', JSON.stringify(swapped) === JSON.stringify(['y', 'x']));
  const a = [branch(['y', 'x'], 1)];
  const b = [branch(['x', 'y'], 1), branch(['q', 'q'], 1)];
  const res = M.evaluateDataMatch(a, b, {
    mode: 'longest', preserveOrder: true,
    table: [{ match: '*/*', replace: '{1}/{0}' }],
  });
  ok('a table pair wins over the mode pairing',
    res.pairs.length === 1 && res.pairs[0].aBranch === 0 && res.pairs[0].bBranch === 0);
  const dropped = M.evaluateDataMatch(a, b, {
    mode: 'longest', preserveOrder: true,
    table: [{ match: 'q/q', replace: 'nope/nope' }],
  });
  ok('a table target naming nothing is dropped with a note',
    dropped.notes.some((n) => n.includes('names no branch')));
}
{
  const tree = [
    { id: 'root', name: 'R', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } } },
    { id: 'mid', name: 'M', parentId: 'root', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } } },
    { id: 'leaf', name: 'L', parentId: 'mid', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } } },
    { id: 'leaf2', name: 'L2', parentId: 'root', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } } },
  ];
  const branches = M.branchesFromGroupTree(tree, new Map([['leaf', 5], ['leaf2', 3]]));
  ok('group-tree branches are the leaf paths with member counts',
    branches.length === 2
    && JSON.stringify(branches[0].path) === JSON.stringify(['root', 'mid', 'leaf'])
    && branches[0].items === 5 && branches[1].items === 3);
}
{
  ok('the data-match kind is in the graph vocabulary',
    !!M.PIPELINE_NODE_DEFINITIONS['data-match']);
  const compiled = M.compilePipelineGraphToLiveRules(graphOf([
    { id: 'm1', kind: 'data-match', label: 'M', enabled: true, params: { mode: 'cross', table: [{ match: 'a/*', replace: '{0}/b' }] } },
    { id: 'm2', kind: 'data-match', label: 'M2', enabled: true, params: { mode: 'diagonal' } },
  ], []));
  ok('the compiler collects valid match nodes and flags invalid modes',
    compiled.matchNodes.length === 1 && compiled.matchNodes[0].mode === 'cross'
    && compiled.issues.some((i) => i.nodeId === 'm2' && i.reason === 'data-match-invalid-mode'));
  ok('the compile result carries the aggregate bindings',
    M.compilePipelineGraphToLiveRules(aggGraph).aggregateBindings.length === 3);
}

console.log(`ALL PASS (${passed})`);
