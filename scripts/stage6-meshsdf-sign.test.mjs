// Stage 6 L2 — Mesh SDF bake sign regression (ray parity).
//
// Pins the fix for the V4 gate failure (STAGE6_L2_MESHSDF_DIAGNOSIS):
// the old border flood fill signed a fully enclosed cavity as solid
// material (tank cavity: 87,360 / 87,360 cells negative), so every
// particle inside the cavity was projected onto the walls. The sign
// pass is now ray parity (scanline along +x, canonical-owner
// counting for exact edge / vertex pierces). What is pinned here:
//  (a) A two-shell hollow box (outer shell + disjoint inner shell,
//      the tank's topology in miniature): cavity centre is OUTSIDE
//      the material (positive, ≈ distance to the cavity wall), the
//      wall material is negative, the exterior is positive, and no
//      cell centre inside the cavity is signed negative.
//  (b) A solid box keeps the classic classification: centre
//      negative (≈ −half extent), exterior positive.
//  (c) The actual V4 tank OBJ (embedded verbatim) at resolution 64:
//      the diagnosis §6 probe values hold with the fixed bake and
//      the cavity contains no negative cell.
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'stage6-meshsdf-sign-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { bakeMeshSdfGrid, queryMeshSdf } from './lib/meshSdfCollider.ts';
      export { parseObjGeometry } from './lib/objMorph.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const { bakeMeshSdfGrid, queryMeshSdf, parseObjGeometry } = m;

  const boxFaces = (off) => [[1, 4, 3], [1, 3, 2], [5, 6, 7], [5, 7, 8], [1, 2, 6], [1, 6, 5],
    [4, 8, 7], [4, 7, 3], [1, 5, 8], [1, 8, 4], [2, 3, 7], [2, 7, 6]]
    .map((f) => `f ${f[0] + off} ${f[1] + off} ${f[2] + off}`);
  const boxVerts = (x0, x1, y0, y1, z0, z1) => [
    [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
    [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1],
  ].map((p) => `v ${p[0]} ${p[1]} ${p[2]}`);
  // Bounding-sphere radius of a geometry, mirroring the bake's
  // normalisation (AABB centre, farthest vertex).
  const radiusOf = (geom) => {
    const vs = geom.vertices;
    let mnx = Infinity, mny = Infinity, mnz = Infinity, mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
    for (let i = 0; i < vs.length; i += 3) {
      mnx = Math.min(mnx, vs[i]); mny = Math.min(mny, vs[i + 1]); mnz = Math.min(mnz, vs[i + 2]);
      mxx = Math.max(mxx, vs[i]); mxy = Math.max(mxy, vs[i + 1]); mxz = Math.max(mxz, vs[i + 2]);
    }
    const cx = (mnx + mxx) / 2, cy = (mny + mxy) / 2, cz = (mnz + mxz) / 2;
    let r = 0;
    for (let i = 0; i < vs.length; i += 3) r = Math.max(r, Math.hypot(vs[i] - cx, vs[i + 1] - cy, vs[i + 2] - cz));
    return r;
  };
  const cavityNegativeFraction = (grid, R, cavity) => {
    const n = grid.resolution;
    const h = grid.voxelNorm;
    const origin = -grid.sideNorm / 2;
    let cav = 0;
    let neg = 0;
    for (let iz = 0; iz < n; iz++) for (let iy = 0; iy < n; iy++) for (let ix = 0; ix < n; ix++) {
      const wx = (origin + (ix + 0.5) * h) * R;
      const wy = (origin + (iy + 0.5) * h) * R;
      const wz = (origin + (iz + 0.5) * h) * R;
      if (Math.abs(wx) < cavity.x && wy > cavity.y0 && wy < cavity.y1 && Math.abs(wz) < cavity.z) {
        cav += 1;
        if (grid.grid[ix + n * (iy + n * iz)] < 0) neg += 1;
      }
    }
    return { cav, neg };
  };

  // ── (a) two-shell hollow box ─────────────────────────────
  {
    const obj = [
      ...boxVerts(-30, 30, -30, 30, -30, 30), ...boxFaces(0),
      ...boxVerts(-24, 24, -24, 24, -24, 24), ...boxFaces(8),
    ].join('\n');
    const geom = parseObjGeometry(obj);
    const R = radiusOf(geom);
    const grid = bakeMeshSdfGrid(geom, 48);
    check('(a) hollow two-shell box bakes (not refused)', !!grid);
    const vox = grid.voxelNorm * R;
    const qw = (x, y, z) => queryMeshSdf(grid, x / R, y / R, z / R) * R;
    const centre = qw(0, 0, 0);
    check('(a) cavity centre is positive ≈ +24 (outside the material)',
      centre > 0 && Math.abs(centre - 24) <= vox, `got ${centre.toFixed(2)}, voxel ${vox.toFixed(2)}`);
    const wallX = qw(27, 0, 0);
    check('(a) wall material (27,0,0) is negative ≈ -3',
      wallX < 0 && Math.abs(wallX + 3) <= vox, `got ${wallX.toFixed(2)}`);
    const wallZ = qw(0, 0, 27);
    check('(a) wall material (0,0,27) is negative ≈ -3',
      wallZ < 0 && Math.abs(wallZ + 3) <= vox, `got ${wallZ.toFixed(2)}`);
    const outside = qw(45, 0, 0);
    check('(a) exterior (45,0,0) is positive ≈ +15',
      outside > 0 && Math.abs(outside - 15) <= vox, `got ${outside.toFixed(2)}`);
    const { cav, neg } = cavityNegativeFraction(grid, R, { x: 24, y0: -24, y1: 24, z: 24 });
    check('(a) no cavity cell is signed as solid', cav > 0 && neg === 0, `${neg}/${cav} negative`);
  }

  // ── (b) solid box ────────────────────────────────────────
  {
    const obj = [...boxVerts(-30, 30, -30, 30, -30, 30), ...boxFaces(0)].join('\n');
    const geom = parseObjGeometry(obj);
    const R = radiusOf(geom);
    const grid = bakeMeshSdfGrid(geom, 48);
    check('(b) solid box bakes', !!grid);
    const vox = grid.voxelNorm * R;
    const qw = (x, y, z) => queryMeshSdf(grid, x / R, y / R, z / R) * R;
    const centre = qw(0, 0, 0);
    check('(b) solid centre is negative ≈ -30',
      centre < 0 && Math.abs(centre + 30) <= vox, `got ${centre.toFixed(2)}`);
    const outside = qw(45, 0, 0);
    check('(b) exterior (45,0,0) is positive ≈ +15',
      outside > 0 && Math.abs(outside - 15) <= vox, `got ${outside.toFixed(2)}`);
  }

  // ── (c) the V4 tank itself, embedded verbatim ────────────
  {
    const tankObj = `# Kalokagathia stage6 L2 gate V4 — thick-walled closed tank for the Mesh SDF collider
v -118 -132 -60
v 118 -132 -60
v 118 -132 60
v -118 -132 60
v -118 132 -60
v 118 132 -60
v 118 132 60
v -118 132 60
v -106 0 -48
v 106 0 -48
v 106 0 48
v -106 0 48
v -106 120 -48
v 106 120 -48
v 106 120 48
v -106 120 48
f 1 4 3
f 1 3 2
f 5 6 7
f 5 7 8
f 1 2 6
f 1 6 5
f 4 8 7
f 4 7 3
f 1 5 8
f 1 8 4
f 2 3 7
f 2 7 6
f 9 10 11
f 9 11 12
f 13 16 15
f 13 15 14
f 9 13 14
f 9 14 10
f 12 11 15
f 12 15 16
f 9 12 16
f 9 16 13
f 10 14 15
f 10 15 11
`;
    const geom = parseObjGeometry(tankObj);
    const R = radiusOf(geom);
    check('(c) tank R matches scenes.json (186.9438)', Math.abs(R - 186.9438418349211) < 1e-6, `R=${R}`);
    const grid = bakeMeshSdfGrid(geom, 64);
    check('(c) tank bakes at 64', !!grid);
    const vox = grid.voxelNorm * R;
    const qw = (x, y, z) => queryMeshSdf(grid, x / R, y / R, z / R) * R;
    const centre = qw(0, 60, 0);
    check('(c) tank cavity centre ≈ +46.5', centre > 0 && Math.abs(centre - 46.47) <= vox, `got ${centre.toFixed(2)}, voxel ${vox.toFixed(2)}`);
    const aboveFloor = qw(0, 5, 0);
    check('(c) tank just above cavity floor is positive ≈ +5', aboveFloor > 0 && Math.abs(aboveFloor - 5) <= vox, `got ${aboveFloor.toFixed(2)}`);
    const pedestal = qw(0, -60, 0);
    check('(c) tank pedestal ≈ -58.5', pedestal < 0 && Math.abs(pedestal + 58.47) <= vox, `got ${pedestal.toFixed(2)}`);
    const above = qw(0, 150, 0);
    check('(c) tank outside above ≈ +18', above > 0 && Math.abs(above - 18) <= vox, `got ${above.toFixed(2)}`);
    const { cav, neg } = cavityNegativeFraction(grid, R, { x: 106, y0: 0, y1: 120, z: 48 });
    check('(c) tank cavity has no negative cell', cav > 0 && neg === 0, `${neg}/${cav} negative`);
  }
} finally {
  unlinkSync(BUNDLE);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
