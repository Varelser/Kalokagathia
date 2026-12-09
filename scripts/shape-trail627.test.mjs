// shape-trail627.test.mjs — XP §6-27 trail connection: the
// shape graph gains a shape-trail node that sweeps trail
// tubes along a supplied state cache's per-particle
// trajectories (lib/stateCacheTrailGeometry.ts) and yields
// the tubes' vertices as a Shape point set, so trails become
// shape assets (display / CSG / bake targets) instead of
// export-only documents. Run from the project root.
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';

const entry = 'scripts/.trail627-entry.ts';
writeFileSync(entry, `
export { pipelineNodeDefinition, validatePipelineGraph } from '${process.cwd()}/lib/pipelineGraph';
export { evaluateShapeGraph, resolveGraphShapePoints, serializeShapeGraphAssets } from '${process.cwd()}/lib/gpgpuShapeGraph';
export { assembleStateCache } from '${process.cwd()}/lib/gpgpuStateCache';
export { buildTubeFromTrajectory, extractTrajectory } from '${process.cwd()}/lib/stateCacheTrailGeometry';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: 'scripts/.trail627-bundle.mjs' });
const M = await import('./.trail627-bundle.mjs');

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass += 1; } else { fail += 1; console.log('FAIL:', label); } };

// --- the node is registered ---
const def = M.pipelineNodeDefinition('shape-trail');
ok(def !== null && def.category === 'shape', 'shape-trail registered in the shape category');
ok(def && def.inputs.length === 0 && def.outputs.length === 1 && def.outputs[0].type === 'Shape',
  'shape-trail takes no inputs and outputs a Shape');

// --- fixture cache: texSize 2 (4 particles), 3 frames;
// particle i moves along +x by frame; particle 3 rests ---
const TEX = 2, COUNT = 4, FRAMES = 3;
const frameInput = (f) => {
  const positions = new Float32Array(COUNT * 4);
  const velocities = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    if (i === 3) { positions[i * 4] = 7; positions[i * 4 + 1] = 7; positions[i * 4 + 2] = 7; }
    else { positions[i * 4] = f * 10; positions[i * 4 + 1] = i * 3; positions[i * 4 + 2] = -f; }
  }
  return { positions, velocities };
};
const assembled = M.assembleStateCache({ fps: 30, texSize: TEX, frames: [frameInput(0), frameInput(1), frameInput(2)] });
ok(assembled.ok, 'fixture cache assembles');
const cache = assembled.cache;

// --- the graph: shape-trail -> shape-output ---
const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, toPort) => ({ id, from, to, kind: 'data', fromPort: 'shape', toPort });
const graph = (nodes, edges) => ({ format: 'pipeline-graph-v1', nodes, edges });
const g = graph(
  [node('t', 'shape-trail', { radius: 1, sides: 4 }), node('o', 'shape-output', { name: 'trails' })],
  [edge('e1', 't', 'o', 'shape')],
);
const validation = M.validatePipelineGraph(g);
ok(validation.ok === true, 'a graph with shape-trail validates');

// --- without a cache the node has no value ---
{
  const ev = M.evaluateShapeGraph(validation.graph, null);
  ok(!ev.nodeValues.has('t'), 'no cache supplied: shape-trail has no value');
  ok(ev.outputs.size === 0, 'no cache supplied: no outputs');
}

// --- with a cache: tubes for the 3 moving particles ---
{
  const ev = M.evaluateShapeGraph(validation.graph, null, cache);
  const set = ev.nodeValues.get('t');
  ok(!!set, 'cache supplied: shape-trail has a value');
  // Each moving particle: 3 stations x 4 sides = 12 vertices.
  // The resting particle collapses to none. 3 x 12 = 36.
  ok(set && set.positions.length === 36 * 3, `merged point set holds 36 vertices (got ${set ? set.positions.length / 3 : 'none'})`);
  ok(set && set.normals === null, 'trail point set carries no normals (same as shape-sweep)');
  ok(ev.outputs.get('trails') === set, 'shape-output registers the trail set under its name');
}

// --- the geometry is the trail module's own tube builder ---
{
  const ev = M.evaluateShapeGraph(validation.graph, null, cache);
  const set = ev.nodeValues.get('t');
  const traj0 = M.extractTrajectory(cache, 0);
  const { mesh } = M.buildTubeFromTrajectory(traj0, FRAMES, 1, 4);
  let same = !!set && mesh.vertices.length > 0;
  if (same) {
    for (let i = 0; i < mesh.vertices.length; i++) {
      if (set.positions[i] !== mesh.vertices[i]) { same = false; break; }
    }
  }
  ok(same, 'first particle segment is byte-identical to buildTubeFromTrajectory output');
}

// --- over the particle cap the node has no value (no silent subset) ---
{
  const g2 = graph(
    [node('t', 'shape-trail', { radius: 1, sides: 4, maxParticles: 2 }), node('o', 'shape-output', { name: 'trails' })],
    [edge('e1', 't', 'o', 'shape')],
  );
  const ev = M.evaluateShapeGraph(M.validatePipelineGraph(g2).graph, null, cache);
  ok(!ev.nodeValues.has('t'), 'cache count over maxParticles: shape-trail has no value');
}

// --- maxFrames windows the trajectories ---
{
  const g3 = graph(
    [node('t', 'shape-trail', { radius: 1, sides: 4, maxFrames: 2 }), node('o', 'shape-output', { name: 'trails' })],
    [edge('e1', 't', 'o', 'shape')],
  );
  const ev = M.evaluateShapeGraph(M.validatePipelineGraph(g3).graph, null, cache);
  const set = ev.nodeValues.get('t');
  ok(set && set.positions.length === 3 * (2 * 4) * 3, 'maxFrames=2: 2 stations per tube');
}

// --- resolveGraphShapePoints passes the cache through ---
{
  const assets = M.serializeShapeGraphAssets([{ name: 'trailAsset', graph: JSON.stringify(g), outputNodeId: 'o' }]);
  const withCache = M.resolveGraphShapePoints('trailAsset', assets, null, cache);
  ok(!!withCache && withCache.positions.length === 36 * 3, 'resolveGraphShapePoints with cache resolves the trail asset');
  const without = M.resolveGraphShapePoints('trailAsset', assets, null);
  ok(without === null, 'resolveGraphShapePoints without cache resolves to null');
}

console.log(`shape-trail627: PASS ${pass} / FAIL ${fail}`);
if (fail > 0) process.exit(1);
