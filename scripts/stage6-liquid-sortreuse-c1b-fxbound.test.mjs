// Candidate 30, C1B — the §13 correction: the static
// velocity-effects bound fed into the sort reuse decision
// (PERF30-C1B-FXBOUND). The §13 field check
// (PERF30_C1_SECTION13_CHECK_20261209) established that
// the rule velocity-effects block writes |vel| after the
// clamps the reuse bound's cap premise rests on, with the
// steady-state effective cap C' = min(C x S, fxCap) for
// the matched rules' aggregate. The commander's decision
// (option b): restore the premise by handing the decision
// the static bound of that aggregate over the live rule
// list — S bounded by the product of the amplifying
// vel-scale factors, fxCap floored by the smallest
// vel-cap max (lib/gpgpuParticleRulesLive.ts:
// liveRuleVelFxSpeedBound; resolved per config by
// lib/gpgpuRuleVelEffects.ts: resolveRuleVelEffectsSpeedBound).
//
//  (a) Bound arithmetic and composition: the static
//      bound over parsed rule lists (identity for a
//      rule-free list, amplifying factors multiply,
//      sub-unity factors and disabled rules do not
//      count, the cap floor is the smallest vel-cap
//      max); resolveSortReuseSpeedCap's composition,
//      including the clamp bypass (C = 350 with S = 8
//      resolves to 2800, NOT re-clamped to 350 — the
//      reason the correction enters as speedCap, not
//      maxSpeed); the decision's use of speedCap, its
//      NaN fallback, and its exact equivalence with the
//      stock maxSpeed form when speedCap equals
//      effectiveSpeedCap(maxSpeed).
//  (b) The §13 scenes through the shipped decision: the
//      walk is the recalibration walk verbatim (as in
//      the C1 suite) with the §13 steady-state FX
//      transform min(spd x S, fxCap) applied to the
//      velocities. The uncorrected S = 8 A4 scene
//      reproduces the §13 breach (a sensitivity control);
//      the corrected decision returns the missed
//      fraction inside the design envelope (<= 9.4e-5);
//      the vel-cap rescue scene and the S = 2 scene
//      stay inside; a rule-free list's correction is the
//      identity, deciding EXACTLY as the C1 form.
//  (c) Wiring pins (source): the passes hand the
//      decision the speedCap resolved through
//      ruleVelEffectsActive + resolveRuleVelEffectsSpeedBound,
//      the C1 gain wiring is intact, the resolver is
//      memoised on the rule text, and the reuse key's
//      default is still false (this unit does NOT switch
//      the default on).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.s6sortreuse-c1b-bundle-${process.pid}.mjs`);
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
      export { createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused, effectiveSpeedCap, resolveSortReuseSpeedCap, sortReuseRatio } from './lib/gpgpuSortReuse.ts';
      export { liveRuleVelFxSpeedBound, resolveLiveParticleRules } from './lib/gpgpuParticleRulesLive.ts';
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
    effectiveSpeedCap, resolveSortReuseSpeedCap, sortReuseRatio,
    liveRuleVelFxSpeedBound, resolveLiveParticleRules,
    grainsCellGrid, grainsCellCoords, grainsCellKey,
  } = m;

  const ENVELOPE = 9.4e-5;
  const rule = (id, action, enabled = true) => ({
    id, enabled, target: { type: 'all' }, condition: '', action,
  });
  const rulesOf = (list) => resolveLiveParticleRules(JSON.stringify(list));
  const boundOf = (list) => liveRuleVelFxSpeedBound(rulesOf(list));

  // ── (a) bound arithmetic and composition ────────────
  {
    const b = boundOf([]);
    check('(a) rule-free list: identity bound (scale 1, cap +Infinity)',
      b.scaleBound === 1 && b.capFloor === Number.POSITIVE_INFINITY, JSON.stringify(b));
    check('(a) identity bound composes to C itself',
      resolveSortReuseSpeedCap(0.25, b) === 0.25,
      `got ${resolveSortReuseSpeedCap(0.25, b)}`);
    check('(a) no bound at all composes to effectiveSpeedCap',
      resolveSortReuseSpeedCap(0, null) === 350 && resolveSortReuseSpeedCap(10, undefined) === 10);
  }
  {
    const b = boundOf([rule('s8', { type: 'vel-scale', factor: 8 })]);
    check('(a) one amplifying vel-scale: scaleBound is its factor',
      b.scaleBound === 8 && b.capFloor === Number.POSITIVE_INFINITY, JSON.stringify(b));
    const b2 = boundOf([
      rule('s2', { type: 'vel-scale', factor: 2 }),
      rule('s3', { type: 'vel-scale', factor: 3 }),
      rule('shrink', { type: 'vel-scale', factor: 0.5 }),
      rule('off', { type: 'vel-scale', factor: 8 }, false),
    ]);
    check('(a) amplifying factors multiply; sub-unity and disabled rules do not count',
      b2.scaleBound === 6, `scaleBound=${b2.scaleBound}`);
    const b3 = boundOf([
      rule('c300', { type: 'vel-cap', max: 300 }),
      rule('c100', { type: 'vel-cap', max: 100 }),
      rule('s8', { type: 'vel-scale', factor: 8 }),
    ]);
    check('(a) cap floor is the smallest vel-cap max',
      b3.scaleBound === 8 && b3.capFloor === 100, JSON.stringify(b3));
    check('(a) composition takes C x S when it is the smaller',
      resolveSortReuseSpeedCap(10, b3) === 80,
      `got ${resolveSortReuseSpeedCap(10, b3)}`);
    check('(a) composition takes the cap floor when it is the smaller',
      resolveSortReuseSpeedCap(20, b3) === 100,
      `got ${resolveSortReuseSpeedCap(20, b3)}`);
  }
  {
    // The clamp bypass — the design point of speedCap:
    // C at the hard ceiling with S = 8 must resolve to
    // 2800; routed through effectiveSpeedCap it would
    // collapse back to 350 and the correction would
    // vanish exactly where it matters.
    const cap = resolveSortReuseSpeedCap(350, { scaleBound: 8, capFloor: Number.POSITIVE_INFINITY });
    check('(a) C = 350 with S = 8 resolves to 2800 (no re-clamp to the 350 ceiling)',
      cap === 2800, `got ${cap}`);
    check('(a) effectiveSpeedCap itself still clamps (stock form untouched)',
      effectiveSpeedCap(2800) === 350 && sortReuseRatio(1, 2800, 10) === sortReuseRatio(1, 350, 10));
  }
  {
    // Decision level: the same fresh sort reuses under
    // the stock cap and builds under the corrected cap.
    const mk = () => {
      const st = createSortReuseState();
      const POOL = {};
      noteSortBuilt(st, { tex: 1 }, 'g', 64, POOL);
      return { st, POOL };
    };
    const base = { enabled: true, gridSig: 'g', texSize: 64, dt: 1 / 60, maxSpeed: 0.25, cellSize: 10, advanceGain: 60 };
    const a = mk();
    check('(a) stock cap: decision reuses',
      decideSortReuse(a.st, { ...base, posToken: a.POOL }) === 'reuse');
    const b = mk();
    check('(a) corrected cap (S = 8): decision builds',
      decideSortReuse(b.st, { ...base, posToken: b.POOL, speedCap: 2 }) === 'build');
    const c = mk();
    check('(a) NaN speedCap falls back to the stock resolution',
      decideSortReuse(c.st, { ...base, posToken: c.POOL, speedCap: NaN }) === 'reuse');
  }
  {
    // Equivalence: speedCap === effectiveSpeedCap(maxSpeed)
    // must decide and age exactly like the stock form,
    // over a randomised gain sequence.
    const rand = mulberry32(20261209);
    const gains = [1, 60, 30, 300, 6, 1, 120];
    const stStock = createSortReuseState();
    const stCap = createSortReuseState();
    const POOL = {};
    noteSortBuilt(stStock, { tex: 1 }, 'g', 64, POOL);
    noteSortBuilt(stCap, { tex: 1 }, 'g', 64, POOL);
    let same = true;
    for (let f = 0; f < 300; f++) {
      const g = gains[Math.floor(rand() * gains.length)];
      const dt = (0.5 + rand()) / 60;
      const cap = 0.1 + rand() * 9.9;
      const cell = 5 + rand() * 95;
      const baseIn = { enabled: true, gridSig: 'g', texSize: 64, posToken: POOL, maxSpeed: cap, cellSize: cell, advanceGain: g, dt };
      const dStock = decideSortReuse(stStock, baseIn);
      const dCap = decideSortReuse(stCap, { ...baseIn, speedCap: effectiveSpeedCap(cap) });
      if (dStock !== dCap) { same = false; break; }
      if (dStock === 'reuse') { noteSortReused(stStock, dt, g); noteSortReused(stCap, dt, g); }
      else { noteSortBuilt(stStock, { tex: 1 }, 'g', 64, POOL); noteSortBuilt(stCap, { tex: 1 }, 'g', 64, POOL); }
      if (stStock.ageSec !== stCap.ageSec || stStock.frames !== stCap.frames) { same = false; break; }
    }
    check('(a) speedCap == effectiveSpeedCap(maxSpeed) decides exactly as stock', same);
  }

  // ── Snapshot walk: verbatim copy of the recalibration
  // walk (as in the C1 suite). ──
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
  // The §13 steady-state FX transform: every frame the
  // velocity pass re-clamps to C and then applies the
  // aggregate, so the standing speed of a matched
  // particle is min(spd x S, fxCap). Bounces preserve
  // speed, so applying the transform once at setup is
  // the steady state.
  function applyFxTransform(scene, S, fxCap) {
    for (let i = 0; i < N; i++) {
      const v = scene.velocities[i];
      const spd = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      if (!(spd > 0)) continue;
      const next = Math.min(spd * S, fxCap);
      const k = next / spd;
      v.x *= k; v.y *= k; v.z *= k;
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

  // Pair-set drive through the shipped decision. The A4
  // form (tight cell, cap 0.25, main-pass convention:
  // motion and judge gain 60 at speed 1) with an optional
  // FX transform on the velocities and an optional
  // speedCap on the decision input. velCapC overrides
  // the scene cap (the A6 form: cap 0.1, same cell).
  function driveFx({ fxS = 1, fxCap = Number.POSITIVE_INFINITY, speedCap = undefined, velCapC = 0.25 }) {
    const grid = grainsCellGrid(150, 2, 10);
    const diameter = 10;
    const velCap = velCapC;
    const frames = 120;
    const scene = makeScene(4242, 60);
    setVelocities(scene, velCap, scene.rand);
    if (fxS !== 1 || Number.isFinite(fxCap)) applyFxTransform(scene, fxS, fxCap);
    const state = createSortReuseState();
    const POOL = { pool: 1 };
    const gridSig = [grid.origin, grid.cellSize, grid.dimX, grid.dimY, grid.dimZ].join('|');
    const dt = 1 / 60;
    let snapshot = null;
    let builds = 0;
    let reuses = 0;
    let totalPairs = 0;
    let totalMissed = 0;
    let totalExtra = 0;
    for (let f = 0; f < frames; f++) {
      const decision = decideSortReuse(state, {
        enabled: true, gridSig, texSize: TEX, posToken: POOL,
        dt, maxSpeed: velCap, cellSize: grid.cellSize, advanceGain: 60, speedCap,
      });
      if (decision === 'build' || snapshot === null) {
        snapshot = buildSnapshot(scene.positions, grid);
        noteSortBuilt(state, { tex: 1 }, gridSig, TEX, POOL);
        builds++;
      } else {
        noteSortReused(state, dt, 60);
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
      advance(scene, dt, 60);
    }
    const rate = totalPairs > 0 ? totalMissed / totalPairs : 0;
    return { builds, reuses, totalPairs, totalMissed, totalExtra, rate };
  }

  // ── (b) §13 scenes through the corrected decision ──
  {
    const control = driveFx({});
    check('(b) control (no FX, no correction) reproduces the A4 record',
      control.builds === 60 && control.reuses === 60 && control.totalPairs === 4204643
        && control.totalMissed === 3 && control.totalExtra === 0,
      JSON.stringify(control));

    const identityCap = resolveSortReuseSpeedCap(0.25, boundOf([]));
    const identity = driveFx({ speedCap: identityCap });
    check('(b) rule-free correction is the identity: decides exactly as the C1 form',
      identity.builds === control.builds && identity.reuses === control.reuses
        && identity.totalPairs === control.totalPairs && identity.totalMissed === control.totalMissed
        && identity.totalExtra === 0,
      `cap=${identityCap} ${JSON.stringify(identity)} vs ${JSON.stringify(control)}`);
  }
  {
    // Sensitivity control: the §13 breach, uncorrected.
    const breach = driveFx({ fxS: 8 });
    check('(b) sensitivity: S = 8 uncorrected reproduces the §13 breach (2.4e-4)',
      breach.builds === 60 && breach.reuses === 60 && breach.totalPairs === 4270668
        && breach.totalMissed === 1045 && breach.totalExtra === 0 && breach.rate > ENVELOPE,
      JSON.stringify(breach));

    const cap = resolveSortReuseSpeedCap(0.25, boundOf([rule('s8', { type: 'vel-scale', factor: 8 })]));
    const fixed = driveFx({ fxS: 8, speedCap: cap });
    check('(b) S = 8 corrected: missed fraction back inside the envelope (<= 9.4e-5)',
      fixed.rate <= ENVELOPE && fixed.totalExtra === 0,
      `cap=${cap} ${JSON.stringify(fixed)}`);
    console.log(`      S=8 corrected drive: builds=${fixed.builds} reuses=${fixed.reuses} pairs=${fixed.totalPairs} missed=${fixed.totalMissed} rate=${fixed.rate.toExponential(3)}`);
  }
  {
    // The vel-cap rescue: the same particle set is
    // capped at C, so C' resolves to C itself.
    const cap = resolveSortReuseSpeedCap(0.25, boundOf([
      rule('s8', { type: 'vel-scale', factor: 8 }),
      rule('c', { type: 'vel-cap', max: 0.25 }),
    ]));
    check('(b) vel-cap at C: the corrected cap resolves to C itself', cap === 0.25, `cap=${cap}`);
    const rescued = driveFx({ fxS: 8, fxCap: 0.25, speedCap: cap });
    check('(b) S = 8 with vel-cap at C: inside the envelope (§13 measured 2 missed)',
      rescued.rate <= ENVELOPE && rescued.totalExtra === 0 && rescued.totalMissed === 2,
      JSON.stringify(rescued));
  }
  {
    const cap = resolveSortReuseSpeedCap(0.25, boundOf([rule('s2', { type: 'vel-scale', factor: 2 })]));
    const mild = driveFx({ fxS: 2, speedCap: cap });
    check('(b) S = 2 corrected: inside the envelope, no invented pairs',
      mild.rate <= ENVELOPE && mild.totalExtra === 0,
      `cap=${cap} ${JSON.stringify(mild)}`);
    console.log(`      S=2 corrected drive: builds=${mild.builds} reuses=${mild.reuses} pairs=${mild.totalPairs} missed=${mild.totalMissed} rate=${mild.rate.toExponential(3)}`);
  }
  {
    // The A6 form (cap 0.1, same tight cell): the bound
    // has headroom, so under the S = 2 correction reuse
    // still ENGAGES — the correction shortens the reuse
    // window instead of closing it — and the missed
    // fraction stays inside the envelope.
    const cap = resolveSortReuseSpeedCap(0.1, boundOf([rule('s2', { type: 'vel-scale', factor: 2 })]));
    const engaged = driveFx({ fxS: 2, speedCap: cap, velCapC: 0.1 });
    check('(b) A6 form, S = 2 corrected: reuse still engages and stays inside the envelope',
      engaged.reuses > 0 && engaged.rate <= ENVELOPE && engaged.totalExtra === 0,
      `cap=${cap} ${JSON.stringify(engaged)}`);
    console.log(`      A6 S=2 corrected drive: builds=${engaged.builds} reuses=${engaged.reuses} pairs=${engaged.totalPairs} missed=${engaged.totalMissed} rate=${engaged.rate.toExponential(3)}`);
  }

  // ── (c) wiring pins ─────────────────────────────────
  {
    const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
    const defaults = readFileSync(join(ROOT, 'lib', 'appStateDefaultGpgpu.ts'), 'utf8');
    const velFx = readFileSync(join(ROOT, 'lib', 'gpgpuRuleVelEffects.ts'), 'utf8');
    const decisionAt = passes.indexOf('decideSortReuse(sortReuseState, {');
    const decisionBlock = decisionAt >= 0 ? passes.slice(decisionAt, decisionAt + 700) : '';
    check('(c) wiring hands the decision the resolved speedCap',
      decisionBlock.includes('speedCap: sortReuseSpeedCap'),
      'speedCap not found in the decideSortReuse call');
    check('(c) wiring resolves the cap through the FX standing + static bound',
      passes.includes('resolveSortReuseSpeedCap(config.gpgpuMaxSpeed || 0, resolveRuleVelEffectsSpeedBound(config))')
        && passes.includes('ruleVelEffectsActive(config)'),
      'cap resolution line not found');
    check('(c) wiring imports the resolvers',
      passes.includes("resolveSortReuseSpeedCap, type SortReuseState } from '../lib/gpgpuSortReuse'")
        && passes.includes("resolveRuleVelEffectsSpeedBound, ruleVelEffectsActive } from '../lib/gpgpuRuleVelEffects'"),
      'import lines not found');
    check('(c) C1 gain wiring intact',
      decisionBlock.includes('advanceGain: sortReuseAdvanceGain')
        && passes.includes('noteSortReused(sortReuseState, dt, sortReuseAdvanceGain)'),
      'C1 gain wiring changed');
    check('(c) bound resolver is memoised on the rule text',
      velFx.includes('export function resolveRuleVelEffectsSpeedBound')
        && velFx.includes('speedBoundCache.text === text'),
      'resolver / memo not found in lib/gpgpuRuleVelEffects.ts');
    check('(c) reuse key default is ON (switched ON at the C1-WIRING integration per the commander decision; this unit does not change it)',
      defaults.includes('gpgpuLiquidSortReuseXFrame: true'),
      'key default changed');
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
