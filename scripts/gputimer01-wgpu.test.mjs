// GPUTIMER-01-WGPU dedicated test: per-section WebGPU timing
// (C2 multi-slot extension).
//   (a) behavioural tests of GpuStepTimer against a fake device
//       (slot table, sampling rotation, section derivation,
//       absent vs dropped, ring saturation, invalid deltas);
//   (b) the PERFKIT pass-timing snapshot shape built on top;
//   (c) source pins for the webgpuCompute wiring.
// Run via Node's type stripping (Node v24), like perf-kit.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

// WebGPU enum globals the module reads when a timer is built.
globalThis.GPUBufferUsage = {
  MAP_READ: 0x0001, MAP_WRITE: 0x0002, COPY_SRC: 0x0004,
  COPY_DST: 0x0008, INDEX: 0x0010, VERTEX: 0x0020, UNIFORM: 0x0040,
  STORAGE: 0x0080, INDIRECT: 0x0100, QUERY_RESOLVE: 0x0200,
};
globalThis.GPUMapMode = { READ: 0x0001 };

const diag = await import('../lib/gpuTimestampDiag.ts');
const perfKit = await import('../lib/perfKit/perf-kit.ts');

const CWD = process.cwd();
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');

const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); };

// ---------------------------------------------------------------------------
// Fake device
// ---------------------------------------------------------------------------

function makeFakeDevice({ feature = true, hangMap = false } = {}) {
  const scripted = []; // BigUint64Array(16) frames, one per mapAsync
  const buffers = [];
  const querySets = [];
  const device = {
    features: { has: (f) => feature && f === 'timestamp-query' },
    createQuerySet: (desc) => { const qs = { __desc: desc }; querySets.push(qs); return qs; },
    createBuffer: (desc) => {
      const buf = {
        __desc: desc,
        mapState: 'unmapped',
        _data: new ArrayBuffer(desc.size),
        mapAsync: () => {
          if (hangMap) return new Promise(() => {});
          const frame = scripted.shift();
          if (frame) new BigUint64Array(buf._data).set(frame);
          buf.mapState = 'mapped';
          return Promise.resolve();
        },
        getMappedRange: () => buf._data,
        unmap: () => { buf.mapState = 'unmapped'; },
      };
      buffers.push(buf);
      return buf;
    },
  };
  return { device, scripted, buffers, querySets };
}

function makeEncoder() {
  const calls = [];
  return {
    calls,
    resolveQuerySet: (...a) => calls.push(['resolve', ...a]),
    copyBufferToBuffer: (...a) => calls.push(['copy', ...a]),
  };
}

/** Build a 16-slot timestamp frame from per-section durations
 *  (ms, in section order; null = section absent — its slots get
 *  a stale-but-plausible leftover that must be ignored). */
function frameFromDurations(durationsMs) {
  const times = new BigUint64Array(16);
  let t = 1_000_000_000n; // device-time-like base
  durationsMs.forEach((ms, i) => {
    const begin = t;
    const end = ms === null ? t + 123_000n : t + BigInt(Math.round(ms * 1e6));
    times[2 * i] = begin;
    times[2 * i + 1] = end;
    if (ms !== null) t = end;
  });
  return times;
}

function issueSection(timer, id) {
  if (id === 'flip' || id === 'dem' || id === 'mpm') {
    timer.sectionBeginWrites(id);
    timer.sectionEndWrites(id);
  } else {
    timer.sectionWrites(id);
  }
}

function issueTarget(timer) {
  const t = timer.activeTimingTarget();
  if (t === 'bracket') {
    timer.beginWrites();
    timer.endWrites();
  } else {
    issueSection(timer, t);
  }
}

/** Advance the sampling rotation by one step without issuing
 *  anything (resolveInto advances the target once per call
 *  and resolves nothing when nothing was issued). */
function advanceRotation(timer) {
  assert.equal(timer.resolveInto(makeEncoder()), false);
}

/** Drive the rotation until the given target is active. */
function rotateTo(timer, target) {
  for (let k = 0; k < 9; k++) {
    if (timer.activeTimingTarget() === target) return;
    advanceRotation(timer);
  }
  throw new Error(`target ${target} not reached`);
}

// ---------------------------------------------------------------------------
// (a) Timer behaviour
// ---------------------------------------------------------------------------

test('slot table: 8 sections, fixed slots 0..15, design labels', () => {
  const defs = diag.GPU_TIMESTAMP_SECTIONS;
  assert.equal(defs.length, 8);
  assert.deepEqual(defs.map((d) => d.id),
    ['fluid', 'flip', 'replica', 'fx', 'velocity', 'position', 'dem', 'mpm']);
  assert.deepEqual(defs.map((d) => d.label),
    ['webgpu.fluid', 'webgpu.flip', 'webgpu.replica', 'webgpu.fx',
     'webgpu.velocity', 'webgpu.position', 'webgpu.dem', 'webgpu.mpm']);
  const slots = defs.flatMap((d) => [d.beginSlot, d.endSlot]).sort((a, b) => a - b);
  assert.deepEqual(slots, Array.from({ length: 16 }, (_, i) => i));
});

test('createGpuStepTimer: null without the feature', () => {
  const { device } = makeFakeDevice({ feature: false });
  assert.equal(diag.createGpuStepTimer(device), null);
});

test('constructor: 18-query set (16 section slots + scratch pair), 128B resolve, 3 staging buffers', () => {
  const { device, buffers, querySets } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  assert.ok(timer);
  assert.equal(querySets.length, 1);
  // 16 section slots plus the dedicated scratch pair past
  // them (#433: non-target writes land in the scratch
  // pair so every pass carries valid writes). The resolve
  // still covers the 16 section slots only (128B below).
  assert.equal(diag.GPU_TIMESTAMP_SCRATCH_BEGIN_SLOT, 16);
  assert.equal(diag.GPU_TIMESTAMP_SCRATCH_END_SLOT, 17);
  assert.equal(querySets[0].__desc.count, 18);
  assert.equal(querySets[0].__desc.type, 'timestamp');
  assert.equal(buffers.length, 4); // 1 resolve + 3 staging
  const resolve = buffers.filter((b) => (b.__desc.usage & 0x0200) !== 0);
  assert.equal(resolve.length, 1);
  assert.equal(resolve[0].__desc.size, 128);
  assert.equal(resolve[0].__desc.usage, 0x0200 | 0x0004);
  const staging = buffers.filter((b) => (b.__desc.usage & 0x0001) !== 0);
  assert.equal(staging.length, 3);
  for (const s of staging) assert.equal(s.__desc.size, 128);
});

test('full cycle: every target lands in rotation; bracket and envelope derived', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  const durations = [0.10, 0.20, 0.05, 0.05, 1.00, 0.50, 0.30, 0.40];
  // One scripted frame per resolved step: 1 bracket step +
  // 8 section steps.
  for (let k = 0; k < 9; k++) scripted.push(frameFromDurations(durations));
  // Bracket step (the initial target): velocity begin +
  // position end, the legacy write points.
  assert.equal(timer.activeTimingTarget(), 'bracket');
  timer.beginWrites();
  timer.endWrites();
  let enc = makeEncoder();
  assert.equal(timer.resolveInto(enc), true);
  const resolve = enc.calls.find((c) => c[0] === 'resolve');
  assert.equal(resolve[2], 0); // firstQuery
  assert.equal(resolve[3], 16); // queryCount
  const copy = enc.calls.find((c) => c[0] === 'copy');
  assert.equal(copy[5], 128); // bytes
  timer.poll();
  await flush();
  // Section steps in pipeline order.
  const ids = ['fluid', 'flip', 'replica', 'fx', 'velocity', 'position', 'dem', 'mpm'];
  for (const id of ids) {
    assert.equal(timer.activeTimingTarget(), id);
    issueSection(timer, id);
    enc = makeEncoder();
    assert.equal(timer.resolveInto(enc), true);
    timer.poll();
    await flush();
  }
  const st = diag.getGpuTimestampDiagState();
  ids.forEach((id, i) => {
    assert.equal(st.sections[id].n, 1, id);
    assert.equal(st.sections[id].avgMs, durations[i], id);
    assert.equal(st.sections[id].emaMs, durations[i], id);
    assert.equal(st.sections[id].dropped, 0, id);
    assert.ok(st.sections[id].updatedFrame >= 1, id);
  });
  // Legacy bracket = position end − velocity begin = 1.00 + 0.50.
  assert.equal(st.step.n, 1);
  assert.equal(st.step.avgMs, 1.5);
  assert.equal(st.samples, 1);
  // Envelope: one sample per resolved step — the bracket
  // span (1.5) on the bracket step, each section's own
  // duration on its step.
  assert.equal(st.envelope.n, 9);
  assert.equal(st.envelope.maxMs, 1.5);
  // Landing log carries every section once.
  const landings = diag.getGpuTimestampLandings();
  assert.equal(landings.length, 8);
  assert.deepEqual(landings.map((l) => l.section), ids);
  assert.equal(landings[4].label, 'webgpu.velocity');
  assert.equal(landings[4].ms, 1.0);
});

test('rotation: one target per step, non-target writes carry the scratch pair', () => {
  diag.resetGpuTimestampDiag();
  const { device } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  const SCRATCH_B = diag.GPU_TIMESTAMP_SCRATCH_BEGIN_SLOT;
  const SCRATCH_E = diag.GPU_TIMESTAMP_SCRATCH_END_SLOT;
  assert.equal(SCRATCH_B, 16);
  assert.equal(SCRATCH_E, 17);
  // Bracket step: the velocity / position calls carry one
  // edge each; every other section's writes land in the
  // scratch pair (valid writes that sample nothing), so
  // the step's measured samples stay capped at the
  // bracket's two edges.
  assert.equal(timer.activeTimingTarget(), 'bracket');
  const vw = timer.sectionWrites('velocity');
  assert.equal(vw.beginningOfPassWriteIndex, 8);
  assert.equal(vw.endOfPassWriteIndex, undefined);
  const pw = timer.sectionWrites('position');
  assert.equal(pw.beginningOfPassWriteIndex, undefined);
  assert.equal(pw.endOfPassWriteIndex, 11);
  const fw = timer.sectionWrites('fluid');
  assert.equal(fw.beginningOfPassWriteIndex, SCRATCH_B);
  assert.equal(fw.endOfPassWriteIndex, SCRATCH_E);
  assert.equal(timer.resolveInto(makeEncoder()), true);
  // Next step targets fluid with both edges; velocity
  // writes into the scratch pair.
  assert.equal(timer.activeTimingTarget(), 'fluid');
  const fw2 = timer.sectionWrites('fluid');
  assert.equal(fw2.beginningOfPassWriteIndex, 0);
  assert.equal(fw2.endOfPassWriteIndex, 1);
  const vw2 = timer.sectionWrites('velocity');
  assert.equal(vw2.beginningOfPassWriteIndex, SCRATCH_B);
  assert.equal(vw2.endOfPassWriteIndex, SCRATCH_E);
});

test('full wiring shape: every section called every step, only the target lands', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  const durations = [0.10, 0.20, 0.05, 0.05, 1.00, 0.50, 0.30, 0.40];
  for (let k = 0; k < 9; k++) scripted.push(frameFromDurations(durations));
  // The real wiring calls EVERY section's helpers on every
  // step (webgpuCompute's ts*Desc helpers); non-target
  // calls return scratch writes. Over a full rotation
  // cycle each section must still land exactly its own
  // sample, the bracket must land on its step, and the
  // scratch writes must not register as issued, sampled
  // or dropped for any section.
  const ids = ['fluid', 'flip', 'replica', 'fx', 'velocity', 'position', 'dem', 'mpm'];
  for (let step = 0; step < 9; step++) {
    for (const id of ids) issueSection(timer, id);
    assert.equal(timer.resolveInto(makeEncoder()), true, `step ${step}`);
    timer.poll();
    await flush();
  }
  const st = diag.getGpuTimestampDiagState();
  ids.forEach((id, i) => {
    assert.equal(st.sections[id].n, 1, id);
    assert.equal(st.sections[id].avgMs, durations[i], id);
    assert.equal(st.sections[id].dropped, 0, id);
  });
  assert.equal(st.step.n, 1);
  assert.equal(st.step.avgMs, 1.5);
  assert.equal(st.dropped, 0);
  assert.equal(diag.getGpuTimestampLandings().length, 8);
});

test('absent section: not sampled, not dropped; bracket still derived', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  scripted.push(frameFromDurations([null, null, null, null, 2.0, 1.0, null, null]));
  // Bracket step: the velocity / position calls carry the
  // bracket's edges only — no section is sampled.
  assert.equal(timer.activeTimingTarget(), 'bracket');
  timer.sectionWrites('velocity');
  timer.sectionWrites('position');
  assert.equal(timer.resolveInto(makeEncoder()), true);
  timer.poll();
  await flush();
  const st = diag.getGpuTimestampDiagState();
  assert.equal(st.sections.velocity, undefined); // bracket edges are not a section sample
  assert.equal(st.sections.fluid, undefined); // never landed, never dropped
  assert.equal(st.step.avgMs, 3.0);
  assert.equal(st.envelope.avgMs, 3.0); // the bracket span
  assert.equal(st.dropped, 0);
});

test('half-issued section: counted dropped, never read', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  scripted.push(frameFromDurations([null, null, null, null, 1.0, 1.0, null, null]));
  rotateTo(timer, 'dem');
  timer.sectionBeginWrites('dem'); // end never issued
  // A step with ONLY a half-issued section resolves nothing.
  assert.equal(timer.resolveInto(makeEncoder()), false);
  timer.poll();
  await flush();
  const st = diag.getGpuTimestampDiagState();
  assert.equal(st.sections.dem.n, 0);
  assert.equal(st.sections.dem.dropped, 1);
  // A full cycle later the same half-issuance counts again.
  rotateTo(timer, 'dem');
  timer.sectionBeginWrites('dem');
  assert.equal(timer.resolveInto(makeEncoder()), false);
  assert.equal(diag.getGpuTimestampDiagState().sections.dem.dropped, 2);
});

test('half-issued bracket: absent, not dropped (position pass may not run)', () => {
  diag.resetGpuTimestampDiag();
  const { device } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  // Bracket step where only the velocity begin is issued —
  // the shape of a scene whose position pass is replaced
  // (the DEM group owns the position update there). Nothing
  // resolves, nothing is dropped.
  assert.equal(timer.activeTimingTarget(), 'bracket');
  timer.beginWrites();
  assert.equal(timer.resolveInto(makeEncoder()), false);
  assert.equal(diag.getGpuTimestampDiagState().dropped, 0);
});

test('nothing issued: resolveInto is a no-op', () => {
  diag.resetGpuTimestampDiag();
  const { device } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  assert.equal(timer.resolveInto(makeEncoder()), false);
  assert.equal(diag.getGpuTimestampDiagState().dropped, 0);
});

test('ring saturation: 4th unresolved step drops, counted per section', async () => {
  diag.resetGpuTimestampDiag();
  const { device } = makeFakeDevice({ hangMap: true });
  const timer = diag.createGpuStepTimer(device);
  for (let k = 0; k < 3; k++) {
    issueTarget(timer);
    assert.equal(timer.resolveInto(makeEncoder()), true, `step ${k}`);
    timer.poll(); // maps hang: slots stay pending
  }
  const fourth = timer.activeTimingTarget();
  issueTarget(timer);
  assert.equal(timer.resolveInto(makeEncoder()), false);
  const st = diag.getGpuTimestampDiagState();
  assert.equal(st.dropped, 1);
  // The dropped step is counted on its own target's counter.
  assert.equal(st.sections[fourth].dropped, 1);
  assert.equal(st.sections[fourth].n, 0);
});

test('invalid delta: section dropped, no phantom sample', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  // Section case: the velocity pair reads negative.
  const f1 = frameFromDurations([null, null, null, null, 1.0, 1.0, null, null]);
  f1[9] = f1[8] - 5n; // velocity end before its begin
  scripted.push(f1);
  rotateTo(timer, 'velocity');
  timer.sectionWrites('velocity');
  assert.equal(timer.resolveInto(makeEncoder()), true);
  timer.poll();
  await flush();
  let st = diag.getGpuTimestampDiagState();
  assert.equal(st.sections.velocity.n, 0);
  assert.equal(st.sections.velocity.dropped, 1);
  // Bracket case: position end lands before the velocity
  // begin — the bracket is underivable and counted dropped.
  const f2 = frameFromDurations([null, null, null, null, 1.0, 1.0, null, null]);
  f2[11] = f2[8] - 5n;
  scripted.push(f2);
  rotateTo(timer, 'bracket');
  timer.beginWrites();
  timer.endWrites();
  assert.equal(timer.resolveInto(makeEncoder()), true);
  timer.poll();
  await flush();
  st = diag.getGpuTimestampDiagState();
  assert.equal(st.step, null); // bracket underivable → no step sample
  assert.equal(st.dropped, 1); // the failed bracket is counted
});

test('valid-writes pin (#220/#433): every pass holds valid writes, never undefined, never index-free', () => {
  diag.resetGpuTimestampDiag();
  const { device, querySets } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  const single = ['fluid', 'replica', 'fx', 'velocity', 'position'];
  const multi = ['flip', 'dem', 'mpm'];
  const SCRATCH_B = diag.GPU_TIMESTAMP_SCRATCH_BEGIN_SLOT;
  const SCRATCH_E = diag.GPU_TIMESTAMP_SCRATCH_END_SLOT;
  assert.equal(SCRATCH_B, 16);
  assert.equal(SCRATCH_E, 17);
  // The pin's invariant, as re-judged for #433
  // (showcase-stage1/judgment-220-tradeoff-rejudgment-433-
  // 20261216.md §2-2): on every step, EVERY section's
  // writes call returns a timestampWrites object carrying
  // the timer's query set AND valid indices — never
  // undefined, never index-free. Two histories meet here:
  // - #220 (load-bearing, unchanged): dropping the writes
  //   for non-target passes (undefined, candidate (i))
  //   re-lost the device 3/3 in this environment. The
  //   never-undefined half of this pin is that result.
  // - #433 (the superseded half): the index-free object
  //   the original #220 pin required for non-target
  //   passes is invalid in Dawn and invalidated the
  //   step's whole command buffer, silently stopping the
  //   DEM passes sharing the step (their overflow
  //   counters never moved). The 2026-12-16 rejudgment
  //   adopted candidate (ii): non-target writes carry
  //   both indices, pointing at the dedicated scratch
  //   slot pair, which is never resolved and never read.
  // The step's MEASURED edges stay exactly the target's
  // two (scratch edges are not measured edges).
  for (let step = 0; step < 9; step++) {
    const target = timer.activeTimingTarget();
    let measured = 0;
    const check = (w, edges) => {
      assert.ok(w !== undefined && w !== null && typeof w === 'object',
        `step ${step}: writes must be an object, never undefined`);
      assert.equal(w.querySet, querySets[0], `step ${step}: writes carry the timer query set`);
      const hasB = 'beginningOfPassWriteIndex' in w;
      const hasE = 'endOfPassWriteIndex' in w;
      assert.ok(hasB || hasE, `step ${step}: writes must carry at least one index (never index-free)`);
      if (edges === 'scratch') {
        assert.ok(hasB && hasE, `step ${step}: scratch write carries both indices`);
        assert.equal(w.beginningOfPassWriteIndex, SCRATCH_B, `step ${step}: scratch begin index`);
        assert.equal(w.endOfPassWriteIndex, SCRATCH_E, `step ${step}: scratch end index`);
      }
      if (hasB && w.beginningOfPassWriteIndex !== SCRATCH_B) measured += 1;
      if (hasE && w.endOfPassWriteIndex !== SCRATCH_E) measured += 1;
      return { hasB, hasE };
    };
    for (const id of single) {
      const w = timer.sectionWrites(id);
      if (target === 'bracket' && id === 'velocity') {
        const r = check(w);
        assert.ok(r.hasB && !r.hasE, 'bracket step: velocity carries the begin edge');
      } else if (target === 'bracket' && id === 'position') {
        const r = check(w);
        assert.ok(!r.hasB && r.hasE, 'bracket step: position carries the end edge');
      } else if (id === target) {
        const r = check(w);
        assert.ok(r.hasB && r.hasE, 'target section carries both edges');
      } else {
        check(w, 'scratch');
      }
    }
    for (const id of multi) {
      const wb = timer.sectionBeginWrites(id);
      const we = timer.sectionEndWrites(id);
      if (id === target) {
        const rb = check(wb);
        assert.ok(rb.hasB && !rb.hasE, 'target multi-pass section: begin write carries the begin edge');
        const re = check(we);
        assert.ok(!re.hasB && re.hasE, 'target multi-pass section: end write carries the end edge');
      } else {
        check(wb, 'scratch');
        check(we, 'scratch');
      }
    }
    assert.equal(measured, 2, `step ${step}: exactly two measured edges (the target)`);
    timer.resolveInto(makeEncoder());
  }
});

// ---------------------------------------------------------------------------
// (b) Snapshot shape (PERFKIT builder over C2 state)
// ---------------------------------------------------------------------------

test('snapshot: webgpu entries from state, webgl2 labels unwired', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  diag.armGpuTimestampDiag();
  diag.noteGpuStepTimerCreated(true);
  scripted.push(frameFromDurations([null, null, null, null, 0.8, null, null, null]));
  scripted.push(frameFromDurations([null, null, null, null, null, 0.2, null, null]));
  rotateTo(timer, 'velocity');
  timer.sectionWrites('velocity');
  timer.resolveInto(makeEncoder());
  timer.poll();
  await flush();
  rotateTo(timer, 'position');
  timer.sectionWrites('position');
  timer.resolveInto(makeEncoder());
  timer.poll();
  await flush();
  const snap = perfKit.buildPassTimingSnapshot();
  assert.equal(snap.armed, true);
  assert.equal(snap.supported, true);
  assert.ok(snap.frame >= 1);
  const vel = snap.entries.get('webgpu.velocity');
  assert.equal(vel.path, 'webgpu');
  assert.equal(vel.n, 1);
  assert.equal(vel.avgMs, 0.8);
  assert.equal(vel.emaMs, 0.8);
  assert.equal(vel.quantFloorMs, 0.1);
  assert.ok(vel.updatedFrame >= 1);
  const fluid = snap.entries.get('webgpu.fluid');
  assert.equal(fluid.n, 0); // present but no samples yet
  const sort = snap.entries.get('webgl2.sort');
  assert.equal(sort.path, 'webgl2');
  assert.equal(sort.n, 0); // GPUTIMER-02 wires this later
  assert.equal(snap.entries.size, 8 + perfKit.PASS_TIMING_WEBGL2_LABELS.length);
  const landings = perfKit.readPassTimingLandings();
  assert.equal(landings.length, 2);
  assert.deepEqual(Object.keys(landings[0]).sort(), ['actualGpuMs', 'frameIndex', 'label']);
  assert.equal(landings[0].label, 'webgpu.velocity');
  assert.equal(landings[0].actualGpuMs, 0.8);
  diag.disarmGpuTimestampDiag();
});

// ---------------------------------------------------------------------------
// (c) Wiring source pins
// ---------------------------------------------------------------------------

test('wiring pins: all 8 sections wired in stepWebGPUCompute', () => {
  const compute = read('lib/webgpuCompute.ts');
  for (const id of ['fluid', 'replica', 'fx', 'velocity', 'position']) {
    assert.ok(compute.includes(`tsSectionDesc('${id}')`), id);
  }
  for (const id of ['flip', 'dem', 'mpm']) {
    assert.ok(compute.includes(`tsBeginDesc('${id}')`), `${id} begin`);
    assert.ok(compute.includes(`tsEndDesc('${id}')`), `${id} end`);
  }
  // The helpers exist and gate on stepTiming (unarmed = undefined).
  assert.ok(compute.includes('stepTiming ? { timestampWrites: stepTimer!.sectionWrites(section) } : undefined'));
  // The pre-GPUTIMER-01 direct call shape is gone from the wiring.
  assert.ok(!compute.includes('stepTimer!.beginWrites()'));
  assert.ok(!compute.includes('stepTimer!.endWrites()'));
  // resolve/poll call structure unchanged.
  assert.ok(compute.includes('if (stepTiming && stepTimer) stepTimer.resolveInto(enc);'));
  assert.ok(compute.includes('if (stepTiming && stepTimer) stepTimer.poll();'));
});

test('wiring pins: bench surface exposes passTiming', () => {
  const bench = read('lib/benchPack.ts');
  assert.ok(bench.includes('passTiming: () => buildPassTimingSnapshot(),'));
  assert.ok(bench.includes('passTiming: () => PassTimingSnapshot;'));
});

test('device-loss pin (#220): wiring hands every timed pass a timestampWrites object', () => {
  const compute = read('lib/webgpuCompute.ts');
  // Armed steps attach timestampWrites to EVERY section
  // pass through these helpers — the timer itself decides
  // (via the rotation) which writes carry indices. The
  // helpers must never drop the writes for a non-target
  // pass: the reverted #220 correction did exactly that
  // (and touched webgpuCompute for it) and re-lost the
  // device. This pin fails if that shape changes.
  assert.ok(compute.includes('stepTiming ? { timestampWrites: stepTimer!.sectionWrites(section) } : undefined'));
  assert.ok(compute.includes('stepTiming ? { timestampWrites: stepTimer!.sectionBeginWrites(section) } : undefined'));
  assert.ok(compute.includes('stepTiming ? { timestampWrites: stepTimer!.sectionEndWrites(section) } : undefined'));
  // No target-based filtering in the wiring: the rotation
  // state stays inside the timer.
  assert.ok(!compute.includes('activeTimingTarget'));
});
