// Adaptive SPH, stage 2 (foundation Ki-10 remainder,
// design ADAPTIVE_SPH_STAGE01_DESIGN.md §3 judgement 3
// and §4 items 3 / 6 / 8; prep ADAPTIVE_SPH_DESIGN_PREP.md
// §4.3 H1 and §6 stage 2): per-particle adaptive state
// retention and the split / merge judge. Stage 1
// (lib/webgpuSphGrid.ts) replaced the neighbour supply;
// this module keeps the per-particle state the adaptive
// rules read (smoothing length h, mass, resolution
// level, liveness) and classifies split / merge
// candidates from the stage-1 grid. Execution of split /
// merge is stage 3 and is NOT here: nothing in this
// module moves a particle, changes a level, or retires a
// slot.
//
// Decisions fixed at the head of this stage:
//
//   - Retention form (prep H1): a dedicated module in
//     the Ki-10 Sleeping shape — nothing is allocated
//     until lib/webgpuCompute.ts ensures the state on an
//     adaptive frame, and the defaults are untouched
//     while the adaptive key is off. h and mass pack
//     into one vec4f per particle (.x = h, .y = mass,
//     .zw reserved for stage 3/4); level and liveness
//     pack into one u32 (bits 0..7 level, bit 8 alive).
//
//   - Liveness ownership (design §4 item 3): THIS state
//     is the source of truth for adaptive per-particle
//     state, liveness included — the same shape the
//     Sleeping consumption established (the solver-side
//     state is the truth; Ki-2's aliveFlags are a
//     projection other consumers read). The Ki-2 free
//     list stays the slot-supply mechanism: stage 3's
//     execution will pop / push slots through it and
//     rebuild its aliveFlags from this state, the way
//     encodeSleepingAliveRebuild projects the sleep
//     state. Stage 2 has no liveness transitions: the
//     init pass stands every pool slot alive at level 0
//     (the product pool's current semantics — every slot
//     is simulated), and the judge reads the alive bit
//     here and nowhere else, so no second liveness
//     record exists to reconcile.
//
//   - Neighbourhood form (design §4 item 8): the judge
//     reads the stage-1 grid AS a cell list; no CSR
//     export is built. The Sleeping consumption wiring
//     was completed without a CSR input (its phases that
//     would have consumed one are omitted there), so a
//     CSR export would have no consumer; the grid's
//     internal form (fixed-capacity lists) is unchanged.
//
//   - Thresholds (design §4 item 6): internal constants
//     in ratio-to-h form (prep §4.5), NOT registry keys.
//     split: level 0 and dmin < SPH_JUDGE_SPLIT_RATIO *
//     h(i); merge: level 1 and dmin > SPH_JUDGE_MERGE_RATIO
//     * h(i). The values are starting points in the
//     isolated scene's ratio family (0.22 / 0.30 = 0.73
//     for split against the level-0 h, 0.50 / (0.30 *
//     2^(-1/3)) = 2.10 for merge against the level-1 h),
//     rounded, and UNFIXED like stage 1's TRIM: the
//     calibration ladder (stage 4) fixes them against
//     real scenes. Key-ification is re-judged there.
//
//   - Scan completeness: the judge's largest consulted
//     distance is the merge threshold, MERGE_RATIO * h.
//     The stage-1 grid guarantees cellSize >= sphRadius,
//     and stage 2's retention invariant is h(i) =
//     sphRadius for every particle (the init pass writes
//     it; nothing rewrites h until stage 3), so a scan of
//     +-(MERGE_RATIO) cells around the particle's cell
//     provably contains every neighbour within the merge
//     threshold (a particle further than k cells away in
//     any axis is further than k * cellSize away). The
//     grid dmin therefore equals the full-search dmin
//     whenever the classification can depend on it —
//     stage 0's guarantee, carried to the ratio form.
//
//   - The uncertainty rule (design §3 judgement 3, a
//     stage-2 completion condition): if ANY cell the
//     scan visits has count > cap — the build dropped
//     registrations there, so the true nearest neighbour
//     may be missing — the particle is classified
//     UNCERTAIN (flag bit 2) and is kept OUT of both
//     candidate sets. With no overflow in the scanned
//     cells the candidate sets are exactly the
//     full-search sets of the same rule; with overflow
//     the particle is declared uncertain instead of
//     being silently misclassified. (Stage 3 must keep
//     the scan-radius invariant if it lets h grow past
//     sphRadius: MERGE_RATIO * h_max <= SCAN_CELLS *
//     cellSize.)
//
// The judge mirrors the isolated gate form
// (foundation-impl/ki10-adaptive/wgsl/adaptive.wgsl
// judge_main) with the grid supply in place of the full
// search and the ratio thresholds in place of the
// scene's absolute ones: dead slots are neither judged
// nor counted as neighbours, self is skipped by index,
// and the per-particle dmin is published for cross-check
// (dminOut) alongside the candidate counters.

import {
  createEntryPointBindGroupLayout,
  type FreeListBindingDecl,
} from './webgpuFreeList';
import { registerGpuState, unregisterGpuState } from './gpuStateAccounting';
import { SPH_GRID_PARAMS_WGSL } from './webgpuSphGrid';
import type { WebgpuSphGridState } from './webgpuSphGrid';

/** Split threshold ratio (internal constant, unfixed —
 * see the header): a level-0 particle is a split
 * candidate when its nearest neighbour is closer than
 * this fraction of its own h. Mirrored as a WGSL
 * literal in SPH_STATE_WGSL; the stage-2 suite pins the
 * two against each other. */
export const SPH_JUDGE_SPLIT_RATIO = 0.75;
/** Merge threshold ratio (internal constant, unfixed):
 * a level-1 particle is a merge candidate when its
 * nearest neighbour is further than this multiple of
 * its own h. Mirrored as a WGSL literal. */
export const SPH_JUDGE_MERGE_RATIO = 2.0;
/** Cells scanned in each direction around the
 * particle's own cell. Equals SPH_JUDGE_MERGE_RATIO:
 * with cellSize >= h (the stage-2 invariant) this makes
 * the scan complete out to the merge threshold. */
export const SPH_JUDGE_SCAN_CELLS = 2;

/** judgeOut flag: split candidate (level 0, too dense). */
export const SPH_JUDGE_FLAG_SPLIT = 1;
/** judgeOut flag: merge candidate (level 1, isolated). */
export const SPH_JUDGE_FLAG_MERGE = 2;
/** judgeOut flag: classification uncertain (a scanned
 * cell overflowed; the particle is in NO candidate
 * set). */
export const SPH_JUDGE_FLAG_UNCERTAIN = 4;

/** levelAlive packing: bits 0..7 hold the resolution
 * level, bit 8 is the alive flag. */
export const SPH_STATE_LEVEL_MASK = 0xff;
export const SPH_STATE_ALIVE_BIT = 0x100;

/** Pack a level + alive pair into the levelAlive word. */
export function sphStatePackLevelAlive(level: number, alive: boolean): number {
  return (level & SPH_STATE_LEVEL_MASK) | (alive ? SPH_STATE_ALIVE_BIT : 0);
}
/** The resolution level in a packed levelAlive word. */
export function sphStateLevelOf(packed: number): number {
  return packed & SPH_STATE_LEVEL_MASK;
}
/** The alive flag in a packed levelAlive word. */
export function sphStateAliveOf(packed: number): boolean {
  return (packed & SPH_STATE_ALIVE_BIT) !== 0;
}

/** Mass every particle starts with (the product pool
 * has no per-particle mass today; split halves it and
 * merge sums it in stage 3, so the unit mass is the
 * neutral start). */
export const SPH_STATE_INIT_MASS = 1.0;
/** Byte size of the SphStateParams uniform block. */
export const SPH_STATE_PARAMS_BYTES = 16;
/** Byte size of the judge counters block (u32 x 4:
 * split candidates, merge candidates, uncertain,
 * judged-alive). */
export const SPH_JUDGE_COUNTERS_BYTES = 16;
/** Workgroup size of the init / judge passes. */
export const SPH_STATE_WORKGROUP = 256;

export type SphStateEntryPoint = 'init' | 'judge';

/** The full binding declaration table (WGSL group 0).
 * Per-entry-point layouts follow Ki-2's candidate B:
 * init uses 5 bindings, judge uses all 10 (8 storage +
 * 2 uniform — inside the default per-stage limits). */
export const SPH_STATE_BINDINGS: readonly FreeListBindingDecl[] = [
  { binding: 0, name: 'params', type: 'uniform' },
  { binding: 1, name: 'sPos', type: 'read-only-storage' },
  { binding: 2, name: 'hm', type: 'storage' },
  { binding: 3, name: 'levelAlive', type: 'storage' },
  { binding: 4, name: 'judgeOut', type: 'storage' },
  { binding: 5, name: 'dminOut', type: 'storage' },
  { binding: 6, name: 'counters', type: 'storage' },
  { binding: 7, name: 'gp', type: 'uniform' },
  { binding: 8, name: 'cellCount', type: 'read-only-storage' },
  { binding: 9, name: 'cellSlots', type: 'read-only-storage' },
];

/** Bindings each entry point statically uses. */
export const SPH_STATE_ENTRY_BINDINGS: Record<SphStateEntryPoint, readonly number[]> = {
  init: [0, 2, 3, 4, 5],
  judge: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
};

/** WGSL entry point names, keyed by SphStateEntryPoint. */
export const SPH_STATE_ENTRY_POINTS: Record<SphStateEntryPoint, string> = {
  init: 'sph_state_init_main',
  judge: 'sph_judge_main',
};

export const SPH_STATE_WGSL = SPH_GRID_PARAMS_WGSL + /* wgsl */ `
struct SphStateParams {
  particleCount : u32,
  pad0 : u32,
  initH : f32,
  initMass : f32,
};

@group(0) @binding(0) var<uniform>              params     : SphStateParams;
@group(0) @binding(1) var<storage, read>        sPos       : array<vec4f>;
@group(0) @binding(2) var<storage, read_write>  hm         : array<vec4f>;
@group(0) @binding(3) var<storage, read_write>  levelAlive : array<u32>;
@group(0) @binding(4) var<storage, read_write>  judgeOut   : array<u32>;
@group(0) @binding(5) var<storage, read_write>  dminOut    : array<f32>;
@group(0) @binding(6) var<storage, read_write>  counters   : array<atomic<u32>>;
@group(0) @binding(7) var<uniform>              gp         : SphGridParams;
@group(0) @binding(8) var<storage, read>        cellCount  : array<u32>;
@group(0) @binding(9) var<storage, read>        cellSlots  : array<u32>;

// Judge thresholds, ratio-to-h form (internal constants,
// unfixed in stage 2 — the calibration ladder fixes
// them). Mirror SPH_JUDGE_SPLIT_RATIO /
// SPH_JUDGE_MERGE_RATIO / SPH_JUDGE_SCAN_CELLS in
// lib/webgpuSphState.ts; the stage-2 suite pins them.
const SPH_JUDGE_SPLIT_RATIO : f32 = 0.75;
const SPH_JUDGE_MERGE_RATIO : f32 = 2.0;
const SPH_JUDGE_SCAN_CELLS : i32 = 2;
const SPH_JUDGE_FLAG_SPLIT : u32 = 1u;
const SPH_JUDGE_FLAG_MERGE : u32 = 2u;
const SPH_JUDGE_FLAG_UNCERTAIN : u32 = 4u;
const SPH_STATE_LEVEL_MASK : u32 = 255u;
const SPH_STATE_ALIVE_BIT : u32 = 256u;

fn sphJudgeCellOf(p: vec3f) -> vec3i {
  var c = vec3i(floor((p - vec3f(gp.gridMin)) / gp.cellSize));
  return clamp(c, vec3i(0), vec3i(i32(gp.dimX) - 1, i32(gp.dimY) - 1, i32(gp.dimZ) - 1));
}

// init: stand the whole pool up as adaptive state —
// every slot alive at level 0, h = the pool's initial
// smoothing length, mass = the unit mass. Runs once
// when the state is created (before the first judge);
// stage 3's execution passes are the only other
// writers of hm / levelAlive.
@compute @workgroup_size(256)
fn sph_state_init_main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.particleCount) { return; }
  hm[i] = vec4f(params.initH, params.initMass, 0.0, 0.0);
  levelAlive[i] = SPH_STATE_ALIVE_BIT;
  judgeOut[i] = 0u;
  dminOut[i] = 0.0;
}

// judge: classify split / merge candidates from the
// stage-1 grid supply. See the module header for the
// completeness argument and the uncertainty rule.
@compute @workgroup_size(256)
fn sph_judge_main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.particleCount) { return; }
  let la = levelAlive[i];
  if ((la & SPH_STATE_ALIVE_BIT) == 0u) {
    judgeOut[i] = 0u;
    dminOut[i] = 0.0;
    return;
  }
  atomicAdd(&counters[3], 1u);
  let pi = sPos[i].xyz;
  let h = max(hm[i].x, 1e-6);
  let splitDist = SPH_JUDGE_SPLIT_RATIO * h;
  let mergeDist = SPH_JUDGE_MERGE_RATIO * h;
  let cell = sphJudgeCellOf(pi);
  let dimMax = vec3i(i32(gp.dimX) - 1, i32(gp.dimY) - 1, i32(gp.dimZ) - 1);
  var minR2 = 1e30f;
  var uncertain = false;
  for (var dz = -SPH_JUDGE_SCAN_CELLS; dz <= SPH_JUDGE_SCAN_CELLS; dz++) {
    for (var dy = -SPH_JUDGE_SCAN_CELLS; dy <= SPH_JUDGE_SCAN_CELLS; dy++) {
      for (var dx = -SPH_JUDGE_SCAN_CELLS; dx <= SPH_JUDGE_SCAN_CELLS; dx++) {
        let cc = cell + vec3i(dx, dy, dz);
        // FIX-S1-E1: same skip as the force path (values
        // here are min / OR only, so this is cost and
        // consistency, not a value change).
        if (any(cc < vec3i(0)) || any(cc > dimMax)) { continue; }
        let ci = u32((cc.y * i32(gp.dimZ) + cc.z) * i32(gp.dimX) + cc.x);
        let rawCount = cellCount[ci];
        if (rawCount > gp.cap) { uncertain = true; }
        let cnt = min(rawCount, gp.cap);
        for (var s = 0u; s < cnt; s++) {
          let j = cellSlots[ci * gp.cap + s];
          if (j == i) { continue; }
          if ((levelAlive[j] & SPH_STATE_ALIVE_BIT) == 0u) { continue; }
          let dp = pi - sPos[j].xyz;
          let r2 = dot(dp, dp);
          if (r2 < minR2) { minR2 = r2; }
        }
      }
    }
  }
  let dmin = sqrt(minR2);
  dminOut[i] = dmin;
  var flags = 0u;
  if (uncertain) {
    flags = SPH_JUDGE_FLAG_UNCERTAIN;
    atomicAdd(&counters[2], 1u);
  } else {
    let level = la & SPH_STATE_LEVEL_MASK;
    if (level == 0u && dmin < splitDist) {
      flags = flags | SPH_JUDGE_FLAG_SPLIT;
      atomicAdd(&counters[0], 1u);
    }
    if (level == 1u && dmin > mergeDist) {
      flags = flags | SPH_JUDGE_FLAG_MERGE;
      atomicAdd(&counters[1], 1u);
    }
  }
  judgeOut[i] = flags;
}
`;

// ── Host state ──────────────────────────────────────────

export type WebgpuSphStateState = {
  /** The device the buffers and pipelines belong to. */
  device: GPUDevice;
  /** Pool size the state covers. */
  particleCount: number;
  /** The initial smoothing length the init pass wrote
   * (the sphRadius in force when the state was
   * created). Retained per particle afterwards. */
  initH: number;
  /** SphStateParams uniform (16 bytes, written at
   * create). */
  paramsBuf: GPUBuffer;
  /** Per-particle (h, mass, reserved, reserved). */
  hmBuf: GPUBuffer;
  /** Per-particle packed level + alive word. */
  levelAliveBuf: GPUBuffer;
  /** Per-particle judge flags of the last judge run. */
  judgeOutBuf: GPUBuffer;
  /** Per-particle nearest-neighbour distance of the
   * last judge run (diagnostic / cross-check). */
  dminOutBuf: GPUBuffer;
  /** Judge counters (u32 x 4, see
   * SPH_JUDGE_COUNTERS_BYTES). */
  countersBuf: GPUBuffer;
  /** MAP_READ staging for the counters readback. */
  countersStagingBuf: GPUBuffer;
  /** Pipelines, one per entry point (candidate-B
   * layouts). */
  pipelines: Record<SphStateEntryPoint, GPUComputePipeline>;
  /** The init bind group (all its buffers are the
   * state's own, so it is prebound at create). */
  initBindGroup: GPUBindGroup;
  /** False until encodeSphStateInit has been encoded
   * once; the step in lib/webgpuCompute.ts encodes the
   * init on the first adaptive frame. */
  initialized: boolean;
  /** A counters readback is in flight (no new copy is
   * queued while one is pending — the grid stats rule). */
  countersPending: boolean;
  /** Last consumed judge counters. `readbacks` counts
   * completed readbacks so a reader can tell a fresh
   * value from the initial zero. */
  countersCache: {
    splitCandidates: number;
    mergeCandidates: number;
    uncertain: number;
    judgedAlive: number;
    readbacks: number;
  };
};

const ENTRY_POINT_KEYS: readonly SphStateEntryPoint[] = ['init', 'judge'];

export function createWebgpuSphState(
  device: GPUDevice,
  particleCount: number,
  initH: number,
): WebgpuSphStateState {
  if (!Number.isInteger(particleCount) || particleCount <= 0) {
    throw new Error(`webgpuSphState: invalid particleCount ${particleCount}`);
  }
  if (!(initH > 0) || !Number.isFinite(initH)) {
    throw new Error(`webgpuSphState: invalid initH ${initH}`);
  }
  const module = device.createShaderModule({ code: SPH_STATE_WGSL });
  const pipelines = {} as Record<SphStateEntryPoint, GPUComputePipeline>;
  for (const key of ENTRY_POINT_KEYS) {
    const layout = createEntryPointBindGroupLayout(
      device,
      SPH_STATE_BINDINGS,
      SPH_STATE_ENTRY_BINDINGS[key],
    );
    pipelines[key] = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: {
        module,
        entryPoint: SPH_STATE_ENTRY_POINTS[key],
      },
    });
  }
  const storageOpts = (size: number): GPUBufferDescriptor => ({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  const paramsBuf = device.createBuffer({
    size: SPH_STATE_PARAMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const hmBuf = device.createBuffer(storageOpts(particleCount * 16));
  const levelAliveBuf = device.createBuffer(storageOpts(particleCount * 4));
  const judgeOutBuf = device.createBuffer(storageOpts(particleCount * 4));
  const dminOutBuf = device.createBuffer(storageOpts(particleCount * 4));
  const countersBuf = device.createBuffer(storageOpts(SPH_JUDGE_COUNTERS_BYTES));
  const countersStagingBuf = device.createBuffer({
    size: SPH_JUDGE_COUNTERS_BYTES,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  // SphStateParams layout: particleCount u32, pad u32,
  // initH f32, initMass f32.
  const paramsData = new ArrayBuffer(SPH_STATE_PARAMS_BYTES);
  const paramsU32 = new Uint32Array(paramsData);
  const paramsF32 = new Float32Array(paramsData);
  paramsU32[0] = particleCount;
  paramsF32[2] = initH;
  paramsF32[3] = SPH_STATE_INIT_MASS;
  device.queue.writeBuffer(paramsBuf, 0, paramsData);
  // CAND43-PREMISE-ACCOUNTING (M1): the adaptive-SPH per-
  // particle state as one aggregate entry (params uniform and
  // counters staging excluded, per the accounting rules).
  registerGpuState(
    'wgpu:sphState',
    'solver-state',
    hmBuf.size + levelAliveBuf.size + judgeOutBuf.size + dminOutBuf.size + countersBuf.size,
  );
  const bufferFor = (binding: number): GPUBuffer => {
    switch (binding) {
      case 0: return paramsBuf;
      case 2: return hmBuf;
      case 3: return levelAliveBuf;
      case 4: return judgeOutBuf;
      case 5: return dminOutBuf;
      default: throw new Error(`webgpuSphState: no own buffer for binding ${binding}`);
    }
  };
  const initBindGroup = device.createBindGroup({
    layout: pipelines.init.getBindGroupLayout(0),
    entries: SPH_STATE_ENTRY_BINDINGS.init.map((binding) => ({
      binding,
      resource: { buffer: bufferFor(binding) },
    })),
  });
  return {
    device,
    particleCount,
    initH,
    paramsBuf,
    hmBuf,
    levelAliveBuf,
    judgeOutBuf,
    dminOutBuf,
    countersBuf,
    countersStagingBuf,
    pipelines,
    initBindGroup,
    initialized: false,
    countersPending: false,
    countersCache: {
      splitCandidates: 0,
      mergeCandidates: 0,
      uncertain: 0,
      judgedAlive: 0,
      readbacks: 0,
    },
  };
}

export function destroyWebgpuSphState(state: WebgpuSphStateState): void {
  state.paramsBuf.destroy();
  state.hmBuf.destroy();
  state.levelAliveBuf.destroy();
  state.judgeOutBuf.destroy();
  state.dminOutBuf.destroy();
  state.countersBuf.destroy();
  state.countersStagingBuf.destroy();
  unregisterGpuState('wgpu:sphState');
}

/** Encode the one-time init (stand the whole pool alive
 * at level 0 with the initial h / unit mass). Marks the
 * state initialized; callers encode it on the first
 * adaptive frame, before the first judge. */
export function encodeSphStateInit(
  state: WebgpuSphStateState,
  encoder: GPUCommandEncoder,
): void {
  const pass = encoder.beginComputePass();
  pass.setPipeline(state.pipelines.init);
  pass.setBindGroup(0, state.initBindGroup);
  pass.dispatchWorkgroups(Math.ceil(state.particleCount / SPH_STATE_WORKGROUP));
  pass.end();
  state.initialized = true;
}

/** Encode one judge run over the positions the stage-1
 * grid was just built from: clears the counters,
 * dispatches the judge against the grid's counts /
 * slots / params, and (when `includeCountersCopy`)
 * queues the counters copy into the staging buffer for
 * consumeSphJudgeCountersReadback after the submit.
 * The caller passes includeCountersCopy = false while a
 * previous readback is still pending. */
export function encodeSphJudge(
  state: WebgpuSphStateState,
  encoder: GPUCommandEncoder,
  grid: WebgpuSphGridState,
  posBuf: GPUBuffer,
  includeCountersCopy: boolean,
): void {
  encoder.clearBuffer(state.countersBuf);
  // The bind group is formed per encode because the
  // position buffer ping-pongs and the grid state is a
  // separate module's; the layout comes from the
  // pipeline (the Ki-2 per-entry-point layout).
  const bindGroup = state.device.createBindGroup({
    layout: state.pipelines.judge.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: state.paramsBuf } },
      { binding: 1, resource: { buffer: posBuf } },
      { binding: 2, resource: { buffer: state.hmBuf } },
      { binding: 3, resource: { buffer: state.levelAliveBuf } },
      { binding: 4, resource: { buffer: state.judgeOutBuf } },
      { binding: 5, resource: { buffer: state.dminOutBuf } },
      { binding: 6, resource: { buffer: state.countersBuf } },
      { binding: 7, resource: { buffer: grid.paramsBuf } },
      { binding: 8, resource: { buffer: grid.cellCountBuf } },
      { binding: 9, resource: { buffer: grid.cellSlotsBuf } },
    ],
  });
  const pass = encoder.beginComputePass();
  pass.setPipeline(state.pipelines.judge);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(state.particleCount / SPH_STATE_WORKGROUP));
  pass.end();
  if (includeCountersCopy) {
    encoder.copyBufferToBuffer(
      state.countersBuf, 0, state.countersStagingBuf, 0, SPH_JUDGE_COUNTERS_BYTES,
    );
  }
}

/** Consume a queued counters readback (fire-and-forget,
 * the grid stats pattern): maps the staging buffer,
 * folds the four counters into the cache, and always
 * clears the pending flag. Failures keep the last known
 * values. Called by lib/webgpuCompute.ts after the
 * submit of the step that queued the copy. */
export function consumeSphJudgeCountersReadback(state: WebgpuSphStateState): void {
  // Re-entrancy guard (MED-11, review S1 C-5): same guard
  // as consumeSphGridStatsReadback.
  if (state.countersPending) return;
  state.countersPending = true;
  state.countersStagingBuf
    .mapAsync(GPUMapMode.READ, 0, SPH_JUDGE_COUNTERS_BYTES)
    .then(() => {
      const view = new Uint32Array(
        state.countersStagingBuf.getMappedRange(0, SPH_JUDGE_COUNTERS_BYTES),
      );
      state.countersCache.splitCandidates = view[0];
      state.countersCache.mergeCandidates = view[1];
      state.countersCache.uncertain = view[2];
      state.countersCache.judgedAlive = view[3];
      state.countersCache.readbacks += 1;
      state.countersStagingBuf.unmap();
    })
    .catch(() => { /* keep the last known values */ })
    .finally(() => { state.countersPending = false; });
}
