// Candidate 30, C1 wiring — the mode-conditional
// recalibration of the design-A displacement bound, as wired
// (PERF30-C1-WIRING). The recalibration record
// (PERF30_RECALIBRATION_20261209) measured the recalibrated
// bound by scaling the dt the SHIPPED decision saw; this
// suite verifies the shipped form of that recalibration —
// the per-frame advance gain carried on the decision input
// (lib/gpgpuSortReuse.ts: advanceGain) and accumulated by
// noteSortReused — plus the wiring that feeds it
// (components/gpgpuSimulationPasses.ts).
//
//  (a) Gain arithmetic: resolveSortReuseAdvanceGain's
//      contract (undefined -> 1, non-finite -> closed,
//      negative -> magnitude), and the equivalence of the
//      gain form with the recalibration's dt-scaled drive
//      (identical decision streams and accumulated age over
//      randomised gain sequences, including mid-stream mode
//      switches).
//  (b) The recalibration's re-measured scenes, driven
//      through the gain API with the motion gain matched to
//      the judgment gain (the wired form): the recorded
//      build/reuse counts, pair totals and missed counts
//      reproduce EXACTLY (same seeds, same walk — the walk
//      below is the recalibration script's verbatim copy).
//      A1 is the sensitivity control: main-pass motion with
//      the solver gain (the pre-C1 wiring) reproduces the
//      recorded envelope breach (2.494e-2).
//  (c) Mixed-mode drive: solver and non-solver blocks
//      alternate against ONE standing sort; each frame's
//      own gain ages the bound. The missed fraction stays
//      inside the design envelope (<= 9.4e-5), no pair is
//      ever invented, and reuse engages in both modes.
//  (d) Wiring pins (source): the decision's enabled
//      expression closes reuse while Verlet stands and
//      while target-speed is active; the wiring passes the
//      mode-conditional gain and ages reuses with it; the
//      uSpeed resolution the mode predicate mirrors is
//      untouched; the reuse key's default is ON (switched
//      at integration per the commander's decision, after
//      the (b)/(c) scene verification reproduced on the
//      landing tree with everything inside the envelope).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.s6sortreuse-c1-bundle-${process.pid}.mjs`);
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
      export { createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused, invalidateSortReuse, resolveSortReuseAdvanceGain, SORT_REUSE_TAU, SORT_REUSE_MAX_FRAMES } from './lib/gpgpuSortReuse.ts';
      export { grainsCellGrid, grainsCellCoords, grainsCellKey } from './lib/gpgpuGrains.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused,
    resolveSortReuseAdvanceGain, SORT_REUSE_MAX_FRAMES,
    grainsCellGrid, grainsCellCoords, grainsCellKey,
  } = m;

  // ── (a) gain arithmetic ─────────────────────────────
  check('(a) gain undefined resolves to 1', resolveSortReuseAdvanceGain(undefined) === 1);
  check('(a) gain NaN closes reuse (Infinity)', resolveSortReuseAdvanceGain(NaN) === Infinity);
  check('(a) gain Infinity stays Infinity', resolveSortReuseAdvanceGain(Infinity) === Infinity);
  check('(a) negative gain reads by magnitude', resolveSortReuseAdvanceGain(-60) === 60);
  check('(a) gain 0 resolves to 0', resolveSortReuseAdvanceGain(0) === 0);
  {
    // A non-finite gain must close reuse even on a fresh,
    // slow sort whose un-gained ratio is far under tau.
    const st = createSortReuseState();
    noteSortBuilt(st, { tex: 1 }, 'g', 64, {});
    const d = decideSortReuse(st, {
      enabled: true, gridSig: 'g', texSize: 64, posToken: st.posToken, dt: 1 / 60,
      maxSpeed: 0.1, cellSize: 100, advanceGain: NaN,
    });
    check('(a) non-finite gain forces build', d === 'build', `decision=${d}`);
  }
  {
    // Gain 0 freezes the bound: reuse stands until the
    // frame cap, then builds — the cap is gain-independent.
    const st = createSortReuseState();
    const POOL = {};
    noteSortBuilt(st, { tex: 1 }, 'g', 64, POOL);
    let reuses = 0;
    for (let f = 0; f < SORT_REUSE_MAX_FRAMES + 2; f++) {
      const d = decideSortReuse(st, {
        enabled: true, gridSig: 'g', texSize: 64, posToken: POOL, dt: 1 / 60,
        maxSpeed: 10, cellSize: 10, advanceGain: 0,
      });
      if (d === 'reuse') { noteSortReused(st, 1 / 60, 0); reuses++; } else break;
    }
    check('(a) gain 0 reuses exactly up to the frame cap', reuses === SORT_REUSE_MAX_FRAMES, `reuses=${reuses}`);
    check('(a) gain 0 leaves the accumulated bound at 0', st.ageSec === 0, `ageSec=${st.ageSec}`);
  }
  {
    // Equivalence with the recalibration's drive form:
    // (dt, gain g) on the new API must decide and age
    // exactly like (dt * g, no gain) on the legacy form,
    // over a randomised sequence with mid-stream gain
    // switches (mode changes).
    const rand = mulberry32(20261209);
    const gains = [1, 60, 30, 300, 6, 1, 120];
    const stNew = createSortReuseState();
    const stLegacy = createSortReuseState();
    const POOL = {};
    noteSortBuilt(stNew, { tex: 1 }, 'g', 64, POOL);
    noteSortBuilt(stLegacy, { tex: 1 }, 'g', 64, POOL);
    let same = true;
    for (let f = 0; f < 300; f++) {
      const g = gains[Math.floor(rand() * gains.length)];
      const dt = (0.5 + rand()) / 60;
      const cap = 0.1 + rand() * 9.9;
      const cell = 5 + rand() * 95;
      const base = { enabled: true, gridSig: 'g', texSize: 64, posToken: POOL, maxSpeed: cap, cellSize: cell };
      const dNew = decideSortReuse(stNew, { ...base, dt, advanceGain: g });
      const dLegacy = decideSortReuse(stLegacy, { ...base, dt: dt * g });
      if (dNew !== dLegacy) { same = false; break; }
      if (dNew === 'reuse') { noteSortReused(stNew, dt, g); noteSortReused(stLegacy, dt * g); }
      else { noteSortBuilt(stNew, { tex: 1 }, 'g', 64, POOL); noteSortBuilt(stLegacy, { tex: 1 }, 'g', 64, POOL); }
      if (stNew.ageSec !== stLegacy.ageSec || stNew.frames !== stLegacy.frames) { same = false; break; }
    }
    check('(a) gain form == dt-scaled legacy form over randomised gain switches', same);
  }
  {
    // Key off (the shipped default state): always build,
    // whatever the gain says.
    const st = createSortReuseState();
    const POOL = {};
    noteSortBuilt(st, { tex: 1 }, 'g', 64, POOL);
    const d = decideSortReuse(st, {
      enabled: false, gridSig: 'g', texSize: 64, posToken: POOL, dt: 1 / 60,
      maxSpeed: 0.1, cellSize: 100, advanceGain: 1,
    });
    check('(a) key off always builds', d === 'build', `decision=${d}`);
  }

  // ── Snapshot walk: verbatim copy of the recalibration
  // script's walk (registrations from build-frame
  // positions, seeker cell + distance tests from current
  // positions). ──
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

  const TEX = 64;
  const N = TEX * TEX;
  function makeScene(seed, radius) {
    const rand = mulberry32(seed);
    const positions = [];
    const velocities = [];
    for (let i = 0; i < N; i++) {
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
      const u = rand() * 2 - 1;
      const th = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const spd = cap * (0.25 + 0.75 * rand());
      scene.velocities[i] = { x: s * Math.cos(th) * spd, y: s * Math.sin(th) * spd, z: u * spd };
    }
  }
  function advance(scene, dt, scale) {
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

  // Pair-set drive through the gain API. motionGain is the
  // advance actually applied to positions (1 = solver
  // convention vel*dt; 60*speed = main position pass);
  // judgeGain is the advanceGain handed to the decision —
  // the wired form has judgeGain == motionGain in
  // non-solver frames and 1 == 1 in solver frames.
  // gainForFrame, when given, overrides both per frame
  // (mixed-mode drive).
  function drive({ grid, diameter, velCap, frames, seed, motionGain, judgeGain, maxSpeedInput, gainForFrame }) {
    const scene = makeScene(seed, 60);
    setVelocities(scene, velCap, scene.rand);
    const state = createSortReuseState();
    const POOL = { pool: 1 };
    const gridSig = [grid.origin, grid.cellSize, grid.dimX, grid.dimY, grid.dimZ].join('|');
    const dt = 1 / 60;
    let snapshot = null;
    let builds = 0;
    let reuses = 0;
    const reusesByGain = new Map();
    let totalPairs = 0;
    let totalMissed = 0;
    let totalExtra = 0;
    for (let f = 0; f < frames; f++) {
      const gains = gainForFrame ? gainForFrame(f) : { motion: motionGain, judge: judgeGain };
      const decision = decideSortReuse(state, {
        enabled: true, gridSig, texSize: TEX, posToken: POOL,
        dt, maxSpeed: maxSpeedInput, cellSize: grid.cellSize, advanceGain: gains.judge,
      });
      if (decision === 'build' || snapshot === null) {
        snapshot = buildSnapshot(scene.positions, grid);
        noteSortBuilt(state, { tex: 1 }, gridSig, TEX, POOL);
        builds++;
      } else {
        noteSortReused(state, dt, gains.judge);
        reuses++;
        reusesByGain.set(gains.judge, (reusesByGain.get(gains.judge) || 0) + 1);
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
      advance(scene, dt, gains.motion);
    }
    const rate = totalPairs > 0 ? totalMissed / totalPairs : 0;
    return { builds, reuses, reusesByGain, totalPairs, totalMissed, totalExtra, rate };
  }

  const gridTight = grainsCellGrid(150, 2, 10);
  const gridMargin = grainsCellGrid(150, 13, 10);
  const gridMid = grainsCellGrid(150, 2, 39.7);

  // ── (b) recalibration scenes through the gain API ──
  // Expected values are the recalibration record's
  // re-measured table (PERF30_RECALIBRATION_20261209 §5).
  const scenes = [
    { label: 'A1 pre-C1 gain (motion 60, judge 1) reproduces the recorded breach',
      args: { grid: gridTight, diameter: 10, velCap: 10, frames: 30, seed: 4242, motionGain: 60, judgeGain: 1, maxSpeedInput: 10 },
      expect: { builds: 15, reuses: 15, totalPairs: 1130397, totalMissed: 28191, totalExtra: 0 } },
    { label: 'A2 recalibrated fast scene falls back to build every frame',
      args: { grid: gridTight, diameter: 10, velCap: 10, frames: 30, seed: 4242, motionGain: 60, judgeGain: 60, maxSpeedInput: 10 },
      expect: { builds: 30, reuses: 0, totalMissed: 0, totalExtra: 0 } },
    { label: 'A4 recalibrated slow scene (cap 0.25, speed 1): missed 3 = 7.1e-7, inside the envelope',
      args: { grid: gridTight, diameter: 10, velCap: 0.25, frames: 120, seed: 4242, motionGain: 60, judgeGain: 60, maxSpeedInput: 0.25 },
      expect: { builds: 60, reuses: 60, totalPairs: 4204643, totalMissed: 3, totalExtra: 0 } },
    { label: 'A5 recalibrated slow scene (cap 0.25, speed 0.5): missed 3 = 7.1e-7',
      args: { grid: gridTight, diameter: 10, velCap: 0.25, frames: 120, seed: 4242, motionGain: 30, judgeGain: 30, maxSpeedInput: 0.25 },
      expect: { builds: 40, reuses: 80, totalPairs: 4219904, totalMissed: 3, totalExtra: 0 } },
    { label: 'A6 recalibrated slowest scene (cap 0.1): exact pair sets',
      args: { grid: gridTight, diameter: 10, velCap: 0.1, frames: 120, seed: 4242, motionGain: 60, judgeGain: 60, maxSpeedInput: 0.1 },
      expect: { builds: 40, reuses: 80, totalMissed: 0, totalExtra: 0 } },
    { label: 'A7 recalibrated margin scene: build every frame, no misses',
      args: { grid: gridMargin, diameter: 10, velCap: 10, frames: 120, seed: 777, motionGain: 60, judgeGain: 60, maxSpeedInput: 10 },
      expect: { builds: 120, reuses: 0, totalMissed: 0, totalExtra: 0 } },
    { label: 'A8 recalibrated mid scene (cap 1, cell 39.7): exact pair sets',
      args: { grid: gridMid, diameter: 10, velCap: 1, frames: 120, seed: 777, motionGain: 60, judgeGain: 60, maxSpeedInput: 1 },
      expect: { builds: 60, reuses: 60, totalMissed: 0, totalExtra: 0 } },
    { label: 'A8b recalibrated mid scene (cap 3.5): build every frame',
      args: { grid: gridMid, diameter: 10, velCap: 3.5, frames: 120, seed: 777, motionGain: 60, judgeGain: 60, maxSpeedInput: 3.5 },
      expect: { builds: 120, reuses: 0, totalMissed: 0, totalExtra: 0 } },
  ];
  for (const s of scenes) {
    const r = drive(s.args);
    const bad = Object.entries(s.expect).filter(([k, v]) => r[k] !== v)
      .map(([k, v]) => `${k}: got ${r[k]}, want ${v}`).join('; ');
    check(`(b) ${s.label}`, bad === '', bad || `rate=${r.rate.toExponential(3)}`);
    console.log(`      drive: builds=${r.builds} reuses=${r.reuses} pairs=${r.totalPairs} missed=${r.totalMissed} extra=${r.totalExtra} rate=${r.rate.toExponential(3)}`);
  }

  // ── (c) mixed-mode drive ────────────────────────────
  {
    // 15-frame blocks alternate solver (motion/judge 1)
    // and non-solver (motion/judge 60 at speed 1) against
    // one standing sort in the slow tight scene.
    const r = drive({
      grid: gridTight, diameter: 10, velCap: 0.25, frames: 120, seed: 4242, maxSpeedInput: 0.25,
      gainForFrame: (f) => (Math.floor(f / 15) % 2 === 0 ? { motion: 1, judge: 1 } : { motion: 60, judge: 60 }),
    });
    check('(c) mixed-mode: no pair is ever invented', r.totalExtra === 0, `extra=${r.totalExtra}`);
    check('(c) mixed-mode: missed fraction inside the design envelope (<= 9.4e-5)', r.rate <= 9.4e-5,
      `missed=${r.totalMissed} pairs=${r.totalPairs} rate=${r.rate.toExponential(3)}`);
    check('(c) mixed-mode: reuse engages in solver blocks', (r.reusesByGain.get(1) || 0) > 0,
      `solver reuses=${r.reusesByGain.get(1) || 0}`);
    check('(c) mixed-mode: reuse engages in non-solver blocks', (r.reusesByGain.get(60) || 0) > 0,
      `non-solver reuses=${r.reusesByGain.get(60) || 0}`);
    console.log(`      drive: builds=${r.builds} reuses=${r.reuses} (solver ${r.reusesByGain.get(1) || 0} / non-solver ${r.reusesByGain.get(60) || 0}) pairs=${r.totalPairs} missed=${r.totalMissed} rate=${r.rate.toExponential(3)}`);
  }

  // ── (d) wiring pins ─────────────────────────────────
  {
    const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
    const defaults = readFileSync(join(ROOT, 'lib', 'appStateDefaultGpgpu.ts'), 'utf8');
    const decisionAt = passes.indexOf('decideSortReuse(sortReuseState, {');
    const decisionBlock = decisionAt >= 0 ? passes.slice(decisionAt, decisionAt + 700) : '';
    check('(d) wiring passes the advance gain to the decision', decisionBlock.includes('advanceGain: sortReuseAdvanceGain'),
      'advanceGain not found in the decideSortReuse call');
    // PERF30-C3-REUSE-RATE landing pin update: the premise expression was
    // factored out into the named `sortReuseEnabled`, so the two closure
    // pins now read the factored definition (the conditions themselves
    // are unchanged), plus a pin that the decision consumes the factored
    // expression.
    const enabledAt = passes.indexOf('const sortReuseEnabled =');
    const enabledBlock = enabledAt >= 0 ? passes.slice(enabledAt, enabledAt + 300) : '';
    check('(d) wiring closes reuse while Verlet stands', enabledBlock.includes('!config.gpgpuVerletEnabled'),
      'Verlet closure not found in the enabled expression');
    check('(d) wiring closes reuse while target-speed is active', enabledBlock.includes('!targetSpeedActive(config)'),
      'target-speed closure not found in the enabled expression');
    check('(d) decision consumes the factored enabled expression', decisionBlock.includes('enabled: sortReuseEnabled'),
      'decideSortReuse call does not consume sortReuseEnabled');
    check('(d) wiring ages reuses with the same gain',
      passes.includes('noteSortReused(sortReuseState, dt, sortReuseAdvanceGain)'),
      'noteSortReused call does not carry the gain');
    check('(d) mode predicate mirrors the solve resolution',
      passes.includes('const sortReuseSolverStands = liquidSolverActive(config)')
        && passes.includes('const sortReuseAdvanceGain = sortReuseSolverStands ? 1 : 60 * config.gpgpuSpeed'),
      'solver-stands predicate / gain line not found');
    check('(d) uSpeed resolution untouched (the predicate\'s mirror source)',
      passes.includes('liquidIntegrate ? 1 / 60 : config.gpgpuSpeed'),
      'uSpeed resolution line changed');
    check('(d) targetSpeedActive is imported by the wiring',
      passes.includes("targetSpeedActive } from '../lib/gpgpuSpeedDragSpin'"),
      'import not found');
    check('(d) reuse key default is ON (switched at integration per the commander decision)',
      defaults.includes('gpgpuLiquidSortReuseXFrame: true'),
      'key default changed');
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
