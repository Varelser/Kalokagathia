// WP28 stage 1: named static lists — the entity key model
// (parse / sanitize / serialize), the static list grammar
// (series / range / item / shift / sort / cull / text), the
// pipeline List value type and node definitions, and the key's
// registration (type + default). Static only: nothing here is a
// GPU path.
// Run: node scripts/layer1-wp28-stage1-named-lists.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wp28s1-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
await build({
  stdin: {
    contents: `
      export {
        NAMED_LIST_MAX_LISTS, NAMED_LIST_MAX_VALUES,
        parseNamedLists, serializeNamedLists, findNamedList, sanitizeNamedList,
        listSeries, listRange, listItem, listShift, listSort, listCull,
        listReverse, listFormat, listJoin, listSplit,
        expandListReferencesInExpression,
      } from './lib/gpgpuNamedLists.ts';
      export { PIPELINE_NODE_DEFINITIONS, PIPELINE_VALUE_TYPES, PIPELINE_GRAPH_FORMAT } from './lib/pipelineGraph.ts';
      export { evaluatePipelineLists } from './lib/pipelineListEval.ts';
      export {
        buildDesignerBlockModelFromConfig, designerBlockModelHasNamedLists,
        designerBlockModelNamedLists, designerBlockModelToConfigUpdates,
      } from './lib/designerBlocks.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- model -------------------------------------------------------------------
check('empty key parses to no lists', eq(M.parseNamedLists(''), []));
check('invalid JSON parses to no lists', eq(M.parseNamedLists('{nope'), []));
const lists = M.parseNamedLists(JSON.stringify([
  { name: 'steps', kind: 'numbers', values: [3, 1, 2] },
  { name: 'labels', kind: 'strings', values: ['a', 'b'] },
  { name: 'steps', kind: 'numbers', values: [9] },
  { name: '', kind: 'numbers', values: [1] },
  { name: 'bad', kind: 'numbers', values: [1, 'x', Number.NaN, 2] },
]));
check('duplicate names keep the first', lists.length === 3 && lists[0].values.length === 3);
check('numbers are sanitised (non-numbers dropped)', eq(M.findNamedList(lists, 'bad').values, [1, 2]));
check('serialize round-trips', eq(M.parseNamedLists(M.serializeNamedLists(lists)), lists));
check('serialize of empty is the empty key', M.serializeNamedLists([]) === '');
check('list cap is enforced', M.parseNamedLists(JSON.stringify(
  Array.from({ length: M.NAMED_LIST_MAX_LISTS + 5 }, (_, i) => ({ name: `l${i}`, values: [i] })),
)).length === M.NAMED_LIST_MAX_LISTS);

// -- static grammar ------------------------------------------------------------
check('series', eq(M.listSeries(1, 2, 4), [1, 3, 5, 7]));
check('range inclusive', eq(M.listRange(0, 1, 3), [0, 0.5, 1]));
check('range of one is the low end', eq(M.listRange(2, 9, 1), [2]));
check('item clamps', M.listItem([10, 20, 30], 99) === 30);
check('item wraps', M.listItem([10, 20, 30], 4, true) === 20);
check('shift wraps forward', eq(M.listShift([1, 2, 3], 1), [3, 1, 2]));
check('shift wraps backward', eq(M.listShift([1, 2, 3], -1), [2, 3, 1]));
check('shift non-wrap pads with the edge', eq(M.listShift([1, 2, 3], 1, false), [1, 1, 2]));
check('sort numbers ascending', eq(M.listSort([3, 1, 2]), [1, 2, 3]));
check('sort strings lexicographic', eq(M.listSort(['b', 'a']), ['a', 'b']));
check('cull by repeating pattern', eq(M.listCull([1, 2, 3, 4], [true, false]), [1, 3]));
check('reverse', eq(M.listReverse([1, 2, 3]), [3, 2, 1]));
check('format fills placeholders', M.listFormat('n={0} s={1}', [7, 'x']) === 'n=7 s=x');
check('join and split round-trip', eq(M.listSplit(M.listJoin(['a', 'b'], ','), ','), ['a', 'b']));

// -- pipeline wiring -----------------------------------------------------------
check('List is a pipeline value type', M.PIPELINE_VALUE_TYPES.includes('List'));
for (const kind of ['list-named', 'list-series', 'list-range', 'list-item', 'list-shift', 'list-sort', 'list-length']) {
  check(`node def ${kind}`, Boolean(M.PIPELINE_NODE_DEFINITIONS[kind]));
}
check('list-named outputs a List', M.PIPELINE_NODE_DEFINITIONS['list-named'].outputs[0].type === 'List');
check('list-item outputs a Scalar', M.PIPELINE_NODE_DEFINITIONS['list-item'].outputs[0].type === 'Scalar');

// -- static evaluation (compile-time expansion) ---------------------------------
const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, toPort) => ({ id, from, to, kind: 'data', toPort });
const graph = {
  format: M.PIPELINE_GRAPH_FORMAT,
  nodes: [
    node('src', 'list-named', { listName: 'steps' }),
    node('sorted', 'list-sort'),
    node('shifted', 'list-shift', { offset: 1 }),
    node('picked', 'list-item', { index: 0 }),
    node('len', 'list-length'),
    node('gen', 'list-series', { start: 10, step: 5, count: 3 }),
    node('ghost', 'list-named', { listName: 'missing' }),
    node('orphan', 'list-sort'),
  ],
  edges: [
    edge('e1', 'src', 'sorted', 'list'),
    edge('e2', 'sorted', 'shifted', 'list'),
    edge('e3', 'shifted', 'picked', 'list'),
    edge('e4', 'src', 'len', 'list'),
  ],
};
const folded = M.evaluatePipelineLists(graph, lists);
check('eval folds a named list', eq(folded.values.get('src').values, [3, 1, 2]));
check('eval folds sort', eq(folded.values.get('sorted').values, [1, 2, 3]));
check('eval folds shift', eq(folded.values.get('shifted').values, [3, 1, 2]));
check('eval folds item to a scalar', folded.values.get('picked').value === 3);
check('eval folds length', folded.values.get('len').value === 3);
check('eval folds a generated series', eq(folded.values.get('gen').values, [10, 15, 20]));
check('unknown list is reported, not faked',
  folded.problems.some((p) => p.nodeId === 'ghost' && p.reason === 'unknown-list')
  && !folded.values.has('ghost'));
check('missing input is reported',
  folded.problems.some((p) => p.nodeId === 'orphan' && p.reason === 'missing-input'));

// -- expression-field references --------------------------------------------------
const expanded = M.expandListReferencesInExpression("a * listItem('steps', 1) + listLen('steps')", lists);
check('expression references fold to literals', expanded.text === 'a * 1 + 3' && expanded.problems.length === 0);
const unexpanded = M.expandListReferencesInExpression("listItem('nope', 0)", lists);
check('unknown list in an expression is reported and left as-is',
  unexpanded.text === "listItem('nope', 0)" && unexpanded.problems.includes('unknown-list:nope'));

// -- designer-section management (carry + write-back) ---------------------------
const withLists = M.buildDesignerBlockModelFromConfig({
  gpgpuNamedLists: M.serializeNamedLists(lists),
});
check('designer model carries the named lists', M.designerBlockModelHasNamedLists(withLists));
check('designer model lists match the key', M.designerBlockModelNamedLists(withLists).length === 3);
const updatesWith = M.designerBlockModelToConfigUpdates(withLists);
check('apply writes the lists key back',
  M.parseNamedLists(updatesWith.gpgpuNamedLists ?? '').length === 3);
const withoutLists = M.buildDesignerBlockModelFromConfig({ gpgpuNamedLists: '' });
check('empty key carries nothing', !M.designerBlockModelHasNamedLists(withoutLists));
check('apply without lists leaves the key untouched',
  M.designerBlockModelToConfigUpdates(withoutLists).gpgpuNamedLists === undefined);

// -- registration ---------------------------------------------------------------
const types = readFileSync(join(ROOT, 'types/configGpgpu.ts'), 'utf8');
const defaults = readFileSync(join(ROOT, 'lib/appStateDefaultGpgpu.ts'), 'utf8');
check('key declared in the config type', /gpgpuNamedLists: string;/.test(types));
check('key defaulted to empty', /gpgpuNamedLists: '',/.test(defaults));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
