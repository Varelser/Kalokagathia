// Candidate 30, C3 — reuse-rate monitoring
// (PERF30-C3-REUSE-RATE, interpretation A as approved by
// the commander). The C1 block (C1-WIRING -> C1B -> C1C)
// wired the sort-reuse decision and its premises; the
// default-on ruling rests on the envelope those premises
// prove. What was missing is the operational record: in a
// running scene, how often does reuse actually stand?
// This unit adds the accounting — cumulative build /
// reuse / invalidation counters and the reuse rate, in
// lib/gpgpuSortReuse.ts as a stats type separate from
// the decision state — records it at the decision's note
// site in gpgpuSimulationPasses.ts, and exposes it
// through the perfKit pass-timing snapshot (the readout
// GPUTIMER-01 built), present only while the diag
// surface is armed.
//
//  (a) Stats arithmetic: scripted outcome sequences fold
//      into exact counts and rates (cumulative and the
//      600-decision window), computed by hand here.
//  (b) Replica drive: the shipped decideSortReuse driven
//      through the wiring's own recording rules — the
//      counters match the decision sequence in full, an
//      invalidation stays out of the rate's denominator,
//      and a key-off drive records nothing while the
//      decisions themselves stay stock.
//  (c) Readout: the real buildPassTimingSnapshot shapes
//      the published stats into the sortReuse entry only
//      while armed; unarmed (or unpublished) it is null.
//  (d) Wiring pins (source): the aggregation rides the
//      existing note site, builds count only for live
//      decisions, invalidations are valid-gated, the
//      late liquid re-note records nothing.
//  (e) Overhead: the record path is a few integer adds —
//      a loose micro-benchmark bound, printed for the
//      record.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.s6sortreuse-c3-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused, invalidateSortReuse, createSortReuseStats, recordSortReuseBuild, recordSortReuseReuse, recordSortReuseInvalidation, sortReuseRate, sortReuseWindowRate, publishSortReuseStats, getSortReuseStats, SORT_REUSE_STATS_WINDOW } from './lib/gpgpuSortReuse.ts';
      export { buildPassTimingSnapshot } from './lib/perfKit/perf-kit.ts';
      export { armGpuTimestampDiag, disarmGpuTimestampDiag } from './lib/gpuTimestampDiag.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused, invalidateSortReuse,
    createSortReuseStats, recordSortReuseBuild, recordSortReuseReuse, recordSortReuseInvalidation,
    sortReuseRate, sortReuseWindowRate, publishSortReuseStats, getSortReuseStats, SORT_REUSE_STATS_WINDOW,
    buildPassTimingSnapshot, armGpuTimestampDiag, disarmGpuTimestampDiag,
  } = m;

  // ── (a) stats arithmetic ────────────────────────────
  {
    const s = createSortReuseStats();
    check('(a) fresh stats: zeroed, rates null',
      s.builds === 0 && s.reuses === 0 && s.invalidations === 0 && s.decisions === 0
      && s.updatedDecision === 0 && sortReuseRate(s) === null && sortReuseWindowRate(s) === null,
      JSON.stringify({ ...s, windowOutcomes: undefined }));
    // Scripted outcomes, hand-counted: B R R [I] R B R R R [I] B R
    // with a standing sort at both invalidation points,
    // plus one invalidation attempt while nothing stands
    // (the wiring's valid gate drops it — replicated here).
    let standing = false;
    const noteInvalidate = () => { if (standing) { recordSortReuseInvalidation(s); standing = false; } };
    const B = () => { recordSortReuseBuild(s); standing = true; };
    const R = () => { recordSortReuseReuse(s); standing = true; };
    B(); R(); R(); noteInvalidate(); R(); B(); R(); R(); R(); noteInvalidate(); B(); R();
    noteInvalidate(); // standing -> counts
    standing = false; noteInvalidate(); // not standing -> dropped by the gate
    check('(a) scripted sequence: builds 3, reuses 7, invalidations 3, decisions 10',
      s.builds === 3 && s.reuses === 7 && s.invalidations === 3 && s.decisions === 10,
      JSON.stringify({ builds: s.builds, reuses: s.reuses, invalidations: s.invalidations, decisions: s.decisions }));
    check('(a) cumulative rate is 7/10 and the window agrees',
      sortReuseRate(s) === 0.7 && sortReuseWindowRate(s) === 0.7,
      `rate=${sortReuseRate(s)} window=${sortReuseWindowRate(s)}`);
    check('(a) freshness stamp is the decision clock at the last event',
      s.updatedDecision === 10, `updatedDecision=${s.updatedDecision}`);
    check('(a) invalidations never enter the denominator',
      s.decisions === s.builds + s.reuses, `decisions=${s.decisions}`);
  }
  {
    // Window slide: 100 builds, then 600 reuses, then 300
    // builds. The window holds the last 600 decisions.
    const s = createSortReuseStats();
    for (let i = 0; i < 100; i++) recordSortReuseBuild(s);
    for (let i = 0; i < 600; i++) recordSortReuseReuse(s);
    check('(a) window at 700 decisions: last 600 are all reuses',
      s.decisions === 700 && sortReuseRate(s) === 600 / 700
      && s.windowCount === SORT_REUSE_STATS_WINDOW && s.windowReuses === 600
      && sortReuseWindowRate(s) === 1,
      `rate=${sortReuseRate(s)} window=${sortReuseWindowRate(s)} held=${s.windowCount}/${s.windowReuses}`);
    for (let i = 0; i < 300; i++) recordSortReuseBuild(s);
    check('(a) window after 300 more builds: 300 reuses + 300 builds',
      s.decisions === 1000 && s.builds === 400 && s.reuses === 600
      && sortReuseRate(s) === 0.6 && s.windowReuses === 300 && sortReuseWindowRate(s) === 0.5,
      `rate=${sortReuseRate(s)} window=${sortReuseWindowRate(s)} held reuses=${s.windowReuses}`);
    check('(a) window size is the fixed 600',
      SORT_REUSE_STATS_WINDOW === 600, `window=${SORT_REUSE_STATS_WINDOW}`);
    const other = createSortReuseStats();
    check('(a) stats instances are independent',
      other.decisions === 0 && other.windowCount === 0 && sortReuseRate(other) === null);
  }

  // ── (b) replica drive through the wiring's rules ────
  // The recording rules of the note site, replicated:
  // reuse -> record reuse; build -> note + record build
  // only while the decision was live; a discard of a
  // standing sort -> record invalidation (never a
  // decision). The decisions themselves are the shipped
  // decideSortReuse, unmodified.
  const TEX = { tex: true };
  const driveFrame = (state, stats, input) => {
    const decision = decideSortReuse(state, input);
    if (decision === 'reuse') {
      noteSortReused(state, input.dt, input.advanceGain);
      recordSortReuseReuse(stats);
    } else {
      noteSortBuilt(state, TEX, input.gridSig, input.texSize, input.posToken);
      if (input.enabled) recordSortReuseBuild(stats);
    }
    return decision;
  };
  const baseInput = {
    enabled: true, gridSig: 'g', texSize: 64, posToken: TEX,
    dt: 1 / 60, maxSpeed: 1, cellSize: 10,
  };
  {
    // cap 1, cell 10: the ratio grows 1/600 per frame, so
    // the 8-frame hard cap is what cycles the decision —
    // build, 8 reuses, build, ... (cycle of 9).
    const state = createSortReuseState();
    const stats = createSortReuseStats();
    let buildsSeen = 0;
    for (let f = 0; f < 120; f++) {
      if (driveFrame(state, stats, baseInput) === 'build') buildsSeen += 1;
    }
    check('(b) 120 live frames: decision sequence is 14 builds / 106 reuses',
      buildsSeen === 14, `buildsSeen=${buildsSeen}`);
    check('(b) counters match the decision sequence in full',
      stats.builds === 14 && stats.reuses === 106 && stats.decisions === 120 && stats.invalidations === 0,
      JSON.stringify({ builds: stats.builds, reuses: stats.reuses, decisions: stats.decisions }));
    check('(b) rate is 106/120 in both the cumulative and the window',
      sortReuseRate(stats) === 106 / 120 && sortReuseWindowRate(stats) === 106 / 120,
      `rate=${sortReuseRate(stats)}`);
  }
  {
    const state = createSortReuseState();
    const stats = createSortReuseStats();
    for (let f = 0; f < 30; f++) driveFrame(state, stats, baseInput);
    // An outside discard of the standing sort (the pool
    // was rewritten): an invalidation, not a decision.
    if (state.valid) recordSortReuseInvalidation(stats);
    invalidateSortReuse(state);
    const next = driveFrame(state, stats, baseInput);
    check('(b) invalidation: counted separately, next decision builds',
      stats.invalidations === 1 && next === 'build'
      && stats.builds === 5 && stats.reuses === 26 && stats.decisions === 31,
      JSON.stringify({ inv: stats.invalidations, next, builds: stats.builds, reuses: stats.reuses, decisions: stats.decisions }));
    check('(b) invalidation left the rate denominator untouched',
      sortReuseRate(stats) === 26 / 31, `rate=${sortReuseRate(stats)}`);
    // A signature change is a decision outcome (build),
    // not an invalidation.
    const sigNext = driveFrame(state, stats, { ...baseInput, gridSig: 'h' });
    check('(b) grid signature change counts as a build decision',
      sigNext === 'build' && stats.builds === 6 && stats.invalidations === 1 && stats.decisions === 32,
      JSON.stringify({ sigNext, builds: stats.builds, inv: stats.invalidations }));
  }
  {
    // Key off: every frame builds (stock), the decision
    // is never live, and the accounting records nothing.
    const state = createSortReuseState();
    const stats = createSortReuseStats();
    let allBuild = true;
    for (let f = 0; f < 30; f++) {
      if (driveFrame(state, stats, { ...baseInput, enabled: false }) !== 'build') allBuild = false;
    }
    check('(b) key off: decisions stay stock (all build)',
      allBuild && state.valid === true && state.frames === 0);
    check('(b) key off: no decisions recorded, rate stays null',
      stats.builds === 0 && stats.reuses === 0 && stats.decisions === 0 && sortReuseRate(stats) === null,
      JSON.stringify({ builds: stats.builds, decisions: stats.decisions }));
  }

  // ── (c) readout through the real snapshot ───────────
  {
    const s = createSortReuseStats();
    recordSortReuseBuild(s); recordSortReuseReuse(s); recordSortReuseReuse(s);
    recordSortReuseBuild(s); recordSortReuseReuse(s); recordSortReuseReuse(s);
    recordSortReuseReuse(s); recordSortReuseReuse(s); recordSortReuseBuild(s); recordSortReuseReuse(s);
    recordSortReuseInvalidation(s); recordSortReuseInvalidation(s);
    publishSortReuseStats(null);
    armGpuTimestampDiag();
    check('(c) armed but nothing published: entry is null',
      buildPassTimingSnapshot().sortReuse === null);
    publishSortReuseStats(s);
    const snap = buildPassTimingSnapshot();
    check('(c) published while armed: entry present with the recorded counts',
      snap.sortReuse !== null
      && snap.sortReuse.builds === 3 && snap.sortReuse.reuses === 7
      && snap.sortReuse.invalidations === 2 && snap.sortReuse.decisions === 10,
      JSON.stringify(snap.sortReuse));
    check('(c) entry shape: label, path, rates, window, freshness',
      snap.sortReuse.label === 'webgl2.sort-reuse' && snap.sortReuse.path === 'webgl2'
      && snap.sortReuse.reuseRate === 0.7 && snap.sortReuse.windowRate === 0.7
      && snap.sortReuse.windowSize === 600 && snap.sortReuse.updatedFrame === 10,
      JSON.stringify(snap.sortReuse));
    disarmGpuTimestampDiag();
    check('(c) unarmed: entry disappears (aggregation continues, exposure is gated)',
      buildPassTimingSnapshot().sortReuse === null);
    publishSortReuseStats(null);
    check('(c) bridge clears back to null',
      getSortReuseStats() === null);
  }

  // ── (d) wiring pins (source) ────────────────────────
  {
    const passes = readFileSync(join(ROOT, 'components/gpgpuSimulationPasses.ts'), 'utf8');
    const kit = readFileSync(join(ROOT, 'lib/perfKit/perf-kit.ts'), 'utf8');
    check('(d) passes import the accounting beside the decision',
      passes.includes('createSortReuseStats, recordSortReuseBuild, recordSortReuseReuse, recordSortReuseInvalidation, publishSortReuseStats'));
    check('(d) one stats record per pool, WeakMap beside the state map',
      passes.includes('const sortReuseStatsByPool = new WeakMap<object, SortReuseStats>();')
      && passes.includes('function getSortReuseStatsForPool(poolKey: object): SortReuseStats'));
    check('(d) the premise is named once and shared with the decision input',
      passes.includes('const sortReuseEnabled = !!config.gpgpuLiquidSortReuseXFrame')
      && passes.includes('enabled: sortReuseEnabled,'));
    check('(d) reuse records unconditionally (a reuse verdict implies a live decision)',
      passes.includes('if (sortStats) recordSortReuseReuse(sortStats);'));
    check('(d) builds record only for live decisions',
      passes.includes('if (sortStats && sortReuseEnabled) recordSortReuseBuild(sortStats);'));
    check('(d) invalidations are valid-gated at both discard sites',
      passes.split('if (sortStats && sortReuseState.valid) recordSortReuseInvalidation(sortStats);').length - 1 === 2);
    check('(d) the note site publishes for the readout',
      passes.includes('if (sortStats) publishSortReuseStats(sortStats);'));
    check('(d) the late liquid re-note records nothing (state repair, not a decision)',
      passes.includes('accounting deliberately does not record here')
      && (passes.match(/recordSortReuse/g) || []).length === 7);
    check('(d) snapshot entry is arm-gated in the kit',
      kit.includes('const sortStats = state.armed ? getSortReuseStats() : null;')
      && kit.includes('sortReuse: SortReuseSnapshotEntry | null;'));
  }

  // ── (e) overhead (loose bound, printed) ─────────────
  {
    const s = createSortReuseStats();
    const N = 1_000_000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) {
      if (i % 2 === 0) recordSortReuseBuild(s); else recordSortReuseReuse(s);
    }
    const ms = performance.now() - t0;
    console.log(`INFO  (e) ${N} record operations in ${ms.toFixed(1)} ms (${(ms * 1e6 / N).toFixed(1)} ns/op)`);
    check('(e) record path stays in the integer-adds class (loose bound)',
      ms < 3000 && s.decisions === N, `ms=${ms.toFixed(1)} decisions=${s.decisions}`);
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
