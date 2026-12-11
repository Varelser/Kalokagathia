// GPUTIMER-01-WGPU dedicated test: per-section WebGPU timing
// (C2 multi-slot extension).
//   (a) behavioural tests of GpuStepTimer against a fake device
//       (slot table, section derivation, absent vs dropped,
//       ring saturation, invalid deltas);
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

function issueAllSections(timer) {
  timer.sectionWrites('fluid');
  timer.sectionBeginWrites('flip');
  timer.sectionEndWrites('flip');
  timer.sectionWrites('replica');
  timer.sectionWrites('fx');
  timer.sectionWrites('velocity');
  timer.sectionWrites('position');
  timer.sectionBeginWrites('dem');
  timer.sectionEndWrites('dem');
  timer.sectionBeginWrites('mpm');
  timer.sectionEndWrites('mpm');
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

test('constructor: 16-slot query set, 128B resolve, 3 staging buffers', () => {
  const { device, buffers, querySets } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  assert.ok(timer);
  assert.equal(querySets.length, 1);
  assert.equal(querySets[0].__desc.count, 16);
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

test('full step: sections land, bracket and envelope are derived', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  const durations = [0.10, 0.20, 0.05, 0.05, 1.00, 0.50, 0.30, 0.40];
  scripted.push(frameFromDurations(durations));
  issueAllSections(timer);
  const enc = makeEncoder();
  assert.equal(timer.resolveInto(enc), true);
  const resolve = enc.calls.find((c) => c[0] === 'resolve');
  assert.equal(resolve[2], 0); // firstQuery
  assert.equal(resolve[3], 16); // queryCount
  const copy = enc.calls.find((c) => c[0] === 'copy');
  assert.equal(copy[5], 128); // bytes
  timer.poll();
  await flush();
  const st = diag.getGpuTimestampDiagState();
  const ids = ['fluid', 'flip', 'replica', 'fx', 'velocity', 'position', 'dem', 'mpm'];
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
  // Envelope = last end − first begin = the whole scripted span.
  assert.equal(st.envelope.n, 1);
  assert.equal(st.envelope.avgMs, 2.6);
  // Contiguous scripting: the section sum equals the envelope.
  const sum = durations.reduce((a, b) => a + b, 0);
  assert.equal(st.envelope.avgMs, +sum.toFixed(3));
  // Landing log carries every section once.
  const landings = diag.getGpuTimestampLandings();
  assert.equal(landings.length, 8);
  assert.deepEqual(landings.map((l) => l.section), ids);
  assert.equal(landings[4].label, 'webgpu.velocity');
  assert.equal(landings[4].ms, 1.0);
});

test('absent section: not sampled, not dropped; bracket still derived', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  scripted.push(frameFromDurations([null, null, null, null, 2.0, 1.0, null, null]));
  timer.sectionWrites('velocity');
  timer.sectionWrites('position');
  assert.equal(timer.resolveInto(makeEncoder()), true);
  timer.poll();
  await flush();
  const st = diag.getGpuTimestampDiagState();
  assert.equal(st.sections.velocity.n, 1);
  assert.equal(st.sections.position.n, 1);
  assert.equal(st.sections.fluid, undefined); // never landed, never dropped
  assert.equal(st.step.avgMs, 3.0);
  assert.equal(st.envelope.avgMs, 3.0); // single contiguous span
  assert.equal(st.dropped, 0);
});

test('half-issued section: counted dropped, never read', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  scripted.push(frameFromDurations([null, null, null, null, 1.0, 1.0, null, null]));
  timer.sectionWrites('velocity');
  timer.sectionWrites('position');
  timer.sectionBeginWrites('dem'); // end never issued
  assert.equal(timer.resolveInto(makeEncoder()), true);
  timer.poll();
  await flush();
  const st = diag.getGpuTimestampDiagState();
  assert.equal(st.sections.dem.n, 0);
  assert.equal(st.sections.dem.dropped, 1);
  assert.equal(st.sections.velocity.n, 1);
  // A step with ONLY a half-issued section resolves nothing.
  timer.sectionBeginWrites('dem');
  assert.equal(timer.resolveInto(makeEncoder()), false);
  assert.equal(diag.getGpuTimestampDiagState().sections.dem.dropped, 2);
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
    timer.sectionWrites('velocity');
    timer.sectionWrites('position');
    assert.equal(timer.resolveInto(makeEncoder()), true, `step ${k}`);
    timer.poll(); // maps hang: slots stay pending
  }
  timer.sectionWrites('velocity');
  timer.sectionWrites('position');
  assert.equal(timer.resolveInto(makeEncoder()), false);
  const st = diag.getGpuTimestampDiagState();
  assert.equal(st.dropped, 1);
  assert.equal(st.sections.velocity.dropped, 1);
  assert.equal(st.sections.velocity.n, 0);
});

test('invalid delta: section dropped, no phantom sample', async () => {
  diag.resetGpuTimestampDiag();
  const { device, scripted } = makeFakeDevice();
  const timer = diag.createGpuStepTimer(device);
  const frame = frameFromDurations([null, null, null, null, 1.0, 1.0, null, null]);
  frame[11] = frame[8] - 5n; // position end lands before the velocity begin: both the section pair and the derived bracket read invalid
  scripted.push(frame);
  timer.sectionWrites('velocity');
  timer.sectionWrites('position');
  assert.equal(timer.resolveInto(makeEncoder()), true);
  timer.poll();
  await flush();
  const st = diag.getGpuTimestampDiagState();
  assert.equal(st.sections.position.n, 0);
  assert.equal(st.sections.position.dropped, 1);
  assert.equal(st.sections.velocity.n, 1);
  assert.equal(st.step, null); // bracket underivable → no step sample
  assert.equal(st.dropped, 1); // the failed bracket is counted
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
  scripted.push(frameFromDurations([null, null, null, null, 0.8, 0.2, null, null]));
  timer.sectionWrites('velocity');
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
