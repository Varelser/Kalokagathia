#!/usr/bin/env node
// gh-input-params.test.mjs — unit gh-input-params (Grasshopper
// input parameters / input publication, the remaining four
// points): the palette can add the three input kinds (default
// params with a unique name), the inspector can edit every
// input field through the validated update path, the
// published surface is not hidden while the graph window is
// open, and the embed player surfaces the published inputs
// through the same pure apply + save composition.
// Run: node scripts/gh-input-params.test.mjs
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

const PG = await loadFile('lib/pipelineGraph.ts');
const PC = await loadFile('lib/pipelineCanvas.ts');
const IP = await loadFile('lib/pipelineInputPublish.ts');
const PP = await loadFile('lib/pipelinePersist.ts');

const emptyGraph = () => ({ format: PG.PIPELINE_GRAPH_FORMAT, nodes: [], edges: [] });
const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });

// --- 著述面1: palette add with default params -----------------------------
{
  // The premise of the unit: without params the add is
  // refused (the name is required by validation).
  check('premise: params-less input add is refused', PC.addPipelineNode(emptyGraph(), 'input-number') === null
    && PC.addPipelineNode(emptyGraph(), 'input-toggle') === null
    && PC.addPipelineNode(emptyGraph(), 'input-list') === null);

  for (const kind of ['input-number', 'input-toggle', 'input-list']) {
    const params = PG.pipelineInputNodeDefaultParams(emptyGraph(), kind);
    check(`defaults: ${kind} gets params`, !!params && typeof params.name === 'string');
    const added = params ? PC.addPipelineNode(emptyGraph(), kind, { params }) : null;
    check(`defaults: ${kind} add succeeds with defaults`, !!added && added.node.kind === kind);
  }
  check('defaults: non-input kind gets no defaults', PG.pipelineInputNodeDefaultParams(emptyGraph(), 'expression') === undefined
    && PG.pipelineInputNodeDefaultParams(emptyGraph(), 'constant') === undefined);

  // Unique names across repeated adds (kind base + suffix).
  let g = emptyGraph();
  const names = [];
  for (let i = 0; i < 3; i += 1) {
    const added = PC.addPipelineNode(g, 'input-number', { params: PG.pipelineInputNodeDefaultParams(g, 'input-number') });
    names.push(added.node.params.name);
    g = added.graph;
  }
  check('defaults: repeated adds mint unique names', eq(names, ['inputNumber', 'inputNumber2', 'inputNumber3']));
  check('defaults: the grown graph still validates', PG.validatePipelineGraph(g).ok === true);

  // A hand-authored name is respected as taken.
  const taken = { format: PG.PIPELINE_GRAPH_FORMAT, nodes: [node('a', 'input-toggle', { name: 'inputToggle' })], edges: [] };
  check('defaults: an existing name is skipped', PG.pipelineInputNodeDefaultParams(taken, 'input-toggle').name === 'inputToggle2');

  // The default shapes resolve to the documented values.
  const num = PG.pipelineInputNodeDefaultParams(emptyGraph(), 'input-number');
  check('defaults: number resolves over [0, 1] at 0', eq(PG.pipelineInputNumberRange(num), { min: 0, max: 1 })
    && PG.resolvePipelineInputNumberValue(num) === 0);
  const tog = PG.pipelineInputNodeDefaultParams(emptyGraph(), 'input-toggle');
  check('defaults: toggle resolves to false', PG.resolvePipelineInputToggleValue(tog) === false);
  const lst = PG.pipelineInputNodeDefaultParams(emptyGraph(), 'input-list');
  check('defaults: list resolves to its first choice', eq(PG.pipelineInputListValues(lst), [0, 1])
    && PG.resolvePipelineInputListValue(lst) === 0);
}

// --- 著述面2 (pure side): list choices as text -----------------------------
{
  check('text: commas parse', eq(PG.parsePipelineInputListValuesText('0, 0.5, 1'), [0, 0.5, 1]));
  check('text: whitespace parses', eq(PG.parsePipelineInputListValuesText('1 2  3'), [1, 2, 3]));
  check('text: negatives and exponents parse', eq(PG.parsePipelineInputListValuesText('-2, 1e3'), [-2, 1000]));
  check('text: empty is refused', PG.parsePipelineInputListValuesText('') === null
    && PG.parsePipelineInputListValuesText(' , ') === null);
  check('text: a non-numeric token is refused', PG.parsePipelineInputListValuesText('1, x, 3') === null);
  check('text: over the cap is refused', PG.parsePipelineInputListValuesText(Array.from({ length: 65 }, (_, i) => i).join(',')) === null);
  check('text: format joins with comma-space', PG.formatPipelineInputListValuesText([0, 0.5, 1]) === '0, 0.5, 1');
  check('text: round trip', eq(PG.parsePipelineInputListValuesText(PG.formatPipelineInputListValuesText([3, -1.5, 42])), [3, -1.5, 42]));
}

// --- 著述面2 (seam): inspector edits through updatePipelineNode ------------
{
  const added = PC.addPipelineNode(emptyGraph(), 'input-number', { params: PG.pipelineInputNodeDefaultParams(emptyGraph(), 'input-number') });
  const id = added.node.id;
  const edit = (graph, patch) => PC.updatePipelineNode(graph, id, { params: { ...(graph.nodes.find((n) => n.id === id).params), ...patch } });

  const renamed = edit(added.graph, { name: 'speed', published: true, group: 'motion', min: 0, max: 10, default: 2, integer: true });
  check('inspector: a full field edit applies', !!renamed
    && renamed.nodes[0].params.name === 'speed' && renamed.nodes[0].params.published === true
    && renamed.nodes[0].params.max === 10 && renamed.nodes[0].params.integer === true);
  check('inspector: a malformed name is refused wholesale', edit(added.graph, { name: '1bad' }) === null);
  check('inspector: an over-long group is refused', edit(added.graph, { group: 'g'.repeat(65) }) === null);
  check('inspector: min above max is refused', edit(added.graph, { min: 5, max: 1 }) === null);
  check('inspector: the stored graph is untouched by refused edits', added.graph.nodes[0].params.name === 'inputNumber');

  const listAdded = PC.addPipelineNode(emptyGraph(), 'input-list', { params: PG.pipelineInputNodeDefaultParams(emptyGraph(), 'input-list') });
  const listId = listAdded.node.id;
  const listEdit = (patch) => PC.updatePipelineNode(listAdded.graph, listId, { params: { ...listAdded.node.params, ...patch } });
  check('inspector: an empty choice list is refused', listEdit({ values: [] }) === null);
  const newChoices = listEdit({ values: [10, 20, 30], value: 2 });
  check('inspector: choices and selection apply', !!newChoices && PG.resolvePipelineInputListValue(newChoices.nodes[0].params) === 30);
}

// --- 公開面 (seam): collect + apply as both surfaces use them --------------
{
  const added = PC.addPipelineNode(emptyGraph(), 'input-number', { params: PG.pipelineInputNodeDefaultParams(emptyGraph(), 'input-number') });
  const id = added.node.id;
  const authored = PC.updatePipelineNode(added.graph, id, {
    params: { ...added.node.params, name: 'speed', published: true, min: 0, max: 10, default: 2 },
  });
  const collected = IP.collectPipelinePublishedInputs(authored);
  check('surface: the authored input is collected once', collected.inputs.length === 1
    && collected.inputs[0].name === 'speed' && collected.inputs[0].value === 2
    && collected.problems.length === 0);
  const applied = IP.applyPipelinePublishedInputValues(authored, { speed: 5 });
  check('surface: a value writes back resolved', applied.applied.length === 1
    && applied.graph.nodes[0].params.value === 5);
  check('surface: the original graph is not mutated', authored.nodes[0].params.value === undefined);
}

// --- 公開面2 (embed seam): config slice round trip --------------------------
// AppEmbedPlayer composes loadPipelineCore ->
// applyPipelinePublishedInputValues -> savePipelineGraphToConfig
// and applies the patch keys; this exercises that composition.
{
  const added = PC.addPipelineNode(emptyGraph(), 'input-toggle', { params: PG.pipelineInputNodeDefaultParams(emptyGraph(), 'input-toggle') });
  const id = added.node.id;
  const authored = PC.updatePipelineNode(added.graph, id, {
    params: { ...added.node.params, name: 'burst', published: true },
  });
  const saved = PP.savePipelineGraphToConfig(authored, {});
  check('embed: the authored graph saves to a patch', saved.ok === true && !!saved.patch);
  const slice = {
    gpgpuPipelineGraph: saved.patch.gpgpuPipelineGraph,
    gpgpuParticleRulesLive: saved.patch.gpgpuParticleRulesLive,
    gpgpuForceOrder: saved.patch.gpgpuForceOrder,
  };
  const loaded = PP.loadPipelineCore(slice);
  const collected = IP.collectPipelinePublishedInputs(loaded.graph);
  check('embed: the published input is collected from the slice', collected.inputs.length === 1
    && collected.inputs[0].name === 'burst' && collected.inputs[0].value === false);
  const applied = IP.applyPipelinePublishedInputValues(loaded.graph, { burst: true });
  const saved2 = PP.savePipelineGraphToConfig(applied.graph, {});
  const reloaded = PP.loadPipelineCore({
    gpgpuPipelineGraph: saved2.patch.gpgpuPipelineGraph,
    gpgpuParticleRulesLive: saved2.patch.gpgpuParticleRulesLive,
    gpgpuForceOrder: saved2.patch.gpgpuForceOrder,
  });
  const recollected = IP.collectPipelinePublishedInputs(reloaded.graph);
  check('embed: the written value round-trips through the patch', recollected.inputs.length === 1
    && recollected.inputs[0].value === true);
}

// --- UI wiring (source pins) ------------------------------------------------
{
  const section = readFileSync(join(ROOT, 'components/controlPanelPipelineCanvasSection.tsx'), 'utf8');
  const embed = readFileSync(join(ROOT, 'components/AppEmbedPlayer.tsx'), 'utf8');
  const surface = readFileSync(join(ROOT, 'components/controlPanelPipelinePublishedInputs.tsx'), 'utf8');
  check('pin: the palette add passes the input default params', section.includes('pipelineInputNodeDefaultParams(graph, paletteKind)'));
  check('pin: the inspector edits input nodes', section.includes('isPipelineInputNodeKind(selected.kind)') && section.includes('handleInputParamsEdit'));
  check('pin: the section renders the shared surface', section.includes('<PipelinePublishedInputsSurface'));
  check('pin: the surface is not hidden while the graph window is open', !section.includes('!graphWindowOpen && publishedInputs.inputs.length'));
  check('pin: the embed renders the surface', embed.includes('<PipelinePublishedInputsSurface'));
  check('pin: the embed collects and applies published inputs', embed.includes('collectPipelinePublishedInputs') && embed.includes('applyPipelinePublishedInputValues'));
  check('pin: the surface renders one control per kind', surface.includes("input.kind === 'number'") && surface.includes("input.kind === 'toggle'") && surface.includes("input.kind === 'list'"));
}

console.log(`gh-input-params: ${pass}/${pass + fail} checks passed`);
if (fail > 0) process.exit(1);
