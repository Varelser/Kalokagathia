// GPUTIMER-02-WEBGL2 dedicated test: per-span WebGL2 timing
// (multi-span ring manager in lib/perfKit/perf-kit.ts).
//   (a) behavioural tests of createWebGL2SpanTimer against a
//       fake GL (flatness contract, disjoint drop, invalid
//       values, suspend/resume segmentation, ring saturation);
//   (b) the module-level diag wiring (unarmed = zero GL calls),
//       the dedicated gate that conditions the arm (closed =
//       arm refused, nothing issued), and the pass-timing
//       snapshot's WebGL2 entries;
//   (c) source pins for the wiring call sites.
// Run via Node's type stripping (Node v24), like perf-kit.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

// WebGPU enum globals lib/gpuTimestampDiag.ts (imported by
// perf-kit) reads when a timer is built. Complete spec value
// sets (all GPUBufferUsage flags, both GPUMapMode flags): a
// partial stub makes tsc report the missing members as possibly
// undefined wherever this file is in scope (the 35-error
// artifact recorded in the manifest), so keep the sets whole.
globalThis.GPUBufferUsage = {
  MAP_READ: 0x0001, MAP_WRITE: 0x0002, COPY_SRC: 0x0004,
  COPY_DST: 0x0008, INDEX: 0x0010, VERTEX: 0x0020,
  UNIFORM: 0x0040, STORAGE: 0x0080, INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
};
globalThis.GPUMapMode = { READ: 0x0001, WRITE: 0x0002 };

const perfKit = await import('../lib/perfKit/perf-kit.ts');

const CWD = process.cwd();
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');
const count = (haystack, needle) => haystack.split(needle).length - 1;

// ---------------------------------------------------------------------------
// Fake GL
// ---------------------------------------------------------------------------

function makeFakeGL({ ext = true, disjoint = false } = {}) {
  const calls = {
    getExtension: 0, createQuery: 0, beginQuery: 0, endQuery: 0,
    deleteQuery: 0, getQueryParameter: 0, getParameter: 0,
  };
  const created = []; // query objects in creation order
  const records = new Map(); // query -> { available, resultNs }
  const gl = {
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
    calls,
    created,
    getExtension(name) {
      calls.getExtension++;
      if (!ext || name !== 'EXT_disjoint_timer_query_webgl2') return null;
      return { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };
    },
    createQuery() {
      calls.createQuery++;
      const q = { id: created.length + 1 };
      created.push(q);
      records.set(q, { available: false, resultNs: 0 });
      return q;
    },
    beginQuery() { calls.beginQuery++; },
    endQuery() { calls.endQuery++; },
    deleteQuery(q) { calls.deleteQuery++; records.delete(q); },
    getParameter() { calls.getParameter++; return disjoint; },
    getQueryParameter(q, pname) {
      calls.getQueryParameter++;
      const rec = records.get(q);
      if (!rec) return pname === gl.QUERY_RESULT_AVAILABLE ? true : 0;
      return pname === gl.QUERY_RESULT_AVAILABLE ? rec.available : rec.resultNs;
    },
    // Test helper: mark the i-th created query complete.
    complete(i, resultNs) {
      const rec = records.get(created[i]);
      if (rec) { rec.available = true; rec.resultNs = resultNs; }
    },
    completeAll(resultNs) {
      for (const q of created) {
        const rec = records.get(q);
        if (rec) { rec.available = true; rec.resultNs = resultNs; }
      }
    },
  };
  return gl;
}

// ---------------------------------------------------------------------------
// (b1) Module wiring while unarmed — must run before any arm in
// this file: every entry point is a no-op with zero GL calls.
// ---------------------------------------------------------------------------

test('module wiring is inert while unarmed', () => {
  const gl = makeFakeGL();
  assert.equal(perfKit.webGL2SpanDiagArmed(), false);
  perfKit.beginWebGL2SpanFrame(gl);
  perfKit.beginWebGL2Span('webgl2.sort');
  perfKit.endWebGL2Span();
  assert.equal(perfKit.suspendWebGL2Span(), null);
  assert.equal(gl.calls.getExtension, 0);
  assert.equal(gl.calls.createQuery, 0);
  assert.equal(gl.calls.beginQuery, 0);
  assert.equal(perfKit.getWebGL2SpanState(), null);
  // Snapshot still lists the WebGL2 labels, unwired (n = 0).
  const snap = perfKit.buildPassTimingSnapshot();
  assert.equal(snap.entries.get('webgl2.sort').n, 0);
  assert.equal(snap.entries.get('webgl2.postfx').path, 'webgl2');
});

// ---------------------------------------------------------------------------
// (b1b) The dedicated gate (diagnostic gate form, 2026-12-11):
// the arm is conditioned on the gate flag (?gt02=1, a surface
// separate from ?diag=1, default closed). With the gate closed
// an arm request is refused and no span boundary can be issued —
// this is the structural zero the premise re-registration
// claims for production and ?diag=1 measurement surfaces.
// ---------------------------------------------------------------------------

test('gate closed: an arm request is refused and issues nothing', () => {
  // No location at all (non-browser context): gate closed.
  assert.equal(perfKit.webGL2SpanGateOpen(), false);
  // The ?diag=1 surface alone does not open the gate.
  globalThis.location = { search: '?diag=1' };
  try {
    assert.equal(perfKit.webGL2SpanGateOpen(), false);
    assert.equal(perfKit.armWebGL2SpanDiag(), false);
    assert.equal(perfKit.webGL2SpanDiagArmed(), false);
    const gl = makeFakeGL();
    perfKit.beginWebGL2SpanFrame(gl);
    perfKit.beginWebGL2Span('webgl2.sort');
    perfKit.endWebGL2Span();
    assert.equal(perfKit.suspendWebGL2Span(), null);
    perfKit.resumeWebGL2Span('webgl2.sort');
    assert.equal(gl.calls.getExtension, 0);
    assert.equal(gl.calls.createQuery, 0);
    assert.equal(gl.calls.beginQuery, 0);
    assert.equal(gl.calls.endQuery, 0);
    assert.equal(gl.calls.getQueryParameter, 0);
    assert.equal(perfKit.getWebGL2SpanState(), null);
    const snap = perfKit.buildPassTimingSnapshot();
    assert.equal(snap.entries.get('webgl2.sort').n, 0);
    assert.equal(snap.entries.get('webgl2.sim-core').n, 0);
  } finally {
    delete globalThis.location;
    perfKit.disarmWebGL2SpanDiag();
  }
});

// ---------------------------------------------------------------------------
// (a) Span timer behaviour against the fake GL
// ---------------------------------------------------------------------------

test('unsupported without the extension (and with null gl)', () => {
  const gl = makeFakeGL({ ext: false });
  const timer = perfKit.createWebGL2SpanTimer(gl);
  assert.equal(timer.supported, false);
  assert.equal(timer.beginSpan('webgl2.sort'), false);
  assert.equal(gl.calls.createQuery, 0);
  assert.equal(perfKit.createWebGL2SpanTimer(null).supported, false);
});

test('a span lands only once its result is available', () => {
  const gl = makeFakeGL();
  const timer = perfKit.createWebGL2SpanTimer(gl);
  assert.equal(timer.supported, true);
  timer.poll(1);
  assert.equal(timer.beginSpan('webgl2.sort'), true);
  assert.equal(timer.endSpan(), true);
  timer.poll(2); // not yet available — nothing lands
  assert.equal(timer.sectionStats().get('webgl2.sort'), undefined);
  gl.complete(0, 5_000_000); // 5 ms
  timer.poll(2);
  const stats = timer.sectionStats().get('webgl2.sort');
  assert.equal(stats.n, 1);
  assert.equal(stats.avgMs, 5);
  assert.equal(stats.emaMs, 5);
  assert.equal(stats.dropped, 0);
  assert.equal(stats.updatedFrame, 1); // frame the span began in
  const landings = timer.landings();
  assert.equal(landings.length, 1);
  assert.deepEqual(landings[0], { frame: 1, label: 'webgl2.sort', ms: 5 });
  // Cost reduction (2026-12-11): the query object is NOT
  // deleted on collection — it is recycled for the next span
  // (createQuery does not run again) and released at dispose.
  assert.equal(gl.calls.deleteQuery, 0);
  assert.equal(timer.beginSpan('webgl2.sort'), true);
  assert.equal(gl.calls.createQuery, 1);
  assert.equal(timer.endSpan(), true);
  timer.dispose();
  assert.equal(gl.calls.deleteQuery, 1);
});

test('labels collect independently; EMA follows the fixed alpha', () => {
  const gl = makeFakeGL();
  const timer = perfKit.createWebGL2SpanTimer(gl);
  timer.poll(1);
  timer.beginSpan('webgl2.sort'); timer.endSpan();
  timer.beginSpan('webgl2.pyro'); timer.endSpan();
  timer.beginSpan('webgl2.sort'); timer.endSpan();
  gl.complete(0, 10_000_000);
  gl.complete(1, 2_000_000);
  gl.complete(2, 20_000_000);
  timer.poll(2);
  const sort = timer.sectionStats().get('webgl2.sort');
  assert.equal(sort.n, 2);
  assert.equal(sort.avgMs, 15);
  assert.equal(sort.emaMs, 12); // 10 + 0.2 * (20 - 10)
  assert.equal(sort.maxMs, 20);
  assert.equal(timer.sectionStats().get('webgl2.pyro').avgMs, 2);
});

test('disjoint results are dropped, never landed', () => {
  const gl = makeFakeGL({ disjoint: true });
  const timer = perfKit.createWebGL2SpanTimer(gl);
  timer.poll(1);
  timer.beginSpan('webgl2.aux'); timer.endSpan();
  gl.complete(0, 3_000_000);
  timer.poll(2);
  const stats = timer.sectionStats().get('webgl2.aux');
  assert.equal(stats.n, 0);
  assert.equal(stats.dropped, 1);
  assert.equal(timer.landings().length, 0);
});

test('invalid results (negative) are dropped', () => {
  const gl = makeFakeGL();
  const timer = perfKit.createWebGL2SpanTimer(gl);
  timer.poll(1);
  timer.beginSpan('webgl2.aux'); timer.endSpan();
  gl.complete(0, -5);
  timer.poll(2);
  const stats = timer.sectionStats().get('webgl2.aux');
  assert.equal(stats.n, 0);
  assert.equal(stats.dropped, 1);
});

test('flatness contract: nested begin and stray end are rejected', () => {
  const gl = makeFakeGL();
  const timer = perfKit.createWebGL2SpanTimer(gl);
  timer.poll(1);
  assert.equal(timer.beginSpan('webgl2.sim-core'), true);
  assert.equal(timer.beginSpan('webgl2.cellbuild'), false); // nested
  assert.equal(timer.contractViolations(), 1);
  assert.equal(gl.calls.beginQuery, 1); // the rejection touched no GL
  assert.equal(timer.endSpan(), true);
  assert.equal(timer.endSpan(), false); // stray end
  assert.equal(timer.contractViolations(), 2);
  gl.completeAll(1_000_000);
  timer.poll(2);
  // The outer span survived the rejected nested begin.
  assert.equal(timer.sectionStats().get('webgl2.sim-core').n, 1);
  assert.equal(timer.sectionStats().get('webgl2.cellbuild'), undefined);
});

test('suspend/resume segments the outer span around a nested driver', () => {
  const gl = makeFakeGL();
  const timer = perfKit.createWebGL2SpanTimer(gl);
  timer.poll(7);
  timer.beginSpan('webgl2.sim-core');
  const outer = timer.suspendSpan();
  assert.equal(outer, 'webgl2.sim-core');
  timer.beginSpan('webgl2.cellbuild');
  timer.endSpan();
  timer.resumeSpan(outer);
  timer.endSpan();
  gl.complete(0, 4_000_000); // sim-core segment 1
  gl.complete(1, 1_000_000); // cellbuild
  gl.complete(2, 6_000_000); // sim-core segment 2
  timer.poll(8);
  const core = timer.sectionStats().get('webgl2.sim-core');
  assert.equal(core.n, 2); // two segments, one frame
  assert.equal(core.avgMs, 5);
  assert.equal(timer.sectionStats().get('webgl2.cellbuild').n, 1);
  // Per-frame total is the sum of the same-frame landings.
  const frameTotal = timer.landings()
    .filter((l) => l.frame === 7 && l.label === 'webgl2.sim-core')
    .reduce((a, l) => a + l.ms, 0);
  assert.equal(frameTotal, 10);
  // suspend with nothing open is a quiet null.
  assert.equal(timer.suspendSpan(), null);
});

test('ring saturation drops and counts instead of growing', () => {
  const gl = makeFakeGL();
  const timer = perfKit.createWebGL2SpanTimer(gl);
  timer.poll(1);
  const cap = perfKit.WEBGL2_SPAN_RING_CAPACITY;
  for (let i = 0; i < cap; i++) {
    assert.equal(timer.beginSpan('webgl2.sort'), true);
    assert.equal(timer.endSpan(), true);
  }
  assert.equal(timer.beginSpan('webgl2.sort'), false);
  assert.equal(timer.sectionStats().get('webgl2.sort').dropped, 1);
  gl.completeAll(1_000_000);
  timer.poll(2);
  assert.equal(timer.sectionStats().get('webgl2.sort').n, cap);
});

test('dispose releases outstanding queries and is idempotent', () => {
  const gl = makeFakeGL();
  const timer = perfKit.createWebGL2SpanTimer(gl);
  timer.poll(1);
  timer.beginSpan('webgl2.sort'); timer.endSpan();
  timer.beginSpan('webgl2.pyro'); // still open at dispose
  timer.dispose();
  timer.dispose();
  assert.equal(gl.calls.deleteQuery, 2);
  assert.equal(timer.beginSpan('webgl2.sort'), false);
});

// ---------------------------------------------------------------------------
// (b2) Module wiring while armed: frame head binds, spans land,
// snapshot and landings expose them.
// ---------------------------------------------------------------------------

test('module wiring lands spans into the snapshot while armed', () => {
  const gl = makeFakeGL();
  // The arm takes effect only with the dedicated gate open
  // (?gt02=1, a separate surface from ?diag=1).
  globalThis.location = { search: '?diag=1&gt02=1' };
  assert.equal(perfKit.webGL2SpanGateOpen(), true);
  assert.equal(perfKit.armWebGL2SpanDiag(), true);
  try {
    assert.equal(perfKit.webGL2SpanDiagArmed(), true);
    perfKit.beginWebGL2SpanFrame(gl); // frame 1: binds + polls
    perfKit.beginWebGL2Span('webgl2.sort');
    perfKit.endWebGL2Span();
    gl.complete(0, 8_000_000);
    perfKit.beginWebGL2SpanFrame(gl); // frame 2: collects
    const snap = perfKit.buildPassTimingSnapshot();
    const entry = snap.entries.get('webgl2.sort');
    assert.equal(entry.n, 1);
    assert.equal(entry.avgMs, 8);
    assert.equal(entry.path, 'webgl2');
    const landings = perfKit.readPassTimingLandings()
      .filter((l) => l.label === 'webgl2.sort');
    assert.equal(landings.length, 1);
    assert.equal(landings[0].actualGpuMs, 8);
  } finally {
    perfKit.disarmWebGL2SpanDiag();
    delete globalThis.location;
  }
  assert.equal(perfKit.getWebGL2SpanState(), null);
});

// ---------------------------------------------------------------------------
// (c) Source pins for the wiring
// ---------------------------------------------------------------------------

test('wiring source pins', () => {
  const scene = read('components/sceneGpgpuSystem.tsx');
  assert.ok(scene.includes('beginWebGL2SpanFrame(glCtx.getContext()'));
  assert.equal(count(scene, "beginWebGL2Span('webgl2.sim-core')"), 1);
  assert.equal(count(scene, "beginWebGL2Span('webgl2.fluid-flip')"), 2);
  assert.equal(count(scene, "beginWebGL2Span('webgl2.pyro')"), 1);
  assert.equal(count(scene, "beginWebGL2Span('webgl2.aux')"), 7); // 7 = 6 + 1 (U4-5 whitewater groups span, 2026-12-22); 6 = 5 + 1 (#465 whitewater separation span, 2026-12-21)
  assert.equal(count(scene, "beginWebGL2Span('webgl2.sort')"), 2);
  assert.equal(count(scene, 'endWebGL2Span()'), 13); // 13 = 12 + 1 (U4-5, 2026-12-22); 12 = 11 + 1 (#465, 2026-12-21)
  // Every wrapped driver call is still present exactly once
  // (twice for the two depth-sort sites and the two aux-chain
  // levels).
  assert.equal(count(scene, 'runSimulationPasses({'), 1);
  assert.equal(count(scene, 'runFluidAdvectionPass({'), 1);
  assert.equal(count(scene, 'runFlip3dPasses({'), 1);
  assert.equal(count(scene, 'runPyroGridPasses({'), 1);
  assert.equal(count(scene, 'runReplicaStackPasses({'), 1);
  assert.equal(count(scene, 'runWhitewaterSimulationPasses({'), 1);
  assert.equal(count(scene, 'runAuxSimulationPasses({'), 1);
  assert.equal(count(scene, 'runAuxChainSimulationPasses({'), 2);
  // Base drift (PERF31 landed after this unit's base): the pool
  // site now calls the progressive repair form, the columns
  // site keeps the stock pass — one call site each, both still
  // wrapped by the sort span (premise frame record, 2026-12-11).
  assert.equal(count(scene, 'runDepthSortPass({'), 1);
  assert.equal(count(scene, 'runDepthSortPassProgressive({'), 1);

  const sim = read('components/gpgpuSimulationPasses.ts');
  assert.equal(count(sim, "beginWebGL2Span('webgl2.cellbuild')"), 1);
  assert.equal(count(sim, 'runGrainsCellSortPassTimed({'), 3);
  // No bare cell-sort call sites remain (the definition is the
  // only other occurrence of the plain name with an argument).
  assert.equal(count(sim, 'runGrainsCellSortPass({'), 0);

  const appScene = read('components/AppScene.tsx');
  assert.ok(appScene.includes('kit.armWebGL2SpanDiag()'));
  assert.ok(appScene.includes('kit.disarmWebGL2SpanDiag()'));

  const postFx = read('components/AppScenePostFx.tsx');
  assert.ok(postFx.includes("beginWebGL2Span('webgl2.postfx')"));
  assert.ok(postFx.includes('<PostFxSpanBegin />'));
  assert.ok(postFx.includes('<PostFxSpanEnd />'));
});
