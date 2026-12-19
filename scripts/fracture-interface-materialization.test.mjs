// Dedicated tests for #450 FRACTURE-INTERFACE-MATERIALIZATION:
// the bake's Voronoi division gains materialized interfaces —
// faces (bisector planes of adjacent body pairs) with face ids,
// a fracture event id, in-plane coordinates and side flags.
// Pins: the hand-computed two-body and three-body cases, the
// pair form (both fragments read one face as the same (u, v)
// set from opposite sides), deterministic recompute, the
// assignment twin's byte-identity under a matching signature,
// the twin's rejection of foreign assignments, event id
// derivation, gap-independence of the geometry, and the
// no-face reading for a single-body division. No existing
// behaviour is touched: the cell-data builder's output and the
// input cloud are byte-identical before and after.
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

const I = await loadFile('lib/fractureInterface.ts');
const V = await loadFile('lib/voronoiFracture.ts');

function cloud(points) {
  const out = new Float32Array(points.length * 4);
  points.forEach((p, i) => {
    out[i * 4] = p[0]; out[i * 4 + 1] = p[1]; out[i * 4 + 2] = p[2]; out[i * 4 + 3] = 1;
  });
  return out;
}
function sameArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}
function sameInterfaces(a, b, includeEvent = true) {
  return a.bodyCount === b.bodyCount && a.faceCount === b.faceCount
    && a.skippedDegenerateFaces === b.skippedDegenerateFaces
    && (!includeEvent || a.eventId === b.eventId)
    && sameArray(a.faceBodies, b.faceBodies)
    && sameArray(a.faceOrigins, b.faceOrigins)
    && sameArray(a.faceNormals, b.faceNormals)
    && sameArray(a.faceAxisU, b.faceAxisU)
    && sameArray(a.faceAxisV, b.faceAxisV)
    && sameArray(a.faceWitnessCounts, b.faceWitnessCounts)
    && sameArray(a.faceReadingCounts, b.faceReadingCounts)
    && sameArray(a.pointFace, b.pointFace)
    && sameArray(a.pointSide, b.pointSide)
    && sameArray(a.pointFaceCoords, b.pointFaceCoords)
    && sameArray(a.pointFaceDistance, b.pointFaceDistance);
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const approx = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;

// ── Case 1: two points, two bodies, one face (hand-computed) ──
{
  const data = cloud([[-1, 0, 0], [1, 0, 0]]);
  const before = new Float32Array(data);
  const d = I.buildFractureInterfaceData(data, 2, { cells: 2, seed: 1, gap: 0.25 });
  check('two-body: materializes', d !== null);
  check('two-body: one face over two bodies', d.bodyCount === 2 && d.faceCount === 1);
  check('two-body: face bodies ordered', d.faceBodies[0] === 0 && d.faceBodies[1] === 1);
  check('two-body: origin is the site midpoint', approx(d.faceOrigins[0], 0) && approx(d.faceOrigins[1], 0) && approx(d.faceOrigins[2], 0));
  check('two-body: normal is the x axis', approx(Math.abs(d.faceNormals[0]), 1) && approx(d.faceNormals[1], 0) && approx(d.faceNormals[2], 0));
  check('two-body: both points witness the face', d.faceWitnessCounts[0] === 2);
  check('two-body: both points read the face', d.faceReadingCounts[0] === 2 && d.pointFace[0] === 0 && d.pointFace[1] === 0);
  check('two-body: points stand on opposite sides', d.pointSide[0] * d.pointSide[1] === -1);
  check('two-body: unit distance to the plane', approx(Math.abs(d.pointFaceDistance[0]), 1) && approx(Math.abs(d.pointFaceDistance[1]), 1));
  // The pair form #451 consumes: one (u, v) set, two sides.
  check('two-body: pair form — same in-plane coords', d.pointFaceCoords[0] === d.pointFaceCoords[2] && d.pointFaceCoords[1] === d.pointFaceCoords[3]
    && approx(d.pointFaceCoords[0], 0) && approx(d.pointFaceCoords[1], 0));
  check('two-body: input cloud untouched', sameArray(data, before));
  check('two-body: event id shape', /^fx-[0-9a-f]{8}$/.test(d.eventId));
}

// ── Case 2: three collinear points, three bodies, two faces ──
{
  const data = cloud([[-2, 0, 0], [0, 0, 0], [2, 0, 0]]);
  const cells = V.buildFractureCellData(data, 3, { cells: 3, seed: 1, gap: 0 });
  const d = I.buildFractureInterfaceData(data, 3, { cells: 3, seed: 1, gap: 0 });
  check('three-body: materializes', d !== null && cells !== null);
  check('three-body: end pairs are not adjacent', d.faceCount === 2);
  const pairs = new Set();
  for (let f = 0; f < d.faceCount; f++) pairs.add(`${d.faceBodies[f * 2]},${d.faceBodies[f * 2 + 1]}`);
  const mid = cells.assignment[1];
  check('three-body: both faces touch the middle body',
    [...pairs].every((p) => p.split(',').map(Number).includes(mid)));
  check('three-body: every point reads a face', d.pointFace[0] >= 0 && d.pointFace[1] >= 0 && d.pointFace[2] >= 0);
  check('three-body: unit distances', approx(Math.abs(d.pointFaceDistance[0]), 1)
    && approx(Math.abs(d.pointFaceDistance[1]), 1) && approx(Math.abs(d.pointFaceDistance[2]), 1));
  check('three-body: witnesses cover all points',
    d.faceWitnessCounts[0] + d.faceWitnessCounts[1] === 3);
}

// ── Case 3: a point exactly on the bisector reads side 0 ──
{
  let found = null;
  for (let seed = 1; seed <= 64 && !found; seed++) {
    const data = cloud([[-2, 0, 0], [0, 0, 0], [2, 0, 0]]);
    const xyz = new Float32Array([-2, 0, 0, 0, 0, 0, 2, 0, 0]);
    const sites = V.buildFractureSites(xyz, 3, 2, seed);
    const sx = [sites[0], sites[3]].sort((a, b) => a - b);
    if (sx[0] === -2 && sx[1] === 2) {
      found = I.buildFractureInterfaceData(data, 3, { cells: 2, seed, gap: 0 });
    }
  }
  check('on-plane: a seed with end sites exists', found !== null);
  if (found) {
    check('on-plane: one face', found.faceCount === 1);
    check('on-plane: middle point reads side 0', found.pointFace[1] === 0 && found.pointSide[1] === 0
      && approx(found.pointFaceDistance[1], 0));
    check('on-plane: end points read opposite sides', found.pointSide[0] * found.pointSide[2] === -1);
  }
}

// ── Case 4: random cloud — determinism, frame geometry, reading consistency ──
const RNG = mulberry32(20261219);
const ballPoints = [];
while (ballPoints.length < 300) {
  const x = RNG() * 2 - 1;
  const y = RNG() * 2 - 1;
  const z = RNG() * 2 - 1;
  if (x * x + y * y + z * z <= 1) ballPoints.push([x, y, z]);
}
const ball = cloud(ballPoints);
const OPTS = { cells: 12, seed: 7, gap: 0.25 };
const SIG = { sourceTarget: 'test-ball', particleCount: 300, cells: 12, fractureSeed: 7, gap: 0.25 };
{
  const a = I.buildFractureInterfaceData(ball, 300, OPTS, SIG);
  const b = I.buildFractureInterfaceData(ball, 300, OPTS, SIG);
  check('random: materializes with faces', a !== null && a.faceCount > 0);
  check('random: deterministic recompute is byte-identical', sameInterfaces(a, b));
  check('random: event id comes from the signature', a.eventId === I.deriveFractureEventId(SIG));
  let framesOk = true;
  for (let f = 0; f < a.faceCount; f++) {
    const n = [a.faceNormals[f * 3], a.faceNormals[f * 3 + 1], a.faceNormals[f * 3 + 2]];
    const u = [a.faceAxisU[f * 3], a.faceAxisU[f * 3 + 1], a.faceAxisU[f * 3 + 2]];
    const v = [a.faceAxisV[f * 3], a.faceAxisV[f * 3 + 1], a.faceAxisV[f * 3 + 2]];
    const len = (w) => Math.hypot(w[0], w[1], w[2]);
    const dot = (w, q) => w[0] * q[0] + w[1] * q[1] + w[2] * q[2];
    if (!approx(len(n), 1) || !approx(len(u), 1) || !approx(len(v), 1)
      || !approx(dot(n, u), 0) || !approx(dot(n, v), 0) || !approx(dot(u, v), 0)) framesOk = false;
    if (!(a.faceBodies[f * 2] < a.faceBodies[f * 2 + 1])) framesOk = false;
    if (!(a.faceWitnessCounts[f] > 0)) framesOk = false;
  }
  check('random: frames orthonormal, bodies ordered, witnesses positive', framesOk);
  // Independent recomputation of every reading from the face table.
  const cells = V.buildFractureCellData(ball, 300, OPTS);
  let readingsOk = true;
  let faced = 0;
  for (let i = 0; i < 300; i++) {
    const fi = a.pointFace[i];
    if (fi < 0) continue;
    faced += 1;
    const body = cells.assignment[i];
    if (a.faceBodies[fi * 2] !== body && a.faceBodies[fi * 2 + 1] !== body) readingsOk = false;
    const rx = ballPoints[i][0] - a.faceOrigins[fi * 3];
    const ry = ballPoints[i][1] - a.faceOrigins[fi * 3 + 1];
    const rz = ballPoints[i][2] - a.faceOrigins[fi * 3 + 2];
    const sd = rx * a.faceNormals[fi * 3] + ry * a.faceNormals[fi * 3 + 1] + rz * a.faceNormals[fi * 3 + 2];
    if (!approx(sd, a.pointFaceDistance[i], 1e-4)) readingsOk = false;
    if ((sd < 0 ? -1 : sd > 0 ? 1 : 0) !== a.pointSide[i]) readingsOk = false;
    const cu = rx * a.faceAxisU[fi * 3] + ry * a.faceAxisU[fi * 3 + 1] + rz * a.faceAxisU[fi * 3 + 2];
    const cv = rx * a.faceAxisV[fi * 3] + ry * a.faceAxisV[fi * 3 + 1] + rz * a.faceAxisV[fi * 3 + 2];
    if (!approx(cu, a.pointFaceCoords[i * 2], 1e-4) || !approx(cv, a.pointFaceCoords[i * 2 + 1], 1e-4)) readingsOk = false;
    // Primary = closest incident plane.
    for (let f = 0; f < a.faceCount; f++) {
      if (a.faceBodies[f * 2] !== body && a.faceBodies[f * 2 + 1] !== body) continue;
      const qx = ballPoints[i][0] - a.faceOrigins[f * 3];
      const qy = ballPoints[i][1] - a.faceOrigins[f * 3 + 1];
      const qz = ballPoints[i][2] - a.faceOrigins[f * 3 + 2];
      const other = Math.abs(qx * a.faceNormals[f * 3] + qy * a.faceNormals[f * 3 + 1] + qz * a.faceNormals[f * 3 + 2]);
      if (other < Math.abs(sd) - 1e-4) readingsOk = false;
    }
  }
  check('random: readings recompute independently', readingsOk);
  check('random: most points read a face', faced > 250);
  const readingSum = [...a.faceReadingCounts].reduce((s, x) => s + x, 0);
  check('random: reading counts sum to the faced points', readingSum === faced);
}

// ── Case 5: the assignment twin ──
{
  const cells = V.buildFractureCellData(ball, 300, OPTS);
  const sitesPath = I.buildFractureInterfaceData(ball, 300, OPTS, SIG);
  const twin = I.buildFractureInterfaceDataFromAssignment(ball, 300, cells.assignment, SIG);
  check('twin: accepts the sites-derived assignment', twin !== null);
  check('twin: byte-identical to the sites path', sameInterfaces(sitesPath, twin));
  const tampered = Int32Array.from(cells.assignment);
  const j = tampered.findIndex((v, idx) => v !== tampered[0] && idx > 0);
  const tmp = tampered[0]; tampered[0] = tampered[j]; tampered[j] = tmp;
  check('twin: rejects a tampered assignment',
    I.buildFractureInterfaceDataFromAssignment(ball, 300, tampered, SIG) === null);
  const emptied = Int32Array.from(cells.assignment).map((v) => (v === 0 ? 1 : v));
  check('twin: rejects an assignment with an empty body',
    I.buildFractureInterfaceDataFromAssignment(ball, 300, emptied, SIG) === null);
  check('twin: rejects a wrong-length assignment',
    I.buildFractureInterfaceDataFromAssignment(ball, 300, cells.assignment.slice(0, 299), SIG) === null);
  const wrongSig = { ...SIG, fractureSeed: 8 };
  check('twin: rejects under a mismatched signature',
    I.buildFractureInterfaceDataFromAssignment(ball, 300, cells.assignment, wrongSig) === null);
}

// ── Case 6: event id derivation ──
{
  check('event: stable for the same signature', I.deriveFractureEventId(SIG) === I.deriveFractureEventId({ ...SIG }));
  check('event: changes with the seed', I.deriveFractureEventId(SIG) !== I.deriveFractureEventId({ ...SIG, fractureSeed: 8 }));
  check('event: changes with the cell count', I.deriveFractureEventId(SIG) !== I.deriveFractureEventId({ ...SIG, cells: 13 }));
  check('event: changes with the target', I.deriveFractureEventId(SIG) !== I.deriveFractureEventId({ ...SIG, sourceTarget: 'other' }));
}

// ── Case 7: gap moves points afterwards; it never enters the geometry ──
{
  const g0 = I.buildFractureInterfaceData(ball, 300, { ...OPTS, gap: 0 });
  const g1 = I.buildFractureInterfaceData(ball, 300, { ...OPTS, gap: 0.5 });
  check('gap: geometry identical across gap values', sameInterfaces(g0, g1, false));
}

// ── Case 8: single body and empty inputs ──
{
  const flat = cloud(Array.from({ length: 8 }, () => [0.5, 0.5, 0.5]));
  const d = I.buildFractureInterfaceData(flat, 8, { cells: 4, seed: 3, gap: 0 });
  check('single-body: materializes with no faces', d !== null && d.bodyCount === 1 && d.faceCount === 0);
  check('single-body: every point reads no face', [...d.pointFace].every((f) => f === -1)
    && [...d.pointSide].every((s) => s === 0)
    && [...d.pointFaceDistance].every((x) => Number.isNaN(x)));
  check('empty: zero count is null', I.buildFractureInterfaceData(ball, 0, OPTS) === null);
  check('empty: short data is null', I.buildFractureInterfaceData(ball, 400, OPTS) === null);
}

// ── Case 9: the cell-data builder is untouched by this module ──
{
  const before = V.buildFractureCellData(ball, 300, OPTS);
  I.buildFractureInterfaceData(ball, 300, OPTS, SIG);
  const after = V.buildFractureCellData(ball, 300, OPTS);
  check('boundary: cell data identical around interface builds',
    sameArray(before.assignment, after.assignment)
    && sameArray(before.centroids, after.centroids)
    && before.bodyCount === after.bodyCount);
}

console.log(`\nfracture-interface-materialization: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
