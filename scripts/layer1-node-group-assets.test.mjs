// Node group assets (node bundle, reuse grammar): the
// versioned asset document's tolerant parse / serialize,
// save semantics (new name = version 1, same name = body
// replaced and version bumped), import BY COPY (a cluster
// node with a deep-copied subgraph and a provenance note;
// later asset edits never reach the copy), and the
// designer composition carrying the assets.
// Run: node scripts/layer1-node-group-assets.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'node-reuse-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export {
        parseGroupAssets, serializeGroupAssets, upsertGroupAsset, removeGroupAsset,
        instantiateGroupAsset, groupAssetGraphOfNode, groupAssetProvenance,
      } from './lib/pipelineGroupAssets.ts';
      export { pipelineClusterPorts } from './lib/pipelineGraph.ts';
      export {
        buildDesignerBlockModelFromConfig, designerBlockModelGroupAssets,
        designerBlockModelHasGroupAssets, designerBlockModelToConfigUpdates,
      } from './lib/designerBlocks.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const sub = {
  format: 'pipeline-graph-v1',
  nodes: [
    { id: 'in1', kind: 'cluster-input', label: 'In', enabled: true, params: { name: 'value', type: 'Scalar' } },
    { id: 'expr1', kind: 'expression', label: 'Expr', enabled: true, params: { expr: 'value * 2' } },
    { id: 'out1', kind: 'cluster-output', label: 'Out', enabled: true, params: { name: 'result', type: 'Scalar' } },
  ],
  edges: [
    { id: 'e1', from: 'in1', to: 'expr1', kind: 'data', fromPort: 'value', toPort: 'in' },
    { id: 'e2', from: 'expr1', to: 'out1', kind: 'data', fromPort: 'value', toPort: 'value' },
  ],
};
const emptyGraph = { format: 'pipeline-graph-v1', nodes: [], edges: [] };

// -- document -------------------------------------------------------------------------------------
check('empty and garbage documents resolve to no assets',
  M.parseGroupAssets('').assets.length === 0 && M.parseGroupAssets('{broken').assets.length === 0);
check('the empty document serializes to the empty key',
  M.serializeGroupAssets({ v: 1, assets: [] }) === '');
check('an asset whose graph does not validate is dropped, not thrown',
  M.parseGroupAssets(JSON.stringify({ v: 1, assets: [{ name: 'bad', version: 1, graph: { format: 'pipeline-graph-v1', nodes: [{ id: 'x', kind: 'nope', label: 'X' }], edges: [] } }] })).assets.length === 0);

// -- save semantics ---------------------------------------------------------------------------------
const doc1 = M.upsertGroupAsset(M.parseGroupAssets(''), 'double', sub);
check('a first save starts at version 1',
  doc1.assets.length === 1 && doc1.assets[0].version === 1 && doc1.assets[0].name === 'double');
const subChanged = JSON.parse(JSON.stringify(sub));
subChanged.nodes[1].params.expr = 'value * 3';
const doc2 = M.upsertGroupAsset(doc1, 'double', subChanged);
check('re-saving under the same name replaces the body and bumps the version',
  doc2.assets.length === 1 && doc2.assets[0].version === 2
  && doc2.assets[0].graph.nodes[1].params.expr === 'value * 3');
check('serialize / parse round-trips',
  JSON.stringify(M.parseGroupAssets(M.serializeGroupAssets(doc2)).assets) === JSON.stringify(doc2.assets));
check('removal drops only the named asset',
  M.removeGroupAsset(doc2, 'double').assets.length === 0
  && M.removeGroupAsset(doc2, 'other').assets.length === 1);

// -- import by copy -----------------------------------------------------------------------------------
const imported = M.instantiateGroupAsset(emptyGraph, doc1.assets[0]);
check('import inserts one cluster node labelled with the asset name',
  imported !== null && imported.graph.nodes.length === 1
  && imported.node.kind === 'cluster' && imported.node.label === 'double');
check('the copy carries the provenance note (asset + version)',
  (() => {
    const prov = M.groupAssetProvenance(imported.node);
    return prov !== null && prov.asset === 'double' && prov.version === 1;
  })());
check('the copy keeps the declared ports',
  (() => {
    const ports = M.pipelineClusterPorts(M.groupAssetGraphOfNode(imported.node));
    return ports.inputs.length === 1 && ports.inputs[0].name === 'value'
      && ports.outputs.length === 1 && ports.outputs[0].name === 'result';
  })());
check('the copy is deep: editing the asset afterwards never reaches it',
  (() => {
    const before = JSON.stringify(M.groupAssetGraphOfNode(imported.node));
    doc1.assets[0].graph.nodes[1].params.expr = 'value * 99';
    return JSON.stringify(M.groupAssetGraphOfNode(imported.node)) === before;
  })());
check('a non-cluster node has no asset body',
  M.groupAssetGraphOfNode({ id: 'n1', kind: 'expression', label: 'E', enabled: true }) === null);

// -- designer composition ------------------------------------------------------------------------------
check('the designer composition carries the assets both ways',
  (() => {
    const data = M.serializeGroupAssets(doc2);
    const model = M.buildDesignerBlockModelFromConfig({
      gpgpuParticleRules: '', gpgpuGroupsData: '', gpgpuPipelineGroupAssets: data,
    });
    return M.designerBlockModelHasGroupAssets(model)
      && M.designerBlockModelGroupAssets(model).length === 1
      && M.designerBlockModelToConfigUpdates(model).gpgpuPipelineGroupAssets === data;
  })());
check('a composition without assets leaves the key untouched',
  M.designerBlockModelToConfigUpdates(M.buildDesignerBlockModelFromConfig({
    gpgpuParticleRules: '', gpgpuGroupsData: '',
  })).gpgpuPipelineGroupAssets === undefined);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
