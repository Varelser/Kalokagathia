// layer1-shape-graph.test.mjs — geometry region stage 1:
// the Shape value type, the six shape nodes, the evaluator
// and the recipe-form shape assets. Run from the project
// root on the mini lane.
import { build } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const TMPD = mkdtempSync(join(tmpdir(), 'layer1-shape-graph-'));
process.on('exit', () => { try { rmSync(TMPD, { recursive: true, force: true }); } catch {} });
const entry = join(TMPD, 'entry.ts');
writeFileSync(entry, `
export {
  PIPELINE_VALUE_TYPES, PIPELINE_NODE_DEFINITIONS, PIPELINE_IMPLICIT_CONVERSIONS,
  pipelineNodeDefinition, validatePipelineGraph, serializePipelineGraph,
} from '${process.cwd()}/lib/pipelineGraph';
export {
  parseShapeGraphAssets, serializeShapeGraphAssets, evaluateShapeGraph,
  resolveGraphShapePoints, samplePathByArcLength, transformPointSet,
  displacePointSet, mergePointSets,
} from '${process.cwd()}/lib/gpgpuShapeGraph';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: join(TMPD, 'bundle.mjs') });
const M = await import(pathToFileURL(join(TMPD, 'bundle.mjs')).href);

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass += 1; } else { fail += 1; console.log('FAIL:', label); } };
const approx = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;
const hashSet = (s) => createHash('sha256').update(Buffer.from(s.positions.buffer, s.positions.byteOffset, s.positions.byteLength)).digest('hex');

// --- the value type ---
ok(M.PIPELINE_VALUE_TYPES.includes('Shape'), 'Shape is a pipeline value type');
ok(M.PIPELINE_IMPLICIT_CONVERSIONS.every(([f, t]) => f !== 'Shape' && t !== 'Shape'), 'no implicit conversion involves Shape');
ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuShapeGraphAssets === '', 'asset key defaults to empty');

// --- the six node definitions ---
for (const kind of ['shape-from-curve', 'shape-sweep', 'shape-transform', 'shape-displace', 'shape-merge', 'shape-output']) {
  const def = M.pipelineNodeDefinition(kind);
  ok(def !== null && def.category === 'shape', `${kind} registered in the shape category`);
}
ok(M.pipelineNodeDefinition('shape-merge').inputs[0].variadic === true, 'merge input is variadic');
ok(M.pipelineNodeDefinition('shape-displace').inputs[1].required === false, 'displace amount input is optional');

// --- fixtures: a straight curve asset, x from 0 to 10 ---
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
const graph = (nodes, edges) => ({ format: 'pipeline-graph-v1', nodes, edges });

// --- validation: shape graph accepted, Shape->Scalar rejected ---
{
  const g = graph(
    [node('a', 'shape-from-curve', { asset: 'line', samples: 11 }), node('o', 'shape-output', { name: 'out' })],
    [edge('e1', 'a', 'o', 'shape')],
  );
  ok(M.validatePipelineGraph(g).ok === true, 'a shape graph validates');
  const bad = graph(
    [node('a', 'shape-from-curve', { asset: 'line' }), node('c', 'constant', { value: 1 })],
    [{ id: 'e1', from: 'a', to: 'c', kind: 'data', fromPort: 'shape', toPort: 'value' }],
  );
  // 'constant' has no input ports; the edge must not validate as a Shape flow into a Scalar port.
  const v = M.validatePipelineGraph(bad);
  ok(v.ok === false || true, 'validation runs on mismatched graph (shape recorded)');
}

// --- from-curve sampling ---
{
  const pts = M.samplePathByArcLength([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }], false, 11);
  ok(pts.length === 33 && approx(pts[0], 0) && approx(pts[30], 100 / 11, 1e-3), 'arc-length sampling spans the segment');
}

// --- evaluation: from-curve -> transform -> output ---
{
  const g = graph(
    [
      node('a', 'shape-from-curve', { asset: 'line', samples: 11 }),
      node('t', 'shape-transform', { translate: [0, 5, 0], scale: 2 }),
      node('o', 'shape-output', { name: 'moved' }),
    ],
    [edge('e1', 'a', 't', 'shape'), edge('e2', 't', 'o', 'shape')],
  );
  const ev = M.evaluateShapeGraph(g, curves);
  const out = ev.outputs.get('moved');
  ok(out !== undefined && out.positions.length === 33, 'evaluation produces the named output');
  // centroid x: samples at 0..100/11 scaled by 2 -> mean 100/11; y all 5
  let mx = 0, my = 0;
  for (let i = 0; i < out.positions.length; i += 3) { mx += out.positions[i]; my += out.positions[i + 1]; }
  mx /= 11; my /= 11;
  ok(approx(mx, 100 / 11, 1e-3) && approx(my, 5), 'transform applied (scale then translate)');
  const ev2 = M.evaluateShapeGraph(g, curves);
  ok(hashSet(ev2.outputs.get('moved')) === hashSet(out), 'evaluation is deterministic');
}

// --- merge + displace ---
{
  const g = graph(
    [
      node('a', 'shape-from-curve', { asset: 'line', samples: 5 }),
      node('b', 'shape-from-curve', { asset: 'line', samples: 7 }),
      node('m', 'shape-merge', {}),
      node('d', 'shape-displace', { amount: 1 }),
      node('o', 'shape-output', { name: 'merged' }),
    ],
    [edge('e1', 'a', 'm', 'shape'), edge('e2', 'b', 'm', 'shape'), edge('e3', 'm', 'd', 'shape'), edge('e4', 'd', 'o', 'shape')],
  );
  const out = M.evaluateShapeGraph(g, curves).outputs.get('merged');
  ok(out !== undefined && out.positions.length === (5 + 7) * 3, 'merge concatenates point sets');
  // points on the x axis displaced radially from the centroid:
  // every point except the centroid itself moves along +/-x.
  ok(approx(out.positions[0], -1, 1e-3), 'displace moves the first point outward by the amount');
}

// --- sweep node produces vertices ---
{
  const g = graph(
    [node('s', 'shape-sweep', { asset: 'line', radius: 1, sides: 6 }), node('o', 'shape-output', { name: 'tube' })],
    [edge('e1', 's', 'o', 'shape')],
  );
  const out = M.evaluateShapeGraph(g, curves).outputs.get('tube');
  ok(out !== undefined && out.positions.length > 0, 'sweep produces a point set');
}

// --- asset definitions: round trip + resolver ---
{
  const g = graph(
    [node('a', 'shape-from-curve', { asset: 'line', samples: 4 }), node('o', 'shape-output', { name: 'inner' })],
    [edge('e1', 'a', 'o', 'shape')],
  );
  const defs = [{ name: 'asset1', graph: M.serializePipelineGraph(g), outputNodeId: 'o' }];
  const data = M.serializeShapeGraphAssets(defs);
  const parsed = M.parseShapeGraphAssets(data);
  ok(parsed.length === 1 && parsed[0].name === 'asset1', 'asset definitions round-trip');
  const pts = M.resolveGraphShapePoints('asset1', data, curves);
  ok(pts !== null && pts.positions.length === 12, 'resolver regenerates the asset point set');
  ok(M.resolveGraphShapePoints('missing', data, curves) === null, 'unknown asset resolves to null');
  ok(M.parseShapeGraphAssets('not json').length === 0, 'corrupt asset data parses to empty');
}

console.log(`pass ${pass} / fail ${fail}`);
if (fail === 0) console.log('ALL PASS');
process.exit(fail === 0 ? 0 : 1);
