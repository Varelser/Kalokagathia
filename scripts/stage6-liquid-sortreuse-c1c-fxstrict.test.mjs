// Candidate 30, C1C — the strict form of the §13
// correction (PERF30-C1C-FXSTRICT). C1B fed the sort
// reuse decision the static bound C' = min(C x S,
// fxCap floor) with the cap floor read as the smallest
// vel-cap max over the WHOLE rule list. Its own §13
// note flagged the gap: a vel-cap rule binds only the
// particles it MATCHES, so in a mixed scene (a particle
// matched by an amplifying vel-scale but not by the
// smallest vel-cap) the composed cap understates that
// particle's true cap, and an "upper bound" that can
// understate is not proven. The commander's ruling:
// tighten to the strict form — the bound is C x S
// alone, and a vel-cap is credited only where it
// provably binds EVERY particle.
//
// The provably-uniform form (lib/gpgpuParticleRulesLive
// .ts: liveRuleMatchesEveryParticle): target
// { type: 'all' } (targetGlsl / targetWgsl return the
// literal 1.0) AND condition '' — the grammar's
// always-true form, for which classifyLiveRules keeps
// conditionAst null (it compiles only a condition of
// positive trimmed length) and no classification
// fallback is reachable, so the rule classifies 'live'
// under every option set and the effects pass applies
// its cap to every particle whenever the pass stands.
//
//  (a) Strict bound arithmetic: the cap floor counts
//      only provably-uniform vel-cap rules — a
//      conditional, group-target or predicate-target
//      cap is never credited (even when smaller), a
//      whitespace-only condition IS the always-true
//      form and is credited, a disabled rule is not
//      counted; the composition falls back to C x S
//      alone when no uniform cap exists.
//  (b) The §13 scenes re-run through the shipped
//      decision (the walk is the recalibration walk
//      verbatim, as in the C1 / C1B suites): S = 8 in
//      the A4 form back inside the envelope, S = 2
//      with reuse still engaging (A6 form), a rule-free
//      list deciding exactly as the C1 form — plus the
//      MIXED scene the strict form exists for: an
//      amplifying scale on every particle and a
//      vel-cap that binds only a subset. The C1B
//      (loose) cap understates the scene's true cap and
//      the drive breaches the envelope; the strict cap
//      never understates it and the drive stays inside.
//  (c) Wiring pins (source): the C1B wiring is intact
//      (the passes still resolve the cap through the FX
//      standing + the static bound, the C1 gain wiring
//      is untouched, the reuse key's default is ON
//      (switched ON at the C1-WIRING integration))
//      and the strict crediting predicate is
//      what the bound function applies to vel-cap.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.s6sortreuse-c1c-bundle-${process.pid}.mjs`);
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
  const INF = Number.POSITIVE_INFINITY;
  // The C1B suites' rule shape (unconditional) plus the
  // target / condition variants the strict form sorts by.
  const rule = (id, action, enabled = true, target = { type: 'all' }, condition = '') => ({
    id, enabled, target, condition, action,
  });
  const rulesOf = (list) => resolveLiveParticleRules(JSON.stringify(list));
  const boundOf = (list) => liveRuleVelFxSpeedBound(rulesOf(list));

  // ── (a) strict bound arithmetic ─────────────────────
  {
    const b = boundOf([]);
    check('(a) rule-free list: identity bound (scale 1, cap +Infinity)',
      b.scaleBound === 1 && b.capFloor === INF, JSON.stringify(b));
    check('(a) identity bound composes to C itself',
      resolveSortReuseSpeedCap(0.25, b) === 0.25,
      `got ${resolveSortReuseSpeedCap(0.25, b)}`);
  }
  {
    const b = boundOf([
      rule('s2', { type: 'vel-scale', factor: 2 }),
      rule('s3', { type: 'vel-scale', factor: 3 }),
      rule('shrink', { type: 'vel-scale', factor: 0.5 }),
      rule('off', { type: 'vel-scale', factor: 8 }, false),
    ]);
    check('(a) amplifying factors multiply; sub-unity and disabled rules do not count',
      b.scaleBound === 6 && b.capFloor === INF, JSON.stringify(b));
  }
  {
    // Uniform caps: credited exactly as in C1B — every
    // C1B (a) expectation was written over unconditional
    // rules, so the strict form keeps them all.
    const b = boundOf([
      rule('c300', { type: 'vel-cap', max: 300 }),
      rule('c100', { type: 'vel-cap', max: 100 }),
      rule('s8', { type: 'vel-scale', factor: 8 }),
    ]);
    check('(a) uniform vel-cap rules: floor is the smallest max (as C1B)',
      b.scaleBound === 8 && b.capFloor === 100, JSON.stringify(b));
    check('(a) composition takes C x S when it is the smaller',
      resolveSortReuseSpeedCap(10, b) === 80,
      `got ${resolveSortReuseSpeedCap(10, b)}`);
    check('(a) composition takes the uniform cap floor when it is the smaller',
      resolveSortReuseSpeedCap(20, b) === 100,
      `got ${resolveSortReuseSpeedCap(20, b)}`);
    const cap = resolveSortReuseSpeedCap(350, { scaleBound: 8, capFloor: INF });
    check('(a) C = 350 with S = 8 resolves to 2800 (no re-clamp to the 350 ceiling)',
      cap === 2800, `got ${cap}`);
    check('(a) effectiveSpeedCap itself still clamps (stock form untouched)',
      effectiveSpeedCap(2800) === 350 && sortReuseRatio(1, 2800, 10) === sortReuseRatio(1, 350, 10));
  }
  {
    // The strict crediting: anything short of the
    // provably-uniform form is not credited, however
    // small its max.
    const cond = boundOf([rule('cc', { type: 'vel-cap', max: 100 }, true, { type: 'all' }, 'vel > 1')]);
    check('(a) conditional vel-cap is NOT credited',
      cond.scaleBound === 1 && cond.capFloor === INF, JSON.stringify(cond));
    const grp = boundOf([rule('cg', { type: 'vel-cap', max: 100 }, true, { type: 'group', id: 'g1' }, '')]);
    check('(a) group-target vel-cap is NOT credited',
      grp.capFloor === INF, JSON.stringify(grp));
    const pred = boundOf([rule('cp', { type: 'vel-cap', max: 100 }, true,
      { type: 'predicate', slot: 0, mode: 'above', low: 0.2, high: 0.8 }, '')]);
    check('(a) predicate-target vel-cap is NOT credited',
      pred.capFloor === INF, JSON.stringify(pred));
    const mixed = boundOf([
      rule('small-cond', { type: 'vel-cap', max: 50 }, true, { type: 'all' }, 'vel > 1'),
      rule('uniform', { type: 'vel-cap', max: 100 }),
    ]);
    check('(a) a smaller conditional cap does not lower the uniform floor',
      mixed.capFloor === 100, JSON.stringify(mixed));
    const ws = boundOf([rule('ws', { type: 'vel-cap', max: 100 }, true, { type: 'all' }, '   ')]);
    check('(a) whitespace-only condition is the always-true form and IS credited',
      ws.capFloor === 100, JSON.stringify(ws));
    const off = boundOf([rule('offcap', { type: 'vel-cap', max: 100 }, false)]);
    check('(a) disabled uniform vel-cap is not counted',
      off.capFloor === INF, JSON.stringify(off));
    const strictOnly = boundOf([
      rule('s8', { type: 'vel-scale', factor: 8 }),
      rule('cc', { type: 'vel-cap', max: 0.25 }, true, { type: 'all' }, 'vel > 1'),
    ]);
    check('(a) with only a conditional cap, the composed cap is C x S alone',
      resolveSortReuseSpeedCap(0.25, strictOnly) === 2,
      `bound=${JSON.stringify(strictOnly)} got ${resolveSortReuseSpeedCap(0.25, strictOnly)}`);
  }

  // ── Snapshot walk: verbatim copy of the recalibration
  // walk (as in the C1 / C1B suites). ──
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
  // the steady state. cappedFn(i) selects the particles
  // the cap binds (the mixed scene); without it the cap
  // binds every particle.
  function applyFxTransform(scene, S, fxCap, cappedFn = null) {
    for (let i = 0; i < N; i++) {
      const v = scene.velocities[i];
      const spd = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      if (!(spd > 0)) continue;
      const capHere = cappedFn === null || cappedFn(i) ? fxCap : Number.POSITIVE_INFINITY;
      const next = Math.min(spd * S, capHere);
      const k = next / spd;
      v.x *= k; v.y *= k; v.z *= k;
    }
  }
  function maxSpeedOf(scene) {
    let max = 0;
    for (let i = 0; i < N; i++) {
      const v = scene.velocities[i];
      const spd = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      if (spd > max) max = spd;
    }
    return max;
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

  // Pair-set drive through the shipped decision (the A4
  // form, as in C1B; velCapC overrides the scene cap for
  // the A6 form; fxCappedFn restricts the cap to a
  // subset for the mixed scene).
  function driveFx({ fxS = 1, fxCap = Number.POSITIVE_INFINITY, fxCappedFn = null, speedCap = undefined, velCapC = 0.25 }) {
    const grid = grainsCellGrid(150, 2, 10);
    const diameter = 10;
    const velCap = velCapC;
    const frames = 120;
    const scene = makeScene(4242, 60);
    setVelocities(scene, velCap, scene.rand);
    if (fxS !== 1 || Number.isFinite(fxCap)) applyFxTransform(scene, fxS, fxCap, fxCappedFn);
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

  // ── (b) scenes through the strict decision ────────
  {
    const control = driveFx({});
    check('(b) control (no FX, no correction) reproduces the A4 record',
      control.builds === 60 && control.reuses === 60 && control.totalPairs === 4204643
        && control.totalMissed === 3 && control.totalExtra === 0,
      JSON.stringify(control));

    const identityCap = resolveSortReuseSpeedCap(0.25, boundOf([]));
    const identity = driveFx({ speedCap: identityCap });
    check('(b) rule-free strict correction is the identity: decides exactly as the C1 form',
      identity.builds === control.builds && identity.reuses === control.reuses
        && identity.totalPairs === control.totalPairs && identity.totalMissed === control.totalMissed
        && identity.totalExtra === 0,
      `cap=${identityCap} ${JSON.stringify(identity)} vs ${JSON.stringify(control)}`);
  }
  {
    const cap = resolveSortReuseSpeedCap(0.25, boundOf([rule('s8', { type: 'vel-scale', factor: 8 })]));
    check('(b) S = 8 strict cap is C x S = 2 (no cap rules to credit)',
      cap === 2, `cap=${cap}`);
    const fixed = driveFx({ fxS: 8, speedCap: cap });
    check('(b) S = 8 strict: missed fraction inside the envelope (<= 9.4e-5)',
      fixed.builds === 120 && fixed.reuses === 0 && fixed.totalMissed === 0
        && fixed.rate <= ENVELOPE && fixed.totalExtra === 0,
      JSON.stringify(fixed));
  }
  {
    // The uniform cap is still credited under the
    // strict form: the rescue C1B measured (§13) is
    // reproduced unchanged.
    const cap = resolveSortReuseSpeedCap(0.25, boundOf([
      rule('s8', { type: 'vel-scale', factor: 8 }),
      rule('c', { type: 'vel-cap', max: 0.25 }),
    ]));
    check('(b) uniform vel-cap at C: the strict cap still resolves to C itself', cap === 0.25, `cap=${cap}`);
    const rescued = driveFx({ fxS: 8, fxCap: 0.25, speedCap: cap });
    check('(b) S = 8 with uniform vel-cap at C: inside the envelope (§13 / C1B measured 2 missed)',
      rescued.rate <= ENVELOPE && rescued.totalExtra === 0 && rescued.totalMissed === 2,
      JSON.stringify(rescued));
  }
  {
    const cap = resolveSortReuseSpeedCap(0.25, boundOf([rule('s2', { type: 'vel-scale', factor: 2 })]));
    const mild = driveFx({ fxS: 2, speedCap: cap });
    check('(b) S = 2 strict: inside the envelope, no invented pairs',
      mild.rate <= ENVELOPE && mild.totalExtra === 0,
      `cap=${cap} ${JSON.stringify(mild)}`);
    console.log(`      S=2 strict drive: builds=${mild.builds} reuses=${mild.reuses} pairs=${mild.totalPairs} missed=${mild.totalMissed} rate=${mild.rate.toExponential(3)}`);

    const capA6 = resolveSortReuseSpeedCap(0.1, boundOf([rule('s2', { type: 'vel-scale', factor: 2 })]));
    const engaged = driveFx({ fxS: 2, speedCap: capA6, velCapC: 0.1 });
    check('(b) A6 form, S = 2 strict: reuse still engages and stays inside the envelope',
      engaged.reuses === 60 && engaged.totalMissed === 2 && engaged.rate <= ENVELOPE && engaged.totalExtra === 0,
      `cap=${capA6} ${JSON.stringify(engaged)}`);
    console.log(`      A6 S=2 strict drive: builds=${engaged.builds} reuses=${engaged.reuses} pairs=${engaged.totalPairs} missed=${engaged.totalMissed} rate=${engaged.rate.toExponential(3)}`);
  }
  {
    // The mixed scene: the scale binds every particle;
    // the cap (max = C) binds only the even-indexed
    // half — the walk's stand-in for "the particles the
    // cap's condition happens to match".
    const mixedRules = [
      rule('s8', { type: 'vel-scale', factor: 8 }),
      rule('cc', { type: 'vel-cap', max: 0.25 }, true, { type: 'all' }, 'vel > 1'),
    ];
    const strictBound = boundOf(mixedRules);
    const strictCap = resolveSortReuseSpeedCap(0.25, strictBound);
    check('(b) mixed scene: the strict bound credits no cap floor (C x S alone)',
      strictBound.scaleBound === 8 && strictBound.capFloor === INF && strictCap === 2,
      `bound=${JSON.stringify(strictBound)} cap=${strictCap}`);
    // The C1B (loose) reading of the same list: the
    // smallest vel-cap max over ALL vel-cap rules.
    const looseCap = resolveSortReuseSpeedCap(0.25, { scaleBound: 8, capFloor: 0.25 });
    check('(b) mixed scene: the C1B loose cap would resolve to C itself',
      looseCap === 0.25, `cap=${looseCap}`);

    // The scene's true cap, measured on the transformed
    // velocities: the loose cap understates it, the
    // strict cap does not.
    const probe = makeScene(4242, 60);
    setVelocities(probe, 0.25, probe.rand);
    applyFxTransform(probe, 8, 0.25, (i) => i % 2 === 0);
    const trueMax = maxSpeedOf(probe);
    check('(b) mixed scene: true max speed exceeds the loose cap but not the strict cap',
      trueMax > looseCap && trueMax <= strictCap + 1e-9,
      `trueMax=${trueMax} loose=${looseCap} strict=${strictCap}`);
    console.log(`      mixed scene true max speed: ${trueMax.toFixed(4)} (loose cap ${looseCap}, strict cap ${strictCap})`);

    const loose = driveFx({ fxS: 8, fxCap: 0.25, fxCappedFn: (i) => i % 2 === 0, speedCap: looseCap });
    check('(b) mixed scene under the C1B loose cap: the envelope is breached',
      loose.rate > ENVELOPE && loose.totalMissed > 0 && loose.totalExtra === 0,
      JSON.stringify(loose));
    console.log(`      mixed loose drive: builds=${loose.builds} reuses=${loose.reuses} pairs=${loose.totalPairs} missed=${loose.totalMissed} rate=${loose.rate.toExponential(3)}`);

    const strict = driveFx({ fxS: 8, fxCap: 0.25, fxCappedFn: (i) => i % 2 === 0, speedCap: strictCap });
    check('(b) mixed scene under the strict cap: inside the envelope',
      strict.builds === 120 && strict.reuses === 0 && strict.totalMissed === 0
        && strict.rate <= ENVELOPE && strict.totalExtra === 0,
      JSON.stringify(strict));
  }

  // ── (c) wiring pins ─────────────────────────────────
  {
    const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
    const defaults = readFileSync(join(ROOT, 'lib', 'appStateDefaultGpgpu.ts'), 'utf8');
    const velFx = readFileSync(join(ROOT, 'lib', 'gpgpuRuleVelEffects.ts'), 'utf8');
    const live = readFileSync(join(ROOT, 'lib', 'gpgpuParticleRulesLive.ts'), 'utf8');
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
    check('(c) strict crediting: the bound applies the uniformity predicate to vel-cap',
      live.includes('function liveRuleMatchesEveryParticle')
        && live.includes('liveRuleMatchesEveryParticle(rule) && rule.action.max < capFloor'),
      'uniformity predicate not found in lib/gpgpuParticleRulesLive.ts');
    check('(c) reuse key default is ON (switched ON at the C1-WIRING integration per the commander decision; this unit does not change it)',
      defaults.includes('gpgpuLiquidSortReuseXFrame: true'),
      'key default changed');
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
