// PERF31: progressive depth-sort repair — correctness twin test.
//
// The progressive path (runDepthSortPassProgressive) must produce,
// on EVERY frame, an order identical to the stock full bitonic
// sort (sameOrder, tie-tolerant): the repair is only a shortcut
// whose result is verified exactly (adjacent-inversion count over
// the whole texture) before use, with a full-sort fallback when
// any inversion survives. This test drives faithful CPU ports of
// the real shaders (bitonic step, odd-even repair step) through
// the real lib/gpgpuSortRepair.ts decision functions (bundled
// with esbuild) across motion regimes: static / slow / micro and
// moderate camera orbits, camera cut, velocity burst, fast orbit,
// turbulence, coherent flow, frozen — plus texSize 128/256 spots
// and sort-RT pair recreation (reseed) scenes: the twin models
// the RT pair's identity and per-side contents, so a reseed at
// an unchanged texSize is exercised exactly as the runtime's
// seed effect produces it (FIX-PERF31-SORT-EQUIV).
//
// Run: node scripts/layer1-sort-repair.test.mjs  (exit 0 = pass)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const lib = await (async () => {
  const outfile = join(ROOT, `.sort-repair-test-bundle-${process.pid}.mjs`);
  await build({
    entryPoints: [join(ROOT, 'lib/gpgpuSortRepair.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
  });
  const mod = await import(outfile);
  const { unlinkSync } = await import('node:fs');
  unlinkSync(outfile);
  return mod;
})();

// ---------- CPU ports of the shaders ----------
// Faithful port of the SORT_BITONIC shader: every element
// computes its own partner (i +/- 2^step by the bit in the
// step size) and the block direction, exactly like the
// fragment shader. (An XOR-pairing port that lets only the
// lower index of each pair write is NOT equivalent — the
// partner would never receive the swapped value.)
function makeBitonic(n) {
  let keys = new Float64Array(n);
  let ids = new Uint32Array(n);
  let keys2 = new Float64Array(n);
  let ids2 = new Uint32Array(n);
  return {
    load(k, id) { keys.set(k); ids.set(id); },
    result() { return { keys, ids }; },
    step(stage, step) {
      const stepSize = 2 ** step;
      const blockSzDir = 2 ** (stage + 1);
      for (let i = 0; i < n; i++) {
        const bitInStep = Math.floor(i / stepSize) % 2;
        const l = i + (bitInStep === 0 ? stepSize : -stepSize);
        if (l < 0 || l >= n) { keys2[i] = keys[i]; ids2[i] = ids[i]; continue; }
        const my = keys[i];
        const pa = keys[l];
        const origAsc = Math.floor(i / blockSzDir) % 2 === 0;
        const swap = i < l
          ? (origAsc ? my < pa : my > pa)
          : (origAsc ? my > pa : my < pa);
        keys2[i] = swap ? pa : my;
        ids2[i] = swap ? ids[l] : ids[i];
      }
      [keys, keys2] = [keys2, keys];
      [ids, ids2] = [ids2, ids];
    },
  };
}

// Port of SORT_REPAIR_STEP_FRAG (odd-even transposition step).
function makeOddEven(n) {
  let keys = new Float64Array(n);
  let ids = new Uint32Array(n);
  let keys2 = new Float64Array(n);
  let ids2 = new Uint32Array(n);
  return {
    load(k, id) { keys.set(k); ids.set(id); },
    result() { return { keys, ids }; },
    step(shifted) {
      for (let i = 0; i < n; i++) {
        const l = shifted ? (i % 2 === 1 ? i + 1 : i - 1) : (i ^ 1);
        if (l < 0 || l >= n) { keys2[i] = keys[i]; ids2[i] = ids[i]; continue; }
        const my = keys[i];
        const pa = keys[l];
        const swap = i < l ? my < pa : my > pa;
        keys2[i] = swap ? pa : my;
        ids2[i] = swap ? ids[l] : ids[i];
      }
      [keys, keys2] = [keys2, keys];
      [ids, ids2] = [ids2, ids];
    },
  };
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeParticles(n, box, speed, seed) {
  const rng = makeRng(seed);
  const pos = new Float64Array(n * 3);
  const vel = new Float64Array(n * 3);
  for (let i = 0; i < n * 3; i++) pos[i] = (rng() * 2 - 1) * box;
  for (let i = 0; i < n * 3; i++) vel[i] = (rng() * 2 - 1) * speed;
  return { pos, vel };
}

function advect(P, box, dt) {
  const { pos, vel } = P;
  for (let i = 0; i < pos.length; i++) {
    let p = pos[i] + vel[i] * dt;
    if (p > box) { p = box - (p - box); vel[i] = -Math.abs(vel[i]); }
    else if (p < -box) { p = -box - (p + box); vel[i] = Math.abs(vel[i]); }
    pos[i] = p;
  }
}

function lookAtCamera(eye, target) {
  const zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  const zl = Math.hypot(zx, zy, zz);
  const z = [zx / zl, zy / zl, zz / zl];
  // x = normalize(cross(up=(0,1,0), z)) = (z.z, 0, -z.x) normalized
  let x = [1 * z[2] - 0 * z[1], 0 * z[0] - 0 * z[2], 0 * z[1] - 1 * z[0]];
  const xl = Math.hypot(x[0], x[1], x[2]) || 1;
  x = [x[0] / xl, x[1] / xl, x[2] / xl];
  const y = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ];
  const m = new Float64Array(16);
  m[0] = x[0]; m[1] = y[0]; m[2] = z[0]; m[3] = 0;
  m[4] = x[1]; m[5] = y[1]; m[6] = z[1]; m[7] = 0;
  m[8] = x[2]; m[9] = y[2]; m[10] = z[2]; m[11] = 0;
  m[12] = -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]);
  m[13] = -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]);
  m[14] = -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]);
  m[15] = 1;
  // Trace-based matrix->quaternion (THREE conventions), exposed
  // in the shape lib.snapshotCamera expects.
  const e = m;
  const t = e[0] + e[5] + e[10];
  let xq, yq, zq, wq;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    wq = s / 4; xq = (e[6] - e[9]) / s; yq = (e[2] - e[8]) / s; zq = (e[4] - e[1]) / s;
  } else if (e[0] > e[5] && e[0] > e[10]) {
    const s = Math.sqrt(1 + e[0] - e[5] - e[10]) * 2;
    wq = (e[6] - e[9]) / s; xq = s / 4; yq = (e[1] + e[4]) / s; zq = (e[2] + e[8]) / s;
  } else if (e[5] > e[10]) {
    const s = Math.sqrt(1 + e[5] - e[0] - e[10]) * 2;
    wq = (e[2] - e[8]) / s; xq = (e[1] + e[4]) / s; yq = s / 4; zq = (e[6] + e[9]) / s;
  } else {
    const s = Math.sqrt(1 + e[10] - e[0] - e[5]) * 2;
    wq = (e[4] - e[1]) / s; xq = (e[2] + e[8]) / s; yq = (e[6] + e[9]) / s; zq = s / 4;
  }
  return {
    elements: m,
    position: { x: eye[0], y: eye[1], z: eye[2] },
    quaternion: { x: xq, y: yq, z: zq, w: wq },
  };
}

const viewZOf = (cam, x, y, z) => -(cam.elements[2] * x + cam.elements[6] * y + cam.elements[10] * z + cam.elements[14]);

function sameOrder(aKeys, aIds, bKeys, bIds) {
  const n = aKeys.length;
  if (bKeys.length !== n) return false;
  let i = 0;
  while (i < n) {
    if (aKeys[i] !== bKeys[i]) return false;
    let j = i + 1;
    while (j < n && aKeys[j] === aKeys[i]) j++;
    if (j > i + 1) {
      const sa = [...aIds.slice(i, j)].sort((p, q) => p - q);
      const sb = [...bIds.slice(i, j)].sort((p, q) => p - q);
      for (let k = 0; k < sa.length; k++) if (sa[k] !== sb[k]) return false;
    } else if (aIds[i] !== bIds[i]) {
      return false;
    }
    i = j;
  }
  return true;
}

// Scene driver mirroring runDepthSortPassProgressive's control flow.
// The sort RT pair is modelled as two identity tokens plus the
// content of each side (an order, or null while that side has
// never been written). A reseed event (the runtime's seed effect
// recreating sortRTA/sortRTB) swaps in a fresh pair whose sides
// are both unwritten — at the SAME texSize, so the texSize guard
// cannot see it — and, as in the product, the driver state is
// NOT invalidated by the recreation itself. Rekeying from an
// unwritten side reads the fresh target's zeroed texels: every
// entry's uv is (0,0), i.e. every entry points at particle 0
// (the degenerate multiset the PERF31 triage observed on the
// real driver; FIX-PERF31-SORT-EQUIV).
function runScene({ texSize, particles, frames, cameraAt, stepParticles, reseedAt }) {
  const n = texSize * texSize;
  const logN = lib.bitonicLogN(texSize);
  const fullSteps = lib.planFullBitonicSteps(logN);
  const repairPasses = lib.planRepairPasses(texSize);
  const checkRenderPasses = 1 + lib.planInversionCheckSizes(texSize).length + 1;
  const net = makeBitonic(n);
  const oddEven = makeOddEven(n);
  const identity = new Uint32Array(n);
  for (let i = 0; i < n; i++) identity[i] = i;
  const zeroOrder = new Uint32Array(n); // every entry = particle 0
  const keysFor = (cam, order) => {
    const out = new Float64Array(n);
    for (let s = 0; s < n; s++) {
      const id = order ? order[s] : s;
      out[s] = viewZOf(cam, particles.pos[id * 3], particles.pos[id * 3 + 1], particles.pos[id * 3 + 2]);
    }
    return out;
  };
  const state = lib.createSortRepairState();
  let pair = { A: {}, B: {} };
  let content = { A: null, B: null };
  const records = [];
  for (let f = 0; f < frames; f++) {
    stepParticles(f, particles);
    const cam = cameraAt(f);
    const snap = lib.snapshotCamera(cam.position, cam.quaternion);
    if (reseedAt && reseedAt(f)) {
      pair = { A: {}, B: {} };
      content = { A: null, B: null };
    }
    const mode = lib.decideSortRepairMode(state, texSize, snap, pair.A, pair.B);
    net.load(keysFor(cam, null), identity);
    for (const { stage, step } of fullSteps) net.step(stage, step);
    const stock = net.result();
    const stockKeys = Float64Array.from(stock.keys);
    const stockIds = Uint32Array.from(stock.ids);
    assert.equal(lib.countAdjacentInversions(stockKeys), 0, `stock sort must be sorted (frame ${f})`);
    let outcome;
    let passes;
    let repairInversions = null;
    let finalKeys = stockKeys;
    let finalIds = stockIds;
    if (mode === 'full') {
      passes = 1 + fullSteps.length;
      outcome = 'full';
      // runDepthSortPass writes the depth stage into A and
      // ping-pongs once per bitonic step.
      let holderIsB = false;
      for (let s = 0; s < fullSteps.length; s++) holderIsB = !holderIsB;
      content[holderIsB ? 'B' : 'A'] = stockIds;
      lib.noteSortRepairOutcome(state, 'full', holderIsB, texSize, snap, pair.A, pair.B);
    } else {
      const prevSide = state.resultInB ? 'B' : 'A';
      const prevContent = content[prevSide];
      // Rekey reads the previous result side of the CURRENT
      // pair. Unwritten side -> every entry is particle 0.
      const rekeyOrder = prevContent === null ? zeroOrder : prevContent;
      oddEven.load(keysFor(cam, rekeyOrder), rekeyOrder);
      let holderIsB = !state.resultInB;
      for (const pass of repairPasses) { oddEven.step(pass.shifted); holderIsB = !holderIsB; }
      let r = oddEven.result();
      const repairKeys = Float64Array.from(r.keys);
      const repairIds = Uint32Array.from(r.ids);
      repairInversions = lib.countAdjacentInversions(repairKeys);
      passes = 1 + repairPasses.length + checkRenderPasses;
      if (repairInversions === 0) {
        outcome = 'repaired';
        finalKeys = repairKeys;
        finalIds = repairIds;
      } else {
        net.load(repairKeys, repairIds);
        for (const { stage, step } of fullSteps) { net.step(stage, step); holderIsB = !holderIsB; }
        r = net.result();
        finalKeys = Float64Array.from(r.keys);
        finalIds = Uint32Array.from(r.ids);
        passes += fullSteps.length;
        outcome = 'fallback';
      }
      content[holderIsB ? 'B' : 'A'] = finalIds;
      lib.noteSortRepairOutcome(state, outcome, holderIsB, texSize, snap, pair.A, pair.B);
    }
    assert.ok(
      sameOrder(finalKeys, finalIds, stockKeys, stockIds),
      `frame ${f}: progressive output must equal the full sort (outcome=${outcome})`,
    );
    records.push({ frame: f, mode, outcome, passes, repairInversions, latchLeft: state.latchFramesLeft });
  }
  return records;
}

// ---------- lib unit checks ----------
assert.equal(lib.bitonicLogN(64), 12);
assert.equal(lib.bitonicLogN(256), 16);
assert.equal(lib.planFullBitonicSteps(12).length, 78);
assert.equal(lib.sortRepairRounds(64), 8);
assert.equal(lib.sortRepairRounds(128), 16);
assert.equal(lib.sortRepairRounds(256), 32);
assert.deepEqual(
  lib.planRepairPasses(64).map((p) => p.shifted),
  Array.from({ length: 16 }, (_, i) => i % 2 === 1),
);
assert.equal(lib.progressivePassCount(64), 25);
for (const ts of [64, 128, 256]) {
  assert.ok(
    lib.progressivePassCount(ts) < 1 + lib.planFullBitonicSteps(lib.bitonicLogN(ts)).length,
    `progressive path must be cheaper than the full network at texSize ${ts}`,
  );
}
assert.equal(lib.countAdjacentInversions(new Float64Array(0)), 0);
assert.equal(lib.countAdjacentInversions(Float64Array.from([3, 2, 1])), 0);
assert.equal(lib.countAdjacentInversions(Float64Array.from([1, 2, 3])), 2);
assert.equal(lib.countAdjacentInversions(Float64Array.from([2, 1, 2])), 1);
assert.deepEqual(lib.planInversionCheckSizes(64), [32, 16, 8, 4, 2, 1]);
assert.deepEqual(lib.planInversionCheckSizes(256), [128, 64, 32, 16, 8, 4, 2, 1]);

{ // decide() behaviour: camera gate, texSize change, latch
  const cam = lookAtCamera([0, 6, 30], [0, 0, 0]);
  const snap = lib.snapshotCamera(cam.position, cam.quaternion);
  const st = lib.createSortRepairState();
  const PA = {};
  const PB = {};
  assert.equal(lib.decideSortRepairMode(st, 64, snap, PA, PB), 'full', 'no valid previous frame -> full');
  lib.noteSortRepairOutcome(st, 'full', false, 64, snap, PA, PB);
  assert.equal(lib.decideSortRepairMode(st, 64, snap, PA, PB), 'repair', 'same camera -> repair');
  const movedCam = lookAtCamera([1.5, 6, 30], [0, 0, 0]);
  const moved = lib.snapshotCamera(movedCam.position, movedCam.quaternion);
  assert.equal(lib.decideSortRepairMode(st, 64, moved, PA, PB), 'full', 'position jump beyond eps -> full');
  const rotatedCam = lookAtCamera([Math.sin(0.1) * 30, 6, Math.cos(0.1) * 30], [0, 0, 0]);
  const rotated = lib.snapshotCamera(rotatedCam.position, rotatedCam.quaternion);
  assert.equal(lib.decideSortRepairMode(st, 64, rotated, PA, PB), 'full', 'rotation beyond eps -> full');
  assert.equal(lib.decideSortRepairMode(st, 128, snap, PA, PB), 'full', 'texSize change -> full');
  lib.noteSortRepairOutcome(st, 'fallback', false, 64, snap, PA, PB);
  lib.noteSortRepairOutcome(st, 'fallback', false, 64, snap, PA, PB);
  assert.equal(lib.decideSortRepairMode(st, 64, snap, PA, PB), 'repair', 'two fallbacks: still repair');
  lib.noteSortRepairOutcome(st, 'fallback', false, 64, snap, PA, PB);
  assert.equal(lib.decideSortRepairMode(st, 64, snap, PA, PB), 'full', 'three consecutive fallbacks: latched to full');
  assert.equal(st.latchFramesLeft, lib.SORT_REPAIR_LATCH_FRAMES);
  lib.invalidateSortRepairState(st);
  assert.equal(lib.decideSortRepairMode(st, 64, snap, PA, PB), 'full', 'invalidated state -> full');
}

// ---------- odd-even port micro-checks ----------
{ // a single adjacent swap is repaired by one round (the case the
  // bitonic tail stages provably cannot repair)
  const oe = makeOddEven(8);
  const keys = Float64Array.from([8, 7, 6, 4, 5, 3, 2, 1]); // one adjacent inversion (4,5)
  const ids = Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7]);
  oe.load(keys, ids);
  oe.step(false);
  oe.step(true);
  const r = oe.result();
  assert.equal(lib.countAdjacentInversions(r.keys), 0, 'one round repairs a single adjacent swap');
  // sorted input is a fixed point
  oe.load(Float64Array.from([8, 7, 6, 5, 4, 3, 2, 1]), ids);
  oe.step(false);
  oe.step(true);
  assert.deepEqual(Array.from(oe.result().keys), [8, 7, 6, 5, 4, 3, 2, 1]);
  // A pass never increases the TOTAL inversion count (each
  // adjacent swap removes exactly one inversion); the ADJACENT
  // count may fluctuate on the way, which is why the driver
  // verifies with an exact count instead of assuming monotone
  // adjacent progress. And n rounds always sort completely
  // (odd-even transposition theorem).
  const totalInversions = (keys) => {
    let c = 0;
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) if (keys[i] < keys[j]) c++;
    return c;
  };
  const rng = makeRng(3);
  for (let trial = 0; trial < 20; trial++) {
    const n = 64;
    const k = new Float64Array(n);
    const id = new Uint32Array(n);
    for (let i = 0; i < n; i++) { k[i] = Math.floor(rng() * 10); id[i] = i; }
    const o = makeOddEven(n);
    o.load(k, id);
    let before = totalInversions(o.result().keys);
    for (let p = 0; p < 4; p++) {
      o.step(p % 2 === 1);
      const after = totalInversions(o.result().keys);
      assert.ok(after <= before, 'a repair pass never increases the total inversion count');
      before = after;
    }
    for (let p = 4; p < 2 * n; p++) o.step(p % 2 === 1);
    assert.equal(lib.countAdjacentInversions(o.result().keys), 0, 'n odd-even rounds sort any input');
  }
}

// ---------- shader-port sanity (the harness itself) ----------
// The bitonic port must sort random inputs exactly: sorted
// descending AND the (key, id) multiset preserved. Without
// this, a broken port could make the scene checks vacuous
// (a port that duplicates the maximum yields a "sorted"
// constant sequence). The odd-even port gets the same check.
{
  const rng = makeRng(7);
  for (const n of [16, 256]) {
    const logN = Math.log2(n);
    const keys = new Float64Array(n);
    const ids = new Uint32Array(n);
    for (let i = 0; i < n; i++) { keys[i] = Math.floor(rng() * 50); ids[i] = i; }
    const before = [...keys].sort((a, b) => b - a);
    const net = makeBitonic(n);
    net.load(keys, ids);
    const steps = lib.planFullBitonicSteps(logN);
    for (const { stage, step } of steps) net.step(stage, step);
    const r = net.result();
    assert.deepEqual([...r.keys], before, `bitonic port sorts random input (n=${n})`);
    assert.deepEqual([...r.ids].sort((a, b) => a - b), [...ids], `bitonic port preserves the id multiset (n=${n})`);
    const oe = makeOddEven(n);
    oe.load(keys, ids);
    for (let p = 0; p < 2 * n; p++) oe.step(p % 2 === 1);
    assert.deepEqual([...oe.result().keys], before, `odd-even port sorts random input in n rounds (n=${n})`);
  }
  console.log('PERF31 port sanity: bitonic and odd-even ports sort random inputs exactly');
}

// ---------- scenes ----------
const BOX = 10;
const DT = 1 / 60;
const orbitCam = (a) => lookAtCamera([Math.sin(a) * 30, 6, Math.cos(a) * 30], [0, 0, 0]);
const staticCam = () => lookAtCamera([0, 6, 30], [0, 0, 0]);
const flowStep = (speed) => (f, P) => {
  const { pos, vel } = P;
  for (let i = 0; i < pos.length / 3; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    vel[i * 3] = Math.sin(y * 0.3 + f * 0.002) * speed;
    vel[i * 3 + 1] = Math.sin(z * 0.3) * speed;
    vel[i * 3 + 2] = Math.sin(x * 0.3) * speed;
  }
  advect(P, BOX, DT);
};
const mkScenes = (texSize, frames) => {
  const n = texSize * texSize;
  const mk = (seed, speed = 0.6) => makeParticles(n, BOX, speed, seed);
  return {
    A_static: { particles: mk(11), frames, cameraAt: () => staticCam(), stepParticles: (f, P) => advect(P, BOX, DT) },
    A2_slowGas: { particles: mk(12, 0.06), frames, cameraAt: () => staticCam(), stepParticles: (f, P) => advect(P, BOX, DT) },
    B_microOrbit: { particles: mk(22), frames, cameraAt: (f) => orbitCam(0.0008 * f), stepParticles: (f, P) => advect(P, BOX, DT) },
    C_moderateOrbit: { particles: mk(33), frames, cameraAt: (f) => orbitCam(0.01 * f), stepParticles: (f, P) => advect(P, BOX, DT) },
    D_cameraCut: {
      particles: mk(44), frames,
      cameraAt: (f) => (f < 30 ? staticCam() : lookAtCamera([18, 10, 24], [0, 0, 0])),
      stepParticles: (f, P) => advect(P, BOX, DT),
    },
    E_burst: {
      particles: mk(55), frames, cameraAt: () => staticCam(),
      stepParticles: (f, P) => advect(P, BOX, f === 30 ? DT * 300 : DT),
    },
    F_fastOrbit: { particles: mk(66), frames, cameraAt: (f) => orbitCam(0.05 * f), stepParticles: (f, P) => advect(P, BOX, DT) },
    G_turbulence: {
      particles: mk(77), frames, cameraAt: () => staticCam(),
      stepParticles: (f, P) => {
        const rng = makeRng(9000 + f);
        for (let i = 0; i < P.vel.length; i++) P.vel[i] = (rng() * 2 - 1) * 30;
        advect(P, BOX, DT);
      },
    },
    H_flow: { particles: mk(13, 0), frames, cameraAt: () => staticCam(), stepParticles: flowStep(0.6) },
    I_frozen: { particles: mk(15), frames, cameraAt: () => staticCam(), stepParticles: () => {} },
  };
};

{
  const scenes = mkScenes(64, 60);
  for (const name of ['A_static', 'A2_slowGas', 'B_microOrbit', 'H_flow', 'I_frozen']) {
    const recs = runScene({ texSize: 64, ...scenes[name] });
    assert.equal(recs.filter((r) => r.outcome === 'fallback').length, 0, `${name}: no fallbacks expected`);
    assert.equal(recs.filter((r) => r.outcome === 'repaired').length, 59, `${name}: all frames after the first repair`);
    console.log(`PERF31 ${name}: 59/59 repaired, all frames exactly equal to the full sort`);
  }
  const scenes45 = mkScenes(64, 45);
  const dRecs = runScene({ texSize: 64, ...scenes45.D_cameraCut });
  assert.equal(dRecs[30].mode, 'full', 'camera cut frame must take the full path (camera gate)');
  assert.equal(dRecs.filter((r) => r.outcome === 'fallback').length, 0, 'camera cut: no fallback needed');
  console.log('PERF31 D_cameraCut: gate fired on the cut frame, all frames exact');
  const eRecs = runScene({ texSize: 64, ...scenes45.E_burst });
  assert.equal(eRecs[30].outcome, 'fallback', 'burst frame must fall back');
  assert.ok(eRecs[30].repairInversions > 0, 'burst: the exact check saw surviving inversions');
  assert.equal(eRecs.filter((r) => r.outcome === 'fallback').length, 1, 'burst: exactly one fallback');
  console.log('PERF31 E_burst: exact check caught the burst, one fallback, all frames exact');
  const gRecs = runScene({ texSize: 64, ...scenes45.G_turbulence });
  assert.ok(gRecs.some((r) => r.latchLeft > 0), 'turbulence: the fallback latch must engage');
  console.log('PERF31 G_turbulence: latch engaged, all frames exact');
  const fRecs = runScene({ texSize: 64, ...mkScenes(64, 60).F_fastOrbit });
  assert.equal(fRecs.filter((r) => r.outcome === 'repaired').length, 0, 'fast orbit: camera gate keeps the full path');
  console.log('PERF31 F_fastOrbit: full path throughout, all frames exact');
  runScene({ texSize: 64, ...mkScenes(64, 60).C_moderateOrbit });
  console.log('PERF31 C_moderateOrbit: all frames exact (repair attempts fall back and latch as designed)');
  for (const ts of [128, 256]) {
    const recs = runScene({ texSize: ts, ...mkScenes(ts, 12).A_static });
    assert.equal(recs.filter((r) => r.outcome === 'fallback').length, 0, `A_static@${ts}: no fallbacks`);
    console.log(`PERF31 A_static@${ts}: repaired throughout, all frames exact`);
  }
  // J: reseeds at the SAME texSize, inserted mid-scene (twice in
  // a row at 10/11, then at 25 and 40). The reseed frame must
  // take the full path on pair provenance alone (camera and
  // texSize are unchanged), and the repair must resume on the
  // frame after. Without the provenance guard the reseed frame
  // rekeys from an unwritten target and adopts the degenerate
  // all-particle-0 order — this scene is the twin's record of
  // the FIX-PERF31-SORT-EQUIV defect.
  const jRecs = runScene({
    texSize: 64,
    particles: makeParticles(64 * 64, BOX, 0.6, 21),
    frames: 60,
    cameraAt: () => staticCam(),
    stepParticles: (f, P) => advect(P, BOX, DT),
    reseedAt: (f) => f === 10 || f === 11 || f === 25 || f === 40,
  });
  for (const f of [10, 11, 25, 40]) {
    assert.equal(jRecs[f].mode, 'full', `J: reseed frame ${f} must take the full path (pair provenance)`);
  }
  for (const f of [12, 26, 41]) {
    assert.equal(jRecs[f].outcome, 'repaired', `J: repair resumes on the frame after a reseed (frame ${f})`);
  }
  assert.equal(jRecs.filter((r) => r.outcome === 'fallback').length, 0, 'J: no fallbacks expected');
  console.log('PERF31 J_reseedSameSize: reseeds at 10/11/25/40 forced full, repair resumed, all frames exact');
  // J2: a reseed on EVERY frame — the pair never survives to
  // the next frame, so the full path must be taken throughout.
  const j2Recs = runScene({
    texSize: 64,
    particles: makeParticles(64 * 64, BOX, 0.6, 23),
    frames: 45,
    cameraAt: () => staticCam(),
    stepParticles: (f, P) => advect(P, BOX, DT),
    reseedAt: () => true,
  });
  assert.ok(
    j2Recs.every((r) => r.mode === 'full' && r.outcome === 'full'),
    'J2: a reseed on every frame keeps the full path',
  );
  console.log('PERF31 J2_reseedEveryFrame: full path on every frame, all frames exact');
}

// ---------- provenance (pair identity) unit checks ----------
{ // decide() must treat a sort-RT pair change as a full-sort
  // trigger even when texSize and camera are unchanged (the
  // pair is compared per slot: either side recreated suffices),
  // and the texSize guard must keep composing with it (K).
  const cam = lookAtCamera([0, 6, 30], [0, 0, 0]);
  const snap = lib.snapshotCamera(cam.position, cam.quaternion);
  const pair1 = { A: {}, B: {} };
  const pair2 = { A: {}, B: {} };
  const st = lib.createSortRepairState();
  assert.equal(st.pairA, null, 'a fresh state records no pair');
  assert.equal(st.pairB, null, 'a fresh state records no pair');
  lib.noteSortRepairOutcome(st, 'full', false, 64, snap, pair1.A, pair1.B);
  assert.equal(lib.decideSortRepairMode(st, 64, snap, pair1.A, pair1.B), 'repair', 'same pair -> repair');
  assert.equal(lib.decideSortRepairMode(st, 64, snap, pair2.A, pair2.B), 'full', 'pair-only difference -> full');
  assert.equal(lib.decideSortRepairMode(st, 64, snap, pair1.A, pair2.B), 'full', 'one side recreated -> full');
  // K: reseed + texSize change compose — each guard alone suffices.
  assert.equal(lib.decideSortRepairMode(st, 128, snap, pair2.A, pair2.B), 'full', 'K: size change + new pair -> full');
  assert.equal(lib.decideSortRepairMode(st, 128, snap, pair1.A, pair1.B), 'full', 'K: size change alone -> full');
  assert.equal(lib.decideSortRepairMode(st, 64, snap, pair2.A, pair2.B), 'full', 'K: pair change alone -> full');
  // invalidate clears the recorded pair as well.
  lib.invalidateSortRepairState(st);
  assert.equal(st.pairA, null, 'invalidate clears pairA');
  assert.equal(st.pairB, null, 'invalidate clears pairB');
  assert.equal(lib.decideSortRepairMode(st, 64, snap, pair1.A, pair1.B), 'full', 'invalidated state -> full');
  console.log('PERF31 provenance: pair identity gates the repair path; guards compose (K)');
}

// ---------- wiring checks on the real sources ----------
{
  const vu = readFileSync(join(ROOT, 'components/gpgpuVisualUpdates.ts'), 'utf8');
  assert.ok(vu.includes('export function runDepthSortPassProgressive'), 'progressive driver exists');
  assert.ok(vu.includes('SORT_REPAIR_STEP_FRAG'), 'driver uses the odd-even repair shader');
  assert.ok(vu.includes('planRepairPasses'), 'driver uses the lib repair plan');
  assert.ok(vu.includes('readRenderTargetPixels'), 'driver reads back the exact verdict');
  const sh = readFileSync(join(ROOT, 'components/gpgpuShaderSimulationSort.ts'), 'utf8');
  for (const name of ['SORT_REKEY_FRAG', 'SORT_REPAIR_STEP_FRAG', 'SORT_CHECK_FRAG', 'SORT_REDUCE_FRAG', 'SORT_VERDICT_FRAG']) {
    assert.ok(sh.includes(`export const ${name}`), `shader ${name} exists`);
  }
  const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  assert.ok(scene.includes('runDepthSortPassProgressive({'), 'pool-form call site uses the progressive path');
  assert.ok(scene.includes('runDepthSortPass({'), 'columns-form call site keeps the stock full sort');
  const libSrc = readFileSync(join(ROOT, 'lib/gpgpuSortRepair.ts'), 'utf8');
  assert.ok(!/appState|settings|localStorage/.test(libSrc), 'the repair lib touches no settings/state keys (new keys: 0)');
  console.log('PERF31 wiring: pool call site progressive, columns call site stock, shaders present, new keys 0');
}

console.log('layer1-sort-repair: ALL PASS');
