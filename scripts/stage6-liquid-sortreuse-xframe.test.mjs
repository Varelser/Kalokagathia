// Candidate 30, part 1 — design A (cross-frame cell-sort
// reuse, lib/gpgpuSortReuse.ts) ENABLED-form verification.
//
// The existing suite (stage6-liquid-sortreuse.test.mjs)
// pins the decision logic in isolation. This suite drives
// the decision through simulated frames — with the exact
// inputs the product wiring passes (components/
// gpgpuSimulationPasses.ts: key on, particle life off, no
// blast, constant grid signature / pool token) — and
// verifies what the enabled form does to the neighbour
// supply:
//
//  (a) Replica fidelity: a snapshot-sort walk (sort built
//      from build-frame positions, candidates judged by
//      CURRENT positions — the product consumers' exact
//      semantics) equals the product CPU twin
//      (grainsNeighborsViaCellSearch) when the snapshot is
//      fresh, and the fresh walk equals the brute-force
//      ground truth (grainsNeighborsBruteForceUv).
//  (b) Margin regime (cellSize > h, the pile-enlarged
//      grid): while the decision reuses, the pair set
//      through the standing sort is EXACTLY the rebuilt
//      pair set, every frame. (Geometric guarantee: a
//      miss needs displacement > cellSize - h, and the
//      decision's bound stays under 0.03 * cellSize,
//      which is below the skin whenever h <= 0.97 *
//      cellSize.)
//  (c) Tight regime (cellSize == h, the liquid grid):
//      the reused pair set is always a SUBSET of the
//      rebuilt set (a stale registration can only lose a
//      pair, never invent one — every found candidate
//      passes the current-distance test), and the missed
//      fraction stays inside the design's measured
//      envelope (<= 3.3e-6 at the within-frame operating
//      point, <= 9.4e-5 at the 4-frame point; this drive
//      reuses at ratio <= 1.67%).
//  (d) Return to build: the decision rebuilds on the
//      frame the bound crosses tau, and after
//      SORT_REUSE_MAX_FRAMES consecutive reuses even
//      when the bound stays small.
//  (e) Unit-convention probe (labelled): the decision's
//      bound is in the liquid integration's units
//      (displacement = cap x elapsed seconds). Under the
//      MAIN position pass's convention (pos += vel * dt
//      * speed * 60, vel in world-per-frame units) the
//      same numeric cap moves particles 60x further per
//      second, and the missed fraction grows materially
//      after a single reused frame. This is a property
//      of the shipped design-A module, recorded by this
//      unit for the integration judgement — the key is
//      OFF by default and this suite does not change it.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.s6sortreuse-xframe-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// Deterministic PRNG (mulberry32) so the scenes are
// reproducible run over run.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

await build({
  stdin: {
    contents: `
      export { createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused, invalidateSortReuse, SORT_REUSE_TAU, SORT_REUSE_MAX_FRAMES } from './lib/gpgpuSortReuse.ts';
      export { grainsCellGrid, grainsCellCoords, grainsCellKey, grainsNeighborsViaCellSearch, grainsNeighborsBruteForceUv } from './lib/gpgpuGrains.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused,
    SORT_REUSE_MAX_FRAMES,
    grainsCellGrid, grainsCellCoords, grainsCellKey,
    grainsNeighborsViaCellSearch, grainsNeighborsBruteForceUv,
  } = m;

  // ── Snapshot sort + stale walk (the consumers' exact
  // semantics: registrations from the build frame's
  // positions, seeker cell and distance tests from the
  // current positions; the walk mirrors
  // grainsNeighborsViaCellSearch line for line except
  // that the sorted entries come from the snapshot). ──
  function buildSnapshot(positions, grid) {
    const entries = positions.map((pos, j) => {
      const [cx, cy, cz] = grainsCellCoords(grid, pos);
      return { j, key: grainsCellKey(grid, cx, cy, cz) };
    });
    entries.sort((a, b) => b.key - a.key);
    return { entries, keys: entries.map((e) => e.key) };
  }
  function neighborsViaSnapshot(snapshot, positions, texSize, index, diameter, grid) {
    const gd = Math.max(diameter, 0.001);
    const gd2 = gd * gd;
    const t = Math.max(1, Math.floor(texSize));
    const n = positions.length;
    const ix = index % t;
    const iy = Math.floor(index / t);
    const p = positions[index];
    const lowerBound = (k) => {
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (snapshot.keys[mid] > k) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const [mx, my, mz] = grainsCellCoords(grid, p);
    const found = new Set();
    for (let gx = -1; gx <= 1; gx++) {
      for (let gy = -1; gy <= 1; gy++) {
        for (let gz = -1; gz <= 1; gz++) {
          const cx = mx + gx;
          const cy = my + gy;
          const cz = mz + gz;
          if (cx < 0 || cy < 0 || cz < 0 || cx >= grid.dimX || cy >= grid.dimY || cz >= grid.dimZ) continue;
          const key = grainsCellKey(grid, cx, cy, cz);
          for (let s = lowerBound(key); s < n && snapshot.keys[s] === key; s++) {
            const j = snapshot.entries[s].j;
            const jx = j % t;
            const jy = Math.floor(j / t);
            const du = jx - ix;
            const dv = jy - iy;
            if (du * du + dv * dv < 2.25) continue;
            const dx = p.x - positions[j].x;
            const dy = p.y - positions[j].y;
            const dz = p.z - positions[j].z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < gd2 && d2 > 0.0001) found.add(j);
          }
        }
      }
    }
    return found;
  }
  function pairSetViaSnapshot(snapshot, positions, texSize, diameter, grid) {
    const pairs = new Set();
    for (let i = 0; i < positions.length; i++) {
      const found = neighborsViaSnapshot(snapshot, positions, texSize, i, diameter, grid);
      for (const j of found) {
        if (j > i) pairs.add(i * positions.length + j);
      }
    }
    return pairs;
  }

  // ── Scene construction ──
  const TEX = 64;
  const N = TEX * TEX;
  function makeScene(seed, radius) {
    const rand = mulberry32(seed);
    const positions = [];
    const velocities = [];
    for (let i = 0; i < N; i++) {
      // Uniform ball via rejection.
      let x = 0; let y = 0; let z = 0;
      do {
        x = (rand() * 2 - 1) * radius;
        y = (rand() * 2 - 1) * radius;
        z = (rand() * 2 - 1) * radius;
      } while (x * x + y * y + z * z > radius * radius);
      positions.push({ x, y, z });
      velocities.push(null);
    }
    return { positions, velocities, rand, radius };
  }
  function setVelocities(scene, cap, rand) {
    for (let i = 0; i < N; i++) {
      // Random direction, speed uniform in [0.25, 1] x cap
      // (a share of the pool sits near the cap, as in the
      // design's measured scenes).
      const u = rand() * 2 - 1;
      const th = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const spd = cap * (0.25 + 0.75 * rand());
      scene.velocities[i] = { x: s * Math.cos(th) * spd, y: s * Math.sin(th) * spd, z: u * spd };
    }
  }
  function advance(scene, dt, scale) {
    // p += v * dt * scale, reflected back into the ball
    // (reflection keeps |displacement| <= |v| * dt * scale).
    const R = scene.radius;
    for (let i = 0; i < N; i++) {
      const p = scene.positions[i];
      const v = scene.velocities[i];
      p.x += v.x * dt * scale;
      p.y += v.y * dt * scale;
      p.z += v.z * dt * scale;
      const d2 = p.x * p.x + p.y * p.y + p.z * p.z;
      if (d2 > R * R) {
        const d = Math.sqrt(d2);
        const nx = p.x / d; const ny = p.y / d; const nz = p.z / d;
        const vn = v.x * nx + v.y * ny + v.z * nz;
        v.x -= 2 * vn * nx; v.y -= 2 * vn * ny; v.z -= 2 * vn * nz;
        p.x = nx * (2 * R - d); p.y = ny * (2 * R - d); p.z = nz * (2 * R - d);
      }
    }
  }

  // (a) Replica fidelity on a fresh snapshot.
  {
    const grid = grainsCellGrid(150, 2, 10);
    const scene = makeScene(1234, 60);
    const snap = buildSnapshot(scene.positions, grid);
    let mismatch = 0;
    for (let s = 0; s < 200; s++) {
      const i = Math.floor(scene.rand() * N);
      const viaSnap = neighborsViaSnapshot(snap, scene.positions, TEX, i, 10, grid);
      const viaTwin = new Set(grainsNeighborsViaCellSearch(scene.positions, TEX, i, 10, grid));
      const brute = new Set(grainsNeighborsBruteForceUv(scene.positions, TEX, i, 10));
      if (viaSnap.size !== viaTwin.size || [...viaSnap].some((j) => !viaTwin.has(j))) mismatch++;
      if (viaTwin.size !== brute.size || [...viaTwin].some((j) => !brute.has(j))) mismatch++;
    }
    check('(a) fresh snapshot walk == product twin == brute force (200 sampled seekers)', mismatch === 0, `mismatch=${mismatch}`);
  }

  // Drive helper: run `frames` frames under the product
  // wiring's decision inputs; on build frames take a new
  // snapshot, on reuse frames keep it. Returns per-frame
  // pair-set differences against a fresh snapshot.
  function drive({ grid, diameter, cap, frames, seed, advanceScale, maxSpeedInput }) {
    const scene = makeScene(seed, 60);
    setVelocities(scene, cap, scene.rand);
    const state = createSortReuseState();
    const POOL = { pool: 1 };
    const gridSig = [grid.origin, grid.cellSize, grid.dimX, grid.dimY, grid.dimZ].join('|');
    let snapshot = null;
    let builds = 0;
    let reuses = 0;
    let totalPairs = 0;
    let totalMissed = 0;
    let totalExtra = 0;
    let maxMissedRate = 0;
    const decisions = [];
    for (let f = 0; f < frames; f++) {
      const decision = decideSortReuse(state, {
        enabled: true, gridSig, texSize: TEX, posToken: POOL,
        dt: 1 / 60, maxSpeed: maxSpeedInput, cellSize: grid.cellSize,
      });
      decisions.push(decision);
      if (decision === 'build' || snapshot === null) {
        snapshot = buildSnapshot(scene.positions, grid);
        noteSortBuilt(state, { tex: 1 }, gridSig, TEX, POOL);
        builds++;
      } else {
        noteSortReused(state, 1 / 60);
        reuses++;
      }
      const fresh = pairSetViaSnapshot(buildSnapshot(scene.positions, grid), scene.positions, TEX, diameter, grid);
      const standing = pairSetViaSnapshot(snapshot, scene.positions, TEX, diameter, grid);
      let missed = 0;
      let extra = 0;
      for (const k of fresh) if (!standing.has(k)) missed++;
      for (const k of standing) if (!fresh.has(k)) extra++;
      totalPairs += fresh.size;
      totalMissed += missed;
      totalExtra += extra;
      if (fresh.size > 0) maxMissedRate = Math.max(maxMissedRate, missed / fresh.size);
      advance(scene, 1 / 60, advanceScale);
    }
    return { builds, reuses, totalPairs, totalMissed, totalExtra, maxMissedRate, decisions };
  }

  // (b) Margin regime: cellSize 13 > h 10 (skin 3). The
  // decision's bound (<= 0.03 x 13 = 0.39) is far below
  // the skin, so the pair set must be exactly identical
  // on every frame, reuse frames included.
  {
    const grid = grainsCellGrid(150, 13, 10);
    check('(b) margin grid resolves cellSize 13 > h 10', grid.cellSize === 13, `cellSize=${grid.cellSize}`);
    const r = drive({ grid, diameter: 10, cap: 10, frames: 120, seed: 777, advanceScale: 1, maxSpeedInput: 10 });
    check('(b) reuse engaged in the margin drive', r.reuses > 0, `reuses=${r.reuses}`);
    check('(b) pair set EXACTLY identical on every frame (margin regime)',
      r.totalMissed === 0 && r.totalExtra === 0,
      `missed=${r.totalMissed} extra=${r.totalExtra} pairs=${r.totalPairs}`);
    console.log(`      margin drive: builds=${r.builds} reuses=${r.reuses} pairs=${r.totalPairs}`);
  }

  // (c)+(d) Tight regime: cellSize == h == 10, cap 10,
  // dt 1/60 — the design's fastest recorded scene shape.
  // Decision pattern: build, reuse (ratio 1.67%), build
  // (ratio 3.33% >= tau), ...
  {
    const grid = grainsCellGrid(150, 2, 10);
    check('(c) tight grid resolves cellSize 10 == h', grid.cellSize === 10, `cellSize=${grid.cellSize}`);
    const r = drive({ grid, diameter: 10, cap: 10, frames: 120, seed: 4242, advanceScale: 1, maxSpeedInput: 10 });
    check('(d) bound crossing returns to build (build/reuse alternate)',
      r.decisions[0] === 'build' && r.decisions[1] === 'reuse' && r.decisions[2] === 'build',
      `first decisions=${r.decisions.slice(0, 4).join(',')}`);
    check('(c) reused pair set never invents pairs (extra == 0)', r.totalExtra === 0, `extra=${r.totalExtra}`);
    const rate = r.totalPairs > 0 ? r.totalMissed / r.totalPairs : 0;
    check('(c) missed fraction inside the design envelope (<= 9.4e-5)',
      rate <= 9.4e-5, `missed=${r.totalMissed} pairs=${r.totalPairs} rate=${rate}`);
    console.log(`      tight drive: builds=${r.builds} reuses=${r.reuses} pairs=${r.totalPairs} missed=${r.totalMissed} rate=${rate.toExponential(2)} maxFrameRate=${r.maxMissedRate.toExponential(2)}`);
  }

  // (d) Frame cap: a slow scene (cap 0.5) keeps the bound
  // tiny, so only SORT_REUSE_MAX_FRAMES stops reuse —
  // builds must land on frames 0, 9, 18, ...
  {
    const grid = grainsCellGrid(150, 2, 10);
    const r = drive({ grid, diameter: 10, cap: 0.5, frames: 40, seed: 99, advanceScale: 1, maxSpeedInput: 0.5 });
    const buildFrames = r.decisions.map((d, i) => (d === 'build' ? i : -1)).filter((i) => i >= 0);
    const expected = [0, 9, 18, 27, 36];
    check('(d) max-frames cap forces builds at 0,9,18,27,36',
      JSON.stringify(buildFrames) === JSON.stringify(expected),
      `buildFrames=${buildFrames.join(',')}`);
    check('(d) slow drive pair set stays exact under the frame cap',
      r.totalMissed === 0 && r.totalExtra === 0,
      `missed=${r.totalMissed} extra=${r.totalExtra}`);
  }

  // (e) Unit-convention probe: same tight scene and the
  // same decision inputs, but positions advance under
  // the MAIN position pass's convention (vel in
  // world-per-frame units: p += v * dt * 60 at speed 1).
  // After a single reused frame the displacement reaches
  // the full cap (10 = one whole cell), far beyond the
  // bound the decision computed (0.167). The missed
  // fraction must grow materially versus (c).
  {
    const grid = grainsCellGrid(150, 2, 10);
    const r = drive({ grid, diameter: 10, cap: 10, frames: 30, seed: 4242, advanceScale: 60, maxSpeedInput: 10 });
    const rate = r.totalPairs > 0 ? r.totalMissed / r.totalPairs : 0;
    check('(e) main-pass convention: missed fraction materially exceeds the liquid-convention envelope',
      rate > 9.4e-5, `missed=${r.totalMissed} pairs=${r.totalPairs} rate=${rate}`);
    console.log(`      probe drive: builds=${r.builds} reuses=${r.reuses} pairs=${r.totalPairs} missed=${r.totalMissed} rate=${rate.toExponential(2)}`);
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
