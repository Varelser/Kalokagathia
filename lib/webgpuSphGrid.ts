// Adaptive SPH, stage 1 (foundation Ki-10 remainder,
// design ADAPTIVE_SPH_STAGE01_DESIGN.md): the SPH grid —
// a fixed-capacity cell list over the particle pool that
// replaces the velocity pass's strided sample supply with
// a true neighbour supply when the adaptive key is on.
//
// Shape, mirroring the product DEM grid (lib/gpgpuGrains.ts
// resolveGrainsDemGrid + the DEM grid pass in
// lib/webgpuCompute.ts):
//   - plan resolution is a pure TS function of (sphRadius,
//     bounceRadius, particleCount): span follows the DEM
//     formula, cellSize >= sphRadius (the completeness
//     condition for the 27-cell scan), the total cell count
//     is capped at 524,288, and the per-cell capacity is
//     clamp(ceil(meanOccupancy * 4), 16, 256) under a total
//     slot budget of 2^24;
//   - the build pass registers one slot per particle
//     (atomicAdd on the cell count; registrations past the
//     capacity are dropped and counted in the stats — the
//     DEM overflow rule);
//   - the velocity pass's adaptive variant reads the grid
//     through bindings 15/16/17 (see SPH_GRID_VEL_* below)
//     and applies the unchanged SPH force law over the
//     scanned neighbours.
//
// Lifecycle (the Ki-10 Sleeping pattern): the state is
// created lazily by ensureWebGPUSphGrid in
// lib/webgpuCompute.ts the first time a step runs with
// gpgpuSphEnabled && gpgpuSphAdaptiveEnabled, and is
// recreated when the plan key changes. Until a consumer
// ensures it, nothing is allocated and nothing is
// dispatched, and the velocity pass runs the stock shader
// — default behaviour is bit-identical (the disabled
// assembly is the stock VEL_WGSL itself; see
// buildSphGridVelWgsl).
//
// Calibration: the grid density's expectation is matched
// to the sampled form by SPH_GRID_DENSITY_SCALE
// (= nBodySamples / particleCount, applied in the shader
// from the velocity uniforms). SPH_GRID_DENSITY_TRIM is
// the fine trim the calibration ladder fixes against the
// reference scenes; the column-32 ladder fixed it at
// 6.597838903031102 (TRIM-FIX, integrated 2026-12-05;
// the re-built verify passed inside the [1.8, 2.2] band).
//
// Stage 2 (retention + the split/merge judge) is NOT part
// of this module: nothing here keeps per-particle adaptive
// state, and the force path drops overflow registrations
// DEM-style. The judge's uncertainty rule for overflowed
// cells is a stage-2 completion condition, recorded in
// the design.

import {
  createEntryPointBindGroupLayout,
  type FreeListBindingDecl,
} from './webgpuFreeList';
import { registerGpuState, unregisterGpuState } from './gpuStateAccounting';

/** Total-cell cap of the SPH grid (DEM's
 * GRAINS_DEM_GRID_MAX_CELLS, same value). */
export const SPH_GRID_MAX_CELLS = 524288;
/** Per-axis dimension the span is first divided by (DEM's
 * GRAINS_DEM_GRID_MAX_DIM, same value). */
export const SPH_GRID_MAX_DIM = 256;
/** Total slot budget: cells * cap stays within 2^24. */
export const SPH_GRID_SLOT_BUDGET = 16777216;
/** Capacity clamp range and the mean-occupancy factor. */
export const SPH_GRID_CAP_MIN = 16;
export const SPH_GRID_CAP_MAX = 256;
export const SPH_GRID_CAP_MEAN_FACTOR = 4;
/** Byte size of the SphGridParams uniform block. */
export const SPH_GRID_PARAMS_BYTES = 48;
/** Byte size of the grid stats block (u32 x 4; slot 0 is
 * the overflow drop count, the rest are reserved). */
export const SPH_GRID_STATS_BYTES = 16;
/** Workgroup size of the grid build pass. */
export const SPH_GRID_BUILD_WORKGROUP = 256;

/** Calibration trim for the grid density (design §2.4).
 * Fixed by the calibration ladder's reference scenes
 * (column-32 ladder, TRIM-FIX integrated 2026-12-05).
 * The WGSL fragment below carries the same literal; the
 * stage-1 suite pins the two against each other. */
export const SPH_GRID_DENSITY_TRIM = 6.597838903031102;

/** The density rescale that matches the grid density's
 * expectation to the sampled form (design §2.4):
 * E[grid density * scale] = E[sampled density] on a
 * uniform field, so RestDensity keeps its meaning. The
 * shader applies it from the velocity uniforms
 * (u.nBodySamples / (u.texSize * u.texSize)); this TS
 * form is the twin / test twin of the same value. */
export function sphGridDensityScale(
  nBodySamples: number,
  particleCount: number,
): number {
  return particleCount > 0 ? nBodySamples / particleCount : 0;
}

export interface SphGridPlan {
  /** World extent the grid covers (DEM span formula). */
  span: number;
  /** Cell edge; always >= the SPH radius it was resolved
   * for (the 27-cell scan completeness condition). */
  cellSize: number;
  /** Cubic grid dimensions (dimX = dimY = dimZ). */
  dimX: number;
  dimY: number;
  dimZ: number;
  /** dimX * dimY * dimZ, <= SPH_GRID_MAX_CELLS. */
  cellCount: number;
  /** Grid minimum corner on every axis (-span / 2). */
  gridMin: number;
  /** Per-cell slot capacity, SPH_GRID_CAP_MIN..MAX. */
  cap: number;
  /** True when the slot budget (not the mean-occupancy
   * rule) set the capacity. */
  capClampedByBudget: boolean;
  /** particleCount / cellCount at resolution time. */
  meanOccupancy: number;
}

/** Resolve the grid plan for one (radius, bounceRadius,
 * particleCount) triple. Pure; the DEM resolver's
 * arithmetic with the SPH capacity rule (design §2.2). */
export function resolveSphGrid(
  radius: number,
  bounceRadius: number,
  particleCount: number,
): SphGridPlan {
  const r = Math.max(radius, 0.001);
  const count = Math.max(1, Math.floor(particleCount));
  const span = Math.max(bounceRadius, 1) * 2 * 1.05 + r * 2;
  let cellSize = Math.max(r, span / SPH_GRID_MAX_DIM);
  let dim = Math.max(1, Math.ceil(span / cellSize));
  const maxDimByCells = Math.floor(Math.cbrt(SPH_GRID_MAX_CELLS));
  if (dim > maxDimByCells) {
    // Total-cell cap: widen the cells (cellSize only
    // grows, so cellSize >= radius still holds).
    cellSize = span / maxDimByCells;
    dim = maxDimByCells;
  }
  const cellCount = dim * dim * dim;
  const meanOccupancy = count / cellCount;
  let cap = Math.min(
    SPH_GRID_CAP_MAX,
    Math.max(SPH_GRID_CAP_MIN, Math.ceil(meanOccupancy * SPH_GRID_CAP_MEAN_FACTOR)),
  );
  let capClampedByBudget = false;
  const maxCapByBudget = Math.floor(SPH_GRID_SLOT_BUDGET / cellCount);
  if (cap > maxCapByBudget) {
    cap = Math.max(SPH_GRID_CAP_MIN, maxCapByBudget);
    capClampedByBudget = true;
  }
  return {
    span,
    cellSize,
    dimX: dim,
    dimY: dim,
    dimZ: dim,
    cellCount,
    gridMin: -span / 2,
    cap,
    capClampedByBudget,
    meanOccupancy,
  };
}

/** Identity of a resolved plan for the state's
 * recreate-on-change check (the DEM signature's form). */
export function sphGridPlanKey(plan: SphGridPlan, particleCount: number): string {
  return [
    plan.span.toFixed(4),
    plan.cellSize.toFixed(4),
    plan.dimX,
    plan.cap,
    particleCount,
  ].join('|');
}

// ── WGSL ────────────────────────────────────────────────

/** The grid params block, shared by the build shader
 * (as `gu`) and the velocity variant (as `sg`). */
export const SPH_GRID_PARAMS_WGSL = /* wgsl */ `
struct SphGridParams {
  gridMin : vec3f,
  cellSize : f32,
  dimX : u32,
  dimY : u32,
  dimZ : u32,
  cap : u32,
  particleCount : u32,
  pad0 : u32,
};
`;

/** Binding declarations of the grid build pass. */
export const SPH_GRID_BINDINGS: readonly FreeListBindingDecl[] = [
  { binding: 0, name: 'gu', type: 'uniform' },
  { binding: 1, name: 'sPos', type: 'read-only-storage' },
  { binding: 2, name: 'cellCount', type: 'storage' },
  { binding: 3, name: 'cellSlots', type: 'storage' },
  { binding: 4, name: 'sStats', type: 'storage' },
];

/** The build pass's single entry point uses all five. */
export const SPH_GRID_ENTRY_BINDINGS: Record<'build', readonly number[]> = {
  build: [0, 1, 2, 3, 4],
};

/** WGSL entry point name of the build pass. */
export const SPH_GRID_BUILD_ENTRY_POINT = 'sph_grid_build_main';

export const SPH_GRID_WGSL = SPH_GRID_PARAMS_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform>              gu        : SphGridParams;
@group(0) @binding(1) var<storage, read>        sPos      : array<vec4f>;
@group(0) @binding(2) var<storage, read_write>  cellCount : array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write>  cellSlots : array<u32>;
@group(0) @binding(4) var<storage, read_write>  sStats    : array<atomic<u32>>;

fn sphGridCellIndex(p: vec3f) -> u32 {
  var c = vec3i(floor((p - vec3f(gu.gridMin)) / gu.cellSize));
  c = clamp(c, vec3i(0), vec3i(i32(gu.dimX) - 1, i32(gu.dimY) - 1, i32(gu.dimZ) - 1));
  return u32((c.y * i32(gu.dimZ) + c.z) * i32(gu.dimX) + c.x);
}

@compute @workgroup_size(256)
fn sph_grid_build_main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= gu.particleCount) { return; }
  let cell = sphGridCellIndex(sPos[i].xyz);
  let slot = atomicAdd(&cellCount[cell], 1u);
  if (slot < gu.cap) {
    cellSlots[cell * gu.cap + slot] = i;
  } else {
    // Cell overflow: the candidate is dropped for this
    // step (counted in the stats the diag surface reads;
    // the design accepts the drop on the force path,
    // never a wrap).
    atomicAdd(&sStats[0], 1u);
  }
}
`;

/** The velocity variant's grid bindings (15/16/17 — the
 * stock velocity shader's bindings end at 14 and its
 * uniform block has no free slot, so the variant is a
 * separate assembly; see buildSphGridVelWgsl). Inserted
 * into the variant right after the stock binding-14
 * declaration. */
export const SPH_GRID_VEL_BINDINGS_WGSL = SPH_GRID_PARAMS_WGSL + /* wgsl */ `
// Adaptive SPH grid supply (stage 1): the neighbour grid
// built this step by lib/webgpuSphGrid.ts. Read-only here;
// the counts are plain u32 reads (the build pass's atomic
// writes are complete before this pass dispatches).
@group(0) @binding(15) var<storage, read> sphCellCount : array<u32>;
@group(0) @binding(16) var<storage, read> sphCellSlots : array<u32>;
@group(0) @binding(17) var<uniform>       sg           : SphGridParams;

fn sphGridCellOf(p: vec3f) -> vec3i {
  var c = vec3i(floor((p - vec3f(sg.gridMin)) / sg.cellSize));
  return clamp(c, vec3i(0), vec3i(i32(sg.dimX) - 1, i32(sg.dimY) - 1, i32(sg.dimZ) - 1));
}

// Calibration trim for the grid density (design §2.4):
// fixed by the calibration ladder's reference scenes
// (column-32 ladder, TRIM-FIX integrated 2026-12-05).
// Mirrors SPH_GRID_DENSITY_TRIM in lib/webgpuSphGrid.ts
// (the stage-1 suite pins them).
const SPH_GRID_DENSITY_TRIM : f32 = 6.597838903031102;
`;

/** The velocity variant's SPH block: the stock force law
 * over the grid supply. Replaces the stock sampled block
 * (SPH_GRID_STOCK_SPH_MARKER .. the vector-fields section)
 * in the variant assembly only. Uses the velocity main's
 * locals (idx, pos, vel) and bindings (posIn, velIn, u)
 * exactly as the stock block does. */
export const SPH_GRID_VEL_BLOCK_WGSL = /* wgsl */ `
  // SPH over the adaptive grid (foundation Ki-10 adaptive
  // SPH, stage 1): the neighbour supply is the SPH grid
  // built this step (lib/webgpuSphGrid.ts), not the
  // strided sample set. The force law is unchanged — the
  // same kernel w = max(0, 1 - q^2), the same pressure /
  // viscosity forms, the same delta * 15.0 gain; only the
  // supply and the density scale differ. The grid density
  // is rescaled by (nBodySamples / particleCount) * TRIM
  // so its expectation matches the sampled form the
  // RestDensity keys were calibrated against (stage-0
  // twin equivalence; TRIM is the calibration ladder's
  // trim, fixed at 6.597838903031102 by the column-32
  // ladder). The pressure reads
  // the completed self density on both sides — the
  // sampled form's pi / pj both read the running self
  // density, so the completed value is the same role with
  // the full neighbour set. Self-skip is by particle
  // index. Cells the build pass overflowed contribute
  // only their first cap slots (the drop is counted in
  // the grid stats; stage 2's judge, not this force path,
  // treats overflowed cells as uncertain).
  if (u.sphEnabled > 0.5) {
    let h = max(u.sphRadius, 0.001);
    let h2 = h * h;
    let cell = sphGridCellOf(pos);
    let dimMax = vec3i(i32(sg.dimX) - 1, i32(sg.dimY) - 1, i32(sg.dimZ) - 1);
    var density = 0.0;
    for (var dz = -1; dz <= 1; dz++) {
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          let cc = cell + vec3i(dx, dy, dz);
          // FIX-S1-E1: out-of-range cells are skipped, not
          // clamped onto the boundary cell (clamping scanned
          // the same boundary cell 2x on a face, 4x on an edge
          // and 8x on a corner, multiplying its summed
          // contributions by the same factor).
          if (any(cc < vec3i(0)) || any(cc > dimMax)) { continue; }
          let ci = u32((cc.y * i32(sg.dimZ) + cc.z) * i32(sg.dimX) + cc.x);
          let cnt = min(sphCellCount[ci], sg.cap);
          for (var s = 0u; s < cnt; s++) {
            let j = sphCellSlots[ci * sg.cap + s];
            if (j == idx) { continue; }
            let dp = pos - posIn[j].xyz;
            let r2 = dot(dp, dp);
            if (r2 < h2 && r2 > 1e-9) {
              let q = sqrt(r2) / h;
              density += (1.0 - q * q);
            }
          }
        }
      }
    }
    density = density * (f32(u.nBodySamples) / f32(u.texSize * u.texSize)) * SPH_GRID_DENSITY_TRIM;
    let selfPressure = max(density - u.sphRestDensity, 0.0) * u.sphPressure;
    var pressureForce = vec3f(0.0);
    var viscForce = vec3f(0.0);
    for (var dz = -1; dz <= 1; dz++) {
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          let cc = cell + vec3i(dx, dy, dz);
          // FIX-S1-E1: out-of-range cells are skipped, not
          // clamped onto the boundary cell (clamping scanned
          // the same boundary cell 2x on a face, 4x on an edge
          // and 8x on a corner, multiplying its summed
          // contributions by the same factor).
          if (any(cc < vec3i(0)) || any(cc > dimMax)) { continue; }
          let ci = u32((cc.y * i32(sg.dimZ) + cc.z) * i32(sg.dimX) + cc.x);
          let cnt = min(sphCellCount[ci], sg.cap);
          for (var s = 0u; s < cnt; s++) {
            let j = sphCellSlots[ci * sg.cap + s];
            if (j == idx) { continue; }
            let dp = pos - posIn[j].xyz;
            let r2 = dot(dp, dp);
            if (r2 < h2 && r2 > 1e-9) {
              let r = sqrt(r2);
              let q = r / h;
              let wgt = (1.0 - q * q);
              let dirN = dp / max(r, 1e-5);
              pressureForce += dirN * (selfPressure + selfPressure) * wgt * 0.5;
              viscForce += (velIn[j].xyz - vel) * wgt * u.sphViscosity;
            }
          }
        }
      }
    }
    vel += (pressureForce + viscForce) * u.delta * 15.0;
  }`;

/** Anchor of the stock binding-14 declaration; the
 * variant's grid bindings go right after it. */
export const SPH_GRID_VEL_BINDING_ANCHOR =
  '@group(0) @binding(14) var liveTex : texture_2d<f32>;';
/** Start marker of the stock sampled SPH block. */
export const SPH_GRID_STOCK_SPH_MARKER = '  // SPH over the strided sample set.';
/** Start marker of the section after the SPH block. */
export const SPH_GRID_STOCK_NEXT_MARKER = '  // Vector fields (all 7 WebGL types, verbatim).';

/** Assemble a velocity shader: the stock string itself
 * when `adaptive` is false (so the disabled path is
 * byte-identical by construction, not by reassembly),
 * and the grid variant when true. The variant is the
 * stock text with the grid bindings inserted after
 * binding 14 and the sampled SPH block replaced by the
 * grid block; everything else is the stock bytes. Throws
 * when an anchor is missing (the caller in
 * lib/webgpuCompute.ts treats that as "variant
 * unavailable" and keeps the stock pipeline; the stage-1
 * suite pins the anchors against the live stock text). */
export function buildSphGridVelWgsl(stockVelWgsl: string, adaptive: boolean): string {
  if (!adaptive) return stockVelWgsl;
  const bindingAnchorAt = stockVelWgsl.indexOf(SPH_GRID_VEL_BINDING_ANCHOR);
  if (bindingAnchorAt < 0) {
    throw new Error('webgpuSphGrid: binding-14 anchor not found in the stock velocity shader');
  }
  const bindingInsertAt = bindingAnchorAt + SPH_GRID_VEL_BINDING_ANCHOR.length;
  const withBindings =
    stockVelWgsl.slice(0, bindingInsertAt) +
    '\n' +
    SPH_GRID_VEL_BINDINGS_WGSL +
    stockVelWgsl.slice(bindingInsertAt);
  const sphStart = withBindings.indexOf(SPH_GRID_STOCK_SPH_MARKER);
  const sphEnd = withBindings.indexOf(SPH_GRID_STOCK_NEXT_MARKER, sphStart);
  if (sphStart < 0 || sphEnd < 0) {
    throw new Error('webgpuSphGrid: stock SPH block markers not found in the velocity shader');
  }
  return (
    withBindings.slice(0, sphStart) +
    SPH_GRID_VEL_BLOCK_WGSL.trimStart() +
    '\n\n' +
    withBindings.slice(sphEnd)
  );
}

// ── Host state ──────────────────────────────────────────

export type WebgpuSphGridState = {
  /** The device the buffers and pipeline belong to (the
   * build bind group is formed per encode because the
   * position buffer ping-pongs). */
  device: GPUDevice;
  /** The resolved plan this state was built for. */
  plan: SphGridPlan;
  /** sphGridPlanKey(plan, particleCount). */
  planKey: string;
  /** Pool size the grid covers. */
  particleCount: number;
  /** SphGridParams uniform (48 bytes, written at create). */
  paramsBuf: GPUBuffer;
  /** Per-cell registration counts (atomic in the build
   * pass, plain reads in the velocity variant). */
  cellCountBuf: GPUBuffer;
  /** Per-cell particle indices, cellCount * cap u32s. */
  cellSlotsBuf: GPUBuffer;
  /** Stats block; slot 0 = overflow drops of the last
   * build. */
  statsBuf: GPUBuffer;
  /** MAP_READ staging for the stats readback. */
  statsStagingBuf: GPUBuffer;
  /** The build pass pipeline. */
  buildPipeline: GPUComputePipeline;
  /** A stats readback is in flight (the DEM statsPending
   * rule: no new copy is queued while one is pending). */
  statsPending: boolean;
  /** Last consumed stats. `readbacks` counts completed
   * readbacks so a reader can tell a fresh value from
   * the initial zero. */
  statsCache: { overflowDrops: number; readbacks: number };
};

export function createWebgpuSphGrid(
  device: GPUDevice,
  plan: SphGridPlan,
  particleCount: number,
): WebgpuSphGridState {
  if (!Number.isInteger(particleCount) || particleCount <= 0) {
    throw new Error(`webgpuSphGrid: invalid particleCount ${particleCount}`);
  }
  const layout = createEntryPointBindGroupLayout(
    device,
    SPH_GRID_BINDINGS,
    SPH_GRID_ENTRY_BINDINGS.build,
  );
  const buildPipeline = device.createComputePipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: {
      module: device.createShaderModule({ code: SPH_GRID_WGSL }),
      entryPoint: SPH_GRID_BUILD_ENTRY_POINT,
    },
  });
  const storageOpts = (size: number): GPUBufferDescriptor => ({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  const paramsBuf = device.createBuffer({
    size: SPH_GRID_PARAMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const cellCountBuf = device.createBuffer(storageOpts(plan.cellCount * 4));
  const cellSlotsBuf = device.createBuffer(storageOpts(plan.cellCount * plan.cap * 4));
  const statsBuf = device.createBuffer(storageOpts(SPH_GRID_STATS_BYTES));
  const statsStagingBuf = device.createBuffer({
    size: SPH_GRID_STATS_BYTES,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  // SphGridParams layout: gridMin vec3f + cellSize f32,
  // then dimX/dimY/dimZ/cap/particleCount u32s.
  const paramsData = new ArrayBuffer(SPH_GRID_PARAMS_BYTES);
  const paramsF32 = new Float32Array(paramsData);
  const paramsU32 = new Uint32Array(paramsData);
  paramsF32[0] = plan.gridMin;
  paramsF32[1] = plan.gridMin;
  paramsF32[2] = plan.gridMin;
  paramsF32[3] = plan.cellSize;
  paramsU32[4] = plan.dimX;
  paramsU32[5] = plan.dimY;
  paramsU32[6] = plan.dimZ;
  paramsU32[7] = plan.cap;
  paramsU32[8] = particleCount;
  device.queue.writeBuffer(paramsBuf, 0, paramsData);
  // CAND43-PREMISE-ACCOUNTING (M1): declare the grid's state
  // bytes as one aggregate entry (the params uniform and the
  // readback staging buffer are not state and stay unregistered).
  registerGpuState(
    'wgpu:sphGrid',
    'grid',
    cellCountBuf.size + cellSlotsBuf.size + statsBuf.size,
  );
  return {
    device,
    plan,
    planKey: sphGridPlanKey(plan, particleCount),
    particleCount,
    paramsBuf,
    cellCountBuf,
    cellSlotsBuf,
    statsBuf,
    statsStagingBuf,
    buildPipeline,
    statsPending: false,
    statsCache: { overflowDrops: 0, readbacks: 0 },
  };
}

export function destroyWebgpuSphGrid(grid: WebgpuSphGridState): void {
  grid.paramsBuf.destroy();
  grid.cellCountBuf.destroy();
  grid.cellSlotsBuf.destroy();
  grid.statsBuf.destroy();
  grid.statsStagingBuf.destroy();
  unregisterGpuState('wgpu:sphGrid');
}

/** Encode one frame's grid build: clear the counts and
 * the stats, dispatch the build over the position buffer
 * the velocity pass is about to read, and (when
 * `includeStatsCopy`) queue the stats copy into the
 * staging buffer for consumeSphGridStatsReadback after
 * the submit. The caller passes includeStatsCopy = false
 * while a previous readback is still pending. */
export function encodeSphGridBuild(
  grid: WebgpuSphGridState,
  encoder: GPUCommandEncoder,
  posBuf: GPUBuffer,
  includeStatsCopy: boolean,
): void {
  encoder.clearBuffer(grid.cellCountBuf);
  encoder.clearBuffer(grid.statsBuf);
  // The bind group is formed per encode because the
  // position buffer ping-pongs; the layout comes from
  // the pipeline (the Ki-2 per-entry-point layout).
  const bindGroup = grid.device.createBindGroup({
    layout: grid.buildPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: grid.paramsBuf } },
      { binding: 1, resource: { buffer: posBuf } },
      { binding: 2, resource: { buffer: grid.cellCountBuf } },
      { binding: 3, resource: { buffer: grid.cellSlotsBuf } },
      { binding: 4, resource: { buffer: grid.statsBuf } },
    ],
  });
  const pass = encoder.beginComputePass();
  pass.setPipeline(grid.buildPipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(grid.particleCount / SPH_GRID_BUILD_WORKGROUP));
  pass.end();
  if (includeStatsCopy) {
    encoder.copyBufferToBuffer(grid.statsBuf, 0, grid.statsStagingBuf, 0, SPH_GRID_STATS_BYTES);
  }
}

/** Consume a queued stats readback (fire-and-forget, the
 * DEM stats pattern): maps the staging buffer, folds the
 * overflow drop count into the cache, and always clears
 * the pending flag. Failures keep the last known values.
 * Called by lib/webgpuCompute.ts after the submit of the
 * step that queued the copy. */
export function consumeSphGridStatsReadback(grid: WebgpuSphGridState): void {
  // Re-entrancy guard (MED-11, review S1 C-5): while a
  // readback is in flight, a second call must not start
  // another mapAsync on the same staging buffer — the
  // caller's copy discipline is no longer the only guard.
  if (grid.statsPending) return;
  grid.statsPending = true;
  grid.statsStagingBuf
    .mapAsync(GPUMapMode.READ, 0, SPH_GRID_STATS_BYTES)
    .then(() => {
      const view = new Uint32Array(grid.statsStagingBuf.getMappedRange(0, SPH_GRID_STATS_BYTES));
      grid.statsCache.overflowDrops = view[0];
      grid.statsCache.readbacks += 1;
      grid.statsStagingBuf.unmap();
    })
    .catch(() => { /* keep the last known values */ })
    .finally(() => { grid.statsPending = false; });
}
