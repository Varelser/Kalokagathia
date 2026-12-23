#!/usr/bin/env node
// u34-authored-joints.test.mjs — #477 (U3-4 stage 1, α0): the
// authored-joint common path for E1 (rigid–rigid), determination
// determination-u34-20261223.md (J-15 / J-16 / J-17, D-04).
//
// Pins:
//  A  parse: the gpgpuRigidJointAuthored JSON key sanitises in
//     the established JSON-key style (non-string / empty /
//     unparsable / non-array -> []; a bad entry is dropped, never
//     the whole list; unknown form / self pair / duplicate pair
//     dropped; the entry cap holds).
//  B  serialize: a parse/serialize round trip is byte-stable,
//     and parse(serialize(specs)) reproduces the specs.
//  C  completion condition 1: an authored E1 joint (both forms)
//     is reproduced as the SAME constraint through save/restore
//     (serialize -> key string -> parse -> rebuild): identical
//     joint records and bit-identical stepping.
//  D  completion condition 2 (J-16): when an endpoint is gone
//     or its identity no longer matches (moved centroid /
//     swapped bodies / changed radius), the reference is CUT —
//     the joint is not built — and it is never re-resolved
//     against another body that happens to carry the recorded
//     identity.
//  E  completion condition 3 (D-04): the anchor / angle-limit
//     keys (and the authored key) are extracted in
//     useGpgpuRuntime and sit in the bake effect's dependency
//     array, so changing them re-bakes.
//  F  default OFF identity: an empty authored list builds the
//     legacy solver verbatim; authored joints do not need the
//     Joint Enabled key (the authoring key is itself the
//     opt-in) and never double-bind a pair the adjacency
//     generation already bound.
//
// Run: node scripts/u34-authored-joints.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u34aj-')), 'bundle.mjs');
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
      export { createRigidSolver, stepRigidBodies, resolveRigid,
        parseRigidJointAuthored, serializeRigidJointAuthored,
        rigidJointEndpointRef, RIGID_JOINT_AUTHORED_MAX } from './lib/rigidBodies.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  createRigidSolver, stepRigidBodies, resolveRigid,
  parseRigidJointAuthored, serializeRigidJointAuthored,
  rigidJointEndpointRef, RIGID_JOINT_AUTHORED_MAX,
} = lib;

// ── Cell helpers (the phase43 pattern) ───────────────────────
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
const runFrames = (state, frames, stepOpts) => { for (let f = 0; f < frames; f++) stepRigidBodies(state, 1 / 60, stepOpts); };
const snapshot = (state) => state.bodies.map((b) => [...b.pos, ...b.vel, ...b.quat, ...b.angVel, b.sleeping ? 1 : 0]);
const identical = (a, b) => a.length === b.length && a.every((row, i) => row.every((v, k) => v === b[i][k]));
const jointRow = (j) => [
  j.a, j.b, j.restLength, j.compliance, j.breakThreshold, j.alive ? 1 : 0,
  j.anchorA ? [...j.anchorA] : null, j.anchorB ? [...j.anchorB] : null,
  j.anchorRest ?? null, j.restRelQuat ? [...j.restRelQuat] : null, j.angleLimitRad ?? null,
];
const jointsEqual = (x, y) => JSON.stringify(x.map(jointRow)) === JSON.stringify(y.map(jointRow));

// Six bodies in a row. Bounding radius 0.3 keeps the pair path
// out (restDist 0.6 < every centre distance); core radius 0.45
// makes the adjacency rule (x1.35) bind (0,1), (1,2), (3,4).
// Bodies 2-3 are 3.0 apart (NOT adjacent), body 5 is isolated.
const SPECS = [
  { pos: [0, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
  { pos: [1, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
  { pos: [2, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
  { pos: [5, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
  { pos: [6, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
  { pos: [20, 0, 0], radius: 0.3, half: [0.2, 0.2, 0.2] },
];
const cells = makeShapeCells(SPECS);
const baseSolver = createRigidSolver(cells, { glueEnabled: false, startSleeping: false });
const ref = (i) => rigidJointEndpointRef(i, baseSolver.bodies[i]);
const ep = (i) => ({ i, p: [...baseSolver.bodies[i].pos], r: baseSolver.bodies[i].radius });

// ── A. parse ─────────────────────────────────────────────────
{
  check('A1 empty / non-string payloads parse to []',
    parseRigidJointAuthored('').length === 0
    && parseRigidJointAuthored(null).length === 0
    && parseRigidJointAuthored(undefined).length === 0
    && parseRigidJointAuthored(42).length === 0);
  check('A2 unparsable / non-array payloads parse to []',
    parseRigidJointAuthored('not json').length === 0
    && parseRigidJointAuthored('{}').length === 0
    && parseRigidJointAuthored('[]').length === 0);
  const one = parseRigidJointAuthored(JSON.stringify([{ a: ep(2), b: ep(3) }]));
  check('A3 a valid entry parses, form defaults to centre',
    one.length === 1 && one[0].a.index === 2 && one[0].b.index === 3
    && one[0].form === 'centre'
    && one[0].a.centroid.every((v, k) => v === baseSolver.bodies[2].pos[k])
    && one[0].a.radius === baseSolver.bodies[2].radius);
  const anchored = parseRigidJointAuthored(JSON.stringify([{ a: ep(0), b: ep(5), form: 'anchor' }]));
  check('A4 an explicit anchor form is kept', anchored.length === 1 && anchored[0].form === 'anchor');
  check('A5 an unknown form drops the entry',
    parseRigidJointAuthored(JSON.stringify([{ a: ep(0), b: ep(1), form: 'hinge' }])).length === 0);
  check('A6 a self pair drops',
    parseRigidJointAuthored(JSON.stringify([{ a: ep(1), b: ep(1) }])).length === 0);
  const dup = parseRigidJointAuthored(JSON.stringify([
    { a: ep(0), b: ep(5), form: 'anchor' },
    { a: ep(5), b: ep(0), form: 'centre' },
  ]));
  check('A7 a duplicate pair drops (first wins, either order)',
    dup.length === 1 && dup[0].form === 'anchor');
  const bad = [
    { a: { i: -1, p: [0, 0, 0], r: 0.3 }, b: ep(1) },
    { a: { i: 1.5, p: [0, 0, 0], r: 0.3 }, b: ep(1) },
    { a: { i: 0, p: [0, 0], r: 0.3 }, b: ep(1) },
    { a: { i: 0, p: [0, 0, 'x'], r: 0.3 }, b: ep(1) },
    { a: { i: 0, p: [0, 0, 0], r: 0 }, b: ep(1) },
    { a: { i: 0, p: [0, 0, 0], r: -1 }, b: ep(1) },
    { a: ep(0) },
    'junk',
    null,
  ];
  check('A8 malformed entries drop one by one, never the whole list',
    parseRigidJointAuthored(JSON.stringify(bad)).length === 0
    && parseRigidJointAuthored(JSON.stringify([...bad, { a: ep(0), b: ep(5) }])).length === 1);
  const many = [];
  for (let k = 1; k <= 600; k++) many.push({ a: { i: 0, p: [0, 0, 0], r: 0.3 }, b: { i: k, p: [k, 0, 0], r: 0.3 } });
  check('A9 the entry cap holds',
    parseRigidJointAuthored(JSON.stringify(many)).length === RIGID_JOINT_AUTHORED_MAX);
}

// ── B. serialize ─────────────────────────────────────────────
{
  check('B1 serialize of an empty list is the empty string', serializeRigidJointAuthored([]) === '');
  const specs = [
    { a: ref(2), b: ref(3), form: 'centre' },
    { a: ref(0), b: ref(5), form: 'anchor' },
  ];
  const json = serializeRigidJointAuthored(specs);
  const back = parseRigidJointAuthored(json);
  check('B2 parse(serialize(specs)) reproduces the specs',
    JSON.stringify(back) === JSON.stringify(specs));
  check('B3 the canonical form is byte-stable under a round trip',
    serializeRigidJointAuthored(back) === json);
}

// ── C. condition 1: save/restore reproduces the same constraint
const AUTHORED = [
  { a: ref(2), b: ref(3), form: 'centre' },
  { a: ref(0), b: ref(5), form: 'anchor' },
];
const BUILD_OPTS = {
  glueEnabled: false, startSleeping: false, jointEnabled: false,
  jointCompliance: 0, jointBreakThreshold: 0, jointAngleLimitRad: 0.5,
};
{
  const saved = serializeRigidJointAuthored(AUTHORED);
  const direct = createRigidSolver(cells, { ...BUILD_OPTS, jointAuthored: AUTHORED });
  const restored = createRigidSolver(cells, { ...BUILD_OPTS, jointAuthored: parseRigidJointAuthored(saved) });
  check('C1 the restored build carries the same joint records as the direct build',
    jointsEqual(direct.joints, restored.joints),
    JSON.stringify(restored.joints.map(jointRow)));
  check('C2 both authored joints are built (2), with the authored forms',
    direct.joints.length === 2
    && direct.joints[0].a === 2 && direct.joints[0].b === 3
    && direct.joints[0].anchorA === undefined
    && near(direct.joints[0].restLength, 3)
    && direct.joints[1].a === 0 && direct.joints[1].b === 5
    && direct.joints[1].anchorA !== undefined);
  const aj = direct.joints[1];
  check('C3 the authored anchor joint is built like the generated form (midpoint anchors, rest 0, identity restRelQuat, resolved angle limit)',
    aj.anchorA.every((v, k) => near(v, [10, 0, 0][k]))
    && aj.anchorB.every((v, k) => near(v, [-10, 0, 0][k]))
    && aj.anchorRest === 0
    && aj.restRelQuat.every((v, k) => near(v, [0, 0, 0, 1][k]))
    && near(aj.angleLimitRad, 0.5));
  runFrames(direct, 90, STILL);
  runFrames(restored, 90, STILL);
  check('C4 direct and restored builds step bit-identically', identical(snapshot(direct), snapshot(restored)));
  const pulled = createRigidSolver(cells, { ...BUILD_OPTS, jointAuthored: [AUTHORED[0]] });
  pulled.bodies[3].pos[0] += 1.5;
  runFrames(pulled, 120, STILL);
  const d = Math.hypot(
    pulled.bodies[3].pos[0] - pulled.bodies[2].pos[0],
    pulled.bodies[3].pos[1] - pulled.bodies[2].pos[1],
    pulled.bodies[3].pos[2] - pulled.bodies[2].pos[2]);
  check('C5 the authored centre joint actually constrains (a displaced body is pulled back to the rest length)',
    near(d, 3, 0.05), `distance ${d}`);
}

// ── D. condition 2: cut, never re-resolve (J-16) ─────────────
{
  const gone = createRigidSolver(cells, {
    ...BUILD_OPTS,
    jointAuthored: [{ a: ref(0), b: { index: 99, centroid: [0, 0, 0], radius: 0.3 }, form: 'centre' }],
  });
  check('D1 an endpoint whose body is gone cuts the joint', gone.joints.length === 0);

  const movedSpecs = SPECS.map((s, i) => (i === 3 ? { ...s, pos: [5.25, 0, 0] } : s));
  const moved = createRigidSolver(makeShapeCells(movedSpecs), { ...BUILD_OPTS, jointAuthored: AUTHORED });
  check('D2 a moved centroid (re-bake under other inputs) cuts that joint; the untouched one still builds',
    moved.joints.length === 1 && moved.joints[0].a === 0 && moved.joints[0].b === 5,
    JSON.stringify(moved.joints.map(jointRow)));

  const swappedSpecs = SPECS.map((s, i) => {
    if (i === 1) return { ...s, pos: [...SPECS[2].pos] };
    if (i === 2) return { ...s, pos: [...SPECS[1].pos] };
    return s;
  });
  const swapped = createRigidSolver(makeShapeCells(swappedSpecs), {
    ...BUILD_OPTS,
    jointAuthored: [{ a: ref(1), b: ref(4), form: 'centre' }],
  });
  check('D3 the reference never follows its identity to another index (swapped bodies)',
    swapped.joints.length === 0, JSON.stringify(swapped.joints.map(jointRow)));

  const radiusCut = createRigidSolver(cells, {
    ...BUILD_OPTS,
    jointAuthored: [{ a: ref(0), b: { index: 5, centroid: [...baseSolver.bodies[5].pos], radius: 0.31 }, form: 'centre' }],
  });
  check('D4 a radius mismatch cuts the joint even when the centroid matches', radiusCut.joints.length === 0);

  const halfCut = createRigidSolver(cells, {
    ...BUILD_OPTS,
    jointAuthored: [{ a: ref(2), b: { index: 3, centroid: [5, 0, 0.001], radius: 0.3 }, form: 'centre' }],
  });
  check('D5 one cut endpoint is enough (no partial joint)', halfCut.joints.length === 0);
}

// ── E. condition 3: D-04 — the bake re-runs on anchor/angle changes
{
  const src = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
  check('E1 the anchor / angle / authored keys are extracted from the config',
    src.includes('const rigidJointAnchorEnabled = config.gpgpuRigidJointAnchorEnabled;')
    && src.includes('const rigidJointAngleLimitDeg = config.gpgpuRigidJointAngleLimitDeg;')
    && src.includes('const rigidJointAuthored = config.gpgpuRigidJointAuthored;'));
  const depsBlock = [
    '    rigidJointEnabled,',
    '    rigidJointCompliance,',
    '    rigidJointBreakThreshold,',
    '    rigidJointAnchorEnabled,',
    '    rigidJointAngleLimitDeg,',
    '    rigidJointAuthored,',
    '    rigidConvexEnabled,',
  ].join('\n');
  check('E2 the bake effect dependency array carries the anchor / angle / authored entries (D-04)',
    src.includes(depsBlock));
  const resolved = resolveRigid({ gpgpuRigidJointAuthored: serializeRigidJointAuthored(AUTHORED) });
  check('E3 resolveRigid resolves the authored key through the same parse',
    JSON.stringify(resolved.jointAuthored) === JSON.stringify(AUTHORED));
  check('E4 resolveRigid of an untouched config resolves to no authored joints',
    resolveRigid({}).jointAuthored.length === 0);
}

// ── F. default OFF identity / interplay with the generated joints
{
  const plain = createRigidSolver(cells, { glueEnabled: false, startSleeping: false, jointEnabled: true });
  const withEmpty = createRigidSolver(cells, {
    glueEnabled: false, startSleeping: false, jointEnabled: true, jointAuthored: [],
  });
  check('F1 an empty authored list builds the legacy solver verbatim',
    jointsEqual(plain.joints, withEmpty.joints));
  runFrames(plain, 60, STILL);
  runFrames(withEmpty, 60, STILL);
  check('F2 … and steps bit-identically', identical(snapshot(plain), snapshot(withEmpty)));

  const dedup = createRigidSolver(cells, {
    ...BUILD_OPTS, jointEnabled: true,
    jointAuthored: [{ a: ref(0), b: ref(1), form: 'centre' }, AUTHORED[0]],
  });
  const pairCount = dedup.joints.filter((j) => (j.a === 0 && j.b === 1) || (j.a === 1 && j.b === 0)).length;
  check('F3 an authored joint never double-binds a pair the adjacency generation already bound',
    pairCount === 1 && dedup.joints.length === 4,
    `pair ${pairCount}, total ${dedup.joints.length}`);
}

console.log(failures === 0 ? `\nALL PASS (${checks} checks)` : `\n${failures} FAILURES of ${checks} checks`);
process.exit(failures === 0 ? 0 : 1);
