// Layer-1 test: path sweep generator (PATH-SWEEP) —
// ring geometry on a known path (counts, radius, frame
// perpendicularity), the width profile's effect, closed
// paths, degenerate inputs, and the asset-level build
// (curve assets -> merged OBJ text that the mesh parser
// accepts back).
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'path-sweep-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.path-sweep-entry.ts'), `
export { buildSweepMesh, buildSweepObjFromCurveAssets, clampSweepRadius } from '${process.cwd()}/lib/pathSweep';
export { serializeCurveAsset } from '${process.cwd()}/lib/gpgpuCurveAssets';
export { parseCsgMeshText } from '${process.cwd()}/lib/csgMeshOperand';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.path-sweep-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps = 1e-5) => Math.abs(a - b) < eps;

// ── Straight path ──────────────────────────────────────
{
  const pts = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }];
  const mesh = M.buildSweepMesh(pts, { radius: 0.5, sides: 4 });
  ok(!!mesh && mesh.vertexCount === 12 && mesh.triangleCount === 16,
    'counts: rings x sides vertices, (rings-1) x sides x 2 triangles');
  let ringOk = true;
  for (let v = 0; v < 4; v++) {
    const x = mesh.positions[v * 3];
    const y = mesh.positions[v * 3 + 1];
    const z = mesh.positions[v * 3 + 2];
    if (!near(x, 0)) ringOk = false; // ring plane perpendicular to the path
    if (!near(Math.hypot(y, z), 0.5)) ringOk = false;
  }
  ok(ringOk, 'first ring is perpendicular to the path at the section radius');
  // Indices stay in range.
  ok(Math.max(...mesh.indices) === 11 && Math.min(...mesh.indices) === 0, 'indices cover the vertex range');
}

// ── Width profile ──────────────────────────────────────
{
  const pts = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }];
  const mesh = M.buildSweepMesh(pts, {
    radius: 0.5, sides: 4,
    widthProfile: [{ t: 0, v: 1 }, { t: 1, v: 2 }],
  });
  // Section vertex 0 sits on the +N axis: ring 0 offset
  // magnitude = radius * 1, last ring = radius * 2 (along
  // N; the ring's N extent is what the width scales).
  const first = Math.hypot(mesh.positions[1], mesh.positions[2]);
  const lastBase = 2 * 4 * 3;
  const last = Math.hypot(mesh.positions[lastBase + 1], mesh.positions[lastBase + 2]);
  ok(near(first, 0.5, 1e-4) && last > first * 1.5,
    'the width profile widens the section along the path');
}

// ── Closed + degenerate ────────────────────────────────
{
  const square = [
    { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 },
    { x: 1, y: 0, z: 1 }, { x: 0, y: 0, z: 1 },
  ];
  const mesh = M.buildSweepMesh(square, { radius: 0.1, sides: 4, closed: true });
  ok(!!mesh && mesh.triangleCount === 4 * 4 * 2, 'a closed path wraps the last ring to the first');
  ok(M.buildSweepMesh([{ x: 0, y: 0, z: 0 }], { radius: 0.1, sides: 4 }) === null, 'a single point sweeps nothing');
  ok(M.buildSweepMesh([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }], { radius: 0.1, sides: 4 }) === null,
    'a zero-extent path sweeps nothing');
  ok(M.clampSweepRadius(0) === 0.001 && M.clampSweepRadius(99) === 2, 'radius clamps to its range');
}

// ── Asset-level build ──────────────────────────────────
{
  const doc = M.serializeCurveAsset({
    v: 1,
    curves: [{
      name: 'line',
      closed: false,
      anchors: [
        { p: [0, 0, 0], in: [0, 0, 0], out: [0.3, 0, 0] },
        { p: [1, 0, 0], in: [-0.3, 0, 0], out: [0, 0, 0] },
      ],
    }],
  });
  const built = M.buildSweepObjFromCurveAssets(doc, 2, { radius: 0.1, sides: 6 });
  ok(!!built && built.curveCount === 1 && built.vertexCount > 0, 'the asset build sweeps the curve');
  ok(built && built.objText.startsWith('v '), 'the output is OBJ text');
  const reparsed = built ? M.parseCsgMeshText(built.objText) : null;
  ok(!!reparsed, 'the OBJ output parses back through the mesh import');
  ok(M.buildSweepObjFromCurveAssets('', 2, { radius: 0.1, sides: 6 }) === null, 'no curves, no sweep');
}

// ── Wiring pins + defaults ─────────────────────────────
{
  const row = readFileSync(join(process.cwd(), 'components/controlPanelCurveAssetsRow.tsx'), 'utf8');
  ok(row.includes('buildSweepObjFromCurveAssets('), 'the curve row runs the generation');
  ok(row.includes("updateConfig('gpgpuMorphObjSource', built.objText)"), 'generation lands in the morph OBJ source');
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuCurveSweepEnabled === false && d.gpgpuCurveSweepRadius === 0.05 && d.gpgpuCurveSweepSides === 8,
    'sweep keys default off / 0.05 / 8');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
