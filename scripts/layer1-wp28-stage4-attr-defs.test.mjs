// WP28 stage 4: attribute definitions as entities (parse /
// serialize / legacy read / staged ordering + evaluation),
// the designer round-trip, and the conditions side pinned
// as it stands: transitions are authored in the pipeline
// graph (expression condition -> set-state action compiles
// to a live set-state rule), rules unchanged.
// Run: node scripts/layer1-wp28-stage4-attr-defs.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wp28s4-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export {
        parseAttrDefinitions, serializeAttrDefinitions, resolveAttrDefinitions,
        attrDefinitionsFromLegacyNames, attrDefinitionSlotIndex,
        orderAttrDefinitions, evaluateAttrDefinitions,
      } from './lib/gpgpuAttrDefs.ts';
      export {
        buildDesignerBlockModelFromConfig, designerBlockModelToConfigUpdates,
        designerBlockModelHasAttrDefinitions, designerBlockModelAttrDefinitions,
      } from './lib/designerBlocks.ts';
      export { validatePipelineGraph } from './lib/pipelineGraph.ts';
      export { compilePipelineGraphToLiveRules } from './lib/pipelineCompiler.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- parse / serialize ---------------------------------------------------------------------
const defs = M.parseAttrDefinitions(JSON.stringify([
  { name: 'heat', expression: 'x * 2', stage: 1 },
  { name: 'heat', expression: 'x * 3', stage: 0 },
  { name: '', expression: 'x', stage: 0 },
  { name: 'mass', expression: '', stage: 0 },
  'junk',
]));
check('parse keeps valid entries, drops invalid and duplicates (first wins)',
  defs.length === 2 && defs[0].name === 'heat' && defs[0].expression === 'x * 2' && defs[1].name === 'mass');
check('serialize round-trips', JSON.stringify(M.parseAttrDefinitions(M.serializeAttrDefinitions(defs))) === JSON.stringify(defs));
check('empty serialises to the empty key', M.serializeAttrDefinitions([]) === '');
check('garbage parses to empty', M.parseAttrDefinitions('{nope').length === 0 && M.parseAttrDefinitions('').length === 0);

// -- legacy compatibility ---------------------------------------------------------------------
const legacy = M.resolveAttrDefinitions('', ['a', 'b', 'c', 'd'], ['i', 'j', 'k', 'l']);
check('an empty entity key reads the legacy names as 8 name-only definitions',
  legacy.length === 8 && legacy[0].name === 'a' && legacy[7].name === 'l' && legacy.every((d) => d.expression === '' && d.stage === 0));
const own = M.resolveAttrDefinitions(JSON.stringify([{ name: 'solo', expression: '', stage: 0 }]), ['a', 'b', 'c', 'd'], ['i', 'j', 'k', 'l']);
check('a non-empty entity key wins over the legacy names', own.length === 1 && own[0].name === 'solo');
check('slots map by order; the 9th definition has no slot',
  M.attrDefinitionSlotIndex(0) === 0 && M.attrDefinitionSlotIndex(7) === 7 && M.attrDefinitionSlotIndex(8) === -1);

// -- ordering -----------------------------------------------------------------------------------
const staged = [
  { name: 'c', expression: 'b + 1', stage: 0 },
  { name: 'a', expression: '', stage: 0 },
  { name: 'b', expression: 'a * 2', stage: 0 },
];
const ord = M.orderAttrDefinitions(staged);
check('dependencies order before dependents within a stage',
  ord.problems.length === 0 && ord.ordered.map((d) => d.name).join(',') === 'a,b,c');
const stageOrd = M.orderAttrDefinitions([
  { name: 'late', expression: '1', stage: 2 },
  { name: 'early', expression: '1', stage: 0 },
]);
check('stages order ascending', stageOrd.ordered.map((d) => d.name).join(',') === 'early,late');
const conflict = M.orderAttrDefinitions([
  { name: 'low', expression: 'high + 1', stage: 0 },
  { name: 'high', expression: '1', stage: 1 },
]);
check('referencing a later stage is a reported conflict',
  conflict.problems.some((p) => p.name === 'low' && p.reason === 'stage-conflict') && !conflict.ordered.some((d) => d.name === 'low'));
const cyc = M.orderAttrDefinitions([
  { name: 'p', expression: 'q + 1', stage: 0 },
  { name: 'q', expression: 'p + 1', stage: 0 },
]);
check('a dependency cycle is reported', cyc.problems.some((p) => p.reason === 'cycle'));
const bad = M.orderAttrDefinitions([{ name: 'z', expression: 'nosuchvar + 1', stage: 0 }]);
check('an unresolvable expression is reported as an unknown reference (FIX-S4-DEFORDER)',
  bad.problems.some((p) => p.name === 'z' && p.reason === 'unknown-reference'));

// -- staged evaluation ----------------------------------------------------------------------------
const ev = M.evaluateAttrDefinitions(staged, { a: 3, x: 0, t: 0 });
check('staged evaluation computes through references (a=3 -> b=6 -> c=7)',
  ev.values.b === 6 && ev.values.c === 7 && ev.problems.length === 0);
const evBase = M.evaluateAttrDefinitions([{ name: 'a', expression: '', stage: 0 }], { a: 42 });
check('a name-only definition takes its base value', evBase.values.a === 42);
const evNf = M.evaluateAttrDefinitions([{ name: 'a', expression: '1 / 0', stage: 0 }], { a: 5 });
check('a non-finite result keeps the base value and is reported',
  evNf.values.a === 5 && evNf.problems.some((p) => p.reason === 'non-finite'));

// -- designer round-trip -----------------------------------------------------------------------------
const model = M.buildDesignerBlockModelFromConfig({
  gpgpuParticleRules: '',
  gpgpuGroupsData: '',
  gpgpuAttrDefinitions: JSON.stringify([{ name: 'heat', expression: 'x * 2', stage: 1 }]),
});
check('the designer model carries the definitions',
  M.designerBlockModelHasAttrDefinitions(model) && M.designerBlockModelAttrDefinitions(model)[0].name === 'heat');
const updates = M.designerBlockModelToConfigUpdates(model);
check('applying the model writes the entity key back',
  typeof updates.gpgpuAttrDefinitions === 'string' && updates.gpgpuAttrDefinitions.includes('heat'));
const plain = M.buildDesignerBlockModelFromConfig({ gpgpuParticleRules: '', gpgpuGroupsData: '' });
check('a model without definitions leaves the key untouched',
  M.designerBlockModelToConfigUpdates(plain).gpgpuAttrDefinitions === undefined);

// -- conditions: transitions stand in the graph ------------------------------------------------------
const graph = M.validatePipelineGraph({
  format: 'pipeline-graph-v1',
  nodes: [
    { id: 'box1', kind: 'rule-box', label: 'Gate', enabled: true, params: { rule: { id: 'r1', enabled: true, target: { type: 'all' }, condition: 'vel > 2.0', action: { type: 'set-state', state: 2 } } } },
    { id: 'cond1', kind: 'expression', label: 'Cond', enabled: true, params: { expr: 'vel > 2.0' } },
    { id: 'act1', kind: 'set-state', label: 'To state 2', enabled: true, params: { state: 2, ruleId: 'r1' } },
  ],
  edges: [
    { id: 'w1', from: 'cond1', to: 'act1', kind: 'data', fromPort: 'bool', toPort: 'condition' },
  ],
}).graph;
check('a graph with a condition -> set-state transition validates', !!graph);
const compiled = M.compilePipelineGraphToLiveRules(graph);
check('the graph transition compiles to a live set-state rule',
  compiled.rules.some((r) => r.action.type === 'set-state' && r.action.state === 2));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
