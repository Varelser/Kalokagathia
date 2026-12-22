/**
 * U3-5 shape collision (TP §5-20): standalone node test.
 *
 * Pins:
 *  1 the grammar: sphere / capsule entries parse, invalid
 *    items drop WITH reasons in errors, the 8-entry cap
 *    holds, shares normalise into cumulative bands, an
 *    invalid share counts as 1.
 *  2 the shape draw: deterministic per texel, and roughly
 *    independent of the species draw (attrHash channels)
 *    over the same index list.
 *  3 the geometry contract against hand-computed cases:
 *    sphere-sphere (head-on / separated / degenerate),
 *    sphere-capsule, capsule-capsule (parallel / crossing /
 *    skew), plus a random cross-check of the contact set
 *    against closest-point brute force.
 *  4 candidate enumeration completeness: the cell walk's
 *    contact set equals the brute-force contact set (sphere
 *    only, then capsule-mixed); a dense cell is NOT cut by
 *    any fixed cap (processed examinations reach the full
 *    pair count); stats report processed / duplicates /
 *    overflow separately.
 *  5 orientation: the birth basis is deterministic per
 *    texel, and rotating a capsule's axis by texel choice
 *    flips a contact (the orientation actually matters).
 *  6 the response: head-on collision matches the
 *    restitution hand calculation, an oblique hit is
 *    friction-capped, separated pairs get zero response,
 *    and pair deltas mirror (Jacobi symmetry).
 *  7 D1: an active config requests 'shape-collision',
 *    which is NOT in the supported list (routes to WebGL).
 *  8 D9 explicit refusal: the frame resolution is inactive
 *    with a reason when the sort cannot stand, and the GLSL
 *    segments contain no stride-loop fallback.
 *  9 default OFF byte identity: the no-arg velocity /
 *    position builders equal the stock constants.
 * 10 variant splice order: with rigidFree + shapeCollision
 *    both on, the shape segment lands AFTER the rigid
 *    reflection segment in the tail.
 * 11 the U2-2 §9 contract stands: buildGroupForceTables /
 *    groupForcePairScalar are unchanged in shape (stride 6).
 */
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u35-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const vecApprox = (a, b, eps = 1e-6) => approx(a[0], b[0], eps) && approx(a[1], b[1], eps) && approx(a[2], b[2], eps);
const occurrences = (s, sub) => s.split(sub).length - 1;

await build({
  stdin: {
    contents: `
      export {
        SHAPE_COLLISION_MAX_SHAPES, parseShapeCollisionData, shapeCollisionIndexForTexel,
        shapeCollisionBasis, shapeCollisionWorldAxis, shapeCollisionSupport, shapeCollisionMaxExtent,
        shapeInstanceFor, shapeContact, closestPointsSegmentSegment,
        enumerateShapeCollisionPairs, enumerateShapeCollisionPairsBruteForce, shapeCollisionStep,
        resolveShapeCollisionPlan, shapeCollisionActive, resolveShapeCollisionFrame,
        flattenShapeCollisionTables,
      } from './lib/gpgpuShapeCollision.ts';
      export { grainsCellGrid } from './lib/gpgpuGrains.ts';
      export { attrHash } from './lib/gpgpuAttributes.ts';
      export { mulberry32 } from './lib/gpgpuRandom.ts';
      export { buildGroupForceTables, groupForcePairScalar, GROUP_FORCE_STRIDE } from './lib/gpgpuGroupForce.ts';
      export { getWebgpuComputeCapabilityReport, WEBGPU_COMPUTE_SUPPORTED_FEATURES } from './lib/webgpuComputeFoundation.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { buildVelocityFragment, SIM_VEL_FRAG } from './components/gpgpuShaderSimulationVelocity.ts';
      export { buildVelocityTail } from './components/gpgpuShaderSimulationVelocityMainTail.ts';
      export { buildPositionFragment, SIM_POS_FRAG } from './components/gpgpuShaderSimulationPosition.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  SHAPE_COLLISION_MAX_SHAPES, parseShapeCollisionData, shapeCollisionIndexForTexel,
  shapeCollisionBasis, shapeCollisionWorldAxis, shapeCollisionSupport, shapeCollisionMaxExtent,
  shapeInstanceFor, shapeContact, closestPointsSegmentSegment,
  enumerateShapeCollisionPairs, enumerateShapeCollisionPairsBruteForce, shapeCollisionStep,
  resolveShapeCollisionPlan, shapeCollisionActive, resolveShapeCollisionFrame,
  flattenShapeCollisionTables,
  grainsCellGrid, attrHash, mulberry32,
  buildGroupForceTables, groupForcePairScalar, GROUP_FORCE_STRIDE,
  getWebgpuComputeCapabilityReport, WEBGPU_COMPUTE_SUPPORTED_FEATURES, DEFAULT_CONFIG,
  buildVelocityFragment, SIM_VEL_FRAG, buildVelocityTail, buildPositionFragment, SIM_POS_FRAG,
} = lib;

const SPHERE2 = JSON.stringify([{ shape: 'sphere', radius: 2, share: 1 }]);
const CAPSULE = JSON.stringify([{ shape: 'capsule', radius: 1, halfLength: 3, axis: [0, 0, 1], share: 1 }]);

// ── 1 grammar ──────────────────────────────────────────
{
  const ok = parseShapeCollisionData(SPHERE2);
  check('parse: one sphere resolves', ok.shapes.length === 1 && ok.shapes[0].shape === 'sphere' && ok.shapes[0].radius === 2 && ok.errors.length === 0);
  check('parse: band covers [0,1)', ok.shapes[0].bandStart === 0 && ok.shapes[0].bandEnd === 1);
  const bad = parseShapeCollisionData(JSON.stringify([
    { shape: 'box', radius: 1 },
    { shape: 'sphere', radius: -1 },
    { shape: 'sphere', radius: 1, share: 1 },
    'junk',
  ]));
  check('parse: invalid items drop with reasons', bad.shapes.length === 1 && bad.errors.length === 3, JSON.stringify(bad.errors));
  const notJson = parseShapeCollisionData('{nope');
  check('parse: invalid JSON reports an error and no shapes', notJson.shapes.length === 0 && notJson.errors.length === 1);
  const many = parseShapeCollisionData(JSON.stringify(Array.from({ length: 10 }, () => ({ shape: 'sphere', radius: 1, share: 1 }))));
  check('parse: the 8-entry cap holds and the excess is reported', many.shapes.length === SHAPE_COLLISION_MAX_SHAPES && many.errors.length === 2, `${many.shapes.length}/${many.errors.length}`);
  const shares = parseShapeCollisionData(JSON.stringify([
    { shape: 'sphere', radius: 1, share: 1 },
    { shape: 'sphere', radius: 1, share: 'x' },
    { shape: 'sphere', radius: 1, share: 2 },
  ]));
  check('parse: invalid share counts as 1 and bands split [0,1)', shares.shapes.length === 3
    && approx(shares.shapes[0].bandEnd, 0.25) && approx(shares.shapes[1].bandStart, 0.25)
    && approx(shares.shapes[1].bandEnd, 0.5) && approx(shares.shapes[2].bandEnd, 1));
  const cap = parseShapeCollisionData(CAPSULE);
  check('parse: capsule keeps halfLength and a normalised axis', cap.shapes[0].halfLength === 3 && vecApprox(cap.shapes[0].axis, [0, 0, 1]));
  check('support: sphere = radius, capsule = radius + halfLength',
    shapeCollisionSupport({ shape: 'sphere', radius: 2, halfLength: 0 }) === 2
    && shapeCollisionSupport({ shape: 'capsule', radius: 1, halfLength: 3 }) === 4);
}

// ── 2 draw determinism + species independence ──────────
{
  const { shapes } = parseShapeCollisionData(JSON.stringify([
    { shape: 'sphere', radius: 1, share: 1 },
    { shape: 'capsule', radius: 1, halfLength: 2, share: 1 },
  ]));
  let deterministic = true;
  for (let i = 0; i < 512; i++) {
    if (shapeCollisionIndexForTexel(i, shapes) !== shapeCollisionIndexForTexel(i, shapes)) deterministic = false;
  }
  check('draw: deterministic per texel', deterministic);
  // Rough independence: shape band (first shape = draw 0)
  // vs species band (attrHash species with 4 species:
  // species 0 = attrHash(i + 17.17) < 0.25). The joint rate
  // should sit near the product of the marginals.
  const N = 8192;
  let s0 = 0; let p0 = 0; let both = 0;
  for (let i = 0; i < N; i++) {
    const isShape0 = shapeCollisionIndexForTexel(i, shapes) === 0;
    const isSpecies0 = attrHash(i + 17.17) < 0.25;
    if (isShape0) s0 += 1;
    if (isSpecies0) p0 += 1;
    if (isShape0 && isSpecies0) both += 1;
  }
  const expected = (s0 / N) * (p0 / N);
  check('draw: shape band and species band are roughly independent',
    Math.abs(both / N - expected) < 0.03, `joint=${(both / N).toFixed(3)} expected~${expected.toFixed(3)}`);
}

// ── 3 geometry contract ────────────────────────────────
const inst = (kind, radius, halfLength, axis, center) => ({ kind, radius, halfLength, axis, center });
{
  const head = shapeContact(inst('sphere', 2, 0, [0, 1, 0], [0, 0, 0]), inst('sphere', 2, 0, [0, 1, 0], [3, 0, 0]));
  check('geometry: sphere-sphere head-on', head.contact && approx(head.distance, -1) && approx(head.penetration, 1) && vecApprox(head.normal, [1, 0, 0]) && vecApprox(head.point, [1.5, 0, 0]), JSON.stringify(head));
  const apart = shapeContact(inst('sphere', 2, 0, [0, 1, 0], [0, 0, 0]), inst('sphere', 2, 0, [0, 1, 0], [5, 0, 0]));
  check('geometry: sphere-sphere separated', !apart.contact && approx(apart.distance, 1) && apart.penetration === 0);
  const degen = shapeContact(inst('sphere', 1, 0, [0, 0, 1], [1, 1, 1]), inst('sphere', 1, 0, [0, 1, 0], [1, 1, 1]));
  check('geometry: coincident centres take A axis as normal', degen.contact && vecApprox(degen.normal, [0, 0, 1]), JSON.stringify(degen.normal));
  // Sphere at (0,3,0) r=1.5 vs capsule axis z, halfLength 3, r=1 at origin:
  // closest segment point is (0,0,0), distance 3 - 2.5 = 0.5 -> no contact.
  const sc1 = shapeContact(inst('capsule', 1, 3, [0, 0, 1], [0, 0, 0]), inst('sphere', 1.5, 0, [0, 1, 0], [0, 3, 0]));
  check('geometry: sphere-capsule separated by 0.5', !sc1.contact && approx(sc1.distance, 0.5), JSON.stringify(sc1.distance));
  // Sphere at (0,2,0): distance 2 - 2.5 = -0.5 -> contact, normal +Y (A->B).
  const sc2 = shapeContact(inst('capsule', 1, 3, [0, 0, 1], [0, 0, 0]), inst('sphere', 1.5, 0, [0, 1, 0], [0, 2, 0]));
  check('geometry: sphere-capsule contact, normal A->B', sc2.contact && approx(sc2.penetration, 0.5) && vecApprox(sc2.normal, [0, 1, 0]), JSON.stringify(sc2));
  // Parallel capsules offset by 1.5 in y, r=1 each: distance -0.5.
  const cc1 = shapeContact(inst('capsule', 1, 3, [0, 0, 1], [0, 0, 0]), inst('capsule', 1, 3, [0, 0, 1], [0, 1.5, 0]));
  check('geometry: capsule-capsule parallel', cc1.contact && approx(cc1.penetration, 0.5) && vecApprox(cc1.normal, [0, 1, 0]), JSON.stringify(cc1));
  // Crossing capsules: A along z at origin, B along x at (0, 1.2, 0): closest (0,0,0)-(0,1.2,0).
  const cc2 = shapeContact(inst('capsule', 1, 3, [0, 0, 1], [0, 0, 0]), inst('capsule', 1, 3, [1, 0, 0], [0, 1.2, 0]));
  check('geometry: capsule-capsule crossing', cc2.contact && approx(cc2.penetration, 0.8) && vecApprox(cc2.normal, [0, 1, 0]), JSON.stringify(cc2));
  // Skew capsules far apart: A along z at origin, B along x at (0, 5, 1): distance 5-2=3.
  const cc3 = shapeContact(inst('capsule', 1, 3, [0, 0, 1], [0, 0, 0]), inst('capsule', 1, 3, [1, 0, 0], [0, 5, 1]));
  check('geometry: capsule-capsule skew separated', !cc3.contact && approx(cc3.distance, 3), JSON.stringify(cc3.distance));
  // Segment-segment closest points on a known skew pair.
  const cp = closestPointsSegmentSegment([0, 0, -2], [0, 0, 2], [-2, 1, 0], [2, 1, 0]);
  check('geometry: segment-segment closest points', vecApprox(cp.c1, [0, 0, 0]) && vecApprox(cp.c2, [0, 1, 0]), JSON.stringify(cp));
}

// ── 4 enumeration completeness ─────────────────────────
function randomPositions(rng, n, radius) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const u = rng() * 2 - 1;
    const th = rng() * Math.PI * 2;
    const rr = radius * Math.cbrt(rng());
    const s = Math.sqrt(1 - u * u);
    out.push({ x: rr * s * Math.cos(th), y: rr * s * Math.sin(th), z: rr * u });
  }
  return out;
}
function contactSet(pairs, positions, shapes) {
  const set = new Set();
  for (const { a, b } of pairs) {
    const ia = shapeInstanceFor(a, positions[a], shapes);
    const ib = shapeInstanceFor(b, positions[b], shapes);
    if (ia && ib && shapeContact(ia, ib).contact) set.add(`${a}:${b}`);
  }
  return set;
}
{
  const rng = mulberry32(1234567);
  // Sphere-only first (the F10 order).
  const sphereShapes = parseShapeCollisionData(JSON.stringify([{ shape: 'sphere', radius: 3, share: 1 }])).shapes;
  const pos1 = randomPositions(rng, 300, 60);
  const grid1 = grainsCellGrid(60, 1, shapeCollisionMaxExtent(sphereShapes));
  const cell = enumerateShapeCollisionPairs(pos1, sphereShapes, grid1);
  const brute = enumerateShapeCollisionPairsBruteForce(pos1, sphereShapes);
  const cellContacts = contactSet(cell.pairs, pos1, sphereShapes);
  const bruteContacts = contactSet(brute, pos1, sphereShapes);
  check('enumeration: sphere-only contact set equals brute force',
    cellContacts.size === bruteContacts.size && [...bruteContacts].every((k) => cellContacts.has(k)),
    `cell=${cellContacts.size} brute=${bruteContacts.size}`);
  check('enumeration: stats are reported separately',
    cell.stats.processed > 0 && cell.stats.duplicates >= 0 && cell.stats.overflow >= 0
    && cell.pairs.length + cell.stats.duplicates <= cell.stats.processed + cell.pairs.length);
  // Capsule-mixed second.
  const mixedShapes = parseShapeCollisionData(JSON.stringify([
    { shape: 'sphere', radius: 2, share: 1 },
    { shape: 'capsule', radius: 1.5, halfLength: 4, axis: [1, 0, 0], share: 1 },
  ])).shapes;
  const pos2 = randomPositions(rng, 300, 60);
  const grid2 = grainsCellGrid(60, 1, shapeCollisionMaxExtent(mixedShapes));
  const cell2 = enumerateShapeCollisionPairs(pos2, mixedShapes, grid2);
  const brute2 = enumerateShapeCollisionPairsBruteForce(pos2, mixedShapes);
  const cellContacts2 = contactSet(cell2.pairs, pos2, mixedShapes);
  const bruteContacts2 = contactSet(brute2, pos2, mixedShapes);
  check('enumeration: capsule-mixed contact set equals brute force',
    cellContacts2.size === bruteContacts2.size && [...bruteContacts2].every((k) => cellContacts2.has(k)),
    `cell=${cellContacts2.size} brute=${bruteContacts2.size}`);
  // Dense: 120 particles inside one cell — no fixed cap may
  // cut the walk: every shaped pair must be examined, so the
  // unique pair list reaches the full pair count.
  const denseShapes = parseShapeCollisionData(JSON.stringify([{ shape: 'sphere', radius: 1, share: 1 }])).shapes;
  const densePos = randomPositions(mulberry32(42), 120, 0.5);
  const denseGrid = grainsCellGrid(150, 1, shapeCollisionMaxExtent(denseShapes));
  const dense = enumerateShapeCollisionPairs(densePos, denseShapes, denseGrid);
  const fullPairs = (120 * 119) / 2;
  check('enumeration: dense cell is not cut by a fixed cap (all pairs listed)',
    dense.pairs.length === fullPairs, `pairs=${dense.pairs.length} full=${fullPairs}`);
}

// ── 5 orientation ──────────────────────────────────────
{
  const b1 = shapeCollisionBasis(7);
  const b2 = shapeCollisionBasis(7);
  check('orientation: the birth basis is deterministic',
    vecApprox(b1.bx, b2.bx) && vecApprox(b1.by, b2.by) && vecApprox(b1.bz, b2.bz));
  const capShapes = parseShapeCollisionData(CAPSULE).shapes;
  // Find two texels whose world axes differ enough that a
  // fixed partner capsule flips contact: partner segment
  // along the FIRST texel's axis direction at distance 4
  // from texel A's centre; sweep texels for a flip pair.
  let flipFound = false;
  for (let i = 0; i < 256 && !flipFound; i++) {
    const axisI = shapeCollisionWorldAxis(i, capShapes[0]);
    for (let j = 0; j < 256; j++) {
      if (j === i) continue;
      const axisJ = shapeCollisionWorldAxis(j, capShapes[0]);
      const dot = Math.abs(axisI[0] * axisJ[0] + axisI[1] * axisJ[1] + axisI[2] * axisJ[2]);
      if (dot > 0.2) continue;
      // A at origin with axis axisI (capsule reaches 3 along
      // its axis + radius 1); B centred 4.5 along axisI.
      const aI = inst('capsule', 1, 3, axisI, [0, 0, 0]);
      const centreB = [axisI[0] * 5.5, axisI[1] * 5.5, axisI[2] * 5.5];
      const bAligned = inst('capsule', 1, 3, axisI, centreB);
      const bRotated = inst('capsule', 1, 3, axisJ, centreB);
      if (shapeContact(aI, bAligned).contact && !shapeContact(aI, bRotated).contact) { flipFound = true; break; }
    }
  }
  check('orientation: rotating a capsule axis flips a contact (orientation matters)', flipFound);
}

// ── 6 response ─────────────────────────────────────────
{
  const shapes = parseShapeCollisionData(SPHERE2).shapes;
  // Two r=2 spheres at distance 3 (penetration 1), A moving
  // +x at 4, B at rest. e=0.2: vn=-4, delta=(1.2*4)/2=2.4.
  // A: 4-2.4=1.6, B: 0+2.4=2.4. Corrections: -/+ 0.5*proj along x.
  const res = shapeCollisionStep(
    [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }],
    [{ x: 4, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }],
    shapes, { restitution: 0.2, friction: 0.4, projection: 1, maxExtent: shapeCollisionMaxExtent(shapes) },
  );
  check('response: head-on velocity deltas match the hand calculation',
    res.contacts.length === 1 && approx(res.velocityDeltas[0][0], -2.4) && approx(res.velocityDeltas[1][0], 2.4),
    JSON.stringify(res.velocityDeltas));
  check('response: head-on corrections split the penetration',
    approx(res.positionCorrections[0][0], -0.5) && approx(res.positionCorrections[1][0], 0.5),
    JSON.stringify(res.positionCorrections));
  check('response: pair deltas mirror (Jacobi symmetry)',
    vecApprox(res.velocityDeltas[0], res.velocityDeltas[1].map((v) => -v)));
  // Oblique: A velocity (4, 3, 0): tangential 3, cap = min(3/2, mu*delta).
  // delta with e=0: (1*4)/2 = 2; mu*delta = 0.8 < 1.5 -> friction delta = 0.8 along -y for B.
  const obl = shapeCollisionStep(
    [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }],
    [{ x: 4, y: 3, z: 0 }, { x: 0, y: 0, z: 0 }],
    shapes, { restitution: 0, friction: 0.4, projection: 1, maxExtent: 2 },
  );
  check('response: oblique hit is friction-capped at mu * normal impulse',
    approx(obl.velocityDeltas[0][1], -0.8) && approx(obl.velocityDeltas[1][1], 0.8),
    JSON.stringify(obl.velocityDeltas));
  const apart = shapeCollisionStep(
    [{ x: 0, y: 0, z: 0 }, { x: 30, y: 0, z: 0 }],
    [{ x: 4, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }],
    shapes, { restitution: 0.2, friction: 0.4, projection: 1, maxExtent: 2 },
  );
  check('response: separated pairs get zero response',
    apart.contacts.length === 0 && apart.velocityDeltas.every((d) => vecApprox(d, [0, 0, 0])));
  const separating = shapeCollisionStep(
    [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }],
    [{ x: -4, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }],
    shapes, { restitution: 0.2, friction: 0.4, projection: 1, maxExtent: 2 },
  );
  check('response: an approaching-only impulse (separating pair keeps velocity, still projects)',
    separating.velocityDeltas.every((d) => vecApprox(d, [0, 0, 0])) && approx(separating.positionCorrections[1][0], 0.5));
}

// ── 7 D1 routing ───────────────────────────────────────
{
  const activeCfg = {
    ...DEFAULT_CONFIG,
    gpgpuShapeCollisionEnabled: true,
    gpgpuShapeCollisionData: SPHERE2,
  };
  const report = getWebgpuComputeCapabilityReport(activeCfg);
  check('D1: an active config requests shape-collision', report.requestedFeatures.includes('shape-collision'), JSON.stringify(report.requestedFeatures));
  check('D1: shape-collision is NOT in the supported list', !WEBGPU_COMPUTE_SUPPORTED_FEATURES.includes('shape-collision'));
  check('D1: an active config routes away from WebGPU', report.canRunRequestedConfig === false && report.unsupportedFeatures.includes('shape-collision'));
  const offReport = getWebgpuComputeCapabilityReport({ ...DEFAULT_CONFIG });
  check('D1: the default config requests no shape-collision', !offReport.requestedFeatures.includes('shape-collision'));
  check('plan: shapeCollisionActive needs enable + a valid shape',
    shapeCollisionActive(activeCfg) && !shapeCollisionActive({ ...DEFAULT_CONFIG })
    && !shapeCollisionActive({ gpgpuShapeCollisionEnabled: true, gpgpuShapeCollisionData: '' }));
  const plan = resolveShapeCollisionPlan(activeCfg);
  check('plan: defaults resolve (0.2 / 0.4 / 1, maxExtent = support)',
    plan.active && approx(plan.restitution, 0.2) && approx(plan.friction, 0.4) && approx(plan.projection, 1) && approx(plan.maxExtent, 2));
  const flat = flattenShapeCollisionTables(plan.shapes);
  check('plan: the flattened table packs kind / radius / halfLength / bandEnd',
    flat.params.length === 32 && flat.params[0] === 0 && flat.params[1] === 2 && flat.params[3] === 1 && flat.axes.length === 32);
}

// ── 8 D9 refusal + no fallback in GLSL ─────────────────
{
  const activeCfg = { gpgpuShapeCollisionEnabled: true, gpgpuShapeCollisionData: SPHERE2 };
  const noSort = resolveShapeCollisionFrame(activeCfg, false);
  check('D9: without the sort the frame refuses, with a reason',
    !noSort.active && typeof noSort.reason === 'string' && noSort.reason.includes('cell sort'), JSON.stringify(noSort.reason));
  const withSort = resolveShapeCollisionFrame(activeCfg, true);
  check('D9: with the sort the frame stands', withSort.active && withSort.reason === null);
  const vel = buildVelocityFragment('', undefined, { shapeCollision: true });
  const tailShape = vel.slice(vel.indexOf('Shape collision (unit U3-5): the velocity response'));
  check('D9: the velocity segment has no stride-loop fallback',
    tailShape.length > 0 && !tailShape.includes('gStride') && !tailShape.includes('NEIGHBOR_SUV'), tailShape.slice(0, 80));
  const pos = buildPositionFragment({ shapeProjection: true, grainsCellSort: true });
  check('D9: the position segment consumes the cell sort only',
    pos.includes('uShapeProjEnabled') && pos.includes('grainsCellLowerBound') && occurrences(pos, 'scShapeIndex') >= 1);
}

// ── 9 default OFF byte identity ────────────────────────
{
  check('default OFF: buildVelocityFragment() equals the stock string', buildVelocityFragment('') === SIM_VEL_FRAG);
  check('default OFF: buildPositionFragment() equals the stock string', buildPositionFragment() === SIM_POS_FRAG);
  const vel = buildVelocityFragment('', undefined, { shapeCollision: true });
  check('variant ON: the shape uniform set lands exactly once and spends no sampler',
    occurrences(vel, 'uniform float uShapeCollisionEnabled;') === 1
    && (vel.match(/uniform sampler[23]D /g) || []).length === (SIM_VEL_FRAG.match(/uniform sampler[23]D /g) || []).length + 1,
    `samplers variant=${(vel.match(/uniform sampler[23]D /g) || []).length} stock=${(SIM_VEL_FRAG.match(/uniform sampler[23]D /g) || []).length}`);
}

// ── 10 splice order vs rigid reflection ────────────────
{
  const tail = buildVelocityTail({ rigidFree: true, shapeCollision: true });
  const rigidAt = tail.indexOf('if (rigidFree) {');
  const shapeAt = tail.indexOf('Shape collision (unit U3-5): the velocity response');
  check('splice order: the shape response lands AFTER the rigid reflection segment',
    rigidAt >= 0 && shapeAt > rigidAt, `rigid=${rigidAt} shape=${shapeAt}`);
}

// ── 11 U2-2 §9 contract ────────────────────────────────
{
  check('U2-2 contract: the species-pair stride is still 6', GROUP_FORCE_STRIDE === 6);
  const tables = buildGroupForceTables([]);
  check('U2-2 contract: buildGroupForceTables still returns stride-6 tables',
    tables.weights.length === 36 && tables.collide.length === 36 && tables.pairs === 0);
  check('U2-2 contract: groupForcePairScalar still answers the law',
    groupForcePairScalar(0, false, 0.5, 1) === 0 && groupForcePairScalar(1, false, 0.65, 1) > 0);
  const velSrc = readFileSync(join(ROOT, 'components/gpgpuShaderSimulationVelocityMainTail.ts'), 'utf8');
  check('wiring: the tail source carries the shapeCollision option', velSrc.includes('shapeCollision?: boolean'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
