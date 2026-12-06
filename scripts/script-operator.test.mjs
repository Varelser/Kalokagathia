// Dedicated tests for SCRIPT-OPERATOR (unit G1): the
// script node in the graph vocabulary and its static fold.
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
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const GRAPH = await loadFile('lib/pipelineGraph.ts');
const EVAL = await loadFile('lib/pipelineListEval.ts');

let edgeSeq = 0;
const graphWith = (nodes, edges = []) => GRAPH.parsePipelineGraph(JSON.stringify({
  format: 'pipeline-graph-v1',
  nodes: nodes.map((n) => ({ label: n.kind, enabled: true, ...n })),
  edges: edges.map((e) => ({ id: `e${++edgeSeq}`, kind: 'data', ...e })),
}));

// --- vocabulary ---
const def = GRAPH.PIPELINE_NODE_DEFINITIONS['script'];
check('script node is in the vocabulary', !!def && def.category === 'source');
check('script node outputs a List', def.outputs.length === 1 && def.outputs[0].type === 'List' && def.inputs.length === 0);

// --- document discipline ---
const okGraph = graphWith([
  { id: 's1', kind: 'script', params: { code: 'import math\nresult = [math.pi]', result: [3.25, 1.5] } },
]);
check('a graph with a script node parses', okGraph !== null && okGraph.nodes.length === 1);

// --- folding ---
const folded = EVAL.evaluatePipelineLists(okGraph, []);
check('baked result folds to a list', folded.values.get('s1')?.type === 'list'
  && folded.values.get('s1').values.join(',') === '3.25,1.5' && folded.problems.length === 0);

const chain = graphWith([
  { id: 's1', kind: 'script', params: { code: 'result = [10, 20, 30]', result: [10, 20, 30] } },
  { id: 'i1', kind: 'list-item', params: { index: 1 } },
  { id: 'l1', kind: 'list-length' },
], [
  { from: 's1', fromPort: 'list', to: 'i1', toPort: 'list' },
  { from: 's1', fromPort: 'list', to: 'l1', toPort: 'list' },
]);
const chainFold = EVAL.evaluatePipelineLists(chain, []);
check('downstream list-item reads the script list', chainFold.values.get('i1')?.value === 20);
check('downstream list-length reads the script list', chainFold.values.get('l1')?.value === 3);

const notBaked = EVAL.evaluatePipelineLists(graphWith([
  { id: 's1', kind: 'script', params: { code: 'result = [1]' } },
]), []);
check('no baked result is reported, not faked', !notBaked.values.has('s1')
  && notBaked.problems.some((p) => p.nodeId === 's1' && p.reason === 'script-not-baked'));

const banned = EVAL.evaluatePipelineLists(graphWith([
  { id: 's1', kind: 'script', params: { code: 'import os\nresult = []', result: [1] } },
]), []);
check('a source failing the static check is invalid', !banned.values.has('s1')
  && banned.problems.some((p) => p.reason === 'script-invalid'));

const malformed = EVAL.evaluatePipelineLists(graphWith([
  { id: 's1', kind: 'script', params: { code: 'result = [1]', result: [1, 'x'] } },
]), []);
check('a malformed baked result is invalid', !malformed.values.has('s1')
  && malformed.problems.some((p) => p.reason === 'script-invalid'));

const noCode = EVAL.evaluatePipelineLists(graphWith([
  { id: 's1', kind: 'script', params: { result: [1] } },
]), []);
check('missing code is invalid', noCode.problems.some((p) => p.reason === 'script-invalid'));

const empty = EVAL.evaluatePipelineLists(graphWith([
  { id: 's1', kind: 'script', params: { code: 'result = []', result: [] } },
]), []);
check('an empty baked result folds to an empty list', empty.values.get('s1')?.type === 'list'
  && empty.values.get('s1').values.length === 0 && empty.problems.length === 0);

// graphs without script nodes fold exactly as before
const plain = EVAL.evaluatePipelineLists(graphWith([
  { id: 'c1', kind: 'constant', params: { value: 7 } },
  { id: 'r1', kind: 'list-range', params: { lo: 0, hi: 1, count: 3 } },
]), []);
check('script-free graphs are untouched', plain.problems.length === 0 && plain.values.get('r1')?.values.length === 3);

console.log(`\nscript-operator: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
