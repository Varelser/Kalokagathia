// Dedicated tests for CURVE-READ-REFINE: the parameter
// track curve evaluation reads each segment as the cubic
// Bézier the asset defines (the same handles the path
// reading draws), instead of the linear interpolation.
// Fixed here: zero-handle identity with the linear read,
// agreement with the path reading on handled curves,
// anchor / end / degenerate behaviour unchanged, and the
// non-monotone rule (first arrival + the
// 'curve-non-monotone' problem reason).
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
const near = (a, b, eps = 1e-9) => a !== null && Math.abs(a - b) < eps;

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const PC = await loadFile('lib/gpgpuParamCurves.ts');
const CA = await loadFile('lib/gpgpuCurveAssets.ts');

// The pre-refinement linear read, kept here as the
// reference for the zero-handle identity.
function linearRead(curve, tNorm) {
  const anchors = [...curve.anchors].sort((a, b) => a.p[0] - b.p[0]);
  if (anchors.length === 0) return null;
  if (anchors.length === 1) return anchors[0].p[1];
  const minX = anchors[0].p[0];
  const maxX = anchors[anchors.length - 1].p[0];
  if (!(maxX > minX)) return anchors[0].p[1];
  const x = minX + Math.min(1, Math.max(0, tNorm)) * (maxX - minX);
  for (let i = 0; i + 1 < anchors.length; i += 1) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (x <= b.p[0] || i + 2 === anchors.length) {
      const span = b.p[0] - a.p[0];
      const f = span > 0 ? (x - a.p[0]) / span : 0;
      return a.p[1] + (b.p[1] - a.p[1]) * Math.min(1, Math.max(0, f));
    }
  }
  return anchors[anchors.length - 1].p[1];
}

const A = (p, i = [0, 0, 0], o = [0, 0, 0]) => ({ p, in: i, out: o });

// --- zero handles: the read is the linear read, exactly ---
const flat = {
  name: 'flat', closed: false,
  anchors: [A([10, 4, 0]), A([0, 0, 0]), A([5, 2, 0]), A([7, -1, 0])],
};
let flatOk = true;
for (const t of [0, 0.1, 0.25, 1 / 3, 0.5, 0.7, 0.9, 1, -0.5, 1.5]) {
  if (PC.evaluateCurveFunction(flat, t) !== linearRead(flat, t)) flatOk = false;
}
check('zero-handle curves read exactly as the linear read', flatOk);
check('a zero-handle curve is monotone', PC.curveHasNonMonotoneSegment(flat) === false);

// --- handled curve: the read follows the path reading ---
const bend = {
  name: 'bend', closed: false,
  anchors: [
    A([0, 0, 0], [0, 0, 0], [0.25, 0.9, 0]),
    A([1, 1, 0], [-0.25, -0.9, 0], [0, 0, 0]),
  ],
};
let pathOk = true;
for (let k = 1; k < 20; k += 1) {
  const t = k / 20;
  const [px, py] = CA.cubicBezierPoint(
    bend.anchors[0].p,
    bend.anchors[0].p.map((v, i) => v + bend.anchors[0].out[i]),
    bend.anchors[1].p.map((v, i) => v + bend.anchors[1].in[i]),
    bend.anchors[1].p, t,
  );
  if (!near(PC.evaluateCurveFunction(bend, px), py, 1e-6)) pathOk = false;
}
check('a handled curve reads the same curve the path reading draws', pathOk);
check('the handled read differs from the linear read inside the segment',
  Math.abs(PC.evaluateCurveFunction(bend, 0.25) - linearRead(bend, 0.25)) > 0.05);
check('a y-bent but x-monotone curve is not flagged', PC.curveHasNonMonotoneSegment(bend) === false);

// --- anchors, ends, degenerate shapes: unchanged ---
check('anchor positions read the anchor values',
  PC.evaluateCurveFunction(bend, 0) === 0 && PC.evaluateCurveFunction(bend, 1) === 1);
check('out-of-range positions hold the end values',
  PC.evaluateCurveFunction(bend, -1) === 0 && PC.evaluateCurveFunction(bend, 2) === 1);
check('a single anchor reads its y',
  PC.evaluateCurveFunction({ name: 's', closed: false, anchors: [A([3, 7, 0])] }, 0.4) === 7);
check('an empty curve has no value',
  PC.evaluateCurveFunction({ name: 'e', closed: false, anchors: [] }, 0.5) === null);
check('a degenerate x range reads the first anchor',
  PC.evaluateCurveFunction({ name: 'd', closed: false, anchors: [A([2, 5, 0]), A([2, 9, 0])] }, 0.5) === 5);

// --- x handles only: x(t) still monotone, y bends ---
const xOnly = {
  name: 'xonly', closed: false,
  anchors: [A([0, 0, 0], [0, 0, 0], [0.4, 0, 0]), A([1, 2, 0], [-0.4, 0, 0], [0, 0, 0])],
};
let xOk = true;
for (let k = 1; k < 10; k += 1) {
  const t = k / 10;
  const [px, py] = CA.cubicBezierPoint(
    xOnly.anchors[0].p,
    xOnly.anchors[0].p.map((v, i) => v + xOnly.anchors[0].out[i]),
    xOnly.anchors[1].p.map((v, i) => v + xOnly.anchors[1].in[i]),
    xOnly.anchors[1].p, t,
  );
  if (!near(PC.evaluateCurveFunction(xOnly, px), py, 1e-6)) xOk = false;
}
check('x-only handles still read the drawn curve', xOk && PC.curveHasNonMonotoneSegment(xOnly) === false);

// --- non-monotone segment: first arrival + reason ---
const back = {
  name: 'back', closed: false,
  anchors: [A([0, 0, 0], [0, 0, 0], [0.9, 0.2, 0]), A([1, 1, 0], [0.9, 0.2, 0], [0, 0, 0])],
};
check('a backtracking x(t) is flagged non-monotone', PC.curveHasNonMonotoneSegment(back) === true);
// Reference first arrival: fine scan of the path reading.
function firstArrivalY(curve, xTarget) {
  const a = curve.anchors[0];
  const b = curve.anchors[1];
  let prev = null;
  for (let k = 0; k <= 2000; k += 1) {
    const t = k / 2000;
    const pt = CA.cubicBezierPoint(a.p, a.p.map((v, i) => v + a.out[i]), b.p.map((v, i) => v + b.in[i]), b.p, t);
    if (prev && (prev[0] - xTarget) * (pt[0] - xTarget) <= 0 && prev[0] !== pt[0]) {
      const f = (xTarget - prev[0]) / (pt[0] - prev[0]);
      return prev[1] + (pt[1] - prev[1]) * f;
    }
    prev = pt;
  }
  return null;
}
const expectedFirst = firstArrivalY(back, 0.95);
check('the non-monotone read takes the first arrival',
  near(PC.evaluateCurveFunction(back, 0.95), expectedFirst, 2e-3));
check('the non-monotone read is deterministic',
  PC.evaluateCurveFunction(back, 0.95) === PC.evaluateCurveFunction(back, 0.95));

// The reason reaches the resolution problem list, once
// per track, and the value still resolves.
const assets = CA.serializeCurveAsset({ v: 1, curves: [back] });
const doc = JSON.stringify({
  tracks: [{ param: 'gpgpuBoidsAlignment', curve: 'back', timeStart: 0, timeEnd: 10 }],
});
const res = PC.resolveParamCurves(
  { gpgpuParamCurves: doc, gpgpuCurveAssets: assets, gpgpuBoidsAlignment: 1.25 }, 5,
);
const nm = res.problems.filter((p) => p.reason === 'curve-non-monotone');
check('the resolution reports curve-non-monotone once for the track',
  nm.length === 1 && nm[0].param === 'gpgpuBoidsAlignment');
check('the value still resolves under a non-monotone curve', res.applied.length === 1);

// A monotone curve raises no such problem.
const assetsFlat = CA.serializeCurveAsset({ v: 1, curves: [flat] });
const docFlat = JSON.stringify({
  tracks: [{ param: 'gpgpuBoidsAlignment', curve: 'flat', timeStart: 0, timeEnd: 10 }],
});
const resFlat = PC.resolveParamCurves(
  { gpgpuParamCurves: docFlat, gpgpuCurveAssets: assetsFlat, gpgpuBoidsAlignment: 1.25 }, 5,
);
check('a monotone curve raises no curve-non-monotone problem',
  resFlat.problems.every((p) => p.reason !== 'curve-non-monotone'));

console.log(`\ncurve-read-refine: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
