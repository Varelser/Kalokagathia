#!/usr/bin/env node
// fix-476-designer-canvas-wiring.test.mjs — #476 (Particular
// §6 Designer, J-1 determination 案A): the Designer ⇄
// pipeline-canvas conversion is wired into the Designer
// section (components/controlPanelDesignerSection.tsx).
//
// Before this unit the conversion functions in
// lib/pipelineGraph.ts (pipelineGraphFromDesignerBlocks /
// designerBlocksFromPipelineGraph) had no caller on any
// screen: the Designer section showed a read-only diagram
// plus localStorage save / apply / delete, and the pipeline
// canvas edited config gpgpuPipelineGraph, with no path
// between them. The wiring added by #476:
//
//  - send: the live model or a saved record is converted and
//    the serialised graph is written back to config
//    gpgpuPipelineGraph (the canonical store for the canvas
//    form — J-1: localStorage stays the draft workspace,
//    write-back to config is the canonical form);
//  - import: the config graph is read back and, only when
//    the designer model can represent it, lands in the
//    section as a draft record; an empty / unparsable /
//    non-designer graph is refused with a status message,
//    never dropped silently, and importing writes no config
//    key at all.
//
// Pins:
//  (a) the exact call chain the section performs, over the
//      config string form: model -> graph -> serialised
//      text (what gpgpuPipelineGraph holds) -> parsed graph
//      -> model, lossless;
//  (b) the refusal inputs of both directions: a broken
//      designer model is refused with a reason on send; an
//      empty / unparsable canvas text and a valid graph
//      with non-designer nodes both refuse on import;
//  (c) the component source: the four conversion functions
//      are imported and used, the only config key the
//      conversion writes is gpgpuPipelineGraph (the file's
//      full write-key set is the pre-existing eight plus
//      that one), the import handler writes nothing, the
//      definitions key is never touched, and the new
//      controls keep the isPublicLibrary disabling;
//  (d) the new design.* strings exist in both languages.
//
// Run: node scripts/fix-476-designer-canvas-wiring.test.mjs

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const D = await load('lib/designerBlocks.ts');
const P = await load('lib/pipelineGraph.ts');
const R = await load('lib/gpgpuParticleRules.ts');
const G = await load('lib/gpgpuGroups.ts');

// ---- fixtures: a live model built the way the section builds it
const rules = [
  R.validateParticleRule({
    id: 'r1', name: '重み', enabled: true,
    target: { type: 'group', id: 'g1' }, condition: '',
    action: { type: 'force-gate', force: 'gravity' },
  }),
  R.validateParticleRule({
    id: 'r2', enabled: true,
    target: { type: 'group', id: 'ghost' }, condition: 'age > 0.5',
    action: { type: 'kill' },
  }),
];
const groups = G.parseGpgpuGroups(JSON.stringify([
  { id: 'g1', name: 'G1', source: { type: 'all' } },
]));
const model = D.buildDesignerBlockModelFromConfig({
  gpgpuParticleRules: R.serializeParticleRules(rules),
  gpgpuGroupsData: G.serializeGpgpuGroups(groups),
});
check('fixture model builds (source + group + 2 rules)',
  model.nodes.filter((n) => n.kind === 'rule').length === 2
  && model.nodes.some((n) => n.kind === 'source'));

// ---- (a) the send chain, over the config string form ------
const converted = P.pipelineGraphFromDesignerBlocks(model);
check('a1 designer model converts to a pipeline graph', converted.ok);
const canvasText = converted.ok ? P.serializePipelineGraph(converted.graph) : '';
check('a2 converted graph serialises to the config string form',
  typeof canvasText === 'string' && canvasText.length > 0);
check('a3 converted graph carries only designer-mapped node kinds',
  converted.ok && converted.graph.nodes.every(
    (n) => ['pool-source', 'group-def', 'rule-box'].includes(n.kind)));
const parsed = P.parsePipelineGraph(canvasText);
check('a4 the config string parses back to the same graph',
  parsed !== null && converted.ok && sameJson(parsed, converted.graph));

// ---- (a)+(b) the import chain and its refusals ------------
const back = parsed ? P.designerBlocksFromPipelineGraph(parsed) : null;
check('a5 import of the sent graph reproduces the model losslessly',
  back !== null && sameJson(back, model));
check('b1 empty canvas text refuses at the parse step',
  P.parsePipelineGraph('') === null && P.parsePipelineGraph(undefined) === null);
check('b2 unparsable canvas text refuses at the parse step',
  P.parsePipelineGraph('not json') === null);
const nonDesigner = P.validatePipelineGraph({
  format: 'pipeline-graph-v1',
  nodes: [
    { id: 'pool', kind: 'pool-source', label: 'Pool', enabled: true },
    { id: 'age', kind: 'sim-var', label: 'Age', enabled: true, params: { name: 'age' } },
  ],
  edges: [
    { id: 'e1', from: 'pool', to: 'age', kind: 'data', fromPort: 'group', toPort: 'value' },
  ],
});
check('b3 fixture non-designer graph is itself a valid pipeline graph', nonDesigner.ok);
check('b4 a graph with non-designer nodes refuses the way back',
  nonDesigner.ok && P.designerBlocksFromPipelineGraph(nonDesigner.graph) === null);
const brokenSend = P.pipelineGraphFromDesignerBlocks({ format: 'designer-blocks-v0', nodes: [], edges: [] });
check('b5 a broken designer model is refused on send, with a reason',
  !brokenSend.ok && typeof brokenSend.reason === 'string' && brokenSend.reason.length > 0);

// ---- (c) the component source ------------------------------
const designer = read('components/controlPanelDesignerSection.tsx');
check("c1 section imports the conversion from '../lib/pipelineGraph'",
  designer.includes("from '../lib/pipelineGraph'"));
for (const fn of ['pipelineGraphFromDesignerBlocks', 'designerBlocksFromPipelineGraph', 'parsePipelineGraph', 'serializePipelineGraph']) {
  check(`c2 section uses ${fn}`, designer.includes(fn));
}
check('c3 send writes the serialised graph to gpgpuPipelineGraph',
  designer.includes("write('gpgpuPipelineGraph', serializePipelineGraph(converted.graph))"));
const writeKeys = [...new Set([...designer.matchAll(/write\('([A-Za-z]+)'/g)].map((m) => m[1]))].sort();
check('c4 the file writes exactly the pre-existing eight keys plus gpgpuPipelineGraph',
  sameJson(writeKeys, [
    'gpgpuAttrDefinitions', 'gpgpuCurveAssets', 'gpgpuEmitDeform', 'gpgpuEmitters',
    'gpgpuGroupsData', 'gpgpuNamedLists', 'gpgpuParticleRules', 'gpgpuPipelineGraph',
    'gpgpuPipelineGroupAssets',
  ]), );
check('c5 the definitions key is never touched by the section',
  !designer.includes('gpgpuPipelineGraphDefinitions'));
const importBody = designer.slice(
  designer.indexOf('const handleImportFromCanvas'),
  designer.indexOf('const handleApply'),
);
check('c6 import reads the config graph and converts it back',
  importBody.includes('parsePipelineGraph(config.gpgpuPipelineGraph)')
  && importBody.includes('designerBlocksFromPipelineGraph(graph)'));
check('c7 import lands as a draft record through the existing store',
  importBody.includes('createDesignerBlockRecord') && importBody.includes('persist([record, ...records])'));
check('c8 import writes no config key', !importBody.includes('write('));
check('c9 new controls keep the isPublicLibrary disabling (7 controls in total)',
  (designer.match(/disabled=\{isPublicLibrary\}/g) ?? []).length === 7,
  `count=${(designer.match(/disabled=\{isPublicLibrary\}/g) ?? []).length}`);
check('c10 send is offered for the live model and for each saved record',
  designer.includes('handleSendToCanvas(model,') && designer.includes('handleSendToCanvas(record.model, record.name)'));

// ---- (d) the new strings -----------------------------------
const uiStrings = read('lib/uiStrings.ts');
for (const key of [
  'design.sendToCanvasButton', 'design.importFromCanvasButton',
  'design.currentCompositionName', 'design.canvasImportName',
  'design.canvasSentStatus', 'design.canvasSendFailed',
  'design.canvasImportEmpty', 'design.canvasImportNotDesigner',
  'design.canvasImportedStatus',
]) {
  const at = uiStrings.indexOf(`'${key}':`);
  const entry = at >= 0 ? uiStrings.slice(at, at + 400) : '';
  check(`d1 string ${key} exists with ja and en`,
    at >= 0 && entry.includes('ja:') && entry.includes('en:'));
}

console.log(`fix-476-designer-canvas-wiring: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
