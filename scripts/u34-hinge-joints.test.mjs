#!/usr/bin/env node
// u34-hinge-joints.test.mjs — #488 (U3-4 stage 2): the hinge
// form on the authored-joint common path, determination
// determination-u34-20261223.md (J-06 / J-07), brief
// brief-488-u34-stage2-hinge-20261223.md, verification design
// dot 追647 (H1-H6).
//
// The hinge contract pinned here: the authored local attach
// points are bound to COINCIDE (no component of the offset
// is left free, the axis direction included) and the two
// local axes are bound to stay parallel as UNDIRECTED LINES
// (an authored axis and its negation are the same hinge),
// while rotation about the common axis is left free. An
// angle limit about the axis is NOT part of the hinge (H4).
//
// Observation is INDEPENDENT of the solver: world attach
// points, world axes and the relative angle about the axis
// are recomputed in this file from the bodies' positions and
// quaternions with this file's own quaternion math, and the
// angle about the axis is read off observation-only
// transverse markers (body-fixed directions perpendicular to
// the axis) that are never part of the constraint. The
// solver's own reported errors are never taken as the truth.
//
// Pins:
//  A  parse: a hinge entry needs attachA/axisA/attachB/axisB
//     (finite 3-vectors, axes non-zero); a missing field or a
//     zero axis drops the entry, never the whole list; the
//     first definition of a pair wins across forms.
//  B  completion condition 1: an authored hinge is
//     reproduced as the SAME constraint through
//     save/restore (identical joint records, bit-identical
//     stepping); the built joint carries the authored attach
//     points, normalised axes, rest 0, and NO angle-limit
//     fields (even when the shared angle-limit option is
//     set — the limit belongs to the anchored form).
//  C  H1: attach-point holding — an axial offset and a
//     transverse offset are both corrected (ON), and persist
//     with the joint absent (OFF). The full difference
//     VECTOR is observed, so a leftover slide along the axis
//     cannot hide behind a distance reading.
//  D  H2: axis holding — tilts about two independent
//     transverse directions are corrected (ON) and persist
//     (OFF); the same scene rotated as a whole behaves the
//     same (no world-axis misuse); antiparallel authored
//     axes form a working hinge and stay antiparallel (the
//     undirected-line contract).
//  E  H3 + H4: a rotation imposed about the common axis
//     (through the attach point) is KEPT, not pulled back
//     (ON); combined with a transverse tilt, the tilt is
//     corrected while the spin angle is kept.
//  G  H5: an identity mismatch cuts a hinge reference like
//     any other form (J-16); a hand-degenerated (zeroed)
//     axis makes the alignment inert — no world axis is
//     borrowed — while the point constraint still binds and
//     every state value stays finite.
//  H  H6: compliance softens the hinge response under the
//     same input (J-14); two hinges in one solver keep
//     separate lambda accumulators, and a settled hinge's
//     accumulator returns to ~0 (no leakage across steps).
//
// Run: node scripts/u34-hinge-joints.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u34hj-')), 'bundle.mjs');
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export { createRigidSolver, stepRigidBodies,
        parseRigidJointAuthored, serializeRigidJointAuthored,
        rigidJointEndpointRef } from './lib/rigidBodies.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  createRigidSolver, stepRigidBodies,
  parseRigidJointAuthored, serializeRigidJointAuthored,
  rigidJointEndpointRef,
} = lib;

// ── Independent observation math (this file's own) ──────────
const qMul = (p, q) => [
  p[3] * q[0] + p[0] * q[3] + p[1] * q[2] - p[2] * q[1],
  p[3] * q[1] - p[0] * q[2] + p[1] * q[3] + p[2] * q[0],
  p[3] * q[2] + p[0] * q[1] - p[1] * q[0] + p[2] * q[3],
  p[3] * q[3] - p[0] * q[0] - p[1] * q[1] - p[2] * q[2],
];
const qRot = (q, v) => {
  const r = qMul(qMul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [r[0], r[1], r[2]];
};
const qAxisAngle = (axis, angle) => {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};
const vSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vLen = (v) => Math.hypot(v[0], v[1], v[2]);
const vDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const vNorm = (v) => { const l = vLen(v); return [v[0] / l, v[1] / l, v[2] / l]; };

const ATTACH_A = [1, 0, 0];
const ATTACH_B = [-1, 0, 0];
const AXIS = [0, 0, 1];
const MARKER = [0, 1, 0]; // observation-only, perpendicular to AXIS

const worldAttach = (body, local) => {
  const r = qRot(body.quat, local);
  return [body.pos[0] + r[0], body.pos[1] + r[1], body.pos[2] + r[2]];
};
const worldAxis = (body, localAxis) => vNorm(qRot(body.quat, localAxis));
const attachDiff = (s) => vSub(worldAttach(s.bodies[1], ATTACH_B), worldAttach(s.bodies[0], ATTACH_A));
const axisCross = (s, axisB = AXIS) => vLen(vCross(worldAxis(s.bodies[0], AXIS), worldAxis(s.bodies[1], axisB)));
const axisDot = (s, axisB = AXIS) => vDot(worldAxis(s.bodies[0], AXIS), worldAxis(s.bodies[1], axisB));
// Relative angle of body 1 about the common axis vs body 0,
// read off the transverse markers projected ⊥ the axis.
const spinAngle = (s) => {
  const ax = worldAxis(s.bodies[0], AXIS);
  const proj = (m) => { const d = vDot(m, ax); return vNorm([m[0] - d * ax[0], m[1] - d * ax[1], m[2] - d * ax[2]]); };
  const mA = proj(qRot(s.bodies[0].quat, MARKER));
  const mB = proj(qRot(s.bodies[1].quat, MARKER));
  return Math.atan2(vDot(vCross(mA, mB), ax), vDot(mA, mB));
};

// ── Cell helpers (the phase43 pattern, as in #477) ──────────
function makeShapeCells(specs) {
  const assignment = [];
  const offsets = [];
  const centroids = new Float32Array(specs.length * 3);
  const radii = new Float32Array(specs.length);
  const coreRadii = new Float32Array(specs.length);
  const cellCounts = new Int32Array(specs.length);
  specs.forEach((s, bi) => {
    centroids[bi * 3] = s.pos[0]; centroids[bi * 3 + 1] = s.pos[1]; centroids[bi * 3 + 2] = s.pos[2];
    radii[bi] = s.radius;
    coreRadii[bi] = s.coreRadius ?? 0.45;
    cellCounts[bi] = s.count ?? 8;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      assignment.push(bi);
      offsets.push(sx * s.half[0], sy * s.half[1], sz * s.half[2]);
    }
  });
  return { assignment: new Int32Array(assignment), localOffsets: new Float32Array(offsets), centroids, radii, coreRadii, cellCounts, bodyCount: specs.length };
}
const STILL = {
  gravityY: 0, floorEnabled: false, floorY: 0, bounceRadius: 150,
  restitution: 0, friction: 0, glueEnabled: false, glueStrength: 45,
};
const runFrames = (state, frames, stepOpts = STILL) => { for (let f = 0; f < frames; f++) stepRigidBodies(state, 1 / 60, stepOpts); };
const snapshot = (state) => state.bodies.map((b) => [...b.pos, ...b.vel, ...b.quat, ...b.angVel, b.sleeping ? 1 : 0]);
const identical = (a, b) => a.length === b.length && a.every((row, i) => row.every((v, k) => v === b[i][k]));

// Four bodies: a hinge pair at x=0/2 and a second pair at
// x=10/12. Radius 0.3 keeps every pair path out (restDist
// 0.6 < every centre distance that matters); the pairs never
// interact.
const SPECS = [
  { pos: [0, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
  { pos: [2, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
  { pos: [10, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
  { pos: [12, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
];
const cells = makeShapeCells(SPECS);
const baseSolver = createRigidSolver(cells, { glueEnabled: false, startSleeping: false });
const ref = (i) => rigidJointEndpointRef(i, baseSolver.bodies[i]);
const ep = (i) => ({ i, p: [...baseSolver.bodies[i].pos], r: baseSolver.bodies[i].radius });
const HINGE = {
  a: ref(0), b: ref(1), form: 'hinge',
  attachA: ATTACH_A, axisA: AXIS, attachB: ATTACH_B, axisB: AXIS,
};
const BUILD = {
  glueEnabled: false, startSleeping: false, jointEnabled: false,
  jointCompliance: 0, jointBreakThreshold: 0,
};
const buildHinge = (opts = {}) => createRigidSolver(cells, { ...BUILD, jointAuthored: [HINGE], ...opts });
const jointRow = (j) => [
  j.a, j.b, j.restLength, j.compliance, j.breakThreshold, j.alive ? 1 : 0,
  j.anchorA ? [...j.anchorA] : null, j.anchorB ? [...j.anchorB] : null,
  j.anchorRest ?? null, j.restRelQuat ? [...j.restRelQuat] : null, j.angleLimitRad ?? null,
  j.hingeAxisA ? [...j.hingeAxisA] : null, j.hingeAxisB ? [...j.hingeAxisB] : null,
];
const jointsEqual = (x, y) => JSON.stringify(x.map(jointRow)) === JSON.stringify(y.map(jointRow));

// Rotate body i about the world point `pivot` by quaternion
// q: the hinge-correct way to impose a rotation (position
// and orientation both move).
const rotateAbout = (body, pivot, q) => {
  const rel = vSub(body.pos, pivot);
  const moved = qRot(q, rel);
  body.pos = [pivot[0] + moved[0], pivot[1] + moved[1], pivot[2] + moved[2]];
  body.quat = qMul(q, body.quat);
};

// ── A. parse ─────────────────────────────────────────────────
{
  const one = parseRigidJointAuthored(JSON.stringify([{
    a: ep(0), b: ep(1), form: 'hinge',
    attachA: ATTACH_A, axisA: AXIS, attachB: ATTACH_B, axisB: [0, 0, -2],
  }]));
  check('A1 a valid hinge entry parses with its attach points and axes verbatim',
    one.length === 1 && one[0].form === 'hinge'
    && one[0].attachA.every((v, k) => v === ATTACH_A[k])
    && one[0].axisB[2] === -2,
    JSON.stringify(one));
  check('A2 a hinge entry missing any of the four fields drops',
    parseRigidJointAuthored(JSON.stringify([{ a: ep(0), b: ep(1), form: 'hinge', attachA: ATTACH_A, axisA: AXIS, attachB: ATTACH_B }])).length === 0
    && parseRigidJointAuthored(JSON.stringify([{ a: ep(0), b: ep(1), form: 'hinge', axisA: AXIS, attachB: ATTACH_B, axisB: AXIS }])).length === 0
    && parseRigidJointAuthored(JSON.stringify([{ a: ep(0), b: ep(1), form: 'hinge', attachA: ATTACH_A, attachB: ATTACH_B, axisB: AXIS }])).length === 0);
  check('A3 a zero axis drops the entry (either end)',
    parseRigidJointAuthored(JSON.stringify([{ a: ep(0), b: ep(1), form: 'hinge', attachA: ATTACH_A, axisA: [0, 0, 0], attachB: ATTACH_B, axisB: AXIS }])).length === 0
    && parseRigidJointAuthored(JSON.stringify([{ a: ep(0), b: ep(1), form: 'hinge', attachA: ATTACH_A, axisA: AXIS, attachB: ATTACH_B, axisB: [0, 0, 0] }])).length === 0);
  check('A4 malformed hinge fields drop the entry, never the whole list',
    parseRigidJointAuthored(JSON.stringify([
      { a: ep(0), b: ep(1), form: 'hinge', attachA: [1, 0], axisA: AXIS, attachB: ATTACH_B, axisB: AXIS },
      { a: ep(0), b: ep(1), form: 'hinge', attachA: ATTACH_A, axisA: [0, 'x', 1], attachB: ATTACH_B, axisB: AXIS },
      { a: ep(2), b: ep(3), form: 'hinge', attachA: ATTACH_A, axisA: AXIS, attachB: ATTACH_B, axisB: AXIS },
    ])).length === 1);
  const dup = parseRigidJointAuthored(JSON.stringify([
    { a: ep(0), b: ep(1), form: 'centre' },
    { a: ep(0), b: ep(1), form: 'hinge', attachA: ATTACH_A, axisA: AXIS, attachB: ATTACH_B, axisB: AXIS },
  ]));
  check('A5 the first definition of a pair wins across forms (a later hinge drops)',
    dup.length === 1 && dup[0].form === 'centre');
  const json = serializeRigidJointAuthored([HINGE]);
  const back = parseRigidJointAuthored(json);
  check('A6 a hinge spec round-trips byte-stably through serialize/parse',
    JSON.stringify(back) === JSON.stringify([HINGE]) && serializeRigidJointAuthored(back) === json,
    json);
}

// ── B. condition 1: build + save/restore ─────────────────────
{
  const s = buildHinge();
  check('B1 the hinge builds as one joint', s.joints.length === 1, `${s.joints.length}`);
  const j = s.joints[0];
  check('B2 the built joint carries the authored attach points with rest 0',
    j.anchorA.every((v, k) => near(v, ATTACH_A[k]))
    && j.anchorB.every((v, k) => near(v, ATTACH_B[k]))
    && j.anchorRest === 0);
  check('B3 the built axes are the authored axes, normalised',
    j.hingeAxisA.every((v, k) => near(v, AXIS[k]))
    && j.hingeAxisB.every((v, k) => near(v, AXIS[k])));
  const scaled = createRigidSolver(cells, {
    ...BUILD,
    jointAuthored: [{ ...HINGE, axisA: [0, 0, 2.5], axisB: [0, 0, -0.5] }],
  });
  check('B4 non-unit authored axes are normalised at build (sign kept)',
    scaled.joints[0].hingeAxisA[2] === 1 && scaled.joints[0].hingeAxisB[2] === -1);
  check('B5 a hinge carries NO angle-limit fields, even with the shared angle-limit option set (H4)',
    j.restRelQuat === undefined && j.angleLimitRad === undefined
    && (() => { const s2 = buildHinge({ jointAngleLimitRad: 0.5 }); return s2.joints[0].restRelQuat === undefined && s2.joints[0].angleLimitRad === undefined; })());
  const saved = serializeRigidJointAuthored([HINGE]);
  const restored = createRigidSolver(cells, { ...BUILD, jointAuthored: parseRigidJointAuthored(saved) });
  check('B6 the restored build carries the same joint record as the direct build',
    jointsEqual(s.joints, restored.joints), JSON.stringify(restored.joints.map(jointRow)));
  const disturb = (st) => {
    st.bodies[1].pos[2] += 0.4;
    st.bodies[1].quat = qMul(qAxisAngle([1, 0, 0], 0.3), st.bodies[1].quat);
  };
  disturb(s); disturb(restored);
  runFrames(s, 90); runFrames(restored, 90);
  check('B7 direct and restored builds step bit-identically under the same disturbance',
    identical(snapshot(s), snapshot(restored)));
  check('B8 … and the disturbance is actually resolved (the comparison is not vacuous)',
    vLen(attachDiff(s)) < 0.02 && axisCross(s) < 0.01,
    `diff ${vLen(attachDiff(s))}, cross ${axisCross(s)}`);
}

// ── C. H1: attach-point holding ──────────────────────────────
{
  const on = buildHinge();
  on.bodies[1].pos[2] += 0.6; // along the hinge axis
  runFrames(on, 120);
  const dOn = attachDiff(on);
  const off = createRigidSolver(cells, { ...BUILD });
  off.bodies[1].pos[2] += 0.6;
  runFrames(off, 120);
  const dOff = attachDiff(off);
  check('C1 an AXIAL offset is corrected (no slide along the axis is left)',
    vLen(dOn) < 0.02 && Math.abs(dOn[2]) < 0.02, `diff ${JSON.stringify(dOn)}`);
  check('C2 … and persists without the joint (OFF control)',
    near(vLen(dOff), 0.6, 1e-9), `diff ${JSON.stringify(dOff)}`);

  const onT = buildHinge();
  onT.bodies[1].pos[0] += 0.5; // transverse
  runFrames(onT, 120);
  const dT = attachDiff(onT);
  check('C3 a TRANSVERSE offset is corrected',
    vLen(dT) < 0.02, `diff ${JSON.stringify(dT)}`);
}

// ── D. H2: axis holding ──────────────────────────────────────
{
  const tilt = (st, axis, angle) => { st.bodies[1].quat = qMul(qAxisAngle(axis, angle), st.bodies[1].quat); };
  const on = buildHinge(); tilt(on, [1, 0, 0], 0.3);
  runFrames(on, 120);
  const off = createRigidSolver(cells, { ...BUILD }); tilt(off, [1, 0, 0], 0.3);
  runFrames(off, 120);
  check('D1 a tilt about X is corrected (ON): the world axes re-align',
    axisCross(on) < 0.01 && Math.abs(axisDot(on)) > 0.999,
    `cross ${axisCross(on)}, dot ${axisDot(on)}`);
  check('D2 … and persists without the joint (OFF control)',
    near(axisCross(off), Math.sin(0.3), 1e-6), `cross ${axisCross(off)}`);

  const on2 = buildHinge(); tilt(on2, [0, 1, 0], -0.25);
  runFrames(on2, 120);
  check('D3 a tilt about Y (the second independent transverse direction) is corrected',
    axisCross(on2) < 0.01 && vLen(attachDiff(on2)) < 0.02,
    `cross ${axisCross(on2)}, diff ${vLen(attachDiff(on2))}`);

  // The whole configuration rotated by Q about Y: local
  // frames must rule, not any fixed world axis.
  const Q = qAxisAngle([0, 1, 0], 0.7);
  const rot = buildHinge();
  rot.bodies[0].quat = Q;
  rot.bodies[1].pos = [...qRot(Q, [2, 0, 0])];
  rot.bodies[1].quat = Q;
  tilt(rot, vNorm(qRot(Q, [1, 0, 0])), 0.3);
  runFrames(rot, 120);
  check('D4 the whole configuration rotated: the tilt is still corrected (no world-axis misuse)',
    axisCross(rot) < 0.01 && vLen(attachDiff(rot)) < 0.02,
    `cross ${axisCross(rot)}, diff ${vLen(attachDiff(rot))}`);

  // Antiparallel authored axes: the same hinge (undirected
  // line). Alignment must hold AND the axes must stay
  // antiparallel — the solver may not flip one to match the
  // other's sign.
  const anti = createRigidSolver(cells, {
    ...BUILD,
    jointAuthored: [{ ...HINGE, axisB: [0, 0, -1] }],
  });
  anti.bodies[1].quat = qMul(qAxisAngle([1, 0, 0], 0.3), anti.bodies[1].quat);
  runFrames(anti, 120);
  check('D5 antiparallel authored axes form a working hinge and STAY antiparallel',
    axisCross(anti, [0, 0, -1]) < 0.01 && axisDot(anti, [0, 0, -1]) < -0.999,
    `cross ${axisCross(anti, [0, 0, -1])}, dot ${axisDot(anti, [0, 0, -1])}`);
}

// ── E. H3 + H4: rotation about the axis stays free ───────────
{
  const SPIN = 0.8;
  const spun = buildHinge();
  rotateAbout(spun.bodies[1], [1, 0, 0], qAxisAngle([0, 0, 1], SPIN));
  check('E1 the imposed spin is observable before stepping (marker angle = the imposed angle)',
    near(spinAngle(spun), SPIN, 1e-9), `angle ${spinAngle(spun)}`);
  runFrames(spun, 120);
  check('E2 the spin is KEPT under the hinge (not pulled back to the initial angle)',
    near(spinAngle(spun), SPIN, 0.02), `angle ${spinAngle(spun)}`);
  check('E3 … while the attach points and axes stay bound',
    vLen(attachDiff(spun)) < 0.02 && axisCross(spun) < 0.01,
    `diff ${vLen(attachDiff(spun))}, cross ${axisCross(spun)}`);

  const combo = buildHinge();
  rotateAbout(combo.bodies[1], [1, 0, 0], qAxisAngle([0, 0, 1], SPIN));
  rotateAbout(combo.bodies[1], [1, 0, 0], qAxisAngle([1, 0, 0], 0.25));
  runFrames(combo, 120);
  check('E4 spin + transverse tilt: the tilt is corrected AND the spin is kept (H2 x H3)',
    axisCross(combo) < 0.01 && vLen(attachDiff(combo)) < 0.02 && near(spinAngle(combo), SPIN, 0.03),
    `cross ${axisCross(combo)}, diff ${vLen(attachDiff(combo))}, angle ${spinAngle(combo)}`);
}

// ── G. H5: degenerate input and cut references ───────────────
{
  const cut = createRigidSolver(cells, {
    ...BUILD,
    jointAuthored: [{ ...HINGE, b: { index: 1, centroid: [2.25, 0, 0], radius: 0.3 } }],
  });
  check('G1 an identity mismatch cuts a hinge reference like any other form (J-16)',
    cut.joints.length === 0, `${cut.joints.length}`);

  const broken = buildHinge();
  broken.joints[0].hingeAxisB = [0, 0, 0]; // hand-degenerated after build
  broken.bodies[1].quat = qMul(qAxisAngle([1, 0, 0], 0.3), broken.bodies[1].quat);
  broken.bodies[1].pos[2] += 0.4;
  runFrames(broken, 60);
  const finite = broken.bodies.every((b) => [...b.pos, ...b.quat].every(Number.isFinite));
  check('G2 a zeroed axis never produces NaN (the state stays finite)', finite);
  check('G3 … the alignment stays inert (no world axis is borrowed): the tilt persists',
    near(axisCross(broken), Math.sin(0.3), 0.01), `cross ${axisCross(broken)}`);
  check('G4 … while the point constraint still binds the attach points',
    vLen(attachDiff(broken)) < 0.05, `diff ${vLen(attachDiff(broken))}`);
}

// ── H. H6: compliance and lambda bookkeeping ─────────────────
{
  const rigid = buildHinge();
  rigid.bodies[1].pos[0] += 0.5;
  runFrames(rigid, 3);
  const soft = buildHinge({ jointCompliance: 0.005 });
  soft.bodies[1].pos[0] += 0.5;
  runFrames(soft, 3);
  const rRigid = vLen(attachDiff(rigid));
  const rSoft = vLen(attachDiff(soft));
  check('H1 compliance softens the response under the same input (J-14)',
    rSoft > rRigid + 0.05 && rSoft < 0.5,
    `rigid ${rRigid}, soft ${rSoft}`);
  runFrames(soft, 3000);
  check('H2 the soft hinge still converges given time (compliance is not breakage)',
    vLen(attachDiff(soft)) < 0.02, `diff ${vLen(attachDiff(soft))}`);

  const HINGE2 = { ...HINGE, a: ref(2), b: ref(3) };
  const lam = (j) => vLen(j.hingeLambda) + Math.abs(j.hingeLambdaAngle);
  // A compliant pair converges gradually, so its accumulator
  // is still active after several frames; the undisturbed
  // pair's constraint value is exactly zero throughout, so
  // its accumulator must stay exactly zero.
  const twoSoft = createRigidSolver(cells, { ...BUILD, jointCompliance: 0.005, jointAuthored: [HINGE, HINGE2] });
  twoSoft.bodies[1].pos[0] += 0.5; // disturb only the first pair
  runFrames(twoSoft, 10);
  check('H3 two hinges keep separate lambda accumulators (only the disturbed one accumulates)',
    twoSoft.joints.length === 2 && lam(twoSoft.joints[0]) > 1e-3 && lam(twoSoft.joints[1]) === 0,
    `lam0 ${lam(twoSoft.joints[0])}, lam1 ${lam(twoSoft.joints[1])}`);
  const two = createRigidSolver(cells, { ...BUILD, jointAuthored: [HINGE, HINGE2] });
  two.bodies[1].pos[0] += 0.5;
  runFrames(two, 240);
  check('H4 a settled hinge’s accumulator returns to ~0 (no leakage across steps)',
    lam(two.joints[0]) < 1e-6, `lam0 ${lam(two.joints[0])}`);
}

console.log(failures === 0 ? `\nALL PASS (${checks} checks)` : `\n${failures} FAILURES of ${checks} checks`);
process.exit(failures === 0 ? 0 : 1);
