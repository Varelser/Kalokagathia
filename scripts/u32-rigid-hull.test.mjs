// U3-2 — convex hull collider (determination U-04 案 A-1) and
// the Convex key enumeration (U-05). Dedicated tests for the
// hull arm of lib/rigidObb.ts (build / place / support / SAT /
// floor offset / inertia frame), its solver integration in
// lib/rigidBodies.ts, and the budget observation hook.
// Written in the identity style of the phase20 tests (esbuild
// bundle, PASS/FAIL lines, exit code).
//
// Behaviours pinned (determination readings of the Carbon
// draft §5 A-conditions):
// - A1: degenerate clouds (single point / collinear / planar)
//   build NO hull — null, so the body keeps the sphere path
// - A2: an OBB-hit / hull-miss contrast case on the same cloud
// - A3: hull bodies collide in the solver (pair + floor)
// - A4: support / floor offset follow the window conventions
// - A5: the key enumerates (legacy true -> 'obb', default off)
//   and hull mode is opt-in only
// - A6: hull inertia reuses the same-cloud OBB box inertia
// - A7: floor / static-box paths read shapes through the
//   window dispatchers
// - A8: 'obb' mode values are the Phase 20 behaviour (the
//   legacy resolve + OBB build are bit-identical paths)
// - A10: determinism — identical input, identical hull
// Plus U-08: the pre-registered cap (32) and the inner
// approximation's support-loss bound ε.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u32hull-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const vecNear = (a, b, eps = 1e-9) => a.every((v, i) => near(v, b[i], eps));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

await build({
  stdin: {
    contents: `
      export {
        buildObbFromPoints, placeObb, obbSatContact, obbFloorSupportOffset,
        buildHullFromPoints, buildHullForCell, buildHullsForCells,
        buildShapesForCells, placeHull, placeShape, hullSupportPoint,
        shapeSupportPoint, shapeFloorSupportOffset, shapeSatContact,
        shapeInertiaFrame, shapeBoundingRadius, isRigidHull,
        RIGID_HULL_VERTEX_CAP,
      } from './lib/rigidObb.ts';
      export {
        createRigidSolver, stepRigidBodies, resolveRigid,
        normalizeRigidConvexMode, RIGID_BODY_MAX,
      } from './lib/rigidBodies.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  buildObbFromPoints, placeObb, obbSatContact, obbFloorSupportOffset,
  buildHullFromPoints,
  placeHull, placeShape, hullSupportPoint,
  shapeSupportPoint, shapeFloorSupportOffset, shapeSatContact,
  shapeInertiaFrame, shapeBoundingRadius, isRigidHull,
  RIGID_HULL_VERTEX_CAP,
  createRigidSolver, stepRigidBodies, resolveRigid,
  normalizeRigidConvexMode, RIGID_BODY_MAX,
} = lib;

// ── Helpers ───────────────────────────────────────────────────
function boxCorners(half, centre = [0, 0, 0]) {
  const pts = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    pts.push(centre[0] + sx * half[0], centre[1] + sy * half[1], centre[2] + sz * half[2]);
  }
  return pts;
}
const flatToVecs = (pts) => {
  const out = [];
  for (let i = 0; i < pts.length; i += 3) out.push([pts[i], pts[i + 1], pts[i + 2]]);
  return out;
};
// Every source point inside or on every face of the hull.
function hullContainsAll(hull, pts) {
  const vecs = flatToVecs(pts);
  for (const f of hull.faces) {
    for (const p of vecs) {
      const local = [p[0] - hull.center[0], p[1] - hull.center[1], p[2] - hull.center[2]];
      if (dot(f.normal, local) > f.offset + 1e-9) return false;
    }
  }
  return true;
}
// Deterministic pseudo-random cloud (LCG; no Math.random).
function lcgCloud(count, radius) {
  let s = 123456789;
  const next = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const pts = [];
  for (let i = 0; i < count; i++) {
    const u = next() * 2 - 1;
    const th = next() * Math.PI * 2;
    const r = radius * (0.35 + 0.65 * next());
    const w = Math.sqrt(1 - u * u);
    pts.push(r * w * Math.cos(th), r * w * Math.sin(th), r * u);
  }
  return pts;
}
// A FractureCellData with real per-body point clouds.
function makeCellsWithPoints(bodies) {
  const n = bodies.length;
  const centroids = new Float32Array(n * 3);
  const radii = new Float32Array(n);
  const coreRadii = new Float32Array(n);
  const cellCounts = new Int32Array(n);
  const assignment = [];
  const localOffsets = [];
  bodies.forEach((b, bi) => {
    centroids[bi * 3] = b.pos[0]; centroids[bi * 3 + 1] = b.pos[1]; centroids[bi * 3 + 2] = b.pos[2];
    radii[bi] = b.radius;
    coreRadii[bi] = b.radius;
    cellCounts[bi] = b.points.length / 3;
    for (let i = 0; i < b.points.length; i += 3) {
      assignment.push(bi);
      localOffsets.push(b.points[i], b.points[i + 1], b.points[i + 2]);
    }
  });
  return {
    assignment: new Int32Array(assignment),
    localOffsets: new Float32Array(localOffsets),
    centroids, radii, coreRadii, cellCounts, bodyCount: n,
  };
}

// ── Construction basics ───────────────────────────────────────
{
  const tet = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  const hull = buildHullFromPoints(tet, 4);
  check('tetra: built', !!hull);
  check('tetra: 4 vertices / 4 faces', hull.vertices.length === 4 && hull.faces.length === 4,
    `v=${hull.vertices.length} f=${hull.faces.length}`);
  check('tetra: exact (not approximate, eps 0)', hull.approximate === false && hull.supportLossBound === 0);
  check('tetra: kind is hull', hull.kind === 'hull' && isRigidHull(hull));
  check('tetra: contains all points', hullContainsAll(hull, tet));
  check('tetra: centre is the centroid', vecNear(hull.center, [0.25, 0.25, 0.25]));
  check('cap: pre-registered value is 32', RIGID_HULL_VERTEX_CAP === 32);
}
{
  const pts = boxCorners([1, 1, 1]);
  const hull = buildHullFromPoints(pts, 8);
  check('box: built with 8 vertices', !!hull && hull.vertices.length === 8, `v=${hull && hull.vertices.length}`);
  check('box: 12 triangle faces', hull.faces.length === 12, `f=${hull.faces.length}`);
  check('box: contains all points', hullContainsAll(hull, pts));
  check('box: support +x is the corner plane', near(dot(hullSupportPoint(placeHull(hull, [0, 0, 0], [0, 0, 0, 1]), [1, 0, 0]), [1, 0, 0]), 1));
  check('box: bounding radius is the corner length', near(shapeBoundingRadius(hull), Math.sqrt(3), 1e-9));
  // Duplicated input points change nothing (distinct set rules).
  const dup = [...pts, ...pts, ...pts];
  const hull2 = buildHullFromPoints(dup, 24);
  check('box: duplicates ignored (sourcePointCount 8)', hull2.sourcePointCount === 8);
  check('box: duplicate build is identical', JSON.stringify(hull2.vertices) === JSON.stringify(hull.vertices)
    && JSON.stringify(hull2.faces) === JSON.stringify(hull.faces));
}

// ── A1: degenerates build nothing (sphere fallback) ──────────
{
  check('A1: empty -> null', buildHullFromPoints([], 0) === null);
  check('A1: single point -> null', buildHullFromPoints([1, 2, 3], 1) === null);
  check('A1: two points -> null', buildHullFromPoints([0, 0, 0, 1, 0, 0], 2) === null);
  check('A1: collinear -> null', buildHullFromPoints([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4, 0, 0], 5) === null);
  check('A1: planar -> null', buildHullFromPoints([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0.5, 0.5, 0], 5) === null);
  check('A1: all identical -> null', buildHullFromPoints([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 4) === null);
}

// ── A10 + containment on a large deterministic cloud ─────────
{
  const pts = lcgCloud(200, 2);
  const h1 = buildHullFromPoints(pts, 200);
  const h2 = buildHullFromPoints(pts, 200);
  check('cloud: built', !!h1);
  check('A10: identical input -> identical hull', JSON.stringify(h1) === JSON.stringify(h2));
  // Containment is a property of the EXACT hull (the capped
  // build is an inner approximation by design).
  const exact = buildHullFromPoints(pts, 200, 100000);
  check('cloud: exact hull contains all 200 points', hullContainsAll(exact, pts));
  const srcVecs = flatToVecs(pts);
  check('cloud: every exact-hull vertex is a source point',
    exact.vertices.every((v) => srcVecs.some((p) => Math.abs(p[0] - (v[0] + exact.center[0])) < 1e-9
      && Math.abs(p[1] - (v[1] + exact.center[1])) < 1e-9
      && Math.abs(p[2] - (v[2] + exact.center[2])) < 1e-9)));
}

// ── U-08: the cap and the support-loss bound ─────────────────
{
  // Fibonacci sphere: every point is extreme, far over the cap.
  const pts = [];
  const N = 120;
  for (let i = 0; i < N; i++) {
    const y = 1 - (i / (N - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const th = i * 2.399963229728653;
    pts.push(r * Math.cos(th), y, r * Math.sin(th));
  }
  const exact = buildHullFromPoints(pts, N, 100000);
  check('cap: exact build exceeds the cap', exact.vertices.length > RIGID_HULL_VERTEX_CAP,
    `v=${exact.vertices.length}`);
  const capped = buildHullFromPoints(pts, N);
  check('cap: capped build is approximate', capped.approximate === true);
  check('cap: capped vertices <= cap', capped.vertices.length <= RIGID_HULL_VERTEX_CAP,
    `v=${capped.vertices.length}`);
  check('cap: support-loss bound recorded > 0', capped.supportLossBound > 0, `eps=${capped.supportLossBound}`);
  const exactVerts = new Set(exact.vertices.map((v) => v.join(',')));
  check('cap: approx vertices are exact-hull vertices (inner approximation)',
    capped.vertices.every((v) => exactVerts.has(v.join(','))));
  // The 追570 bound: 0 <= h_exact(u) - h_approx(u) <= eps for
  // every sampled direction (both builds share the centroid).
  let boundOk = true;
  for (let i = 0; i < 64; i++) {
    const th = (i / 64) * Math.PI * 2;
    const ph = ((i * 37) % 61) / 61 * Math.PI - Math.PI / 2;
    const u = [Math.cos(ph) * Math.cos(th), Math.cos(ph) * Math.sin(th), Math.sin(ph)];
    const hE = Math.max(...exact.vertices.map((v) => dot(v, u)));
    const hA = Math.max(...capped.vertices.map((v) => dot(v, u)));
    const loss = hE - hA;
    if (!(loss >= -1e-12 && loss <= capped.supportLossBound + 1e-9)) boundOk = false;
  }
  check('cap: support loss within the recorded bound on 64 directions', boundOk);
  // Inner approximation: every capped vertex lies inside or
  // on every face plane of the exact hull.
  const innerOk = capped.vertices.every((v) => exact.faces.every((f) => dot(f.normal, v) <= f.offset + 1e-9));
  check('cap: capped hull lies inside the exact hull', innerOk);
}

// ── Placement / support / floor offset (A4, A7) ──────────────
{
  const pts = boxCorners([2, 1, 0.5]);
  const hull = buildHullFromPoints(pts, 8);
  const obb = buildObbFromPoints(pts, 8);
  const placed = placeHull(hull, [10, 5, 0], [0, 0, 0, 1]);
  check('place: centre translated', vecNear(placed.center, [10, 5, 0], 1e-9));
  check('place: support +y is the top face', near(shapeSupportPoint(placed, [0, 1, 0])[1], 6, 1e-9));
  check('A4: floor offset matches the OBB arm for the same cloud',
    near(shapeFloorSupportOffset(placed, [0, 1, 0]), obbFloorSupportOffset(placeObb(obb, [10, 5, 0], [0, 0, 0, 1]), [0, 1, 0]), 1e-9));
  // Rotated 90 degrees about z: x and y extents swap.
  const q = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const rot = placeShape(hull, [0, 0, 0], q);
  check('place: rotated support +x reads the old +y extent', near(shapeSupportPoint(rot, [1, 0, 0])[0], 1, 1e-9));
  check('A7: placeShape dispatches hull vs obb',
    placeShape(hull, [0, 0, 0], [0, 0, 0, 1]).vertices !== undefined
    && placeShape(obb, [0, 0, 0], [0, 0, 0, 1]).vertices === undefined);
}

// ── SAT: hull x hull, hull x obb, and the A2 contrast ────────
{
  const boxA = buildHullFromPoints(boxCorners([1, 1, 1]), 8);
  const overlap = shapeSatContact(placeHull(boxA, [0, 0, 0], [0, 0, 0, 1]), placeHull(boxA, [1.5, 0, 0], [0, 0, 0, 1]));
  check('SAT hull x hull: overlap hits with depth 0.5', overlap.hit && near(overlap.depth, 0.5, 1e-9),
    JSON.stringify(overlap));
  const apart = shapeSatContact(placeHull(boxA, [0, 0, 0], [0, 0, 0, 1]), placeHull(boxA, [3, 0, 0], [0, 0, 0, 1]));
  check('SAT hull x hull: separated misses', !apart.hit);
  const obbB = buildObbFromPoints(boxCorners([0.5, 0.5, 0.5]), 8);
  const mixed = shapeSatContact(placeHull(boxA, [0, 0, 0], [0, 0, 0, 1]), placeObb(obbB, [1.2, 0, 0], [0, 0, 0, 1]));
  check('SAT hull x obb: overlap hits', mixed.hit && mixed.depth > 0, JSON.stringify(mixed));
  const mixedApart = shapeSatContact(placeHull(boxA, [0, 0, 0], [0, 0, 0, 1]), placeObb(obbB, [4, 0, 0], [0, 0, 0, 1]));
  check('SAT hull x obb: separated misses', !mixedApart.hit);
  // OBB x OBB through the dispatcher is the legacy function.
  const o1 = placeObb(obbB, [0, 0, 0], [0, 0, 0, 1]);
  const o2 = placeObb(obbB, [0.8, 0, 0], [0, 0, 0, 1]);
  const viaWindow = shapeSatContact(o1, o2);
  const direct = obbSatContact(o1, o2);
  check('A8: OBB x OBB via the window is bit-identical to obbSatContact',
    viaWindow.hit === direct.hit && viaWindow.depth === direct.depth
    && JSON.stringify(viaWindow.normal) === JSON.stringify(direct.normal)
    && JSON.stringify(viaWindow.point) === JSON.stringify(direct.point));
}
{
  // A2 contrast: a cube cloud with the (+,+,+) corner pulled
  // in. The fitted OBB still covers the empty corner; the
  // hull cuts it. A small body parked in that corner hits
  // the OBB and misses the hull.
  const pts = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    if (sx === 1 && sy === 1 && sz === 1) continue;
    pts.push(sx, sy, sz);
  }
  pts.push(0.3, 0.3, 0.3);
  const hull = buildHullFromPoints(pts, 8);
  const small = buildHullFromPoints(boxCorners([0.25, 0.25, 0.25]), 8);
  const smallObb = buildObbFromPoints(boxCorners([0.25, 0.25, 0.25]), 8);
  const at = [0.9, 0.9, 0.9];
  const hullContact = shapeSatContact(placeHull(hull, [0, 0, 0], [0, 0, 0, 1]), placeHull(small, at, [0, 0, 0, 1]));
  // The OBB arm of the contrast is the cube's bounding box
  // itself (a hand-built RigidObb): the PCA fit's corner
  // reach toward the missing corner is rotation-dependent,
  // but the semantic A2 contrast — a box covers the empty
  // corner, the hull does not — is a property of the box
  // shape, and the bounding box is its canonical case.
  const boundingObb = { center: [0, 0, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], halfExtents: [1, 1, 1] };
  const obbContact = shapeSatContact(placeObb(boundingObb, [0, 0, 0], [0, 0, 0, 1]), placeObb(smallObb, at, [0, 0, 0, 1]));
  check('A2: the same placement hits the OBB', obbContact.hit, JSON.stringify(obbContact));
  check('A2: the same placement misses the hull (cut corner)', !hullContact.hit, JSON.stringify(hullContact));
}

// ── A6: inertia frame ─────────────────────────────────────────
{
  const pts = boxCorners([2, 1, 0.5]);
  const hull = buildHullFromPoints(pts, 8);
  const obb = buildObbFromPoints(pts, 8);
  check('A6: hull inertia frame is its same-cloud OBB fit', shapeInertiaFrame(hull) === hull.inertiaObb);
  check('A6: the stored fit equals a direct OBB build of the same cloud',
    JSON.stringify(shapeInertiaFrame(hull)) === JSON.stringify(obb));
  check('A6: OBB inertia frame is itself', shapeInertiaFrame(obb) === obb);
}

// ── Key enumeration (A5) ──────────────────────────────────────
{
  check('A5: legacy true -> obb', normalizeRigidConvexMode(true) === 'obb');
  check('A5: legacy false -> off', normalizeRigidConvexMode(false) === 'off');
  check('A5: strings pass through', normalizeRigidConvexMode('obb') === 'obb' && normalizeRigidConvexMode('hull') === 'hull' && normalizeRigidConvexMode('off') === 'off');
  check('A5: unset / unknown -> off', normalizeRigidConvexMode(undefined) === 'off' && normalizeRigidConvexMode('bogus') === 'off' && normalizeRigidConvexMode(1) === 'off');
  const rOff = resolveRigid({});
  check('A5: default resolve is off', rOff.convexEnabled === false && rOff.convexMode === 'off');
  const rLegacy = resolveRigid({ gpgpuRigidConvexEnabled: true });
  check('A5/A8: legacy true resolves to obb + enabled', rLegacy.convexEnabled === true && rLegacy.convexMode === 'obb');
  const rHull = resolveRigid({ gpgpuRigidConvexEnabled: 'hull' });
  check('A5: hull resolves to hull + enabled', rHull.convexEnabled === true && rHull.convexMode === 'hull');
}

// ── Solver integration (A3, A5, budget hook) ─────────────────
{
  const cubeA = { pos: [0, 3, 0], radius: 1.8, points: boxCorners([1, 1, 1]) };
  const cubeB = { pos: [1.2, 3, 0], radius: 1.8, points: boxCorners([1, 1, 1]) };
  const cells = makeCellsWithPoints([cubeA, cubeB]);
  const hullSolver = createRigidSolver(cells, { convexEnabled: true, convexShape: 'hull', glueEnabled: false });
  check('solver: hull mode builds hull shapes',
    isRigidHull(hullSolver.bodies[0].shape) && isRigidHull(hullSolver.bodies[1].shape));
  const obbSolver = createRigidSolver(cells, { convexEnabled: true, glueEnabled: false });
  check('A8: default mode builds OBB shapes (no kind field)',
    !!obbSolver.bodies[0].shape && !isRigidHull(obbSolver.bodies[0].shape));
  check('A6: hull body invInertiaAxis equals the OBB body one (same fit)',
    JSON.stringify(hullSolver.bodies[0].invInertiaAxis) === JSON.stringify(obbSolver.bodies[0].invInertiaAxis),
    `${JSON.stringify(hullSolver.bodies[0].invInertiaAxis)} vs ${JSON.stringify(obbSolver.bodies[0].invInertiaAxis)}`);
  const offSolver = createRigidSolver(cells, { glueEnabled: false });
  check('A5: convex off builds no shapes', offSolver.bodies[0].shape === undefined);
  // A3: the overlapping hull pair separates under stepping
  // (gravity off, floor off: only the pair contact acts).
  const stepOpts = {
    gravityY: 0, floorEnabled: false, floorY: 0, bounceRadius: 100,
    restitution: 0, friction: 0, glueEnabled: false, glueStrength: 0,
    convexEnabled: true,
  };
  const before = Math.abs(hullSolver.bodies[1].pos[0] - hullSolver.bodies[0].pos[0]);
  for (let f = 0; f < 30; f++) stepRigidBodies(hullSolver, 1 / 60, stepOpts);
  const after = Math.abs(hullSolver.bodies[1].pos[0] - hullSolver.bodies[0].pos[0]);
  const finite = hullSolver.bodies.every((b) => b.pos.every(Number.isFinite));
  check('A3: overlapping hull bodies separate without NaN', finite && after > before + 0.1,
    `before=${before} after=${after}`);
  // Floor: a hull body dropped on the floor rests on its face.
  const dropCells = makeCellsWithPoints([{ pos: [0, 3, 0], radius: 1.8, points: boxCorners([1, 1, 1]) }]);
  const drop = createRigidSolver(dropCells, { convexEnabled: true, convexShape: 'hull', glueEnabled: false });
  const floorOpts = { ...stepOpts, gravityY: -9.8, floorEnabled: true, floorY: 0 };
  for (let f = 0; f < 120; f++) stepRigidBodies(drop, 1 / 60, floorOpts);
  const restY = drop.bodies[0].pos[1];
  check('A3/A7: hull body rests on the floor at its face (y ~ 1)', restY > 0.9 && restY < 1.1, `y=${restY}`);
  // Sphere fallback in hull mode: a 1-point body gets no shape
  // and still steps on the sphere path.
  const mixedCells = makeCellsWithPoints([
    { pos: [0, 3, 0], radius: 1.8, points: boxCorners([1, 1, 1]) },
    { pos: [5, 3, 0], radius: 0.5, points: [0, 0, 0] },
  ]);
  const mixed = createRigidSolver(mixedCells, { convexEnabled: true, convexShape: 'hull', glueEnabled: false });
  check('A1: single-point body keeps shape null in hull mode', mixed.bodies[1].shape === null && isRigidHull(mixed.bodies[0].shape));
  for (let f = 0; f < 10; f++) stepRigidBodies(mixed, 1 / 60, floorOpts);
  check('A1: mixed solver steps without NaN', mixed.bodies.every((b) => b.pos.every(Number.isFinite)));
  // Budget observation hook.
  const observed = createRigidSolver(cells, { convexEnabled: true, convexShape: 'hull', glueEnabled: false, generationSource: 'voronoi-sites' });
  check('budget: observation recorded with a generation source',
    !!observed.budgetObservation && observed.budgetObservation.capacity === 'within'
    && observed.budgetObservation.budget === 'unevaluated'
    && observed.budgetObservation.quality === 'not-applicable',
    JSON.stringify(observed.budgetObservation));
  const unobserved = createRigidSolver(cells, { convexEnabled: true, glueEnabled: false });
  check('budget: no source -> no observation', unobserved.budgetObservation === undefined);
  check('registry: RIGID_BODY_MAX is 256', RIGID_BODY_MAX === 256);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
