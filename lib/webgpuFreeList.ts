// lib/webgpuFreeList.ts
// Foundation Ki-2: GPU free list / alive list for the WebGPU
// compute path (wave C wiring). This is the product form of the
// isolated implementation in kalokagathia-pro/foundation-impl/
// ki2-freelist/ (CPU twin semantics in lib/freeList.ts, WGSL
// form verified on real GPU in the isolated gate): an atomic
// stack hands out pool slots, generation-CAS handles reject
// stale despawns, stream compaction rebuilds the alive list,
// and an indirect-args pass publishes ceil(alive / 64) for
// future dispatchWorkgroupsIndirect consumers.
//
// Semantics carried over unchanged from the isolated WGSL:
//   - spawn = atomic pop, despawn = atomic push; the allocated
//     SET after any batch equals the CPU twin's, the order
//     inside a batch does not (thread scheduling decides).
//   - NO stealing, ever: a spawn that finds the stack empty
//     writes SPAWN_FAIL and allocates nothing. Policy stays
//     with the caller (the CPU spawn planner in
//     lib/gpgpuSpawnAllocator.ts keeps spawn ORDER; this module
//     is the source of truth for slot LIVENESS — the two layers
//     stay separate, as the twin README prescribes).
//   - generations bump on free via compare-and-swap, so a
//     stale handle, or a duplicate despawn inside one batch,
//     is rejected and can never free the slot's new occupant.
//   - compaction output order is append order, not scan order
//     (the SET is the twin compact()'s set; a prefix-scan
//     variant is a drop-in replacement if scan order is ever
//     needed — set unchanged, order only).
//
// Wave C bind configuration (decision: candidate B): the WGSL
// declares all ten bindings, but each entry point gets its own
// bind group layout holding ONLY the bindings it statically
// uses — init 4, spawn 6, despawn 7 (the maximum),
// compact_reset 1, compact 3, indirect 2 storage buffers.
// Every pass fits the default per-stage limit of 8, so Ki-2
// does not depend on the device's raised requiredLimits (the
// product device already requests the adapter maximum for
// DEM; Ki-2 does not need it). The table-driven layout builder
// (FREELIST_BINDINGS / FREELIST_ENTRY_BINDINGS /
// createEntryPointBindGroupLayout) is the reusable shape for
// Ki-10's adaptive SPH, which has the same over-limit problem.
//
// Lifecycle: the state is created lazily by
// ensureWebGPUFreeList in lib/webgpuCompute.ts. Until a
// consumer ensures it, nothing is allocated and nothing is
// dispatched; no existing pass reads these buffers yet.
// Ki-10 (sleeping / adaptive SPH) is the first consumer: its
// awake set feeds compaction through aliveFlags, its split
// supply comes from the spawn batch, and the velocity /
// position passes' indirect-dispatch switch consumes
// indirectArgs (that switch is a separate Ki-2 remainder, not
// part of this wiring).

/** Slot value written to spawnResults when the stack is empty. */
import { registerGpuState, unregisterGpuState } from './gpuStateAccounting';

export const FREELIST_SPAWN_FAIL = 0xffffffff;

/** Default per-batch op cap (spawn / despawn staging size). */
export const FREELIST_DEFAULT_MAX_BATCH = 16384;

/** Workgroup size of the batch passes (matches the twin). */
export const FREELIST_BATCH_WORKGROUP = 64;

/** Workgroup size of the init / compact scan passes. */
export const FREELIST_SCAN_WORKGROUP = 256;

export type FreeListEntryPoint =
  | 'init'
  | 'spawn'
  | 'despawn'
  | 'compactReset'
  | 'compact'
  | 'indirect';

/** One binding of a module using the table-driven layout
 * builder. Buffer bindings carry their buffer type;
 * 'texture' declares a sampled float texture entry (the
 * product's compute-texture form: unfilterable-float,
 * 2d). The 'uniform' / 'texture' forms were added for
 * Ki-10 adaptive SPH stage 1, whose velocity variant
 * mixes uniforms and textures into the same table; the
 * free list's own declarations use only the storage
 * forms and are unaffected. */
export interface FreeListBindingDecl {
  binding: number;
  name: string;
  type: 'storage' | 'read-only-storage' | 'uniform' | 'texture';
}

/** The full binding declaration table (WGSL group 0). */
export const FREELIST_BINDINGS: readonly FreeListBindingDecl[] = [
  { binding: 0, name: 'counters', type: 'storage' },
  { binding: 1, name: 'freeStack', type: 'storage' },
  { binding: 2, name: 'generations', type: 'storage' },
  { binding: 3, name: 'aliveFlags', type: 'storage' },
  { binding: 4, name: 'params', type: 'read-only-storage' },
  { binding: 5, name: 'spawnResults', type: 'storage' },
  { binding: 6, name: 'despawnOps', type: 'read-only-storage' },
  { binding: 7, name: 'despawnStatus', type: 'storage' },
  { binding: 8, name: 'aliveList', type: 'storage' },
  { binding: 9, name: 'indirectArgs', type: 'storage' },
];

/** Bindings each entry point statically uses (candidate B).
 * The maximum is despawn's 7 — inside the default limit of 8. */
export const FREELIST_ENTRY_BINDINGS: Record<FreeListEntryPoint, readonly number[]> = {
  init: [0, 1, 2, 3],
  spawn: [0, 1, 2, 3, 4, 5],
  despawn: [0, 1, 2, 3, 4, 6, 7],
  compactReset: [0],
  compact: [0, 3, 8],
  indirect: [0, 9],
};

/** WGSL entry point names, keyed by FreeListEntryPoint. */
export const FREELIST_ENTRY_POINTS: Record<FreeListEntryPoint, string> = {
  init: 'init_main',
  spawn: 'spawn_main',
  despawn: 'despawn_main',
  compactReset: 'compact_reset_main',
  compact: 'compact_main',
  indirect: 'indirect_main',
};

/** Build a bind group layout holding only `usedBindings` of a
 * declaration table. This table-driven shape is the reusable
 * pattern for splitting an over-limit bind group per entry
 * point (Ki-10 adaptive SPH adopts the same form). */
export function createEntryPointBindGroupLayout(
  device: GPUDevice,
  decls: readonly FreeListBindingDecl[],
  usedBindings: readonly number[],
): GPUBindGroupLayout {
  const byBinding = new Map(decls.map((d) => [d.binding, d]));
  return device.createBindGroupLayout({
    entries: usedBindings.map((binding) => {
      const decl = byBinding.get(binding);
      if (!decl) throw new Error(`freeList: unknown binding ${binding}`);
      if (decl.type === 'texture') {
        return {
          binding,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: 'unfilterable-float' as const, viewDimension: '2d' as const },
        };
      }
      return {
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: decl.type },
      };
    }),
  });
}

// The WGSL body is the isolated gate-verified source
// (foundation-impl/ki2-freelist/wgsl/freelist.wgsl) with its
// logic unchanged; only the header notes the product bind
// configuration. Binding numbers are fixed here — the
// per-entry-point split happens in the layouts, not the WGSL.
export const FREELIST_WGSL = /* wgsl */ `
// freelist.wgsl — Ki-2 GPU free list / alive list (product
// form; logic identical to the isolated gate-verified WGSL).
// Bind groups are built per entry point from
// FREELIST_ENTRY_BINDINGS, so no stage exceeds 7 storage
// buffers even though the module declares ten bindings.
//
//   spawn   = atomic pop  (atomicSub on stackTop)
//   despawn = atomic push (atomicAdd on stackTop), gated by a
//             generation compare-and-swap
// Stealing is NOT implemented: a spawn that finds the stack
// empty fails, exactly like the CPU twin's plain spawn().

override cap: u32 = 4096u;
const SPAWN_FAIL: u32 = 0xFFFFFFFFu;
const WORKGROUP: u32 = 64u; // matches the twin's default workgroupSize

struct Counters {
  stackTop: atomic<i32>,
  aliveCount: atomic<u32>,
}

struct Params {
  count: u32,
}

@group(0) @binding(0) var<storage, read_write> counters: Counters;
@group(0) @binding(1) var<storage, read_write> freeStack: array<u32>;
@group(0) @binding(2) var<storage, read_write> generations: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> aliveFlags: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read> params: Params;
@group(0) @binding(5) var<storage, read_write> spawnResults: array<vec2<u32>>;
@group(0) @binding(6) var<storage, read> despawnOps: array<vec2<u32>>;
@group(0) @binding(7) var<storage, read_write> despawnStatus: array<u32>;
@group(0) @binding(8) var<storage, read_write> aliveList: array<u32>;
@group(0) @binding(9) var<storage, read_write> indirectArgs: array<u32, 3>;

// init: fill the stack so the first pops hand out slots in
// ascending index order (freeStack[cap-1] = 0 sits on top).
// This only fixes the INITIAL order; after mixed spawn/despawn
// batches the stack order is whatever the atomic pushes left.
// Dispatch: ceil(cap / 256) workgroups.
@compute @workgroup_size(256)
fn init_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  freeStack[i] = cap - 1u - i;
  atomicStore(&generations[i], 0u);
  atomicStore(&aliveFlags[i], 0u);
  if (i == 0u) {
    atomicStore(&counters.stackTop, i32(cap));
    atomicStore(&counters.aliveCount, 0u);
  }
}

// spawn batch: params.count threads, one spawn attempt each.
// On success the result is (slot, generation-at-allocation);
// on exhaustion it is (SPAWN_FAIL, 0) and nothing is
// allocated — no stealing, ever (policy separation).
@compute @workgroup_size(64)
fn spawn_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let op = gid.x;
  if (op >= params.count) { return; }
  let old = atomicSub(&counters.stackTop, 1);
  if (old <= 0) {
    // Stack was empty: undo the decrement and fail this op.
    atomicAdd(&counters.stackTop, 1);
    spawnResults[op] = vec2<u32>(SPAWN_FAIL, 0u);
    return;
  }
  let slot = freeStack[u32(old - 1)];
  atomicStore(&aliveFlags[slot], 1u);
  let gen = atomicLoad(&generations[slot]);
  spawnResults[op] = vec2<u32>(slot, gen);
}

// despawn batch: params.count threads, one (index, generation)
// handle each. Rejected (status 0, no state change) when the
// slot is not alive or the generation does not match — the
// CAS both checks and bumps, so duplicates within the batch
// also lose.
@compute @workgroup_size(64)
fn despawn_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let op = gid.x;
  if (op >= params.count) { return; }
  let handle = despawnOps[op];
  let index = handle.x;
  let gen = handle.y;
  var status = 0u;
  if (index < cap && atomicLoad(&aliveFlags[index]) == 1u) {
    let ex = atomicCompareExchangeWeak(&generations[index], gen, gen + 1u);
    if (ex.exchanged) {
      atomicStore(&aliveFlags[index], 0u);
      let pos = atomicAdd(&counters.stackTop, 1);
      freeStack[u32(pos)] = index;
      status = 1u;
    }
  }
  despawnStatus[op] = status;
}

// compact, step 1: reset the append counter. Separate
// dispatch — there is no cross-workgroup barrier to order
// this against the appends inside one dispatch.
@compute @workgroup_size(1)
fn compact_reset_main() {
  atomicStore(&counters.aliveCount, 0u);
}

// compact, step 2: stream compaction by atomic append. Output
// order is thread-scheduling order, NOT index order; the
// alive SET equals the CPU twin compact()'s output set.
// Dispatch: ceil(cap / 256) workgroups.
@compute @workgroup_size(256)
fn compact_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cap) { return; }
  if (atomicLoad(&aliveFlags[i]) == 1u) {
    let pos = atomicAdd(&counters.aliveCount, 1u);
    aliveList[pos] = i;
  }
}

// indirect args: [ceil(aliveCount / 64), 1, 1] — the same
// formula as the twin's indirectDispatchArgs(). aliveCount =
// 0 yields [0, 1, 1], a WebGPU no-op dispatch. Run after
// compact_main (or any time aliveCount is current).
@compute @workgroup_size(1)
fn indirect_main() {
  let n = atomicLoad(&counters.aliveCount);
  indirectArgs[0] = (n + WORKGROUP - 1u) / WORKGROUP;
  indirectArgs[1] = 1u;
  indirectArgs[2] = 1u;
}
`;

export type WebgpuFreeListState = {
  /** Pool capacity (slots). */
  capacity: number;
  /** Per-batch op cap the staging buffers were sized for. */
  maxBatch: number;
  pipelines: Record<FreeListEntryPoint, GPUComputePipeline>;
  bindGroups: Record<FreeListEntryPoint, GPUBindGroup>;
  /** { stackTop: i32, aliveCount: u32 } atomic counters. */
  countersBuf: GPUBuffer;
  freeStackBuf: GPUBuffer;
  generationsBuf: GPUBuffer;
  /** Per-slot liveness flags; Ki-10's compaction input. */
  aliveFlagsBuf: GPUBuffer;
  /** Batch op counts, one per batch pass (separate buffers so
   * a spawn and a despawn batch can share one submission
   * without write-ordering hazards on a shared params block). */
  paramsSpawnBuf: GPUBuffer;
  paramsDespawnBuf: GPUBuffer;
  /** (slot, generation) per spawn op; slot = FREELIST_SPAWN_FAIL. */
  spawnResultsBuf: GPUBuffer;
  /** (index, generation) handles per despawn op (host-written). */
  despawnOpsBuf: GPUBuffer;
  /** 1 = freed, 0 = rejected, per despawn op. */
  despawnStatusBuf: GPUBuffer;
  /** Compacted alive slot indices (append order). */
  aliveListBuf: GPUBuffer;
  /** [ceil(alive/64), 1, 1] for dispatchWorkgroupsIndirect. */
  indirectArgsBuf: GPUBuffer;
};

const ENTRY_POINT_KEYS: readonly FreeListEntryPoint[] = [
  'init',
  'spawn',
  'despawn',
  'compactReset',
  'compact',
  'indirect',
];

export function createWebgpuFreeList(
  device: GPUDevice,
  capacity: number,
  maxBatch: number = FREELIST_DEFAULT_MAX_BATCH,
): WebgpuFreeListState {
  if (!Number.isInteger(capacity) || capacity <= 0) {
    throw new Error(`webgpuFreeList: invalid capacity ${capacity}`);
  }
  if (!Number.isInteger(maxBatch) || maxBatch <= 0) {
    throw new Error(`webgpuFreeList: invalid maxBatch ${maxBatch}`);
  }
  const module = device.createShaderModule({ code: FREELIST_WGSL });
  const pipelines = {} as Record<FreeListEntryPoint, GPUComputePipeline>;
  for (const key of ENTRY_POINT_KEYS) {
    const layout = createEntryPointBindGroupLayout(
      device,
      FREELIST_BINDINGS,
      FREELIST_ENTRY_BINDINGS[key],
    );
    pipelines[key] = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: {
        module,
        entryPoint: FREELIST_ENTRY_POINTS[key],
        constants: { cap: capacity },
      },
    });
  }
  const storage = (size: number, extra: number = 0): GPUBuffer =>
    device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | extra,
    });
  const countersBuf = storage(8, GPUBufferUsage.COPY_SRC);
  const freeStackBuf = storage(capacity * 4);
  const generationsBuf = storage(capacity * 4);
  const aliveFlagsBuf = storage(capacity * 4, GPUBufferUsage.COPY_SRC);
  const paramsSpawnBuf = storage(16, GPUBufferUsage.COPY_DST);
  const paramsDespawnBuf = storage(16, GPUBufferUsage.COPY_DST);
  const spawnResultsBuf = storage(maxBatch * 8, GPUBufferUsage.COPY_SRC);
  const despawnOpsBuf = storage(maxBatch * 8, GPUBufferUsage.COPY_DST);
  const despawnStatusBuf = storage(maxBatch * 4, GPUBufferUsage.COPY_SRC);
  const aliveListBuf = storage(capacity * 4, GPUBufferUsage.COPY_SRC);
  const indirectArgsBuf = device.createBuffer({
    size: 12,
    usage:
      GPUBufferUsage.STORAGE |
      GPUBufferUsage.INDIRECT |
      GPUBufferUsage.COPY_SRC,
  });
  const bufferFor = (binding: number): GPUBuffer => {
    switch (binding) {
      case 0: return countersBuf;
      case 1: return freeStackBuf;
      case 2: return generationsBuf;
      case 3: return aliveFlagsBuf;
      case 5: return spawnResultsBuf;
      case 6: return despawnOpsBuf;
      case 7: return despawnStatusBuf;
      case 8: return aliveListBuf;
      case 9: return indirectArgsBuf;
      default: throw new Error(`webgpuFreeList: no buffer for binding ${binding}`);
    }
  };
  const bindGroups = {} as Record<FreeListEntryPoint, GPUBindGroup>;
  for (const key of ENTRY_POINT_KEYS) {
    const layout = pipelines[key].getBindGroupLayout(0);
    bindGroups[key] = device.createBindGroup({
      layout,
      entries: FREELIST_ENTRY_BINDINGS[key].map((binding) => ({
        binding,
        resource: {
          buffer:
            binding === 4
              ? key === 'spawn'
                ? paramsSpawnBuf
                : paramsDespawnBuf
              : bufferFor(binding),
        },
      })),
    });
  }
  // CAND43-PREMISE-ACCOUNTING (M1): the free-list state as one
  // aggregate entry (the two 16-byte params blocks are uniform-
  // class control buffers and stay unregistered).
  registerGpuState(
    'wgpu:freeList',
    'solver-state',
    countersBuf.size
      + freeStackBuf.size
      + generationsBuf.size
      + aliveFlagsBuf.size
      + spawnResultsBuf.size
      + despawnOpsBuf.size
      + despawnStatusBuf.size
      + aliveListBuf.size
      + indirectArgsBuf.size,
  );
  return {
    capacity,
    maxBatch,
    pipelines,
    bindGroups,
    countersBuf,
    freeStackBuf,
    generationsBuf,
    aliveFlagsBuf,
    paramsSpawnBuf,
    paramsDespawnBuf,
    spawnResultsBuf,
    despawnOpsBuf,
    despawnStatusBuf,
    aliveListBuf,
    indirectArgsBuf,
  };
}

export function destroyWebgpuFreeList(fl: WebgpuFreeListState): void {
  fl.countersBuf.destroy();
  fl.freeStackBuf.destroy();
  fl.generationsBuf.destroy();
  fl.aliveFlagsBuf.destroy();
  fl.paramsSpawnBuf.destroy();
  fl.paramsDespawnBuf.destroy();
  fl.spawnResultsBuf.destroy();
  fl.despawnOpsBuf.destroy();
  fl.despawnStatusBuf.destroy();
  fl.aliveListBuf.destroy();
  fl.indirectArgsBuf.destroy();
  unregisterGpuState('wgpu:freeList');
}

function encodePass(
  fl: WebgpuFreeListState,
  encoder: GPUCommandEncoder,
  key: FreeListEntryPoint,
  workgroups: number,
): void {
  if (workgroups <= 0) return;
  const pass = encoder.beginComputePass();
  pass.setPipeline(fl.pipelines[key]);
  pass.setBindGroup(0, fl.bindGroups[key]);
  pass.dispatchWorkgroups(workgroups);
  pass.end();
}

/** Fill the stack (ascending initial order) and zero the
 * generations / alive flags / counters. Must run once after
 * creation before any batch. */
export function encodeFreeListInit(
  fl: WebgpuFreeListState,
  encoder: GPUCommandEncoder,
): void {
  encodePass(fl, encoder, 'init', Math.ceil(fl.capacity / FREELIST_SCAN_WORKGROUP));
}

/** One spawn batch of `count` attempts. Results land in
 * spawnResultsBuf as (slot, generation) pairs. The params
 * write goes through the queue, so encode at most one spawn
 * batch per submission. */
export function encodeFreeListSpawn(
  device: GPUDevice,
  fl: WebgpuFreeListState,
  encoder: GPUCommandEncoder,
  count: number,
): void {
  if (!Number.isInteger(count) || count < 0 || count > fl.maxBatch) {
    throw new Error(`webgpuFreeList: spawn count ${count} outside 0..${fl.maxBatch}`);
  }
  if (count === 0) return;
  device.queue.writeBuffer(fl.paramsSpawnBuf, 0, new Uint32Array([count]));
  encodePass(fl, encoder, 'spawn', Math.ceil(count / FREELIST_BATCH_WORKGROUP));
}

/** One despawn batch. `ops` is a flat (index, generation)
 * handle list. Per-op outcomes land in despawnStatusBuf
 * (1 = freed, 0 = rejected). Same one-batch-per-submission
 * rule as spawn. */
export function encodeFreeListDespawn(
  device: GPUDevice,
  fl: WebgpuFreeListState,
  encoder: GPUCommandEncoder,
  ops: Uint32Array<ArrayBuffer>,
): void {
  if (ops.length % 2 !== 0) {
    throw new Error('webgpuFreeList: despawn ops must be (index, generation) pairs');
  }
  const count = ops.length / 2;
  if (count > fl.maxBatch) {
    throw new Error(`webgpuFreeList: despawn count ${count} outside 0..${fl.maxBatch}`);
  }
  if (count === 0) return;
  device.queue.writeBuffer(fl.despawnOpsBuf, 0, ops);
  device.queue.writeBuffer(fl.paramsDespawnBuf, 0, new Uint32Array([count]));
  encodePass(fl, encoder, 'despawn', Math.ceil(count / FREELIST_BATCH_WORKGROUP));
}

/** Rebuild the alive list from aliveFlags and refresh the
 * indirect dispatch args (reset → compact → indirect, in
 * order, inside the given encoder). */
export function encodeFreeListCompact(
  fl: WebgpuFreeListState,
  encoder: GPUCommandEncoder,
): void {
  encodePass(fl, encoder, 'compactReset', 1);
  encodePass(fl, encoder, 'compact', Math.ceil(fl.capacity / FREELIST_SCAN_WORKGROUP));
  encodePass(fl, encoder, 'indirect', 1);
}
