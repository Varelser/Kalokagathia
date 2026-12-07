// Dedicated tests for FIX-AUTOSAVE-ASYNC (autosave stage 6):
// the timer-path autosave builds and serializes in yielded
// slices instead of one ~1.1s synchronous flush. Pins:
//  - buildProjectDataAsync deep-equals buildProjectData
//  - buildProjectManifestAsync deep-equals buildProjectManifest
//  - stringifyJsonChunked is byte-identical to JSON.stringify
//    (including edge cases and the full-size project)
//  - the async build+serialize never blocks the event loop
//    for >= 50ms at a time on the full-size project
//  - the scheduler coalesces, saves the latest input, never
//    writes a superseded result, and honors the enabled gate
//  - stage 7: the chunk budget bounds any single
//    yield-continuation segment with a real timer pause, so
//    a run cannot starve the timer task queue (the browser
//    half of this pin is the column-63 premise rehearsal;
//    here the pauses are pinned directly via wall time)
//  - stage 8: the budget is split by path — the manifest
//    build (which also runs on the load path) runs on a
//    yield-only budget whose cadence contains no real timer
//    pauses, while the save path keeps the pausing budget
//    (pauses still land in its builds, and the event-loop
//    holes stay under the 50ms line above)
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.autosave-async-test-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
      export { buildProjectData, buildProjectDataAsync } from './lib/projectStateStorage.ts';
      export { buildProjectManifest, buildProjectManifestAsync } from './lib/projectStateManifest.ts';
      export { stringifyJsonChunked, AutosaveScheduler, createChunkBudget, createYieldOnlyChunkBudget } from './lib/projectAutosaveAsync.ts';
      export { normalizeConfig } from './lib/appStateConfig.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { buildProjectData, buildProjectDataAsync, buildProjectManifest, buildProjectManifestAsync, stringifyJsonChunked, AutosaveScheduler, createChunkBudget, createYieldOnlyChunkBudget, normalizeConfig, APP_STATE_DEFAULT_GPGPU } = lib;

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
};
const canonical = (v) => {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      if (v[k] !== undefined) out[k] = canonical(v[k]);
    }
    return out;
  }
  return v;
};
const deepEqual = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

// ---------- serializer identity ----------
check('stringify: primitives and nesting', await stringifyJsonChunked({ a: 1, b: [1, 'x\ny', true, null], c: { d: 1.5e-7 } }) === JSON.stringify({ a: 1, b: [1, 'x\ny', true, null], c: { d: 1.5e-7 } }));
check('stringify: undefined object props omitted', await stringifyJsonChunked({ a: undefined, b: 1 }) === '{"b":1}');
check('stringify: undefined array items become null', await stringifyJsonChunked([undefined, () => 1, Symbol('s'), 2]) === '[null,null,null,2]');
check('stringify: NaN and Infinity become null', await stringifyJsonChunked({ a: NaN, b: Infinity, c: -Infinity }) === '{"a":null,"b":null,"c":null}');
check('stringify: toJSON honored', await stringifyJsonChunked({ x: { toJSON: () => ({ y: 2 }) } }) === '{"x":{"y":2}}');
let circularThrew = false;
try {
  const circ = { a: 1 };
  circ.self = circ;
  await stringifyJsonChunked(circ);
} catch (error) {
  circularThrew = error instanceof TypeError;
}
check('stringify: circular structure throws TypeError', circularThrew);
let bigintThrew = false;
try {
  await stringifyJsonChunked({ a: 10n });
} catch (error) {
  bigintThrew = error instanceof TypeError;
}
check('stringify: BigInt throws TypeError', bigintThrew);

// ---------- builders on small shapes ----------
const smallInput = {
  name: 'Test',
  config: APP_STATE_DEFAULT_GPGPU,
  activePresetId: 'p1',
  presetBlendDuration: 2,
  sequenceLoopEnabled: true,
  presets: [
    { id: 'p1', name: 'One', config: APP_STATE_DEFAULT_GPGPU, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'p2', name: 'Two', config: { ...APP_STATE_DEFAULT_GPGPU, particleCount: 123 }, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
  ],
  presetSequence: [{ id: 's1', presetId: 'p1', label: 'K1' }],
  ui: { isPlaying: true },
};
const syncSmall = buildProjectData(smallInput);
const asyncSmall = await buildProjectDataAsync(smallInput);
check('builders: small project deep-equals (exportedAt masked)', deepEqual({ ...syncSmall, exportedAt: '' }, { ...asyncSmall, exportedAt: '' }));
const cfgNorm = normalizeConfig(APP_STATE_DEFAULT_GPGPU);
check('manifest: async deep-equals sync', deepEqual(buildProjectManifest(cfgNorm, syncSmall.presets, syncSmall.presetSequence), await buildProjectManifestAsync(cfgNorm, syncSmall.presets, syncSmall.presetSequence)));

// ---------- full-size project ----------
const NPRESETS = 750;
const presets = [];
for (let i = 0; i < NPRESETS; i++) {
  presets.push({ id: `p${i}`, name: `Preset ${i}`, config: APP_STATE_DEFAULT_GPGPU, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
}
const bigInput = { config: APP_STATE_DEFAULT_GPGPU, activePresetId: null, presetBlendDuration: 1.5, sequenceLoopEnabled: false, presets, presetSequence: [] };
const syncBig = buildProjectData(bigInput);
const asyncBig = await buildProjectDataAsync(bigInput);
check('builders: full-size project deep-equals (exportedAt masked)', deepEqual({ ...syncBig, exportedAt: '' }, { ...asyncBig, exportedAt: '' }));
const syncText = JSON.stringify(syncBig);
const chunkedText = await stringifyJsonChunked(asyncBig);
check(`stringify: full-size project byte-identical (${(syncText.length / 1e6).toFixed(1)}MB; exportedAt may differ, compared with it masked)`,
  chunkedText.replace(/"exportedAt":"[^"]*"/, '"exportedAt":""') === syncText.replace(/"exportedAt":"[^"]*"/, '"exportedAt":""'));

// ---------- no long synchronous block ----------
// A 1ms interval ticker measures the largest event-loop gap
// while the async build+serialize runs: a synchronous block
// would show up as a gap of its full length.
const measureMaxGap = async (fn) => {
  let last = performance.now();
  let maxGap = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
  }, 1);
  try {
    await fn();
    // Let one tick observe any gap a fully synchronous fn
    // produced (its completion runs as a microtask before the
    // next interval tick would otherwise fire).
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    clearInterval(timer);
  }
  return maxGap;
};
const gapBuild = await measureMaxGap(() => buildProjectDataAsync(bigInput));
check(`no long block: async build max event-loop gap ${gapBuild.toFixed(1)}ms < 50ms`, gapBuild < 50);
const gapStringify = await measureMaxGap(() => stringifyJsonChunked(syncBig));
check(`no long block: chunked stringify max event-loop gap ${gapStringify.toFixed(1)}ms < 50ms`, gapStringify < 50);
const gapSync = await measureMaxGap(async () => { buildProjectData(bigInput); });
check(`control: synchronous build DOES block (gap ${gapSync.toFixed(1)}ms >= 50ms)`, gapSync >= 50);

// ---------- timer delivery during a run (stage 7) ----------
// The budget must bound any single yield-continuation
// segment with a real timer pause. Driven with an
// exaggerated pause so the pauses are directly observable
// in the wall time: ~150ms of busy work in 4ms units with
// an 8ms slice budget crosses the 30ms segment cap several
// times, so several 60ms pauses must land in the wall time.
// The same work under a fast-yield-only budget (huge
// segment cap) must show no such pauses.
const busyWait = (ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end) { /* spin */ }
};
const driveBudget = async (budget, busyTotalMs) => {
  const started = performance.now();
  let busy = 0;
  while (busy < busyTotalMs) {
    busyWait(4);
    busy += 4;
    await budget.maybeYield();
  }
  return performance.now() - started;
};
{
  const wall = await driveBudget(createChunkBudget(8, 30, 60), 150);
  check(`timer delivery: segment cap forces real timer pauses (wall ${wall.toFixed(0)}ms >= busy 150ms + 3 pauses)`, wall >= 150 + 3 * 60);
}
{
  const wall = await driveBudget(createChunkBudget(8, 600000, 60), 150);
  check(`timer delivery: fast yields alone add no timer pauses (wall ${wall.toFixed(0)}ms < busy 150ms + 2 pauses)`, wall < 150 + 2 * 60);
}

// ---------- budget split by path (stage 8) ----------
// The stage-7 pauses belong to the save path only. Three
// pins: the yield-only budget itself never takes a real
// timer pause, the manifest build's cadence (on its default
// budget) contains no pauses either, and the save path's
// build still takes its pauses. setTimeout is instrumented
// for each pin: a real pause is a >= 5ms timeout, while the
// yield fallback is 0ms, so the counts separate the two
// budgets exactly.
const withRecordedTimeouts = async (fn) => {
  const delays = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (handler, ms, ...rest) => {
    delays.push(ms ?? 0);
    return realSetTimeout(handler, ms, ...rest);
  };
  try {
    return { value: await fn(), pauses: delays.filter((d) => d >= 5).length };
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
};
{
  // ~200ms of busy work in 4ms units crosses the pausing
  // budget's 40ms segment cap about five times, so a budget
  // that paused would record several 10ms timeouts here and
  // add them to the wall time.
  const { value: wall, pauses } = await withRecordedTimeouts(() => driveBudget(createYieldOnlyChunkBudget(8), 200));
  check(`budget split: yield-only budget takes no timer pauses (wall ${wall.toFixed(0)}ms for 200ms busy, ${pauses} pauses)`, pauses === 0 && wall < 200 + 120);
}
{
  // The manifest build over the full-size preset set, run
  // on its default budget. The clock is scaled x50 while it
  // runs, so a pausing budget's segment cap is crossed at
  // the first yield regardless of machine speed and a
  // pausing default would record its 10ms pauses here.
  // (Nothing in the manifest build reads performance.now
  // except the budget itself, and the manifest carries no
  // timestamps, so the scaled clock cannot change the
  // output — the deep-equality check below pins that too.)
  const realNow = performance.now.bind(performance);
  const epoch = realNow();
  performance.now = () => epoch + (realNow() - epoch) * 50;
  let outcome;
  try {
    outcome = await withRecordedTimeouts(() => buildProjectManifestAsync(cfgNorm, syncBig.presets, syncBig.presetSequence));
  } finally {
    performance.now = realNow;
  }
  check(`budget split: manifest build cadence has no timer pauses (${outcome.pauses} pauses)`, outcome.pauses === 0);
  check('budget split: manifest build on its default budget still deep-equals sync', deepEqual(buildProjectManifest(cfgNorm, syncBig.presets, syncBig.presetSequence), outcome.value));
}
{
  // The save path keeps its pauses: a full-size
  // buildProjectDataAsync run spends seconds in the preset
  // normalization loop, which crosses the segment cap
  // repeatedly, so real pauses must land. Their size stays
  // bounded by the stage-7 design (segment cap + pause,
  // ~50ms) and by the < 50ms event-loop gap pins above.
  const { pauses } = await withRecordedTimeouts(() => buildProjectDataAsync(bigInput));
  check(`budget split: save-path build still takes real timer pauses (${pauses} pauses)`, pauses >= 1);
}

// ---------- scheduler ----------
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
{
  const saves = [];
  const scheduler = new AutosaveScheduler({
    build: async (input) => ({ input }),
    serialize: async (data) => `text:${data.input}`,
    save: (data, serialized) => saves.push(serialized),
    isEnabled: () => true,
  });
  scheduler.request('a');
  await new Promise((r) => setTimeout(r, 20));
  check('scheduler: single request saves once', saves.length === 1 && saves[0] === 'text:a');
}
{
  const saves = [];
  const gate = deferred();
  const scheduler = new AutosaveScheduler({
    build: async (input) => { if (input === 'first') await gate.promise; return { input }; },
    serialize: async (data) => `text:${data.input}`,
    save: (data, serialized) => saves.push(serialized),
    isEnabled: () => true,
  });
  scheduler.request('first');
  scheduler.request('second');
  gate.resolve();
  await new Promise((r) => setTimeout(r, 20));
  check('scheduler: request during a run discards the stale result and saves the latest', saves.length === 1 && saves[0] === 'text:second');
}
{
  const saves = [];
  const gate = deferred();
  const scheduler = new AutosaveScheduler({
    build: async (input) => { await gate.promise; return { input }; },
    serialize: async (data) => `text:${data.input}`,
    save: (data, serialized) => saves.push(serialized),
    isEnabled: () => true,
  });
  scheduler.request('x');
  scheduler.supersede();
  gate.resolve();
  await new Promise((r) => setTimeout(r, 20));
  check('scheduler: supersede during a run prevents the async write', saves.length === 0);
}
{
  const saves = [];
  const scheduler = new AutosaveScheduler({
    build: async (input) => ({ input }),
    serialize: async (data) => `text:${data.input}`,
    save: (data, serialized) => saves.push(serialized),
    isEnabled: () => false,
  });
  scheduler.request('x');
  await new Promise((r) => setTimeout(r, 20));
  check('scheduler: disabled at write time skips the save', saves.length === 0);
}
{
  const saves = [];
  const errors = [];
  let failOnce = true;
  const scheduler = new AutosaveScheduler({
    build: async (input) => { if (failOnce) { failOnce = false; throw new Error('boom'); } return { input }; },
    serialize: async (data) => `text:${data.input}`,
    save: (data, serialized) => saves.push(serialized),
    isEnabled: () => true,
    onError: (error) => errors.push(String(error)),
  });
  scheduler.request('bad');
  await new Promise((r) => setTimeout(r, 20));
  scheduler.request('good');
  await new Promise((r) => setTimeout(r, 20));
  check('scheduler: a failed run reports and the next request still saves', errors.length === 1 && saves.length === 1 && saves[0] === 'text:good');
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
