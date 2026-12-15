// G2 (equivalent-digestion group 2, lattice) — integration
// test for the GS-10 equivalent composition "implicit-surface
// (gyroid etc.) morph + CSG" as ONE pipeline. The primitives
// were each tested separately (phase17 CSG chain/wiring; morph
// noise supply and WP8 shape assignment), but nothing verified
// the chain the Showcase composition actually relies on:
//
//   CSG boolean -> OBJ text hand-off -> surface sampling
//   -> morph target placement ('obj'), and morph -> morph
//   composition (a gyroid cloud fed back as a placement cloud)
//
// Cases:
// (a) CSG union of two offset spheres passes the watertight
//     gate (c) and its volume sits between one sphere and two
//     (and near the analytic union volume)
// (b) the result crosses the OBJ text hand-off and samples
//     into a normalised point cloud (max radius <= 1)
// (c) morph 'obj' placement from that cloud: every placed
//     point IS a cloud point (jitter 0) — geometry -> sampling
//     -> morph is lossless at the placement step
// (d) morph composition: a gyroid target cloud fed as the
//     'obj' placement cloud reproduces only gyroid points
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import Module from 'manifold-3d';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'g2pipe-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { buildCsgOperand, runCsgBoolean, manifoldToResultData } from './lib/csgPrimitive.ts';
      export { meshVolume, buildIndexedObjText } from './lib/csgCore.ts';
      export { sampleObjPointCloudWithNormals } from './lib/objMorph.ts';
      export { buildGpgpuMorphTargetData } from './lib/gpgpuMorphTargets.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { buildCsgOperand, runCsgBoolean, manifoldToResultData, meshVolume, buildIndexedObjText, sampleObjPointCloudWithNormals, buildGpgpuMorphTargetData } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const wasm = await Module();
wasm.setup();
const prim = (kind, offset, size = 2, segments = 32) => ({ type: 'primitive', spec: { kind, size, segments, offset } });
const run = (a, b, op) => manifoldToResultData(runCsgBoolean(buildCsgOperand(wasm, a), buildCsgOperand(wasm, b), op));

// ---- (a) CSG union with gate + volume sanity
const one = run(prim('sphere', [0, 0, 0]), prim('sphere', [0, 0, 0]), 'union');
const uni = run(prim('sphere', [0, 0, 0]), prim('sphere', [0.5, 0, 0]), 'union');
check('union passes watertight gate (c)', uni.gate.ok, uni.gate.reason);
const vOne = meshVolume(one.positions, one.indices);
const vUni = meshVolume(uni.positions, uni.indices);
// analytic union of two unit spheres at distance 0.5:
// 2 * (4/3)pi - pi (4 + d) (2 - d)^2 / 12, d = 0.5
const vAnalytic = 2 * (4 / 3) * Math.PI - (Math.PI * 4.5 * 2.25) / 12;
check('union volume between one sphere and two', vUni > vOne && vUni < 2 * vOne, `${vOne} ${vUni}`);
check('union volume near analytic (within 6%)', Math.abs(vUni - vAnalytic) / vAnalytic < 0.06, `${vUni} vs ${vAnalytic}`);

// ---- (b) OBJ text hand-off -> normalised sampling
const objText = buildIndexedObjText(uni.positions, uni.indices);
const sampled = sampleObjPointCloudWithNormals(objText, 'surface', 512);
check('sampling returns a cloud', sampled !== null);
let maxR = 0, finite = true, maxNormalErr = 0;
for (let i = 0; i < sampled.points.length; i += 3) {
  const x = sampled.points[i], y = sampled.points[i + 1], z = sampled.points[i + 2];
  if (!Number.isFinite(x + y + z)) finite = false;
  maxR = Math.max(maxR, Math.hypot(x, y, z));
  const nl = Math.hypot(sampled.normals[i], sampled.normals[i + 1], sampled.normals[i + 2]);
  maxNormalErr = Math.max(maxNormalErr, Math.abs(nl - 1));
}
check('sampled points finite', finite);
check('sampled cloud normalised (max radius <= 1)', maxR <= 1.0001, String(maxR));
check('sampled normals are unit length', maxNormalErr < 1e-3, String(maxNormalErr));

// ---- (c) morph 'obj' placement from the CSG cloud is lossless
const key = (x, y, z) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
const matchAll = (data, cloud) => {
  const keys = new Set();
  for (let i = 0; i < cloud.length; i += 3) keys.add(key(cloud[i], cloud[i + 1], cloud[i + 2]));
  let matched = 0, total = 0, fin = true;
  for (let i = 0; i < data.length; i += 4) {
    total++;
    if (!Number.isFinite(data[i] + data[i + 1] + data[i + 2])) fin = false;
    if (keys.has(key(data[i], data[i + 1], data[i + 2]))) matched++;
  }
  return { matched, total, fin };
};
const morph = buildGpgpuMorphTargetData({ texSize: 16, target: 'obj', objPoints: sampled.points, objNormals: sampled.normals, worldScale: 1, jitter: 0, seed: 3 });
const m1 = matchAll(morph, sampled.points);
check('morph(obj) output finite', m1.fin);
check('morph(obj) places only CSG-cloud points (256/256)', m1.matched === m1.total && m1.total === 256, `${m1.matched}/${m1.total}`);

// ---- (d) morph composition: gyroid cloud -> 'obj' placement
const gyr = buildGpgpuMorphTargetData({ texSize: 16, target: 'gyroid', worldScale: 1, jitter: 0, seed: 7 });
const gyrPts = new Float32Array(16 * 16 * 3);
for (let i = 0, j = 0; i < gyr.length; i += 4, j += 3) { gyrPts[j] = gyr[i]; gyrPts[j + 1] = gyr[i + 1]; gyrPts[j + 2] = gyr[i + 2]; }
const morph2 = buildGpgpuMorphTargetData({ texSize: 16, target: 'obj', objPoints: gyrPts, worldScale: 1, jitter: 0, seed: 3 });
const m2 = matchAll(morph2, gyrPts);
check('morph from gyroid cloud places only gyroid points (256/256)', m2.matched === m2.total && m2.total === 256, `${m2.matched}/${m2.total}`);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
