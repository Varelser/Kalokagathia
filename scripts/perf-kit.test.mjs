// PERFKIT-01 integration-unit copy of the kit test suite.
// Path changes vs the kit original (tests/perf-kit.test.mjs):
//   - import target: the integration TS source
//     (../lib/perfKit/perf-kit.ts), run via Node's type
//     stripping (Node v24, verified 2026-12-07);
//   - bundle-audit tool: the product tree's tools/bundle-audit.mjs
//     (../tools/bundle-audit.mjs), landed with this unit from the kit
//     (PERFKIT-01 integration, 2026-12-09).
// All test bodies and assertions are identical to the original.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeStats,
  percentileOfSorted,
  isValidFrameSample,
  FrameRecorder,
  gateMeasure,
  attachKaloBench,
  observeLongFrames,
  createWebGL2Timer,
  webgpuTimestampSupported,
  createWebGPUTimer,
} from '../lib/perfKit/perf-kit.ts';

test('percentile: nearest-rank on sorted data', () => {
  const s = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  assert.equal(percentileOfSorted(s, 0.5), 60); // floor(10*0.5)=5
  assert.equal(percentileOfSorted(s, 0.99), 100);
  assert.equal(percentileOfSorted(s, 0), 10);
  assert.equal(percentileOfSorted([], 0.5), null); // 2026-12-07 decision: null, not NaN
});

test('computeStats: avg/p50/p95/p99/max/fps on 1..100', () => {
  const samples = Array.from({ length: 100 }, (_, i) => i + 1);
  const st = computeStats(samples);
  assert.equal(st.n, 100);
  assert.equal(st.avg, 50.5);
  assert.equal(st.p50, 51);
  assert.equal(st.p95, 96);
  assert.equal(st.p99, 100);
  assert.equal(st.max, 100);
  assert.equal(st.fpsFromAvg, 19.802);
});

test('computeStats: empty -> null, unsorted input handled', () => {
  assert.equal(computeStats([]), null);
  const st = computeStats([30, 10, 20]);
  assert.equal(st.avg, 20);
  assert.equal(st.max, 30);
  assert.equal(st.p50, 20);
});

test('FrameRecorder: record/reset/stats, reset clears samples', () => {
  const r = new FrameRecorder(8);
  r.record(16);
  r.record(17);
  r.record(33);
  assert.equal(r.count, 3);
  assert.equal(r.stats().max, 33);
  r.reset();
  assert.equal(r.count, 0);
  assert.equal(r.stats(), null);
  r.record(10);
  assert.equal(r.stats().n, 1);
});

test('FrameRecorder: capacity cap does not overflow', () => {
  const r = new FrameRecorder(2);
  r.record(1); r.record(2); r.record(3);
  assert.equal(r.count, 2);
});

test('gateMeasure: verdict is the WORSE window p99', async () => {
  const scripted = [
    { n: 10, avg: 16, p50: 16, p95: 20, p99: 21, max: 22, fpsFromAvg: 62.5 },
    { n: 10, avg: 17, p50: 17, p95: 30, p99: 34, max: 40, fpsFromAvg: 58.8 },
  ];
  let i = 0;
  const res = await gateMeasure({
    settleMs: 9000,
    windowMs: 20000,
    sleep: async () => {},
    collectWindow: async () => scripted[i++],
  });
  assert.equal(res.windows.length, 2);
  assert.equal(res.verdictP99, 34);
  assert.equal(res.settleMs, 9000);
  assert.equal(res.windowMs, 20000);
});

test('gateMeasure: settle happens before windows, order preserved', async () => {
  const events = [];
  await gateMeasure({
    settleMs: 5,
    windowMs: 7,
    sleep: async (ms) => { events.push(`sleep:${ms}`); },
    collectWindow: async (ms) => { events.push(`window:${ms}`); return null; },
  });
  assert.deepEqual(events, ['sleep:5', 'window:7', 'window:7']);
});

test('gateMeasure: no data -> verdictP99 null', async () => {
  const res = await gateMeasure({
    sleep: async () => {},
    collectWindow: async () => null,
  });
  assert.equal(res.verdictP99, null);
});

test('attachKaloBench: delegates to existing __kaloBench', () => {
  let resets = 0;
  const fakeHost = {
    __kaloBench: {
      report: () => ({ label: '', frame: { n: 42, avg: 16.7, p99: 20, max: 25 } }),
      reset: () => { resets++; },
      samples: () => 42,
    },
  };
  const a = attachKaloBench(fakeHost);
  assert.equal(a.delegated, true);
  a.reset();
  assert.equal(resets, 1);
  assert.equal(a.stats().p99, 20);
  assert.equal(a.samples(), 42);
});

test('attachKaloBench: falls back to own recorder when absent', () => {
  const rec = new FrameRecorder();
  rec.record(20);
  const a = attachKaloBench({}, rec);
  assert.equal(a.delegated, false);
  assert.equal(a.stats().avg, 20);
  a.reset();
  assert.equal(a.samples(), 0);
});

test('observeLongFrames: no PerformanceObserver in Node -> silently disabled', () => {
  const o = observeLongFrames();
  // Node 24 actually has PerformanceObserver but not these entry types;
  // either way it must not throw and summary must be well-formed.
  assert.equal(typeof o.supported.loaf, 'boolean');
  assert.equal(o.summary().loaf, o.entries.filter((e) => e.kind === 'loaf').length);
  o.disconnect();
});

test('GPU helpers: unusable environments return null/false, never throw', () => {
  assert.equal(createWebGL2Timer(null).supported, false);
  assert.equal(createWebGL2Timer(null).poll(), null);
  assert.equal(webgpuTimestampSupported(null), false);
  assert.equal(createWebGPUTimer(null), null);
  assert.equal(createWebGPUTimer({ features: { has: () => false } }), null);
});

// ---------------------------------------------------------------------------
// Regression tests for the 2026-12-07 audit fixes (issues 1-12)
// ---------------------------------------------------------------------------

test('fix5: percentile clamps out-of-range q, throws on non-finite q', () => {
  const s = [10, 20, 30];
  assert.equal(percentileOfSorted(s, -1), 10);
  assert.equal(percentileOfSorted(s, 2), 30);
  assert.throws(() => percentileOfSorted(s, NaN), RangeError);
  assert.throws(() => percentileOfSorted(s, Infinity), RangeError);
});

test('fix5: computeStats filters invalid samples and counts them', () => {
  const st = computeStats([10, NaN, Infinity, -Infinity, -5, 20, 'x', null]);
  assert.equal(st.n, 2);
  assert.equal(st.invalid, 6);
  assert.equal(st.avg, 15);
  assert.ok(Number.isFinite(st.avg));
  assert.equal(computeStats([NaN, -1, Infinity]), null);
  assert.equal(computeStats(null), null);
  assert.equal(computeStats(undefined), null);
});

test('fix5: computeStats with avg 0 -> fpsFromAvg null, never Infinity', () => {
  const st = computeStats([0, 0, 0]);
  assert.equal(st.avg, 0);
  assert.equal(st.fpsFromAvg, null);
});

test('fix5/6: FrameRecorder guards invalid samples and bad capacity', () => {
  const bad = new FrameRecorder(-1); // must not throw; falls back to default
  assert.equal(bad.capacity, 65536);
  assert.equal(new FrameRecorder(NaN).capacity, 65536);
  bad.record(NaN);
  bad.record(-3);
  bad.record(Infinity);
  assert.equal(bad.count, 0);
  assert.equal(bad.invalidCount, 3);
  assert.equal(bad.stats(), null);
  const r = new FrameRecorder(2);
  r.record(1); r.record(2); r.record(3); r.record(4);
  assert.equal(r.count, 2);
  assert.equal(r.droppedCount, 2); // overflow is observable, not silent
  r.reset();
  assert.equal(r.droppedCount, 0);
  assert.equal(r.invalidCount, 0);
  assert.ok(isValidFrameSample(0));
  assert.ok(!isValidFrameSample(-0.1));
});

test('fix3: gateMeasure with one null window -> incomplete, no verdict', async () => {
  const good = { n: 10, avg: 16, p50: 16, p95: 20, p99: 42, max: 50, fpsFromAvg: 62.5 };
  let i = 0;
  const res = await gateMeasure({
    sleep: async () => {},
    collectWindow: async () => (i++ === 0 ? good : null),
  });
  assert.equal(res.complete, false);
  assert.equal(res.verdictP99, null); // NOT 42 from the surviving window
  assert.ok(res.errors.length > 0);
});

test('fix3: gateMeasure captures collectWindow throw as structured result', async () => {
  const res = await gateMeasure({
    sleep: async () => {},
    collectWindow: async () => { throw new Error('boom'); },
  });
  assert.equal(res.complete, false);
  assert.equal(res.verdictP99, null);
  assert.equal(res.windows.length, 2);
  assert.match(res.errors.join(' '), /boom/);
});

test('fix3: gateMeasure with pre-aborted signal -> aborted, no verdict', async () => {
  const ac = new AbortController();
  ac.abort();
  const res = await gateMeasure({
    settleMs: 1,
    windowMs: 1,
    collectWindow: async () => ({ n: 1, avg: 1, p50: 1, p95: 1, p99: 1, max: 1, fpsFromAvg: 1000 }),
    signal: ac.signal,
  });
  assert.equal(res.aborted, true);
  assert.equal(res.complete, false);
  assert.equal(res.verdictP99, null);
});

test('fix3: gateMeasure abort during settle (default sleep) resolves aborted', async () => {
  const ac = new AbortController();
  const p = gateMeasure({ settleMs: 60000, windowMs: 1, signal: ac.signal });
  setTimeout(() => ac.abort(), 10);
  const res = await p;
  assert.equal(res.aborted, true);
  assert.equal(res.verdictP99, null);
});

test('fix4/12: observeLongFrames ring buffer, dropped count, confirmed status', () => {
  const original = globalThis.PerformanceObserver;
  const instances = [];
  class FakePO {
    constructor(cb) { this.cb = cb; instances.push(this); }
    observe() {}
    disconnect() {}
  }
  globalThis.PerformanceObserver = FakePO;
  try {
    const o = observeLongFrames(undefined, { maxEntries: 3 });
    // Accepted by the observer but no real data yet: provisional, and the
    // honest status must NOT claim confirmed support (the Node issue).
    assert.equal(o.status.loaf, 'provisional');
    assert.equal(o.status.longtask, 'provisional');
    const feed = (kind, durations) => {
      const po = instances[kind === 'loaf' ? 0 : 1];
      po.cb({ getEntries: () => durations.map((d, i) => ({ startTime: i, duration: d, blockingDuration: 0 })) });
    };
    feed('loaf', [10, 200, 30, 40, 50]); // 5 entries, cap 3
    assert.equal(o.entries.length, 3);
    assert.equal(o.droppedCount(), 2);
    assert.equal(o.status.loaf, 'confirmed');
    assert.equal(o.summary().loaf, 3);
    assert.equal(o.summary().worstLoafMs, 50); // reduce-based, no spread blowup
    o.disconnect();
  } finally {
    globalThis.PerformanceObserver = original;
  }
});

test('fix4: observeLongFrames summary handles very many entries safely', () => {
  const original = globalThis.PerformanceObserver;
  const instances = [];
  class FakePO {
    constructor(cb) { this.cb = cb; instances.push(this); }
    observe() {}
    disconnect() {}
  }
  globalThis.PerformanceObserver = FakePO;
  try {
    const o = observeLongFrames(undefined, { maxEntries: 200000 });
    const many = Array.from({ length: 100000 }, (_, i) => ({ startTime: i, duration: i % 97, blockingDuration: 0 }));
    instances[0].cb({ getEntries: () => many });
    const s = o.summary();
    assert.equal(s.loaf, 100000);
    assert.equal(s.worstLoafMs, 96);
    o.disconnect();
  } finally {
    globalThis.PerformanceObserver = original;
  }
});

function fakeGL({ disjoint = false } = {}) {
  const calls = { created: 0, deleted: 0, beginQuery: 0, endQuery: 0 };
  return {
    calls,
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
    getExtension: () => ({ TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }),
    createQuery: () => ({ id: ++calls.created }),
    beginQuery: () => { calls.beginQuery++; },
    endQuery: () => { calls.endQuery++; },
    deleteQuery: () => { calls.deleted++; },
    getQueryParameter: (q, p) => (p === 0x8867 ? true : 5000000),
    getParameter: () => disjoint,
  };
}

test('fix2/8: WebGL2 timer releases queries (disjoint, double begin, success)', () => {
  // disjoint: poll returns null AND the query is deleted
  const glD = fakeGL({ disjoint: true });
  const tD = createWebGL2Timer(glD);
  tD.begin(); tD.end();
  assert.equal(tD.poll(), null);
  assert.equal(glD.calls.deleted, 1);
  assert.equal(tD.poll(), null); // already released: stays null, no double delete
  assert.equal(glD.calls.deleted, 1);

  // double begin: previous query released, second one usable
  const gl2 = fakeGL();
  const t2 = createWebGL2Timer(gl2);
  t2.begin(); t2.begin();
  assert.equal(gl2.calls.deleted, 1);
  t2.end();
  assert.equal(t2.poll(), 5); // 5,000,000 ns = 5 ms
  assert.equal(gl2.calls.deleted, 2);

  // end() before begin(): no stray endQuery, no throw
  const gl3 = fakeGL();
  const t3 = createWebGL2Timer(gl3);
  t3.end();
  assert.equal(gl3.calls.endQuery, 0);
  assert.equal(t3.poll(), null);
});

test('round3: WebGL2 timer poll returns null (never NaN) on a non-finite result', () => {
  // A torn-down context / broken driver can hand back undefined for
  // QUERY_RESULT; undefined / 1e6 is NaN, and a NaN elapsed time is a
  // bogus measurement value. poll() must release the query and say null.
  const gl = fakeGL();
  gl.getQueryParameter = (q, p) => (p === 0x8867 ? true : undefined);
  const t = createWebGL2Timer(gl);
  t.begin(); t.end();
  assert.equal(t.poll(), null);
  assert.equal(gl.calls.deleted, 1); // released, not leaked
  assert.equal(t.poll(), null);
  assert.equal(gl.calls.deleted, 1); // no double delete
});

function fakeGPUDevice({ throwOnRange = false } = {}) {
  const state = { unmap: 0, destroyed: [] };
  let bufIdx = 0;
  const device = {
    features: { has: () => true },
    createQuerySet: () => ({ destroy: () => state.destroyed.push('querySet') }),
    createBuffer: () => {
      const name = bufIdx++ === 0 ? 'resolveBuffer' : 'readBuffer';
      return {
        mapAsync: async () => {},
        getMappedRange: () => {
          if (throwOnRange) throw new Error('range fail');
          const b = new ArrayBuffer(16);
          const v = new BigUint64Array(b);
          v[0] = 1000n; v[1] = 3000n;
          return b;
        },
        unmap: () => { state.unmap++; },
        destroy: () => state.destroyed.push(name),
      };
    },
  };
  return { device, state };
}
const fakeEncoder = { resolveQuerySet: () => {}, copyBufferToBuffer: () => {} };

test('fix7: WebGPU timer unmaps on getMappedRange throw; dispose destroys all', async () => {
  const ok = fakeGPUDevice();
  const tOk = createWebGPUTimer(ok.device);
  assert.equal(await tOk.resolve(fakeEncoder), 0.002); // (3000-1000) ns
  assert.equal(ok.state.unmap, 1);
  tOk.dispose();
  assert.deepEqual([...ok.state.destroyed].sort(), ['querySet', 'readBuffer', 'resolveBuffer']);
  assert.equal(await tOk.resolve(fakeEncoder), null); // after dispose
  tOk.dispose(); // idempotent
  assert.equal(ok.state.destroyed.length, 3);

  const bad = fakeGPUDevice({ throwOnRange: true });
  const tBad = createWebGPUTimer(bad.device);
  assert.equal(await tBad.resolve(fakeEncoder), null);
  assert.equal(bad.state.unmap, 1); // finally ran despite the throw
});

test('fix9: attachKaloBench(null) falls back instead of throwing', () => {
  const a = attachKaloBench(null);
  assert.equal(a.delegated, false);
  assert.equal(a.stats(), null);
  const b = attachKaloBench(undefined);
  assert.equal(b.delegated, false);
});

const AUDIT_TOOL = new URL('../tools/bundle-audit.mjs', import.meta.url).pathname;
const runAudit = (args) => spawnSync(process.execPath, [AUDIT_TOOL, ...args], { encoding: 'utf8' });

test('fix1/10: bundle-audit on a file target -> clean exit 2, no stack trace', () => {
  const d = mkdtempSync(join(tmpdir(), 'perfkit-audit-'));
  try {
    const f = join(d, 'x.js');
    writeFileSync(f, 'x'.repeat(10));
    const r = runAudit([f]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /not a directory/);
    assert.ok(!/^\s+at /m.test(r.stderr), 'no stack trace frames');
    const missing = runAudit([join(d, 'no-such-dir')]);
    assert.equal(missing.status, 2);
    assert.ok(!/^\s+at /m.test(missing.stderr));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('fix1: bundle-audit survives broken symlink and symlink cycle', () => {
  const d = mkdtempSync(join(tmpdir(), 'perfkit-audit-'));
  try {
    writeFileSync(join(d, 'x.js'), 'x'.repeat(2048));
    symlinkSync(join(d, 'missing-target.js'), join(d, 'broken.js')); // ENOENT
    symlinkSync(d, join(d, 'loop')); // directory cycle
    const r = runAudit([d, '--json']);
    assert.equal(r.status, 1); // completed, but NOT silently successful
    assert.ok(!/^\s+at /m.test(r.stderr), 'no stack trace frames');
    const report = JSON.parse(r.stdout);
    assert.equal(report.fileCount, 1);
    assert.equal(report.skipped.length, 2);
    assert.ok(report.warnings.some((w) => w.includes('skipped')));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('fix10: bundle-audit --limit-kb space form takes effect', () => {
  const d = mkdtempSync(join(tmpdir(), 'perfkit-audit-'));
  try {
    writeFileSync(join(d, 'x.js'), 'x'.repeat(100));
    const space = runAudit([d, '--json', '--limit-kb', '1']);
    assert.equal(space.status, 0);
    assert.equal(JSON.parse(space.stdout).limitBytes, 1024);
    const eq = runAudit([d, '--json', '--limit-kb=2']);
    assert.equal(JSON.parse(eq.stdout).limitBytes, 2048);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// --- Commander decisions (2026-12-07): PERFKIT-01 judgement items 1-3 ---

test('decision3: percentileOfSorted on empty array returns null, never NaN', () => {
  for (const q of [0, 0.5, 0.99, 1]) {
    assert.equal(percentileOfSorted([], q), null);
  }
  // null is distinguishable and supports an explicit fallback via ??
  assert.equal(percentileOfSorted([], 0.5) ?? -1, -1);
  // computeStats on real data is unaffected and still returns numbers
  const st = computeStats([10, 20, 30]);
  assert.equal(typeof st.p50, 'number');
  assert.ok(Number.isFinite(st.p50) && Number.isFinite(st.p99));
});

test('decision1/2: bundle-audit counts .mjs and resolves initial refs by path', () => {
  const d = mkdtempSync(join(tmpdir(), 'perfkit-audit-'));
  try {
    mkdirSync(join(d, 'assets'));
    mkdirSync(join(d, 'other'));
    mkdirSync(join(d, 'sub'));
    writeFileSync(join(d, 'assets', 'app.js'), 'a'.repeat(1000));
    writeFileSync(join(d, 'other', 'app.js'), 'b'.repeat(5000)); // same basename, NOT referenced
    writeFileSync(join(d, 'sub', 'mod.mjs'), 'm'.repeat(2000));
    writeFileSync(
      join(d, 'index.html'),
      '<script type="module" src="/assets/app.js"></script>' +
        '<script src="./sub/mod.mjs"></script>' +
        '<script src="https://cdn.example.com/assets/app.js"></script>',
    );
    const r = runAudit([d, '--json']);
    assert.equal(r.status, 0);
    const report = JSON.parse(r.stdout);
    assert.equal(report.fileCount, 3); // the .mjs file is counted
    assert.equal(report.totalBytes, 8000);
    // Strict path resolution: only assets/app.js + sub/mod.mjs are initial;
    // other/app.js must NOT be counted via its basename, and the external
    // CDN reference must not match anything local.
    assert.equal(report.initialBytes, 3000);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// --- Perfecting round 2 (2026-12-07): regressions for audit-2 findings ---

test('fix13: gateMeasure sanitizes windowCount 0 / negative / fractional', async () => {
  const sleep = async () => {};
  const good = async () => computeStats([10, 20, 30]);
  // windowCount 0 previously reported complete:true with verdict -Infinity
  const r0 = await gateMeasure({ settleMs: 0, windowMs: 0, windowCount: 0, sleep, collectWindow: good });
  assert.equal(r0.complete, true);
  assert.equal(r0.windows.length, 2); // fell back to the canonical 2
  assert.ok(Number.isFinite(r0.verdictP99));
  const rNeg = await gateMeasure({ settleMs: 0, windowMs: 0, windowCount: -3, sleep, collectWindow: good });
  assert.equal(rNeg.windows.length, 2);
  assert.equal(rNeg.complete, true);
  const rFrac = await gateMeasure({ settleMs: 0, windowMs: 0, windowCount: 2.9, sleep, collectWindow: good });
  assert.equal(rFrac.windows.length, 2); // floored
  assert.equal(rFrac.complete, true);
});

test('fix13: gateMeasure sanitizes negative / non-finite durations to defaults', async () => {
  const sleep = async () => {};
  const good = async () => computeStats([10, 20, 30]);
  const r = await gateMeasure({ settleMs: -5, windowMs: NaN, sleep, collectWindow: good });
  assert.equal(r.settleMs, 9000);
  assert.equal(r.windowMs, 20000);
  assert.equal(r.complete, true);
  // valid shortened values pass through unchanged
  const r2 = await gateMeasure({ settleMs: 0, windowMs: 0, sleep, collectWindow: good });
  assert.equal(r2.settleMs, 0);
  assert.equal(r2.windowMs, 0);
});

test('fix14: attachKaloBench with a partial surface falls back, never throws', () => {
  const partial = { __kaloBench: { reset() {}, samples: () => 3 } }; // no report()
  const a = attachKaloBench(partial);
  assert.equal(a.delegated, false);
  assert.equal(a.stats(), null); // fallback recorder, empty
  assert.equal(a.samples(), 0);
  a.reset(); // must not throw
});

test('fix15: WebGPU timer returns null on out-of-order timestamps', async () => {
  const backwards = {
    features: { has: () => true },
    createQuerySet: () => ({ destroy() {} }),
    createBuffer: () => ({
      mapAsync: async () => {},
      getMappedRange: () => {
        const b = new ArrayBuffer(16);
        const v = new BigUint64Array(b);
        v[0] = 3000n; v[1] = 1000n; // end BEFORE start
        return b;
      },
      unmap: () => {},
      destroy: () => {},
    }),
  };
  const t = createWebGPUTimer(backwards);
  assert.equal(await t.resolve(fakeEncoder), null);
  t.dispose();
});

test('B1 regression: WebGPU buffer usage flags carry the real QUERY_RESOLVE (0x0200)', async () => {
  // GPUBufferUsage (WebGPU spec): MAP_READ=0x0001, COPY_SRC=0x0004,
  // COPY_DST=0x0008, QUERY_RESOLVE=0x0200. The kit once used 0x0008 —
  // COPY_DST, not QUERY_RESOLVE — for the resolve buffer, so on a real
  // GPU resolveQuerySet failed validation and every measurement read
  // back as 0 ms (mini rehearsal B1, 2026-12-07). Pin the exact values.
  const usages = [];
  const recording = {
    features: { has: () => true },
    createQuerySet: () => ({ destroy() {} }),
    createBuffer: (d) => {
      usages.push(d.usage);
      return {
        mapAsync: async () => {},
        getMappedRange: () => {
          const b = new ArrayBuffer(16);
          const v = new BigUint64Array(b);
          v[0] = 1000n; v[1] = 3000n;
          return b;
        },
        unmap: () => {},
        destroy: () => {},
      };
    },
  };
  const t = createWebGPUTimer(recording);
  assert.equal(usages.length, 2);
  assert.equal(usages[0], 0x0200 | 0x0004); // resolve buffer: QUERY_RESOLVE | COPY_SRC
  assert.equal(usages[1], 0x0001 | 0x0008); // read buffer: MAP_READ | COPY_DST
  assert.equal(await t.resolve(fakeEncoder), 0.002);
  assert.equal(t.lastError(), null); // a clean run records no error
  t.dispose();
});

test('B1 regression: a captured validation error makes resolve() return null + lastError', async () => {
  // The timestamps themselves look fine (2000 ns delta), but the device
  // reports a validation error through the error scope: the measurement
  // must be reported as invalid (null), never as a plausible number.
  const scoped = {
    features: { has: () => true },
    createQuerySet: () => ({ destroy() {} }),
    createBuffer: () => ({
      mapAsync: async () => {},
      getMappedRange: () => {
        const b = new ArrayBuffer(16);
        const v = new BigUint64Array(b);
        v[0] = 1000n; v[1] = 3000n;
        return b;
      },
      unmap: () => {},
      destroy: () => {},
    }),
    pushErrorScope: () => {},
    popErrorScope: async () => ({ message: "usage doesn't include BufferUsage::QueryResolve" }),
  };
  const t = createWebGPUTimer(scoped);
  assert.equal(await t.resolve(fakeEncoder), null);
  assert.match(t.lastError(), /QueryResolve/);
  t.dispose();
});

test('B2 regression: resolve() yields before requesting the map (submit window)', async () => {
  // On a real GPU a buffer with a pending map may not be used in a
  // submit ("used in submit while mapped"), so resolve() must not call
  // mapAsync synchronously: it records the commands, yields one
  // microtask so the caller can submit, and only then requests the map
  // (mini rehearsal B2, 2026-12-07 — measured on real hardware).
  let mapRequested = false;
  const device = {
    features: { has: () => true },
    createQuerySet: () => ({ destroy() {} }),
    createBuffer: () => ({
      mapAsync: async () => { mapRequested = true; },
      getMappedRange: () => {
        const b = new ArrayBuffer(16);
        const v = new BigUint64Array(b);
        v[0] = 1000n; v[1] = 4000n;
        return b;
      },
      unmap: () => {},
      destroy: () => {},
    }),
  };
  const t = createWebGPUTimer(device);
  const p = t.resolve(fakeEncoder);
  assert.equal(mapRequested, false); // not yet: the caller's submit goes first
  assert.equal(await p, 0.003);
  assert.equal(mapRequested, true);
  t.dispose();
});

test('round3: gateMeasure honours an abort landing during the final window', async () => {
  // A collectWindow that ignores the signal (e.g. a host-fed recorder
  // path) can return a full set of windows after the caller cancelled.
  // The documented contract is aborted:true / complete:false / no
  // verdict — a cancelled run must never produce a judgement value.
  const good = { n: 10, avg: 16, p50: 16, p95: 20, p99: 21, max: 22, fpsFromAvg: 62.5 };
  const ac = new AbortController();
  let calls = 0;
  const res = await gateMeasure({
    settleMs: 0,
    windowMs: 0,
    windowCount: 2,
    sleep: async () => {},
    collectWindow: async () => { calls++; if (calls === 2) ac.abort(); return good; },
    signal: ac.signal,
  });
  assert.equal(res.windows.length, 2); // both windows did return data
  assert.equal(res.aborted, true);
  assert.equal(res.complete, false);
  assert.equal(res.verdictP99, null); // NOT 21 from the collected windows
});

test('fix16: observeLongFrames survives a throwing onEntry callback', () => {
  const saved = globalThis.PerformanceObserver;
  const delivered = [];
  globalThis.PerformanceObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() {
      this.cb({ getEntries: () => [{ startTime: 1, duration: 60, blockingDuration: 10 }] });
    }
    disconnect() {}
  };
  try {
    const obs = observeLongFrames(() => { throw new Error('consumer boom'); });
    assert.equal(obs.status.loaf, 'confirmed'); // entry still recorded
    assert.equal(obs.summary().loaf, 1);
    obs.disconnect();
    delivered.push('ok');
  } finally {
    globalThis.PerformanceObserver = saved;
  }
  assert.deepEqual(delivered, ['ok']);
});

test('fuzz: computeStats / percentile invariants over 10000 random inputs', () => {
  // Deterministic PRNG (mulberry32) so the run is reproducible.
  let seed = 0x9e3779b9;
  const rnd = () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let iter = 0; iter < 10000; iter++) {
    const n = 1 + Math.floor(rnd() * 200);
    const arr = Array.from({ length: n }, () => Math.floor(rnd() * 100000) / 100);
    const s = computeStats(arr);
    assert.ok(s !== null);
    const min = Math.min(...arr);
    const max = Math.max(...arr);
    assert.ok(s.avg >= min - 1e-9 && s.avg <= max + 1e-9, 'avg within [min,max]');
    assert.ok(s.p50 <= s.p95 && s.p95 <= s.p99 && s.p99 <= s.max, 'percentile order');
    assert.equal(s.max, Math.round(max * 1000) / 1000);
    assert.equal(s.n, n);
    assert.equal(s.invalid, 0);
    // percentile monotonic in q on the sorted array
    const sorted = [...arr].sort((a, b) => a - b);
    let prev = -Infinity;
    for (const q of [0, 0.25, 0.5, 0.9, 0.99, 1]) {
      const v = percentileOfSorted(sorted, q);
      assert.ok(v >= prev && v >= min && v <= max, 'percentile monotonic + in range');
      prev = v;
    }
    // p50 lies in the middle half of the data range indices
    assert.ok(s.p50 >= sorted[Math.floor(n * 0.5)] - 1e-9);
  }
  // invalid-heavy fuzz: never throws, stats only from valid samples
  for (let iter = 0; iter < 1000; iter++) {
    const junk = [NaN, Infinity, -Infinity, -1, 'x', null, undefined, {}, 5, 15];
    const s = computeStats(junk);
    assert.ok(s !== null);
    assert.equal(s.n, 2);
    assert.equal(s.invalid, 8);
    assert.equal(s.avg, 10);
  }
});
