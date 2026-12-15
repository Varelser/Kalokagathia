// Grains DEM plan-10 integration, stage 1 (key + plan) — the
// product-side plan checks for the model-7 clump templates:
// template table pins, plan derivation (mass / centroid /
// principal inertia from the table), Jacobi eigendecomposition,
// config round-trip, and the stage-1 identity contract.
// Source of record: scripts/phase51-dem-cohesion7.test.mjs in
// the isolated tree project-dem-cohesion7 (the certified
// plan-10 configuration). Split, by the integration decision
// of 2026-12-01:
//  - stage 1 carried the plan checks below (key + plan);
//  - stage 2 (2026-12-01) adds the WGSL / TS layout pins at the
//    end of this file — the phase51 source pins plus the
//    solver-side pins of scripts/phase49-dem-cohesion5.test.mjs,
//    which pin the same webgpuCompute.ts source (the merged
//    contrib buffer, the sub-sphere passes, the quaternion
//    state) and do not depend on the model-5 key;
//  - the model-5 dumbbell PLAN checks (the gpgpuGrainsDemClump
//    key) belong to the separate unit QUEUE DEM-M5; while that
//    key was unregistered the plan side pinned the offset to 0
//    and checked the legacy identity at offset 0. DEM-M5
//    (2026-12-01) registered the key and wired it into the
//    resolver; its plan checks live in
//    scripts/phase49-dem-clump-plan.test.mjs, and the checks
//    below keep the offset-0 identity (the cfg default).
// Identity: shape 0 (the default) resolves through the legacy
// closed forms — mass, inertia and circumscribed radius are
// bit-for-bit the pre-integration values, and the plan's table
// carries the single origin sphere.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'p51s1-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
const nearT = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

await build({
  stdin: {
    contents: `
      export { resolveGrainsDemPlan, demJacobiEigen3, deriveDemClumpTemplate } from './lib/gpgpuGrains.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { resolveGrainsDemPlan, demJacobiEigen3, deriveDemClumpTemplate, normalizeConfig } = lib;

const cfg = (over = {}) => ({
  gpgpuGrainsEnabled: true, gpgpuGrainsFriction: 0.6, gpgpuGrainsReposeAngle: 0,
  gpgpuGrainsSize: 8, gpgpuGrainsRestitution: 0, gpgpuGravity: 0.3,
  gpgpuGrainsDemEnabled: true, gpgpuGrainsDemSubsteps: 64,
  gpgpuGrainsDemStiffness: 1, gpgpuGrainsDemTangentialRatio: 0.5,
  gpgpuGrainsDemRollingFriction: 0.46, gpgpuGrainsDemLocalDamping: 0,
  gpgpuGrainsDemHistorySlots: 12, gpgpuGrainsDemAutoQuality: true,
  gpgpuGrainsDemClump: 0, gpgpuGrainsDemClumpShape: 0,
  gpgpuRigidEnabled: false, gpgpuVerletEnabled: false,
  ...over,
});
// Size 8 -> R = 4, legacy single-sphere mass (4 / 0.5)^3 = 512.
const R = 4;
const M1 = 512;

// --- shape 0: stage-1 identity (offset pinned to 0; the legacy
// closed forms are reproduced exactly) ---
const off = resolveGrainsDemPlan(cfg());
check('shape 0 default: clumpShape 0, subCount 1', off.clumpShape === 0 && off.subCount === 1);
check('shape 0 default: clumpOffset is 0 (model-5 key at its default)', off.clumpOffset === 0);
check('shape 0 default: table is the single origin sphere',
  off.subTable.length === 1 && off.subTable[0].x === 0 && off.subTable[0].y === 0
  && off.subTable[0].z === 0 && off.subTable[0].r === R);
check('shape 0 default: mass / inertia / circumRadius are the legacy values',
  near(off.mass, M1) && near(off.inertiaPar, 0.4 * M1 * R * R)
  && near(off.inertiaPerp, off.inertiaPar) && near(off.inertiaZ, off.inertiaPar)
  && near(off.circumRadius, R));
check('shape 0 default: scalar inertia field is inertiaPar (legacy field)',
  off.inertia === off.inertiaPar && near(off.inertia, 0.4 * M1 * R * R));
check('shape 0 default: kn / kt follow the legacy mass',
  near(off.kn, 20000 * M1) && near(off.kt, 20000 * M1 * 0.5));

// --- shape 1: tetrahedron template pins (analytic geometry) ---
const s23 = Math.sqrt(2 / 3);
const rho = s23 / (1 + s23);            // sub radius / R
const dVtx = 1 / (1 + s23);             // centroid -> vertex / R
const kVtx = dVtx / Math.sqrt(3);       // vertex component / R
const tetra = resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClumpShape: 1 }));
const mSubT = M1 * rho * rho * rho;
const MT = 4 * mSubT;
check('tetra: clumpShape 1, subCount 4', tetra.clumpShape === 1 && tetra.subCount === 4);
check('tetra: table length 4, every radius is the tangent sub radius',
  tetra.subTable.length === 4 && tetra.subTable.every((s) => near(s.r, rho * R)),
  `${tetra.subTable.map((s) => s.r).join(',')}`);
const analyticVerts = [
  [kVtx, kVtx, kVtx], [kVtx, -kVtx, -kVtx], [-kVtx, kVtx, -kVtx], [-kVtx, -kVtx, kVtx],
].map(([x, y, z]) => [x * R, y * R, z * R]);
check('tetra: table centres are the regular-tetrahedron vertices',
  analyticVerts.every(([ax, ay, az]) => tetra.subTable.some(
    (s) => Math.hypot(s.x - ax, s.y - ay, s.z - az) < 1e-9)));
check('tetra: every centre is at the centroid->vertex distance',
  tetra.subTable.every((s) => nearT(Math.hypot(s.x, s.y, s.z), dVtx * R, 1e-9)));
check('tetra: centroid of the table is the origin',
  nearT(tetra.subTable.reduce((a, s) => a + s.x, 0) / 4, 0, 1e-12)
  && nearT(tetra.subTable.reduce((a, s) => a + s.y, 0) / 4, 0, 1e-12)
  && nearT(tetra.subTable.reduce((a, s) => a + s.z, 0) / 4, 0, 1e-12));
check('tetra: circumscribed radius is R (normalisation)',
  nearT(tetra.circumRadius, R, 1e-9), `${tetra.circumRadius}`);
check('tetra: mass is the table integral 4 * subMass * rho^3',
  near(tetra.mass, MT), `${tetra.mass} vs ${MT}`);
check('tetra: mass matches the sum over the resolved table',
  near(tetra.mass, M1 * tetra.subTable.reduce((a, s) => a + Math.pow(s.r / R, 3), 0)));
// Isotropic inertia, closed form: 4 spin terms + parallel axis
// (per vertex oy^2 + oz^2 = 2 (kR)^2, four vertices).
const IT = 4 * 0.4 * mSubT * Math.pow(rho * R, 2) + mSubT * 8 * Math.pow(kVtx * R, 2);
check('tetra: inertia is the analytic isotropic value on all three axes',
  near(tetra.inertiaPar, IT) && near(tetra.inertiaPerp, IT) && near(tetra.inertiaZ, IT),
  `${tetra.inertiaPar}/${tetra.inertiaPerp}/${tetra.inertiaZ} vs ${IT}`);
check('tetra: inertia is isotropic to 1e-9',
  nearT(tetra.inertiaPar, tetra.inertiaPerp, 1e-9) && nearT(tetra.inertiaPerp, tetra.inertiaZ, 1e-9));
check('tetra: kn follows the total mass', near(tetra.kn, 20000 * MT), `${tetra.kn}`);

// --- shape 2: three-sphere chain pins ---
const chain = resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClumpShape: 2 }));
const sortedChain = [...chain.subTable].sort((a, b) => a.x - b.x);
check('chain3: clumpShape 2, subCount 3', chain.clumpShape === 2 && chain.subCount === 3);
check('chain3: table is (-R/2, 0, +R/2) on x with radius R/2',
  sortedChain.length === 3 && near(sortedChain[0].x, -2) && near(sortedChain[1].x, 0)
  && near(sortedChain[2].x, 2) && sortedChain.every((s) => s.y === 0 && s.z === 0 && near(s.r, 2)));
check('chain3: circumscribed radius is R', nearT(chain.circumRadius, R, 1e-9));
check('chain3: mass = 3 * subMass * (1/2)^3 = 192', near(chain.mass, 192), `${chain.mass}`);
check('chain3: mass matches the sum over the resolved table',
  near(chain.mass, M1 * chain.subTable.reduce((a, s) => a + Math.pow(s.r / R, 3), 0)));
// Per sub m = 64: I_x = 3 * 0.4 * 64 * 2^2; I_y = I_x + 64 * (2^2 + 2^2).
check('chain3: principal inertias (307.2 / 819.2 / 819.2)',
  near(chain.inertiaPar, 307.2) && near(chain.inertiaPerp, 819.2) && near(chain.inertiaZ, 819.2),
  `${chain.inertiaPar}/${chain.inertiaPerp}/${chain.inertiaZ}`);

// --- shape selection rules ---
check('repose shim does not drive the shape',
  resolveGrainsDemPlan(cfg({ gpgpuGrainsReposeAngle: 40, gpgpuGrainsDemClumpShape: 2 })).subCount === 3);
check('shape clamp high (<= 2)', resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClumpShape: 99 })).clumpShape === 2);
check('shape clamp low (>= 0, back to legacy)',
  resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClumpShape: -1 })).clumpShape === 0
  && resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClumpShape: -1 })).subCount === 1);
check('shape rounds to the nearest template (selector is integral)',
  resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClumpShape: 1.4 })).clumpShape === 1);
check('plans are pairwise distinct across shapes (state signature inputs differ)',
  new Set([off, tetra, chain].map(
    (p) => `${p.subCount}|${p.clumpShape}|${p.mass.toFixed(6)}`)).size === 3);

// --- config round-trip ---
check('normalizeConfig keeps clumpShape',
  normalizeConfig({ gpgpuGrainsDemClumpShape: 1 }).gpgpuGrainsDemClumpShape === 1);
check('normalizeConfig default clumpShape 0', normalizeConfig({}).gpgpuGrainsDemClumpShape === 0);

// --- Jacobi eigendecomposition (known rotation) ---
{
  const lam = [1, 2, 3];
  const cz = Math.cos(Math.PI / 6), sz = Math.sin(Math.PI / 6);
  const cx = Math.cos(Math.PI / 9), sx = Math.sin(Math.PI / 9);
  // R = Rz(30deg) * Rx(20deg); A = R * diag(lam) * R^T.
  const Rm = [
    [cz, -sz * cx, sz * sx],
    [sz, cz * cx, -cz * sx],
    [0, sx, cx],
  ];
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      A[r][c] = Rm[r][0] * lam[0] * Rm[c][0] + Rm[r][1] * lam[1] * Rm[c][1] + Rm[r][2] * lam[2] * Rm[c][2];
    }
  }
  const { values, vec } = demJacobiEigen3(A[0][0], A[1][1], A[2][2], A[0][1], A[0][2], A[1][2]);
  const sortedVals = [...values].sort((a, b) => a - b);
  check('jacobi: eigenvalues of R diag(1,2,3) R^T are recovered',
    nearT(sortedVals[0], 1, 1e-9) && nearT(sortedVals[1], 2, 1e-9) && nearT(sortedVals[2], 3, 1e-9),
    `${values.join(',')}`);
  let orthoErr = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const dot = vec[0][i] * vec[0][j] + vec[1][i] * vec[1][j] + vec[2][i] * vec[2][j];
      orthoErr = Math.max(orthoErr, Math.abs(dot - (i === j ? 1 : 0)));
    }
  }
  check('jacobi: eigenvectors are orthonormal', orthoErr < 1e-9, `${orthoErr}`);
  let diagErr = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let vav = 0;
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) vav += vec[r][i] * A[r][c] * vec[c][j];
      }
      diagErr = Math.max(diagErr, Math.abs(vav - (i === j ? values[i] : 0)));
    }
  }
  check('jacobi: V^T A V is the eigenvalue diagonal', diagErr < 1e-9, `${diagErr}`);
}

// --- template derivation: asymmetric table (centroid rebase +
// principal-frame rotation), verified end to end ---
{
  const defs = [
    { x: 0.8, y: 0, z: 0, r: 0.2 },
    { x: -0.2, y: 0, z: 0, r: 0.5 },
    { x: 0.3, y: 0.4, z: 0, r: 0.3 },
  ];
  const d = deriveDemClumpTemplate(defs, R, M1);
  const masses = defs.map((s) => M1 * Math.pow(s.r, 3));
  check('derive: mass is the table integral',
    near(d.mass, masses.reduce((a, m) => a + m, 0)), `${d.mass}`);
  let gx = 0, gy = 0, gz = 0;
  d.subTable.forEach((s, a) => { gx += masses[a] * s.x; gy += masses[a] * s.y; gz += masses[a] * s.z; });
  check('derive: output table is centroid-based (mass centroid at the origin)',
    nearT(gx / d.mass, 0, 1e-9) && nearT(gy / d.mass, 0, 1e-9) && nearT(gz / d.mass, 0, 1e-9),
    `${gx / d.mass},${gy / d.mass},${gz / d.mass}`);
  // Rebuild the inertia tensor from the OUTPUT table: it must
  // be diagonal with the returned principal moments.
  const T = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  d.subTable.forEach((s, a) => {
    const m = masses[a];
    const o = [s.x, s.y, s.z];
    const spin = 0.4 * m * s.r * s.r;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        T[r][c] += (r === c ? spin + m * (o[0] * o[0] + o[1] * o[1] + o[2] * o[2]) : 0) - m * o[r] * o[c];
      }
    }
  });
  check('derive: output-frame inertia tensor is diagonal with the returned moments',
    nearT(T[0][1], 0, 1e-9) && nearT(T[0][2], 0, 1e-9) && nearT(T[1][2], 0, 1e-9)
    && near(d.inertiaX, T[0][0]) && near(d.inertiaY, T[1][1]) && near(d.inertiaZ, T[2][2]),
    `off=${T[0][1]},${T[0][2]},${T[1][2]}`);
  check('derive: circumscribed radius is max(|offset| + r) over the table',
    near(d.circumRadius, Math.max(...d.subTable.map((s) => Math.hypot(s.x, s.y, s.z) + s.r))));
}

// --- WGSL / TS pins (webgpuCompute.ts source) — stage 2 ---
// The solver now consumes the plan: the DEM section of
// lib/webgpuCompute.ts is the certified isolated form (uniform
// 512 bytes with the sub-sphere table, per-sub-sphere grid /
// force passes, the merged force+torque contribution buffer,
// body-frame integrate with quaternion evolution, lifecycle
// orientation init, finalize valves widened by the extra
// reach, and the sub-sphere-centre readback).
const wsrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
check('uniform buffer grew to 512 bytes for the table',
  wsrc.includes('const DEM_UNIFORM_BYTES = 512;'));
check('DemUniforms carries the sub-sphere table and the third inertia',
  wsrc.includes('subTable : array<vec4f, 8>,\n  inertiaZ : f32,'));
check('DemUniforms clump fields after diameter',
  wsrc.includes('diameter : f32,\n  clumpOffset : f32,\n  inertiaPar : f32,\n  inertiaPerp : f32,\n  circumRadius : f32,\n  subCount : f32,'));
check('sub-sphere radius reads the table',
  wsrc.includes('fn demSubRadius(a: u32) -> f32') && wsrc.includes('return du.subTable[a].w;'));
check('sub-sphere local offset reads the template table',
  wsrc.includes('return du.subTable[a].xyz;'));
check('pair reach is the sum of the two sub radii',
  wsrc.includes('let reach = rI + rJ;') && wsrc.includes('let overlap = reach - dist;'));
check('rolling uses the harmonic effective radius (legacy value for equal radii)',
  wsrc.includes('rI * rJ / reach') && wsrc.includes('du.rolling * (2.0 * rI * rJ / reach)'));
check('floor contact uses the sub-sphere radius',
  wsrc.includes('pI.y - du.floorY < rI') && wsrc.includes('2.0 * du.rolling * rI'));
check('legacy fixed diameter is gone from the force pass',
  !wsrc.includes('let diam = 2.0 * du.radius;'));
check('uniform writer fills the table at u[60..91] and inertiaZ at u[92]',
  wsrc.includes('u[60 + a * 4]') && wsrc.includes('u[92] = dem!.inertiaZ;'));
check('uniform writers u[55..59]',
  wsrc.includes('u[55] = dem!.clumpOffset;') && wsrc.includes('u[56] = dem!.inertiaPar;')
  && wsrc.includes('u[57] = dem!.inertiaPerp;') && wsrc.includes('u[58] = dem!.circumRadius;')
  && wsrc.includes('u[59] = dem!.subCount;'));
check('state signature includes the clump shape (history reset on shape change)',
  wsrc.includes('dem.subCount,\n    dem.clumpShape,'));
check('state table refreshes from the params each stepped frame',
  wsrc.includes('ds.subTable = dem!.subTable;'));
check('clump readback reconstructs from the table',
  wsrc.includes('const s = ds.subTable[a];')
  && wsrc.includes('quatRotateVec4(qx, qy, qz, qw, s.x, s.y, s.z)'));
check('clump readback export exists', wsrc.includes('export async function readbackWebGPUClumpPositions'));
check('storage requirement still fits the 10-buffer device cap',
  wsrc.includes('const DEM_REQUIRED_STORAGE_BUFFERS = 10;'));
check('quaternion helpers present',
  wsrc.includes('fn demQuatMul(a: vec4f, b: vec4f) -> vec4f')
  && wsrc.includes('fn demQuatConj(q: vec4f) -> vec4f')
  && wsrc.includes('fn demQuatRotate(q: vec4f, v: vec3f) -> vec3f'));
check('grid registers sub-sphere ids',
  wsrc.includes('cellSlots[u32(cell) * du.cellCap + slot] = sid;')
  && wsrc.includes('demQuatRotate(dQuat[i], demSubLocalOffset(a))'));
check('force thread decomposes the candidate sub-sphere',
  wsrc.includes('let j = sJ / S;') && wsrc.includes('let b = sJ % S;'));
check('same-clump sub-spheres never interact', wsrc.includes('if (j == i) { continue; }'));
check('history partner key packs grain * S + sub', wsrc.includes('partners[s3] == i32(sJ)'));
check('pair lever arms carry the rotated offsets',
  wsrc.includes('offI + rI * n, offJ - rJ * n'));
check('boundary history is per sub-sphere',
  wsrc.includes('dBHist[sid * 2u]') && wsrc.includes('dBHist[sid * 2u + 1u]'));
check('force writes the sub-sphere contribution slot (torque half offset by N*S)',
  wsrc.includes('dContrib[sid] = vec4f(F, 0.0);') && wsrc.includes('dContrib[du.nPart * S + sid] = vec4f(T, 0.0);'));
check('integrate aggregates the S contributions',
  wsrc.includes('F += dContrib[i * S + a].xyz;') && wsrc.includes('Tq += dContrib[du.nPart * S + i * S + a].xyz;'));
check('integrate divides by the body-frame inertia axes',
  wsrc.includes('vec3f(1.0 / du.inertiaPar, 1.0 / du.inertiaPerp, 1.0 / du.inertiaZ)'));
check('integrate advances the quaternion ([w,0] * q form)',
  wsrc.includes('demQuatMul(vec4f(w, 0.0), q)') && wsrc.includes('q = q + 0.5 * du.dt * dq;'));
check('lifecycle resets orientation from the hash scatter',
  wsrc.includes('fn demHashQuat(idx: u32, gen: f32) -> vec4f')
  && wsrc.includes('dQuat[idx] = demHashQuat(idx, gen);'));
check('finalize widens the safety valves by the extra reach',
  wsrc.includes('du.circumRadius - du.radius') && wsrc.includes('pos.y = du.floorY + du.circumRadius;'));
check('buffers scale with the sub-sphere count',
  wsrc.includes('N * dem.subCount * dem.historySlots * 48')
  && wsrc.includes('N * dem.subCount * 2 * 32')
  && wsrc.includes('quatBuf: device.createBuffer(storageOpts(N * 16))'));
check('force/torque contributions share one doubled buffer',
  wsrc.includes('contribBuf: device.createBuffer(storageOpts(2 * N * dem.subCount * 16))')
  && !wsrc.includes('forceBuf') && !wsrc.includes('torqueBuf'));
check('force dispatch covers the sub-spheres', wsrc.includes('Math.ceil(subTotal / 128)'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
