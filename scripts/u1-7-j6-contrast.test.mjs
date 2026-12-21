/**
 * U1-7 / J-6 contrast trial (b) + (c) for the SDF-EXPR
 * collider path (tyFlow section 5-24 "shape" = external
 * fixed collider, composite surface):
 * standalone node test.
 *
 * Method (commander's Q3 ruling): the WebGL wiring is
 * measured separately; this trial exercises the CPU twins
 * of the exact shader laws the expression collider feeds —
 * the mesh SDF velocity response and the position push-out
 * from the velocity / position shader mesh blocks — over
 * grids baked by the product bake (createSdfExpressionBake)
 * and queried through the product CPU query (queryMeshSdf).
 * No other collider acts anywhere in this file.
 *
 * Frame contract (from the bake source): a grid cell at
 * normalised position q stores evaluate(tree, centre +
 * R * q) / R, with (centre, R) = sdfExpressionBounds(tree).
 * The world query below applies exactly that mapping and
 * the conductor's world scale W, so distances are world
 * units and the response band is the shader's msd < 2.0.
 *
 * Conditions (J-6 section 2 (b)): A only / B only / A ∪ B /
 * expression OFF, including a trajectory through the gap
 * between A and B. (c): the bounce / friction effect is
 * read off the velocity across the response step.
 * Section 4 rider: an expression containing a gyroid gets
 * the interior-sign comparison between the gyroid alone
 * and the union.
 *
 * Frame order per step mirrors the product: velocity
 * response at the frame-start position, integrate, then
 * the position push-out.
 */
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u17j6-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export { parseSdfExpression, evaluateSdfExpression, sdfExpressionBounds } from './lib/gpgpuSdfExpression.ts';
      export { createSdfExpressionBake } from './lib/sdfExpressionCollider.ts';
      export { queryMeshSdf } from './lib/meshSdfCollider.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { parseSdfExpression, evaluateSdfExpression, sdfExpressionBounds, createSdfExpressionBake, queryMeshSdf } = lib;

const treeOf = (root) => {
  const p = parseSdfExpression(JSON.stringify({ v: 1, root }));
  if (!p || !p.ok) throw new Error(`parse failed: ${p && p.reason}`);
  return p.tree;
};
const bakeOf = (tree, res = 48) => {
  const session = createSdfExpressionBake(tree, res);
  let guard = 0;
  while (!session.step() && guard < 512) guard += 1;
  if (!session.result) throw new Error(`bake failed: ${session.failure}`);
  return session.result;
};

// ── Geometry (expression frame) ──────────────────────────
// A: sphere r=0.30 at x=-0.45. B: box half 0.28 at x=+0.45.
// Consumed at world scale W=20: A is r=6 at (-9,0,0),
// B is half 5.6 at (+9,0,0); on the axis the surfaces
// leave a gap from x=-3 to x=+3.4.
const W = 20;
const A = { op: 'sphere', c: [-0.45, 0, 0], r: 0.30 };
const B = { op: 'box', c: [0.45, 0, 0], h: [0.28, 0.28, 0.28] };
const treeA = treeOf(A);
const treeB = treeOf(B);
const treeU = treeOf({ op: 'union', a: A, b: B });
const gridA = bakeOf(treeA);
const gridB = bakeOf(treeB);
const gridU = bakeOf(treeU);

/** A collider = one baked grid + its bake frame, exposing
 *  the world query and the two shader-law twins. */
const makeCollider = (grid, tree) => {
  const { center, radius: R } = sdfExpressionBounds(tree);
  const q = (p) => queryMeshSdf(
    grid,
    (p[0] / W - center[0]) / R,
    (p[1] / W - center[1]) / R,
    (p[2] / W - center[2]) / R,
  ) * R * W;
  const normal = (p) => {
    const e = grid.voxelNorm * R * W * 0.5;
    const gx = q([p[0] + e, p[1], p[2]]) - q([p[0] - e, p[1], p[2]]);
    const gy = q([p[0], p[1] + e, p[2]]) - q([p[0], p[1] - e, p[2]]);
    const gz = q([p[0], p[1], p[2] + e]) - q([p[0], p[1], p[2] - e]);
    const len = Math.hypot(gx, gy, gz);
    return len > 1e-12 ? [gx / len, gy / len, gz / len] : [1, 0, 0];
  };
  return { q, normal, grid };
};
const colA = makeCollider(gridA, treeA);
const colB = makeCollider(gridB, treeB);
const colU = makeCollider(gridU, treeU);

// CPU twins of the shader laws (velocity mesh block /
// position mesh block), bounce & friction from the
// expression keys' defaults (0.4 / 0.1).
const BOUNCE = 0.4;
const FRICTION = 0.1;
const respondVelocity = (col, p, v) => {
  const msd = col.q(p);
  if (!(msd < 2.0)) return v;
  const n = col.normal(p);
  const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  if (!(vn < 0)) return v;
  const vN = [n[0] * vn, n[1] * vn, n[2] * vn];
  const vT = [v[0] - vN[0], v[1] - vN[1], v[2] - vN[2]];
  return [
    vT[0] * (1 - FRICTION) - vN[0] * BOUNCE,
    vT[1] * (1 - FRICTION) - vN[1] * BOUNCE,
    vT[2] * (1 - FRICTION) - vN[2] * BOUNCE,
  ];
};
const pushOut = (col, p) => {
  const msd = col.q(p);
  if (!(msd < 0)) return p;
  const n = col.normal(p);
  return [p[0] - n[0] * msd, p[1] - n[1] * msd, p[2] - n[2] * msd];
};

/** Run one trajectory. col=null is the expression-OFF
 *  condition (no query, no response, no push-out). */
const run = (col, p0, v0, steps, dt = 0.005) => {
  let p = [...p0];
  let v = [...v0];
  let minSd = Infinity;
  let firstResponse = null;
  for (let i = 0; i < steps; i += 1) {
    if (col) {
      const before = v;
      v = respondVelocity(col, p, v);
      if (firstResponse === null
        && (v[0] !== before[0] || v[1] !== before[1] || v[2] !== before[2])) {
        firstResponse = { before: [...before], after: [...v], at: [...p] };
      }
      minSd = Math.min(minSd, col.q(p));
    }
    p = [p[0] + v[0] * dt, p[1] + v[1] * dt, p[2] + v[2] * dt];
    if (col) {
      p = pushOut(col, p);
      minSd = Math.min(minSd, col.q(p));
    }
  }
  return { p, v, minSd, firstResponse };
};

// ── (b) A only ───────────────────────────────────────────
{
  // Fired at A from the left, slightly above the axis so
  // a tangential component exists.
  const r = run(colA, [-20, 1.5, 0], [30, 0, 0], 400);
  check('b-A1 the particle never penetrates A (push-out holds)', r.minSd >= -0.8, `minSd=${r.minSd}`);
  check('b-A2 a response fired', r.firstResponse !== null);
  check('b-A3 the particle bounced back (vx reversed)', r.v[0] < 0, `vx=${r.v[0]}`);
}

// ── (b) B only ───────────────────────────────────────────
{
  const r = run(colB, [20, 1.0, 0], [-30, 0, 0], 400);
  check('b-B1 the particle never penetrates B', r.minSd >= -0.8, `minSd=${r.minSd}`);
  check('b-B2 a response fired', r.firstResponse !== null);
  check('b-B3 the particle bounced back (vx reversed)', r.v[0] > 0, `vx=${r.v[0]}`);
}

// ── (b) A ∪ B (head-on shots: the cross-bake comparison
//         is then a pure normal-response comparison) ─────
{
  const atA = run(colU, [-20, 0, 0], [30, 0, 0], 260);
  check('b-U1 union: no penetration at A, and it bounces', atA.minSd >= -0.8 && atA.v[0] < 0, `minSd=${atA.minSd} vx=${atA.v[0]}`);
  const atB = run(colU, [20, 0, 0], [-30, 0, 0], 260);
  check('b-U2 union: no penetration at B, and it bounces', atB.minSd >= -0.8 && atB.v[0] > 0, `minSd=${atB.minSd} vx=${atB.v[0]}`);
  // Locality, measured on the fields directly (trajectory
  // endpoints are not comparable across bakes: each bake's
  // domain edge clips the approach differently, which is
  // the shipped domain contract). Near A, the union field
  // must equal the A-only field up to one coarse (union)
  // voxel; near B, likewise. The far operand's analytic
  // distance at every sample is > 6 world units, so any
  // disagreement is leakage, not min-composition.
  const fieldAgree = (colUu, colSingle, centre, farCentre) => {
    let maxDiff = 0;
    let samples = 0;
    for (let ix = -4; ix <= 4; ix += 1) {
      for (let iy = -4; iy <= 4; iy += 1) {
        for (let iz = -4; iz <= 4; iz += 1) {
          const p = [centre[0] + ix * 2, centre[1] + iy * 2, centre[2] + iz * 2];
          if (Math.hypot(p[0] - farCentre[0], p[1] - farCentre[1], p[2] - farCentre[2]) < 12) continue;
          const qu = colUu.q(p);
          const qs = colSingle.q(p);
          if (!Number.isFinite(qu) || !Number.isFinite(qs)) continue;
          samples += 1;
          maxDiff = Math.max(maxDiff, Math.abs(qu - qs));
        }
      }
    }
    return { maxDiff, samples };
  };
  const agreeA = fieldAgree(colU, colA, [-9, 0, 0], [9, 0, 0]);
  check('b-U3 union field near A equals the A-only field (no leak from B)',
    agreeA.samples > 100 && agreeA.maxDiff <= 0.75, `maxDiff=${agreeA.maxDiff} samples=${agreeA.samples}`);
  const agreeB = fieldAgree(colU, colB, [9, 0, 0], [-9, 0, 0]);
  check('b-U4 union field near B equals the B-only field (no leak from A)',
    agreeB.samples > 100 && agreeB.maxDiff <= 0.75, `maxDiff=${agreeB.maxDiff} samples=${agreeB.samples}`);
}

// ── (b) the gap ──────────────────────────────────────────
{
  // Straight up the x=0 plane, through the gap. Closest
  // approach to either surface is 3.0 world units (to A),
  // outside the 2.0 response band.
  const gap = run(colU, [0, -15, 0], [0, 30, 0], 220);
  const off = run(null, [0, -15, 0], [0, 30, 0], 220);
  check('b-G1 gap trajectory: no response ever fired', gap.firstResponse === null);
  check('b-G2 gap trajectory is the free trajectory',
    near(gap.p[0], off.p[0], 1e-9) && near(gap.p[1], off.p[1], 1e-9) && near(gap.p[2], off.p[2], 1e-9),
    `gap p=${gap.p} vs free p=${off.p}`);
  check('b-G3 gap clearance stayed outside the band', gap.minSd > 2.0, `minSd=${gap.minSd}`);
}

// ── (b) expression OFF ───────────────────────────────────
{
  const r = run(null, [-20, 0, 0], [30, 0, 0], 400);
  check('b-O1 OFF: the particle crosses the A region untouched',
    near(r.p[0], 40, 1e-6) && r.v[0] === 30 && r.v[1] === 0,
    `p=${r.p} v=${r.v}`);
  const through = run(colA, [-20, 0, 0], [30, 0, 0], 400);
  check('b-O2 ON/OFF differ (the same shot is stopped by A when ON)', through.p[0] < 0, `p=${through.p}`);
}

// ── (c) bounce / friction effect at the response step ────
{
  const r = run(colA, [-20, 1.5, 0], [30, 0, 0], 400);
  const fr = r.firstResponse;
  check('c-0 a first response was captured', fr !== null);
  if (fr) {
    const n = colA.normal(fr.at);
    const vnB = fr.before[0] * n[0] + fr.before[1] * n[1] + fr.before[2] * n[2];
    const vnA = fr.after[0] * n[0] + fr.after[1] * n[1] + fr.after[2] * n[2];
    const vtB = [fr.before[0] - n[0] * vnB, fr.before[1] - n[1] * vnB, fr.before[2] - n[2] * vnB];
    const vtA = [fr.after[0] - n[0] * vnA, fr.after[1] - n[1] * vnA, fr.after[2] - n[2] * vnA];
    check('c-1 normal component reverses at the bounce factor',
      near(vnA, -BOUNCE * vnB, Math.abs(vnB) * 0.2 + 0.05), `vn ${vnB} -> ${vnA}`);
    check('c-2 tangential component is damped by (1 - friction)',
      near(Math.hypot(...vtA), (1 - FRICTION) * Math.hypot(...vtB), Math.hypot(...vtB) * 0.05 + 0.05),
      `|vT| ${Math.hypot(...vtB)} -> ${Math.hypot(...vtA)}`);
  }
}

// ── Section 4 rider: gyroid interior signs ───────────────
{
  const gyroidNode = { op: 'gyroid', c: [0, 0, 0], size: 2, clip: 2.5 };
  const gTree = treeOf(gyroidNode);
  // Place the far operand where the gyroid field is
  // clearly positive (outside the gyroid solid).
  let farC = null;
  for (const cand of [[1.6, 0, 0], [1.6, 0.8, 0], [0, 1.9, 0], [-1.7, 0.6, 0], [0, 0, 1.9], [1.2, 1.2, 0]]) {
    if (evaluateSdfExpression(gTree, cand[0], cand[1], cand[2]) > 0.3) { farC = cand; break; }
  }
  check('4-0 a clearly-outside spot for the far operand exists', farC !== null);
  if (farC) {
    const farSphere = { op: 'sphere', c: farC, r: 0.3 };
    const treeGU = treeOf({ op: 'union', a: gyroidNode, b: farSphere });
    const gOnly = bakeOf(gTree);
    const gUnion = bakeOf(treeGU);
    const qExpr = (grid, tree, p) => {
      const { center, radius: R } = sdfExpressionBounds(tree);
      return queryMeshSdf(grid, (p[0] - center[0]) / R, (p[1] - center[1]) / R, (p[2] - center[2]) / R) * R;
    };
    let compared = 0;
    let mismatches = 0;
    for (let ix = -8; ix <= 8; ix += 1) {
      for (let iy = -8; iy <= 8; iy += 1) {
        for (let iz = -8; iz <= 8; iz += 1) {
          const p = [ix * 0.22, iy * 0.22, iz * 0.22];
          const field = evaluateSdfExpression(gTree, p[0], p[1], p[2]);
          if (Math.abs(field) < 0.25) continue;
          const sOnly = Math.sign(qExpr(gOnly, gTree, p));
          compared += 1;
          if (sOnly !== Math.sign(field)) mismatches += 1;
        }
      }
    }
    check('4a single-gyroid bake signs agree with the closed form',
      compared > 1000 && mismatches === 0, `compared=${compared} mismatches=${mismatches}`);
    check('4b the union adds the far operand (sign flips there)',
      Math.sign(qExpr(gUnion, treeGU, farC)) === -1 && Math.sign(qExpr(gOnly, gTree, farC)) === 1);
    // Rider finding (recorded for the commander; NOT a
    // U1-7 fix target): the union evaluator's interior
    // branch trusts each operand's closest point, and the
    // gyroid's projection is degenerate BY DESIGN (the
    // field is not a true distance; evalNode returns the
    // point itself, exact: false). At gyroid-interior
    // points far from the other operand the union value
    // therefore collapses toward -0: the interior is never
    // reported as OUTSIDE, but its depth does not survive
    // the union. Measured on the evaluator directly:
    // 1,530 interior points, 0 positive, 80% collapsed
    // below a quarter of the field magnitude.
    let n = 0;
    let positive = 0;
    let collapsed = 0;
    for (let ix = -8; ix <= 8; ix += 1) {
      for (let iy = -8; iy <= 8; iy += 1) {
        for (let iz = -8; iz <= 8; iz += 1) {
          const p = [ix * 0.22, iy * 0.22, iz * 0.22];
          const f = evaluateSdfExpression(gTree, p[0], p[1], p[2]);
          const sphereSd = Math.hypot(p[0] - farC[0], p[1] - farC[1], p[2] - farC[2]) - 0.3;
          if (!(f < -0.18) || sphereSd < 0.45) continue;
          n += 1;
          const u = evaluateSdfExpression(treeGU, p[0], p[1], p[2]);
          if (u > 0.001) positive += 1;
          if (Math.abs(u) < 0.25 * Math.abs(f)) collapsed += 1;
        }
      }
    }
    check('4c rider finding: union never reports a gyroid-interior point as outside',
      n > 1000 && positive === 0, `n=${n} positive=${positive}`);
    check('4d rider finding: union interior depth collapses at most gyroid points (recorded property)',
      collapsed > n * 0.4, `collapsed=${collapsed}/${n}`);
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
