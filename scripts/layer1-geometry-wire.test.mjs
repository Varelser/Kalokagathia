// GEOMETRY-REGION stage 2 — the consumption wiring: the
// emitter 'graph' source (bake supply) and the shape
// stack 'graph' source, both resolving through the
// stage-1 connection point.
import { build } from 'esbuild';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.gw-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gw-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { parseEmitterList, emitterRefSourceStands } from ${JSON.stringify(join(ROOT, 'lib/gpgpuEmitterList.ts'))};
export { buildEmitterSourceClouds } from ${JSON.stringify(join(ROOT, 'lib/gpgpuEmitterSource.ts'))};
export { resolveEmitterList } from ${JSON.stringify(join(ROOT, 'lib/gpgpuEmitterList.ts'))};
export { serializeShapeGraphAssets } from ${JSON.stringify(join(ROOT, 'lib/gpgpuShapeGraph.ts'))};
export { parseShapeStack, resolveShapeStack } from ${JSON.stringify(join(ROOT, 'lib/gpgpuShapeStack.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

// Fixtures: a straight curve asset and a shape asset
// sampling it at 5 points (arc-length samples at t = i/n:
// x = 0, 2, 4, 6, 8 — the stage-1 sampling law).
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
const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, toPort) => ({ id, from, to, kind: 'data', fromPort: 'shape', toPort });
const graphObj = {
  format: 'pipeline-graph-v1',
  nodes: [node('a', 'shape-from-curve', { asset: 'line', samples: 5 }), node('o', 'shape-output', { name: 'out' })],
  edges: [edge('e1', 'a', 'o', 'shape')],
};
const assets = M.serializeShapeGraphAssets([{ name: 'wire', graph: JSON.stringify(graphObj), outputNodeId: 'o' }]);

// Emitter 'graph' source.
{
  const listText = JSON.stringify([{ shape: 'sphere', srcKind: 'graph', srcRef: 'wire', weight: 1 }]);
  const parsed = M.parseEmitterList(listText);
  ok(parsed.length === 1 && parsed[0].srcKind === 'graph', "emitter parse accepts srcKind 'graph'");
  ok(M.emitterRefSourceStands({ gpgpuEmitters: listText }), 'the reference predicate stands for graph elements');
  const cfg = { gpgpuEmitters: listText };
  const resolution = M.resolveEmitterList(cfg);
  const { clouds, issues } = M.buildEmitterSourceClouds(cfg, resolution, {
    shapeGraphData: assets, curveData: curves,
  }, { count: 8, seed: 1, bounceRadius: 100, bitmap: { threshold: 0.5, depth: 0, invert: false }, bitmapWorldScale: 1 });
  ok(issues.length === 0 && !!clouds[0], 'graph element resolves to a cloud');
  ok(clouds[0][0] === 0 && Math.abs(clouds[0][4] - 2) < 1e-6 && Math.abs(clouds[0][8] - 4) < 1e-6, 'cloud points are the recipe points in order');
  ok(Math.abs(clouds[0][5 * 4] - 0) < 1e-6 && clouds[0][3] === 1, 'the cloud cycles back to the first point with w = 1');
  const missing = M.buildEmitterSourceClouds(
    { gpgpuEmitters: JSON.stringify([{ shape: 'sphere', srcKind: 'graph', srcRef: 'nope', weight: 1 }]) },
    M.resolveEmitterList({ gpgpuEmitters: JSON.stringify([{ shape: 'sphere', srcKind: 'graph', srcRef: 'nope', weight: 1 }]) }),
    { shapeGraphData: assets, curveData: curves },
    { count: 4, seed: 1, bounceRadius: 100, bitmap: { threshold: 0.5, depth: 0, invert: false }, bitmapWorldScale: 1 },
  );
  ok(missing.clouds[0] === null && missing.issues.length === 1, 'an unknown asset name falls back with an issue recorded');
}

// Shape stack 'graph' source.
{
  const stackText = JSON.stringify({ source: { kind: 'graph', graphName: 'wire' }, deform: [], distribution: [] });
  const spec = M.parseShapeStack(stackText);
  ok(!!spec && spec.source.kind === 'graph' && spec.source.graphName === 'wire', "stack parse accepts the 'graph' source");
  const pts = M.resolveShapeStack(stackText, { count: 7, shapeGraphAssets: assets, curveAssets: curves });
  ok(!!pts && pts.count === 7, 'stack graph source resolves');
  ok(pts.positions[0] === 0 && Math.abs(pts.positions[3] - 2) < 1e-6 && pts.positions[5 * 3] === 0, 'stack points cycle the recipe set');
  const noSupply = M.resolveShapeStack(stackText, { count: 4 });
  ok(noSupply === null, 'without the asset documents the graph source cannot resolve');
  const badName = M.resolveShapeStack(JSON.stringify({ source: { kind: 'graph', graphName: 'nope' }, deform: [], distribution: [] }), { count: 4, shapeGraphAssets: assets, curveAssets: curves });
  ok(badName === null, 'an unknown asset name does not resolve');
  const emptyName = M.parseShapeStack(JSON.stringify({ source: { kind: 'graph', graphName: '' }, deform: [], distribution: [] }));
  ok(emptyName === null, 'an empty graph name is rejected at parse');
}

console.log(`layer1-geometry-wire: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
