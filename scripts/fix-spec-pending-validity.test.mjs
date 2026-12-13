// FIX-SPEC-PENDING-VALIDITY dedicated test (#238).
//
// The unit closes F2 condition 3 of the CAND43 speculation
// design review: the collation record carried dt but not the
// t the step consumed, so when the scene clock was moved by
// something other than the frame's dt between issuance and
// collation (the checkpoint bridge setSimTimeSec), the
// collation still hit and promoted a result computed for a
// different t. The record now carries t, the predictor
// advances t by dt only, and the collation compares t under
// the same readSet.time gate (mismatch label 't', distinct
// from 'dt').
//
// This test bundles lib/gpgpuSpeculation.ts with esbuild
// (the cand43-spec-core pattern) and pins:
//   1. the F2-condition-3 reproduction table — dt equal,
//      t jumped -> miss with 't' and without 'dt'; t equal
//      -> hit; t invisible when the fragment does not read
//      uTime; dt differing alone -> 'dt' without 't';
//   2. the prediction of t — predictNextSpecRecord advances
//      t by the current dt and holds every other field;
//   3. the promotion-exception range (commander's condition:
//      the ON->OFF promotion is bounded to the single frame
//      right after switch-off) — (a) the t table: issuance
//      at frame N and collation at frame N+1 agree on t only
//      when the clock advanced by exactly dt and nothing
//      else moved it; a later frame or a clock jump misses
//      with 't'; (b) the source pins on the consumption
//      wiring that bounds the exception (see section 5);
//   4. the wiring's t supply (frameRecord and both collation
//      `actual` literals carry t: timeRef.current);
//   5. the consumption-wiring source pins — a pending entry
//      is nulled before consumption at the evaluation point
//      (both stage-1 branches), the dyn pending is
//      explicitly discarded when the step does not run, a
//      pass mismatch discards; the negative pins — the
//      collation side gained NO opt-in key check (the main
//      form of the exception), no frame stamp was introduced
//      (no `frame` on the pending entries, no
//      specPendingIsFresh anywhere), and recordChanged did
//      not gain t (a per-frame-changing quantity would keep
//      the input-quiet counter from ever accumulating).
//
// Run from the project root:
//   node scripts/fix-spec-pending-validity.test.mjs

import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; console.log(`FAIL ${name}`); }
}
function eq(name, actual, expected) {
  check(`${name} (got ${actual}, want ${expected})`, actual === expected);
}

const outDir = mkdtempSync(join(tmpdir(), 'fix-spec-pending-test-'));
const outfile = join(outDir, 'gpgpuSpeculation.mjs');
buildSync({
  entryPoints: ['lib/gpgpuSpeculation.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
});
const spec = await import(pathToFileURL(outfile).href);
const { collateSpeculation, predictNextSpecRecord, specTimeForPrediction } = spec;

const bakeA = { id: 'bakeA' };
const posA = { id: 'posA' };
const timeRead = { time: true, src2: false, pos: false, vel: false, ageDenom: false, radiusDenom: false, den: false, agg: false };
const noTimeRead = { ...timeRead, time: false };

// --- 1. F2 condition 3: the reproduction table ---------------
// Issuance at frame N: the frame's step consumed t = T with
// dt = 0.05 (the low-fps clamp value the review used), so
// the predicted record for frame N+1 carries t = T + 0.05.
const T = 10;
const frameN = { dt: 0.05, t: T, bake: bakeA, src2: null, posTex: posA, velTex: posA, ageDenom: 10, radiusDenom: 2 };
const predicted = predictNextSpecRecord(frameN);
{
  // The bridge moved the clock between issuance and
  // collation: dt still agrees, t does not.
  const jumped = { ...frameN, dt: 0.05, t: T + 0.05 + 0.5 };
  const c = collateSpeculation(predicted, jumped, timeRead);
  check('clock jump misses', c.hit === false);
  check("clock jump reports 't'", c.mismatches.includes('t'));
  check("clock jump does not report 'dt'", !c.mismatches.includes('dt'));
}
{
  // No jump: the clock advanced by exactly dt.
  const exact = { ...frameN, dt: 0.05, t: T + 0.05 };
  check('exact advance hits', collateSpeculation(predicted, exact, timeRead).hit === true);
}
{
  // A fragment that does not read uTime never sees t.
  const jumped = { ...frameN, dt: 0.05, t: T + 0.05 + 0.5 };
  check('t is invisible when uTime is not read', collateSpeculation(predicted, jumped, noTimeRead).hit === true);
}
{
  // dt alone differing keeps its own label, without 't'.
  const dtOnly = { ...frameN, dt: 1 / 60, t: T + 0.05 };
  const c = collateSpeculation(predicted, dtOnly, timeRead);
  check('dt change misses', c.hit === false);
  check("dt change reports 'dt'", c.mismatches.includes('dt'));
  check("dt change does not report 't'", !c.mismatches.includes('t'));
}

// --- 2. Prediction of t ---------------------------------------
eq('predicted t advances by dt', predicted.t, specTimeForPrediction(T, 0.05));
eq('predicted t is current.t + current.dt', predicted.t, T + 0.05);
check('prediction holds dt', predicted.dt === frameN.dt);
check('prediction holds bake identity', predicted.bake === bakeA);
check('prediction holds posTex identity', predicted.posTex === posA);
check('prediction holds ageDenom', predicted.ageDenom === frameN.ageDenom);
check('prediction holds radiusDenom', predicted.radiusDenom === frameN.radiusDenom);
check('prediction holds src2', predicted.src2 === frameN.src2);

// --- 3. Promotion-exception range, part (a): the t table -------
// The pending entry issued on the last ON frame is collated
// at the next frame's evaluation point. Its predicted t
// agrees with the actual t only for that immediate frame
// under an unmoved clock:
{
  // Immediate frame, clock advanced by dt only -> hit
  // (the bounded exception itself).
  const immediate = { ...frameN, dt: 0.05, t: T + 0.05 };
  check('immediate frame still hits (the bounded exception)', collateSpeculation(predicted, immediate, timeRead).hit === true);
  // One frame later the same pending could no longer hit:
  // the actual t has advanced by another dt while the
  // predicted t stands still.
  const later = { ...frameN, dt: 0.05, t: T + 0.1 };
  const c = collateSpeculation(predicted, later, timeRead);
  check('a later frame cannot hit', c.hit === false && c.mismatches.includes('t'));
  // A sub-dt clock move (pause + bridge) also breaks it.
  const nudged = { ...frameN, dt: 0.05, t: T + 0.05 + 1e-9 };
  check('any clock move beyond dt breaks the hit', collateSpeculation(predicted, nudged, timeRead).hit === false);
}

// --- 4/5. Source pins ------------------------------------------
const read = (p) => readFileSync(p, 'utf8');
const sceneSrc = read('components/sceneGpgpuSystem.tsx');
const libSrc = read('lib/gpgpuSpeculation.ts');

// t supply: frameRecord + both collation `actual` literals.
eq('t: timeRef.current is supplied at exactly 3 record sites',
  sceneSrc.split('t: timeRef.current').length - 1, 3);
check('frameRecord carries t', sceneSrc.includes('const frameRecord: SpecInputRecord = {\n        dt,\n        t: timeRef.current,'));
eq('both collation actuals carry t',
  sceneSrc.split('const actual: SpecInputRecord = {\n                dt,\n                t: timeRef.current,').length - 1, 2);

// Consumption wiring (the wiring that bounds the exception):
// a pending entry is read out and nulled BEFORE collation,
// in both stage-1 branches.
check('feedback pending is nulled before consumption', sceneSrc.includes(
  'const specPending = specPendingFeedbackRef.current;\n          if (specPending) {\n            specPendingFeedbackRef.current = null;'));
check('dyn pending is nulled before consumption', sceneSrc.includes(
  'const specPending = specPendingDynRef.current;\n          if (specPending) {\n            specPendingDynRef.current = null;'));
// The dyn pending is explicitly discarded when the step
// does not run (the hold branch).
check('dyn pending is discarded when the step is held', sceneSrc.includes(
  '} else if (specPendingDynRef.current) {')
  && sceneSrc.includes('specPendingDynRef.current.pass.discardSpeculative();'));
// A pass mismatch discards (counted as a discard, both branches).
check('pass mismatch discards in both branches',
  (sceneSrc.split('getSpecPremiseMonitor().observeDiscard();').length - 1) >= 2);

// Negative pin: the collation side gained NO opt-in key
// check (the exception's main form). Neither collation
// region may mention the key; the key's occurrences in the
// scene stay the arming read and the issuance gate only.
function collationRegions(src) {
  const regions = [];
  let idx = src.indexOf('collateSpeculation(');
  while (idx >= 0) {
    regions.push(src.slice(Math.max(0, idx - 1600), idx + 200));
    idx = src.indexOf('collateSpeculation(', idx + 1);
  }
  return regions;
}
const regions = collationRegions(sceneSrc);
eq('two collation call sites in the scene', regions.length, 2);
check('no opt-in key check on the collation side',
  regions.every((r) => !r.includes('gpgpuSpeculativeSimEnabled')));
eq('the key is read only at arming + issuance gate',
  sceneSrc.split('gpgpuSpeculativeSimEnabled').length - 1, 2);

// Negative pins: no frame stamp was introduced.
check('no freshness helper exists', !libSrc.includes('specPendingIsFresh') && !sceneSrc.includes('specPendingIsFresh'));
function pendingTypeBlock(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) return '';
  const end = src.indexOf('} | null>(null);', start);
  return src.slice(start, end);
}
const fbType = pendingTypeBlock(sceneSrc, 'const specPendingFeedbackRef = useRef<{');
const dynType = pendingTypeBlock(sceneSrc, 'const specPendingDynRef = useRef<{');
check('feedback pending type found', fbType.length > 0);
check('dyn pending type found', dynType.length > 0);
check('feedback pending carries no frame stamp', !fbType.includes('frame'));
check('dyn pending carries no frame stamp', !dynType.includes('frame'));
check('feedback issuance assigns no frame stamp', sceneSrc.includes(
  'specPendingFeedbackRef.current = { pass: attrFeedbackPassRef.current, record: predicted, readSet };'));
check('dyn issuance assigns no frame stamp', sceneSrc.includes(
  'specPendingDynRef.current = { pass: attrDynPassRef.current, record: predicted, readSet };'));

// Negative pin: recordChanged did not gain t (dt and t both
// change every frame; feeding either into the input-quiet
// record would keep quiet from ever accumulating).
{
  const anchor = sceneSrc.indexOf('const prevRecord = specPrevRecordRef.current;');
  const start = anchor >= 0 ? sceneSrc.indexOf('const recordChanged =', anchor) : -1;
  const end = start >= 0 ? sceneSrc.indexOf(';', start) : -1;
  const expr = start >= 0 ? sceneSrc.slice(start, end) : '';
  check('recordChanged expression found', expr.length > 0);
  check('recordChanged does not compare t', !expr.includes('.t') && !expr.includes(' t ') && !expr.includes('t:'));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
