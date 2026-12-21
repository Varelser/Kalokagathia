// xp627-trail-wiring.test.mjs — U1-6 (XP §6-27 trail
// wiring): the screen-side supply of the held state cache
// to the two shape-graph consumers. The shape-trail node
// (XP627-TRAIL) only has a value while a cache reaches
// resolveGraphShapePoints; before this unit neither caller
// passed one, so on the product screen a graph containing
// shape-trail could never resolve. These tests pin the
// wiring at both supply channels:
//   (1) the shape stack: ShapeStackSupply.trailCache rides
//       resolveShapeStackPoints into the graph source, and
//       buildStackEmissionCloud reads the held store
//       (lib/gpgpuInitialState.ts) the way it already reads
//       the session font (lib/textExtrude.ts);
//   (2) the emitter list: EmitterSourceAssets.trailCache
//       rides buildEmitterSourceClouds into the graph
//       source sampler.
// Without a cache both paths keep the pre-wiring behaviour
// (the graph source cannot resolve — no fabricated points).
// Run from the project root.
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';

const entry = 'scripts/.xp627-wiring-entry.ts';
writeFileSync(entry, `
export { parseShapeStack, resolveShapeStackPoints } from '${process.cwd()}/lib/gpgpuShapeStack';
export { buildStackEmissionCloud } from '${process.cwd()}/lib/gpgpuEmissionSource';
export { buildEmitterSourceClouds } from '${process.cwd()}/lib/gpgpuEmitterSource';
export { serializeEmitterList, resolveEmitterList } from '${process.cwd()}/lib/gpgpuEmitterList';
export { serializeShapeGraphAssets, resolveGraphShapePoints } from '${process.cwd()}/lib/gpgpuShapeGraph';
export { assembleStateCache } from '${process.cwd()}/lib/gpgpuStateCache';
export { getHeldStateCache, setHeldStateCache, clearHeldStateCache } from '${process.cwd()}/lib/gpgpuInitialState';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: 'scripts/.xp627-wiring-bundle.mjs' });
const M = await import('./.xp627-wiring-bundle.mjs');

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass += 1; } else { fail += 1; console.log('FAIL:', label); } };

// --- fixture cache: texSize 2 (4 particles), 3 frames;
// particle i moves along +x by frame; particle 3 rests ---
// (the same deterministic cache as shape-trail627.test.mjs)
const TEX = 2, COUNT = 4;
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

// --- the graph asset: shape-trail -> shape-output ---
const node = (id, kind, params) => ({ id, kind, label: id, enabled: true, params });
const edge = (id, from, to, toPort) => ({ id, from, to, kind: 'data', fromPort: 'shape', toPort });
const g = {
  format: 'pipeline-graph-v1',
  nodes: [node('t', 'shape-trail', { radius: 1, sides: 4 }), node('o', 'shape-output', { name: 'trails' })],
  edges: [edge('e1', 't', 'o', 'shape')],
};
const assets = M.serializeShapeGraphAssets([{ name: 'trailAsset', graph: JSON.stringify(g), outputNodeId: 'o' }]);
const trailSet = M.resolveGraphShapePoints('trailAsset', assets, null, cache);
ok(!!trailSet && trailSet.positions.length === 36 * 3, 'fixture: the trail asset resolves with a cache (36 vertices)');
ok(M.resolveGraphShapePoints('trailAsset', assets, null) === null, 'fixture: the trail asset does not resolve without a cache');

// --- (1a) the stack supply channel ---
const spec = M.parseShapeStack(JSON.stringify({ source: { kind: 'graph', graphName: 'trailAsset' }, deform: [], distribution: [] }));
ok(!!spec, 'graph-source stack spec parses');
const stackCold = M.resolveShapeStackPoints(spec, { count: 8, seed: 0, shapeGraphAssets: assets, curveAssets: null });
ok(stackCold === null, 'stack graph source without a supplied cache cannot resolve (pre-wiring behaviour)');
const stackWarm = M.resolveShapeStackPoints(spec, { count: 40, seed: 0, shapeGraphAssets: assets, curveAssets: null, trailCache: cache });
ok(!!stackWarm && stackWarm.positions.length === 40 * 3, 'stack graph source with a supplied cache resolves and cycles to the count');
ok(!!stackWarm && !!trailSet &&
  stackWarm.positions[0] === trailSet.positions[0] &&
  stackWarm.positions[36 * 3] === trailSet.positions[0] &&
  stackWarm.positions[36 * 3 + 1] === trailSet.positions[1],
  'stack points cycle the trail set (point 36 is point 0 again)');

// --- (1b) buildStackEmissionCloud reads the held store ---
const stackCfg = {
  gpgpuShapeStack: JSON.stringify({ source: { kind: 'graph', graphName: 'trailAsset' }, deform: [], distribution: [] }),
  gpgpuSeed: 0, gpgpuShapeGraphAssets: assets, gpgpuCurveAssets: '', gpgpuMorphScale: 1, gpgpuBounceRadius: 1,
};
M.clearHeldStateCache();
const cold = M.buildStackEmissionCloud(stackCfg, 8);
ok(cold.cloud === null, 'no held cache: the stack cloud stays unbuilt');
M.setHeldStateCache(cache, 'xp627-wiring-fixture');
ok(M.getHeldStateCache()?.cache === cache, 'held store holds the fixture cache');
const warm = M.buildStackEmissionCloud(stackCfg, 8);
ok(!!warm.cloud && warm.cloud.length === 8 * 4, 'held cache: the stack cloud builds');
ok(!!warm.cloud && !!trailSet &&
  warm.cloud[0] === trailSet.positions[0] && warm.cloud[1] === trailSet.positions[1] &&
  warm.cloud[2] === trailSet.positions[2] && warm.cloud[3] === 1,
  'stack cloud starts at the trail set first vertex (w = 1)');
M.clearHeldStateCache();
ok(M.buildStackEmissionCloud(stackCfg, 8).cloud === null, 'held cache cleared: the stack cloud is unbuilt again');

// --- (2) the emitter assets channel ---
const EL = (over) => ({
  shape: 'sphere', respawnShape: 'auto', pos: [0, 0, 0], rot: [0, 0, 0], scale: 1,
  velMode: 'cube', velDir: [0, 1, 0], velSpeed: 2, velSpread: 0.5,
  weight: 1, lightUnit: 1, weightFromLight: false, ...over,
});
const emitCfg = { ...M.APP_STATE_DEFAULT_GPGPU, gpgpuEmitters: M.serializeEmitterList([EL({ srcKind: 'graph', srcRef: 'trailAsset' })]) };
const OPTS = { count: 16, seed: 7, bounceRadius: 10, bitmap: { threshold: 0.45, depth: 0.65, invert: false }, bitmapWorldScale: 4.8 };
const rCold = M.buildEmitterSourceClouds(emitCfg, M.resolveEmitterList(emitCfg), { shapeGraphData: assets, curveData: null }, OPTS);
ok(rCold.clouds[0] === null && rCold.issues.length === 1, 'emitter graph source without a supplied cache fails with an issue (pre-wiring behaviour)');
const rWarm = M.buildEmitterSourceClouds(emitCfg, M.resolveEmitterList(emitCfg), { shapeGraphData: assets, curveData: null, trailCache: cache }, OPTS);
ok(rWarm.clouds[0] !== null && rWarm.issues.length === 0, 'emitter graph source with a supplied cache samples a cloud');
ok(!!rWarm.clouds[0] && !!trailSet && rWarm.clouds[0].length === 16 * 4 &&
  rWarm.clouds[0][0] === trailSet.positions[0] && rWarm.clouds[0][3] === 1,
  'emitter cloud cycles the trail set (w = 1)');
const rWarm2 = M.buildEmitterSourceClouds(emitCfg, M.resolveEmitterList(emitCfg), { shapeGraphData: assets, curveData: null, trailCache: cache }, OPTS);
ok(!!rWarm.clouds[0] && !!rWarm2.clouds[0] &&
  Buffer.from(rWarm.clouds[0].buffer).equals(Buffer.from(rWarm2.clouds[0].buffer)),
  'emitter sampling with a supplied cache is deterministic (byte-identical)');

console.log(`xp627-trail-wiring: PASS ${pass} / FAIL ${fail}`);
if (fail > 0) process.exit(1);
