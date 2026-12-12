// FIX-R2-GS-RESEED (review 2, GS-5) — the firing guard's
// suppression judgment must not run until the first
// 40-step window has closed SINCE the guard last
// (re)started.
//
// Defect (pre-fix): the (re-)enable edge empties dRing,
// but the judgment gate was the ABSOLUTE step
// (step >= WINDOW) while the window mean divides by the
// non-null sample count only. After a mid-scene
// re-enable, an opportunity a few steps past the edge
// judged over cnt = 1..few samples and could suppress —
// breaking form F1's invariant "opportunities before
// the first closed window are never suppressed" (the
// mirror's flip3dGuardWindowMeans returns null while
// its step < window, and the mirror's step IS its
// accumulation age).
//
// Fix form: the state carries guardAge — stepped frames
// accumulated since the last (re-)start. The edge resets
// it with the ring, every accumulation push advances it,
// and the judgment gates on guardAge >= WINDOW. From a
// scene-start enable the age equals the step, so the
// original behaviour there is unchanged.
//
// The runner needs a live WebGL context, so this test
// pins the state factory + the source wiring, and
// mirrors the gate / mean arithmetic in JS over the
// discriminating scenarios.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const SRC = readFileSync(join(root, 'components/gpgpuFlip3dReseedPasses.ts'), 'utf8');

const count = (hay, needle) => hay.split(needle).length - 1;

const out = await build({
  entryPoints: [join(root, 'components/gpgpuFlip3dReseedPasses.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
const { createFlip3dReseedState, FLIP3D_RESEED_GUARD_WINDOW, FLIP3D_RESEED_GUARD_THETA_D } = mod;

// ── (i) state factory: the accumulation age exists and
// starts at 0, alongside the emptied ring ──
{
  const s = createFlip3dReseedState();
  assert.equal(s.guardAge, 0, 'fresh state: guardAge starts at 0');
  assert.equal(s.dRing.length, FLIP3D_RESEED_GUARD_WINDOW, 'ring length is the window');
  assert.ok(s.dRing.every((d) => d === null), 'fresh ring is empty');
  assert.equal(FLIP3D_RESEED_GUARD_WINDOW, 40, 'window constant unchanged');
}

// ── (ii) source wiring: edge reset, per-push advance,
// age gate, and the absolute-step gate GONE ──
{
  assert.equal(count(SRC, 'state.guardAge = 0;'), 1, 'the (re-)enable edge resets the age exactly once');
  assert.equal(count(SRC, 'state.guardAge += 1;'), 1, 'the accumulation push advances the age exactly once');
  assert.equal(
    count(SRC, 'if (guardEnabled && state.guardAge >= FLIP3D_RESEED_GUARD_WINDOW) {'),
    1,
    'the judgment gates on the accumulation age',
  );
  assert.equal(
    count(SRC, 'step >= FLIP3D_RESEED_GUARD_WINDOW'),
    0,
    'the absolute-step judgment gate is gone',
  );
  // The reset rides the same edge block as the ring emptying.
  const edge = SRC.indexOf('state.dRing.fill(null);');
  const reset = SRC.indexOf('state.guardAge = 0;');
  assert.ok(edge >= 0 && reset > edge && reset - edge < 40, 'age reset sits in the edge block, right after the ring emptying');
}

// ── (iii) JS mirror of the gate + window mean over the
// discriminating scenarios. legacyGate: step >= W.
// newGate: age >= W. The mean divides by the non-null
// count (the product's and the mirror's D rule). ──
const W = FLIP3D_RESEED_GUARD_WINDOW;
const THETA = FLIP3D_RESEED_GUARD_THETA_D;
const windowMean = (ring, step) => {
  let sum = 0; let cnt = 0;
  for (let t = step - W + 1; t <= step; t++) {
    const d = ring[t % W];
    if (d !== null && d !== undefined) { sum += d; cnt += 1; }
  }
  return cnt > 0 ? sum / cnt : null;
};
// Simulate the runner's accumulation: an edge at step E
// (ring emptied, age 0), then one push per stepped frame;
// the push at the edge step itself writes that step's D
// (null there — hasPrev was just cleared), then defined
// values afterwards.
const simulate = (edgeStep, dValue, uptoStep) => {
  const ring = new Array(W).fill(null);
  let age = 0;
  const rows = [];
  for (let s = edgeStep; s <= uptoStep; s++) {
    ring[s % W] = s === edgeStep ? null : dValue;
    age += 1;
    rows.push({ step: s, age, legacyJudges: s >= W, newJudges: age >= W, mean: windowMean(ring, s) });
  }
  return rows;
};
{
  // Scene-start enable (edge at step 1): the two gates
  // agree everywhere — behaviour there is unchanged.
  const rows = simulate(1, 0.0001, 45);
  for (const r of rows) assert.equal(r.newJudges, r.legacyJudges, `scene-start: gates agree at step ${r.step}`);
  assert.equal(rows.find((r) => r.newJudges).step, 40, 'scene-start: first judgment at step 40, as before');

  // Mid-scene re-enable at step 1000 with a still-like D:
  // the LEGACY gate judges from the first opportunity
  // past the edge over a handful of samples and the mean
  // (over cnt only) reads below theta — a suppression
  // the invariant forbids. The NEW gate withholds
  // judgment until the age reaches the window.
  const rows2 = simulate(1000, 0.0001, 1045);
  assert.equal(rows2[0].legacyJudges, true, 'legacy gate is open immediately after the edge (step is absolute)');
  const firstLegacy = rows2.find((r) => r.legacyJudges && r.mean !== null);
  assert.equal(firstLegacy.step, 1001, 'legacy gate first judges one step after the edge');
  assert.equal(firstLegacy.age, 2, '...with only 2 pushes accumulated (the edge null + 1 sample, cnt = 1)');
  assert.ok(firstLegacy.mean < THETA, 'legacy mean over cnt = 1 reads still — the forbidden early suppression');
  const firstNew = rows2.find((r) => r.newJudges);
  assert.equal(firstNew.step, 1039, 'new gate: first judgment a full window after the edge (edge push + 39)');
  assert.equal(firstNew.age, 40, 'new gate opens exactly when the accumulated window closes');
  for (const r of rows2.slice(0, 39)) assert.equal(r.newJudges, false, `new gate silent at age ${r.age}`);

  // An active D after re-enable: once the window closes
  // the judgment runs and does NOT suppress (mean above
  // theta) — the fix withholds judgment, not firing.
  const rows3 = simulate(2000, 0.01, 2039);
  const j = rows3.find((r) => r.newJudges);
  assert.ok(j && j.mean > THETA, 'after the window closes, an active mean judges and passes');
}

console.log('flip3d-reseed-guard-window-restart.test: ALL PASS');
