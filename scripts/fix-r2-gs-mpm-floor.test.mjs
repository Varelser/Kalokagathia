// FIX-R2-GS-MPM-FLOOR (REVIEW2 findings GS-15 + GS-14) —
// re-implementation for the rebuild queue (the original
// isolated tree was lost; this test is a re-creation from
// the unit manifest, pinning the same behaviour as the
// original 28 checks).
//
// GS-15 (defect): the state cache's parked particles
// (positions (0, -99999, 0), velocities zero) sat in the MPM
// particle arrays too, and the G2P pass had no exclusion for
// them: the position clamp warped the sentinel into the
// domain's lower face, the stencil gathered real velocity
// there, and the write-back revived a mass-carrying particle
// inside the domain. The fix is one early return at the top
// of the G2P main, identified by exact equality with the
// sentinel position (STATE_CACHE_PARKED_POSITION, the
// codebase's existing convention).
//
// GS-14 (wording): the floor descriptions claimed no-slip,
// but the mechanism says otherwise — particles clamp to
// min + 3dx and their stencils reach only y >= 2, so the
// zeroed y = 0 layer never touches a particle: the floor is
// free-slip for particles by default, and the only
// tangential constraint is the opt-in weak form
// (floorNoslipLowest at y = 2). The fix rewrites the words
// only; the grid boundary rules stay byte-identical, which
// section D pins line by line.
//
// Run: node scripts/fix-r2-gs-mpm-floor.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-gs-mpm-floor-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolveMpm, createMpmTwinState, stepMpmTwin } from './lib/gpgpuMpm.ts';
      export { getParameterDescription } from './lib/parameterDescriptions.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { resolveMpm, createMpmTwinState, stepMpmTwin, getParameterDescription } = lib;

const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const g2pStart = computeSrc.indexOf('const MPM_G2P_WGSL');
const g2p = computeSrc.slice(g2pStart, computeSrc.indexOf('Fluid field advection', g2pStart));
const grid = computeSrc.slice(computeSrc.indexOf('const MPM_GRID_WGSL'), g2pStart);
const plan = resolveMpm({ gpgpuMpmEnabled: true });

// ── A. GS-15 sentinel pins (6) ──────────────────────────
check('A1 G2P tests the sentinel position for exact equality', g2p.includes('pos == vec3f(0.0, -99999.0, 0.0)'));
check('A2 the sentinel test appears exactly once in G2P', (g2p.match(/-99999\.0/g) || []).length === 1);
check('A3 the sentinel test sits before the position clamp',
  g2p.indexOf('pos == vec3f(0.0, -99999.0, 0.0)') < g2p.indexOf('pos = clamp(pos, lo, hi);'));
check('A4 the sentinel test sits after the position load',
  g2p.indexOf('pos == vec3f(0.0, -99999.0, 0.0)') > g2p.indexOf('var pos = mPos[i].xyz;'));
check('A5 the guard is a bare early return (no writes on the parked path)',
  g2p.includes('if (all(pos == vec3f(0.0, -99999.0, 0.0))) { return; }'));
check('A6 the clamp lines are unchanged',
  g2p.includes('let lo = dmin + vec3f(3.0 * u.dx);') && g2p.includes('pos = clamp(pos, lo, hi);'));

// ── B. pre-fix mechanism (3) ────────────────────────────
{
  const min = [plan.domainMin.x, plan.domainMin.y, plan.domainMin.z];
  const dim = [plan.gridDim.x, plan.gridDim.y, plan.gridDim.z];
  const lo = min.map((m) => m + 3 * plan.dx);
  const hi = min.map((m, i) => m + dim[i] * plan.dx - 3 * plan.dx);
  const clamp1 = (v, a, b) => Math.min(Math.max(v, a), b);
  const warped = [0, -99999, 0].map((v, i) => clamp1(v, lo[i], hi[i]));
  check('B1 pre-fix clamp warps the sentinel y onto the domain lower face', warped[1] === lo[1], `warped=${warped[1]} lo=${lo[1]}`);
  check('B2 pre-fix clamp leaves the sentinel x/z at the domain centre (inside the domain)', warped[0] === 0 && warped[2] === 0);
  const gx = warped.map((v, i) => (v - min[i]) / plan.dx);
  const base = gx.map((v) => Math.floor(v - 0.5));
  check('B3 the warped position has a live in-grid stencil (it would gather and be written back)',
    base.every((b, i) => b >= 0 && b + 2 < dim[i]), `base=${base.join(',')}`);
}

// ── C. GS-14 wording pins (7) ───────────────────────────
const domainDesc = getParameterDescription('gpgpuMpmDomainSize') ?? '';
const floorDesc = getParameterDescription('gpgpuMpmFloorNoslipLowest') ?? '';
check('C1 domain description no longer claims the floor is no-slip', !domainDesc.includes('（ノンスリップ）'));
check('C2 domain description states the default free-slip action', domainDesc.includes('フリースリップとして働く'));
check('C3 floor description no longer claims no-slip at the y=0 layer only', !floorDesc.includes('ノンスリップは y=0 層のみ'));
check('C4 floor description states key-off leaves the floor free-slip for particles', floorDesc.includes('フリースリップのまま'));
check('C5 MPM header comment drops the floor no-slip claim', !computeSrc.includes("The floor layer of the grid is\n// no-slip"));
check('C6 grid WGSL comment drops the floor no-slip claim', !grid.includes('the floor layer is\n  // no-slip'));
check('C7 the comments describe the actual reach (clamp + stencils reach only y >= 2)',
  computeSrc.includes('stencils reach only y >= 2') && grid.includes('stencils reach only y >= 2'));

// ── D. grid boundary rules byte-identical (8) ───────────
check('D1 y == 0 zeroing block is unchanged', grid.includes('  if (y == 0) {\n    v = vec3f(0.0);\n  } else {'));
check('D2 -x face rule is unchanged', grid.includes('if (x < 3 && v.x < 0.0) { v.x = 0.0; }'));
check('D3 +x face rule is unchanged', grid.includes('if (x > gx - 4 && v.x > 0.0) { v.x = 0.0; }'));
check('D4 -y face rule is unchanged', grid.includes('if (y < 3 && v.y < 0.0) { v.y = 0.0; }'));
check('D5 +y face rule is unchanged', grid.includes('if (y > gy - 4 && v.y > 0.0) { v.y = 0.0; }'));
check('D6 -z face rule is unchanged', grid.includes('if (z < 3 && v.z < 0.0) { v.z = 0.0; }'));
check('D7 +z face rule is unchanged', grid.includes('if (z > gz - 4 && v.z > 0.0) { v.z = 0.0; }'));
check('D8 opt-in weak-form line is unchanged', grid.includes('if (u.floorNoslipLowest != 0u && y == 2) { v.x = 0.0; v.z = 0.0; }'));

// ── E. twin behaviour at the default floor (4) ──────────
const twinParams = (extra = {}) => ({
  dt: 2.5e-4,
  mu: plan.mu, bulkK: plan.bulkK, eta: plan.eta, etaPsi: plan.etaPsi,
  tensileCutoff: plan.tensileCutoff, hardening: plan.hardening,
  particleMass: plan.particleMass, particleVolume: plan.particleVolume,
  gravityAccel: -9.8,
  ...extra,
});
const layerScene = () => {
  const pos = [];
  const y = plan.domainMin.y + 2.5 * plan.dx;
  for (let i = 0; i < 5; i++) for (let k = 0; k < 5; k++) {
    pos.push(-0.05 + i * 0.025, y, -0.05 + k * 0.025);
  }
  const st = createMpmTwinState(pos, { dim: plan.gridDim, min: plan.domainMin, dx: plan.dx });
  for (let i = 0; i < st.count; i++) { st.vel[i * 3] = 1; }
  return st;
};
const nodeId = (x, y, z) => x + plan.gridDim.x * (y + plan.gridDim.y * z);
const y2NodesWithMass = (st) => {
  const out = [];
  for (let z = 0; z < plan.gridDim.z; z++) for (let x = 0; x < plan.gridDim.x; x++) {
    const n = nodeId(x, 2, z);
    if (st.gridMomMass[n * 4 + 3] !== 0) out.push(n);
  }
  return out;
};
{
  const off = layerScene();
  stepMpmTwin(off, twinParams());
  const nodes = y2NodesWithMass(off);
  check('E1 key off: y = 2 nodes that received mass exist', nodes.length > 0);
  check('E2 key off: y = 2 nodes keep their tangential velocity (free-slip)',
    nodes.length > 0 && nodes.every((n) => off.gridVel[n * 3] > 0.5),
    nodes.length ? `vx=${nodes.map((n) => off.gridVel[n * 3]).slice(0, 3).join(',')}` : 'no nodes');
  const on = layerScene();
  stepMpmTwin(on, twinParams({ floorNoslipLowest: true }));
  const nodesOn = y2NodesWithMass(on);
  check('E3 key on: y = 2 nodes have their tangential velocity zeroed',
    nodesOn.length > 0 && nodesOn.every((n) => on.gridVel[n * 3] === 0 && on.gridVel[n * 3 + 2] === 0));
  let y0Mass = 0;
  for (let z = 0; z < plan.gridDim.z; z++) for (let x = 0; x < plan.gridDim.x; x++) {
    y0Mass += Math.abs(off.gridMomMass[nodeId(x, 0, z) * 4 + 3]);
  }
  const below = createMpmTwinState([0, plan.domainMin.y + plan.dx, 0], { dim: plan.gridDim, min: plan.domainMin, dx: plan.dx });
  stepMpmTwin(below, twinParams());
  check('E4 no particle mass reaches the y = 0 layer, and particles clamp at/above min + 3dx',
    y0Mass === 0 && below.pos[1] >= plan.domainMin.y + 3 * plan.dx - 1e-12,
    `y0Mass=${y0Mass} clampedY=${below.pos[1]}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
