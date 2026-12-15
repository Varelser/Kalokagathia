// GS-18-FLOOR — the opt-in floor weak form for the product
// MPM solver (premise retake §7; the settled form of
// record-gs18-floor-weak-form.md: at the lowest stencil node
// layer y = 2, zero the tangential components vx / vz AFTER
// the normal-component removal).
//
// What is pinned here (node side):
//  (a) The key gpgpuMpmFloorNoslipLowest defaults OFF in
//      DEFAULT_CONFIG, and resolveMpm resolves it false by
//      default / true when the key is on — the default
//      config keeps the shipped floor form.
//  (b) Twin, flag absent vs false: bit-identical pos / vel /
//      gridVel over multiple substeps (the default path is
//      untouched, bit for bit).
//  (c) Twin, flag on, one substep from a state whose
//      particles carry tangential velocity at the floor:
//      every y = 2 node's tangential components are exactly
//      0; vy at y = 2 is bit-identical to the flag-off run
//      (the normal rule is untouched — a positive vy
//      survives); tangential components at y != 2 are
//      bit-identical to the flag-off run; and the flag-off
//      run itself carries nonzero tangential velocity at
//      y = 2 nodes (the check is not vacuous), as does the
//      flag-on run at y = 3 (the rule is y = 2 only).
//  (d) WGSL / wiring source pins: the MpmUniforms struct
//      carries floorNoslipLowest : u32, the grid pass holds
//      the y == 2 rule behind that uniform, the uniform
//      write fills slot 20 from the step params, and the
//      passes builder passes mpmPlan.floorNoslipLowest
//      through from resolveMpm.
// The twin/WGSL numerical agreement itself needs a real GPU
// and is a premise-stage item, not part of this suite.
// Run: node scripts/gs18-mpm-floor.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs18-mpm-floor-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolveMpm, createMpmTwinState, stepMpmTwin } from './lib/gpgpuMpm.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// (a) Key default + resolution.
const dc = M.DEFAULT_CONFIG;
check('default gpgpuMpmFloorNoslipLowest is false', dc.gpgpuMpmFloorNoslipLowest === false);
check('resolveMpm defaults floorNoslipLowest to false', M.resolveMpm(dc).floorNoslipLowest === false);
check('resolveMpm resolves the key when on',
  M.resolveMpm({ ...dc, gpgpuMpmFloorNoslipLowest: true }).floorNoslipLowest === true);

// Scene: a small block of particles resting at the floor
// clamp height (min + 3*dx), so their stencils reach the
// y = 2 node layer.
const grid = { dim: { x: 16, y: 12, z: 8 }, min: { x: -0.4, y: 0, z: -0.2 }, dx: 0.05 };
const positions = [];
for (let ix = 0; ix < 4; ix++) {
  for (let iy = 0; iy < 2; iy++) {
    for (let iz = 0; iz < 3; iz++) {
      positions.push(-0.075 + ix * 0.05, 0.15 + (iy + 0.5) * 0.025, -0.05 + iz * 0.05);
    }
  }
}
const plan = M.resolveMpm({ ...dc, gpgpuMpmEnabled: true });
const baseParams = {
  dt: 2.5e-4, mu: plan.mu, bulkK: plan.bulkK, eta: plan.eta, etaPsi: plan.etaPsi,
  tensileCutoff: 0, hardening: 0,
  particleVolume: (grid.dx / 2) ** 3, particleMass: (grid.dx / 2) ** 3 * 1000,
  gravityAccel: -9.8,
};
const makeState = () => {
  const st = M.createMpmTwinState(positions, grid);
  // Uniform particle velocity with a strong tangential
  // component and a positive (upward) vy, so the y < 3
  // normal rule does not remove vy at the floor layer.
  for (let i = 0; i < st.count; i++) {
    st.vel[i * 3] = 1.5; st.vel[i * 3 + 1] = 0.8; st.vel[i * 3 + 2] = -0.5;
  }
  return st;
};
const nodeId = (x, y, z) => x + grid.dim.x * (y + grid.dim.y * z);

// (b) Absent vs false: bit-identical over 30 substeps.
const runSteps = (params, steps) => {
  const st = makeState();
  for (let s = 0; s < steps; s++) M.stepMpmTwin(st, params);
  return st;
};
const absent = runSteps({ ...baseParams }, 30);
const off = runSteps({ ...baseParams, floorNoslipLowest: false }, 30);
const bitEq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
check('flag absent vs false: pos bit-identical over 30 substeps', bitEq(absent.pos, off.pos));
check('flag absent vs false: vel bit-identical over 30 substeps', bitEq(absent.vel, off.vel));
check('flag absent vs false: gridVel bit-identical over 30 substeps', bitEq(absent.gridVel, off.gridVel));

// (c) One substep, flag on vs off.
const oneOff = runSteps({ ...baseParams, floorNoslipLowest: false }, 1);
const oneOn = runSteps({ ...baseParams, floorNoslipLowest: true }, 1);
let offTangentialAtY2 = 0;
let onTangentialAtY3 = 0;
let onZeroAtY2 = true;
let vySameAtY2 = true;
let restSame = true;
for (let z = 0; z < grid.dim.z; z++) {
  for (let y = 0; y < grid.dim.y; y++) {
    for (let x = 0; x < grid.dim.x; x++) {
      const id3 = nodeId(x, y, z) * 3;
      const o = [oneOff.gridVel[id3], oneOff.gridVel[id3 + 1], oneOff.gridVel[id3 + 2]];
      const n = [oneOn.gridVel[id3], oneOn.gridVel[id3 + 1], oneOn.gridVel[id3 + 2]];
      if (y === 2) {
        offTangentialAtY2 = Math.max(offTangentialAtY2, Math.abs(o[0]), Math.abs(o[2]));
        if (n[0] !== 0 || n[2] !== 0) onZeroAtY2 = false;
        if (n[1] !== o[1]) vySameAtY2 = false;
      } else {
        if (y === 3) onTangentialAtY3 = Math.max(onTangentialAtY3, Math.abs(n[0]), Math.abs(n[2]));
        if (n[0] !== o[0] || n[1] !== o[1] || n[2] !== o[2]) restSame = false;
      }
    }
  }
}
check('flag off: y = 2 nodes carry tangential velocity (not vacuous)', offTangentialAtY2 > 0.5,
  `max |v_t| at y=2 is ${offTangentialAtY2}`);
check('flag on: tangential components are exactly 0 at every y = 2 node', onZeroAtY2);
check('flag on: vy at y = 2 is bit-identical to flag off (normal rule untouched)', vySameAtY2);
check('flag on: every node with y != 2 is bit-identical to flag off', restSame);
check('flag on: y = 3 nodes keep their tangential velocity (rule is y = 2 only)', onTangentialAtY3 > 0.5,
  `max |v_t| at y=3 is ${onTangentialAtY3}`);

// (d) WGSL / wiring source pins.
const wgsl = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
check('MpmUniforms carries floorNoslipLowest : u32', wgsl.includes('floorNoslipLowest : u32'));
check('grid WGSL holds the y == 2 rule behind the uniform',
  wgsl.includes('u.floorNoslipLowest != 0u && y == 2'));
check('uniform write fills slot 20 from the step params',
  wgsl.includes('u32[20] = mpm!.floorNoslipLowest ? 1 : 0;'));
const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
check('passes builder passes mpmPlan.floorNoslipLowest through',
  passes.includes('floorNoslipLowest: mpmPlan.floorNoslipLowest'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
