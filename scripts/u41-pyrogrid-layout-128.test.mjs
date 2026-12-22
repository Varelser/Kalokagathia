// U4-1p dedicated test T3 (design §4-3 / §6): the 128 layout
// (L1 single atlas, 16x8). Pins, for n=128:
//  - the layout entry and atlas / merged-face geometry (§3-5),
//  - cell <-> uv round trip over the whole grid (bijection:
//    every atlas texel is covered exactly once — with 128 tiles
//    for 128 slices there are NO unused tiles, so nothing can
//    reference an empty tile),
//  - adjacency: x-neighbours are texel-adjacent, z-neighbours
//    follow the tile grid (including the row wrap),
//  - the FLIP-side cell mapping (flip3dCellUv) agrees,
//  - the old four layouts are unchanged.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'u41-layout-'));
const bundlePath = join(outDir, 'bundle.mjs');
const entryPath = join(outDir, 'entry.ts');
writeFileSync(entryPath, `
export {
  PYRO_GRID_LAYOUTS, pyroGridAtlasSize, pyroGridCellUv, pyroGridMergedLayout,
} from ${JSON.stringify(join(root, 'lib/pyroGrid.ts'))};
export { flip3dCellUv, flip3dResolutionAssets } from ${JSON.stringify(join(root, 'lib/flip3d.ts'))};
`);
execFileSync(join(root, 'node_modules/.bin/esbuild'), [
  entryPath, '--bundle', '--format=esm', '--platform=node', `--outfile=${bundlePath}`,
], { stdio: 'inherit' });
const M = await import(bundlePath);

let checks = 0;
const eq = (a, b, msg) => { assert.equal(a, b, msg); checks += 1; };
const deepEq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks += 1; };

// ---- old layouts unchanged --------------------------------------
deepEq(M.PYRO_GRID_LAYOUTS[32], { cols: 8, rows: 4 }, 'layout 32 unchanged');
deepEq(M.PYRO_GRID_LAYOUTS[48], { cols: 8, rows: 6 }, 'layout 48 unchanged');
deepEq(M.PYRO_GRID_LAYOUTS[64], { cols: 8, rows: 8 }, 'layout 64 unchanged');
deepEq(M.PYRO_GRID_LAYOUTS[96], { cols: 10, rows: 10 }, 'layout 96 unchanged');

// ---- 128 geometry (§3-5) -----------------------------------------
const N = 128;
deepEq(M.PYRO_GRID_LAYOUTS[N], { cols: 16, rows: 8 }, 'layout 128 = 16x8 (L1)');
const layout = M.PYRO_GRID_LAYOUTS[N];
eq(layout.cols * layout.rows, N, 'L1 has no unused tiles (128 tiles for 128 slices)');
deepEq(M.pyroGridAtlasSize(N), { width: 2048, height: 1024 }, 'atlas 2048x1024');
const merged = M.pyroGridMergedLayout(N);
deepEq(merged, {
  cols: 16, rows: 8, mergedRows: 16, baseOffset: 128,
  width: 2048, height: 1024, mergedWidth: 2048, mergedHeight: 2048,
}, 'merged face: base starts at tile 128, height doubles');

// ---- full round trip + bijection ---------------------------------
// uv -> texel: the uv is the texel centre, so px = floor(u*W).
const W = 2048, H = 1024;
const seen = new Uint8Array(W * H);
let covered = 0;
for (let z = 0; z < N; z += 1) {
  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      const { u, v } = M.pyroGridCellUv(N, { x, y, z });
      const px = Math.floor(u * W);
      const py = Math.floor(v * H);
      const tileX = Math.floor(px / N);
      const tileY = Math.floor(py / N);
      const z2 = tileY * layout.cols + tileX;
      const x2 = px - tileX * N;
      const y2 = py - tileY * N;
      if (x2 !== x || y2 !== y || z2 !== z) {
        assert.fail(`round trip mismatch cell=(${x},${y},${z}) -> (${x2},${y2},${z2})`);
      }
      const idx = py * W + px;
      if (seen[idx]) assert.fail(`texel reused at (${px},${py}) cell=(${x},${y},${z})`);
      seen[idx] = 1;
      covered += 1;
    }
  }
}
checks += 1; // the full sweep counts as one structural check
eq(covered, W * H, 'every atlas texel is covered exactly once (no empty region)');

// ---- adjacency ----------------------------------------------------
// x-neighbour: exactly one texel to the right, same row.
for (const z of [0, 1, 15, 16, 63, 127]) {
  for (const y of [0, 1, 127]) {
    for (let x = 0; x < N - 1; x += 1) {
      const a = M.pyroGridCellUv(N, { x, y, z });
      const b = M.pyroGridCellUv(N, { x: x + 1, y, z });
      eq(Math.round(b.u * W) - Math.round(a.u * W), 1, `x-adjacency z=${z} y=${y} x=${x}`);
      eq(b.v, a.v, `x-adjacency keeps v z=${z} y=${y} x=${x}`);
    }
  }
}
// z-neighbour: tile grid order, including the row wrap z=15 -> 16.
for (let z = 0; z < N - 1; z += 1) {
  const a = M.pyroGridCellUv(N, { x: 0, y: 0, z });
  const b = M.pyroGridCellUv(N, { x: 0, y: 0, z: z + 1 });
  const aTile = [Math.floor((a.u * W) / N), Math.floor((a.v * H) / N)];
  const bTile = [Math.floor((b.u * W) / N), Math.floor((b.v * H) / N)];
  const expectTile = [(z + 1) % 16, Math.floor((z + 1) / 16)];
  deepEq(bTile, expectTile, `z=${z + 1} lands in tile ${expectTile}`);
  if (z % 16 !== 15) deepEq([bTile[0] - aTile[0], bTile[1] - aTile[1]], [1, 0], `z step within row z=${z}`);
  else deepEq([bTile[0] - aTile[0], bTile[1] - aTile[1]], [-15, 1], `z step wraps to next row z=${z}`);
}
// merged face: the Base half starts exactly at tile cols*rows,
// i.e. at merged texel row (baseOffset / cols) * N = 1024, and
// the two halves partition the merged face with no overlap.
{
  eq(merged.baseOffset, merged.cols * merged.rows, 'base offset = single tile capacity');
  const baseRow = (merged.baseOffset / merged.cols) * N;
  eq(baseRow, 1024, 'base half starts at merged row 1024');
  eq(merged.mergedHeight - baseRow, 1024, 'base half is exactly the second half');
  // the last Vel tile (z = baseOffset - 1) still lands inside
  // the FIRST half of the merged face
  const lastVel = M.pyroGridCellUv(N, { x: 0, y: 0, z: merged.baseOffset - 1 });
  assert.ok(lastVel && lastVel.v < 1, 'last vel tile inside the single-height range');
  checks += 1;
}

// ---- FLIP-side mapping agrees -------------------------------------
for (const [x, y, z] of [[0, 0, 0], [127, 127, 127], [5, 100, 33], [64, 0, 16], [0, 127, 96]]) {
  deepEq(M.flip3dCellUv(N, { x, y, z }), M.pyroGridCellUv(N, { x, y, z }),
    `flip3dCellUv agrees at (${x},${y},${z})`);
}

// ---- old-resolution spot pins --------------------------------------
deepEq(M.pyroGridAtlasSize(96), { width: 960, height: 960 }, 'atlas 96 unchanged');
eq(M.pyroGridMergedLayout(96).baseOffset, 100, 'merged 96 base offset unchanged (4 unused tiles)');
eq(M.pyroGridMergedLayout(96).mergedHeight, 1920, 'merged 96 height unchanged');

console.log(`u41-pyrogrid-layout-128: ALL PASS (${checks} checks)`);
