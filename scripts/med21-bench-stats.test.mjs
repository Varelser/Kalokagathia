// MED-21 dedicated test (recreated 2026-12-11 for the recovery
// group-3 re-implementation; the original test file was lost with
// the isolated tree — this recreation pins the implementation
// record's 8-item structure, it is not a byte copy of the
// original). Subject: review S7-E5, product side — computeStats
// in scripts/bench-harness.mjs drops 0 / negative frame times
// into `dropped` (a 0 ms frame is a timer artefact, not a
// measurement) and the empty case raises the positive-finite
// wording. The harness side (gate-harness) is out of scope here.
import { computeStats, buildRunRecord } from './bench-harness.mjs';

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const throwsWith = (fn, needle) => {
  try { fn(); } catch (e) { return String(e && e.message).includes(needle); }
  return false;
};

// 1. Mixed input: only the positive finite samples are measured.
{
  const s = computeStats([10, 20, 0, -5, NaN, Infinity]);
  check('mixed input: count/dropped/inputCount', s.count === 2 && s.dropped === 4 && s.inputCount === 6,
    `${s.count} ${s.dropped} ${s.inputCount}`);
  check('mixed input: statistics use the valid samples only',
    s.frameMs.mean === 15 && s.frameMs.min === 10 && s.frameMs.max === 20
    && s.frameMs.p50 >= 10 && s.frameMs.p50 <= 20
    && s.frameMs.p95 >= 10 && s.frameMs.p95 <= 20
    && s.frameMs.p99 >= 10 && s.frameMs.p99 <= 20,
    JSON.stringify(s.frameMs));
}
// 2. Non-numeric and -Infinity are dropped the same way.
{
  const s = computeStats([8, 'x', -Infinity, 0]);
  check('non-numeric / -Infinity dropped', s.count === 1 && s.dropped === 3 && s.inputCount === 4,
    `${s.count} ${s.dropped} ${s.inputCount}`);
}
// 3. No valid sample at all -> the positive-finite exception.
for (const [name, input] of [
  ['zeros only', [0, 0]], ['negatives only', [-1, -2]],
  ['non-finite only', [NaN, Infinity]], ['mixed invalid', [0, -3, NaN]],
]) {
  check(`empty after filtering (${name}) throws the positive-finite wording`,
    throwsWith(() => computeStats(input), 'no positive finite numeric samples'));
}
// 4. Ordinary positive samples: statistics unchanged.
{
  const s = computeStats([10, 10, 10, 10]);
  check('flat positive samples: counts and statistics unchanged',
    s.count === 4 && s.inputCount === 4 && s.dropped === 0
    && s.frameMs.mean === 10 && s.cliff.p99OverMean === 1 && s.approxFpsFromMean === 100,
    JSON.stringify({ count: s.count, dropped: s.dropped, mean: s.frameMs.mean }));
}
// 5. A zero in the tail does not become the minimum.
{
  const s = computeStats([100, 1, 2, 3, 0]);
  check('zero excluded from min/mean', s.frameMs.min === 1 && s.frameMs.mean === 26.5 && s.dropped === 1,
    JSON.stringify(s.frameMs));
}
// 6. buildRunRecord: normal input shape unchanged.
{
  const r = buildRunRecord({ samples: [10, 20, 30], samplesSource: 'synthetic' });
  check('buildRunRecord: normal input unchanged',
    r.samples.count === 3 && r.samples.inputCount === 3 && r.samples.dropped === 0,
    JSON.stringify(r.samples));
}
// 7. buildRunRecord: 0 / negative samples land in samples.dropped.
{
  const r = buildRunRecord({ samples: [16, 0, -2, NaN], samplesSource: 'synthetic' });
  check('buildRunRecord: invalid samples counted as dropped',
    r.samples.count === 1 && r.samples.dropped === 3 && r.samples.inputCount === 4,
    JSON.stringify(r.samples));
}
// 8. Warmup identity: inputCount = count + dropped + discarded.
{
  const s = computeStats([99, 10, 0, 20], { warmupFrames: 1 });
  check('warmup identity holds with non-positive samples',
    s.count === 2 && s.dropped === 1 && s.warmup.discardedFrames === 1
    && s.inputCount === s.count + s.dropped + s.warmup.discardedFrames,
    JSON.stringify({ count: s.count, dropped: s.dropped, input: s.inputCount, disc: s.warmup.discardedFrames }));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
