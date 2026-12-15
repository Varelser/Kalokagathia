// Wave C, foundation item 10 — product wiring of the GPU
// particle Sleeping state machine (lib/webgpuSleeping.ts +
// the lazy state in lib/webgpuCompute.ts).
//
// The CPU core (lib/particleSleeping.ts, wave B) is the
// semantic reference. This suite pins what the wave C
// wiring adds:
//   - candidate B bind configuration: SLEEPING_BINDINGS /
//     SLEEPING_ENTRY_BINDINGS against the WGSL's static use
//     per entry point, and the storage counts (max 6 for
//     wake_neighbour — inside the default per-stage limit
//     of 8, so Ki-10 does not depend on raised limits);
//   - the WGSL semantics mirroring the CPU core: threshold
//     defaults (the internal constants), comparison
//     strictness (<, >=, >), the wake order, the
//     woken-this-step skip, counters claimed once;
//   - the host wiring against a mock GPUDevice: per-entry
//     layouts, pipeline constants, buffer sizes / usages,
//     the params block layout, encode dispatch shapes and
//     phase order, destroy coverage;
//   - the webgpuCompute.ts wiring (state field, lazy
//     ensure, destroy hook) and that stepWebGPUCompute does
//     not touch sleeping (default behaviour unchanged);
//   - mechanism equivalence with the CPU core: a JS
//     transcription of the WGSL step, run in lockstep with
//     ParticleSleepManager over shared scenarios, must
//     produce identical sleeping sets and counters.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki10-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// WebGPU host constants the module reads inside functions.
// defineProperty, not assignment (see the Ki-2 suite: a
// partial globalThis stub shadows the ambient @webgpu/types
// for the whole tsc program). Full member sets, spec values.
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
        SLEEPING_WGSL, SLEEPING_BINDINGS, SLEEPING_ENTRY_BINDINGS,
        SLEEPING_ENTRY_POINTS, SLEEPING_INTERNAL_DEFAULTS,
        SLEEPING_FLAG_NEIGHBOURS, SLEEPING_FLAG_BOUNDARY,
        SLEEPING_FLAG_ZERO_ON_SLEEP,
        SLEEPING_PARAMS_BYTES, SLEEPING_STATE_BYTES,
        SLEEPING_COUNTERS_BYTES,
        createWebgpuSleeping, destroyWebgpuSleeping,
        encodeSleepingInit, encodeSleepingStep,
      } from './lib/webgpuSleeping.ts';
      export {
        ParticleSleepManager, buildNeighboursBruteForce,
        DEFAULT_PARTICLE_SLEEP_CONFIG,
      } from './lib/particleSleeping.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  SLEEPING_WGSL, SLEEPING_BINDINGS, SLEEPING_ENTRY_BINDINGS,
  SLEEPING_ENTRY_POINTS, SLEEPING_INTERNAL_DEFAULTS,
  SLEEPING_FLAG_NEIGHBOURS, SLEEPING_FLAG_BOUNDARY,
  SLEEPING_FLAG_ZERO_ON_SLEEP,
  SLEEPING_PARAMS_BYTES, SLEEPING_STATE_BYTES,
  SLEEPING_COUNTERS_BYTES,
  createWebgpuSleeping, destroyWebgpuSleeping,
  encodeSleepingInit, encodeSleepingStep,
  ParticleSleepManager, buildNeighboursBruteForce,
  DEFAULT_PARTICLE_SLEEP_CONFIG,
} = lib;

// ── Binding declarations vs WGSL text ───────────────────────
{
  const declRe = /@binding\((\d+)\)\s+var<storage,\s*(read_write|read)>\s+(\w+)/g;
  const decls = [];
  let m;
  while ((m = declRe.exec(SLEEPING_WGSL)) !== null) {
    decls.push({
      binding: Number(m[1]),
      name: m[3],
      type: m[2] === 'read' ? 'read-only-storage' : 'storage',
    });
  }
  check('WGSL declares exactly the storage entries of SLEEPING_BINDINGS',
    JSON.stringify(decls) === JSON.stringify(
      SLEEPING_BINDINGS.filter((d) => d.type !== 'uniform').map((d) => ({ ...d }))),
    JSON.stringify(decls));
  check('params is the read-only storage block at binding 0',
    SLEEPING_WGSL.includes('@binding(0) var<storage, read> params: SleepParams;')
    && SLEEPING_BINDINGS.find((d) => d.binding === 0).type === 'read-only-storage');
}

// ── Per-entry-point static use vs SLEEPING_ENTRY_BINDINGS ──
function entryBody(wgsl, entryName) {
  const start = wgsl.indexOf(`fn ${entryName}(`);
  if (start < 0) return '';
  const end = wgsl.indexOf('\n}\n', start);
  return wgsl.slice(start, end < 0 ? wgsl.length : end);
}
{
  // wakeParticle is a shared helper: bindings it touches
  // (sleepState, counters) count as used by every entry
  // point that calls it.
  const helperBody = entryBody(SLEEPING_WGSL, 'wakeParticle');
  const nameToBinding = new Map(SLEEPING_BINDINGS.map((d) => [d.name, d.binding]));
  const helperUsed = new Set();
  for (const [name, binding] of nameToBinding) {
    if (new RegExp(`\\b${name}\\b`).test(helperBody)) helperUsed.add(binding);
  }
  for (const [key, entryName] of Object.entries(SLEEPING_ENTRY_POINTS)) {
    const body = entryBody(SLEEPING_WGSL, entryName);
    const used = new Set();
    for (const [name, binding] of nameToBinding) {
      if (new RegExp(`\\b${name}\\b`).test(body)) used.add(binding);
    }
    if (/\bwakeParticle\(/.test(body)) {
      for (const b of helperUsed) used.add(b);
    }
    const table = new Set(SLEEPING_ENTRY_BINDINGS[key]);
    check(`entry ${entryName}: WGSL static use === SLEEPING_ENTRY_BINDINGS.${key}`,
      used.size === table.size && [...used].every((b) => table.has(b)),
      `wgsl=${[...used].sort()} table=${[...table].sort()}`);
  }
  const counts = Object.entries(SLEEPING_ENTRY_BINDINGS)
    .map(([k, v]) => [k, v.length]);
  const max = Math.max(...counts.map(([, n]) => n));
  check('candidate B: max storage bindings per stage is 6 (wake_neighbour), all <= 8',
    max === 6 && counts.every(([, n]) => n <= 8), JSON.stringify(counts));
}

// ── Internal constants + WGSL semantics pins ────────────────
{
  const d = SLEEPING_INTERNAL_DEFAULTS;
  const t = DEFAULT_PARTICLE_SLEEP_CONFIG;
  check('internal defaults mirror the CPU core defaults exactly',
    d.sleepSpeed === t.sleepSpeed && d.sleepDelay === t.sleepDelay
    && d.wakeDeltaV === t.wakeDeltaV && d.wakeAccel === t.wakeAccel
    && d.neighbourWakeSpeed === t.neighbourWakeSpeed
    && d.zeroVelocityOnSleep === t.zeroVelocityOnSleep,
    JSON.stringify(d));
  check('calm test is strict (< sleepSpeed)',
    SLEEPING_WGSL.includes('if (speed < params.sleepSpeed)'));
  check('sleep fires at >= sleepDelay',
    SLEEPING_WGSL.includes('if (t >= params.sleepDelay)'));
  check('impulse wake is strict (> wakeDeltaV)',
    SLEEPING_WGSL.includes('if (ev.y > params.wakeDeltaV &&'));
  check('wake-by-force is >= wakeAccel and inert at <= 0',
    SLEEPING_WGSL.includes('if (params.wakeAccel <= 0.0) { return; }')
    && SLEEPING_WGSL.includes('if (length(externalAccel[i].xyz) >= params.wakeAccel)'));
  check('neighbour wake is >= neighbourWakeSpeed, sleeping neighbours skipped',
    SLEEPING_WGSL.includes('if (length(velocities[j].xyz) >= params.neighbourWakeSpeed)')
    && SLEEPING_WGSL.includes('if (atomicLoad(&sleepState[j].sleeping) == 1u) { continue; }'));
  check('support loss: empty neighbour range wakes',
    SLEEPING_WGSL.includes('if (end <= start) { wakeParticle(i); return; }'));
  check('wake transitions are claimed once via atomicExchange',
    SLEEPING_WGSL.includes('let was = atomicExchange(&sleepState[i].sleeping, 0u);')
    && SLEEPING_WGSL.includes('atomicAdd(&counters.totalWakes, 1u);'));
  check('woken-this-step particles skip calm accumulation (woken flag)',
    SLEEPING_WGSL.includes('if (atomicExchange(&sleepState[i].woken, 0u) == 1u)'));
  check('boundary wake needs a version change after first sight',
    SLEEPING_WGSL.includes('atomicLoad(&counters.hasBoundaryVersion) == 1u')
    && SLEEPING_WGSL.includes('params.boundaryVersion != atomicLoad(&counters.lastBoundaryVersion)'));
  check('apply preserves the w component while zeroing xyz',
    SLEEPING_WGSL.includes('velOut[i] = vec4f(0.0, 0.0, 0.0, w);'));
  check('no registry key or config-key reference in the module WGSL',
    !/gpgpu[A-Z]/.test(SLEEPING_WGSL));
}

// ── Host wiring against a mock device ───────────────────────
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
    },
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
  check('eight pipelines are created, one per entry point',
    calls.pipelines.length === 8
    && JSON.stringify(calls.pipelines.map((p) => p.compute.entryPoint).sort())
      === JSON.stringify(Object.values(SLEEPING_ENTRY_POINTS).sort()));
  check('every pipeline receives the capacity as the cap constant',
    calls.pipelines.every((p) => p.compute.constants.cap === 1024));
  check('each pipeline layout holds exactly its entry subset',
    calls.pipelines.every((p) => {
      const key = Object.keys(SLEEPING_ENTRY_POINTS)
        .find((k) => SLEEPING_ENTRY_POINTS[k] === p.compute.entryPoint);
      const entries = p.layout.bindGroupLayouts[0].desc.entries;
      return JSON.stringify(entries.map((e) => e.binding))
        === JSON.stringify(SLEEPING_ENTRY_BINDINGS[key]);
    }));
  check('buffer sizes follow capacity and the fixed blocks',
    sl.sleepStateBuf.desc.size === 1024 * SLEEPING_STATE_BYTES
    && sl.countersBuf.desc.size === SLEEPING_COUNTERS_BYTES
    && sl.paramsBuf.desc.size === SLEEPING_PARAMS_BYTES
    && SLEEPING_STATE_BYTES === 12 && SLEEPING_COUNTERS_BYTES === 24
    && SLEEPING_PARAMS_BYTES === 48);
  check('three prebound bind groups (init / boundary / wakeBoundary)',
    calls.bindGroups.length === 3);
  check('invalid capacity is rejected',
    (() => { try { createWebgpuSleeping(device, 0); return false; } catch { return true; } })());

  const { encoder, passes } = mockEncoder();
  encodeSleepingInit(sl, encoder);
  check('init dispatches ceil(cap/256) workgroups',
    passes.length === 1 && passes[0].n === 4 && passes[0].pipeline === sl.pipelines.init);

  // Minimal step: velocities only.
  passes.length = 0; calls.writes.length = 0;
  const velBuf = { desc: { size: 1024 * 16 }, destroy() {} };
  encodeSleepingStep(device, sl, encoder, { dt: 1 / 60, velocities: velBuf });
  check('minimal step dispatches boundary -> wakeBoundary -> timer only',
    passes.length === 3
    && passes[0].pipeline === sl.pipelines.boundary && passes[0].n === 1
    && passes[1].pipeline === sl.pipelines.wakeBoundary && passes[1].n === 4
    && passes[2].pipeline === sl.pipelines.timer && passes[2].n === 4,
    JSON.stringify(passes.map((p) => p.n)));
  {
    const w = calls.writes.find((x) => x.buffer === sl.paramsBuf);
    const f = new Float32Array(w.data);
    const u = new Uint32Array(w.data);
    check('params block layout: thresholds from the internal constants, flags = zero-on-sleep only',
      Math.abs(f[0] - 1 / 60) < 1e-9 && f[1] === 2.5 && f[2] === 0.5
      && f[3] === 2.5 && f[4] === 0 && f[5] === 2.5
      && u[6] === 0 && u[7] === SLEEPING_FLAG_ZERO_ON_SLEEP && u[8] === 0,
      JSON.stringify(Array.from(f.slice(0, 6))) + ' / ' + JSON.stringify(Array.from(u.slice(6, 9))));
  }

  // Full step: every input supplied.
  passes.length = 0; calls.writes.length = 0;
  const extBuf = { desc: { size: 1024 * 16 }, destroy() {} };
  const offBuf = { desc: { size: 1025 * 4 }, destroy() {} };
  const idxBuf = { desc: { size: 4096 * 4 }, destroy() {} };
  const impBuf = { desc: { size: 130 * 8 }, destroy() {} };
  const outBuf = { desc: { size: 1024 * 16 }, destroy() {} };
  encodeSleepingStep(device, sl, encoder, {
    dt: 0.016, velocities: velBuf, velOut: outBuf, externalAccel: extBuf,
    neighbours: { offsets: offBuf, indices: idxBuf },
    impulses: { buffer: impBuf, count: 130 },
    boundaryVersion: 7,
  });
  check('full step dispatches the CPU phase order with per-phase shapes',
    passes.length === 7
    && passes[0].pipeline === sl.pipelines.boundary && passes[0].n === 1
    && passes[1].pipeline === sl.pipelines.wakeBoundary && passes[1].n === 4
    && passes[2].pipeline === sl.pipelines.wakeForce && passes[2].n === 4
    && passes[3].pipeline === sl.pipelines.impulse && passes[3].n === 3
    && passes[4].pipeline === sl.pipelines.wakeNeighbour && passes[4].n === 4
    && passes[5].pipeline === sl.pipelines.timer && passes[5].n === 4
    && passes[6].pipeline === sl.pipelines.apply && passes[6].n === 4,
    JSON.stringify(passes.map((p) => p.n)));
  {
    const w = calls.writes.find((x) => x.buffer === sl.paramsBuf);
    const u = new Uint32Array(w.data);
    check('full-step params carry boundary version, all flags, impulse count',
      u[6] === 7
      && u[7] === (SLEEPING_FLAG_NEIGHBOURS | SLEEPING_FLAG_BOUNDARY | SLEEPING_FLAG_ZERO_ON_SLEEP)
      && u[8] === 130,
      JSON.stringify(Array.from(u.slice(6, 9))));
    const impBg = passes[3].bindGroup.desc.entries.find((e) => e.binding === 6);
    const nbBg = passes[4].bindGroup.desc.entries;
    check('consumer buffers route to their bindings (impulses 6, velocities 1, CSR 4/5, velOut 8)',
      impBg.resource.buffer === impBuf
      && nbBg.find((e) => e.binding === 1).resource.buffer === velBuf
      && nbBg.find((e) => e.binding === 4).resource.buffer === offBuf
      && nbBg.find((e) => e.binding === 5).resource.buffer === idxBuf
      && passes[6].bindGroup.desc.entries.find((e) => e.binding === 8).resource.buffer === outBuf);
  }
  check('dt <= 0 is rejected',
    (() => { try { encodeSleepingStep(device, sl, encoder, { dt: 0, velocities: velBuf }); return false; } catch { return true; } })());
  destroyWebgpuSleeping(sl);
  check('destroy covers every created buffer exactly once',
    calls.buffers.every((b) => b.destroyed === 1) && calls.buffers.length === 3,
    JSON.stringify(calls.buffers.map((b) => b.destroyed)));
}

// ── webgpuCompute.ts wiring pins ────────────────────────────
{
  const src = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
  check('compute state carries the lazy sleeping field',
    src.includes('sleeping: WebgpuSleepingState | null;')
    && src.includes('sleeping: null,'));
  check('ensure / get accessors exist with pool capacity',
    src.includes('export function ensureWebGPUSleeping(state: WebGPUComputeState): WebgpuSleepingState')
    && src.includes('createWebgpuSleeping(state.device, state.texSize * state.texSize)')
    && src.includes('export function getWebGPUSleeping(state: WebGPUComputeState): WebgpuSleepingState | null'));
  check('destroy hook covers sleeping',
    src.includes('if (state.sleeping) destroyWebgpuSleeping(state.sleeping);'));
  const stepStart = src.indexOf('export function stepWebGPUCompute');
  const stepBody = stepStart >= 0 ? src.slice(stepStart, src.indexOf('\nexport ', stepStart + 10)) : '';
  // Follow-up (2026-12-01, Ki-10 consumption stage,
  // lib/webgpuSleepingConsumer.ts): the step now carries
  // the consumption block, gated on
  // state.sleepingConsumption (default false, turned on
  // only by enableWebGPUSleepingConsumption), so the
  // invariant this pin protects — default behaviour
  // unchanged — is now the gate, not the absence. The
  // block's shape is pinned by
  // scripts/wavec-ki10-sleeping-consumer.test.mjs.
  check('the frame loop touches sleeping only behind the default-off consumption gate',
    stepStart >= 0
    && stepBody.includes('state.sleepingConsumption && state.sleeping && state.sleepingConsumer && delta > 0')
    && src.includes('sleepingConsumption: false,'),
    stepBody.slice(0, 80));
}

// ── Mechanism equivalence with the CPU core ─────────────────
// A JS transcription of the WGSL step (dispatch order:
// boundary -> wakeBoundary -> wakeForce -> impulse ->
// wakeNeighbour -> timer -> apply), run in lockstep with
// ParticleSleepManager. Scenarios avoid the two documented
// divergence corners (mid-dispatch neighbour visibility
// with retained sleeper speeds); everywhere else the
// sleeping sets and counters must agree after every step.
function makeWgslSim(count, config) {
  const cfg = { ...SLEEPING_INTERNAL_DEFAULTS, ...config };
  const timer = new Float32Array(count);
  const sleeping = new Uint8Array(count);
  const woken = new Uint8Array(count);
  const counters = { sleepingCount: 0, totalWakes: 0, totalSleeps: 0 };
  let lastBoundary = null;
  let boundaryPending = false;
  const wake = (i) => {
    if (sleeping[i] === 1) {
      sleeping[i] = 0; timer[i] = 0; woken[i] = 1;
      counters.totalWakes += 1; counters.sleepingCount -= 1;
    }
  };
  const speed = (vel, i) => Math.sqrt(vel[i * 3] ** 2 + vel[i * 3 + 1] ** 2 + vel[i * 3 + 2] ** 2);
  return {
    sleeping, timer, counters,
    step(input) {
      const { dt, velocities } = input;
      // boundary bookkeeping + wake
      boundaryPending = false;
      if (input.boundaryVersion !== undefined && input.boundaryVersion !== null) {
        if (lastBoundary !== null && input.boundaryVersion !== lastBoundary) boundaryPending = true;
        lastBoundary = input.boundaryVersion;
      }
      if (boundaryPending) for (let i = 0; i < count; i++) wake(i);
      // wake-by-force
      const ext = input.externalAccel ?? null;
      if (ext && cfg.wakeAccel > 0) {
        for (let i = 0; i < count; i++) {
          if (sleeping[i] !== 1) continue;
          if (speed(ext, i) >= cfg.wakeAccel) wake(i);
        }
      }
      // impulses
      if (input.impulses) {
        for (const ev of input.impulses) {
          if (ev.index < 0 || ev.index >= count) continue;
          if (sleeping[ev.index] === 1 && ev.deltaV > cfg.wakeDeltaV) wake(ev.index);
        }
      }
      // neighbour disturbance + support loss
      const nb = input.neighbours ?? null;
      if (nb) {
        for (let i = 0; i < count; i++) {
          if (sleeping[i] !== 1) continue;
          const start = nb.offsets[i]; const end = nb.offsets[i + 1];
          if (end - start <= 0) { wake(i); continue; }
          for (let k = start; k < end; k++) {
            const j = nb.indices[k];
            if (j === i || sleeping[j] === 1) continue;
            if (speed(velocities, j) >= cfg.neighbourWakeSpeed) { wake(i); break; }
          }
        }
      }
      // timer update over particles awake at phase start,
      // skipping this-step wakes (the woken flag)
      for (let i = 0; i < count; i++) {
        if (sleeping[i] === 1) continue;
        if (woken[i] === 1) { woken[i] = 0; timer[i] = 0; continue; }
        if (speed(velocities, i) < cfg.sleepSpeed) {
          timer[i] += dt;
          if (timer[i] >= cfg.sleepDelay) {
            sleeping[i] = 1;
            counters.sleepingCount += 1; counters.totalSleeps += 1;
            if (cfg.zeroVelocityOnSleep) {
              velocities[i * 3] = 0; velocities[i * 3 + 1] = 0; velocities[i * 3 + 2] = 0;
            }
          }
        } else {
          timer[i] = 0;
        }
      }
    },
  };
}

function lockstep(name, count, config, script) {
  const mgr = new ParticleSleepManager(count, config);
  const sim = makeWgslSim(count, config);
  const velMgr = new Float32Array(count * 3);
  const velSim = new Float32Array(count * 3);
  let ok = true;
  let detail = '';
  for (let s = 0; s < script.length && ok; s++) {
    const entry = script[s];
    const input = (typeof entry === 'function' ? entry(s, velMgr, velSim) : entry) ?? {};
    mgr.step({ ...input, velocities: velMgr });
    sim.step({ ...input, velocities: velSim });
    const sameSet = mgr.sleeping.length === sim.sleeping.length
      && mgr.sleeping.every((v, i) => v === sim.sleeping[i]);
    const sameCounts = mgr.sleepingCount === sim.counters.sleepingCount
      && mgr.totalWakes === sim.counters.totalWakes
      && mgr.totalSleeps === sim.counters.totalSleeps;
    const sameVel = velMgr.every((v, i) => v === velSim[i]);
    if (!sameSet || !sameCounts || !sameVel) {
      ok = false;
      detail = `step ${s}: set=${sameSet} counts=${sameCounts} vel=${sameVel} `
        + `mgrSleep=${mgr.sleepingCount} simSleep=${sim.counters.sleepingCount} `
        + `mgrWakes=${mgr.totalWakes} simWakes=${sim.counters.totalWakes}`;
    }
  }
  check(`equivalence: ${name}`, ok, detail);
  return { mgr, sim };
}

const DT = 1 / 60;
const calm = (n) => Array.from({ length: n }, () => ({ dt: DT }));

// (A) calm group falls asleep on schedule
lockstep('calm group sleeps after the delay', 32, undefined, calm(35));
// (B) speed exactly at the threshold never sleeps; just below does
lockstep('threshold boundary (== sleepSpeed stays awake)', 2, undefined,
  Array.from({ length: 40 }, () => (s, vm, vs) => {
    for (const v of [vm, vs]) { v[0] = 2.5; v[3] = 2.49; }
    return { dt: DT };
  }));
// (C) impulse wakes one, neighbour disturbance wakes its ring only
{
  const pos = new Float32Array([
    0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0,
    100, 0, 0, 101, 0, 0, 100, 1, 0, 101, 1, 0,
  ]);
  const nb = buildNeighboursBruteForce(pos, 8, 1.5);
  const steps = Array.from({ length: 40 }, () => () => ({ dt: DT, neighbours: nb }));
  steps.push((s, vm, vs) => {
    for (const v of [vm, vs]) { v[0] = 10; } // particle 0 moves fast after waking
    return { dt: DT, neighbours: nb, impulses: [{ index: 0, deltaV: 10 }] };
  });
  steps.push(...Array.from({ length: 5 }, () => () => ({ dt: DT, neighbours: nb })));
  const { mgr } = lockstep('impulse + neighbour ring wake', 8, undefined, steps);
  check('ring wake reaches exactly one ring (particle 2 stays asleep)',
    mgr.sleeping[1] === 0 && mgr.sleeping[2] === 1 && mgr.sleeping[4] === 1,
    `sleeping=${[...mgr.sleeping]}`);
}
// (D) boundary version: first sight records, change wakes all
{
  const steps = calm(35);
  steps.push(() => ({ dt: DT, boundaryVersion: 1 }));
  steps.push(() => ({ dt: DT, boundaryVersion: 1 }));
  steps.push(() => ({ dt: DT, boundaryVersion: 2 }));
  const { mgr } = lockstep('boundary change wakes all sleepers', 16, undefined, steps);
  check('all sleepers woke on the version change', mgr.sleepingCount === 0,
    `sleeping=${mgr.sleepingCount}`);
}
// (E) wake-by-force at a custom threshold (inert below it)
{
  const ext = new Float32Array(4 * 3);
  ext[0] = 10; // particle 0: |a| = 10 >= 10 wakes
  ext[3] = 9.9; // particle 1: below, stays asleep
  const steps = calm(35);
  steps.push(() => ({ dt: DT, externalAccel: ext }));
  const { mgr } = lockstep('wake-by-force threshold', 4, { wakeAccel: 10 }, steps);
  check('force woke exactly the at-threshold particle',
    mgr.sleeping[0] === 0 && mgr.sleeping[1] === 1, `sleeping=${[...mgr.sleeping]}`);
}
// (F) support loss only when a list is supplied
{
  const empty = { offsets: new Int32Array(5), indices: new Int32Array(0) };
  const steps = calm(35);
  steps.push(() => ({ dt: DT })); // no list: no support-loss wake
  steps.push(() => ({ dt: DT, neighbours: empty }));
  const { mgr } = lockstep('support loss needs a supplied list', 4, undefined, steps);
  check('empty supplied list woke every sleeper', mgr.sleepingCount === 0,
    `sleeping=${mgr.sleepingCount}`);
}
// (G) impulse strictness at the boundary value
{
  const steps = calm(35);
  steps.push(() => ({ dt: DT, impulses: [{ index: 0, deltaV: 2.5 }] }));
  steps.push(() => ({ dt: DT, impulses: [{ index: 1, deltaV: 2.5001 }] }));
  const { mgr } = lockstep('impulse strictness (== does not wake)', 4, undefined, steps);
  check('deltaV == wakeDeltaV stayed asleep, above woke',
    mgr.sleeping[0] === 1 && mgr.sleeping[1] === 0, `sleeping=${[...mgr.sleeping]}`);
}
// (H) a particle woken this step does not accumulate calm
// time until the next step (re-sleep takes a full delay)
{
  const steps = calm(35);
  steps.push(() => ({ dt: DT, impulses: [{ index: 0, deltaV: 10 }] }));
  steps.push(...calm(40));
  const { mgr, sim } = lockstep('woken-this-step skip (re-sleep timing)', 2, undefined, steps);
  check('both re-slept the woken particle by the end',
    mgr.sleeping[0] === 1 && sim.sleeping[0] === 1);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
