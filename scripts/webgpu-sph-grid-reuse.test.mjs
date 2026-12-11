// Candidate 30, part 2 — cross-step SPH grid reuse
// (lib/webgpuSphGridReuse.ts) verification.
//
// The decision module is pure TS, so this suite covers:
//
//  (a) The decision logic: cold build, bound arithmetic
//      (the position pass's integration: displacement =
//      cap x 60 x posSpeed x age), reuse only while the
//      bound stays under half the skin, and every safety
//      exit returning to build — blocked input, skin <= 0,
//      plan / grid-token change, dt <= 0, the step cap,
//      invalidation.
//  (b) The product's CURRENT wiring inputs always build:
//      the default plan (bounceRadius 150, sphRadius 40)
//      resolves cellSize == h exactly (skin 0), and even
//      a widened plan cannot reuse under the only speed
//      bound this route can prove (the 350 hard ceiling),
//      because one step at the ceiling already exceeds
//      any plan's skin. The wiring is therefore inert
//      with today's inputs — the prototype's claim is the
//      decision + geometry, activated the day a proven
//      tighter cap exists.
//  (c) The geometry, in a replica of the product grid
//      (lib/webgpuSphGrid.ts plan + build registration +
//      the velocity variant's 27-cell scan): while the
//      actual displacement since the build stays under
//      the skin, the pair set served by the standing grid
//      is EXACTLY the freshly built pair set (and the
//      fresh set equals the brute-force ground truth);
//      beyond the skin, misses appear and extras never
//      do — the boundary the decision's threshold guards
//      is real, and its half-skin threshold sits on the
//      safe side of it.
//  (d) The overflow caveat from the premise check: when
//      a cell's registrations overflow the plan cap, the
//      registered subset depends on the build frame's
//      membership, so a standing grid can diverge from a
//      fresh build even at tiny displacement. This is
//      why the wiring blocks reuse while the last
//      build's overflow count stands (checked here at
//      the decision level).
//  (e) Source pins for the wiring in
//      lib/webgpuCompute.ts: the pinned stock call lines
//      of the existing suites stay verbatim, and the
//      reuse wiring (decision, DEM / MPM invalidation,
//      adaptive-off invalidation) is present.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.wgpu-sph-reuse-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// Deterministic PRNG (mulberry32).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

globalThis.GPUBufferUsage = { MAP_READ: 1, COPY_DST: 8, STORAGE: 128, COPY_SRC: 4, UNIFORM: 64, INDIRECT: 256, QUERY_RESOLVE: 512 };
globalThis.GPUTextureUsage = { COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };

await build({
  stdin: {
    contents: `
      export { resolveSphGrid, sphGridPlanKey } from './lib/webgpuSphGrid.ts';
      export { createSphGridReuseState, decideSphGridReuse, noteSphGridBuilt, noteSphGridReused, invalidateSphGridReuse, sphGridSkin, sphGridEffectiveSpeedCap, sphGridDisplacementBound, SPH_GRID_REUSE_MAX_STEPS, SPH_GRID_REUSE_HARD_SPEED_CEILING } from './lib/webgpuSphGridReuse.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const g = await import(pathToFileURL(BUNDLE).href);
  const {
    resolveSphGrid,
    createSphGridReuseState, decideSphGridReuse, noteSphGridBuilt, noteSphGridReused,
    invalidateSphGridReuse, sphGridSkin, sphGridEffectiveSpeedCap, sphGridDisplacementBound,
    SPH_GRID_REUSE_MAX_STEPS, SPH_GRID_REUSE_HARD_SPEED_CEILING,
  } = g;

  // ── (a) Decision logic ──
  {
    const plan = resolveSphGrid(2, 152, 12000); // widened plan (see (c))
    const cellSize = plan.cellSize;
    const skin = sphGridSkin(cellSize, 2);
    check('(a) widened plan carries a positive skin', skin > 0, `cellSize=${cellSize} skin=${skin}`);
    check('(a) bound arithmetic: one step at the 350 ceiling, speed 1 = 350 world units',
      approx(sphGridDisplacementBound(1 / 60, 0, 1), 350));
    check('(a) bound arithmetic: cap 10, speed 1, one step = 10',
      approx(sphGridDisplacementBound(1 / 60, 10, 1), 10));
    check('(a) bound arithmetic: cap 10, speed 2, two steps = 40',
      approx(sphGridDisplacementBound(2 / 60, 10, 2), 40));
    check('(a) effective cap: 0 / negative / NaN all resolve to the hard ceiling',
      sphGridEffectiveSpeedCap(0) === SPH_GRID_REUSE_HARD_SPEED_CEILING
      && sphGridEffectiveSpeedCap(-3) === SPH_GRID_REUSE_HARD_SPEED_CEILING
      && sphGridEffectiveSpeedCap(NaN) === SPH_GRID_REUSE_HARD_SPEED_CEILING);
    check('(a) effective cap: a finite cap above the ceiling clamps to it',
      sphGridEffectiveSpeedCap(999) === SPH_GRID_REUSE_HARD_SPEED_CEILING);

    const base = {
      planKey: 'p1', gridToken: { t: 1 }, dt: 1 / 60, maxSpeed: 0.9, posSpeed: 1,
      cellSize, sphRadius: 2, blocked: false,
    };
    const st = createSphGridReuseState();
    check('(a) cold state builds', decideSphGridReuse(st, base) === 'build');
    noteSphGridBuilt(st, base.planKey, base.gridToken);
    check('(a) bound 0.9 < skin/2 reuses', decideSphGridReuse(st, base) === 'reuse');
    noteSphGridReused(st, base.dt);
    check('(a) bound 1.8 >= skin/2 returns to build', decideSphGridReuse(st, base) === 'build');
    noteSphGridBuilt(st, base.planKey, base.gridToken);
    check('(a) blocked input builds', decideSphGridReuse(st, { ...base, blocked: true }) === 'build');
    check('(a) dt <= 0 builds', decideSphGridReuse(st, { ...base, dt: 0 }) === 'build');
    check('(a) plan change builds', decideSphGridReuse(st, { ...base, planKey: 'p2' }) === 'build');
    check('(a) grid-token change builds', decideSphGridReuse(st, { ...base, gridToken: { t: 2 } }) === 'build');
    invalidateSphGridReuse(st);
    check('(a) invalidated state builds', decideSphGridReuse(st, base) === 'build');
    check('(a) skin 0 (cellSize == h) always builds',
      decideSphGridReuse(createSphGridReuseState(), { ...base, cellSize: 2, sphRadius: 2 }) === 'build');

    // Step cap: a tiny cap keeps the bound small forever;
    // only SPH_GRID_REUSE_MAX_STEPS stops the reuse run.
    const st2 = createSphGridReuseState();
    const tiny = { ...base, maxSpeed: 0.01 };
    const seq = [];
    for (let s = 0; s < SPH_GRID_REUSE_MAX_STEPS + 3; s++) {
      const d = decideSphGridReuse(st2, tiny);
      seq.push(d);
      if (d === 'build') noteSphGridBuilt(st2, tiny.planKey, tiny.gridToken);
      else noteSphGridReused(st2, tiny.dt);
    }
    const expected = ['build', ...Array(SPH_GRID_REUSE_MAX_STEPS).fill('reuse'), 'build'];
    check('(a) step cap forces a build after SPH_GRID_REUSE_MAX_STEPS reuses',
      JSON.stringify(seq.slice(0, expected.length)) === JSON.stringify(expected),
      `seq=${seq.join(',')}`);
  }

  // ── (b) The product's current wiring inputs ──
  {
    const def = resolveSphGrid(40, 150, 65536);
    check('(b) default plan (sphRadius 40, bounce 150): cellSize == h, skin 0',
      def.cellSize === 40 && sphGridSkin(def.cellSize, 40) === 0,
      `cellSize=${def.cellSize}`);
    const st = createSphGridReuseState();
    const wiring = {
      planKey: 'def', gridToken: { t: 1 }, dt: 1 / 60, maxSpeed: 0, posSpeed: 1,
      cellSize: def.cellSize, sphRadius: 40, blocked: false,
    };
    let allBuild = decideSphGridReuse(st, wiring) === 'build';
    noteSphGridBuilt(st, wiring.planKey, wiring.gridToken);
    for (let s = 0; s < 10; s++) {
      if (decideSphGridReuse(st, wiring) !== 'build') allBuild = false;
      noteSphGridBuilt(st, wiring.planKey, wiring.gridToken);
    }
    check('(b) default-plan wiring inputs build on every step', allBuild);
    const wide = resolveSphGrid(2, 152, 12000);
    const st2 = createSphGridReuseState();
    const wideWiring = { ...wiring, planKey: 'wide', cellSize: wide.cellSize, sphRadius: 2 };
    let wideAllBuild = decideSphGridReuse(st2, wideWiring) === 'build';
    noteSphGridBuilt(st2, wideWiring.planKey, wideWiring.gridToken);
    for (let s = 0; s < 10; s++) {
      if (decideSphGridReuse(st2, wideWiring) !== 'build') wideAllBuild = false;
      noteSphGridBuilt(st2, wideWiring.planKey, wideWiring.gridToken);
    }
    check('(b) widened plan under the 350 ceiling still builds every step (one step at the ceiling exceeds any skin)',
      wideAllBuild);
  }

  // ── Replica of the product grid: plan from
  // resolveSphGrid, registration in index order with the
  // plan cap (the GPU build counts drops the same way),
  // and the velocity variant's 27-cell scan. ──
  function cellIndexOf(plan, p) {
    const cx = Math.min(plan.dimX - 1, Math.max(0, Math.floor((p.x - plan.gridMin) / plan.cellSize)));
    const cy = Math.min(plan.dimY - 1, Math.max(0, Math.floor((p.y - plan.gridMin) / plan.cellSize)));
    const cz = Math.min(plan.dimZ - 1, Math.max(0, Math.floor((p.z - plan.gridMin) / plan.cellSize)));
    return { cx, cy, cz, idx: (cy * plan.dimZ + cz) * plan.dimX + cx };
  }
  function buildGridReplica(plan, positions) {
    const counts = new Uint32Array(plan.cellCount);
    const slots = new Int32Array(plan.cellCount * plan.cap).fill(-1);
    let drops = 0;
    for (let i = 0; i < positions.length; i++) {
      const { idx } = cellIndexOf(plan, positions[i]);
      const slot = counts[idx]++;
      if (slot < plan.cap) slots[idx * plan.cap + slot] = i;
      else drops++;
    }
    return { counts, slots, drops };
  }
  function scanPairs(plan, grid, positions, h) {
    const h2 = h * h;
    const pairs = new Set();
    for (let i = 0; i < positions.length; i++) {
      const c = cellIndexOf(plan, positions[i]);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = c.cx + dx; const ny = c.cy + dy; const nz = c.cz + dz;
            if (nx < 0 || ny < 0 || nz < 0 || nx >= plan.dimX || ny >= plan.dimY || nz >= plan.dimZ) continue;
            const ci = (ny * plan.dimZ + nz) * plan.dimX + nx;
            const cnt = Math.min(grid.counts[ci], plan.cap);
            for (let s = 0; s < cnt; s++) {
              const j = grid.slots[ci * plan.cap + s];
              if (j === i) continue;
              const ddx = positions[i].x - positions[j].x;
              const ddy = positions[i].y - positions[j].y;
              const ddz = positions[i].z - positions[j].z;
              const r2 = ddx * ddx + ddy * ddy + ddz * ddz;
              if (r2 < h2 && r2 > 1e-9) {
                pairs.add(i < j ? i * positions.length + j : j * positions.length + i);
              }
            }
          }
        }
      }
    }
    return pairs;
  }
  function brutePairs(positions, h, seekers) {
    const h2 = h * h;
    const pairs = new Set();
    for (const i of seekers) {
      for (let j = 0; j < positions.length; j++) {
        if (j === i) continue;
        const ddx = positions[i].x - positions[j].x;
        const ddy = positions[i].y - positions[j].y;
        const ddz = positions[i].z - positions[j].z;
        const r2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (r2 < h2 && r2 > 1e-9) {
          pairs.add(i < j ? i * positions.length + j : j * positions.length + i);
        }
      }
    }
    return pairs;
  }

  // ── (c) Geometry drive ──
  {
    const H = 2;
    const plan = resolveSphGrid(H, 152, 12000);
    const skin = sphGridSkin(plan.cellSize, H);
    const R = 25;
    const rand = mulberry32(20261209);
    // Jittered lattice, not a uniform random ball: the
    // plan cap is 16 registrations per cell, and a random
    // ball's occupancy variance overflows it (measured:
    // 220 drops), which would confound the geometry with
    // the overflow effect section (d) isolates. The
    // lattice spacing (2.8 against the 4.04 cell) keeps
    // at most 2 lattice lines per axis inside a cell —
    // occupancy ~3, worst case ~8 — and the drive below
    // asserts every build stays drop-free, so a scene
    // regression is diagnosed as scene invalidity rather
    // than a geometry failure. (A first version of this
    // scene used spacing 2.0: up to 3 lines per axis —
    // 27 per cell — and as the lattice dissolved the
    // mid-drive builds began dropping registrations;
    // the pair set then diverged exactly as section (d)
    // predicts. That failure is what pinned the spacing.)
    const positions = [];
    const velocities = [];
    for (let gx = -R; gx <= R; gx += 2.8) {
      for (let gy = -R; gy <= R; gy += 2.8) {
        for (let gz = -R; gz <= R; gz += 2.8) {
          const x = gx + (rand() * 2 - 1) * 0.45;
          const y = gy + (rand() * 2 - 1) * 0.45;
          const z = gz + (rand() * 2 - 1) * 0.45;
          if (x * x + y * y + z * z > R * R) continue;
          positions.push({ x, y, z });
          const u = rand() * 2 - 1;
          const th = rand() * Math.PI * 2;
          const s = Math.sqrt(1 - u * u);
          const spd = 0.9 * (0.25 + 0.75 * rand());
          velocities.push({ x: s * Math.cos(th) * spd, y: s * Math.sin(th) * spd, z: u * spd });
        }
      }
    }
    const N = positions.length;
    const advance = () => {
      for (let i = 0; i < N; i++) {
        const p = positions[i];
        const v = velocities[i];
        p.x += v.x; p.y += v.y; p.z += v.z; // dt 1/60 x 60 x speed 1
        const d2 = p.x * p.x + p.y * p.y + p.z * p.z;
        if (d2 > R * R) {
          const d = Math.sqrt(d2);
          const nx = p.x / d; const ny = p.y / d; const nz = p.z / d;
          const vn = v.x * nx + v.y * ny + v.z * nz;
          v.x -= 2 * vn * nx; v.y -= 2 * vn * ny; v.z -= 2 * vn * nz;
          p.x = nx * (2 * R - d); p.y = ny * (2 * R - d); p.z = nz * (2 * R - d);
        }
      }
    };

    // Fresh grid == brute force (sampled seekers).
    {
      const grid0 = buildGridReplica(plan, positions);
      check('(c) replica build has no overflow drops in the drive scene', grid0.drops === 0, `drops=${grid0.drops}`);
      const viaGrid = scanPairs(plan, grid0, positions, H);
      const seekerSet = new Set();
      while (seekerSet.size < 300) seekerSet.add(Math.floor(rand() * N));
      const seekers = [...seekerSet];
      const brute = brutePairs(positions, H, seekers);
      let ok = true;
      for (const k of brute) if (!viaGrid.has(k)) ok = false;
      for (const k of viaGrid) {
        const i = Math.floor(k / N);
        const j = k % N;
        if ((seekerSet.has(i) || seekerSet.has(j)) && !brute.has(k)) ok = false;
      }
      check('(c) fresh grid pair set == brute force on sampled seekers', ok);
    }

    // Decision-driven run: proven cap 0.9 (the scene's
    // own velocity cap), threshold skin/2.
    const st = createSphGridReuseState();
    const token = { grid: 1 };
    let standing = null;
    let buildPos = null;
    let builds = 0;
    let reuses = 0;
    let totalMissed = 0;
    let totalExtra = 0;
    let totalPairs = 0;
    let maxBuildDrops = 0;
    const STEPS = 24;
    for (let s = 0; s < STEPS; s++) {
      const decision = decideSphGridReuse(st, {
        planKey: 'drive', gridToken: token, dt: 1 / 60, maxSpeed: 0.9, posSpeed: 1,
        cellSize: plan.cellSize, sphRadius: H, blocked: false,
      });
      if (decision === 'build') {
        standing = buildGridReplica(plan, positions);
        if (standing.drops > maxBuildDrops) maxBuildDrops = standing.drops;
        buildPos = positions.map((p) => ({ ...p }));
        noteSphGridBuilt(st, 'drive', token);
        builds++;
      } else {
        noteSphGridReused(st, 1 / 60);
        reuses++;
      }
      const freshPairs = scanPairs(plan, buildGridReplica(plan, positions), positions, H);
      const standingPairs = scanPairs(plan, standing, positions, H);
      for (const k of freshPairs) if (!standingPairs.has(k)) totalMissed++;
      for (const k of standingPairs) if (!freshPairs.has(k)) totalExtra++;
      totalPairs += freshPairs.size;
      // The invariant behind the decision: actual max
      // displacement since the build stays under skin.
      if (decision === 'reuse') {
        let maxDisp = 0;
        for (let i = 0; i < N; i++) {
          const dx = positions[i].x - buildPos[i].x;
          const dy = positions[i].y - buildPos[i].y;
          const dz = positions[i].z - buildPos[i].z;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d > maxDisp) maxDisp = d;
        }
        check(`(c) step ${s}: displacement since build (${maxDisp.toFixed(3)}) < skin (${skin.toFixed(3)}) on a reuse step`,
          maxDisp < skin);
      }
      advance();
    }
    check('(c) decision drive engaged reuse', reuses > 0, `reuses=${reuses}`);
    check('(c) every drive build stayed overflow-free (scene validity guard)',
      maxBuildDrops === 0, `maxBuildDrops=${maxBuildDrops}`);
    check('(c) pair set EXACTLY identical on every driven step',
      totalMissed === 0 && totalExtra === 0,
      `missed=${totalMissed} extra=${totalExtra} pairs=${totalPairs}`);
    console.log(`      sph drive: cellSize=${plan.cellSize.toFixed(3)} skin=${skin.toFixed(3)} builds=${builds} reuses=${reuses} pairs=${totalPairs}`);

    // Beyond the skin: force-keep a grid while particles
    // move at 3x the proven cap for 3 steps (displacement
    // up to 8.1 > skin). Misses must appear; extras must
    // not (a found candidate always passes the current
    // distance test).
    {
      const fast = positions.map((p) => ({ ...p }));
      const gridF = buildGridReplica(plan, fast);
      const velF = velocities.map((v) => ({ x: v.x * 3, y: v.y * 3, z: v.z * 3 }));
      for (let s = 0; s < 3; s++) {
        for (let i = 0; i < N; i++) { fast[i].x += velF[i].x; fast[i].y += velF[i].y; fast[i].z += velF[i].z; }
      }
      const freshPairs = scanPairs(plan, buildGridReplica(plan, fast), fast, H);
      const stalePairs = scanPairs(plan, gridF, fast, H);
      let missed = 0;
      let extra = 0;
      for (const k of freshPairs) if (!stalePairs.has(k)) missed++;
      for (const k of stalePairs) if (!freshPairs.has(k)) extra++;
      check('(c) beyond the skin, misses appear (the guarded boundary is real)', missed > 0,
        `missed=${missed} pairs=${freshPairs.size}`);
      check('(c) beyond the skin, extras still never appear', extra === 0, `extra=${extra}`);
      console.log(`      beyond-skin probe: missed=${missed} extra=${extra} pairs=${freshPairs.size}`);
    }
  }

  // ── (d) Overflow caveat ──
  {
    const H = 2;
    const plan = resolveSphGrid(H, 152, 1000); // cap 16
    check('(d) overflow scene plan cap is 16', plan.cap === 16, `cap=${plan.cap}`);
    const rand = mulberry32(555);
    const positions = [];
    // 200 particles packed inside one cell (a 0.05 ball
    // around (2,2,2), the interior of the cell spanning
    // [0, 4.04) on each axis) + 800 sparse particles
    // elsewhere.
    for (let i = 0; i < 200; i++) {
      positions.push({ x: 2 + (rand() - 0.5) * 0.05, y: 2 + (rand() - 0.5) * 0.05, z: 2 + (rand() - 0.5) * 0.05 });
    }
    for (let i = 0; i < 800; i++) {
      positions.push({ x: 20 + rand() * 60, y: (rand() - 0.5) * 40, z: (rand() - 0.5) * 40 });
    }
    const before = buildGridReplica(plan, positions);
    check('(d) packed cell overflows the cap at build', before.drops > 0, `drops=${before.drops}`);
    const stalePairs = scanPairs(plan, before, positions, H);
    // Membership churn at tiny displacement: 20 packed
    // particles leave the cell, 20 sparse ones enter it.
    for (let i = 0; i < 20; i++) { positions[i].x += 30; }
    for (let i = 200; i < 220; i++) { positions[i].x = 2 + (rand() - 0.5) * 0.05; positions[i].y = 2 + (rand() - 0.5) * 0.05; positions[i].z = 2 + (rand() - 0.5) * 0.05; }
    const freshPairs = scanPairs(plan, buildGridReplica(plan, positions), positions, H);
    let missed = 0;
    for (const k of freshPairs) if (!stalePairs.has(k)) missed++;
    check('(d) under overflow, a standing grid diverges from a fresh build even at tiny displacement',
      missed > 0, `missed=${missed}`);
    console.log(`      overflow probe: drops=${before.drops} missed=${missed} freshPairs=${freshPairs.size}`);
    // The wiring's answer to (d): overflow stands in the
    // blocked input, so the decision builds.
    const st = createSphGridReuseState();
    const inp = {
      planKey: 'ov', gridToken: { t: 1 }, dt: 1 / 60, maxSpeed: 0.9, posSpeed: 1,
      cellSize: plan.cellSize, sphRadius: H, blocked: true, // as the wiring passes when overflowDrops > 0
    };
    noteSphGridBuilt(st, inp.planKey, inp.gridToken);
    check('(d) with the overflow block set, the decision builds', decideSphGridReuse(st, inp) === 'build');
  }

  // ── (e) Wiring source pins ──
  {
    const src = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
    check('(e) pinned stock build call stays verbatim',
      src.includes('encodeSphGridBuild(sphGrid, enc, posIn, sphStatsCopyQueued)'));
    check('(e) pinned stock judge call stays verbatim',
      src.includes('encodeSphJudge(sphState, enc, sphGrid, posIn, sphJudgeCountersCopyQueued)'));
    check('(e) reuse decision is wired into the SPH block',
      src.includes('decideSphGridReuse(sphReuseState, {'));
    check('(e) DEM / MPM invalidation is wired',
      src.includes('if (demRan || mpmRan) invalidateSphGridReuseFor(state);'));
    check('(e) adaptive-off invalidation is wired',
      src.includes('invalidateSphGridReuseFor(state);\n  }\n\n  // Velocity pass'));
    check('(e) overflow block is wired',
      src.includes('sphGrid.statsCache.overflowDrops > 0'));
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
