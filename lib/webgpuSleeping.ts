// lib/webgpuSleeping.ts
// Foundation Ki-10: GPU particle Sleeping state machine for
// the WebGPU compute path (wave C wiring). This is the
// product form of the isolated CPU core in
// lib/particleSleeping.ts (ParticleSleepManager, ported in
// wave B byte-identical from foundation-impl/ki10-sleeping):
// the WGSL below mirrors the CPU core's step() rule for rule —
// same thresholds, same comparison strictness, same wake
// order (boundary -> wake-by-force -> impulses -> neighbour
// disturbance / support loss -> calm-timer update) — so the
// CPU core stays the semantic reference and the twin the
// calibration target.
//
// Thresholds started as INTERNAL CONSTANTS (wave C decision,
// INTEGRATION_WAVE_C_TRIAGE.md section 3, approved): the
// values are the rigid-body constants the CPU core borrows
// (SLEEP_LIN_SPEED 2.5 / SLEEP_DELAY 0.5 s / WAKE_DELTA_V
// 2.5), NOT registry keys and NOT user-facing. They were
// uncalibrated against real SPH scenes on purpose; the
// calibration ladder runs over the CPU twin
// (scripts/wavec-ki10-sleeping-calibration.test.mjs) and the
// scene-level ladder on real GPU was a recorded remainder.
// Key-ification was to be re-judged only after that
// calibration.
//
// C-group C7 re-judgment (after the scene ladder ran): the
// calm threshold sleepSpeed — the one threshold the ladder
// swept with a discriminating range (0.25-0.5) — is now a
// registry key, gpgpuParticleSleepSpeed (default 2.5, the
// value the internal constant carried, so default behaviour
// is unchanged). The wiring applies the resolved key value
// to the state's config at the step's encode site
// (lib/webgpuCompute.ts). The remaining thresholds stay
// internal constants: the ladder did not sweep them, so no
// calibrated default or range exists for them. The
// rigid-body constants in lib/rigidBodies.ts are a separate
// lineage and are NOT driven by this key.
//
// Bind configuration follows Ki-2's candidate B (see
// lib/webgpuFreeList.ts): the WGSL declares all nine
// bindings, but each entry point gets its own bind group
// layout holding ONLY the bindings it statically uses —
// the maximum is wake_neighbour's 6, inside the default
// per-stage limit of 8, so this module does not depend on
// the device's raised requiredLimits. The table-driven
// layout builder is Ki-2's, imported unchanged.
//
// Consumption contract (what the state machine guarantees
// to the passes that will read it, Ki-10 next stage):
//   - a sleeping particle's velocity is zero: the timer
//     pass mirrors the CPU core's zero-on-sleep through
//     sleep_apply_main, which a consumer dispatches after
//     its velocity pass so sleeper velocities read as zero
//     everywhere downstream (density contribution of a
//     sleeper is therefore "present but motionless", the
//     SPH convention from the triage);
//   - sleepState / counters are solver-internal masters.
//     Publication to the attribute slots (Ki-3 view) is a
//     read-only COPY made by the consuming stage, never the
//     master itself (triage section 3 decision, recorded in
//     the wave C Ki-10 integration record);
//   - the awake set is the Ki-2 connection point: a
//     consumer rebuilds Ki-2 alive flags from sleepState
//     (awake = sleeping flag 0) and feeds Ki-2 compaction /
//     indirect dispatch. That rebuild is part of the
//     consuming stage, not of this module.
//
// Lifecycle: the state is created lazily by
// ensureWebGPUSleeping in lib/webgpuCompute.ts. Until a
// consumer ensures it, nothing is allocated and nothing is
// dispatched; the frame loop does not touch it, so default
// behaviour is unchanged. No registry keys.
//
// Known one-step divergences from the CPU core (both only
// in corners the default configuration cannot reach, or
// where the CPU order itself is index-order dependent):
//   - wake sources run as separate dispatches in the CPU
//     order; inside the neighbour dispatch, a neighbour
//     woken by the neighbour rule itself is not guaranteed
//     visible to other invocations in the same dispatch.
//     With zeroVelocityOnSleep on (the default) such a
//     neighbour's speed is 0 and the CPU core would not
//     propagate through it either; with zeroing off, a
//     retained-speed sleeper woken mid-dispatch can wake
//     its own neighbours one step later than the CPU core.
//   - a particle woken this step does not accumulate calm
//     time this step (the CPU core iterates the previous
//     step's awake list); the WGSL carries a woken flag
//     per particle to reproduce exactly that.

import {
  createEntryPointBindGroupLayout,
  type FreeListBindingDecl,
} from './webgpuFreeList';
import { registerGpuState, unregisterGpuState } from './gpuStateAccounting';

/** Particle Sleeping configuration. Field-for-field the
 * CPU core's ParticleSleepConfig (lib/particleSleeping.ts);
 * the product test pins the defaults to the twin's. */
export interface WebgpuSleepingConfig {
  /** Calm threshold: speed strictly below this accumulates
   * sleep time. Key-driven on the product wiring
   * (gpgpuParticleSleepSpeed, default 2.5). */
  sleepSpeed: number;
  /** Seconds of sustained calm before sleeping. */
  sleepDelay: number;
  /** Impulse wake: deltaV strictly greater than this wakes a sleeper. */
  wakeDeltaV: number;
  /** Wake-by-force threshold on |externalAccel|; <= 0 disables. */
  wakeAccel: number;
  /** An awake neighbour at or above this speed wakes a sleeper. */
  neighbourWakeSpeed: number;
  /** Zero a sleeper's velocity (sleep_apply_main). */
  zeroVelocityOnSleep: boolean;
}

/** Module defaults: the CPU core's defaults, i.e. the
 * rigid-body constants (lib/rigidBodies.ts SLEEP_LIN_SPEED /
 * SLEEP_DELAY / WAKE_DELTA_V). These remain the fallback the
 * state is created with; for sleepSpeed the registry key
 * gpgpuParticleSleepSpeed (default 2.5, this same value)
 * drives the running config through the wiring — see the
 * header. The other fields stay internal constants. */
export const SLEEPING_INTERNAL_DEFAULTS: WebgpuSleepingConfig = {
  sleepSpeed: 2.5,
  sleepDelay: 0.5,
  wakeDeltaV: 2.5,
  wakeAccel: 0,
  neighbourWakeSpeed: 2.5,
  zeroVelocityOnSleep: true,
};

/** Workgroup size of the per-particle passes. */
export const SLEEPING_SCAN_WORKGROUP = 256;

/** Workgroup size of the impulse batch pass. */
export const SLEEPING_BATCH_WORKGROUP = 64;

/** Params flag: a CSR neighbour list is bound this step. */
export const SLEEPING_FLAG_NEIGHBOURS = 1;
/** Params flag: a boundary version is supplied this step. */
export const SLEEPING_FLAG_BOUNDARY = 2;
/** Params flag: zero sleeper velocities in the apply pass. */
export const SLEEPING_FLAG_ZERO_ON_SLEEP = 4;

export type SleepingEntryPoint =
  | 'init'
  | 'boundary'
  | 'wakeBoundary'
  | 'wakeForce'
  | 'impulse'
  | 'wakeNeighbour'
  | 'timer'
  | 'apply';

/** The full binding declaration table (WGSL group 0). The
 * declaration shape is Ki-2's FreeListBindingDecl, reused so
 * the same table-driven layout builder applies. */
export const SLEEPING_BINDINGS: readonly FreeListBindingDecl[] = [
  { binding: 0, name: 'params', type: 'read-only-storage' },
  { binding: 1, name: 'velocities', type: 'read-only-storage' },
  { binding: 2, name: 'sleepState', type: 'storage' },
  { binding: 3, name: 'counters', type: 'storage' },
  { binding: 4, name: 'neighbourOffsets', type: 'read-only-storage' },
  { binding: 5, name: 'neighbourIndices', type: 'read-only-storage' },
  { binding: 6, name: 'impulses', type: 'read-only-storage' },
  { binding: 7, name: 'externalAccel', type: 'read-only-storage' },
  { binding: 8, name: 'velOut', type: 'storage' },
];

/** Bindings each entry point statically uses (candidate B).
 * The maximum is wake_neighbour's 6 — inside the default
 * limit of 8. */
export const SLEEPING_ENTRY_BINDINGS: Record<SleepingEntryPoint, readonly number[]> = {
  init: [2, 3],
  boundary: [0, 3],
  wakeBoundary: [2, 3],
  wakeForce: [0, 2, 3, 7],
  impulse: [0, 2, 3, 6],
  wakeNeighbour: [0, 1, 2, 3, 4, 5],
  timer: [0, 1, 2, 3],
  apply: [0, 2, 8],
};

/** WGSL entry point names, keyed by SleepingEntryPoint. */
export const SLEEPING_ENTRY_POINTS: Record<SleepingEntryPoint, string> = {
  init: 'sleep_init_main',
  boundary: 'sleep_boundary_main',
  wakeBoundary: 'sleep_wake_boundary_main',
  wakeForce: 'sleep_wake_force_main',
  impulse: 'sleep_impulse_main',
  wakeNeighbour: 'sleep_wake_neighbour_main',
  timer: 'sleep_timer_main',
  apply: 'sleep_apply_main',
};

// The WGSL mirrors lib/particleSleeping.ts step() — see the
// header for the rule mapping and the two documented
// one-step divergence corners. Binding numbers are fixed
// here; the per-entry-point split happens in the layouts,
// not the WGSL (Ki-2's form).
export const SLEEPING_WGSL = /* wgsl */ `
// sleeping.wgsl — Ki-10 GPU particle Sleeping state machine
// (product form; rule-for-rule mirror of the CPU core in
// lib/particleSleeping.ts). Bind groups are built per entry
// point from SLEEPING_ENTRY_BINDINGS, so no stage exceeds 6
// storage buffers even though the module declares nine.
//
// Step order (one dispatch per phase, in this order):
//   boundary -> wake_boundary -> wake_force -> impulse ->
//   wake_neighbour -> timer -> apply
// which is the CPU core's order: (3) boundary change,
// (1) wake-by-force, (2b) impulses, (2a) neighbour
// disturbance + (4) support loss, then the calm-timer
// update, then velocity zeroing for sleepers.

override cap: u32 = 4096u;

struct SleepParams {
  dt: f32,
  sleepSpeed: f32,
  sleepDelay: f32,
  wakeDeltaV: f32,
  wakeAccel: f32,
  neighbourWakeSpeed: f32,
  boundaryVersion: u32,
  flags: u32, // 1 neighbours, 2 boundary, 4 zero-on-sleep
  impulseCount: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
}

struct SleepCounters {
  sleepingCount: atomic<u32>,
  totalWakes: atomic<u32>,
  totalSleeps: atomic<u32>,
  boundaryWakePending: atomic<u32>,
  lastBoundaryVersion: atomic<u32>,
  hasBoundaryVersion: atomic<u32>,
}

// timer is written only by the particle's own timer-pass
// invocation and by wake transitions (always to 0, so
// concurrent wake writes agree). sleeping / woken are
// atomic because wake transitions are claimed from several
// passes; the exchange makes each transition count once.
struct SleepState {
  timer: f32,
  sleeping: atomic<u32>,
  woken: atomic<u32>,
}

@group(0) @binding(0) var<storage, read> params: SleepParams;
@group(0) @binding(1) var<storage, read> velocities: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> sleepState: array<SleepState>;
@group(0) @binding(3) var<storage, read_write> counters: SleepCounters;
@group(0) @binding(4) var<storage, read> neighbourOffsets: array<u32>;
@group(0) @binding(5) var<storage, read> neighbourIndices: array<u32>;
@group(0) @binding(6) var<storage, read> impulses: array<vec2f>;
@group(0) @binding(7) var<storage, read> externalAccel: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> velOut: array<vec4f>;

// Wake transition, claimed exactly once per sleep episode
// (the CPU core's wakeOne): resets the calm timer, marks
// the particle woken-this-step so the timer pass skips it
// (the CPU core iterates the previous step's awake list),
// and keeps the counters exact.
fn wakeParticle(i: u32) {
  let was = atomicExchange(&sleepState[i].sleeping, 0u);
  if (was == 1u) {
    sleepState[i].timer = 0.0;
    atomicStore(&sleepState[i].woken, 1u);
    atomicAdd(&counters.totalWakes, 1u);
    atomicSub(&counters.sleepingCount, 1u);
  }
}

// init: every particle awake, timers zero, counters zero.
// Dispatch: ceil(cap / 256) workgroups.
@compute @workgroup_size(256)
fn sleep_init_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  sleepState[i].timer = 0.0;
  atomicStore(&sleepState[i].sleeping, 0u);
  atomicStore(&sleepState[i].woken, 0u);
  if (i == 0u) {
    atomicStore(&counters.sleepingCount, 0u);
    atomicStore(&counters.totalWakes, 0u);
    atomicStore(&counters.totalSleeps, 0u);
    atomicStore(&counters.boundaryWakePending, 0u);
    atomicStore(&counters.lastBoundaryVersion, 0u);
    atomicStore(&counters.hasBoundaryVersion, 0u);
  }
}

// boundary bookkeeping (single invocation): compare the
// supplied version with the stored one and publish the
// pending flag the wake pass consumes. The first supplied
// version only records (the CPU core's lastBoundaryVersion
// starts null and never wakes on first sight).
@compute @workgroup_size(1)
fn sleep_boundary_main() {
  var pending = 0u;
  if ((params.flags & 2u) != 0u) {
    if (atomicLoad(&counters.hasBoundaryVersion) == 1u &&
        params.boundaryVersion != atomicLoad(&counters.lastBoundaryVersion)) {
      pending = 1u;
    }
    atomicStore(&counters.lastBoundaryVersion, params.boundaryVersion);
    atomicStore(&counters.hasBoundaryVersion, 1u);
  }
  atomicStore(&counters.boundaryWakePending, pending);
}

// (3) boundary change: every sleeper wakes.
@compute @workgroup_size(256)
fn sleep_wake_boundary_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  if (atomicLoad(&counters.boundaryWakePending) != 1u) { return; }
  if (atomicLoad(&sleepState[i].sleeping) == 1u) { wakeParticle(i); }
}

// (1) wake-by-force: |externalAccel| >= wakeAccel wakes a
// sleeper before integration. Inert when wakeAccel <= 0
// (rigid discipline, kept).
@compute @workgroup_size(256)
fn sleep_wake_force_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  if (params.wakeAccel <= 0.0) { return; }
  if (atomicLoad(&sleepState[i].sleeping) != 1u) { return; }
  if (length(externalAccel[i].xyz) >= params.wakeAccel) { wakeParticle(i); }
}

// (2b) impulses: one invocation per event. deltaV is the
// WOULD-BE velocity change; strictly greater wakes.
@compute @workgroup_size(64)
fn sleep_impulse_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let op = gid.x;
  if (op >= params.impulseCount) { return; }
  let ev = impulses[op];
  let idx = u32(ev.x);
  if (idx >= cap) { return; }
  if (ev.y > params.wakeDeltaV &&
      atomicLoad(&sleepState[idx].sleeping) == 1u) {
    wakeParticle(idx);
  }
}

// (2a) neighbour disturbance + (4) support loss, per
// sleeper, over the caller-supplied CSR list (the grid
// search's output form; this module never builds the
// grid). A sleeper with NO neighbours wakes (nothing holds
// it up); a sleeper with an awake neighbour at or above
// neighbourWakeSpeed wakes.
@compute @workgroup_size(256)
fn sleep_wake_neighbour_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  if ((params.flags & 1u) == 0u) { return; }
  if (atomicLoad(&sleepState[i].sleeping) != 1u) { return; }
  let start = neighbourOffsets[i];
  let end = neighbourOffsets[i + 1u];
  if (end <= start) { wakeParticle(i); return; }
  for (var k = start; k < end; k++) {
    let j = neighbourIndices[k];
    if (j == i || j >= cap) { continue; }
    if (atomicLoad(&sleepState[j].sleeping) == 1u) { continue; }
    if (length(velocities[j].xyz) >= params.neighbourWakeSpeed) {
      wakeParticle(i);
      return;
    }
  }
}

// Calm-timer update (the rigid updateSleep): an awake
// particle whose speed stays strictly below sleepSpeed
// accumulates dt; at >= sleepDelay it sleeps. Any step at
// or above the threshold resets the timer. A particle
// woken this step is skipped (woken flag), exactly like
// the CPU core iterating the previous step's awake list.
@compute @workgroup_size(256)
fn sleep_timer_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  if (atomicLoad(&sleepState[i].sleeping) == 1u) { return; }
  if (atomicExchange(&sleepState[i].woken, 0u) == 1u) {
    sleepState[i].timer = 0.0;
    return;
  }
  let speed = length(velocities[i].xyz);
  if (speed < params.sleepSpeed) {
    let t = sleepState[i].timer + params.dt;
    if (t >= params.sleepDelay) {
      let was = atomicExchange(&sleepState[i].sleeping, 1u);
      if (was == 0u) {
        sleepState[i].timer = t;
        atomicAdd(&counters.sleepingCount, 1u);
        atomicAdd(&counters.totalSleeps, 1u);
      }
    } else {
      sleepState[i].timer = t;
    }
  } else {
    sleepState[i].timer = 0.0;
  }
}

// Velocity zeroing for sleepers (the CPU core zeroes on
// the sleep transition; applying it to every sleeper each
// step is the same fixed point and keeps sleeper
// velocities at zero even if a velocity pass wrote them).
// The w component is preserved.
@compute @workgroup_size(256)
fn sleep_apply_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  if ((params.flags & 4u) == 0u) { return; }
  if (atomicLoad(&sleepState[i].sleeping) == 1u) {
    let w = velOut[i].w;
    velOut[i] = vec4f(0.0, 0.0, 0.0, w);
  }
}
`;

export type WebgpuSleepingState = {
  /** Pool capacity (slots). */
  capacity: number;
  /** Configuration this state runs with. Starts from the
   * module defaults; sleepSpeed is overwritten by the
   * key-driven wiring at the step's encode site. */
  config: WebgpuSleepingConfig;
  pipelines: Record<SleepingEntryPoint, GPUComputePipeline>;
  /** Bind groups for the passes that bind only module-owned
   * buffers (init / boundary / wakeBoundary). The remaining
   * passes bind consumer buffers (velocity ping-pong, CSR
   * lists, event batches) and form their bind groups per
   * encode from the cached pipeline layouts. */
  bindGroups: Record<'init' | 'boundary' | 'wakeBoundary', GPUBindGroup>;
  /** Step params (48 bytes, SleepParams layout). */
  paramsBuf: GPUBuffer;
  /** Per-particle state: { timer f32, sleeping atomic u32,
   * woken atomic u32 } — 12 bytes per slot. */
  sleepStateBuf: GPUBuffer;
  /** { sleepingCount, totalWakes, totalSleeps,
   * boundaryWakePending, lastBoundaryVersion,
   * hasBoundaryVersion } atomic u32s. */
  countersBuf: GPUBuffer;
};

const ENTRY_POINT_KEYS: readonly SleepingEntryPoint[] = [
  'init',
  'boundary',
  'wakeBoundary',
  'wakeForce',
  'impulse',
  'wakeNeighbour',
  'timer',
  'apply',
];

const PREBOUND_KEYS: readonly ('init' | 'boundary' | 'wakeBoundary')[] = [
  'init',
  'boundary',
  'wakeBoundary',
];

/** Byte size of the SleepParams block (WGSL struct layout). */
export const SLEEPING_PARAMS_BYTES = 48;
/** Byte size of one SleepState slot. */
export const SLEEPING_STATE_BYTES = 12;
/** Byte size of the SleepCounters block. */
export const SLEEPING_COUNTERS_BYTES = 24;

export function createWebgpuSleeping(
  device: GPUDevice,
  capacity: number,
  config: WebgpuSleepingConfig = SLEEPING_INTERNAL_DEFAULTS,
): WebgpuSleepingState {
  if (!Number.isInteger(capacity) || capacity <= 0) {
    throw new Error(`webgpuSleeping: invalid capacity ${capacity}`);
  }
  const module = device.createShaderModule({ code: SLEEPING_WGSL });
  const pipelines = {} as Record<SleepingEntryPoint, GPUComputePipeline>;
  for (const key of ENTRY_POINT_KEYS) {
    const layout = createEntryPointBindGroupLayout(
      device,
      SLEEPING_BINDINGS,
      SLEEPING_ENTRY_BINDINGS[key],
    );
    pipelines[key] = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: {
        module,
        entryPoint: SLEEPING_ENTRY_POINTS[key],
        constants: { cap: capacity },
      },
    });
  }
  const paramsBuf = device.createBuffer({
    size: SLEEPING_PARAMS_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const sleepStateBuf = device.createBuffer({
    size: capacity * SLEEPING_STATE_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const countersBuf = device.createBuffer({
    size: SLEEPING_COUNTERS_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const bufferFor = (binding: number): GPUBuffer => {
    switch (binding) {
      case 0: return paramsBuf;
      case 2: return sleepStateBuf;
      case 3: return countersBuf;
      default: throw new Error(`webgpuSleeping: no module buffer for binding ${binding}`);
    }
  };
  const bindGroups = {} as Record<'init' | 'boundary' | 'wakeBoundary', GPUBindGroup>;
  for (const key of PREBOUND_KEYS) {
    bindGroups[key] = device.createBindGroup({
      layout: pipelines[key].getBindGroupLayout(0),
      entries: SLEEPING_ENTRY_BINDINGS[key].map((binding) => ({
        binding,
        resource: { buffer: bufferFor(binding) },
      })),
    });
  }
  // CAND43-PREMISE-ACCOUNTING (M1): the sleep state and its
  // counters are solver state (the params block is a uniform-
  // class control buffer and stays unregistered).
  registerGpuState('wgpu:sleeping', 'solver-state', sleepStateBuf.size + countersBuf.size);
  return {
    capacity,
    config: { ...config },
    pipelines,
    bindGroups,
    paramsBuf,
    sleepStateBuf,
    countersBuf,
  };
}

export function destroyWebgpuSleeping(sl: WebgpuSleepingState): void {
  sl.paramsBuf.destroy();
  sl.sleepStateBuf.destroy();
  sl.countersBuf.destroy();
  unregisterGpuState('wgpu:sleeping');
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

/** Fill the state: every particle awake, timers and
 * counters zero. Must run once after creation (and after
 * any pool reset) before the first step. */
export function encodeSleepingInit(
  sl: WebgpuSleepingState,
  encoder: GPUCommandEncoder,
): void {
  encodePass(
    encoder,
    sl.pipelines.init,
    sl.bindGroups.init,
    Math.ceil(sl.capacity / SLEEPING_SCAN_WORKGROUP),
  );
}

/** One step's inputs. Buffers are consumer-owned: the
 * current velocity buffer (read for the calm / neighbour
 * tests), the velocity write target for the apply pass,
 * and the optional wake inputs in the CPU core's forms —
 * an external acceleration field, a CSR neighbour list
 * (offsets has capacity+1 entries), impulse events packed
 * as (index, deltaV) f32 pairs, and a boundary version. */
export interface SleepingStepInput {
  /** Step length in seconds (> 0). */
  dt: number;
  /** Current velocities, array<vec4f> over the pool. */
  velocities: GPUBuffer;
  /** Velocity buffer the apply pass zeroes for sleepers.
   * Omit to skip the apply pass. */
  velOut?: GPUBuffer | null;
  /** External acceleration field, array<vec4f>. Omit to
   * skip wake-by-force. */
  externalAccel?: GPUBuffer | null;
  /** CSR neighbour list buffers. Omit to skip the
   * neighbour disturbance / support-loss phase. */
  neighbours?: { offsets: GPUBuffer; indices: GPUBuffer } | null;
  /** Impulse events: a buffer of (index, deltaV) f32
   * pairs and its event count. Omit to skip impulses. */
  impulses?: { buffer: GPUBuffer; count: number } | null;
  /** Boundary version counter. Omit (or null) to disable
   * boundary waking this step. */
  boundaryVersion?: number | null;
}

/** Advance the state machine by one step, in the CPU
 * core's phase order. Phases whose input is absent are
 * not dispatched (the CPU core skips them identically).
 * The params write goes through the queue, so encode at
 * most one step per submission. */
export function encodeSleepingStep(
  device: GPUDevice,
  sl: WebgpuSleepingState,
  encoder: GPUCommandEncoder,
  input: SleepingStepInput,
): void {
  if (!(input.dt > 0)) {
    throw new Error(`webgpuSleeping: dt must be > 0, got ${input.dt}`);
  }
  const cfg = sl.config;
  const impulseCount = input.impulses ? input.impulses.count : 0;
  if (!Number.isInteger(impulseCount) || impulseCount < 0) {
    throw new Error(`webgpuSleeping: invalid impulse count ${impulseCount}`);
  }
  let flags = 0;
  if (input.neighbours) flags |= SLEEPING_FLAG_NEIGHBOURS;
  if (input.boundaryVersion !== undefined && input.boundaryVersion !== null) {
    flags |= SLEEPING_FLAG_BOUNDARY;
  }
  if (cfg.zeroVelocityOnSleep) flags |= SLEEPING_FLAG_ZERO_ON_SLEEP;

  const params = new ArrayBuffer(SLEEPING_PARAMS_BYTES);
  const f32 = new Float32Array(params);
  const u32 = new Uint32Array(params);
  f32[0] = input.dt;
  f32[1] = cfg.sleepSpeed;
  f32[2] = cfg.sleepDelay;
  f32[3] = cfg.wakeDeltaV;
  f32[4] = cfg.wakeAccel;
  f32[5] = cfg.neighbourWakeSpeed;
  u32[6] = (input.boundaryVersion ?? 0) >>> 0;
  u32[7] = flags;
  u32[8] = impulseCount;
  device.queue.writeBuffer(sl.paramsBuf, 0, params);

  const scan = Math.ceil(sl.capacity / SLEEPING_SCAN_WORKGROUP);
  const moduleBuffer = (binding: number): GPUBuffer => {
    switch (binding) {
      case 0: return sl.paramsBuf;
      case 2: return sl.sleepStateBuf;
      case 3: return sl.countersBuf;
      default: throw new Error(`webgpuSleeping: binding ${binding} is not module-owned`);
    }
  };
  const formBindGroup = (
    key: SleepingEntryPoint,
    resolve: (binding: number) => GPUBuffer,
  ): GPUBindGroup =>
    device.createBindGroup({
      layout: sl.pipelines[key].getBindGroupLayout(0),
      entries: SLEEPING_ENTRY_BINDINGS[key].map((binding) => ({
        binding,
        resource: { buffer: resolve(binding) },
      })),
    });

  // (3) boundary bookkeeping, then the boundary wake.
  encodePass(encoder, sl.pipelines.boundary, sl.bindGroups.boundary, 1);
  encodePass(encoder, sl.pipelines.wakeBoundary, sl.bindGroups.wakeBoundary, scan);

  // (1) wake-by-force (only when a field is supplied).
  if (input.externalAccel) {
    const bg = formBindGroup('wakeForce', (binding) =>
      binding === 7 ? input.externalAccel! : moduleBuffer(binding),
    );
    encodePass(encoder, sl.pipelines.wakeForce, bg, scan);
  }

  // (2b) impulses (only when events are supplied).
  if (input.impulses && impulseCount > 0) {
    const bg = formBindGroup('impulse', (binding) =>
      binding === 6 ? input.impulses!.buffer : moduleBuffer(binding),
    );
    encodePass(
      encoder,
      sl.pipelines.impulse,
      bg,
      Math.ceil(impulseCount / SLEEPING_BATCH_WORKGROUP),
    );
  }

  // (2a) neighbour disturbance + (4) support loss (only
  // when a CSR list is supplied).
  if (input.neighbours) {
    const bg = formBindGroup('wakeNeighbour', (binding) => {
      switch (binding) {
        case 1: return input.velocities;
        case 4: return input.neighbours!.offsets;
        case 5: return input.neighbours!.indices;
        default: return moduleBuffer(binding);
      }
    });
    encodePass(encoder, sl.pipelines.wakeNeighbour, bg, scan);
  }

  // Calm-timer update.
  {
    const bg = formBindGroup('timer', (binding) =>
      binding === 1 ? input.velocities : moduleBuffer(binding),
    );
    encodePass(encoder, sl.pipelines.timer, bg, scan);
  }

  // Velocity zeroing for sleepers (only with a target).
  if (input.velOut) {
    const bg = formBindGroup('apply', (binding) =>
      binding === 8 ? input.velOut! : moduleBuffer(binding),
    );
    encodePass(encoder, sl.pipelines.apply, bg, scan);
  }
}
