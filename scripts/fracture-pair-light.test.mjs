// Dedicated tests for #451 FRACTURE-PAIR-LIGHT: a branch
// pattern drawn once on a materialized interface (#450) carries
// an edge-length shortest-path distance field d, and both
// fragments of the face read the same d from their parent
// coordinates (faceId, (u, v)) alone — so a light streak
// crossing one side lights the companion at the same (u, v) at
// the same moment, with branch passage order fixed by the
// pattern geometry. Pins (layer B, per registration §3-2/§4):
// the hand-computed field of a trunk + three branches of
// different lengths, pair arrival difference exactly 0 on every
// shared (u, v), tip arrival order short < mid < long matching
// the d / v prediction, no light on unrelated faces, the two
// controls (nearest-point re-correspondence under rigid motion
// with an unrelated fragment nearby loses every correspondence;
// fracture-time-only blink carries no branch order), coverage
// 1.000 over the claimed samples, subdivision invariance of d
// (registration §2-1), the opt-in default (disabled -> null),
// malformed pattern rejection, determinism, and that the
// interface data is read, never written.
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
const P = await loadFile('lib/fracturePairLight.ts');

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
const near = (a, b, eps) => Math.abs(a - b) <= eps;

// ── Scene 1: two bodies, one face, branch samples on both sides.
// Sites are cloud points picked by the seeded shuffle, so the
// cloud carries many copies of the two anchors A(-1,0,0) and
// B(1,0,0); the seed search below accepts only a division whose
// single face is exactly the anchors' bisector (origin (0,0,0),
// normal +x), which pins the face frame to (u, v) = (y, z).
// Branch samples sit at x = -0.05 (A side) and +0.05 (B side),
// projecting onto the face at (u, v) = (y, z).
const SAMPLES = [
  // [u, v, expected d]  trunk + long / mid / short branches
  [0.5, 0, 0.5], [1, 0, 1], [1.5, 0, 1.5], [2, 0, 2],
  [2, 2, 4], [2, 4, 6], [2, 6, 8],
  [3, 0, 3], [4.5, 0, 4.5], [6, 0, 6],
  [2, -0.75, 2.75], [2, -1.5, 3.5],
];
const OFF_SAMPLES = [[5, 5], [-1, 0.25]];
function scene1Points(extra = []) {
  const pts = [];
  for (let i = 0; i < 20; i++) pts.push([-1, 0, 0]);
  for (let i = 0; i < 20; i++) pts.push([1, 0, 0]);
  for (const [u, v] of [...SAMPLES.map((s) => [s[0], s[1]]), ...OFF_SAMPLES, ...extra]) {
    pts.push([-0.05, u, v]);
    pts.push([0.05, u, v]);
  }
  return pts;
}
function acceptScene1(data, pts) {
  if (!data || data.bodyCount !== 2 || data.faceCount !== 1) return false;
  if (!near(data.faceOrigins[0], 0, 1e-6) || !near(data.faceOrigins[1], 0, 1e-6)
    || !near(data.faceOrigins[2], 0, 1e-6)) return false;
  if (!(data.faceNormals[0] > 1 - 1e-6)) return false;
  // every sample point reads face 0 at its intended (u, v)
  for (let s = 0; s < SAMPLES.length + OFF_SAMPLES.length; s++) {
    const [u, v] = [...SAMPLES.map((x) => [x[0], x[1]]), ...OFF_SAMPLES][s];
    for (const idx of [40 + s * 2, 41 + s * 2]) {
      if (data.pointFace[idx] !== 0) return false;
      if (!near(data.pointFaceCoords[idx * 2], u, 1e-5)) return false;
      if (!near(data.pointFaceCoords[idx * 2 + 1], v, 1e-5)) return false;
    }
  }
  return pts.length > 0;
}
function buildScene1(extra = []) {
  const pts = scene1Points(extra);
  const data = cloud(pts);
  for (let seed = 1; seed <= 20000; seed++) {
    const iface = I.buildFractureInterfaceData(data, pts.length, { cells: 2, seed, gap: 0.25 });
    if (acceptScene1(iface, pts)) return { pts, iface, seed };
  }
  return null;
}
const PATTERN = {
  faceId: 0,
  sourceUv: [0, 0],
  segments: [
    [[0, 0], [2, 0]],
    [[2, 0], [2, 6]],
    [[2, 0], [6, 0]],
    [[2, 0], [2, -1.5]],
  ],
};
const OPTS = { enabled: true, speed: 2, waveHalfWidth: 0.3, streakHalfWidth: 0.6 };

const s1 = buildScene1();
check('scene1: seed search finds the anchors division', s1 !== null);
const iface1 = s1.iface;
const pair1 = P.buildFracturePairLightData(iface1, PATTERN, OPTS);
check('scene1: pair data builds', pair1 !== null);
check('scene1: event id carried over', pair1.eventId === iface1.eventId);
check('scene1: node set is source + junction + 3 tips',
  pair1.nodeCount === 5 && pair1.segmentCount === 4);
check('scene1: node distances are the hand-computed path lengths',
  sameArray(pair1.nodeDistance, Float32Array.from([0, 2, 8, 6, 3.5])));

// Per-sample field values, pair equality, coverage.
let dOk = true;
let pairOk = true;
let sideOk = true;
let sideA = null;
for (let s = 0; s < SAMPLES.length; s++) {
  const [u, v, dExp] = SAMPLES[s];
  const ia = 40 + s * 2;
  const ib = 41 + s * 2;
  if (!near(pair1.pointWaveDistance[ia], dExp, 1e-9)) dOk = false;
  if (!near(pair1.pointWaveDistance[ib], dExp, 1e-9)) dOk = false;
  if (!Object.is(pair1.pointWaveDistance[ia], pair1.pointWaveDistance[ib])) pairOk = false;
  if (!Object.is(P.fracturePairLightArrivalTime(pair1, ia), P.fracturePairLightArrivalTime(pair1, ib))) pairOk = false;
  if (pair1.pointStreakDistance[ia] !== 0 || pair1.pointStreakDistance[ib] !== 0) dOk = false;
  if (sideA === null) sideA = iface1.pointSide[ia];
  if (iface1.pointSide[ia] !== sideA || iface1.pointSide[ib] !== -sideA || sideA === 0) sideOk = false;
  void u; void v;
}
check('layerB: field values match the hand-computed d on both sides', dOk);
check('layerB: arrival difference between companions is exactly 0 on every shared (u, v)', pairOk);
check('layerB: the two sides stand on opposite sides of the face', sideOk);
check('layerB: coverage over the claimed samples is 1.000 (every sample reads on both sides)',
  SAMPLES.every((_, s) => Number.isFinite(pair1.pointWaveDistance[40 + s * 2])
    && Number.isFinite(pair1.pointWaveDistance[41 + s * 2])));

// Branch tip passage order: short (3.5) < mid (6) < long (8), t = d / v.
const tipIdx = { short: 40 + 11 * 2, mid: 40 + 9 * 2, long: 40 + 6 * 2 };
const arrShort = P.fracturePairLightArrivalTime(pair1, tipIdx.short);
const arrMid = P.fracturePairLightArrivalTime(pair1, tipIdx.mid);
const arrLong = P.fracturePairLightArrivalTime(pair1, tipIdx.long);
check('layerB: tip arrivals are the d/v predictions (1.75 / 3.0 / 4.0)',
  arrShort === 1.75 && arrMid === 3 && arrLong === 4);
check('layerB: branch passage order is short < mid < long', arrShort < arrMid && arrMid < arrLong);

// Brightness: peak at the arrival time, on both sides at once.
check('brightness: long tip peaks at its arrival on both sides simultaneously',
  P.fracturePairLightBrightness(pair1, tipIdx.long, 4) === 1
  && P.fracturePairLightBrightness(pair1, tipIdx.long + 1, 4) === 1);
check('brightness: nothing before the wave starts', P.fracturePairLightBrightness(pair1, tipIdx.long, 0) === 0);
check('brightness: trunk point (d=1) peaks at t=0.5 and is dark 0.2s later (thin wave)',
  P.fracturePairLightBrightness(pair1, 40 + 1 * 2, 0.5) === 1
  && P.fracturePairLightBrightness(pair1, 40 + 1 * 2, 0.7) === 0);
check('brightness: source samples (anchors at (0,0)) light first, at t=0',
  P.fracturePairLightBrightness(pair1, 0, 0) === 1 && P.fracturePairLightArrivalTime(pair1, 0) === 0);

// Off-branch samples: outside the streak, never lit.
let offOk = true;
for (const s of [SAMPLES.length, SAMPLES.length + 1]) {
  for (const idx of [40 + s * 2, 41 + s * 2]) {
    for (const t of [0, 1.75, 3, 3.5, 4, 5]) {
      if (P.fracturePairLightBrightness(pair1, idx, t) !== 0) offOk = false;
    }
  }
}
check('brightness: points outside the streak half width stay dark at all times', offOk);

// ── Control 1: nearest-point re-correspondence. The companion
// fragment is rigidly moved (37 deg about the face normal's
// perpendicular axis through the origin + a translation) and an
// unrelated fragment sits almost on top of this side's samples.
// A reader that re-derives correspondence from current world
// positions picks the unrelated fragment for every sample and
// loses every correspondence; the parent-coordinate reading
// above never consults world positions and loses none.
{
  const th = (37 * Math.PI) / 180;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const movedB = new Map();
  for (let s = 0; s < SAMPLES.length; s++) {
    const idx = 41 + s * 2;
    const [, y, z] = s1.pts[idx];
    movedB.set(idx, [0.05, y * cos - z * sin + 0.35, y * sin + z * cos - 0.25]);
  }
  let mismatches = 0;
  for (let s = 0; s < SAMPLES.length; s++) {
    const ia = 40 + s * 2;
    const pa = s1.pts[ia];
    let bestD = Infinity;
    let bestDist = Infinity;
    // decoys: unrelated fragment points 0.041 from each A sample, carrying d = 999
    const decoy = [pa[0] + 0.02, pa[1] + 0.03, pa[2] - 0.02];
    const dd = Math.hypot(pa[0] - decoy[0], pa[1] - decoy[1], pa[2] - decoy[2]);
    if (dd < bestDist) { bestDist = dd; bestD = 999; }
    for (const [ib, pb] of movedB) {
      const dist = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
      if (dist < bestDist) { bestDist = dist; bestD = pair1.pointWaveDistance[ib]; }
    }
    if (!near(bestD, pair1.pointWaveDistance[ia], 1e-9)) mismatches += 1;
  }
  check('control (nearest-point): rigid motion + nearby unrelated fragment loses every correspondence',
    mismatches === SAMPLES.length);
}

// ── Control 2: fracture-time-only blink. Brightness depends on
// t alone, so every point peaks at the same time: no branch
// order can be read, and permuting the correspondence changes
// nothing — the pair field's distinct arrivals are exactly the
// information the blink version does not carry.
{
  const blink = (t) => Math.max(0, 1 - Math.abs(t - 2.5) / 0.15);
  const blinkArrivals = [tipIdx.short, tipIdx.mid, tipIdx.long].map(() => 2.5);
  check('control (blink): all tip arrivals collapse to one time (order unreadable)',
    blinkArrivals.every((a) => a === blinkArrivals[0]) && blink(2.5) === 1);
  check('control (blink): pair field distinguishes points at a fixed time, blink does not',
    P.fracturePairLightBrightness(pair1, tipIdx.mid, 3) === 1
    && P.fracturePairLightBrightness(pair1, tipIdx.long, 3) === 0
    && blink(3) === blink(3));
}

// ── Scope §2-1: subdivision that stays on the face. Refining
// the reading set with new on-plane samples cannot change the
// d of a shared (u, v): d is a function of (u, v) + pattern.
{
  const s1b = buildScene1([[1.25, 0], [2, 3], [4, 0]]);
  check('scope: refined scene builds', s1b !== null);
  const pair1b = P.buildFracturePairLightData(s1b.iface, PATTERN, OPTS);
  let invOk = pair1b !== null;
  if (invOk) {
    for (let s = 0; s < SAMPLES.length; s++) {
      const [u, v] = SAMPLES[s];
      let found = -1;
      for (let i = 0; i < s1b.pts.length; i++) {
        if (s1b.iface.pointFace[i] === 0
          && near(s1b.iface.pointFaceCoords[i * 2], u, 1e-5)
          && near(s1b.iface.pointFaceCoords[i * 2 + 1], v, 1e-5)
          && s1b.pts[i][0] < 0) { found = i; break; }
      }
      if (found < 0 || !Object.is(pair1b.pointWaveDistance[found], pair1.pointWaveDistance[40 + s * 2])) invOk = false;
    }
  }
  check('scope: on-face subdivision leaves every shared (u, v) d byte-identical', invOk);
}

// ── Scene 2: three bodies — the pattern must not leak onto
// unrelated faces.
{
  const pts = [];
  for (let i = 0; i < 12; i++) pts.push([-1, 0, 0]);
  for (let i = 0; i < 12; i++) pts.push([1, 0, 0]);
  for (let i = 0; i < 12; i++) pts.push([0, 4, 0]);
  const trunk = [[0.5, 0], [1, 0]];
  for (const [u, v] of trunk) { pts.push([-0.05, u, v]); pts.push([0.05, u, v]); }
  pts.push([0, 3.3, 0.4], [0.3, 3.5, -0.3], [-0.3, 3.5, 0.2]);
  const data = cloud(pts);
  let iface2 = null;
  let faceAB = -1;
  for (let seed = 1; seed <= 20000 && !iface2; seed++) {
    const cand = I.buildFractureInterfaceData(data, pts.length, { cells: 3, seed, gap: 0.25 });
    if (!cand || cand.bodyCount !== 3 || cand.faceCount < 2) continue;
    for (let f = 0; f < cand.faceCount; f++) {
      if (near(cand.faceOrigins[f * 3], 0, 1e-6) && near(cand.faceOrigins[f * 3 + 1], 0, 1e-6)
        && near(cand.faceOrigins[f * 3 + 2], 0, 1e-6) && cand.faceNormals[f * 3] > 1 - 1e-6) {
        iface2 = cand; faceAB = f; break;
      }
    }
  }
  check('scene2: three-body division with the A-B face found', iface2 !== null && faceAB >= 0);
  const pattern2 = {
    faceId: faceAB,
    sourceUv: [0, 0],
    segments: [[[0, 0], [2, 0]], [[2, 0], [2, 3]]],
  };
  const pair2 = P.buildFracturePairLightData(iface2, pattern2, OPTS);
  check('scene2: pair data builds for the A-B face', pair2 !== null);
  let leakOk = pair2 !== null;
  let ownOk = pair2 !== null;
  if (pair2) {
    for (let i = 0; i < pts.length; i++) {
      if (iface2.pointFace[i] !== faceAB) {
        if (Number.isFinite(pair2.pointWaveDistance[i])) leakOk = false;
        if (!Number.isNaN(P.fracturePairLightArrivalTime(pair2, i))) leakOk = false;
        for (const t of [0, 0.5, 1, 2]) {
          if (P.fracturePairLightBrightness(pair2, i, t) !== 0) leakOk = false;
        }
      }
    }
    // trunk samples of the A-B face read as in scene 1
    for (let s = 0; s < trunk.length; s++) {
      for (const idx of [36 + s * 2, 37 + s * 2]) {
        if (iface2.pointFace[idx] !== faceAB) ownOk = false;
        else if (!near(pair2.pointWaveDistance[idx], trunk[s][0], 1e-9)) ownOk = false;
      }
    }
  }
  check('layerB: no false correspondence — unrelated faces read nothing at any time', leakOk);
  check('scene2: the A-B face itself reads the pattern as in scene 1', ownOk);
}

// ── Opt-in and validation: all of these must return null.
check('opt-in: disabled by default (no enabled flag)', P.buildFracturePairLightData(iface1, PATTERN, { speed: 2, waveHalfWidth: 0.3, streakHalfWidth: 0.6 }) === null);
check('opt-in: enabled:false builds nothing', P.buildFracturePairLightData(iface1, PATTERN, { ...OPTS, enabled: false }) === null);
check('validation: speed must be positive', P.buildFracturePairLightData(iface1, PATTERN, { ...OPTS, speed: 0 }) === null);
check('validation: wave half width must be positive', P.buildFracturePairLightData(iface1, PATTERN, { ...OPTS, waveHalfWidth: 0 }) === null);
check('validation: streak half width must be positive', P.buildFracturePairLightData(iface1, PATTERN, { ...OPTS, streakHalfWidth: -1 }) === null);
check('validation: face id out of range', P.buildFracturePairLightData(iface1, { ...PATTERN, faceId: 7 }, OPTS) === null);
check('validation: source must be a segment endpoint', P.buildFracturePairLightData(iface1, { ...PATTERN, sourceUv: [9, 9] }, OPTS) === null);
check('validation: disconnected graph rejected', P.buildFracturePairLightData(iface1, { faceId: 0, sourceUv: [0, 0], segments: [[[0, 0], [1, 0]], [[5, 5], [6, 5]]] }, OPTS) === null);
check('validation: zero-length segment rejected', P.buildFracturePairLightData(iface1, { faceId: 0, sourceUv: [0, 0], segments: [[[0, 0], [0, 0]]] }, OPTS) === null);
check('validation: null inputs rejected',
  P.buildFracturePairLightData(null, PATTERN, OPTS) === null
  && P.buildFracturePairLightData(iface1, null, OPTS) === null
  && P.buildFracturePairLightData(iface1, PATTERN, null) === null);
check('reading: out-of-range index reads nothing',
  P.fracturePairLightBrightness(pair1, -1, 0) === 0
  && P.fracturePairLightBrightness(pair1, 99999, 0) === 0
  && Number.isNaN(P.fracturePairLightArrivalTime(pair1, 99999)));

// ── Determinism and read-only input.
{
  const snap = {
    pointFace: iface1.pointFace.slice(),
    pointSide: iface1.pointSide.slice(),
    pointFaceCoords: iface1.pointFaceCoords.slice(),
    pointFaceDistance: iface1.pointFaceDistance.slice(),
    faceReadingCounts: iface1.faceReadingCounts.slice(),
  };
  const again = P.buildFracturePairLightData(iface1, PATTERN, OPTS);
  check('determinism: rebuild is byte-identical',
    sameArray(again.nodeCoords, pair1.nodeCoords)
    && sameArray(again.nodeDistance, pair1.nodeDistance)
    && sameArray(again.segmentNodes, pair1.segmentNodes)
    && sameArray(again.pointWaveDistance, pair1.pointWaveDistance)
    && sameArray(again.pointStreakDistance, pair1.pointStreakDistance));
  check('read-only: the interface data is byte-identical after building',
    sameArray(iface1.pointFace, snap.pointFace)
    && sameArray(iface1.pointSide, snap.pointSide)
    && sameArray(iface1.pointFaceCoords, snap.pointFaceCoords)
    && sameArray(iface1.pointFaceDistance, snap.pointFaceDistance)
    && sameArray(iface1.faceReadingCounts, snap.faceReadingCounts));
}

console.log(`---\n${pass} PASS / ${fail} FAIL`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
