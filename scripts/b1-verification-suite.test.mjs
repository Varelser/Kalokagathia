// B-1 verification suite — product-side test (2026-11-29 integration).
// The suite itself lives in lib/verificationSuite.ts (records kept
// verbatim from the new-axis prototype original; see
// kalokagathia-pro/INTEGRATION_B1_RECORD.md). The checks below are
// the prototype test's B section, unchanged: record presence and
// schema validation, the eta evaluator, per-record verdicts
// (including S4 and S11 as measured FAIL — the suite records what
// was measured, it does not green-wash), the metric / series /
// regression evaluators, and the B0 TwoSum preflight + suite gate.
// Run: node scripts/b1-verification-suite.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'b1-suite-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { TRANSCRIBED_RECORDS, SPEC_RECORDS, validateRecord, evaluateRecord, evaluateMetric, evaluateMetricSeries, regressionVerdict, PREFLIGHT_CASES, dfSumF32, plainSumF32, suiteGate } from './lib/verificationSuite.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

/* ---- B: verification suite format ---- */
check('B1 three records present', M.TRANSCRIBED_RECORDS.length === 3);
check('B1 T1/T2 validate clean', M.validateRecord(M.TRANSCRIBED_RECORDS[0]).length === 0 && M.validateRecord(M.TRANSCRIBED_RECORDS[1]).length === 0);
check('B1 every record declares a suite layer', M.TRANSCRIBED_RECORDS.every((r) => ['conservation', 'analytic', 'experiment'].includes(r.layer)));
const t3 = M.TRANSCRIBED_RECORDS[2];
check('B1 T3 is eta-iterations in final spec form', t3.toleranceKind === 'eta-iterations' && t3.specId === 'dfsph_iteration_efficiency' && t3.etaChecks.length === 3
  && t3.etaChecks[0].passMaxIterations === 6 && t3.etaChecks[1].passMaxIterations === 4 && t3.etaChecks[2].passMaxIterations === 10 && t3.etaChecks[2].eta === 1e-4,
  JSON.stringify(t3.etaChecks));
check('B1 T3 validates clean and is measured/pass on the production twin', M.validateRecord(t3).length === 0 && t3.verdict === 'pass' && M.evaluateRecord(t3) === 'pass', M.validateRecord(t3).join(';'));
check('B1 eta evaluator: primary-source values (4.5/2.8/9) pass', M.evaluateRecord({ ...t3, measured: [4.5, 2.8, 9] }) === 'pass');
check('B1 eta evaluator: density 7 iterations at eta=0.1% fails', M.evaluateRecord({ ...t3, measured: [7, 2.8, 9] }) === 'fail');
check('B1 spec records: 14 total; 0 defined/undecided + 14 prototype-measured (S1/S2/S3/S5/S6/S7/S8/S9/S10/S12/S13/S14 pass; S4 and S11 measured FAIL)', M.SPEC_RECORDS.length === 14 && M.SPEC_RECORDS.filter((r) => r.status === 'defined' && r.verdict === 'undecided').length === 0 && (() => { const s6 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S6-convergence-ladder-tg2d'); const s8 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S8-froude-similarity'); const s2 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S2-poiseuille-2d'); const s3 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S3-hydrostatic-tank-2d'); const s7 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S7-nve-symplectic'); const s5 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S5-dam-break-2d'); const s4 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S4-oscillating-droplet-2d'); const s14 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S14-md-lj-bulk-nist'); const s1 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S1-taylor-green-2d'); const s13b = M.SPEC_RECORDS.find((x) => x.id === 'B1-S13-unit-conversion-roundtrip'); const s9 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S9-determinism-cross-device'); const s10 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S10-scaling-mpups'); const s12 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S12-viscous-jet-buckling'); return s6 && s8 && s2 && s3 && s7 && s5 && s4 && s14 && s1 && s13b && s9 && s10 && s12 && s12.status === 'measured' && s12.verdict === 'pass' && M.evaluateRecord(s12) === 'pass' && (() => { const s11 = M.SPEC_RECORDS.find((x) => x.id === 'B1-S11-dem-repose-angle'); return s11 && s11.status === 'measured' && s11.verdict === 'fail' && M.evaluateRecord(s11) === 'fail'; })() && s10.status === 'measured' && s10.verdict === 'pass' && M.evaluateRecord(s10) === 'pass' && s9.status === 'measured' && s9.verdict === 'pass' && M.evaluateRecord(s9) === 'pass' && s1.status === 'measured' && s1.verdict === 'pass' && M.evaluateRecord(s1) === 'pass' && s13b.status === 'measured' && M.evaluateRecord(s13b) === 'pass' && s14.status === 'measured' && s14.verdict === 'pass' && M.evaluateRecord(s14) === 'pass' && s2.status === 'measured' && M.evaluateRecord(s2) === 'pass' && M.evaluateRecord(s3) === 'pass' && M.evaluateRecord(s7) === 'pass' && s6.status === 'measured' && s8.status === 'measured' && M.evaluateMetricSeries(s6.metrics[2], s6.measured) === 'pass' && M.evaluateMetric(s6.metrics[1], 2.043906624720114) === 'pass' && M.evaluateRecord(s8) === 'pass' && s5.status === 'measured' && s5.verdict === 'pass' && M.evaluateRecord(s5) === 'pass' && M.evaluateMetric(s5.metrics[0], 1.417) === 'pass' && M.evaluateMetric(s5.metrics[1], 1.218) === 'pass' && M.evaluateMetric(s5.metrics[2], 0.070) === 'pass' && s4.status === 'measured' && s4.verdict === 'fail' && M.evaluateRecord(s4) === 'fail' && M.evaluateMetric(s4.metrics[0], 0.118) === 'fail'; })());
check('B1 all records validate under the final schema', [...M.TRANSCRIBED_RECORDS, ...M.SPEC_RECORDS].every((r) => M.validateRecord(r).length === 0),
  [...M.TRANSCRIBED_RECORDS, ...M.SPEC_RECORDS].map((r) => `${r.id}: ${M.validateRecord(r).join(';')}`).join(' | '));
check('B1 suite default reduction is twosum_df32', [...M.TRANSCRIBED_RECORDS, ...M.SPEC_RECORDS].every((r) => r.precisionProfile.reduction === 'twosum_df32'));
const tg = M.SPEC_RECORDS[0];
check('B1 metric evaluator: upper_bound pass/fail', M.evaluateMetric(tg.metrics[0], 0.015) === 'pass' && M.evaluateMetric(tg.metrics[0], 0.03) === 'fail');
check('B1 metric evaluator: NaN fails the safety guard', M.evaluateMetric(tg.metrics[0], NaN) === 'fail');
const ladder = M.SPEC_RECORDS.find((r) => r.specId === 'spatial_convergence_ladder_tg2d');
check('B1 metric evaluator: slope_range band', M.evaluateMetric(ladder.metrics[0], 1.5) === 'pass' && M.evaluateMetric(ladder.metrics[0], 0.5) === 'fail');
check('B1 series evaluator: monotonic_decrease', M.evaluateMetricSeries(ladder.metrics[2], [0.1, 0.05, 0.02]) === 'pass' && M.evaluateMetricSeries(ladder.metrics[2], [0.1, 0.2, 0.02]) === 'fail');
/* ---- B: preflight TwoSum survival cases (CPU mirror) ---- */
const pf = Object.fromEntries(M.PREFLIGHT_CASES.map((c) => [c.id, c]));
const dfVal = (c) => { const r = M.dfSumF32(c.build()); return Number(r.hi) + Number(r.lo); };
check('B0 preflight has the corrected 6 cases', M.PREFLIGHT_CASES.length === 6 && pf['twosum-t1-min-cancellation'].build()[0] === 1e8);
check('B0 T1 DF32 sum == 1.0 exactly', dfVal(pf['twosum-t1-min-cancellation']) === 1.0, String(dfVal(pf['twosum-t1-min-cancellation'])));
check('B0 T1 sensitivity control: plain f32 == 0.0', M.plainSumF32(pf['twosum-t1-min-cancellation'].build()) === 0.0);
check('B0 T2 DF32 sum == 1024 exactly', dfVal(pf['twosum-t2-accumulated-cancellation']) === 1024.0);
check('B0 T4 DF32 sum == 2^34 + 32768 exactly', dfVal(pf['twosum-t4-beyond-2^24']) === 17179901952.0, String(dfVal(pf['twosum-t4-beyond-2^24'])));
check('B0 T5 DF32 sum within 1e-6 relative of 8192', Math.abs(dfVal(pf['twosum-t5-order-invariance']) - 8192) / 8192 < 1e-6, String(dfVal(pf['twosum-t5-order-invariance'])));
{
  const a = 1.0 + 2 ** -13; // f32-exact
  const p = Math.fround(a * a); // f64 product is exact; rounded to f32 gives p
  const err = a * a - p; // exact in f64
  check('B0 T6 fma exactness expectation: err == 2^-26', p === 1.000244140625 && err === 2 ** -26, `${p} ${err}`);
}
check('B0 suite gate: all pass -> proceed', M.suiteGate(M.PREFLIGHT_CASES.map((c) => ({ id: c.id, pass: true }))).status === 'proceed');
check('B0 suite gate: one fail -> ENV_UNSUPPORTED_FAST_MATH abort',
  (() => { const g = M.suiteGate([{ id: 'twosum-t1-min-cancellation', pass: false }]); return g.status === 'abort' && g.code === 'ENV_UNSUPPORTED_FAST_MATH'; })());
check('B0 suite gate: fallback variant', M.suiteGate([{ id: 'twosum-t1-min-cancellation', pass: false }], true).status === 'fallback_cpu_f64');
const lock = { enabled: true, baselineValue: 0.02, maxRelativeDegradation: 0.2 };
check('B1 regression lock: +10% warns, +30% fails, improvement passes',
  M.regressionVerdict(lock, 0.022) === 'warn' && M.regressionVerdict(lock, 0.026) === 'fail' && M.regressionVerdict(lock, 0.019) === 'pass');
const mono = { id: 'x', solver: 's', layer: 'analytic', vvCategory: 'solution_verification', referenceType: 'analytic', precisionProfile: { scalar: 'f32', reduction: 'twosum_df32', internalUnits: 'nondimensional' }, safetyGuards: { forbidNanInf: true, maxSubstepsPerFrame: 20 }, regressionLock: { enabled: true, baselineValue: null, maxRelativeDegradation: 0.2 }, scene: 'sc', sceneHash: 'h', reference: 'r', metric: 'm', metrics: [], toleranceKind: 'monotonic', tolerance: 1e-9, measured: [0.5, 0.4, 0.45], verdict: 'pass', status: 'measured', provenance: 'test' };
check('B1 monotonic evaluator catches a rising error series', M.evaluateRecord(mono) === 'fail');
mono.measured = [0.5, 0.4, 0.3];
check('B1 monotonic evaluator passes a falling series', M.evaluateRecord(mono) === 'pass');
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
