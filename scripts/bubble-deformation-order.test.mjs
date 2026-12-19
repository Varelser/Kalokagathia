// Dedicated tests for #447 BUBBLE-DEFORMATION-ORDER: a bubble
// carries its underwater deformation history Q (Q <- F Q F^T,
// F = I + dt * L) across the classification transition into
// foam, and the ORDER of the deformation stays readable in
// the projected principal axis. Pins: the registration's
// verified core (shears X, Y: X->Y gives Q = [[2,3],[3,5]],
// Y->X gives [[5,3],[3,2]] — same eigenvalues, axes split to
// opposite sides of the diagonal) in the layer-B scene (flat
// surface, bubble at the origin, analytic shears, a final
// zero-gradient step at which the transition happens); the
// three controls (current gradient only / time-sum of
// gradients only / Q reset at the transition), in all of
// which the order difference must vanish; the gradient fetch
// at an arbitrary position (the APIC B * D^-1 form, exact
// for affine fields); the singular-history exclusions
// (non-finite, degenerate, ill-conditioned); the rotational
// carry; and the phase discipline. No existing behaviour is
// touched: the module's inputs are byte-identical after use.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const B = await loadFile('lib/bubbleDeformationOrder.ts');

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const sameArray = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

// The registration's test shears, embedded in the x-y plane
// (the layer-B tangent plane; z is the surface normal):
// X: L has d(vx)/dy = 1; Y: L has d(vy)/dx = 1. dt = 1, so
// F_X = [[1,1,0],[0,1,0],[0,0,1]], F_Y = [[1,0,0],[1,1,0],[0,0,1]].
const LX = [0, 1, 0, 0, 0, 0, 0, 0, 0];
const LY = [0, 0, 0, 1, 0, 0, 0, 0, 0];
const LZERO = [0, 0, 0, 0, 0, 0, 0, 0, 0];
const NORMAL_Z = [0, 0, 1];

/** Run the layer-B history for one particle: shears in the
 *  given order, then the zero-gradient step, then the
 *  transition (projection) with the deterministic basis. */
function layerB(order) {
  const st = B.createBubbleDeformationState(1);
  B.bubbleDeformationSpawn(st, 0);
  for (const L of order) B.bubbleDeformationStep(st, 0, L, 1);
  B.bubbleDeformationStep(st, 0, LZERO, 1);
  const basis = B.bubbleDeformationTangentBasis(NORMAL_Z);
  const before = B.bubbleDeformationRead(st, 0);
  B.bubbleDeformationProject(st, 0, NORMAL_Z, basis.u, basis.v);
  const after = B.bubbleDeformationRead(st, 0);
  return { st, before, after };
}

// ── Case 1: spawn and single-step mechanics ─────────────────
{
  const st = B.createBubbleDeformationState(2);
  check('spawn returns true', B.bubbleDeformationSpawn(st, 0) === true);
  const r0 = B.bubbleDeformationRead(st, 0);
  check('spawn: Q is the identity', sameArray(r0.q, [1, 0, 0, 1, 0, 1]));
  check('spawn: phase is BUBBLE, untainted', r0.phase === B.BUBBLE_PHASE_BUBBLE && r0.tainted === false);
  check('spawn: no tangent reading yet', r0.tanQ === null && r0.axisAngle === null);
  const grad = Float64Array.from(LX);
  const gradBefore = Float64Array.from(grad);
  check('step returns true', B.bubbleDeformationStep(st, 0, grad, 1) === true);
  const r1 = B.bubbleDeformationRead(st, 0);
  // Q = F_X * F_X^T = [[2,1,0],[1,1,0],[0,0,1]].
  check('one X step: Q = [[2,1],[1,1]] embedded', sameArray(r1.q, [2, 1, 0, 1, 0, 1]));
  check('step does not mutate the gradient input', sameArray(grad, gradBefore));
  check('step on an EMPTY slot returns false', B.bubbleDeformationStep(st, 1, LX, 1) === false);
  check('spawn out of range returns false', B.bubbleDeformationSpawn(st, 5) === false);
}

// ── Case 2: the layer-B scene — the order survives ──────────
const xy = layerB([LX, LY]);
const yx = layerB([LY, LX]);
{
  // Q before the transition (registration §1, hand-verified).
  check('X->Y: Q = [[2,3],[3,5]] embedded', sameArray(xy.before.q, [2, 3, 0, 5, 0, 1]));
  check('Y->X: Q = [[5,3],[3,2]] embedded', sameArray(yx.before.q, [5, 3, 0, 2, 0, 1]));
  check('both histories untainted', xy.before.tainted === false && yx.before.tainted === false);
  // Same eigenvalues: (7 ± sqrt(45)) / 2 and 1.
  const lam = [(7 + Math.sqrt(45)) / 2, 1, (7 - Math.sqrt(45)) / 2];
  check('X->Y eigenvalues match the prediction',
    xy.before.qEigenvalues.every((v, i) => approx(v, lam[i], 1e-9)));
  check('Y->X eigenvalues match the prediction',
    yx.before.qEigenvalues.every((v, i) => approx(v, lam[i], 1e-9)));
  check('det Q = 1 for both orders', approx(xy.before.qDeterminant, 1) && approx(yx.before.qDeterminant, 1));
  // After the transition.
  check('X->Y: projected Q = [2,3,5]', sameArray(xy.after.tanQ, [2, 3, 5]));
  check('Y->X: projected Q = [5,3,2]', sameArray(yx.after.tanQ, [5, 3, 2]));
  check('phase is FOAM after the transition',
    xy.after.phase === B.BUBBLE_PHASE_FOAM && yx.after.phase === B.BUBBLE_PHASE_FOAM);
  check('det of the projection is 1 for both', approx(xy.after.determinant, 1) && approx(yx.after.determinant, 1));
  check('integrated brightness equated (normalised det = 1)',
    xy.after.integratedBrightness === 1 && yx.after.integratedBrightness === 1);
  check('normalised form equals the raw form here (det already 1)',
    sameArray(xy.after.normalized, [2, 3, 5]) && sameArray(yx.after.normalized, [5, 3, 2]));
  // The axes split to opposite sides of the diagonal (pi/4).
  const diag = Math.PI / 4;
  check('X->Y axis is above the diagonal', xy.after.axisAngle > diag);
  check('Y->X axis is below the diagonal', yx.after.axisAngle < diag);
  check('axes are mirror images across the diagonal',
    approx(xy.after.axisAngle + yx.after.axisAngle, Math.PI / 2));
  check('axis angles match the hand values',
    approx(xy.after.axisAngle, Math.atan((1 + Math.sqrt(5)) / 2))
    && approx(yx.after.axisAngle, Math.atan((Math.sqrt(5) - 1) / 2)));
  check('the order difference is large and readable',
    Math.abs(xy.after.axisAngle - yx.after.axisAngle) > 0.4);
  check('projected eigenvalues agree across orders',
    xy.after.eigenvalues.every((v, i) => approx(v, yx.after.eigenvalues[i], 1e-9)));
  check('neither reading is isotropic', xy.after.isotropic === false && yx.after.isotropic === false);
}

// ── Case 3: control A — current gradient only ───────────────
// The transition happens at the zero-gradient step; a reader
// that keeps only the CURRENT gradient sees the identity and
// has no axis, for either order.
{
  const angles = [];
  for (const order of [[LX, LY], [LY, LX]]) {
    void order;
    const st = B.createBubbleDeformationState(1);
    B.bubbleDeformationSpawn(st, 0);
    B.bubbleDeformationStep(st, 0, LZERO, 1);
    const basis = B.bubbleDeformationTangentBasis(NORMAL_Z);
    B.bubbleDeformationProject(st, 0, NORMAL_Z, basis.u, basis.v);
    const r = B.bubbleDeformationRead(st, 0);
    check('control A: projection of the current gradient alone is the identity',
      sameArray(r.tanQ, [1, 0, 1]));
    angles.push(r.axisAngle);
  }
  check('control A: no axis for either order (order difference vanishes)',
    angles[0] === null && angles[1] === null);
}

// ── Case 4: control B — time-sum of gradients only ──────────
// Addition commutes, so the accumulated symmetric gradient
// sum is identical for both orders and the axis it implies
// is the same (exactly on the diagonal).
{
  const sums = [];
  for (const order of [[LX, LY], [LY, LX]]) {
    const s = [0, 0, 0, 0]; // [xx, xy, yy] of sum dt * (L + L^T), x-y plane
    for (const L of order) {
      s[0] += 2 * L[0]; s[1] += L[1] + L[3]; s[2] += 2 * L[4];
    }
    sums.push(s);
  }
  check('control B: the time-sums are identical across orders', sameArray(sums[0], sums[1]));
  const a0 = B.bubbleDeformationAxisFromSecondMoment(1 + sums[0][0], sums[0][1], 1 + sums[0][2]);
  const a1 = B.bubbleDeformationAxisFromSecondMoment(1 + sums[1][0], sums[1][1], 1 + sums[1][2]);
  check('control B: the implied axes agree exactly (order difference vanishes)',
    a0.angle === a1.angle && approx(a0.angle, Math.PI / 4));
}

// ── Case 5: control C — Q reset at the transition ───────────
{
  const angles = [];
  for (const order of [[LX, LY], [LY, LX]]) {
    const st = B.createBubbleDeformationState(1);
    B.bubbleDeformationSpawn(st, 0);
    for (const L of order) B.bubbleDeformationStep(st, 0, L, 1);
    B.bubbleDeformationSpawn(st, 0); // the reset: history dropped at the transition
    B.bubbleDeformationStep(st, 0, LZERO, 1);
    const basis = B.bubbleDeformationTangentBasis(NORMAL_Z);
    B.bubbleDeformationProject(st, 0, NORMAL_Z, basis.u, basis.v);
    const r = B.bubbleDeformationRead(st, 0);
    check('control C: the reset projection is the identity', sameArray(r.tanQ, [1, 0, 1]));
    angles.push(r.axisAngle);
  }
  check('control C: no axis for either order (order difference vanishes)',
    angles[0] === null && angles[1] === null);
}

// ── Case 6: the gradient fetch at an arbitrary position ─────
{
  const n = 4;
  const A = [0.3, -0.7, 0.1, 0.2, 0.5, -0.4, -0.1, 0.6, 0.9];
  const b = [1, 2, 3];
  const field = new Float32Array(n * n * n * 3);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const cell = (z * n + y) * n + x;
    const p = [x, y, z];
    for (let r = 0; r < 3; r++) {
      field[cell * 3 + r] = A[r * 3] * p[0] + A[r * 3 + 1] * p[1] + A[r * 3 + 2] * p[2] + b[r];
    }
  }
  const fieldBefore = Float32Array.from(field);
  const g = B.bubbleDeformationGradientAt(field, n, 1.3, 1.7, 0.6);
  // The B * D^-1 form is exact for an affine field in exact
  // arithmetic; the field itself is Float32Array, so the
  // recovered gradient is pinned to float32 field precision.
  check('affine field: the fetch reproduces the gradient to field precision',
    g !== null && A.every((v, i) => approx(g[i], v, 1e-6)));
  check('the fetch does not mutate the field', sameArray(field, fieldBefore));
  const g2 = B.bubbleDeformationGradientAt(field, n, 0.25, 2.5, 2.6);
  check('affine field: same gradient at a second position',
    g2 !== null && A.every((v, i) => approx(g2[i], v, 1e-6)));
  const zero = B.bubbleDeformationGradientAt(new Float32Array(n * n * n * 3), n, 1.5, 1.5, 1.5);
  check('zero field: zero gradient', zero !== null && zero.every((v) => v === 0));
  const onNode = B.bubbleDeformationGradientAt(field, n, 2, 2, 2);
  check('exactly on a node: the stencil collapses to the zero matrix (flip3d choice)',
    onNode !== null && onNode.every((v) => v === 0));
  check('fully out of domain: null', B.bubbleDeformationGradientAt(field, n, -5, 0.5, 0.5) === null);
}

// ── Case 7: singular histories are excluded, with causes ────
{
  const st = B.createBubbleDeformationState(3);
  // Non-finite input: refused, Q stays the last finite one.
  B.bubbleDeformationSpawn(st, 0);
  const bad = [0, Number.NaN, 0, 0, 0, 0, 0, 0, 0];
  check('non-finite gradient: step refused', B.bubbleDeformationStep(st, 0, bad, 1) === false);
  const rBad = B.bubbleDeformationRead(st, 0);
  check('non-finite gradient: tainted NONFINITE, Q untouched',
    rBad.tainted === true && rBad.taintReason === B.BUBBLE_TAINT_NONFINITE
    && sameArray(rBad.q, [1, 0, 0, 1, 0, 1]));
  // Singular F: L = diag(-1,0,0), dt = 1 gives F = diag(0,1,1).
  B.bubbleDeformationSpawn(st, 1);
  const sing = [-1, 0, 0, 0, 0, 0, 0, 0, 0];
  check('singular F: step applied', B.bubbleDeformationStep(st, 1, sing, 1) === true);
  const rSing = B.bubbleDeformationRead(st, 1);
  check('singular F: Q collapses to diag(0,1,1)',
    sameArray(rSing.q, [0, 0, 0, 1, 0, 1]));
  check('singular F: tainted DEGENERATE',
    rSing.tainted === true && rSing.taintReason === B.BUBBLE_TAINT_DEGENERATE);
  const basis = B.bubbleDeformationTangentBasis(NORMAL_Z);
  check('a tainted history still transitions (the flag, not the read, excludes it)',
    B.bubbleDeformationProject(st, 1, NORMAL_Z, basis.u, basis.v) === true
    && B.bubbleDeformationRead(st, 1).tainted === true);
  // Ill-conditioned: repeated huge shear.
  B.bubbleDeformationSpawn(st, 2);
  const huge = [0, 1e5, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 4; k++) B.bubbleDeformationStep(st, 2, huge, 1);
  const rHuge = B.bubbleDeformationRead(st, 2);
  check('repeated huge shear: tainted CONDITION',
    rHuge.tainted === true && rHuge.taintReason === B.BUBBLE_TAINT_CONDITION);
  check('repeated huge shear: Q itself stays finite',
    rHuge.q.every(Number.isFinite));
}

// ── Case 8: the rotational carry ────────────────────────────
{
  const { st, after } = layerB([LX, LY]);
  const detBefore = after.determinant;
  check('carry returns true on a FOAM particle', B.bubbleDeformationCarry(st, 0, 0.3) === true);
  const r = B.bubbleDeformationRead(st, 0);
  check('carry rotates the axis by the angle', approx(r.axisAngle, after.axisAngle + 0.3));
  check('carry preserves the determinant and eigenvalues',
    approx(r.determinant, detBefore) && r.eigenvalues.every((v, i) => approx(v, after.eigenvalues[i])));
  const stB = B.createBubbleDeformationState(1);
  B.bubbleDeformationSpawn(stB, 0);
  check('carry on a BUBBLE particle returns false', B.bubbleDeformationCarry(stB, 0, 0.3) === false);
}

// ── Case 9: the deterministic tangent basis ─────────────────
{
  const b1 = B.bubbleDeformationTangentBasis([0, 0, 1]);
  check('basis for +z: u = +x, v = +y',
    sameArray(b1.u, [1, 0, 0]) && sameArray(b1.v, [0, 1, 0]));
  const b2 = B.bubbleDeformationTangentBasis([0, 0, 1]);
  check('basis is deterministic', sameArray(b1.u, b2.u) && sameArray(b1.v, b2.v));
  const n = [1, 2, 3];
  const nl = Math.hypot(...n);
  const nn = n.map((v) => v / nl);
  const b3 = B.bubbleDeformationTangentBasis(n);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
  ];
  check('basis is orthonormal and u x v = normal',
    approx(dot(b3.u, nn), 0, 1e-12) && approx(dot(b3.v, nn), 0, 1e-12)
    && approx(dot(b3.u, b3.v), 0, 1e-12)
    && cross(b3.u, b3.v).every((v, i) => approx(v, nn[i], 1e-12)));
  check('zero normal: null', B.bubbleDeformationTangentBasis([0, 0, 0]) === null);
  check('non-finite normal: null', B.bubbleDeformationTangentBasis([Number.NaN, 0, 0]) === null);
}

// ── Case 10: isotropic histories have no axis ───────────────
{
  const st = B.createBubbleDeformationState(1);
  B.bubbleDeformationSpawn(st, 0);
  const expand = [0.5, 0, 0, 0, 0.5, 0, 0, 0, 0.5];
  for (let k = 0; k < 3; k++) B.bubbleDeformationStep(st, 0, expand, 1);
  const basis = B.bubbleDeformationTangentBasis(NORMAL_Z);
  B.bubbleDeformationProject(st, 0, NORMAL_Z, basis.u, basis.v);
  const r = B.bubbleDeformationRead(st, 0);
  check('uniform expansion: the projection is a multiple of the identity',
    approx(r.tanQ[0], r.tanQ[2]) && r.tanQ[1] === 0);
  check('uniform expansion: isotropic, no axis read',
    r.isotropic === true && r.axisAngle === null && r.axisVector === null);
  check('uniform expansion: untainted', r.tainted === false);
}

// ── Case 11: phase discipline and determinism ───────────────
{
  const st = B.createBubbleDeformationState(1);
  const basis = B.bubbleDeformationTangentBasis(NORMAL_Z);
  check('project on an EMPTY slot returns false',
    B.bubbleDeformationProject(st, 0, NORMAL_Z, basis.u, basis.v) === false);
  B.bubbleDeformationSpawn(st, 0);
  check('project with a degenerate basis returns false and changes nothing',
    B.bubbleDeformationProject(st, 0, NORMAL_Z, [1, 0, 0], [2, 0, 0]) === false
    && B.bubbleDeformationRead(st, 0).phase === B.BUBBLE_PHASE_BUBBLE);
  check('project with a scaled basis reads the same as the unit basis',
    B.bubbleDeformationProject(st, 0, NORMAL_Z, [2, 0, 0], [0, 3, 0]) === true
    && sameArray(B.bubbleDeformationRead(st, 0).tanQ, [1, 0, 1]));
  check('a second project returns false',
    B.bubbleDeformationProject(st, 0, NORMAL_Z, basis.u, basis.v) === false);
  check('a step after the transition returns false',
    B.bubbleDeformationStep(st, 0, LX, 1) === false);
  // Determinism: the whole layer-B run, twice, byte-identical.
  const run = () => {
    const s = B.createBubbleDeformationState(3);
    B.bubbleDeformationSpawn(s, 0);
    B.bubbleDeformationSpawn(s, 1);
    for (const L of [LX, LY, LZERO]) B.bubbleDeformationStep(s, 0, L, 1);
    for (const L of [LY, LX, LZERO]) B.bubbleDeformationStep(s, 1, L, 1);
    const bb = B.bubbleDeformationTangentBasis(NORMAL_Z);
    B.bubbleDeformationProject(s, 0, NORMAL_Z, bb.u, bb.v);
    B.bubbleDeformationProject(s, 1, NORMAL_Z, bb.u, bb.v);
    return s;
  };
  const s1 = run();
  const s2 = run();
  check('determinism: two full runs are byte-identical',
    sameArray(s1.q, s2.q) && sameArray(s1.tanQ, s2.tanQ));
  check('an untouched particle stays EMPTY',
    B.bubbleDeformationRead(s1, 2).phase === B.BUBBLE_PHASE_EMPTY);
}

console.log(`bubble-deformation-order: ${pass} pass / ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
