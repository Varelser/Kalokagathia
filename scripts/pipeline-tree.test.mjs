// Dedicated tests for DATA-TREE (unit B1): the named-list
// document generalised to trees (legacy documents untouched),
// the tree value layer (graft / flatten / item), the graph
// node vocabulary, static folding, and the matching bridge.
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
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const NL = await loadFile('lib/gpgpuNamedLists.ts');
const PT = await loadFile('lib/pipelineTree.ts');
const PG = await loadFile('lib/pipelineGraph.ts');
const LE = await loadFile('lib/pipelineListEval.ts');

// --- the document: legacy entries parse exactly as before ---
const legacyDoc = JSON.stringify([
  { name: 'steps', kind: 'numbers', values: [3, 1, 2] },
  { name: 'words', kind: 'strings', values: ['a', 'b'] },
]);
const lists = NL.parseNamedLists(legacyDoc);
check('legacy doc: lists parse', lists.length === 2 && eq(lists[0].values, [3, 1, 2]));
check('legacy doc: no trees', NL.parseNamedTrees(legacyDoc).length === 0);

// --- the document: tree entries in the same document ---
const mixedDoc = JSON.stringify([
  { name: 'steps', kind: 'numbers', values: [3, 1, 2] },
  NL.serializeNamedTreeDef({
    name: 'canopy', kind: 'numbers',
    branches: [
      { path: [0, 1], values: [7, 8] },
      { path: [0, 0], values: [5] },
      { path: [1], values: [9, 10, 11] },
    ],
  }),
  { name: 'broken', kind: 'numbers', branches: [{ path: [-1], values: [1] }, { path: [0], values: [2] }] },
]);
const trees = NL.parseNamedTrees(mixedDoc);
check('mixed doc: trees parsed (invalid branches dropped inside)', trees.length === 2 && trees[0].name === 'canopy');
check('mixed doc: lists unaffected by tree entries', NL.parseNamedLists(mixedDoc).length === 1);
check('tree entry carries the version marker', JSON.parse(mixedDoc)[1].treeVersion === 1);
const broken = NL.parseNamedTrees(JSON.stringify([{ name: 'broken', kind: 'numbers', branches: [{ path: [-1], values: [1] }, { path: [0], values: [2] }] }]));
check('invalid path segments are dropped, valid branches kept', broken.length === 1 && broken[0].branches.length === 1 && eq(broken[0].branches[0].values, [2]));
check('duplicate paths keep the first branch', (() => {
  const dup = NL.parseNamedTrees(JSON.stringify([{ name: 'd', kind: 'numbers', branches: [{ path: [0], values: [1] }, { path: [0], values: [2] }] }]));
  return dup.length === 1 && eq(dup[0].branches[0].values, [1]);
})());
check('findNamedTree finds by name', NL.findNamedTree(trees, 'canopy')?.name === 'canopy' && NL.findNamedTree(trees, 'nope') === undefined);

// --- the value layer ---
const canopy = PT.treeFromNamedDef(trees[0]);
check('treeFromNamedDef sorts branches by path', eq(canopy.branches.map((b) => b.path), [[0, 0], [0, 1], [1]]));
check('treeItem reads a branch', eq(PT.treeItem(canopy, [0, 1]), [7, 8]));
check('treeItem misses cleanly', PT.treeItem(canopy, [3]) === undefined);
check('counts', PT.treeBranchCount(canopy) === 3 && PT.treeValueCount(canopy) === 6);

const single = PT.treeFromList([10, 20, 30]);
const grafted = PT.graftTree(single);
check('graft: one branch per item', eq(grafted.branches.map((b) => b.path), [[0, 0], [0, 1], [0, 2]]) && eq(grafted.branches.map((b) => b.values), [[10], [20], [30]]));
const roundTrip = PT.flattenTree(grafted);
check('flatten(graft(x)) restores the values', eq(roundTrip.branches[0].values, [10, 20, 30]));
const flatCanopy = PT.flattenTree(canopy);
check('flatten gathers in path order', eq(flatCanopy.branches[0].values, [5, 7, 8, 9, 10, 11]));
check('parseTreePath', eq(PT.parseTreePath('0/2/1'), [0, 2, 1]) && PT.parseTreePath('0/x') === null && PT.parseTreePath('') === null);

// --- matching bridge ---
const match = PT.pairTreeBranches(canopy, PT.graftTree(single), 'longest');
check('matching pairs branches', match.pairs.length > 0 && match.pairs.every((p) => p.aBranch < 3 && p.bBranch < 3));
const cross = PT.pairTreeBranches(canopy, single, 'cross');
check('cross matching covers all branch pairs', cross.pairs.length === 3 * 1 * 1 || cross.pairs.length >= 3);

// --- graph vocabulary ---
for (const kind of ['tree-named', 'tree-graft', 'tree-flatten', 'tree-item']) {
  check(`node def ${kind}`, Boolean(PG.PIPELINE_NODE_DEFINITIONS[kind]));
}
check('tree-named outputs a Tree', PG.PIPELINE_NODE_DEFINITIONS['tree-named'].outputs[0].type === 'Tree');
check('tree-item outputs a List', PG.PIPELINE_NODE_DEFINITIONS['tree-item'].outputs[0].type === 'List');
check('Tree is a value type', PG.PIPELINE_VALUE_TYPES.includes('Tree'));

// --- static folding ---
const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, toPort) => ({ id, from, to, kind: 'data', toPort });
const graph = {
  format: PG.PIPELINE_GRAPH_FORMAT,
  nodes: [
    node('src', 'tree-named', { listName: 'canopy' }),
    node('grafted', 'tree-graft'),
    node('picked', 'tree-item', { path: '0/1' }),
    node('pickedLen', 'list-length'),
    node('flat', 'tree-flatten'),
    node('ghostTree', 'tree-named', { listName: 'missing' }),
    node('badBranch', 'tree-item', { path: '9/9' }),
  ],
  edges: [
    edge('e1', 'src', 'grafted', 'tree'),
    edge('e2', 'src', 'picked', 'tree'),
    edge('e3', 'picked', 'pickedLen', 'list'),
    edge('e4', 'src', 'flat', 'tree'),
    edge('e5', 'src', 'badBranch', 'tree'),
  ],
};
const folded = LE.evaluatePipelineLists(graph, lists, trees);
check('eval folds a named tree', folded.values.get('src')?.type === 'tree' && PT.treeBranchCount(folded.values.get('src').tree) === 3);
check('eval folds graft', PT.treeBranchCount(folded.values.get('grafted').tree) === 6);
check('eval folds tree-item to a list', eq(folded.values.get('picked')?.values, [7, 8]));
check('tree-item feeds list ops', folded.values.get('pickedLen')?.value === 2);
check('eval folds flatten', eq(folded.values.get('flat').tree.branches[0].values, [5, 7, 8, 9, 10, 11]));
check('unknown tree is reported', folded.problems.some((p) => p.nodeId === 'ghostTree' && p.reason === 'unknown-tree') && !folded.values.has('ghostTree'));
check('unknown branch is reported', folded.problems.some((p) => p.nodeId === 'badBranch' && p.reason === 'unknown-branch'));
check('two-arg call still works (trees default empty)', (() => {
  const r = LE.evaluatePipelineLists(graph, lists);
  return r.problems.some((p) => p.nodeId === 'src' && p.reason === 'unknown-tree');
})());

console.log(`\npipeline-tree: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
