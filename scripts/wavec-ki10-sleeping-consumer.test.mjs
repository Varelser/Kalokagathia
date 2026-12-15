// Wave C, foundation item 10 — consumption stage of the
// GPU particle Sleeping state machine
// (lib/webgpuSleepingConsumer.ts + the gated block and
// the enable / disable accessors in lib/webgpuCompute.ts).
//
// The Ki-10 body suite (wavec-ki10-sleeping) pins the
// state machine itself; this suite pins what the
// consumption stage adds:
//   - candidate B bind configuration for the two
//     consumer passes (alive rebuild, attribute publish)
//     against the WGSL's static use per entry point;
//   - the WGSL semantics: the rebuild maps sleeping -> 0
//     / awake -> 1 wholesale, the publish packs flag +
//     calm timer with the sign carrying the flag
//     (sleeper = -1), reserved channels stay 0;
//   - the packing's JS twin (packSleepAttrValue) against
//     the CPU core's resulting state: the rebuilt alive
//     set equals ParticleSleepManager's awake set, and
//     the published values match the formula per
//     particle;
//   - the host wiring against a mock GPUDevice: layouts,
//     pipeline constants, buffer sizes / usages, the
//     prebound bind groups referencing the Sleeping
//     master and Ki-2's alive flags, the encode shapes
//     (rebuild chains Ki-2's compact in order), destroy
//     coverage;
//   - the webgpuCompute.ts wiring: the gate flag and the
//     consumer field default off / null, the step's
//     consumption block sits behind the gate between the
//     velocity pass and the DEM group and touches no
//     sleeping state outside it (default behaviour
//     unchanged), the enable path initialises fresh
//     states, and destroy covers the consumer.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki10-consumer-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// WebGPU host constants the modules read inside
// functions. defineProperty, not assignment (see the
// Ki-2 suite). Full member sets, spec values.
Object.defineProperty(globalThis, 'GPUShaderStage', {
  value: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
});
Object.defineProperty(globalThis, 'GPUBufferUsage', {
  value: {
    MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8,
    INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
    INDIRECT: 256, QUERY_RESOLVE: 512,
  },
});

await build({
  stdin: {
    contents: `
      export {
        SLEEPING_CONSUMER_WGSL, SLEEPING_CONSUMER_BINDINGS,
        SLEEPING_CONSUMER_ENTRY_BINDINGS,
        SLEEPING_CONSUMER_ENTRY_POINTS,
        SLEEPING_CONSUMER_WORKGROUP,
        SLEEPING_ATTR_PARAMS_BYTES,
        SLEEPING_ATTR_BYTES_PER_PARTICLE,
        packSleepAttrValue,
        createWebgpuSleepingConsumer,
        destroyWebgpuSleepingConsumer,
        encodeSleepingAliveRebuild, encodeSleepingAttrPublish,
      } from './lib/webgpuSleepingConsumer.ts';
      export {
        createWebgpuSleeping, destroyWebgpuSleeping,
        SLEEPING_INTERNAL_DEFAULTS,
      } from './lib/webgpuSleeping.ts';
      export {
        createWebgpuFreeList, destroyWebgpuFreeList,
      } from './lib/webgpuFreeList.ts';
      export {
        ParticleSleepManager, DEFAULT_PARTICLE_SLEEP_CONFIG,
      } from './lib/particleSleeping.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  SLEEPING_CONSUMER_WGSL, SLEEPING_CONSUMER_BINDINGS,
  SLEEPING_CONSUMER_ENTRY_BINDINGS,
  SLEEPING_CONSUMER_ENTRY_POINTS,
  SLEEPING_CONSUMER_WORKGROUP,
  SLEEPING_ATTR_PARAMS_BYTES,
  SLEEPING_ATTR_BYTES_PER_PARTICLE,
  packSleepAttrValue,
  createWebgpuSleepingConsumer,
  destroyWebgpuSleepingConsumer,
  encodeSleepingAliveRebuild, encodeSleepingAttrPublish,
  createWebgpuSleeping, destroyWebgpuSleeping,
  SLEEPING_INTERNAL_DEFAULTS,
  createWebgpuFreeList, destroyWebgpuFreeList,
  ParticleSleepManager, DEFAULT_PARTICLE_SLEEP_CONFIG,
} = lib;

// ── Binding declarations vs WGSL text ───────────────────
{
  const declRe = /@binding\((\d+)\)\s+var<storage,\s*(read_write|read)>\s+(\w+)/g;
  const decls = [];
  let m;
  while ((m = declRe.exec(SLEEPING_CONSUMER_WGSL)) !== null) {
    decls.push({
      binding: Number(m[1]),
      name: m[3],
      type: m[2] === 'read' ? 'read-only-storage' : 'storage',
    });
  }
  check('WGSL declares exactly the entries of SLEEPING_CONSUMER_BINDINGS',
    JSON.stringify(decls) === JSON.stringify(SLEEPING_CONSUMER_BINDINGS.map((d) => ({ ...d }))),
    JSON.stringify(decls));
  check('publish params are the read-only storage block at binding 0',
    SLEEPING_CONSUMER_WGSL.includes('@binding(0) var<storage, read> params: SleepAttrParams;')
    && SLEEPING_CONSUMER_BINDINGS.find((d) => d.binding === 0).type === 'read-only-storage');
}

// ── Per-entry-point static use vs ENTRY_BINDINGS ────────
function entryBody(wgsl, entryName) {
  const start = wgsl.indexOf(`fn ${entryName}(`);
  if (start < 0) return '';
  const end = wgsl.indexOf('\n}\n', start);
  return wgsl.slice(start, end < 0 ? wgsl.length : end);
}
{
  const nameToBinding = new Map(SLEEPING_CONSUMER_BINDINGS.map((d) => [d.name, d.binding]));
  for (const [key, entryName] of Object.entries(SLEEPING_CONSUMER_ENTRY_POINTS)) {
    const body = entryBody(SLEEPING_CONSUMER_WGSL, entryName);
    const used = new Set();
    for (const [name, binding] of nameToBinding) {
      if (new RegExp(`\\b${name}\\b`).test(body)) used.add(binding);
    }
    const table = new Set(SLEEPING_CONSUMER_ENTRY_BINDINGS[key]);
    check(`entry ${entryName}: WGSL static use === SLEEPING_CONSUMER_ENTRY_BINDINGS.${key}`,
      used.size === table.size && [...used].every((b) => table.has(b)),
      `wgsl=${[...used].sort()} table=${[...table].sort()}`);
  }
  const max = Math.max(...Object.values(SLEEPING_CONSUMER_ENTRY_BINDINGS).map((v) => v.length));
  check('candidate B: max storage bindings per stage is 3, inside the default limit of 8',
    max === 3, String(max));
}

// ── WGSL semantics pins ─────────────────────────────────
{
  check('rebuild maps sleeping -> 0 / awake -> 1 via the sleeping flag',
    SLEEPING_CONSUMER_WGSL.includes('atomicStore(&aliveFlags[i], select(1u, 0u, sleeping == 1u));'));
  check('publish progress is the calm timer over the sleep delay, clamped',
    SLEEPING_CONSUMER_WGSL.includes('progress = clamp(sleepState[i].timer / params.sleepDelay, 0.0, 1.0);'));
  check('publish guards a non-positive delay (progress stays 0)',
    SLEEPING_CONSUMER_WGSL.includes('if (params.sleepDelay > 0.0)'));
  check('publish sign carries the flag, reserved channels stay 0',
    SLEEPING_CONSUMER_WGSL.includes('let packed = select(progress, -progress, sleeping);')
    && SLEEPING_CONSUMER_WGSL.includes('attrOut[i] = vec4f(packed, 0.0, 0.0, 0.0);'));
  check('no registry key or config-key reference in the consumer WGSL',
    !/gpgpu[A-Z]/.test(SLEEPING_CONSUMER_WGSL));
}

// ── Packing twin arithmetic ─────────────────────────────
{
  check('pack: awake calm progress is timer / delay',
    packSleepAttrValue(false, 0.25, 0.5) === 0.5
    && packSleepAttrValue(false, 0, 0.5) === 0);
  check('pack: awake progress clamps at 1',
    packSleepAttrValue(false, 3, 0.5) === 1);
  check('pack: a sleeper publishes exactly -1 (timer >= delay)',
    packSleepAttrValue(true, 0.5, 0.5) === -1
    && packSleepAttrValue(true, 2, 0.5) === -1);
  check('pack: sleeping negates a partial progress',
    packSleepAttrValue(true, 0.25, 0.5) === -0.5);
  check('pack: a non-positive delay publishes 0 awake and exactly -1 asleep (FIX-S4-SLEEPING)',
    packSleepAttrValue(false, 1, 0) === 0 && packSleepAttrValue(true, 1, 0) === -1);
}

// ── Host wiring against a mock device ───────────────────
function mockDevice() {
  const calls = { layouts: [], pipelines: [], buffers: [], bindGroups: [], writes: [] };
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createBindGroupLayout: (desc) => { calls.layouts.push(desc); return { desc }; },
    createPipelineLayout: ({ bindGroupLayouts }) => ({ bindGroupLayouts }),
    createComputePipeline: (desc) => {
      calls.pipelines.push(desc);
      return { desc, getBindGroupLayout: (i) => desc.layout.bindGroupLayouts[i] };
    },
    createBuffer: (desc) => {
      const buf = { desc, destroyed: 0, destroy() { this.destroyed += 1; } };
      calls.buffers.push(buf);
      return buf;
    },
    createBindGroup: (desc) => { calls.bindGroups.push(desc); return { desc }; },
    queue: {
      writeBuffer: (buffer, offset, data) => calls.writes.push({ buffer, offset, data }),
      submit: () => {},
    },
    createCommandEncoder: () => { throw new Error('not used by this suite'); },
  };
  return { device, calls };
}
function mockEncoder() {
  const passes = [];
  return {
    passes,
    encoder: {
      beginComputePass: () => ({
        pipeline: null, bindGroup: null,
        setPipeline(p) { this.pipeline = p; },
        setBindGroup(i, g) { this.bindGroup = g; },
        dispatchWorkgroups(n) { passes.push({ pipeline: this.pipeline, bindGroup: this.bindGroup, n }); },
        end() {},
      }),
    },
  };
}
{
  const { device, calls } = mockDevice();
  const sl = createWebgpuSleeping(device, 1024);
  const fl = createWebgpuFreeList(device, 1024);
  const pipelinesBefore = calls.pipelines.length;
  const cs = createWebgpuSleepingConsumer(device, sl, fl);
  check('two pipelines are created, one per consumer entry point',
    calls.pipelines.length - pipelinesBefore === 2
    && JSON.stringify(calls.pipelines.slice(pipelinesBefore).map((p) => p.compute.entryPoint).sort())
      === JSON.stringify(Object.values(SLEEPING_CONSUMER_ENTRY_POINTS).sort()));
  check('every consumer pipeline receives the capacity as the cap constant',
    calls.pipelines.slice(pipelinesBefore).every((p) => p.compute.constants.cap === 1024));
  check('each consumer pipeline layout holds exactly its entry subset',
    calls.pipelines.slice(pipelinesBefore).every((p) => {
      const key = Object.keys(SLEEPING_CONSUMER_ENTRY_POINTS)
        .find((k) => SLEEPING_CONSUMER_ENTRY_POINTS[k] === p.compute.entryPoint);
      const entries = p.layout.bindGroupLayouts[0].desc.entries;
      return JSON.stringify(entries.map((e) => e.binding))
        === JSON.stringify(SLEEPING_CONSUMER_ENTRY_BINDINGS[key]);
    }));
  check('buffer sizes follow the fixed blocks and capacity',
    cs.paramsBuf.desc.size === SLEEPING_ATTR_PARAMS_BYTES && SLEEPING_ATTR_PARAMS_BYTES === 16
    && cs.attrBuf.desc.size === 1024 * SLEEPING_ATTR_BYTES_PER_PARTICLE
    && SLEEPING_ATTR_BYTES_PER_PARTICLE === 16);
  check('the copy is readable back (STORAGE | COPY_SRC), the params writable (STORAGE | COPY_DST)',
    cs.attrBuf.desc.usage === (GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
    && cs.paramsBuf.desc.usage === (GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST));
  {
    const w = calls.writes.find((x) => x.buffer === cs.paramsBuf);
    check('params carry the Sleeping internal sleepDelay, the rest zeroed',
      w && w.data[0] === SLEEPING_INTERNAL_DEFAULTS.sleepDelay
      && w.data[1] === 0 && w.data[2] === 0 && w.data[3] === 0,
      w ? JSON.stringify(Array.from(w.data)) : 'no write');
  }
  {
    const rb = cs.bindGroups.aliveRebuild.desc.entries;
    const pb = cs.bindGroups.attrPublish.desc.entries;
    check('rebuild bind group references the Sleeping master and Ki-2 alive flags',
      rb.find((e) => e.binding === 1).resource.buffer === sl.sleepStateBuf
      && rb.find((e) => e.binding === 2).resource.buffer === fl.aliveFlagsBuf);
    check('publish bind group references params, the master and the copy',
      pb.find((e) => e.binding === 0).resource.buffer === cs.paramsBuf
      && pb.find((e) => e.binding === 1).resource.buffer === sl.sleepStateBuf
      && pb.find((e) => e.binding === 3).resource.buffer === cs.attrBuf);
  }
  check('a capacity mismatch between Sleeping and Ki-2 is rejected',
    (() => {
      const fl512 = createWebgpuFreeList(device, 512);
      try { createWebgpuSleepingConsumer(device, sl, fl512); return false; } catch { return true; }
    })());

  const { encoder, passes } = mockEncoder();
  encodeSleepingAliveRebuild(cs, fl, encoder);
  check('alive rebuild chains rebuild -> compactReset -> compact -> indirect, in order',
    passes.length === 4
    && passes[0].pipeline === cs.pipelines.aliveRebuild && passes[0].n === 4
    && passes[1].pipeline === fl.pipelines.compactReset && passes[1].n === 1
    && passes[2].pipeline === fl.pipelines.compact && passes[2].n === 4
    && passes[3].pipeline === fl.pipelines.indirect && passes[3].n === 1,
    JSON.stringify(passes.map((p) => p.n)));
  passes.length = 0;
  encodeSleepingAttrPublish(cs, encoder);
  check('attr publish dispatches ceil(cap/256) workgroups on the publish pipeline',
    passes.length === 1 && passes[0].pipeline === cs.pipelines.attrPublish
    && passes[0].n === Math.ceil(1024 / SLEEPING_CONSUMER_WORKGROUP),
    JSON.stringify(passes.map((p) => p.n)));

  destroyWebgpuSleepingConsumer(cs);
  check('destroy covers the consumer buffers exactly once',
    cs.paramsBuf.destroyed === 1 && cs.attrBuf.destroyed === 1);
  destroyWebgpuSleeping(sl);
  destroyWebgpuFreeList(fl);
}

// ── Transcription vs the CPU core ───────────────────────
// A JS transcription of the two consumer passes over the
// CPU core's resulting state: the rebuilt alive set must
// equal the manager's awake set, and the published value
// per particle must match the packing formula.
{
  const count = 8;
  const mgr = new ParticleSleepManager(count);
  const delay = DEFAULT_PARTICLE_SLEEP_CONFIG.sleepDelay;
  const velocities = new Float32Array(count * 3);
  // Particles 0..3 calm (speed 0), 4..7 fast (speed 10).
  for (let i = 4; i < count; i++) velocities[i * 3] = 10;
  for (let s = 0; s < 6; s++) mgr.step({ dt: 0.1, velocities });
  check('scenario sanity: the calm half fell asleep, the fast half did not',
    mgr.sleepingCount === 4 && mgr.awakeCount === 4,
    `sleeping=${mgr.sleepingCount} awake=${mgr.awakeCount}`);
  const awakeSet = new Set(Array.from(mgr.collectAwakeIndices().slice(0, mgr.awakeCount)));
  let aliveOk = true;
  let packOk = true;
  for (let i = 0; i < count; i++) {
    const alive = mgr.sleeping[i] === 1 ? 0 : 1; // the rebuild transcription
    if ((alive === 1) !== awakeSet.has(i)) aliveOk = false;
    const packed = packSleepAttrValue(mgr.sleeping[i] === 1, mgr.sleepTimer[i], delay);
    const expected = mgr.sleeping[i] === 1 ? -1 : (i < 4 ? Math.min(mgr.sleepTimer[i] / delay, 1) : 0);
    if (packed !== expected) packOk = false;
  }
  check('rebuilt alive set === the CPU core awake set', aliveOk);
  check('published values: sleepers -1, calm awake at their progress, fast awake 0', packOk);
}

// ── webgpuCompute.ts wiring pins ────────────────────────
{
  const src = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
  check('compute state carries the gate (default off) and the consumer field (default null)',
    src.includes('sleepingConsumption: boolean;')
    && src.includes('sleepingConsumer: WebgpuSleepingConsumerState | null;')
    && src.includes('sleepingConsumption: false,')
    && src.includes('sleepingConsumer: null,'));
  check('enable / disable / attr-copy accessors exist',
    src.includes('export function enableWebGPUSleepingConsumption(state: WebGPUComputeState): void')
    && src.includes('export function disableWebGPUSleepingConsumption(state: WebGPUComputeState): void')
    && src.includes('export function getWebGPUSleepingAttrCopy(state: WebGPUComputeState): GPUBuffer | null'));
  check('enable initialises whichever state was fresh',
    src.includes('if (freshSleeping) encodeSleepingInit(sl, enc);')
    && src.includes('if (freshFreeList) encodeFreeListInit(fl, enc);'));
  check('destroy hook covers the consumer before the Sleeping state',
    src.includes('if (state.sleepingConsumer) destroyWebgpuSleepingConsumer(state.sleepingConsumer);')
    && src.indexOf('destroyWebgpuSleepingConsumer(state.sleepingConsumer)')
      < src.indexOf('destroyWebgpuSleeping(state.sleeping)'));
  const stepStart = src.indexOf('export function stepWebGPUCompute');
  const stepBody = stepStart >= 0 ? src.slice(stepStart, src.indexOf('\nexport ', stepStart + 10)) : '';
  const gateAt = stepBody.indexOf('state.sleepingConsumption && state.sleeping && state.sleepingConsumer && delta > 0');
  check('the step consumption block sits behind the gate',
    stepStart >= 0 && gateAt >= 0);
  check('the block steps the machine on velOut (in-place apply)',
    stepBody.includes('encodeSleepingStep(device, state.sleeping, enc,')
    && stepBody.includes('dt: delta, velocities: velOut, velOut,'));
  check('the block runs the alive rebuild and the publish',
    stepBody.includes('encodeSleepingAliveRebuild(state.sleepingConsumer, state.freeList, enc);')
    && stepBody.includes('encodeSleepingAttrPublish(state.sleepingConsumer, enc);'));
  const velEnd = stepBody.indexOf('velPass.end()');
  const demAt = stepBody.indexOf('// Grains DEM (stage 2-1)');
  check('the block sits after the velocity pass and before the DEM group',
    velEnd >= 0 && gateAt > velEnd && demAt > gateAt,
    `velEnd=${velEnd} gate=${gateAt} dem=${demAt}`);
  const markerAt = stepBody.indexOf('// Foundation Ki-10 consumption');
  const before = markerAt >= 0 ? stepBody.slice(0, markerAt) : stepBody;
  const blockEnd = stepBody.indexOf('encodeSleepingAttrPublish(state.sleepingConsumer, enc);');
  const blockClose = blockEnd >= 0 ? stepBody.indexOf('\n  }\n', blockEnd) : -1;
  const after = blockClose >= 0 ? stepBody.slice(blockClose + 5) : '';
  // Follow-up (2026-12-07, Ki-10 DEM sleep stage): the DEM
  // group now also reads the Sleeping state — the DEM sleep
  // mask in its lifecycle / integrate passes, gated on
  // exactly this block's condition (the gate lands in the
  // DEM uniform's DEM_FLAG_SLEEP_MASK bit) — because while
  // DEM owns the position / velocity update, its integrate
  // pass otherwise re-moves sleepers with contact forces
  // after this block has zeroed them. The invariant this
  // pin protects is unchanged: outside the gated block and
  // that gated DEM wiring (the two statements stripped
  // below, whose presence is asserted), the step touches
  // no sleeping state, and both are inert while the gate
  // is off. The DEM wiring's shape is pinned by
  // scripts/wavec-ki10-dem-sleep.test.mjs.
  const demMaskAt = after.indexOf('const demSleepMask = Boolean(');
  const demMaskEnd = demMaskAt >= 0 ? after.indexOf(');', demMaskAt) : -1;
  const afterDem = demMaskAt >= 0 && demMaskEnd >= 0
    ? after.slice(0, demMaskAt) + after.slice(demMaskEnd + 2)
    : after;
  const sleepBufStmt = 'const sleepBuf = state.sleeping ? state.sleeping.sleepStateBuf : ds.sleepDummyBuf;';
  const sleepBufAt = afterDem.indexOf(sleepBufStmt);
  const afterMasked = sleepBufAt >= 0
    ? afterDem.slice(0, sleepBufAt) + afterDem.slice(sleepBufAt + sleepBufStmt.length)
    : afterDem;
  check('the step touches no sleeping state outside the gated block and the gated DEM sleep-mask wiring (default behaviour unchanged)',
    markerAt >= 0 && blockClose >= 0 && demMaskAt >= 0 && sleepBufAt >= 0
    && !/sleeping|Sleeping/.test(before) && !/sleeping|Sleeping/.test(afterMasked),
    before.slice(-80) + ' || ' + after.slice(0, 80));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
