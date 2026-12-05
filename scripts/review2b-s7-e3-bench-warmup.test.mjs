// REVIEW2B-S7-E3 dedicated test: setup-period (warmup) discard in
// scripts/bench-harness.mjs. Before the fix the harness had no way
// to drop the load-time setup head of a sample list, and the run
// record had no field saying whether a setup period was excluded
// or how much was discarded — a raw list starting at page load
// recorded setup-period frames as steady state. Pins:
//  - applyWarmupDiscard: frames form / ms form, strict validation
//    (mutually exclusive, no negative / non-integer / non-finite
//    requests, a discard erasing every sample is an error);
//  - the accounting identity inputCount = count + dropped +
//    warmup.discardedFrames, with dropped counting only the
//    measured interval's non-finite samples;
//  - the warmup record on computeStats and on the run record
//    (additive field, schemaVersion stays 1);
//  - the CLI flags --warmup-frames / --warmup-ms (value required,
//    conflict rejected, discard warning shape);
//  - no-warmup behaviour is byte-for-byte the old behaviour.
// Run: node scripts/review2b-s7-e3-bench-warmup.test.mjs

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const HARNESS = join(HERE, 'bench-harness.mjs');
const M = await import('./bench-harness.mjs');
const { applyWarmupDiscard, computeStats, buildRunRecord, generateSamples } = M;

let failures = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures += 1;
}
function throws(fn) {
  try { fn(); return false; } catch { return true; }
}

// ---- applyWarmupDiscard ----------------------------------------------------------
check('applyWarmupDiscard is exported', typeof applyWarmupDiscard === 'function');

if (typeof applyWarmupDiscard === 'function') {
  const base = [100, 200, 10, 10, 10, 10];

  const none = applyWarmupDiscard(base, {});
  check('no warmup: all samples kept, nothing discarded, setupExcluded false',
    none.samples.length === 6 && none.warmup.discardedFrames === 0 && none.warmup.setupExcluded === false);

  const byFrames = applyWarmupDiscard(base, { warmupFrames: 2 });
  check('frames form: exactly the leading N samples are discarded',
    byFrames.samples.length === 4 && byFrames.samples[0] === 10 && byFrames.warmup.discardedFrames === 2);
  check('frames form: request and discarded ms are recorded',
    byFrames.warmup.requestedFrames === 2 && byFrames.warmup.requestedMs === 0 && byFrames.warmup.discardedMs === 300,
    JSON.stringify(byFrames.warmup));

  const byMs = applyWarmupDiscard([10, 10, 10, 10], { warmupMs: 25 });
  check('ms form: discards the minimal prefix covering the requested ms',
    byMs.warmup.discardedFrames === 3 && byMs.warmup.discardedMs === 30 && byMs.samples.length === 1,
    JSON.stringify(byMs.warmup));
  check('ms form: request is recorded and setupExcluded is true',
    byMs.warmup.requestedMs === 25 && byMs.warmup.requestedFrames === 0 && byMs.warmup.setupExcluded === true);

  const msNonFinite = applyWarmupDiscard([NaN, 10, 10, 10], { warmupMs: 15 });
  check('ms form: a non-finite sample counts as a frame but adds no time',
    msNonFinite.warmup.discardedFrames === 3 && msNonFinite.warmup.discardedMs === 20,
    JSON.stringify(msNonFinite.warmup));

  check('both forms together are rejected',
    throws(() => applyWarmupDiscard(base, { warmupFrames: 1, warmupMs: 10 })));
  check('negative frames are rejected',
    throws(() => applyWarmupDiscard(base, { warmupFrames: -1 })));
  check('non-integer frames are rejected',
    throws(() => applyWarmupDiscard(base, { warmupFrames: 1.5 })));
  check('non-finite ms is rejected',
    throws(() => applyWarmupDiscard(base, { warmupMs: NaN })));
  check('negative ms is rejected',
    throws(() => applyWarmupDiscard(base, { warmupMs: -5 })));
  check('a frames discard erasing every sample is rejected',
    throws(() => applyWarmupDiscard(base, { warmupFrames: 6 })));
  check('an ms discard erasing every sample is rejected',
    throws(() => applyWarmupDiscard([10, 10], { warmupMs: 1000 })));
}

// ---- computeStats accounting -------------------------------------------------------
{
  const samples = [NaN, 1000, 10, 10, 10, 10];
  const st = computeStats(samples, { warmupFrames: 2 });
  check('computeStats: warmup head is excluded from the measured stats',
    st.count === 4 && st.frameMs.mean === 10, JSON.stringify(st.frameMs));
  check('computeStats: identity inputCount = count + dropped + discardedFrames',
    st.inputCount === 6 && st.inputCount === st.count + st.dropped + (st.warmup?.discardedFrames ?? -1),
    `input=${st.inputCount} count=${st.count} dropped=${st.dropped} discarded=${st.warmup?.discardedFrames}`);
  check('computeStats: dropped counts only the measured interval (head NaN is in discardedFrames)',
    st.dropped === 0 && st.warmup?.discardedFrames === 2);
  check('computeStats: warmup record reports setupExcluded true',
    st.warmup && st.warmup.setupExcluded === true && st.warmup.requestedFrames === 2);
}
{
  const st = computeStats([10, NaN, 10]);
  check('computeStats without warmup: old accounting (dropped = all non-finite, warmup zeroed)',
    st.count === 2 && st.dropped === 1 && st.warmup && st.warmup.discardedFrames === 0 && st.warmup.setupExcluded === false,
    JSON.stringify(st.warmup));
}

// ---- run record -----------------------------------------------------------------------
{
  const rec = buildRunRecord({
    samples: generateSamples({ seed: 7, frames: 60 }),
    samplesSource: 'generated(seed=7,frames=60)',
    warmupFrames: 10,
  });
  check('run record carries the warmup accounting',
    rec.warmup && rec.warmup.discardedFrames === 10 && rec.warmup.setupExcluded === true,
    JSON.stringify(rec.warmup));
  check('run record identity holds across samples + warmup',
    rec.samples.inputCount === rec.samples.count + rec.samples.dropped + (rec.warmup?.discardedFrames ?? -1));
  check('run record schemaVersion stays 1 (additive field only)',
    rec.schemaVersion === 1 && rec.kind === 'kalokagathia-bench-run');
}

// ---- CLI ----------------------------------------------------------------------------------
function runCli(args) {
  try {
    const out = execFileSync(process.execPath, [HARNESS, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { rc: 0, out };
  } catch (err) {
    return { rc: err.status ?? 1, out: String(err.stdout ?? '') };
  }
}
{
  const ok = runCli(['--frames', '50', '--seed', '3', '--warmup-frames', '10']);
  let rec = null;
  try { rec = JSON.parse(ok.out); } catch {}
  check('CLI --warmup-frames: record shows the discard',
    ok.rc === 0 && rec && rec.warmup && rec.warmup.discardedFrames === 10,
    `rc=${ok.rc}`);
}
{
  const ok = runCli(['--frames', '50', '--seed', '3', '--warmup-ms', '100']);
  let rec = null;
  try { rec = JSON.parse(ok.out); } catch {}
  check('CLI --warmup-ms: record shows a discard covering the request',
    ok.rc === 0 && rec && rec.warmup && rec.warmup.discardedFrames > 0 && rec.warmup.discardedMs >= 100,
    `rc=${ok.rc}`);
}
{
  const bad = runCli(['--frames', '50', '--warmup-frames']);
  check('CLI --warmup-frames without a value is rejected (not silently ignored)',
    bad.rc !== 0, `rc=${bad.rc}`);
}
{
  const bad = runCli(['--frames', '50', '--warmup-frames', '5', '--warmup-ms', '100']);
  check('CLI --warmup-frames + --warmup-ms together are rejected',
    bad.rc !== 0, `rc=${bad.rc}`);
}

// ---- regression pins (hold with and without the fix) ---------------------------------------
{
  const flat = computeStats(new Array(200).fill(10));
  check('regression: flat samples still give mean=p50=p99=max=10, cliff 1',
    flat.frameMs.mean === 10 && flat.frameMs.p50 === 10 && flat.frameMs.p99 === 10 && flat.cliff.p99OverMean === 1);
}
{
  const s1 = generateSamples({ seed: 42, frames: 50 });
  const s2 = generateSamples({ seed: 42, frames: 50 });
  check('regression: sample generation determinism unchanged',
    JSON.stringify(s1) === JSON.stringify(s2));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
