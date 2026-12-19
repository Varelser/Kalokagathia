// shape-registry-a.test.mjs — SHAPE-REGISTRY-A: the writer
// and management surface for the recipe-form shape graph
// assets (lib/gpgpuShapeGraph.ts writer/diagnostics +
// lib/shapeGraphAssetWindow.ts bridge). Run from the
// project root on the mini lane. On the base tree this
// fails (the bridge module and writer functions do not
// exist); on the work tree it passes.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

const entry = 'scripts/.shape-registry-a-entry.ts';
writeFileSync(entry, `
export {
  parseShapeGraphAssets, serializeShapeGraphAssets, resolveGraphShapePoints,
  isValidShapeGraphAssetName, diagnoseShapeGraphAssets, shapeGraphOutputNodes,
  registerShapeGraphAsset, renameShapeGraphAsset, removeShapeGraphAsset,
  duplicateShapeGraphAsset, SHAPE_GRAPH_ASSET_MAX,
} from '${process.cwd()}/lib/gpgpuShapeGraph';
export {
  buildShapeGraphAssetWindowSlice, pickShapeGraphAssetWindowPatch,
  isShapeGraphAssetWindowHostMessage, isShapeGraphAssetWindowClientMessage,
  buildShapeGraphAssetWindowUrl, createShapeGraphAssetWindowSessionId,
  SHAPE_GRAPH_ASSET_WINDOW_MODE_VALUE, SHAPE_GRAPH_ASSET_WINDOW_NAME,
} from '${process.cwd()}/lib/shapeGraphAssetWindow';
export { UI_STRINGS } from '${process.cwd()}/lib/uiStrings';
export { searchSettingsIndex } from '${process.cwd()}/lib/settingsIndex';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: 'scripts/.shape-registry-a-bundle.mjs' });
const M = await import('./.shape-registry-a-bundle.mjs');

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass += 1; } else { fail += 1; console.log('FAIL:', label); } };

// --- fixtures ------------------------------------------------------------
const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, toPort) => ({ id, from, to, kind: 'data', fromPort: 'shape', toPort });
const graphText = (nodes, edges) => JSON.stringify({ format: 'pipeline-graph-v1', nodes, edges });
const validGraph = graphText(
  [node('a', 'shape-from-curve', { asset: 'line', samples: 11 }), node('o', 'shape-output', { name: 'out' })],
  [edge('e1', 'a', 'o', 'shape')],
);
const curves = JSON.stringify({
  v: 1,
  curves: [{
    name: 'line', closed: false,
    anchors: [
      { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
      { p: [10, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
    ],
  }],
});

// --- name rule -------------------------------------------------------------
ok(M.isValidShapeGraphAssetName('spiral-tube_1.2 x') === true, 'name rule accepts the documented alphabet');
ok(M.isValidShapeGraphAssetName('') === false, 'name rule rejects empty');
ok(M.isValidShapeGraphAssetName('a'.repeat(64)) === true, 'name rule accepts 64 chars');
ok(M.isValidShapeGraphAssetName('a'.repeat(65)) === false, 'name rule rejects 65 chars');
ok(M.isValidShapeGraphAssetName('形') === false, 'name rule rejects non-ascii');
ok(M.isValidShapeGraphAssetName('a/b') === false, 'name rule rejects slash');
ok(M.isValidShapeGraphAssetName(42) === false, 'name rule rejects non-string');

// --- diagnose mirrors parse, with reasons ----------------------------------
{
  const diag = M.diagnoseShapeGraphAssets('');
  ok(diag.assets.length === 0 && diag.issues.length === 0, 'diagnose: empty document is clean');
}
{
  const diag = M.diagnoseShapeGraphAssets('{not json');
  ok(diag.assets.length === 0 && diag.issues.length === 1 && diag.issues[0].reason === 'broken-json', 'diagnose: broken json reported');
}
{
  const diag = M.diagnoseShapeGraphAssets('{"a":1}');
  ok(diag.issues.length === 1 && diag.issues[0].reason === 'not-a-list', 'diagnose: non-list reported');
}
{
  const doc = JSON.stringify([
    { name: 'good', graph: validGraph, outputNodeId: 'o' },
    42,
    { name: 'bad name!', graph: validGraph, outputNodeId: 'o' },
    { name: 'nofields' },
    { name: 'good', graph: validGraph, outputNodeId: 'o' },
    { name: 'brokengraph', graph: '{oops', outputNodeId: 'o' },
  ]);
  const diag = M.diagnoseShapeGraphAssets(doc);
  const parsed = M.parseShapeGraphAssets(doc);
  ok(JSON.stringify(diag.assets) === JSON.stringify(parsed), 'diagnose: assets identical to parse');
  ok(diag.assets.length === 2, 'diagnose: two assets survive');
  const reasons = diag.issues.map((i) => i.reason).sort();
  ok(reasons.join(',') === 'duplicate-name,graph-invalid,invalid-name,missing-fields,not-an-object',
    'diagnose: every dropped/warned item carries its reason');
  const keptWarning = diag.issues.find((i) => i.reason === 'graph-invalid');
  ok(keptWarning && keptWarning.kept === true && keptWarning.name === 'brokengraph', 'diagnose: broken graph is a kept warning');
  ok(diag.issues.filter((i) => !i.kept).length === 4, 'diagnose: four drops');
}
{
  const many = Array.from({ length: M.SHAPE_GRAPH_ASSET_MAX + 3 }, (_, i) => ({
    name: `asset-${i}`, graph: validGraph, outputNodeId: 'o',
  }));
  const diag = M.diagnoseShapeGraphAssets(JSON.stringify(many));
  ok(diag.assets.length === M.SHAPE_GRAPH_ASSET_MAX, 'diagnose: cap holds at 32');
  ok(diag.issues.filter((i) => i.reason === 'over-limit').length === 3, 'diagnose: over-limit items reported with reason');
}

// --- output node listing -----------------------------------------------------
{
  const outs = M.shapeGraphOutputNodes(validGraph);
  ok(Array.isArray(outs) && outs.length === 1 && outs[0].id === 'o' && outs[0].name === 'out', 'output nodes listed');
  ok(M.shapeGraphOutputNodes('') === null, 'output nodes: empty graph is null');
  ok(M.shapeGraphOutputNodes('{oops') === null, 'output nodes: broken graph is null');
  const noOut = graphText([node('a', 'shape-from-curve', { asset: 'line' })], []);
  ok((M.shapeGraphOutputNodes(noOut) ?? []).length === 0, 'output nodes: none present gives empty list');
}

// --- register ----------------------------------------------------------------
{
  const r = M.registerShapeGraphAsset([], 'spiral', validGraph, 'o');
  ok(r.ok === true && r.assets.length === 1 && r.assets[0].name === 'spiral', 'register: ok path');
  const back = M.parseShapeGraphAssets(M.serializeShapeGraphAssets(r.assets));
  ok(back.length === 1 && back[0].graph === validGraph && back[0].outputNodeId === 'o', 'register: round-trips through serialize/parse');
  // the registered asset resolves through the existing consumer path
  const pts = M.resolveGraphShapePoints('spiral', M.serializeShapeGraphAssets(r.assets), curves);
  ok(pts !== null && pts.positions.length === 33, 'register: consumer resolves the new asset to points');
}
ok(M.registerShapeGraphAsset([], 'bad name!', validGraph, 'o').reason === 'invalid-name', 'register: invalid name refused with reason');
ok(M.registerShapeGraphAsset([{ name: 'x', graph: validGraph, outputNodeId: 'o' }], 'x', validGraph, 'o').reason === 'duplicate-name', 'register: duplicate refused with reason');
{
  const full = Array.from({ length: M.SHAPE_GRAPH_ASSET_MAX }, (_, i) => ({ name: `a${i}`, graph: validGraph, outputNodeId: 'o' }));
  ok(M.registerShapeGraphAsset(full, 'new', validGraph, 'o').reason === 'over-limit', 'register: cap refused with reason');
}
ok(M.registerShapeGraphAsset([], 'x', '{oops', 'o').reason === 'graph-invalid', 'register: broken graph refused with reason');
ok(M.registerShapeGraphAsset([], 'x', validGraph, 'missing').reason === 'output-node-missing', 'register: missing output node refused with reason');
{
  const g2 = graphText(
    [node('a', 'shape-from-curve', { asset: 'line' }), node('t', 'shape-transform', {})],
    [edge('e1', 'a', 't', 'shape')],
  );
  ok(M.registerShapeGraphAsset([], 'x', g2, 't').reason === 'output-node-not-shape-output', 'register: non-output node refused with reason');
}

// --- rename / duplicate / remove ---------------------------------------------
{
  const base = [{ name: 'one', graph: validGraph, outputNodeId: 'o' }, { name: 'two', graph: validGraph, outputNodeId: 'o' }];
  const rn = M.renameShapeGraphAsset(base, 'one', 'uno');
  ok(rn.ok === true && rn.assets[0].name === 'uno' && rn.assets[1].name === 'two', 'rename: ok path');
  ok(M.renameShapeGraphAsset(base, 'one', 'two').reason === 'duplicate-name', 'rename: duplicate refused');
  ok(M.renameShapeGraphAsset(base, 'one', 'bad!').reason === 'invalid-name', 'rename: invalid refused');
  ok(M.renameShapeGraphAsset(base, 'ghost', 'x').reason === 'not-found', 'rename: missing refused');
  const same = M.renameShapeGraphAsset(base, 'one', 'one');
  ok(same.ok === true, 'rename: same name is a no-op success');

  const dup = M.duplicateShapeGraphAsset(base, 'one');
  ok(dup.ok === true && dup.assets.length === 3 && dup.assets[2].name === 'one copy', 'duplicate: copy naming');
  const dup2 = M.duplicateShapeGraphAsset(dup.assets, 'one');
  ok(dup2.ok === true && dup2.assets[3].name === 'one copy 2', 'duplicate: numbered copy naming');
  ok(M.duplicateShapeGraphAsset(base, 'ghost').reason === 'not-found', 'duplicate: missing refused');

  const rm = M.removeShapeGraphAsset(base, 'one');
  ok(rm.ok === true && rm.assets.length === 1 && rm.assets[0].name === 'two', 'remove: ok path');
  ok(M.removeShapeGraphAsset(base, 'ghost').reason === 'not-found', 'remove: missing refused');
}

// --- bridge ------------------------------------------------------------------
{
  const config = { gpgpuShapeGraphAssets: 'A', gpgpuPipelineGraph: 'G', other: 1 };
  const slice = M.buildShapeGraphAssetWindowSlice(config);
  ok(slice.gpgpuShapeGraphAssets === 'A' && slice.gpgpuPipelineGraph === 'G' && !('other' in slice), 'bridge: slice carries exactly the two keys');
  const patch = M.pickShapeGraphAssetWindowPatch({ gpgpuShapeGraphAssets: 'B', gpgpuPipelineGraph: 'HACK' });
  ok(patch.gpgpuShapeGraphAssets === 'B' && !('gpgpuPipelineGraph' in patch), 'bridge: patch can never write the pipeline graph');
  ok(!('gpgpuShapeGraphAssets' in M.pickShapeGraphAssetWindowPatch({ gpgpuShapeGraphAssets: 42 })), 'bridge: non-string patch dropped');
  ok(M.isShapeGraphAssetWindowClientMessage({ type: 'shape-graph-asset-window-patch', sessionId: 's' }) === true, 'bridge: client guard accepts patch');
  ok(M.isShapeGraphAssetWindowClientMessage({ type: 'shape-graph-asset-window-connect', sessionId: 's' }) === false, 'bridge: client guard rejects host type');
  ok(M.isShapeGraphAssetWindowHostMessage({ type: 'shape-graph-asset-window-slice', sessionId: 's' }) === true, 'bridge: host guard accepts slice');
  ok(M.isShapeGraphAssetWindowHostMessage({ type: 'curve-asset-window-slice', sessionId: 's' }) === false, 'bridge: host guard rejects other windows');
  ok(M.isShapeGraphAssetWindowHostMessage(null) === false, 'bridge: guard rejects null');
  const url = M.buildShapeGraphAssetWindowUrl('https://example.test/app?x=1', 'sess');
  ok(url.includes(`appMode=${M.SHAPE_GRAPH_ASSET_WINDOW_MODE_VALUE}`) && url.includes('shapeGraphAssetBridgeSession=sess'), 'bridge: url carries mode and session');
  ok(typeof M.createShapeGraphAssetWindowSessionId() === 'string', 'bridge: session id minted');
  ok(M.SHAPE_GRAPH_ASSET_WINDOW_NAME === 'kalokagathia-shape-graph-assets', 'bridge: fixed window name (one window per kind)');
}

// --- strings: every new id exists in both languages ---------------------------
{
  const ids = Object.keys(M.UI_STRINGS).filter((id) => id.startsWith('graph.shapeAssets.'));
  ok(ids.length >= 40, `strings: shapeAssets namespace populated (${ids.length})`);
  ok(ids.every((id) => M.UI_STRINGS[id].ja && M.UI_STRINGS[id].en), 'strings: every shapeAssets id has ja and en');
  ok(M.UI_STRINGS['settings.shapeAssetsSectionTitle']?.ja && M.UI_STRINGS['settings.shapeAssetsSectionTitle']?.en, 'strings: settings section title bilingual');
  ok(M.UI_STRINGS['graph.shapeAssets.heading'].en === 'Shape Graph Assets', 'strings: heading starts with the reveal label');
}

// --- settings index: the section entry reveals to the Play tab -----------------
{
  const hits = M.searchSettingsIndex('形状資産');
  ok(hits.some((h) => h.kind === 'reveal-section' && h.tab === 'play' && h.label === 'Shape Graph Assets'), 'settings index: 形状資産 reveals the Play section');
  const hitsEn = M.searchSettingsIndex('shape graph');
  ok(hitsEn.some((h) => h.kind === 'reveal-section' && h.label === 'Shape Graph Assets'), 'settings index: shape graph reveals the section');
}

// --- source shape: gate routing, row mount, window surface ---------------------
{
  const gate = readFileSync('components/AppModeGate.tsx', 'utf8');
  ok(gate.includes('SHAPE_GRAPH_ASSET_WINDOW_MODE_VALUE') && gate.includes('ShapeGraphAssetsWindow'), 'source: AppModeGate routes the window mode');
  const section = readFileSync('components/controlPanelPipelineCanvasSection.tsx', 'utf8');
  ok(section.includes('ShapeGraphAssetsRow'), 'source: summary row mounted in the Pipeline Canvas section');
  const win = readFileSync('components/ShapeGraphAssetsWindow.tsx', 'utf8');
  ok(win.includes('registerShapeGraphAsset') && win.includes('diagnoseShapeGraphAssets'), 'source: window drives writer and diagnostics');
  ok(!win.includes('updateConfig'), 'source: window never writes config directly');
}

console.log(`shape-registry-a: ${pass} PASS / ${fail} FAIL`);
if (fail > 0) process.exit(1);
