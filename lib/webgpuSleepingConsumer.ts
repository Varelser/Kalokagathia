// lib/webgpuSleepingConsumer.ts
// Foundation Ki-10 consumption stage (wave C): the
// consuming side of the GPU particle Sleeping state
// machine in lib/webgpuSleeping.ts. The Ki-10 body stage
// fixed only the consumption contract (see that module's
// header); this module is the stage that fulfils it:
//
//   1. SPH-path consumption — stepWebGPUCompute in
//      lib/webgpuCompute.ts, while the consumption gate
//      is on, steps the state machine on the velocity
//      pass's output and dispatches its apply pass on
//      velOut, so sleeper velocities read as zero
//      everywhere downstream: the position pass does not
//      move sleepers (the integration skip, as the fixed
//      point of velocity zeroing), while their positions
//      still feed the density / neighbour terms on the
//      next step — "present but motionless", the SPH
//      convention from the wave C triage.
//   2. Ki-2 alive-flag rebuild — encodeSleepingAliveRebuild
//      rewrites Ki-2's aliveFlags from the sleep state
//      (awake = sleeping flag 0) and runs Ki-2's own
//      compaction + indirect-args refresh, so the awake
//      set is what Ki-2's alive list / indirect dispatch
//      publish. The rebuild overwrites the flags
//      wholesale: while consumption is on, the sleep
//      state is the source of truth for liveness (Ki-2's
//      spawn / despawn batches stay the mechanism for
//      consumers that drive the flags themselves; the
//      two drivers are not to be mixed on one state).
//   3. Attribute-slot publication — encodeSleepingAttrPublish
//      writes a READ-ONLY COPY of the sleep state into
//      attrBuf, in the attribute-slot data form (one
//      vec4f per particle, the interleaved RGBA layout
//      the Ki-3 view consumes): channel .r carries the
//      packed state, .gba are 0 (reserved). The solver
//      master (sleepState in lib/webgpuSleeping.ts) is
//      never published itself — the copy is the only
//      surface attribute consumers (the Ki-3 view, the
//      expression language) may read, so nothing outside
//      the solver can corrupt the master. Packing follows
//      the isolated README's slot form (sign carries the
//      flag): value = +clamp(timer / sleepDelay, 0, 1)
//      while awake (calm progress toward sleep), and the
//      negated value while sleeping. The state machine
//      only sleeps a particle once timer >= sleepDelay,
//      so a sleeper publishes exactly -1.
//
// The gate: nothing in this module is created or
// dispatched until a consumer calls
// enableWebGPUSleepingConsumption in lib/webgpuCompute.ts.
// The frame loop never ensures this state, the gate flag
// starts false, and while it is off the step dispatches
// nothing extra — default behaviour is unchanged. No
// registry keys: thresholds stay the Sleeping module's
// internal constants, and enablement is a programmatic
// opt-in by a consuming stage, not a user setting.
//
// Known boundary: while the Grains DEM group owns a step
// it replaces the position pass and its integrate pass
// can still write sleeper velocities after the apply
// pass (the consumption block sits between the velocity
// pass and the DEM group, so DEM reads zeroed sleeper
// velocities as inputs). DEM-active scenes are outside
// this stage's target (the SPH path); making DEM's own
// passes sleeping-aware is a separate remainder.
//
// Bind configuration follows Ki-2's candidate B (see
// lib/webgpuFreeList.ts): each entry point gets a layout
// holding only the bindings it statically uses — the
// maximum is 3, well inside the default per-stage limit
// of 8.

import {
  createEntryPointBindGroupLayout,
  encodeFreeListCompact,
  type FreeListBindingDecl,
  type WebgpuFreeListState,
} from './webgpuFreeList';
import { registerGpuState, unregisterGpuState } from './gpuStateAccounting';
import type { WebgpuSleepingState } from './webgpuSleeping';

/** Workgroup size of the per-particle passes. */
export const SLEEPING_CONSUMER_WORKGROUP = 256;

/** Byte size of the publish params block (one f32 used). */
export const SLEEPING_ATTR_PARAMS_BYTES = 16;
/** Bytes per particle of the attribute-slot copy (vec4f). */
export const SLEEPING_ATTR_BYTES_PER_PARTICLE = 16;

export type SleepingConsumerEntryPoint = 'aliveRebuild' | 'attrPublish';

/** The full binding declaration table (WGSL group 0). The
 * declaration shape is Ki-2's FreeListBindingDecl, reused
 * so the same table-driven layout builder applies. */
export const SLEEPING_CONSUMER_BINDINGS: readonly FreeListBindingDecl[] = [
  { binding: 0, name: 'params', type: 'read-only-storage' },
  { binding: 1, name: 'sleepState', type: 'storage' },
  { binding: 2, name: 'aliveFlags', type: 'storage' },
  { binding: 3, name: 'attrOut', type: 'storage' },
];

/** Bindings each entry point statically uses (candidate B). */
export const SLEEPING_CONSUMER_ENTRY_BINDINGS: Record<SleepingConsumerEntryPoint, readonly number[]> = {
  aliveRebuild: [1, 2],
  attrPublish: [0, 1, 3],
};

/** WGSL entry point names, keyed by SleepingConsumerEntryPoint. */
export const SLEEPING_CONSUMER_ENTRY_POINTS: Record<SleepingConsumerEntryPoint, string> = {
  aliveRebuild: 'sleep_alive_rebuild_main',
  attrPublish: 'sleep_attr_publish_main',
};

// The sleepState struct declaration repeats the Sleeping
// module's layout (12 bytes per slot: timer f32, sleeping
// atomic u32, woken atomic u32). The consumer only reads
// timer / sleeping (atomicLoad for the flag, a plain read
// for the timer the slot's own timer pass maintains).
export const SLEEPING_CONSUMER_WGSL = /* wgsl */ `
// sleeping-consumer.wgsl — Ki-10 consumption stage
// (product form): the Ki-2 alive-flag rebuild and the
// attribute-slot publication of the sleep state. Bind
// groups are built per entry point from
// SLEEPING_CONSUMER_ENTRY_BINDINGS.

override cap: u32 = 4096u;

struct SleepAttrParams {
  sleepDelay: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
}

struct SleepState {
  timer: f32,
  sleeping: atomic<u32>,
  woken: atomic<u32>,
}

@group(0) @binding(0) var<storage, read> params: SleepAttrParams;
@group(0) @binding(1) var<storage, read_write> sleepState: array<SleepState>;
@group(0) @binding(2) var<storage, read_write> aliveFlags: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> attrOut: array<vec4f>;

// Ki-2 alive-flag rebuild: the awake set (sleeping flag
// 0) becomes Ki-2's alive flags, wholesale. Ki-2's own
// compact / indirect passes run right after this in the
// same encode (encodeSleepingAliveRebuild), refreshing
// the alive list and the indirect dispatch args.
@compute @workgroup_size(256)
fn sleep_alive_rebuild_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  let sleeping = atomicLoad(&sleepState[i].sleeping);
  atomicStore(&aliveFlags[i], select(1u, 0u, sleeping == 1u));
}

// Attribute-slot publication: a read-only copy of the
// sleep state in the attribute-slot data form (one vec4f
// per particle). Channel .r packs flag + calm timer with
// the sign carrying the flag (the isolated README's slot
// form): +clamp(timer / sleepDelay, 0, 1) while awake,
// negated while sleeping — a sleeper's timer is always
// >= sleepDelay, so it publishes exactly -1. Channels
// .gba are reserved and stay 0.
@compute @workgroup_size(256)
fn sleep_attr_publish_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  let sleeping = atomicLoad(&sleepState[i].sleeping) == 1u;
  var progress = 0.0;
  if (params.sleepDelay > 0.0) {
    progress = clamp(sleepState[i].timer / params.sleepDelay, 0.0, 1.0);
  } else if (sleeping) {
    // A non-positive delay has always already elapsed, so
    // a sleeper's progress is complete: it publishes
    // exactly -1 below, never -0.
    progress = 1.0;
  }
  let packed = select(progress, -progress, sleeping);
  attrOut[i] = vec4f(packed, 0.0, 0.0, 0.0);
}
`;

/** JS twin of the publish pass's packing (see the WGSL):
 * +clamp(timer / sleepDelay, 0, 1) while awake, negated
 * while sleeping. A non-positive delay has always already
 * elapsed, so a sleeper's progress is complete and it
 * publishes exactly -1 (never -0), while an awake particle
 * publishes 0. A non-finite outcome (a NaN timer) publishes
 * the flag's settled value (-1 asleep, 0 awake) instead of
 * leaking NaN into the read-only copy. */
export function packSleepAttrValue(sleeping: boolean, timer: number, sleepDelay: number): number {
  const progress = sleepDelay > 0
    ? Math.min(Math.max(timer / sleepDelay, 0), 1)
    : (sleeping ? 1 : 0);
  const packed = sleeping ? -progress : progress;
  return Number.isFinite(packed) ? packed : (sleeping ? -1 : 0);
}

export type WebgpuSleepingConsumerState = {
  /** Pool capacity (slots); matches the Sleeping and
   * free-list states this consumer was built over. */
  capacity: number;
  pipelines: Record<SleepingConsumerEntryPoint, GPUComputePipeline>;
  /** Prebound bind groups: every binding is fixed at
   * creation (the Sleeping master, Ki-2's alive flags,
   * the publish params and the copy), so both passes
   * encode with no per-step bind-group formation. */
  bindGroups: Record<SleepingConsumerEntryPoint, GPUBindGroup>;
  /** Publish params (SleepAttrParams layout). */
  paramsBuf: GPUBuffer;
  /** The read-only publication copy, in the
   * attribute-slot data form (one vec4f per particle;
   * .r = packed sleep state, .gba = 0). Written only by
   * the publish pass; consumers bind it read-only.
   * COPY_SRC so a CPU-side reader (the Ki-3 view) can
   * stage it out. */
  attrBuf: GPUBuffer;
};

const ENTRY_POINT_KEYS: readonly SleepingConsumerEntryPoint[] = [
  'aliveRebuild',
  'attrPublish',
];

/** Write the publish params block (SleepAttrParams layout:
 * the delay in slot 0, the rest padding). */
function writeSleepAttrParams(device: GPUDevice, paramsBuf: GPUBuffer, sleepDelay: number): void {
  const params = new Float32Array(SLEEPING_ATTR_PARAMS_BYTES / 4);
  params[0] = sleepDelay;
  device.queue.writeBuffer(paramsBuf, 0, params);
}

export function createWebgpuSleepingConsumer(
  device: GPUDevice,
  sl: WebgpuSleepingState,
  fl: WebgpuFreeListState,
): WebgpuSleepingConsumerState {
  if (sl.capacity !== fl.capacity) {
    throw new Error(
      `webgpuSleepingConsumer: capacity mismatch (sleeping ${sl.capacity} vs freeList ${fl.capacity})`,
    );
  }
  const capacity = sl.capacity;
  const module = device.createShaderModule({ code: SLEEPING_CONSUMER_WGSL });
  const pipelines = {} as Record<SleepingConsumerEntryPoint, GPUComputePipeline>;
  for (const key of ENTRY_POINT_KEYS) {
    const layout = createEntryPointBindGroupLayout(
      device,
      SLEEPING_CONSUMER_BINDINGS,
      SLEEPING_CONSUMER_ENTRY_BINDINGS[key],
    );
    pipelines[key] = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: {
        module,
        entryPoint: SLEEPING_CONSUMER_ENTRY_POINTS[key],
        constants: { cap: capacity },
      },
    });
  }
  const paramsBuf = device.createBuffer({
    size: SLEEPING_ATTR_PARAMS_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  writeSleepAttrParams(device, paramsBuf, sl.config.sleepDelay);
  const attrBuf = device.createBuffer({
    size: capacity * SLEEPING_ATTR_BYTES_PER_PARTICLE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const bufferFor = (binding: number): GPUBuffer => {
    switch (binding) {
      case 0: return paramsBuf;
      case 1: return sl.sleepStateBuf;
      case 2: return fl.aliveFlagsBuf;
      case 3: return attrBuf;
      default: throw new Error(`webgpuSleepingConsumer: no buffer for binding ${binding}`);
    }
  };
  const bindGroups = {} as Record<SleepingConsumerEntryPoint, GPUBindGroup>;
  for (const key of ENTRY_POINT_KEYS) {
    bindGroups[key] = device.createBindGroup({
      layout: pipelines[key].getBindGroupLayout(0),
      entries: SLEEPING_CONSUMER_ENTRY_BINDINGS[key].map((binding) => ({
        binding,
        resource: { buffer: bufferFor(binding) },
      })),
    });
  }
  // CAND43-PREMISE-ACCOUNTING (M1): the published sleep-state
  // attribute buffer is evolving attribute state (the params
  // block is a uniform-class control buffer, unregistered).
  registerGpuState('wgpu:sleepAttr', 'attribute', attrBuf.size);
  return { capacity, pipelines, bindGroups, paramsBuf, attrBuf };
}

/**
 * Refresh the publish params' sleep delay. The state
 * machine re-reads its config on every step, but the
 * publish params are a snapshot taken at creation; a
 * caller that changes the Sleeping config's sleepDelay
 * pushes the new value through here so the publication
 * keeps packing with the delay the machine itself runs
 * with. (Nothing changes the config mid-run today — this
 * is the update path whose absence left the snapshot
 * silently stale the moment any caller did.)
 */
export function updateSleepingConsumerSleepDelay(
  device: GPUDevice,
  cs: WebgpuSleepingConsumerState,
  sleepDelay: number,
): void {
  writeSleepAttrParams(device, cs.paramsBuf, sleepDelay);
}

export function destroyWebgpuSleepingConsumer(cs: WebgpuSleepingConsumerState): void {
  cs.paramsBuf.destroy();
  cs.attrBuf.destroy();
  unregisterGpuState('wgpu:sleepAttr');
}

function encodePass(
  encoder: GPUCommandEncoder,
  pipeline: GPUComputePipeline,
  bindGroup: GPUBindGroup,
  workgroups: number,
): void {
  if (workgroups <= 0) return;
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(workgroups);
  pass.end();
}

/** Rebuild Ki-2's alive flags from the sleep state
 * (awake = sleeping flag 0) and refresh Ki-2's alive
 * list + indirect dispatch args via its own compaction
 * (reset → compact → indirect, in order, inside the
 * given encoder). */
export function encodeSleepingAliveRebuild(
  cs: WebgpuSleepingConsumerState,
  fl: WebgpuFreeListState,
  encoder: GPUCommandEncoder,
): void {
  encodePass(
    encoder,
    cs.pipelines.aliveRebuild,
    cs.bindGroups.aliveRebuild,
    Math.ceil(cs.capacity / SLEEPING_CONSUMER_WORKGROUP),
  );
  encodeFreeListCompact(fl, encoder);
}

/** Republish the read-only attribute-slot copy of the
 * sleep state (see attrBuf). */
export function encodeSleepingAttrPublish(
  cs: WebgpuSleepingConsumerState,
  encoder: GPUCommandEncoder,
): void {
  encodePass(
    encoder,
    cs.pipelines.attrPublish,
    cs.bindGroups.attrPublish,
    Math.ceil(cs.capacity / SLEEPING_CONSUMER_WORKGROUP),
  );
}
