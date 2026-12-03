// FIX-S1-E1 — the SPH grid neighbour scan must skip
// out-of-range cells instead of clamping them onto the
// boundary cell: clamping scanned the same boundary cell
// 2x on a face, 4x on an edge and 8x on a corner, and the
// force block SUMS its contributions, so boundary
// neighbours were amplified by that factor. The judge
// scan carries the same skip (its values are min / OR
// only, so there it is cost and consistency).
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'fix-e1-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.fix-e1-entry.ts'), `
export { SPH_GRID_VEL_BLOCK_WGSL } from '${ROOT}/lib/webgpuSphGrid';
export { SPH_STATE_WGSL } from '${ROOT}/lib/webgpuSphState';
`);
await build({ entryPoints: [join(ROOT, 'scripts/.fix-e1-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };

// ── The shader sources carry the skip, not the clamp ────
{
  const grid = M.SPH_GRID_VEL_BLOCK_WGSL;
  ok(!grid.includes('clamp(cell +'), 'the force block no longer clamps neighbour cells');
  ok((grid.match(/any\(cc < vec3i\(0\)\) \|\| any\(cc > dimMax\)/g) || []).length === 2, 'both force-block loops (density and pressure/viscosity) skip out-of-range cells');
  const state = M.SPH_STATE_WGSL;
  ok(!state.includes('clamp(cell +'), 'the judge scan no longer clamps neighbour cells');
  ok((state.match(/any\(cc < vec3i\(0\)\) \|\| any\(cc > dimMax\)/g) || []).length === 1, 'the judge scan skips out-of-range cells');
}

// ── The mechanism, modelled: multiplicity of the scan ────
{
  const dim = [4, 4, 4];
  const dimMax = dim.map((d) => d - 1);
  const scan = (cell, mode) => {
    const visits = new Map();
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const raw = [cell[0] + dx, cell[1] + dy, cell[2] + dz];
      let cc;
      if (mode === 'clamp') cc = raw.map((v, a) => Math.min(dimMax[a], Math.max(0, v)));
      else {
        if (raw.some((v, a) => v < 0 || v > dimMax[a])) continue;
        cc = raw;
      }
      const key = cc.join(',');
      visits.set(key, (visits.get(key) || 0) + 1);
    }
    return visits;
  };
  const cornerClamp = scan([0, 0, 0], 'clamp');
  ok(cornerClamp.get('0,0,0') === 8, 'model: the clamped scan visits a corner cell 8 times');
  const edgeClamp = scan([0, 0, 2], 'clamp');
  ok(edgeClamp.get('0,0,2') === 4, 'model: the clamped scan visits an edge cell 4 times');
  const faceClamp = scan([0, 2, 2], 'clamp');
  ok(faceClamp.get('0,2,2') === 2, 'model: the clamped scan visits a face cell 2 times');
  for (const cell of [[0, 0, 0], [0, 0, 2], [0, 2, 2], [2, 2, 2], [3, 3, 3]]) {
    const visits = scan(cell, 'skip');
    ok([...visits.values()].every((n) => n === 1), `model: the skip scan visits each cell exactly once from ${cell}`);
  }
  const interiorClamp = scan([2, 2, 2], 'clamp');
  const interiorSkip = scan([2, 2, 2], 'skip');
  ok(interiorClamp.size === interiorSkip.size && [...interiorClamp.keys()].every((k) => interiorSkip.has(k)), 'model: interior scans are identical under both rules');
}

console.log(`fix-s1-e1: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
