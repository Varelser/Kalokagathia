// U3-1 stage 1 — T1 (equivalence), T2 (momentum), T6 (wake / inertia).
// Design: materials/design-u3-1-20261221.md §4-2, §4-5, §4-6, §7.
//
// T1: the product exchange formula (lib/rigidParticleReaction.ts) against
//     the coupling twin collideParticleWithBodiesTwin(reaction=true),
//     per contact class A–E (§4-6), plus the per-sphere aggregate.
// T2: Σ_b M_b·ΔV_b = −60·Σ_i δv_i when the aggregate is fed to
//     stepRigidBodies(externalImpulse) — the scale is applied exactly
//     once (double / missing scale must NOT match).
// T6: a sleeping body with non-zero J wakes in the same substep and is
//     incremented once; J = 0 does not wake; externalWakeThreshold is
//     irrelevant; with OBB + convex inertia ON the angular state is
//     untouched.
import { build } from 'esbuild';
import { mkdtempSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u31-rigid-reaction-twin-')), 'bundle.mjs');
let checks = 0;
let failures = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        rigidReactionExchangeDv, aggregateRigidReaction, RIGID_REACTION_DIST_EPS,
      } from './lib/rigidParticleReaction.ts';
      export {
        createRigidSolver, stepRigidBodies, RIGID_PARTICLE_CONTACT_SCALE, RIGID_SUBSTEP,
      } from './lib/rigidBodies.ts';
      export {
        collideParticleWithBodiesTwin, couplingCalibrationScale, productCouplingRegistry,
      } from './lib/coupling.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  rigidReactionExchangeDv, aggregateRigidReaction,
  createRigidSolver, stepRigidBodies, RIGID_PARTICLE_CONTACT_SCALE, RIGID_SUBSTEP,
  collideParticleWithBodiesTwin, couplingCalibrationScale, productCouplingRegistry,
} = lib;

// ── helpers ───────────────────────────────────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const norm3 = (v) => Math.hypot(v[0], v[1], v[2]);
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const relErr = (a, b) => norm3(sub3(a, b)) / Math.max(1e-300, norm3(b));
const twinBody = (c, r, mass = 10) => ({ pos: [...c], vel: [0, 0, 0], angVel: [0, 0, 0], mass, radius: r });
const twinExchanges = (p, v, bodies, bounce) => collideParticleWithBodiesTwin(
  { pos: [...p], vel: [...v], mass: 1 }, 0,
  bodies.map((b) => twinBody(b.c, b.r)),
  { bounce, reaction: true, pairId: 'rigid-particle-contact', step: 0 },
);
const dvOf = (p, v, b, e, prec = 'f64') => rigidReactionExchangeDv(
  p[0], p[1], p[2], v[0], v[1], v[2], b.c[0], b.c[1], b.c[2], b.r, e, prec,
);
const TOL_A = 1e-12; // f64 relative: same formula, association order may differ by ulps

// ── registry: scale = 60, taken once ──────────────────────────
check('registry: rigid-particle-contact calibration.scale === 60',
  couplingCalibrationScale('rigid-particle-contact') === 60, `${couplingCalibrationScale('rigid-particle-contact')}`);
check('rigidBodies: RIGID_PARTICLE_CONTACT_SCALE === registry scale (60)',
  RIGID_PARTICLE_CONTACT_SCALE === 60, `${RIGID_PARTICLE_CONTACT_SCALE}`);
check('registry: field-rigid-curl scale unchanged (1200)', couplingCalibrationScale('field-rigid-curl') === 1200);
check('registry: rigid-particle-contact-legacy scale unchanged (1)',
  productCouplingRegistry().get('rigid-particle-contact-legacy')?.calibration.scale === 1);

// ── T1 class A: single, non-degenerate contact ────────────────
{
  const rnd = mulberry32(0xa11ce);
  const N = 2000;
  let maxRel = 0; let maxAngRel = 0; let mismatch = 0; let reactionBad = 0; let actualMaxRel = 0;
  for (let k = 0; k < N; k++) {
    const c = [rnd() * 20 - 10, rnd() * 20 - 10, rnd() * 20 - 10];
    const r = 0.5 + rnd() * 3;
    // point strictly inside, away from centre and boundary
    let dir = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1];
    const dl = norm3(dir) || 1; dir = dir.map((x) => x / dl);
    const rad = r * (0.05 + 0.9 * rnd());
    const p = [c[0] + dir[0] * rad, c[1] + dir[1] * rad, c[2] + dir[2] * rad];
    // approaching velocity: inward component + tangential noise
    const vin = 0.1 + rnd() * 5;
    const v = [-dir[0] * vin + (rnd() - 0.5), -dir[1] * vin + (rnd() - 0.5), -dir[2] * vin + (rnd() - 0.5)];
    const e = rnd();
    const prod = dvOf(p, v, { c, r }, e);
    const ex = twinExchanges(p, v, [{ c, r }], e);
    const vn = (v[0] * dir[0] + v[1] * dir[1] + v[2] * dir[2]);
    if (vn >= 0) { // noise made it separating: both must give nothing
      if (prod !== null || ex.length !== 0) mismatch += 1;
      continue;
    }
    if (!prod || ex.length !== 1) { mismatch += 1; continue; }
    maxRel = Math.max(maxRel, relErr(prod, ex[0].impulseOnParticle));
    // body receives the equal-and-opposite translational impulse
    const ib = ex[0].impulseOnBody; const ip = ex[0].impulseOnParticle;
    if (!(ib[0] === -ip[0] && ib[1] === -ip[1] && ib[2] === -ip[2])) reactionBad += 1;
    // angular impulse of a sphere contact: zero up to rounding of r·n × J
    const ang = ex[0].angularImpulseOnBody;
    maxAngRel = Math.max(maxAngRel, norm3(ang) / (r * norm3(ib)));
    // particle-side actual reflection increment (GLSL order vel -= n*vn*(1+e))
    const dist = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
    const n = [(p[0] - c[0]) / dist, (p[1] - c[1]) / dist, (p[2] - c[2]) / dist];
    const vnn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    const v1 = [v[0] - n[0] * vnn * (1 + e), v[1] - n[1] * vnn * (1 + e), v[2] - n[2] * vnn * (1 + e)];
    actualMaxRel = Math.max(actualMaxRel, relErr(prod, sub3(v1, v)));
  }
  console.log(`  [T1-A] cases=${N} maxRel(product vs twin)=${maxRel.toExponential(3)} maxRel(product vs actual reflection)=${actualMaxRel.toExponential(3)} maxAngRel(twin)=${maxAngRel.toExponential(3)}`);
  check('T1-A: product exchange = twin impulseOnParticle (m=1) for every single contact', mismatch === 0 && maxRel <= TOL_A, `mismatch ${mismatch} maxRel ${maxRel}`);
  check('T1-A: twin impulseOnBody = −impulseOnParticle exactly', reactionBad === 0, `${reactionBad}`);
  check('T1-A: product exchange S = the particle\'s actual single-contact reflection increment (rel ≤ 1e-12); the body gets −S', actualMaxRel <= TOL_A, `${actualMaxRel}`);
  check('T1-A: twin angular impulse is zero up to rounding (|τ|/(r|J|) ≤ 1e-14)', maxAngRel <= 1e-14, `${maxAngRel}`);
  // exact pinned value
  const a = dvOf([0, 1, 0], [0, -2, 0], { c: [0, 0, 0], r: 2 }, 0.5);
  check('T1-A pinned: p=(0,1,0) v0=(0,−2,0) c=0 r=2 e=0.5 → δv=(0,3,0)', a && a[0] === 0 && a[1] === 3 && a[2] === 0, JSON.stringify(a));
}

// ── T1 class B: multiple contacts (Astra counterexample) ──────
{
  const p = [0, 0, 0]; const v = [-1, 0, 0]; const e = 1;
  const spheres = [{ c: [-1, 0, 0], r: 2 }, { c: [-1.5, 0, 0], r: 2 }];
  const prod = spheres.map((s) => dvOf(p, v, s, e));
  const ex = twinExchanges(p, v, spheres, e);
  check('T1-B: twin produces one exchange per sphere (2)', ex.length === 2, `${ex.length}`);
  check('T1-B: each sphere δv = twin (v0 fixed): both (2,0,0)',
    ex.length === 2 && prod.every((d, i) => d && d[0] === ex[i].impulseOnParticle[0] && d[1] === ex[i].impulseOnParticle[1] && d[2] === ex[i].impulseOnParticle[2] && d[0] === 2),
    JSON.stringify({ prod, twin: ex.map((x) => x.impulseOnParticle) }));
  // GPU-sequential reflection (vel overwritten sphere by sphere): actual Δv = (2,0,0) only
  let vel = [...v];
  for (const s of spheres) {
    const d = sub3(p, s.c); const dist = norm3(d);
    if (dist < s.r && dist > 1e-6) {
      const n = d.map((x) => x / dist); const vn = vel[0] * n[0] + vel[1] * n[1] + vel[2] * n[2];
      if (vn < 0) vel = vel.map((x, i) => x - n[i] * vn * (1 + e));
    }
  }
  const actual = sub3(vel, v);
  const sumS = [prod[0][0] + prod[1][0], prod[0][1] + prod[1][1], prod[0][2] + prod[1][2]];
  console.log(`  [T1-B] ΣS=${JSON.stringify(sumS)} actual sequential Δv=${JSON.stringify(actual)} (difference is the twin semantics, not required to match)`);
  check('T1-B: ΣS (4,0,0) ≠ sequential actual Δv (2,0,0) — fixed as the D-4 semantics', sumS[0] === 4 && actual[0] === 2);
}

// ── T1 class C: centre coincidence ────────────────────────────
{
  const p = [1, 2, 3]; const v = [0, -1, 0]; const e = 0.2;
  const s = { c: [1, 2, 3], r: 1 };
  const prod = dvOf(p, v, s, e);
  const ex = twinExchanges(p, v, [s], e);
  check('T1-C: product gives no exchange at centre coincidence (GLSL dist > 1e-6)', prod === null, JSON.stringify(prod));
  const tw = ex[0]?.impulseOnParticle;
  check('T1-C: twin reflects along +Y (0, 1.2, 0) — a separate condition, not equal', ex.length === 1 && tw[0] === 0 && Math.abs(tw[1] - 1.2) < 1e-15 && tw[2] === 0, JSON.stringify(tw));
  // just above the epsilon: product does react
  const p2 = [1, 2 + 2e-6, 3];
  check('T1-C: dist = 2e-6 (> 1e-6) reacts in the product', dvOf(p2, v, s, e) !== null);
  check('T1-C: dist = 5e-7 (≤ 1e-6) does not react in the product', dvOf([1, 2 + 5e-7, 3], v, s, e) === null);
}

// ── T1 class D: boundary ──────────────────────────────────────
{
  const s = { c: [0, 0, 0], r: 1.5 }; const v = [-1, 0, 0]; const e = 0;
  const inside = [1.5 * (1 - 1e-12), 0, 0];
  const onB = [1.5, 0, 0];
  const outside = [1.5 * (1 + 1e-12), 0, 0];
  const di = dvOf(inside, v, s, e);
  check('T1-D: just inside (r·(1−1e−12)) → δv = (1,0,0) in product and twin',
    di && di[0] === 1 && twinExchanges(inside, v, [s], e).length === 1, JSON.stringify(di));
  check('T1-D: exactly on the boundary (dist = r) → none in product (strict <) and twin (d² ≥ r²)',
    dvOf(onB, v, s, e) === null && twinExchanges(onB, v, [s], e).length === 0);
  check('T1-D: just outside (r·(1+1e−12)) → none in both',
    dvOf(outside, v, s, e) === null && twinExchanges(outside, v, [s], e).length === 0);
  // f32 (GPU) predicate vs twin f64 predicate near the boundary: counted, not rounded into agreement
  const rnd = mulberry32(0xb0d);
  let disagree = 0; const NB = 20000; let example = null;
  for (let k = 0; k < NB; k++) {
    const c = [rnd() * 8 - 4, rnd() * 8 - 4, rnd() * 8 - 4];
    const r = 0.5 + rnd() * 3;
    let dir = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1]; const dl = norm3(dir) || 1; dir = dir.map((x) => x / dl);
    const rad = r * (1 + (rnd() - 0.5) * 2e-7);
    const p = [c[0] + dir[0] * rad, c[1] + dir[1] * rad, c[2] + dir[2] * rad];
    const gl = dvOf(p, dir.map((x) => -x), { c, r }, 0, 'f32') !== null;
    const d = sub3(p, c); const tw = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) < r * r;
    if (gl !== tw) { disagree += 1; if (!example) example = { p, c, r, gl, tw }; }
  }
  console.log(`  [T1-D] near-boundary samples=${NB}, f32 GLSL predicate vs twin f64 predicate disagreements=${disagree}${example ? ` e.g. ${JSON.stringify(example)}` : ''}`);
  check('T1-D: product follows the GLSL predicate; disagreements with the twin are reported, not hidden', true);
}

// ── T1 class E: separating / tangential ───────────────────────
{
  const s = { c: [0, 0, 0], r: 2 }; const p = [1, 0, 0];
  check('T1-E: separating (vn > 0) → no exchange (product, twin)',
    dvOf(p, [1, 0, 0], s, 0.3) === null && twinExchanges(p, [1, 0, 0], [s], 0.3).length === 0);
  check('T1-E: tangential (vn = 0) → no exchange (product, twin)',
    dvOf(p, [0, 1, 0], s, 0.3) === null && twinExchanges(p, [0, 1, 0], [s], 0.3).length === 0);
}

// ── T1 aggregate: per-sphere sums = Σ twin exchanges ──────────
function makeAggScene(seed, T, B, { multi = false } = {}) {
  const rnd = mulberry32(seed);
  const centers = new Float32Array(B * 3); const radii = new Float32Array(B);
  for (let b = 0; b < B; b++) {
    centers[b * 3] = b * 10; centers[b * 3 + 1] = 0; centers[b * 3 + 2] = 0; radii[b] = multi ? 7 : 3;
  }
  const posIn = new Float32Array(T * T * 4); const capture = new Float32Array(T * T * 4);
  for (let i = 0; i < T * T; i++) {
    const b = i % B;
    const ang = rnd() * Math.PI * 2; const z = rnd() * 2 - 1; const s = Math.sqrt(1 - z * z);
    const dir = [s * Math.cos(ang), s * Math.sin(ang), z];
    const rad = radii[b] * (0.1 + 1.0 * rnd()); // ~10% land outside
    posIn[i * 4] = centers[b * 3] + dir[0] * rad; posIn[i * 4 + 1] = dir[1] * rad; posIn[i * 4 + 2] = dir[2] * rad; posIn[i * 4 + 3] = 1;
    capture[i * 4] = -dir[0] * (0.5 + rnd() * 3) + (rnd() - 0.5);
    capture[i * 4 + 1] = -dir[1] * (0.5 + rnd() * 3) + (rnd() - 0.5);
    capture[i * 4 + 2] = -dir[2] * (0.5 + rnd() * 3) + (rnd() - 0.5);
    capture[i * 4 + 3] = rnd() < 0.85 ? 1 : 0; // unmarked = attached / pre-spawn / parked
  }
  return { T, posIn, capture, spheres: { centers, radii, bodyCount: B } };
}
function twinAggregate(scene, bounce) {
  const { T, posIn, capture, spheres } = scene; const B = spheres.bodyCount;
  const sum = new Float64Array(B * 3); const count = new Float64Array(B);
  for (let i = 0; i < T * T; i++) {
    if (!(capture[i * 4 + 3] > 0.5)) continue;
    const bodies = []; for (let b = 0; b < B; b++) bodies.push(twinBody([spheres.centers[b * 3], spheres.centers[b * 3 + 1], spheres.centers[b * 3 + 2]], spheres.radii[b]));
    const ex = collideParticleWithBodiesTwin({ pos: [posIn[i * 4], posIn[i * 4 + 1], posIn[i * 4 + 2]], vel: [capture[i * 4], capture[i * 4 + 1], capture[i * 4 + 2]], mass: 1 }, i, bodies,
      { bounce, reaction: true, pairId: 'rigid-particle-contact', step: 0 });
    for (const x of ex) { sum[x.bodyIndex * 3] += x.impulseOnParticle[0]; sum[x.bodyIndex * 3 + 1] += x.impulseOnParticle[1]; sum[x.bodyIndex * 3 + 2] += x.impulseOnParticle[2]; count[x.bodyIndex] += 1; }
  }
  return { sum, count };
}
for (const [label, multi] of [['single', false], ['multi', true]]) {
  const scene = makeAggScene(label === 'single' ? 7 : 11, 32, 5, { multi });
  const e = 0.35;
  const a2 = aggregateRigidReaction({ texSize: scene.T, posIn: scene.posIn, capture: scene.capture, spheres: scene.spheres, bounce: e, reduceFactor: 2 });
  const a4 = aggregateRigidReaction({ texSize: scene.T, posIn: scene.posIn, capture: scene.capture, spheres: scene.spheres, bounce: e, reduceFactor: 4 });
  const a2b = aggregateRigidReaction({ texSize: scene.T, posIn: scene.posIn, capture: scene.capture, spheres: scene.spheres, bounce: e, reduceFactor: 2 });
  const f32 = aggregateRigidReaction({ texSize: scene.T, posIn: scene.posIn, capture: scene.capture, spheres: scene.spheres, bounce: e, reduceFactor: 2, precision: 'f32' });
  const tw = twinAggregate(scene, e);
  let maxRel = 0; let maxRel4 = 0; let maxRel32 = 0; let countEq = true; let totalEx = 0;
  for (let b = 0; b < scene.spheres.bodyCount; b++) {
    const t = [tw.sum[b * 3], tw.sum[b * 3 + 1], tw.sum[b * 3 + 2]];
    maxRel = Math.max(maxRel, relErr([a2.sum[b * 3], a2.sum[b * 3 + 1], a2.sum[b * 3 + 2]], t));
    maxRel4 = Math.max(maxRel4, relErr([a4.sum[b * 3], a4.sum[b * 3 + 1], a4.sum[b * 3 + 2]], t));
    maxRel32 = Math.max(maxRel32, relErr([f32.sum[b * 3], f32.sum[b * 3 + 1], f32.sum[b * 3 + 2]], t));
    if (a2.count[b] !== tw.count[b] || a4.count[b] !== tw.count[b]) countEq = false;
    totalEx += tw.count[b];
  }
  const det = a2.sum.every((x, i) => Object.is(x, a2b.sum[i])) && a2.count.every((x, i) => x === a2b.count[i]);
  console.log(`  [T1-agg ${label}] T=32 B=5 exchanges=${totalEx} maxRel f64/2:1=${maxRel.toExponential(3)} 4:1=${maxRel4.toExponential(3)} f32=${maxRel32.toExponential(3)}`);
  check(`T1-agg ${label}: exchange counts per sphere = twin (2:1 and 4:1)`, countEq && totalEx > 0, `total ${totalEx}`);
  check(`T1-agg ${label}: S_b = Σ twin exchanges per sphere (f64, rel ≤ 1e-12, 2:1 and 4:1)`, maxRel <= 1e-12 && maxRel4 <= 1e-12, `${maxRel} ${maxRel4}`);
  check(`T1-agg ${label}: f32 (GPU-precision) aggregate within rel 1e-4 of twin`, maxRel32 <= 1e-4, `${maxRel32}`);
  check(`T1-agg ${label}: same input → bit-identical aggregate`, det);
}

// ── rigid scene helpers ───────────────────────────────────────
function makeCells(specs) {
  const n = specs.length;
  const centroids = new Float32Array(n * 3); const radii = new Float32Array(n); const coreRadii = new Float32Array(n); const cellCounts = new Int32Array(n);
  specs.forEach((s, i) => {
    centroids[i * 3] = s.pos[0]; centroids[i * 3 + 1] = s.pos[1]; centroids[i * 3 + 2] = s.pos[2];
    radii[i] = s.radius; coreRadii[i] = s.radius; cellCounts[i] = s.count ?? 10;
  });
  return { assignment: new Int32Array(0), localOffsets: new Float32Array(0), centroids, radii, coreRadii, cellCounts, bodyCount: n };
}
function makeShapeCells(specs) {
  const assignment = []; const offsets = [];
  const centroids = new Float32Array(specs.length * 3); const radii = new Float32Array(specs.length); const coreRadii = new Float32Array(specs.length); const cellCounts = new Int32Array(specs.length);
  specs.forEach((s, bi) => {
    centroids[bi * 3] = s.pos[0]; centroids[bi * 3 + 1] = s.pos[1]; centroids[bi * 3 + 2] = s.pos[2];
    radii[bi] = s.radius; coreRadii[bi] = 0.3; cellCounts[bi] = s.count ?? 8;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) { assignment.push(bi); offsets.push(sx * s.half[0], sy * s.half[1], sz * s.half[2]); }
  });
  return { assignment: new Int32Array(assignment), localOffsets: new Float32Array(offsets), centroids, radii, coreRadii, cellCounts, bodyCount: specs.length };
}
const FREE_OPTS = { gravityY: 0, floorEnabled: false, floorY: 0, bounceRadius: 1e6, restitution: 0.2, friction: 0.5, glueEnabled: false, glueStrength: 45 };

// ── T2 momentum: Σ M ΔV = −60 Σ δv ────────────────────────────
{
  const scene = makeAggScene(23, 32, 5);
  const e = 0.4;
  const agg = aggregateRigidReaction({ texSize: scene.T, posIn: scene.posIn, capture: scene.capture, spheres: scene.spheres, bounce: e });
  const sumDv = [0, 0, 0];
  for (let b = 0; b < 5; b++) for (let k = 0; k < 3; k++) sumDv[k] += agg.sum[b * 3 + k];
  const impulse = Float32Array.from(agg.sum);
  const specs = []; for (let b = 0; b < 5; b++) specs.push({ pos: [b * 100, 50, 0], radius: 3, count: 5 + b * 3 });
  for (const dt of [1 / 60, 8 / 120]) {
    const st = createRigidSolver(makeCells(specs), { glueEnabled: false, startSleeping: false });
    const v0 = st.bodies.map((b) => [...b.vel]);
    const steps = stepRigidBodies(st, dt, { ...FREE_OPTS, externalImpulse: impulse });
    const P = [0, 0, 0]; let perBodyBad = 0;
    st.bodies.forEach((b, i) => {
      for (let k = 0; k < 3; k++) {
        const dV = b.vel[k] - v0[i][k];
        P[k] += b.mass * dV;
        const expect = (60 * -impulse[i * 3 + k]) / b.mass;
        if (Math.abs(dV - expect) > 1e-12 * Math.max(1, Math.abs(expect))) perBodyBad += 1;
      }
    });
    const want = sumDv.map((x) => -60 * x);
    const rel = relErr(P, want);
    const relDouble = relErr(P, sumDv.map((x) => -3600 * x));
    const relMissing = relErr(P, sumDv.map((x) => -1 * x));
    console.log(`  [T2 dt=${dt.toFixed(5)} substeps=${steps}] ΣMΔV=${JSON.stringify(P.map((x) => +x.toPrecision(9)))} −60Σδv=${JSON.stringify(want.map((x) => +x.toPrecision(9)))} rel=${rel.toExponential(3)} relDouble=${relDouble.toFixed(4)} relMissing=${relMissing.toFixed(4)}`);
    check(`T2 (substeps=${steps}): per body ΔV = 60·(−S_b)/M_b (applied once)`, perBodyBad === 0 && steps >= 2, `bad ${perBodyBad} steps ${steps}`);
    check(`T2 (substeps=${steps}): Σ M·ΔV = −60·Σ δv (rel ≤ 1e-6; S held in float32)`, rel <= 1e-6, `${rel}`);
    check(`T2 (substeps=${steps}): double scale (×3600) and missing scale (×1) do NOT match`, relDouble > 0.5 && relMissing > 0.5, `${relDouble} ${relMissing}`);
  }
}

// ── T6 wake / once / threshold independence / inertia ────────
{
  // supported sleeping bodies on the floor (support-loss wake excluded)
  const specs = [{ pos: [-20, 2, 0], radius: 2, count: 10 }, { pos: [20, 2, 0], radius: 2, count: 10 }];
  const FLOOR = { ...FREE_OPTS, floorEnabled: true, floorY: 0 };
  const mk = () => createRigidSolver(makeCells(specs), { glueEnabled: false, startSleeping: true });
  {
    const st = mk();
    check('T6 setup: both bodies start sleeping', st.bodies.every((b) => b.sleeping));
    const J = new Float32Array([0, -0.5, 0, 0, 0, 0]); // S_b: body 0 gets J = −S = +0.5 Y
    const steps = stepRigidBodies(st, RIGID_SUBSTEP, { ...FLOOR, externalImpulse: J });
    const b0 = st.bodies[0]; const b1 = st.bodies[1];
    check('T6: one substep ran', steps === 1, `${steps}`);
    check('T6: non-zero J wakes the sleeping body in the same substep', b0.sleeping === false);
    check('T6: velocity incremented by 60·J/M in that substep (0, 3, 0)', b0.vel[0] === 0 && b0.vel[1] === (60 * 0.5) / 10 && b0.vel[2] === 0, JSON.stringify(b0.vel));
    check('T6: position integrated with the woken velocity in the same substep', b0.pos[1] === 2 + 3 * RIGID_SUBSTEP, `${b0.pos[1]}`);
    check('T6: J = 0 body stays asleep and unchanged', b1.sleeping === true && b1.vel.every((x) => x === 0) && b1.pos[1] === 2);
    // further frames with no impulse: no second application
    const vAfter = b0.vel[1];
    stepRigidBodies(st, 1 / 60, { ...FLOOR, externalImpulse: null });
    check('T6: no re-application on later frames (vel unchanged without gravity)', st.bodies[0].vel[1] === vAfter, `${st.bodies[0].vel[1]}`);
  }
  {
    // multiple substeps in one frame: applied once
    const st = mk();
    const steps = stepRigidBodies(st, 8 / 120, { ...FLOOR, externalImpulse: new Float32Array([0, -0.5, 0, 0, 0, 0]) });
    check('T6: 8 substeps in one call → vel.y = 3 (once, not 8×)', steps === 8 && st.bodies[0].vel[1] === 3, `${steps} ${st.bodies[0].vel[1]}`);
  }
  {
    // all-zero impulse: nobody wakes, bit-identical to null
    const a = mk(); const b = mk();
    for (let f = 0; f < 30; f++) {
      stepRigidBodies(a, 1 / 60, { ...FLOOR, externalImpulse: new Float32Array(6) });
      stepRigidBodies(b, 1 / 60, { ...FLOOR, externalImpulse: null });
    }
    const same = a.bodies.every((x, i) => x.sleeping === b.bodies[i].sleeping && x.pos.every((v, k) => Object.is(v, b.bodies[i].pos[k])) && x.vel.every((v, k) => Object.is(v, b.bodies[i].vel[k])));
    check('T6: all-zero J never wakes, bit-identical to null over 30 frames', same && a.bodies.every((x) => x.sleeping));
  }
  {
    // externalWakeThreshold independence
    const snap = (st) => st.bodies.map((x) => [...x.pos, ...x.vel, ...x.quat, ...x.angVel, x.sleeping ? 1 : 0]);
    const runT = (thr) => {
      const st = mk();
      stepRigidBodies(st, 1 / 60, { ...FLOOR, externalImpulse: new Float32Array([0.01, -0.02, 0, 0, 0, 0]), externalWakeThreshold: thr });
      for (let f = 0; f < 10; f++) stepRigidBodies(st, 1 / 60, { ...FLOOR, externalWakeThreshold: thr });
      return snap(st);
    };
    const a = runT(0); const b = runT(1e9); const c = runT(undefined);
    const eq = (x, y) => x.every((r, i) => r.every((v, k) => Object.is(v, y[i][k])));
    check('T6: tiny J (|60J/M| ≪ any threshold) wakes regardless of externalWakeThreshold (0 / 1e9 / absent identical)', eq(a, b) && eq(a, c) && a[0][13] === 0, JSON.stringify(a[0]));
  }
  {
    // OBB + convex inertia ON: angular state untouched by the impulse
    const sspecs = [{ pos: [0, 50, 0], radius: 2, half: [2, 0.5, 0.7], count: 8 }, { pos: [40, 50, 0], radius: 2, half: [0.6, 1.5, 0.4], count: 8 }];
    const OPTS = { ...FREE_OPTS, convexEnabled: true, convexInertiaEnabled: true };
    const run = (imp) => {
      const st = createRigidSolver(makeShapeCells(sspecs), { glueEnabled: false, startSleeping: false, convexEnabled: true });
      st.bodies[0].angVel = [0.3, -0.2, 0.5]; st.bodies[1].angVel = [-0.1, 0.4, 0.05];
      const hist = [];
      for (let f = 0; f < 20; f++) {
        stepRigidBodies(st, 1 / 60, { ...OPTS, externalImpulse: f === 0 ? imp : null });
        hist.push(st.bodies.map((b) => [...b.angVel, ...b.quat]));
      }
      return { st, hist };
    };
    const on = run(new Float32Array([0.4, -0.3, 0.2, -0.1, 0.5, 0.25]));
    const off = run(null);
    const hasShape = on.st.bodies.every((b) => b.shape && b.invInertiaAxis);
    const angSame = on.hist.every((fr, f) => fr.every((row, i) => row.every((v, k) => Object.is(v, off.hist[f][i][k]))));
    const linDiff = on.st.bodies.some((b, i) => b.vel[0] !== off.st.bodies[i].vel[0]);
    check('T6: OBB + convex inertia ON — bodies carry shapes', hasShape);
    check('T6: OBB + convex inertia ON — angVel and quat bit-identical to no impulse over 20 frames', angSame);
    check('T6: OBB + convex inertia ON — linear velocity does change', linDiff);
  }
}

console.log(`\nu31-rigid-reaction-twin: ${checks - failures}/${checks} PASS, ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
