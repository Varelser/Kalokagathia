// Dedicated tests for DATA-VOCAB (unit B-β): the data
// grammar vocabulary — seeded random generation, the
// series/range wired-input generalisation, the text nodes,
// list statistics, and the remaining tree operations
// (Simplify / Path Mapper) — as pure grammar and as static
// folding. Problems are reported with reasons, never faked.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true,
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const NL = await loadFile('lib/gpgpuNamedLists.ts');
const PT = await loadFile('lib/pipelineTree.ts');
const PG = await loadFile('lib/pipelineGraph.ts');
const LE = await loadFile('lib/pipelineListEval.ts');

const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, fromPort, toPort) => ({ id, from, to, kind: 'data', fromPort, toPort });
const graphOf = (nodes, edges) => ({ format: PG.PIPELINE_GRAPH_FORMAT, nodes, edges });

// --- pure grammar: seeded random ------------------------------
const r1 = NL.listRandom(42, 0, 1, 5);
check('random: same seed, same list', eq(r1, NL.listRandom(42, 0, 1, 5)));
check('random: different seed, different list', !eq(r1, NL.listRandom(43, 0, 1, 5)));
check('random: values inside [lo, hi)', NL.listRandom(7, 2, 5, 200).every((v) => v >= 2 && v < 5));
check('random: count zero is empty', eq(NL.listRandom(1, 0, 1, 0), []));
check('random: count capped at the list cap', NL.listRandom(1, 0, 1, 99999).length === 4096);

// --- pure grammar: statistics ---------------------------------
check('sum', NL.listSum([1, 2, 3]) === 6);
check('sum: empty is zero', NL.listSum([]) === 0);
check('sum: a string item refuses (null)', NL.listSum([1, 'a']) === null);
check('average', NL.listAverage([2, 4]) === 3);
check('average: empty refuses', NL.listAverage([]) === null);
check('average: a string item refuses', NL.listAverage([1, 'x']) === null);
check('bounds', eq(NL.listBounds([3, 1, 2]), { min: 1, max: 3 }));
check('bounds: empty refuses', NL.listBounds([]) === null);
check('bounds: a string item refuses', NL.listBounds(['a']) === null);

// --- pure grammar: simplify -----------------------------------
const deep = {
  branches: [
    { path: [0, 0, 1], values: [7] },
    { path: [0, 0, 2], values: [8] },
  ],
};
check('simplify drops the shared prefix', eq(PT.simplifyTree(deep).branches.map((b) => b.path), [[1], [2]])
  && eq(PT.simplifyTree(deep).branches.map((b) => b.values), [[7], [8]]));
const spread = {
  branches: [
    { path: [0, 1], values: [1] },
    { path: [1, 0], values: [2] },
  ],
};
check('simplify: no shared prefix, unchanged', eq(PT.simplifyTree(spread).branches.map((b) => b.path), [[0, 1], [1, 0]]));
check('simplify: a single branch keeps its last segment',
  eq(PT.simplifyTree({ branches: [{ path: [0, 1, 2], values: [5] }] }).branches[0].path, [2]));
const mixedDepth = {
  branches: [
    { path: [0], values: [1] },
    { path: [0, 1], values: [2] },
  ],
};
check('simplify: the shortest path keeps its segment',
  eq(PT.simplifyTree(mixedDepth).branches.map((b) => b.path), [[0], [0, 1]]));
check('simplify: empty tree stays empty', eq(PT.simplifyTree({ branches: [] }).branches, []));

// --- pure grammar: path mapper --------------------------------
check('pattern parses copies and literals',
  eq(PT.parseTreePathMapPattern('@1/@0/7'), [
    { kind: 'copy', index: 1 }, { kind: 'copy', index: 0 }, { kind: 'literal', value: 7 },
  ]));
check('pattern rejects junk', PT.parseTreePathMapPattern('x/y') === null
  && PT.parseTreePathMapPattern('') === null
  && PT.parseTreePathMapPattern('@-1') === null
  && PT.parseTreePathMapPattern('@') === null
  && PT.parseTreePathMapPattern(undefined) === null);
const mapped = PT.mapTreePaths(deep, PT.parseTreePathMapPattern('@2'));
check('path map: pick a deeper segment', eq(mapped.branches.map((b) => b.path), [[1], [2]]));
const two = {
  branches: [
    { path: [0, 1], values: [1] },
    { path: [0, 2], values: [2] },
    { path: [1, 0], values: [3] },
  ],
};
const merged = PT.mapTreePaths(two, PT.parseTreePathMapPattern('@0'));
check('path map: collisions merge in path order',
  eq(merged.branches.map((b) => b.path), [[0], [1]])
  && eq(merged.branches.map((b) => b.values), [[1, 2], [3]]));
const withLiteral = PT.mapTreePaths(two, PT.parseTreePathMapPattern('9/@1'));
check('path map: literal segments insert', eq(withLiteral.branches.map((b) => b.path), [[9, 0], [9, 1], [9, 2]]));
check('path map: an out-of-range reference refuses',
  PT.mapTreePaths(two, PT.parseTreePathMapPattern('@3')) === null);

// --- the registry ----------------------------------------------
for (const kind of ['list-random', 'text-format', 'text-join', 'text-split',
  'list-sum', 'list-average', 'list-min', 'list-max',
  'tree-simplify', 'tree-path-map']) {
  check(`node def ${kind}`, Boolean(PG.PIPELINE_NODE_DEFINITIONS[kind]));
}
const rnd = PG.PIPELINE_NODE_DEFINITIONS['list-random'];
check('list-random ports', rnd.inputs.length === 4
  && rnd.inputs.every((p) => p.type === 'Scalar')
  && rnd.outputs[0].type === 'List');
check('list-sum folds to a scalar', PG.PIPELINE_NODE_DEFINITIONS['list-sum'].outputs[0].type === 'Scalar');
check('tree-path-map ports', PG.PIPELINE_NODE_DEFINITIONS['tree-path-map'].inputs[0].type === 'Tree'
  && PG.PIPELINE_NODE_DEFINITIONS['tree-path-map'].outputs[0].type === 'Tree');
check('text-join ports', PG.PIPELINE_NODE_DEFINITIONS['text-join'].inputs[0].type === 'List'
  && PG.PIPELINE_NODE_DEFINITIONS['text-join'].outputs[0].type === 'List');

// --- folding: generation ---------------------------------------
const LISTS = [
  { name: 'steps', kind: 'numbers', values: [3, 1, 2] },
  { name: 'words', kind: 'strings', values: ['a', 'b'] },
  { name: 'empty', kind: 'numbers', values: [] },
];
const TREES = [
  { name: 'deep', kind: 'numbers', branches: deep.branches },
  { name: 'two', kind: 'numbers', branches: two.branches },
];

const seriesParams = LE.evaluatePipelineLists(graphOf([
  node('s', 'list-series', { start: 2, step: 3, count: 3 }),
], []), LISTS, TREES);
check('series: params-only folding unchanged', eq(seriesParams.values.get('s')?.values, [2, 5, 8])
  && seriesParams.problems.length === 0);

const seriesWired = LE.evaluatePipelineLists(graphOf([
  node('c', 'constant', { value: 10 }),
  node('s', 'list-series', { start: 2, step: 3, count: 3 }),
], [edge('e1', 'c', 's', 'value', 'start')]), LISTS, TREES);
check('series: a wired start wins over the param', eq(seriesWired.values.get('s')?.values, [10, 13, 16]));

const rangeWired = LE.evaluatePipelineLists(graphOf([
  node('c', 'constant', { value: 5 }),
  node('r', 'list-range', { lo: 0, count: 3 }),
], [edge('e1', 'c', 'r', 'value', 'hi')]), LISTS, TREES);
check('range: a wired hi wins over the default', eq(rangeWired.values.get('r')?.values, [0, 2.5, 5]));

const randomParams = LE.evaluatePipelineLists(graphOf([
  node('r', 'list-random', { seed: 42, lo: 0, hi: 1, count: 5 }),
], []), LISTS, TREES);
check('random node folds the seeded list', eq(randomParams.values.get('r')?.values, NL.listRandom(42, 0, 1, 5)));
const randomAgain = LE.evaluatePipelineLists(graphOf([
  node('r', 'list-random', { seed: 42, lo: 0, hi: 1, count: 5 }),
], []), LISTS, TREES);
check('random node folds reproducibly', eq(randomAgain.values.get('r')?.values, randomParams.values.get('r')?.values));

const randomWired = LE.evaluatePipelineLists(graphOf([
  node('c', 'constant', { value: 7 }),
  node('r', 'list-random', { seed: 42, lo: 0, hi: 1, count: 4 }),
], [edge('e1', 'c', 'r', 'value', 'seed')]), LISTS, TREES);
check('random: a wired seed wins over the param', eq(randomWired.values.get('r')?.values, NL.listRandom(7, 0, 1, 4)));

// --- folding: text ----------------------------------------------
const joined = LE.evaluatePipelineLists(graphOf([
  node('src', 'list-named', { listName: 'words' }),
  node('j', 'text-join', { separator: '-' }),
], [edge('e1', 'src', 'j', 'list', 'list')]), LISTS, TREES);
check('text-join folds to one string', eq(joined.values.get('j')?.values, ['a-b']));

const split = LE.evaluatePipelineLists(graphOf([
  node('src', 'list-named', { listName: 'words' }),
  node('j', 'text-join', { separator: '-' }),
  node('sp', 'text-split', { separator: '-' }),
], [
  edge('e1', 'src', 'j', 'list', 'list'),
  edge('e2', 'j', 'sp', 'list', 'list'),
]), LISTS, TREES);
check('split(join(x)) round-trips', eq(split.values.get('sp')?.values, ['a', 'b']));

const formatted = LE.evaluatePipelineLists(graphOf([
  node('src', 'list-named', { listName: 'steps' }),
  node('f', 'text-format', { template: '{0} of {2}' }),
], [edge('e1', 'src', 'f', 'list', 'list')]), LISTS, TREES);
check('text-format fills placeholders', eq(formatted.values.get('f')?.values, ['3 of 2']));

// --- folding: statistics -----------------------------------------
const stats = LE.evaluatePipelineLists(graphOf([
  node('src', 'list-named', { listName: 'steps' }),
  node('sum', 'list-sum'),
  node('avg', 'list-average'),
  node('min', 'list-min'),
  node('max', 'list-max'),
], [
  edge('e1', 'src', 'sum', 'list', 'list'),
  edge('e2', 'src', 'avg', 'list', 'list'),
  edge('e3', 'src', 'min', 'list', 'list'),
  edge('e4', 'src', 'max', 'list', 'list'),
]), LISTS, TREES);
check('statistics fold', stats.values.get('sum')?.value === 6
  && stats.values.get('avg')?.value === 2
  && stats.values.get('min')?.value === 1
  && stats.values.get('max')?.value === 3
  && stats.problems.length === 0);

const sumStrings = LE.evaluatePipelineLists(graphOf([
  node('src', 'list-named', { listName: 'words' }),
  node('sum', 'list-sum'),
], [edge('e1', 'src', 'sum', 'list', 'list')]), LISTS, TREES);
check('sum over strings reports not-numeric',
  sumStrings.problems.some((p) => p.nodeId === 'sum' && p.reason === 'not-numeric')
  && !sumStrings.values.has('sum'));

const emptyStats = LE.evaluatePipelineLists(graphOf([
  node('src', 'list-named', { listName: 'empty' }),
  node('sum', 'list-sum'),
  node('avg', 'list-average'),
  node('min', 'list-min'),
], [
  edge('e1', 'src', 'sum', 'list', 'list'),
  edge('e2', 'src', 'avg', 'list', 'list'),
  edge('e3', 'src', 'min', 'list', 'list'),
]), LISTS, TREES);
check('empty list: sum is zero, average/min report empty-list',
  emptyStats.values.get('sum')?.value === 0
  && emptyStats.problems.some((p) => p.nodeId === 'avg' && p.reason === 'empty-list')
  && emptyStats.problems.some((p) => p.nodeId === 'min' && p.reason === 'empty-list'));

// a folded statistic feeds a generation count (vocabulary composes)
const composed = LE.evaluatePipelineLists(graphOf([
  node('src', 'list-named', { listName: 'steps' }),
  node('sum', 'list-sum'),
  node('s', 'list-series', { start: 0, step: 1 }),
], [
  edge('e1', 'src', 'sum', 'list', 'list'),
  edge('e2', 'sum', 's', 'value', 'count'),
]), LISTS, TREES);
check('a folded sum can drive a series count', eq(composed.values.get('s')?.values, [0, 1, 2, 3, 4, 5]));

// --- folding: tree operations -------------------------------------
const simplified = LE.evaluatePipelineLists(graphOf([
  node('t', 'tree-named', { listName: 'deep' }),
  node('s', 'tree-simplify'),
], [edge('e1', 't', 's', 'tree', 'tree')]), LISTS, TREES);
check('tree-simplify folds', eq(simplified.values.get('s')?.tree.branches.map((b) => b.path), [[1], [2]]));

const pathMapped = LE.evaluatePipelineLists(graphOf([
  node('t', 'tree-named', { listName: 'two' }),
  node('m', 'tree-path-map', { pattern: '@0' }),
], [edge('e1', 't', 'm', 'tree', 'tree')]), LISTS, TREES);
check('tree-path-map folds with merging',
  eq(pathMapped.values.get('m')?.tree.branches.map((b) => b.values), [[1, 2], [3]]));

const badPattern = LE.evaluatePipelineLists(graphOf([
  node('t', 'tree-named', { listName: 'two' }),
  node('m', 'tree-path-map', { pattern: 'x/y' }),
], [edge('e1', 't', 'm', 'tree', 'tree')]), LISTS, TREES);
check('a junk pattern reports invalid-pattern',
  badPattern.problems.some((p) => p.nodeId === 'm' && p.reason === 'invalid-pattern')
  && !badPattern.values.has('m'));

const outOfRange = LE.evaluatePipelineLists(graphOf([
  node('t', 'tree-named', { listName: 'two' }),
  node('m', 'tree-path-map', { pattern: '@3' }),
], [edge('e1', 't', 'm', 'tree', 'tree')]), LISTS, TREES);
check('an out-of-range pattern reports invalid-pattern',
  outOfRange.problems.some((p) => p.nodeId === 'm' && p.reason === 'invalid-pattern'));

console.log(`\ndata-vocab: ${pass} pass, ${fail} fail`);
process.exit(fail > 0 ? 1 : 0);
