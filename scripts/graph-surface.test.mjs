// Dedicated tests for GRAPH-SURFACE (unit B-α): the
// authoring surface of the node graph — the Panel node
// (authored text + statically folded display), the
// componentisation operations (encapsulate a selection
// into a cluster / explode a cluster back), the published
// inputs editing seam (B-γ's pure functions as the surface
// uses them), and the named whole-graph definitions
// document. Meaning-preservation is the core invariant:
// a panel never changes a compiled result, and
// encapsulate / explode round-trips compile identically.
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
const canon = (v) => {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
};
const eqCanon = (a, b) => canon(a) === canon(b);

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true,
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const PG = await loadFile('lib/pipelineGraph.ts');
const PC = await loadFile('lib/pipelineCanvas.ts');
const LE = await loadFile('lib/pipelineListEval.ts');
const PP = await loadFile('lib/pipelinePanel.ts');
const PD = await loadFile('lib/pipelineDefinitions.ts');
const IP = await loadFile('lib/pipelineInputPublish.ts');
const GA = await loadFile('lib/pipelineGroupAssets.ts');
const CO = await loadFile('lib/pipelineCompiler.ts');
const GW = await loadFile('lib/pipelineGraphWindow.ts');

const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, fromPort, toPort) => ({ id, from, to, kind: 'data', fromPort, toPort });
const graphOf = (nodes, edges) => ({ format: PG.PIPELINE_GRAPH_FORMAT, nodes, edges });
const LISTS = [{ name: 'steps', kind: 'numbers', values: [1, 2, 3] }];
const TREES = [{
  name: 'two', kind: 'numbers',
  branches: [
    { path: [0], values: [10, 20] },
    { path: [1], values: [30] },
  ],
}];

// A small compilable graph: a condition feeding an action,
// plus a scalar chain (constant -> expression) beside it.
const baseGraph = graphOf([
  node('cond', 'expression', { expr: 'vel > 2.0' }),
  node('act', 'set-state', { state: 2, ruleId: 'r-surface' }),
  node('k', 'constant', { value: 3 }),
  node('x', 'expression', { expr: 'in * 2' }),
], [
  edge('w1', 'cond', 'act', 'bool', 'condition'),
  edge('w2', 'k', 'x', 'value', 'in'),
]);
const baseCompile = JSON.stringify(CO.compilePipelineGraph(baseGraph));

// --- panel: validation ---------------------------------------------
{
  const okPanel = PG.validatePipelineGraph(graphOf([
    node('p', 'panel', { text: 'hello' }),
  ], []));
  check('panel: authored text validates', okPanel.ok === true);
  const badText = PG.validatePipelineGraph(graphOf([
    node('p', 'panel', { text: 42 }),
  ], []));
  check('panel: non-string text is refused', badText.ok === false);
  const longText = PG.validatePipelineGraph(graphOf([
    node('p', 'panel', { text: 'a'.repeat(PG.PIPELINE_PANEL_TEXT_MAX + 1) }),
  ], []));
  check('panel: text over the cap is refused', longText.ok === false);
  check('panel: offered by the palette', PC.pipelinePaletteKinds().includes('panel'));
  check('panel: text reader', PG.pipelinePanelText({ id: 'p', kind: 'panel', label: 'p', enabled: true, params: { text: 'memo' } }) === 'memo'
    && PG.pipelinePanelText({ id: 'c', kind: 'constant', label: 'c', enabled: true }) === '');
}

// --- panel: static display ------------------------------------------
{
  const g = graphOf([
    node('k', 'constant', { value: 2.5 }),
    node('s', 'list-series', { start: 1, step: 2, count: 3 }),
    node('t', 'tree-named', { listName: 'two' }),
    node('p', 'panel', { text: 'notes\nsecond line' }),
  ], [
    edge('e1', 'k', 'p', 'value', 'value'),
    edge('e2', 's', 'p', 'list', 'items'),
    edge('e3', 't', 'p', 'tree', 'tree'),
  ]);
  const evaluation = LE.evaluatePipelineLists(g, LISTS, TREES);
  check('panel: sources fold for the display', evaluation.values.get('k')?.value === 2.5
    && eq(evaluation.values.get('s')?.values, [1, 3, 5]));
  check('panel: the panel itself yields no value', !evaluation.values.has('p'));
  const lines = PP.pipelinePanelDisplayLines(g, g.nodes[3], evaluation);
  check('panel: display shows authored text first', lines[0] === 'notes' && lines[1] === 'second line');
  check('panel: display shows the folded scalar', lines.includes('2.5'));
  check('panel: display shows the folded list with indices', lines.includes('0: 1') && lines.includes('2: 5'));
  check('panel: display shows tree branches by path', lines.some((l) => l.startsWith('{0}')) && lines.some((l) => l.startsWith('{1}')));
  check('panel: display adds no problems', evaluation.problems.length === 0);
}
{
  // A source that does not fold statically (a compare) is
  // simply not shown — and, being panel-exclusive, adds no
  // problem either.
  const g = graphOf([
    node('a', 'constant', { value: 1 }),
    node('cmp', 'compare'),
    node('p', 'panel', { text: 'only text' }),
  ], [
    edge('e1', 'a', 'cmp', 'value', 'a'),
    edge('e2', 'a', 'cmp', 'value', 'b'),
    edge('e3', 'cmp', 'p', 'result', 'value'),
  ]);
  const evaluation = LE.evaluatePipelineLists(g, LISTS, TREES);
  const lines = PP.pipelinePanelDisplayLines(g, g.nodes[2], evaluation);
  check('panel: an unfoldable source shows nothing and reports nothing',
    eq(lines, ['only text']) && evaluation.problems.length === 0);
}
{
  // The display cap truncates with a count note (the cap
  // lives in the display composer; the value formatter
  // itself lists everything it is given).
  check('panel: the scalar format is a single line',
    eq(PP.formatPipelineStaticValue({ type: 'scalar', value: 2.5 }), ['2.5']));
  const g = graphOf([
    node('s', 'list-series', { start: 0, step: 1, count: 150 }),
    node('p', 'panel', {}),
  ], [edge('e1', 's', 'p', 'list', 'items')]);
  const capped = PP.pipelinePanelDisplayLines(
    g, g.nodes[1], LE.evaluatePipelineLists(g, LISTS, TREES),
  );
  check('panel: display lines are capped with an omission note',
    capped.length === PP.PIPELINE_PANEL_DISPLAY_MAX_LINES
    && capped[capped.length - 1].includes('more lines'));
}

// --- panel: compile invariance ---------------------------------------
{
  const withPanel = graphOf([
    ...baseGraph.nodes,
    node('p', 'panel', { text: 'memo' }),
  ], [
    ...baseGraph.edges,
    edge('w3', 'k', 'p', 'value', 'value'),
  ]);
  check('panel: a panel wired from a compiled source changes no compiled output',
    JSON.stringify(CO.compilePipelineGraph(withPanel)) === baseCompile);
  const validated = PG.validatePipelineGraph(withPanel);
  const typeCheck = validated.ok ? PG.checkPipelineGraphTypes(validated.graph) : null;
  const panelWire = typeCheck?.issues.find((i) => i.edgeId === 'w3');
  check('panel: the type checker accepts the panel wire',
    validated.ok === true && panelWire !== undefined && panelWire.status === 'ok');
}

// --- encapsulate -------------------------------------------------------
{
  const result = PC.encapsulatePipelineNodes(baseGraph, ['x']);
  check('encapsulate: a single node clusters', result.ok === true);
  if (result.ok) {
    const cluster = result.node;
    check('encapsulate: the result is a cluster node', cluster.kind === 'cluster');
    const embedded = PG.pipelineClusterEmbeddedGraph(cluster);
    check('encapsulate: crossing wires became boundary ports',
      PG.pipelineClusterPorts(embedded).inputs.length === 1
      && PG.pipelineClusterPorts(embedded).outputs.length === 0);
    check('encapsulate: expansion compiles identically',
      JSON.stringify(CO.compilePipelineGraph(PG.expandPipelineGraphClusters(result.graph))) === baseCompile);
    check('encapsulate: the clustered graph itself compiles identically',
      JSON.stringify(CO.compilePipelineGraph(result.graph)) === baseCompile);
    // Round trip: explode restores the node set and meaning.
    const exploded = PC.explodePipelineCluster(result.graph, cluster.id);
    check('explode: round trip restores and compiles identically',
      exploded !== null
      && exploded.nodes.some((n) => n.id === `${cluster.id}:x`)
      && JSON.stringify(CO.compilePipelineGraph(exploded)) === baseCompile);
  }
}
{
  // Two nodes with wires in AND out of the selection.
  const g = graphOf([
    node('k', 'constant', { value: 5 }),
    node('x', 'expression', { expr: 'in + 1' }),
    node('y', 'expression', { expr: 'in * 3' }),
    node('act', 'set-state', { state: 1, ruleId: 'r-two' }),
  ], [
    edge('e1', 'k', 'x', 'value', 'in'),
    edge('e2', 'x', 'y', 'value', 'in'),
    edge('e3', 'y', 'act', 'bool', 'condition'),
  ]);
  const before = JSON.stringify(CO.compilePipelineGraph(g));
  const result = PC.encapsulatePipelineNodes(g, ['x', 'y']);
  check('encapsulate: a chain clusters with ports both ways', result.ok === true);
  if (result.ok) {
    const embedded = PG.pipelineClusterEmbeddedGraph(result.node);
    const ports = PG.pipelineClusterPorts(embedded);
    check('encapsulate: one input and one output boundary', ports.inputs.length === 1 && ports.outputs.length === 1);
    check('encapsulate: boundary types follow the wires',
      ports.inputs[0].type === 'Scalar' && ports.outputs[0].type === 'Bool');
    check('encapsulate: the chain compiles identically',
      JSON.stringify(CO.compilePipelineGraph(result.graph)) === before);
    const exploded = PC.explodePipelineCluster(result.graph, result.node.id);
    check('explode: the chain restores and compiles identically',
      exploded !== null && JSON.stringify(CO.compilePipelineGraph(exploded)) === before);
  }
}
{
  // Refusals.
  check('encapsulate: empty selection refused',
    PC.encapsulatePipelineNodes(baseGraph, []).ok === false);
  const unknown = PC.encapsulatePipelineNodes(baseGraph, ['nope']);
  check('encapsulate: unknown node refused', unknown.ok === false && unknown.reason === 'unknown-node');

  const seqGraph = graphOf([
    node('c1', 'force-chunk', { chunk: 'wind' }),
    node('c2', 'force-chunk', { chunk: 'gravity' }),
  ], [
    { id: 's1', from: 'c1', to: 'c2', kind: 'sequence' },
  ]);
  const seq = PC.encapsulatePipelineNodes(seqGraph, ['c1']);
  check('encapsulate: a sequence wire crossing is refused',
    seq.ok === false && seq.reason === 'edge-kind-crossing');

  const boxGraph = graphOf([
    { id: 'box', kind: 'rule-box', label: 'box', enabled: true, children: ['inner'] },
    node('inner', 'expression', { expr: 'age > 0.5' }),
    node('other', 'constant', { value: 1 }),
  ], []);
  const split = PC.encapsulatePipelineNodes(boxGraph, ['inner']);
  check('encapsulate: splitting a rule-box from its child is refused',
    split.ok === false && split.reason === 'rule-box-split');
  const together = PC.encapsulatePipelineNodes(boxGraph, ['box', 'inner']);
  // A rule-box inside a cluster compiles to the same rule
  // content; the rule id carries the compiler's own
  // expansion prefix (the established cluster behaviour
  // for any cluster holding a rule-box), so the comparison
  // is on rule content with ids normalised back.
  const ruleContent = (compiled) => compiled.rules.map((r) => ({
    enabled: r.enabled, target: r.target, condition: r.condition, action: r.action,
  }));
  check('encapsulate: a box together with its children clusters',
    together.ok === true
    && eq(ruleContent(CO.compilePipelineGraph(together.graph)), ruleContent(CO.compilePipelineGraph(boxGraph)))
    && eq(CO.compilePipelineGraph(together.graph).ruleNodeIds.map((id) => id.replace(/^cluster:/, '')),
      CO.compilePipelineGraph(boxGraph).ruleNodeIds));
}

// --- explode: asset-imported cluster and pass-through ------------------
{
  const assetDoc = GA.upsertGroupAsset(GA.parseGroupAssets(''), 'pair', graphOf([
    node('src', 'constant', { value: 7 }),
    node('dbl', 'expression', { expr: 'in * 2' }),
  ], [edge('i1', 'src', 'dbl', 'value', 'in')]));
  const asset = assetDoc.assets[0];
  const host = graphOf([
    node('feed', 'constant', { value: 1 }),
    node('sink', 'expression', { expr: 'in' }),
  ], []);
  const imported = GA.instantiateGroupAsset(host, asset);
  check('explode: asset import stands', imported !== null);
  if (imported) {
    const beforeExplode = JSON.stringify(CO.compilePipelineGraph(imported.graph));
    const exploded = PC.explodePipelineCluster(imported.graph, imported.node.id);
    check('explode: an imported cluster explodes to prefixed inner nodes',
      exploded !== null
      && exploded.nodes.some((n) => n.id === `${imported.node.id}:src`)
      && JSON.stringify(CO.compilePipelineGraph(exploded)) === beforeExplode);
  }
  check('explode: a non-cluster returns null',
    PC.explodePipelineCluster(baseGraph, 'k') === null);
  check('explode: an absent node returns null',
    PC.explodePipelineCluster(baseGraph, 'nope') === null);
}

// --- published inputs: the surface seam --------------------------------
{
  const g = graphOf([
    node('speed', 'input-number', { name: 'speed', published: true, min: 0, max: 10, value: 2 }),
    node('gate', 'input-toggle', { name: 'gate', published: true, value: false }),
    node('hidden', 'input-number', { name: 'hidden', value: 1 }),
  ], []);
  const collected = IP.collectPipelinePublishedInputs(g);
  check('published: the surface collects the declared inputs',
    collected.inputs.length === 2 && collected.problems.length === 0);
  const applied = IP.applyPipelinePublishedInputValues(g, { speed: 4, gate: true });
  check('published: edits write back through the pure seam',
    eq(applied.applied, ['speed', 'gate'])
    && applied.graph.nodes.find((n) => n.id === 'speed').params.value === 4
    && applied.graph.nodes.find((n) => n.id === 'gate').params.value === true);
  const refused = IP.applyPipelinePublishedInputValues(g, { hidden: 3 });
  check('published: an unpublished name is refused with a reason',
    refused.applied.length === 0
    && refused.problems.some((p) => p.name === 'hidden' && p.reason === 'not-published'));
}

// --- definitions ---------------------------------------------------------
{
  const empty = PD.parsePipelineDefinitions('');
  check('definitions: empty document parses empty', empty.definitions.length === 0
    && PD.serializePipelineDefinitions(empty) === '');
  const saved = PD.upsertPipelineDefinition(empty, 'main scene', baseGraph);
  check('definitions: first save is version 1', saved !== null && saved.definitions[0].version === 1);
  const resaved = PD.upsertPipelineDefinition(saved, 'main scene', baseGraph);
  check('definitions: re-save bumps the version', resaved.definitions[0].version === 2);
  const roundTrip = PD.parsePipelineDefinitions(PD.serializePipelineDefinitions(resaved));
  check('definitions: serialize/parse round trip',
    roundTrip.definitions.length === 1 && roundTrip.definitions[0].version === 2
    && eqCanon(roundTrip.definitions[0].graph, baseGraph));
  const loaded = PD.pipelineDefinitionGraph(resaved, 'main scene');
  check('definitions: load returns an equal graph', eqCanon(loaded, baseGraph));
  loaded.nodes.push(node('extra', 'constant', { value: 0 }));
  check('definitions: the loaded graph is a copy', PD.pipelineDefinitionGraph(resaved, 'main scene').nodes.length === baseGraph.nodes.length);
  const removed = PD.removePipelineDefinition(resaved, 'main scene');
  check('definitions: removal empties the document', removed.definitions.length === 0);
  const corrupt = PD.parsePipelineDefinitions(JSON.stringify({
    v: 1,
    definitions: [
      { name: 'broken', version: 1, graph: { format: 'nope' } },
      { name: 'fine', version: 3, graph: baseGraph },
    ],
  }));
  check('definitions: an invalid stored graph is dropped, never a throw',
    corrupt.definitions.length === 1 && corrupt.definitions[0].name === 'fine');
  check('definitions: unknown name loads null', PD.pipelineDefinitionGraph(resaved, 'nope') === null);
}

// --- key wiring ------------------------------------------------------------
check('wiring: the graph window slice carries the definitions key',
  GW.PIPELINE_WINDOW_SLICE_KEYS.includes('gpgpuPipelineGraphDefinitions'));

console.log(`graph-surface: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
