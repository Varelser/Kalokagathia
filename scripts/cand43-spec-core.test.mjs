// CAND43-SPEC-CORE dedicated test.
//
// Bundles lib/gpgpuSpeculation.ts with esbuild (the
// PERF30-C3 / CAND43-PREMISE test pattern) and pins:
//   1. the read-set extraction from fragment source and the
//      initial-set membership rule (uDenTex / uAggData
//      readers are outside the set);
//   2. the hold prediction and the form-(a) time
//      reconstitution (t = confirmedTime + predictedDt);
//   3. the projection collation table — a field is compared
//      only when the fragment reads it, bake always;
//   4. the premise monitor's state machine — idle-window
//      warm-up, the P1 floor and cost gate, the shadow-VRAM
//      cap, the miss-rate stop with cooldown, the
//      input-quiet suspension, the one-way latch, and the
//      snapshot counters;
//   5. the source pins for the wiring (the opt-in key's
//      default, the pass shadow methods and their
//      accounting ids, the scene's collation / issuance
//      call sites, the bench surface member).
//
// Run from the project root:
//   node scripts/cand43-spec-core.test.mjs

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

const outDir = mkdtempSync(join(tmpdir(), 'cand43-spec-test-'));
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
const {
  SpecPremiseMonitor,
  collateSpeculation,
  predictNextSpecRecord,
  specReadSetFromFragment,
  specStepSpeculatable,
  specTimeForPrediction,
  SPEC_IDLE_MIN_SAMPLES,
  SPEC_MISS_MIN_SAMPLES,
  SPEC_QUIET_FRAMES,
  SPEC_SHADOW_VRAM_CAP_BYTES,
} = spec;

// --- 1. Read set / membership -------------------------------
const fragTimePos = 'uniform float uTime; uniform sampler2D uPosTex; void main(){ }';
const rs1 = specReadSetFromFragment(fragTimePos);
check('readset: uTime detected', rs1.time === true);
check('readset: uPosTex detected', rs1.pos === true);
check('readset: uVelTex absent', rs1.vel === false);
check('readset: uDenTex absent', rs1.den === false);
check('plain time/pos fragment is speculatable', specStepSpeculatable(rs1) === true);
const rsDen = specReadSetFromFragment('uniform sampler2D uDenTex; void main(){ }');
check('readset: uDenTex detected', rsDen.den === true);
check('den reader is outside the set', specStepSpeculatable(rsDen) === false);
const rsAgg = specReadSetFromFragment('uniform vec4 uAggData[16]; void main(){ }');
check('readset: uAggData detected', rsAgg.agg === true);
check('agg reader is outside the set', specStepSpeculatable(rsAgg) === false);
const rsNone = specReadSetFromFragment('void main(){ }');
check('empty fragment reads nothing', !rsNone.time && !rsNone.pos && !rsNone.vel && !rsNone.src2);

// --- 2. Prediction / time -----------------------------------
const bakeA = { id: 'bakeA' };
const bakeB = { id: 'bakeB' };
const posA = { id: 'posA' };
const posB = { id: 'posB' };
const base = { dt: 1 / 60, t: 2.5, bake: bakeA, src2: null, posTex: posA, velTex: posA, ageDenom: 10, radiusDenom: 2 };
const predicted = predictNextSpecRecord(base);
check('prediction holds dt', predicted.dt === base.dt);
eq('prediction advances t by dt only', predicted.t, 2.5 + 1 / 60);
check('prediction holds bake identity', predicted.bake === bakeA);
check('prediction holds posTex identity', predicted.posTex === posA);
eq('spec time = confirmed + predicted dt', specTimeForPrediction(2.5, 0.25), 2.75);

// --- 3. Collation table --------------------------------------
const full = { time: true, src2: true, pos: true, vel: true, ageDenom: true, radiusDenom: true, den: false, agg: false };
check('identical records hit', collateSpeculation(base, { ...base }, full).hit === true);
const dtMiss = collateSpeculation(base, { ...base, dt: 1 / 30 }, full);
check('dt change misses when uTime is read', dtMiss.hit === false && dtMiss.mismatches.includes('dt'));
const noTime = { ...full, time: false };
check('dt change is invisible when uTime is not read', collateSpeculation(base, { ...base, dt: 1 / 30 }, noTime).hit === true);
check('bake change always misses', collateSpeculation(base, { ...base, bake: bakeB }, noTime).hit === false);
const noPos = { ...full, pos: false };
check('posTex change is invisible when uPosTex is not read', collateSpeculation(base, { ...base, posTex: posB }, noPos).hit === true);
check('posTex change misses when read', collateSpeculation(base, { ...base, posTex: posB }, full).hit === false);
const noSrc2 = { ...full, src2: false };
check('src2 change is invisible when uSrc2 is not read', collateSpeculation(base, { ...base, src2: bakeB }, noSrc2).hit === true);
const noAge = { ...full, ageDenom: false };
check('ageDenom change is invisible when not read', collateSpeculation(base, { ...base, ageDenom: 5 }, noAge).hit === true);
check('ageDenom change misses when read', collateSpeculation(base, { ...base, ageDenom: 5 }, full).hit === false);

// --- 4. Premise monitor ---------------------------------------
function warmedMonitor(idleMs) {
  const m = new SpecPremiseMonitor();
  for (let i = 0; i < SPEC_IDLE_MIN_SAMPLES; i += 1) m.observeFrame(idleMs, true);
  return m;
}
{
  const m = new SpecPremiseMonitor();
  eq('fresh monitor warms up', m.canSpeculate(0, 0, 0.5).reason, 'idle-window-warming');
}
{
  const m = warmedMonitor(5);
  check('idle 5ms over cost 1ms passes', m.canSpeculate(1000, 0, 1).ok === true);
  eq('idle below P1 floor stops', warmedMonitor(0.5).canSpeculate(1000, 0, 0.2).reason, 'idle-below-cost');
  eq('cost above idle stops', warmedMonitor(5).canSpeculate(1000, 0, 6).reason, 'idle-below-cost');
  eq('shadow over cap stops', m.canSpeculate(1000, SPEC_SHADOW_VRAM_CAP_BYTES + 1, 1).reason, 'shadow-vram-cap');
}
{
  const m = warmedMonitor(5);
  const t0 = 10000;
  for (let i = 0; i < SPEC_MISS_MIN_SAMPLES; i += 1) m.observeOutcome(false, t0);
  eq('miss majority engages cooldown', m.canSpeculate(t0, 0, 1).reason, 'miss-rate-cooldown');
  check('cooldown expires', m.canSpeculate(t0 + 60 * 1000, 0, 1).ok === true);
  const snap = m.snapshot(t0);
  eq('misses counted', snap.misses, SPEC_MISS_MIN_SAMPLES);
  eq('hitRate 0 after all-miss', snap.hitRate, 0);
}
{
  const m = warmedMonitor(5);
  for (let i = 0; i < 6; i += 1) m.observeOutcome(true, 0);
  for (let i = 0; i < 4; i += 1) m.observeOutcome(false, 0);
  check('miss minority does not stop', m.canSpeculate(0, 0, 1).ok === true);
  m.notePromotion();
  m.observeDiscard();
  const snap = m.snapshot(0);
  eq('hits counted', snap.hits, 6);
  eq('promotions counted', snap.promotions, 1);
  eq('discards counted', snap.discards, 1);
  eq('hitRate', snap.hitRate, 0.6);
}
{
  const m = new SpecPremiseMonitor();
  for (let i = 0; i < SPEC_IDLE_MIN_SAMPLES; i += 1) m.observeFrame(5, true);
  for (let i = 0; i < SPEC_QUIET_FRAMES; i += 1) m.observeFrame(5, false);
  eq('quiet input suspends', m.canSpeculate(0, 0, 1).reason, 'input-quiet');
  m.observeFrame(5, true);
  check('a change resumes', m.canSpeculate(0, 0, 1).ok === true);
}
{
  const m = warmedMonitor(5);
  m.latchOff('test-anomaly');
  eq('latch stops', m.canSpeculate(0, 0, 1).reason, 'latched:test-anomaly');
  m.reset();
  eq('reset clears the latch', m.canSpeculate(0, 0, 1).reason, 'idle-window-warming');
}
{
  const m = new SpecPremiseMonitor();
  for (let i = 0; i < 40; i += 1) m.observeFrame(2, true);
  for (let i = 0; i < 40; i += 1) m.observeFrame(8, true);
  // Window holds the last 120 samples: 40 x 2ms then 40 x 8ms;
  // sorted p50 index floor(80 * 0.5) = 40 -> the first 8ms.
  eq('idle p50 follows the floor(n/2) pick', m.snapshot(0).idleP50Ms, 8);
  m.observeFrame(null, true);
  eq('null idle is skipped, not fabricated', m.snapshot(0).idleSamples, 80);
}

// --- 5. Source pins -------------------------------------------
const read = (p) => readFileSync(p, 'utf8');
check('key default is false', read('lib/appStateDefaultGpgpu.ts').includes('gpgpuSpeculativeSimEnabled: false'));
check('key type declared', read('types/configGpgpu.ts').includes('gpgpuSpeculativeSimEnabled: boolean'));
check('key catalog row', read('lib/parameterCatalog.ts').includes("key: 'gpgpuSpeculativeSimEnabled'"));
const dynSrc = read('components/gpgpuAttrDynPass.ts');
check('dyn pass has speculative run', dynSrc.includes('runSpeculative('));
check('dyn pass has promotion', dynSrc.includes('promoteSpeculative()'));
check('dyn shadow accounting is role-derived', dynSrc.includes('spec:attr-${this.accountId'));
const fbSrc = read('components/gpgpuAttrFeedbackPass.ts');
check('feedback pass has speculative run', fbSrc.includes('runSpeculative('));
check('feedback pass has promotion', fbSrc.includes('promoteSpeculative()'));
check('feedback shadow pair registered', fbSrc.includes("'attr:feedbackSpecA'") && fbSrc.includes("'attr:feedbackSpecB'"));
// F1 re-pin (#239): the speculative prev selection must respect the
// bake reset. Search ranges are split so the unchanged confirmed-run
// line can never satisfy the speculative pin (and vice versa).
const fbSpecStart = fbSrc.indexOf('runSpeculative(');
const fbSpecEnd = fbSrc.indexOf('promoteSpeculative');
const fbRunBody = fbSrc.slice(0, fbSpecStart);
const fbSpecBody = fbSrc.slice(fbSpecStart, fbSpecEnd);
check('feedback speculative range is delimited', fbSpecStart >= 0 && fbSpecEnd > fbSpecStart);
check('feedback speculative prev respects the bake reset', fbSpecBody.includes('const prevTex = this.hasState && bake === this.lastBake ? this.rts[this.readIdx].texture : bake;'));
check('feedback speculative range lacks the unconditional prev line', !fbSpecBody.includes('const prevTex = this.hasState ? this.rts[this.readIdx].texture : bake;'));
check('feedback confirmed run keeps its prev line', fbRunBody.includes('const prevTex = this.hasState ? this.rts[this.readIdx].texture : bake;'));
const sceneSrc = read('components/sceneGpgpuSystem.tsx');
check('scene gates on the opt-in key', sceneSrc.includes('config.gpgpuSpeculativeSimEnabled'));
check('scene collates', sceneSrc.includes('collateSpeculation('));
check('scene issues speculative runs', sceneSrc.includes('.runSpeculative(glCtx, attrTexRef.current, specTime, specExtra)'));
check('scene promotes', sceneSrc.includes('.promoteSpeculative()'));
check('bench surface exposes speculation', read('lib/benchPack.ts').includes('speculation: () => getSpeculationSnapshot('));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
