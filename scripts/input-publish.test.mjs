// Dedicated tests for INPUT-PUBLISH (unit B-gamma): input
// parameter components (input-number / input-toggle /
// input-list), the Graph Mapper node (graph-mapper), and
// the published-inputs surface (lib/pipelineInputPublish.ts).
// Pins:
// (a) registry + validation: the four kinds exist with the
//     declared ports; well-formed nodes validate; malformed
//     parameter shapes are refused wholesale; the graph
//     document round-trips through serialize / parse.
// (b) resolution: values resolve from params alone
//     (value ?? default, clamped; list by clamped index);
//     the mapper evaluates through the free curve with the
//     domain / range plumbing, in both interp modes.
// (c) static fold + compile: input values fold at top level
//     and feed wired compare operands (the B2 route); a
//     mapper over a static input folds through the curve; a
//     mapper over a dynamic input has no static value and
//     reports no problem.
// (d) condition synthesis: a linear mapper lowers to the
//     exact piecewise-linear clamp form (numerically equal
//     to the static evaluation); the smooth mode is not
//     synthesisable; a toggle synthesizes as a 1 / 0 factor.
// (e) publish: declarations collect in document order with
//     resolved values; duplicates are reported; applying
//     values writes a NEW graph (the original untouched),
//     clamps numbers, addresses list choices by value, and
//     reports unknown / unpublished / invalid writes; the
//     applied graph persists through the existing save /
//     load path (the graph key rides share links).
// (f) untouched behavior: graphs without the new kinds
//     compile exactly as before.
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

const PG = await loadFile('lib/pipelineGraph.ts');
const LE = await loadFile('lib/pipelineListEval.ts');
const C = await loadFile('lib/pipelineCompiler.ts');
const PUB = await loadFile('lib/pipelineInputPublish.ts');
const PS = await loadFile('lib/pipelinePersist.ts');
const FC = await loadFile('lib/freeCurve.ts');

const node = (id, kind, params, label) => ({ id, kind, label: label ?? id, enabled: true, params });
const edge = (id, from, to, fromPort, toPort) => ({ id, from, to, kind: 'data', fromPort, toPort });
const graphOf = (nodes, edges = []) => ({ format: PG.PIPELINE_GRAPH_FORMAT, nodes, edges });
const approx = (a, b) => Math.abs(a - b) < 1e-9;

// --- (a) registry + validation ---------------------------------------------
const defNum = PG.pipelineNodeDefinition('input-number');
check('input-number is a source with a Scalar value output',
  defNum?.category === 'source' && defNum.outputs[0]?.name === 'value' && defNum.outputs[0]?.type === 'Scalar');
const defTgl = PG.pipelineNodeDefinition('input-toggle');
check('input-toggle is a source with a Bool value output',
  defTgl?.category === 'source' && defTgl.outputs[0]?.type === 'Bool');
const defList = PG.pipelineNodeDefinition('input-list');
check('input-list is a source with a Scalar value output',
  defList?.category === 'source' && defList.outputs[0]?.type === 'Scalar');
const defMap = PG.pipelineNodeDefinition('graph-mapper');
check('graph-mapper is a math node with Scalar in/out',
  defMap?.category === 'math' && defMap.inputs[0]?.name === 'value' && defMap.outputs[0]?.type === 'Scalar');

const wellFormed = graphOf([
  node('n1', 'input-number', { name: 'amp', min: 0, max: 10, default: 2, value: 7, published: true }),
  node('t1', 'input-toggle', { name: 'wet', default: true, published: true }),
  node('l1', 'input-list', { name: 'mode', values: [10, 20, 30], value: 2, published: true }),
  node('g1', 'graph-mapper', { points: [0, 0, 1, 1] }),
]);
check('a graph with the new kinds validates', PG.validatePipelineGraph(wellFormed).ok === true);

const refuses = (name, badNode) => check(name,
  PG.validatePipelineGraph(graphOf([badNode])).ok === false);
refuses('a published name with spaces is refused',
  node('x', 'input-number', { name: 'bad name', min: 0, max: 1 }));
refuses('min above max is refused',
  node('x', 'input-number', { name: 'amp', min: 5, max: 1 }));
refuses('a non-numeric number value is refused',
  node('x', 'input-number', { name: 'amp', value: 'loud' }));
refuses('an empty choice list is refused',
  node('x', 'input-list', { name: 'mode', values: [] }));
refuses('a non-boolean toggle default is refused',
  node('x', 'input-toggle', { name: 'wet', default: 'yes' }));
refuses('a non-boolean published flag is refused',
  node('x', 'input-number', { name: 'amp', published: 'yes' }));

const roundTripped = PG.parsePipelineGraph(PG.serializePipelineGraph(wellFormed));
check('the graph document round-trips through serialize / parse',
  roundTripped !== null
  && JSON.stringify(roundTripped.nodes.find((n) => n.id === 'l1')?.params)
    === JSON.stringify({ name: 'mode', values: [10, 20, 30], value: 2, published: true }));

// --- (b) resolution ----------------------------------------------------------
check('number resolves to the default without a value',
  PG.resolvePipelineInputNumberValue({ min: 0, max: 10, default: 3 }) === 3);
check('number value clamps into the range',
  PG.resolvePipelineInputNumberValue({ min: 0, max: 10, value: 99 }) === 10
  && PG.resolvePipelineInputNumberValue({ min: 0, max: 10, value: -4 }) === 0);
check('number falls back to the range minimum',
  PG.resolvePipelineInputNumberValue({ min: 2, max: 10 }) === 2);
check('integer numbers round after clamping',
  PG.resolvePipelineInputNumberValue({ min: 0, max: 10, value: 2.6, integer: true }) === 3);
check('toggle resolves value over default over false',
  PG.resolvePipelineInputToggleValue(undefined) === false
  && PG.resolvePipelineInputToggleValue({ default: true }) === true
  && PG.resolvePipelineInputToggleValue({ default: true, value: false }) === false);
check('list resolves by clamped index',
  PG.resolvePipelineInputListValue({ values: [5, 7, 9] }) === 5
  && PG.resolvePipelineInputListValue({ values: [5, 7, 9], default: 1 }) === 7
  && PG.resolvePipelineInputListValue({ values: [5, 7, 9], value: 99 }) === 9);
check('mapper identity curve passes the input through',
  approx(PG.evaluatePipelineGraphMapper({ points: [0, 0, 1, 1] }, 0.25), 0.25));
check('mapper scales through the output range',
  approx(PG.evaluatePipelineGraphMapper({ points: [0, 0, 1, 1], outputMax: 100 }, 0.25), 25));
check('mapper normalizes through the input domain',
  approx(PG.evaluatePipelineGraphMapper({ points: [0, 0, 1, 1], inputMax: 4 }, 2), 0.5));
check('mapper reads a rising curve exactly at a knot-free point',
  approx(PG.evaluatePipelineGraphMapper({ points: [0, 0, 1, 2] }, 0.5), 1));
const smoothParams = { points: [0, 0, 0.5, 1, 1, 1], interp: 'smooth' };
check('mapper smooth mode dispatches to the smooth curve evaluation',
  approx(
    PG.evaluatePipelineGraphMapper(smoothParams, 0.25),
    FC.evaluateFreeCurve(FC.normalizeFreeCurvePoints(smoothParams.points), 0.25, 'smooth'),
  ));

// --- (c) static fold + compile wiring ---------------------------------------
const ampGraph = graphOf([
  node('amp', 'input-number', { name: 'amp', min: 0, max: 10, value: 7 }),
  node('cmp', 'compare', { b: 5, op: '>' }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'amp-rule' }),
], [
  edge('w1', 'amp', 'cmp', 'value', 'a'),
  edge('w2', 'cmp', 'act', 'result', 'condition'),
]);
const ampCompiled = C.compilePipelineGraphToLiveRules(ampGraph);
check('an input number folds and feeds the compare operand',
  ampCompiled.rules[0]?.condition === '7 > 5' && ampCompiled.issues.length === 0);
check('the folded input value rides the compile result',
  ampCompiled.listEval?.values.get('amp')?.value === 7);

const modeGraph = graphOf([
  node('mode', 'input-list', { name: 'mode', values: [2, 4, 8], value: 1 }),
  node('cmp', 'compare', { b: 3, op: '>' }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'mode-rule' }),
], [
  edge('w1', 'mode', 'cmp', 'value', 'a'),
  edge('w2', 'cmp', 'act', 'result', 'condition'),
]);
check('an input list feeds the compare operand with the selected value',
  C.compilePipelineGraphToLiveRules(modeGraph).rules[0]?.condition === '4 > 3');

const mappedGraph = graphOf([
  node('src', 'constant', { value: 0.25 }),
  node('gm', 'graph-mapper', { points: [0, 0, 1, 1], outputMax: 100 }),
  node('cmp', 'compare', { b: 20, op: '>' }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'mapped-rule' }),
], [
  edge('w1', 'src', 'gm', 'value', 'value'),
  edge('w2', 'gm', 'cmp', 'value', 'a'),
  edge('w3', 'cmp', 'act', 'result', 'condition'),
]);
check('a mapper over a static input folds through the curve',
  C.compilePipelineGraphToLiveRules(mappedGraph).rules[0]?.condition === '25 > 20');

const dynamicGraph = graphOf([
  node('age', 'sim-var', { name: 'age' }),
  node('gm', 'graph-mapper', { points: [0, 0, 1, 1] }),
  node('cmp', 'compare', { b: 3, op: '>' }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'dyn-rule' }),
], [
  edge('w1', 'age', 'gm', 'value', 'value'),
  edge('w2', 'gm', 'cmp', 'value', 'a'),
  edge('w3', 'cmp', 'act', 'result', 'condition'),
]);
const dynamicEval = LE.evaluatePipelineLists(dynamicGraph);
check('a mapper over a dynamic input has no static value and no problem',
  dynamicEval.values.get('gm') === undefined && dynamicEval.problems.length === 0);
check('an unresolved mapper operand leaves the condition empty',
  C.compilePipelineGraphToLiveRules(dynamicGraph).rules[0]?.condition === '');

// --- (d) condition synthesis --------------------------------------------------
const synthGraph = (mapperParams) => graphOf([
  node('e1', 'expression', { expr: 'age' }),
  node('gm', 'graph-mapper', mapperParams),
  node('act', 'force-gate', { force: 'wind', ruleId: 'synth-rule' }),
], [
  edge('w1', 'e1', 'gm', 'value', 'value'),
  edge('w2', 'gm', 'act', 'value', 'condition'),
]);
const linearParams = { points: [0, 0, 0.5, 1, 1, 1] };
const synthCondition = C.compilePipelineGraphToLiveRules(synthGraph(linearParams)).rules[0]?.condition;
check('a linear mapper lowers to the piecewise-linear clamp form',
  synthCondition === '(0 + 1 * (0 + 1 * clamp((clamp(((age) - 0) / 1, 0, 1) - 0) / 0.5, 0, 1)))');
const clampFn = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const evalSynth = new Function('age', 'clamp', `return (${synthCondition});`);
check('the lowered form is numerically equal to the static evaluation',
  [0, 0.25, 0.5, 0.75, 1, 2].every((age) => approx(
    evalSynth(age, clampFn),
    PG.evaluatePipelineGraphMapper(linearParams, age),
  )));
check('a smooth mapper is not synthesisable dynamically',
  C.compilePipelineGraphToLiveRules(synthGraph({ ...linearParams, interp: 'smooth' })).rules[0]?.condition === '');

const toggleGraph = (value) => graphOf([
  node('wet', 'input-toggle', { name: 'wet', value }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'tgl-rule' }),
], [edge('w1', 'wet', 'act', 'value', 'condition')]);
check('a toggle synthesizes as a 1 / 0 condition factor',
  C.compilePipelineGraphToLiveRules(toggleGraph(true)).rules[0]?.condition === '1'
  && C.compilePipelineGraphToLiveRules(toggleGraph(false)).rules[0]?.condition === '0');

// --- (e) publish ---------------------------------------------------------------
const publishGraph = graphOf([
  node('n1', 'input-number', { name: 'amp', min: 0, max: 10, default: 2, value: 7, published: true, group: 'Main' }, 'Amp'),
  node('n2', 'input-toggle', { name: 'wet', default: true, published: true }, 'Wet'),
  node('n3', 'input-list', { name: 'mode', values: [10, 20, 30], value: 2, published: true }, 'Mode'),
  node('n4', 'input-number', { name: 'hidden', value: 1 }, 'Hidden'),
  node('n5', 'input-number', { name: 'amp', min: 0, max: 1, published: true }, 'Amp again'),
]);
const collected = PUB.collectPipelinePublishedInputs(publishGraph);
check('published inputs collect in document order',
  collected.inputs.map((d) => d.name).join(',') === 'amp,wet,mode');
const ampDecl = collected.inputs[0];
check('a number declaration carries range, group and resolved values',
  ampDecl?.value === 7 && ampDecl?.defaultValue === 2
  && ampDecl?.min === 0 && ampDecl?.max === 10 && ampDecl?.group === 'Main');
check('a toggle declaration resolves its value',
  collected.inputs[1]?.value === true && collected.inputs[1]?.defaultValue === true);
const modeDecl = collected.inputs[2];
check('a list declaration carries choices, index and resolved values',
  modeDecl?.value === 30 && modeDecl?.index === 2 && modeDecl?.defaultValue === 10
  && modeDecl?.values?.join(',') === '10,20,30');
check('a duplicate published name is reported, not merged',
  collected.problems.length === 1 && collected.problems[0]?.reason === 'duplicate-name'
  && collected.problems[0]?.nodeId === 'n5');

const appliedAmp = PUB.applyPipelinePublishedInputValues(publishGraph, { amp: 99 });
check('applying a number writes the clamped value into a new graph',
  appliedAmp.graph !== publishGraph
  && appliedAmp.graph.nodes.find((n) => n.id === 'n1')?.params?.value === 10
  && appliedAmp.applied.join(',') === 'amp');
check('the original graph is untouched by an apply',
  publishGraph.nodes.find((n) => n.id === 'n1')?.params?.value === 7);
const appliedMode = PUB.applyPipelinePublishedInputValues(publishGraph, { mode: 20 });
check('applying a list value writes its index',
  appliedMode.graph.nodes.find((n) => n.id === 'n3')?.params?.value === 1);
const badList = PUB.applyPipelinePublishedInputValues(publishGraph, { mode: 25 });
check('a list value outside the choices is refused and changes nothing',
  badList.graph === publishGraph
  && badList.problems.some((p) => p.name === 'mode' && p.reason === 'invalid-value'));
const badWrites = PUB.applyPipelinePublishedInputValues(publishGraph, { wet: 'yes', hidden: 3, nope: 3 });
check('wrong-type, unpublished and unknown writes are each reported',
  badWrites.graph === publishGraph
  && badWrites.problems.some((p) => p.name === 'wet' && p.reason === 'invalid-value')
  && badWrites.problems.some((p) => p.name === 'hidden' && p.reason === 'not-published')
  && badWrites.problems.some((p) => p.name === 'nope' && p.reason === 'unknown-name'));
check('an applied graph still validates',
  PG.validatePipelineGraph(JSON.parse(JSON.stringify(appliedAmp.graph))).ok === true);
const saved = PS.savePipelineGraphToConfig(appliedAmp.graph);
const reloaded = saved.ok ? PS.loadPipelineCore(saved.patch) : null;
check('published inputs persist through the existing save / load path',
  saved.ok === true && reloaded?.source === 'graph'
  && PUB.collectPipelinePublishedInputs(reloaded.graph).inputs[0]?.value === 10);

// --- (f) untouched behavior -----------------------------------------------------
const plainGraph = graphOf([
  node('e1', 'expression', { expr: 'age > 0.5' }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'plain-rule' }),
], [edge('w1', 'e1', 'act', 'value', 'condition')]);
check('a graph without the new kinds compiles exactly as before',
  C.compilePipelineGraphToLiveRules(plainGraph).rules[0]?.condition === 'age > 0.5');
const chainGraph = graphOf([
  node('src', 'list-named', { listName: 'steps' }),
  node('pick', 'list-item', { index: 0 }),
  node('cmp', 'compare', { b: 2, op: '>' }),
  node('act', 'force-gate', { force: 'wind', ruleId: 'chain-rule' }),
], [
  edge('w1', 'src', 'pick', 'list', 'list'),
  edge('w2', 'pick', 'cmp', 'value', 'a'),
  edge('w3', 'cmp', 'act', 'result', 'condition'),
]);
check('the B2 list chain still feeds its operand',
  C.compilePipelineGraphToLiveRules(chainGraph, {
    namedLists: [{ name: 'steps', kind: 'numbers', values: [3, 1, 2] }],
  }).rules[0]?.condition === '3 > 2');

console.log(`input-publish: PASS ${pass} / FAIL ${fail}`);
if (fail > 0) process.exit(1);
