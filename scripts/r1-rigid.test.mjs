// FIX-R1-S2-RIGID dedicated test — bakeRigid guards
// (REVIEW S2 #16, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-rigid-entry.ts');
const BUNDLE = join(here, '.r1-rigid-bundle.mjs');
writeFileSync(ENTRY, [
  `export { stepRigidBake } from ${JSON.stringify(join(root, 'lib', 'bakeRigid.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}
function throws(name, fn, part) {
  try { fn(); ok(name, false, 'did not throw'); }
  catch (e) { ok(name, String(e && e.message).includes(part), String(e && e.message).slice(0, 60)); }
}
function state({ count = 2, invMasses = [1, 1], positions = [0.4, 0.5, 0.5, 0.6, 0.5, 0.5] } = {}) {
  return {
    count,
    positions: new Float32Array(positions),
    velocities: new Float32Array(count * 3),
    quats: new Float32Array(count * 4).fill(0).map((_, i) => (i % 4 === 3 ? 1 : 0)),
    angVels: new Float32Array(count * 3),
    radii: new Float32Array(count).fill(0.02),
    invMasses: new Float32Array(invMasses),
    ages: new Float32Array(count),
  };
}
const finite = (arr) => Array.from(arr).every(Number.isFinite);

// ── both-static joint with compliance 0: no NaN ───────
{
  const st = state({ invMasses: [0, 0] });
  M.stepRigidBake(st, { fps: 60, substeps: 5, joints: [{ a: 0, b: 1, restLength: 0.05, compliance: 0 }] });
  ok('both-static joint: positions stay finite', finite(st.positions));
  const f32 = (x) => new Float32Array([x])[0];
  ok('both-static joint: positions unmoved', st.positions[0] === f32(0.4) && st.positions[3] === f32(0.6));
}

// ── live joint still solves (regression) ──────────────
{
  const st = state({});
  M.stepRigidBake(st, { fps: 60, substeps: 10, joints: [{ a: 0, b: 1, restLength: 0.1, compliance: 0 }] });
  const d = Math.abs(st.positions[3] - st.positions[0]);
  ok('live joint: distance pulled toward rest', d < 0.2 && d > 0.05, `d=${d.toFixed(4)}`);
  ok('live joint: positions finite', finite(st.positions));
}

// ── entry guards ──────────────────────────────────────
throws('guard: fps 0 throws', () => M.stepRigidBake(state({}), { fps: 0, substeps: 5 }), 'fps');
throws('guard: substeps 0 throws', () => M.stepRigidBake(state({}), { fps: 60, substeps: 0 }), 'substeps');
throws('guard: out-of-range joint throws', () => M.stepRigidBake(state({}), { fps: 60, substeps: 5, joints: [{ a: 0, b: 7, restLength: 0.1, compliance: 0 }] }), '範囲外');
throws('guard: non-integer joint index throws', () => M.stepRigidBake(state({}), { fps: 60, substeps: 5, joints: [{ a: 0.5, b: 1, restLength: 0.1, compliance: 0 }] }), '範囲外');
throws('guard: NaN restLength throws', () => M.stepRigidBake(state({}), { fps: 60, substeps: 5, joints: [{ a: 0, b: 1, restLength: NaN, compliance: 0 }] }), '有限数');

// ── zero quaternion resets to identity ────────────────
{
  const st = state({});
  st.quats[0] = 0; st.quats[1] = 0; st.quats[2] = 0; st.quats[3] = 0; // zero quat on body 0
  st.angVels[0] = 1.5; // nonzero angular velocity enters the branch
  M.stepRigidBake(st, { fps: 60, substeps: 1 });
  ok('zero quat: becomes identity', st.quats[0] === 0 && st.quats[1] === 0 && st.quats[2] === 0 && st.quats[3] === 1,
    `q=${Array.from(st.quats.slice(0, 4)).join(',')}`);
  ok('zero quat: all quats finite', finite(st.quats));
}

// ── normal quaternion still integrates ────────────────
{
  const st = state({});
  st.angVels[2] = 2.0;
  M.stepRigidBake(st, { fps: 60, substeps: 2 });
  const len = Math.hypot(st.quats[0], st.quats[1], st.quats[2], st.quats[3]);
  ok('normal quat: stays unit length', Math.abs(len - 1) < 1e-6, `len=${len}`);
  ok('normal quat: rotated (z component moved)', st.quats[2] !== 0);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
