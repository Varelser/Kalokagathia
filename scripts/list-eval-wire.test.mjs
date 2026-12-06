// Dedicated tests for LIST-EVAL-WIRE (unit B2): the compiler
// folds the static list evaluation, folded scalars feed wired
// compare operands, folding problems surface as compile
// issues, and the persist save path supplies the documents.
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

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true,
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const C = await loadFile('lib/pipelineCompiler.ts');
const P = await loadFile('lib/pipelinePersist.ts');
const PG = await loadFile('lib/pipelineGraph.ts');

const LISTS = [{ name: 'steps', kind: 'numbers', values: [3, 1, 2] }];

const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, fromPort, toPort) => ({ id, from, to, kind: 'data', fromPort, toPort });
const graphOf = (nodes, edges) => ({ format: PG.PIPELINE_GRAPH_FORMAT, nodes, edges });

const wiredGraph = (compareParams) => graphOf([
  node('src', 'list-named', { listName: 'steps' }),
  node('pick', 'list-item', { index: 0 }),
  node('cmp', 'compare', compareParams),
  node('act', 'force-gate', { force: 'wind', ruleId: 'gate-rule' }),
], [
  edge('w1', 'src', 'pick', 'list', 'list'),
  edge('w2', 'pick', 'cmp', 'value', 'a'),
  edge('w3', 'cmp', 'act', 'result', 'condition'),
]);

// --- the folded scalar reaches the compare operand ---
const withLists = C.compilePipelineGraphToLiveRules(wiredGraph({ b: 2, op: '>' }), { namedLists: LISTS });
check('one rule compiled', withLists.rules.length === 1);
check('condition uses the folded value', withLists.rules[0]?.condition === '3 > 2');
check('no issues when the list resolves', withLists.issues.length === 0);
check('listEval rides the result', withLists.listEval?.values.get('pick')?.value === 3
  && withLists.listEval?.values.get('src')?.type === 'list');

// --- without documents the problem surfaces, nothing is faked ---
const without = C.compilePipelineGraphToLiveRules(wiredGraph({ b: 2, op: '>' }));
check('unknown list becomes a compile issue', without.issues.some((i) => i.nodeId === 'src' && i.reason === 'unknown-list'));
check('unresolved compare leaves the condition empty', without.rules.length === 1 && without.rules[0]?.condition === '');

// --- params keep priority over the wire ---
const paramsWin = C.compilePipelineGraphToLiveRules(wiredGraph({ a: 9, b: 2, op: '>' }), { namedLists: LISTS });
check('param operand wins over the folded wire', paramsWin.rules[0]?.condition === '9 > 2');

// --- a folded length feeds the operand the same way ---
const lengthGraph = graphOf([
  node('src', 'list-named', { listName: 'steps' }),
  node('len', 'list-length'),
  node('cmp', 'compare', { b: 4, op: '>' }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'len-rule' }),
], [
  edge('w1', 'src', 'len', 'list', 'list'),
  edge('w2', 'len', 'cmp', 'value', 'a'),
  edge('w3', 'cmp', 'act', 'result', 'condition'),
]);
const lenCompiled = C.compilePipelineGraphToLiveRules(lengthGraph, { namedLists: LISTS });
check('folded length reaches the operand', lenCompiled.rules[0]?.condition === '3 > 4');

// --- graphs without static nodes are untouched ---
const plainGraph = graphOf([
  node('e1', 'expression', { expr: 'age > 0.5' }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'plain-rule' }),
], [
  edge('w1', 'e1', 'act', 'bool', 'condition'),
]);
const plain = C.compilePipelineGraphToLiveRules(plainGraph, { namedLists: LISTS });
check('plain graph compiles as before', plain.rules.length === 1 && plain.rules[0]?.condition === 'age > 0.5' && plain.issues.length === 0);
check('plain graph listEval is empty', plain.listEval?.values.size === 0 && plain.listEval?.problems.length === 0);

// --- the persist save path supplies the documents ---
const saved = P.savePipelineGraphToConfig(wiredGraph({ b: 2, op: '>' }), { namedLists: LISTS });
check('save succeeds with documents', saved.ok === true && saved.patch !== null);
check('saved live rules carry the folded condition', typeof saved.patch?.gpgpuParticleRulesLive === 'string' && saved.patch.gpgpuParticleRulesLive.includes('3 > 2'));
const savedBare = P.savePipelineGraphToConfig(wiredGraph({ b: 2, op: '>' }), {});
check('save without documents reports the unknown list', savedBare.issues.some((i) => i.nodeId === 'src' && i.reason === 'unknown-list'));

console.log(`\nlist-eval-wire: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
