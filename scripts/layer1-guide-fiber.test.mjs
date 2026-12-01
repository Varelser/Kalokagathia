// Layer-1 test: fiber guide generation (FIBER-GUIDE) —
// guide preparation (scaling, degenerate drop), arc
// resampling, and the generation itself: roots picked
// with the parametric path's discipline (same roots for
// the same seed + count), guide shape inheritance with
// length rescale, distance-weighted blending, the
// nearest fallback at radius 0, and the empty case.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'fiber-guide-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.fiber-guide-entry.ts'), `
export { prepareGuideCurves, resampleGuideOffsets, buildGuideFiberStrands } from '${process.cwd()}/lib/guideFiber';
export { buildMorphFiberStrands } from '${process.cwd()}/lib/morphFiber';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.fiber-guide-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b) => Math.abs(a - b) < 1e-6;

// Root cloud: 8 points on the XZ plane.
const points = new Float32Array([
  0, 0, 0, 0.3, 0, 0, 0.6, 0, 0, 0.9, 0, 0,
  0, 0, 0.3, 0.3, 0, 0.3, 0.6, 0, 0.3, 0.9, 0, 0.3,
]);
const normals = new Float32Array(8 * 3);
for (let i = 0; i < 8; i++) normals[i * 3 + 1] = 1;

// ── Preparation ────────────────────────────────────────
const upPath = { points: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 2, z: 0 }] };
const guides = M.prepareGuideCurves([upPath], 1);
ok(guides.length === 1 && guides[0].length === 2, 'guide prepares with arc length 2');
ok(guides[0].root.join(',') === '0,0,0', 'guide root is its first point');
const scaled = M.prepareGuideCurves([upPath], 2.5);
ok(scaled[0].length === 5, 'path space scales by the cloud radius');
ok(M.prepareGuideCurves([{ points: [{ x: 0, y: 0, z: 0 }] }], 1).length === 0, 'single-point path drops');
ok(M.prepareGuideCurves([{ points: [{ x: 1, y: 1, z: 1 }, { x: 1, y: 1, z: 1 }] }], 1).length === 0, 'zero-length guide drops');

// ── Resampling ─────────────────────────────────────────
const offsets = M.resampleGuideOffsets(guides[0], 4);
ok(offsets.length === 15, 'resample emits segments+1 offsets');
ok(near(offsets[0], 0) && near(offsets[1], 0) && near(offsets[2], 0), 'first offset is the root itself');
ok(near(offsets[2 * 3 + 1], 1), 'mid offset is halfway up the straight guide');
ok(near(offsets[4 * 3 + 1], 2), 'last offset is the guide tip');

// ── Generation: one guide, length rescale ──────────────
const result = M.buildGuideFiberStrands(points, 8, guides, {
  count: 4, length: 1, seed: 7, radius: 10,
});
ok(result.strandCount === 4 && result.segmentCount === 16, 'strand and segment counts');
{
  // Every strand: root on the cloud, tip = root + (0,1,0)
  // (the guide's (0,2,0) shape rescaled to length 1).
  let allOk = true;
  for (let s = 0; s < 4; s++) {
    const base = s * 4 * 6;
    const tipBase = base + 3 * 6;
    const rx = result.positions[base];
    const ry = result.positions[base + 1];
    const rz = result.positions[base + 2];
    const onCloud = [...Array(8).keys()].some((i) =>
      near(rx, points[i * 3]) && near(ry, points[i * 3 + 1]) && near(rz, points[i * 3 + 2]));
    if (!onCloud) allOk = false;
    if (!near(result.positions[tipBase + 3] - rx, 0)) allOk = false;
    if (!near(result.positions[tipBase + 4] - ry, 1)) allOk = false;
    if (!near(result.positions[tipBase + 5] - rz, 0)) allOk = false;
  }
  ok(allOk, 'every strand roots on the cloud and inherits the guide shape at the key length');
}
// Root picks match the parametric path for the same seed.
{
  const para = M.buildMorphFiberStrands(points, normals, 8, {
    count: 4, length: 1, curl: 0, seed: 7,
  });
  let same = para.strandCount === result.strandCount;
  for (let s = 0; s < 4 && same; s++) {
    const a = s * 4 * 6;
    for (let k = 0; k < 3; k++) {
      if (!near(para.positions[a + k], result.positions[a + k])) same = false;
    }
  }
  ok(same, 'guide mode picks the same roots as the parametric path');
}

// ── Blending + nearest fallback ────────────────────────
const xPath = { points: [{ x: 0.4, y: 0, z: 0 }, { x: 1.4, y: 0, z: 0 }, { x: 2.4, y: 0, z: 0 }] };
const twoGuides = M.prepareGuideCurves([upPath, xPath], 1);
{
  // Roots restricted to the single point at the up
  // guide's root: blend of up (w 1) and +X (w 0.6).
  const single = new Float32Array([0, 0, 0]);
  const blended = M.buildGuideFiberStrands(single, 1, twoGuides, {
    count: 1, length: 1, seed: 3, radius: 1,
  });
  const tipX = blended.positions[3 * 6 + 3];
  const tipY = blended.positions[3 * 6 + 4];
  ok(tipX > 0.2 && tipY > 0.2 && tipY > tipX, 'in-radius guides blend by distance weight (up dominates)');
  const nearestOnly = M.buildGuideFiberStrands(single, 1, twoGuides, {
    count: 1, length: 1, seed: 3, radius: 0,
  });
  ok(near(nearestOnly.positions[3 * 6 + 3], 0) && near(nearestOnly.positions[3 * 6 + 4], 1),
    'radius 0 uses the nearest guide only');
}

// ── Empty + determinism ────────────────────────────────
ok(M.buildGuideFiberStrands(points, 8, [], { count: 4, length: 1, seed: 7, radius: 1 }).strandCount === 0,
  'no guides, no strands');
{
  const a = M.buildGuideFiberStrands(points, 8, guides, { count: 4, length: 1, seed: 7, radius: 10 });
  const b = M.buildGuideFiberStrands(points, 8, guides, { count: 4, length: 1, seed: 7, radius: 10 });
  ok(a.positions.every((v, i) => v === b.positions[i]), 'generation is deterministic');
}

// ── Wiring pins + defaults ─────────────────────────────
const overlay = readFileSync(join(process.cwd(), 'components/sceneGpgpuMorphFibers.tsx'), 'utf8');
ok(overlay.includes("config.gpgpuMorphFiberSource === 'guide'"), 'overlay branches on the source key');
ok(overlay.includes('buildGuideFiberStrands('), 'overlay calls the guide generator');
ok(overlay.includes('curveAssetPaths('), 'overlay reads the curve assets as guides');
ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuMorphFiberSource === 'parametric', 'source defaults to parametric');
ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuMorphFiberGuideRadius === 0.5, 'guide radius defaults to 0.5');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
