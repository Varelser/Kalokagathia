// Layer-1 test: freestyle edges — the three-class line
// set (silhouette / crease / border) extracted from a
// mesh as a pure function, sampled into the morph point
// cloud. The cube fixture pins the classification counts
// exactly; the cloud checks pin the normalisation and
// the deterministic arc-length sampling.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'freestyle-'));
const out = join(dir, 'bundle.mjs');
writeFileSync(join(dir, 'entry.ts'), `
export {
  FREESTYLE_REFERENCE_VIEWPOINT, FREESTYLE_SAMPLE_COUNT,
  resolveFreestyleEdgeOptions, extractFreestyleEdges,
  buildFreestylePointCloud, freestyleOptionsFromConfig, buildFreestylePointsOption,
} from '${ROOT}/lib/freestyleEdges';
export { buildGpgpuMorphTargetData, GPGPU_MORPH_TARGETS } from '${ROOT}/lib/gpgpuMorphTargets';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(dir, 'entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};

// ── Fixtures ───────────────────────────────────────────
// Cube, side 2, outward winding (12 triangles).
const CUBE_POS = new Float32Array([
  -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
  -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
]);
const CUBE_IDX = new Uint32Array([
  0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
  3, 6, 2, 3, 7, 6, 0, 7, 3, 0, 4, 7, 1, 2, 6, 1, 6, 5,
]);
const CUBE_OBJ = [
  'v -1 -1 -1', 'v 1 -1 -1', 'v 1 1 -1', 'v -1 1 -1',
  'v -1 -1 1', 'v 1 -1 1', 'v 1 1 1', 'v -1 1 1',
  'f 1 3 2', 'f 1 4 3', 'f 5 6 7', 'f 5 7 8', 'f 1 2 6', 'f 1 6 5',
  'f 4 7 3', 'f 4 8 7', 'f 1 8 4', 'f 1 5 8', 'f 2 3 7', 'f 2 7 6',
].join('\n');

// ── Extraction: the cube ───────────────────────────────
{
  const edges = M.extractFreestyleEdges(CUBE_POS, CUBE_IDX);
  ok(edges.length === 12,
    'the cube yields its 12 edges (the 6 face diagonals carry no class and are omitted)');
  ok(edges.every((e) => e.crease) && edges.every((e) => !e.border),
    'every cube edge is a crease at the default threshold and none is a border');
  ok(edges.filter((e) => e.silhouette).length === 6,
    'exactly 6 cube edges are silhouettes from the reference viewpoint');
  const steep = M.extractFreestyleEdges(CUBE_POS, CUBE_IDX, { creaseAngleDeg: 100 });
  ok(steep.every((e) => !e.crease) && steep.filter((e) => e.silhouette).length === 6,
    'a 100-degree threshold clears every crease (90-degree dihedrals) and keeps the silhouettes');
  const back = M.extractFreestyleEdges(CUBE_POS, CUBE_IDX, { viewpoint: [-2.4, -1.5, -2.4] });
  ok(back.filter((e) => e.silhouette).length === 6,
    'the opposite viewpoint also sees 6 silhouette edges');
}

// ── Extraction: border and the fold ────────────────────
{
  const quad = M.extractFreestyleEdges(
    new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    new Uint32Array([0, 1, 2, 0, 2, 3]),
  );
  ok(quad.length === 4 && quad.every((e) => e.border),
    'an open quad yields its 4 border edges (the coplanar diagonal is unclassified)');
  const foldPos = new Float32Array([0, 0, 0, 1, 0, 0, 0.5, 1, 0, 0.5, -0.9396926, -0.3420201]);
  const foldIdx = new Uint32Array([0, 1, 2, 0, 3, 1]);
  const shared = (edges) => edges.find((e) => e.a === 0 && e.b === 1);
  ok(shared(M.extractFreestyleEdges(foldPos, foldIdx, { creaseAngleDeg: 10 }))?.crease === true,
    'a 20-degree fold is a crease at a 10-degree threshold');
  const at35 = shared(M.extractFreestyleEdges(foldPos, foldIdx, { creaseAngleDeg: 35 }));
  ok(at35 === undefined || at35.crease === false,
    'a 20-degree fold is not a crease at a 35-degree threshold (the edge carries no class there)');
}

// ── The point cloud ────────────────────────────────────
{
  const cloud = M.buildFreestylePointCloud(CUBE_OBJ);
  ok(cloud !== null && cloud.length === M.FREESTYLE_SAMPLE_COUNT * 3 && M.FREESTYLE_SAMPLE_COUNT === 8192,
    'the cloud carries the OBJ sample count of points');
  const edgeCoord = 1 / Math.sqrt(3);
  let onEdges = true;
  let inSphere = true;
  for (let i = 0; i < cloud.length; i += 3) {
    const p = [cloud[i], cloud[i + 1], cloud[i + 2]];
    const atExtreme = p.filter((c) => Math.abs(Math.abs(c) - edgeCoord) < 1e-4).length;
    if (atExtreme < 2) onEdges = false;
    if (Math.hypot(p[0], p[1], p[2]) > 1 + 1e-4) inSphere = false;
  }
  ok(onEdges, 'every cloud point lies on a cube edge (two coordinates at the normalised extreme)');
  ok(inSphere, 'every cloud point lies inside the unit sphere');
  const again = M.buildFreestylePointCloud(CUBE_OBJ);
  ok(again !== null && again.length === cloud.length && again.every((v, i) => v === cloud[i]),
    'the cloud is deterministic (same source and options, same points)');
  ok(M.buildFreestylePointCloud('') === null
    && M.buildFreestylePointCloud(CUBE_OBJ, { silhouette: false, crease: false, border: false }) === null
    && M.buildFreestylePointCloud(CUBE_OBJ, { silhouette: false, crease: true, border: false, creaseAngleDeg: 100 }) === null,
  'an empty source, all classes off, or no edge of an included class yields no cloud');
}

// ── Options and config wiring ──────────────────────────
{
  const d = M.resolveFreestyleEdgeOptions({});
  ok(d.creaseAngleDeg === 35 && d.silhouette && d.crease && d.border
    && M.APP_STATE_DEFAULT_GPGPU.gpgpuFreestyleCreaseAngle === 35
    && M.APP_STATE_DEFAULT_GPGPU.gpgpuFreestyleSilhouette === true
    && M.APP_STATE_DEFAULT_GPGPU.gpgpuFreestyleCrease === true
    && M.APP_STATE_DEFAULT_GPGPU.gpgpuFreestyleBorder === true,
  'the defaults are a 35-degree threshold with all three classes on');
  ok(M.resolveFreestyleEdgeOptions({ creaseAngleDeg: 999 }).creaseAngleDeg === 180
    && M.resolveFreestyleEdgeOptions({ creaseAngleDeg: -5 }).creaseAngleDeg === 0,
  'the crease threshold clamps to [0, 180]');
  const base = {
    gpgpuMorphObjSource: CUBE_OBJ,
    gpgpuFreestyleCreaseAngle: 35,
    gpgpuFreestyleSilhouette: true,
    gpgpuFreestyleCrease: true,
    gpgpuFreestyleBorder: true,
  };
  ok(M.buildFreestylePointsOption({ ...base, gpgpuMorphTarget: 'gyroid' }) === null
    && M.buildFreestylePointsOption({ ...base, gpgpuMorphTarget: 'freestyle' }) !== null,
  'the bake option assembles only when the morph target is freestyle');
  ok(M.GPGPU_MORPH_TARGETS[M.GPGPU_MORPH_TARGETS.length - 1] === 'freestyle'
    && M.GPGPU_MORPH_TARGETS.includes('polygon'),
  'freestyle is appended at the end of the target list (existing indices unmoved)');
}

// ── The generator side ─────────────────────────────────
{
  const single = M.buildGpgpuMorphTargetData({
    texSize: 8, target: 'freestyle', worldScale: 1, jitter: 0, seed: 7,
    freestylePoints: new Float32Array([0.3, -0.4, 0.5]),
  });
  let allSame = single.length === 64 * 4;
  for (let i = 0; i < single.length; i += 4) {
    if (Math.abs(single[i] - 0.3) > 1e-6 || Math.abs(single[i + 1] + 0.4) > 1e-6 || Math.abs(single[i + 2] - 0.5) > 1e-6) allSame = false;
  }
  ok(allSame, 'a one-point cloud places every particle on that point');
  const fallback = M.buildGpgpuMorphTargetData({
    texSize: 8, target: 'freestyle', worldScale: 1, jitter: 0, seed: 7,
  });
  let shell = true;
  for (let i = 0; i < fallback.length; i += 4) {
    if (Math.abs(Math.hypot(fallback[i], fallback[i + 1], fallback[i + 2]) - 0.9) > 1e-5) shell = false;
  }
  ok(shell, 'with no cloud the freestyle target falls back to the radius-0.9 shell');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
