// DFSPH liquid solver, WGSL form (unit #479 = U4-4 stage 1,
// determination determination-u44-20261223.md, D-1..D-8).
//
// The port source is the product GLSL pass group
// (components/gpgpuLiquidPass.ts) — the formula set mirrors
// it term for term: the paper form of Bender & Koschier
// ([BK15] / [BK17]) with the factor of eq. (11) in vol²
// form, stage order divergence → density, warm-started q
// parked in stateB, a single Δv = Δt · a(q_final) per
// stage, the respawn discipline, and the fixed iteration
// caps from the keys. The CPU twin (lib/gpgpuLiquid.ts) is
// the second reference, with its settings resolved to the
// same shape (resolveLiquid / planLiquidSubsteps).
//
// What the first WGSL form deliberately does NOT carry
// (determination D-2 — the product GLSL does not evaluate
// them in its production pass list either, or they belong
// to another pass):
//   - CFL substep estimation and the adaptive controller
//     (they depend on synchronous readbacks; the
//     capability registry routes those configs to WebGL —
//     D-8's 'liquid-cfl' / 'liquid-adaptive');
//   - the ω ramp and the reference-lattice compensation
//     (twin-harness forms; the product passes a fixed
//     relaxation, LIQUID_PAPER_RELAXATION);
//   - η early-out (D-5: the product path runs the fixed
//     caps; the verification-only measurement form below
//     records per-iteration residuals instead);
//   - gravity inside the group (the velocity pass already
//     applied it — operator splitting, as in the product)
//     and the box boundary clamp (the position pass owns
//     the pool's boundary, as in the product).
//
// State packing — the product's, verbatim:
//   stateA (ping-pong pair, per particle vec4f)
//     .xyz working position x*, .w density ρ at x*
//   stateB (ping-pong pair, per particle vec4f)
//     .x factor, .y q_den parked, .z q_div parked, .w ρ
// The product rotates the stage roles (current q /
// acceleration / operator value) over the state write
// sides and the caller's spare target; a WGSL dispatch
// cannot alias one buffer as read + read_write, so the
// rotation here runs over dedicated scratch buffers
// (stageQ pair, stageAccel, stageAq) and the corrected
// velocity lands through a scratch buffer + copy, the
// product's apply → spare → blit shape. The stage-end
// commit parks the final q into stateB before the next
// stage, exactly like the product's commit pass.
//
// Neighbour search (D-3: a new cell arrangement, NOT the
// webgpuSphGrid supply — that grid drops registrations
// past its per-cell capacity): a counting sort over the
// product's own grid (grainsCellGrid with the liquid
// support radius — the runner's liquidSortGrid), widened
// only when the total cell count would exceed
// LIQUID_GRID_MAX_CELLS (cells only grow, so the
// cell >= h completeness condition is preserved). Every
// particle is scattered exactly once, so no pair inside
// the support radius can be missed; the 27-cell walk
// judges every candidate by its CURRENT working position
// with the product's pair condition (d < h and d > 0).
// Within a cell the scatter order is atomic-arrival order
// (the WGSL grid convention of this codebase), so the
// accumulation order inside a cell is not the product's
// sorted order — the candidate SET and every formula are
// the product's.
//
// Storage-buffer budget (D-3's design target: at most 8
// per stage): the per-entry ledger is exported as
// LIQUID_DFSH_ENTRY_STORAGE_BINDINGS and pinned by the
// unit's test. The maximum is 6 (factor and source).
//
// Lifecycle mirrors the product pass: the state is
// created lazily by the first liquid step (ensure in
// lib/webgpuCompute.ts), recreated when the signature
// (pool size + grid plan) changes, and destroyed when a
// step arrives with the solver off — the scene disposes
// the WebGL pass under the same conditions, and the
// parked q does not survive either way.

import { grainsCellGrid } from './gpgpuGrains';
import {
  LIQUID_PAPER_MIN_DIVERGENCE_NEIGHBORS,
  LIQUID_PAPER_RELAXATION,
  liquidPaperFactorEpsilon,
  liquidPaperPoly6Coefficient,
  liquidPaperSpikyCoefficient,
  LIQUID_SPACING_PER_SUPPORT,
} from './gpgpuLiquid';
import { noteCheckpointLiquidSubsteps } from './gpgpuCheckpointBridge';
import {
  createEntryPointBindGroupLayout,
  type FreeListBindingDecl,
} from './webgpuFreeList';
import { registerGpuState, unregisterGpuState } from './gpuStateAccounting';

/** The step's liquid supply, resolved by the pass layer
 *  from the same single resolution points the WebGL runner
 *  uses (resolveLiquid + planLiquidSubsteps in
 *  lib/gpgpuLiquid.ts), so both routes solve the same
 *  plan from the same keys. */
export interface WebGPULiquidParams {
  /** liquidSolverActive(config) — the enable key only. */
  active: boolean;
  /** Fixed substep plan (planLiquidSubsteps): count and
   *  equal-split substep dt. CFL / adaptive never reach
   *  this form (the registry routes them to WebGL). */
  substeps: number;
  subDt: number;
  /** Fixed iteration caps from the keys (clamped 1..8 at
   *  resolution). */
  densityIterations: number;
  divergenceIterations: number;
  /** Support radius h — gpgpuSphRadius, floored at 0.001
   *  by the caller (the runner's own floor). */
  radius: number;
  /** Rest density ρ0 — gpgpuSphRestDensity ?? 2.0. */
  restDensity: number;
  /** Resolved effective speed clamp (GS-17 Froude:
   *  ResolvedLiquid.maxSpeed) for the apply stage. */
  maxSpeed: number;
  /** Age lifecycle on (the respawn discipline's gate). */
  ageEnabled: boolean;
  /** The frame dt (the respawn gate reads framePos.w
   *  against frameDt × 1.5, as the product's passes do). */
  frameDt: number;
  /** Grid inputs, resolved exactly as the runner's
   *  liquidSortGrid resolves them. */
  bounceRadius: number;
  grainsSize: number;
}

/** Storage buffers the busiest liquid stage binds (the
 *  factor and source passes bind 6 — see the ledger
 *  below). Declared as the step's engagement requirement
 *  so a device below the WebGPU spec minimum for storage
 *  buffers never engages the group (the DEM / MPM limit
 *  gate shape). */
export const LIQUID_REQUIRED_STORAGE_BUFFERS = 8;

/** D-6's shared judgment, the single resolution both the
 *  pass layer's position-gain site (speed = 1/60 while
 *  the solve stands) and the step's own engagement read:
 *  "the liquid is actually solved on this step". The
 *  inputs are the resolved params and the device limit —
 *  nothing else may enter the judgment, so the two sites
 *  cannot drift apart. */
export function liquidWgpuSolveStands(
  params: WebGPULiquidParams | null | undefined,
  maxStorageBuffersPerShaderStage: number,
): boolean {
  return Boolean(params && params.active && params.substeps > 0 && params.subDt > 0)
    && maxStorageBuffersPerShaderStage >= LIQUID_REQUIRED_STORAGE_BUFFERS;
}

// ── Grid plan ───────────────────────────────────────────

/** Total-cell cap of the liquid grid (SPH_GRID_MAX_CELLS'
 *  value): past it the cells widen, never shrink, so the
 *  27-cell completeness for the support radius holds. */
export const LIQUID_GRID_MAX_CELLS = 524288;

export interface LiquidGridPlan {
  origin: number;
  cellSize: number;
  dimX: number;
  dimY: number;
  dimZ: number;
  cellCount: number;
  /** True when the total-cell cap widened the cells past
   *  the product grid's own resolution. */
  capped: boolean;
}

/** The liquid neighbour grid: the product's grid
 *  (grainsCellGrid over bounceRadius / grainsSize with
 *  the support radius — the runner's liquidSortGrid),
 *  plus the total-cell cap the WGSL form needs for its
 *  per-cell arrays. Pure. */
export function resolveLiquidGridPlan(
  bounceRadius: number,
  grainsSize: number,
  radius: number,
): LiquidGridPlan {
  const g = grainsCellGrid(
    bounceRadius,
    Math.max(0.001, grainsSize || 0),
    Math.max(0.001, radius || 0),
  );
  let cellSize = g.cellSize;
  let dim = g.dimX;
  let capped = false;
  if (dim * dim * dim > LIQUID_GRID_MAX_CELLS) {
    const maxDim = Math.floor(Math.cbrt(LIQUID_GRID_MAX_CELLS));
    const span = g.extent * 2;
    cellSize = span / maxDim;
    dim = Math.min(maxDim, Math.max(1, Math.ceil(span / cellSize)));
    capped = true;
  }
  return {
    origin: g.origin,
    cellSize,
    dimX: dim,
    dimY: dim,
    dimZ: dim,
    cellCount: dim * dim * dim,
    capped,
  };
}

export function liquidGridPlanKey(plan: LiquidGridPlan): string {
  return [
    plan.origin.toFixed(6), plan.cellSize.toFixed(6),
    plan.dimX, plan.dimY, plan.dimZ,
  ].join('|');
}

/** Solver scalars derived from h, the product's
 *  derivation (liquidSolverDerived in
 *  components/gpgpuLiquidPass.ts): spacing = 0.4 · h,
 *  mass = spacing³, the paper Poly6 / Spiky coefficients
 *  and W(0), from the twin's own coefficient functions. */
export function liquidWgslDerived(radius: number): {
  mass: number;
  poly6Coef: number;
  spikyCoef: number;
  kernelWZero: number;
} {
  const h = Math.max(0.001, radius);
  const spacing = LIQUID_SPACING_PER_SUPPORT * h;
  const poly6Coef = liquidPaperPoly6Coefficient(h);
  return {
    mass: spacing * spacing * spacing,
    poly6Coef,
    spikyCoef: liquidPaperSpikyCoefficient(h),
    kernelWZero: poly6Coef * (h * h) ** 3,
  };
}

// ── Bindings ────────────────────────────────────────────

/** Fixed binding numbers for the whole module (the
 *  per-entry split happens in the layouts, not the WGSL —
 *  the webgpuSphGrid convention). Buffers any entry writes
 *  are declared read_write once; pure inputs are read. */
export const LIQUID_DFSH_BINDINGS: readonly FreeListBindingDecl[] = [
  { binding: 0, name: 'u', type: 'uniform' },
  { binding: 1, name: 'stateAIn', type: 'read-only-storage' },   // seed: the frame positions
  { binding: 2, name: 'stateBIn', type: 'read-only-storage' },
  { binding: 3, name: 'velIn', type: 'read-only-storage' },
  { binding: 4, name: 'framePos', type: 'read-only-storage' },
  { binding: 5, name: 'sorted', type: 'storage' },
  { binding: 6, name: 'starts', type: 'storage' },
  { binding: 7, name: 'counts', type: 'storage' },
  { binding: 8, name: 'blockSums', type: 'storage' },
  { binding: 9, name: 'cursor', type: 'storage' },
  { binding: 10, name: 'stateAOut', type: 'storage' },
  { binding: 11, name: 'stateBOut', type: 'storage' },
  { binding: 12, name: 'stageQIn', type: 'read-only-storage' },
  { binding: 13, name: 'stageAccelIn', type: 'read-only-storage' },
  { binding: 14, name: 'stageAqIn', type: 'read-only-storage' },
  { binding: 15, name: 'stageQOut', type: 'storage' },
  { binding: 16, name: 'stageAccelOut', type: 'storage' },
  { binding: 17, name: 'stageAqOut', type: 'storage' },
  { binding: 18, name: 'velOut', type: 'storage' },            // apply scratch
  { binding: 19, name: 'residualPartials', type: 'storage' },
  { binding: 20, name: 'residualOut', type: 'storage' },
];

export const LIQUID_DFSH_ENTRY_BINDINGS = {
  seedA: [0, 1, 10],
  seedB: [0, 11],
  gridCount: [0, 1, 7],
  scanBlockSums: [0, 7, 8],
  scanBlockScan: [0, 8],
  scanLocal: [0, 7, 8, 6],
  gridScatter: [0, 1, 9, 5],
  density: [0, 1, 4, 5, 6, 10],
  factor: [0, 1, 2, 4, 5, 6, 11],
  source: [0, 1, 2, 3, 5, 6, 15],
  accel: [0, 1, 12, 5, 6, 16],
  operator: [0, 1, 13, 5, 6, 17],
  update: [0, 12, 14, 2, 15],
  apply: [0, 3, 13, 18],
  commit: [0, 2, 12, 11],
  advance: [0, 1, 2, 3, 4, 10],
  residualA: [0, 12, 14, 19],
  residualB: [0, 19, 20],
} as const;

export type LiquidDfsphEntry = keyof typeof LIQUID_DFSH_ENTRY_BINDINGS;

/** The D-3 ledger: storage buffers bound per entry (the
 *  uniform binding is not a storage buffer). Pinned by
 *  the unit's dedicated test; the maximum is the design
 *  target's compliance figure. */
export const LIQUID_DFSH_ENTRY_STORAGE_BINDINGS: Record<LiquidDfsphEntry, number> =
  Object.fromEntries(
    Object.entries(LIQUID_DFSH_ENTRY_BINDINGS).map(([entry, bindings]) => [
      entry,
      bindings.filter((b) => b !== 0).length,
    ]),
  ) as Record<LiquidDfsphEntry, number>;

export const LIQUID_DFSH_MAX_STORAGE_BINDINGS = Math.max(
  ...Object.values(LIQUID_DFSH_ENTRY_STORAGE_BINDINGS),
);

// ── Uniform block ───────────────────────────────────────

// One shared uniform buffer, one slot per (pass, stage)
// combination whose scalars differ (mode / dtScale /
// measurement slot); the step writes every slot once per
// step before submitting (queue writes land ahead of the
// step's single submit, so per-dispatch values must live
// in distinct slots — the FLIP form). 32 scalar slots =
// 128 bytes; the slot stride honours
// minUniformBufferOffsetAlignment (256).
export const LIQUID_UNIFORM_BYTES = 128;
export const LIQUID_UNIFORM_STRIDE = 256;
const SLOT_COMMON = 0;
const SLOT_SOURCE_DIV = 1;
const SLOT_SOURCE_DEN = 2;
const SLOT_UPDATE_DIV = 3;
const SLOT_UPDATE_DEN = 4;
const SLOT_COMMIT_DIV = 5;
const SLOT_COMMIT_DEN = 6;
// Measurement slots: one per (stage, iteration) pair —
// slot 8 + stageOrderIndex * 8 + iteration, carrying the
// stage's dtScale, the measurement slot index (pad0) and
// the residual workgroup count (blockCount).
const SLOT_RESIDUAL_BASE = 8;
const LIQUID_UNIFORM_SLOTS = SLOT_RESIDUAL_BASE + 2 * 8;

// Scan geometry: 256 threads × 4 elements per workgroup.
const SCAN_ELEMS_PER_BLOCK = 1024;
const WORKGROUP = 256;

/** Measurement (D-5) capacity: 2 stages × the iteration
 *  cap's maximum (8, LIQUID_ITERATIONS_MAX). Declared
 *  before the uniform slot constants above use it — the
 *  slot arithmetic is SLOT_RESIDUAL_BASE + 2 * 8. */
export const LIQUID_MEASURE_MAX_ITERATIONS = 8;
const MEASURE_SLOTS = 2 * LIQUID_MEASURE_MAX_ITERATIONS;
// Residual partials: one vec2f per residualA workgroup;
// the pool ceiling (512 × 512) needs 1024.
const MEASURE_MAX_PARTIALS = 1024;
export const LIQUID_MEASURE_BYTES = MEASURE_SLOTS * 8;

// ── WGSL ────────────────────────────────────────────────

const LIQUID_COMMON_WGSL = /* wgsl */ `
struct LiquidUniforms {
  texSize: u32,
  particleCount: u32,
  cellCount: u32,
  mode: u32,
  dimX: u32,
  dimY: u32,
  dimZ: u32,
  ageEnabled: u32,
  cellOrigin: f32,
  cellSize: f32,
  radius: f32,
  mass: f32,
  restDensity: f32,
  poly6Coef: f32,
  spikyCoef: f32,
  kernelWZero: f32,
  factorEps: f32,
  subDt: f32,
  dtScale: f32,
  relaxation: f32,
  minNeighbours: f32,
  frameDt: f32,
  maxSpeed: f32,
  blockCount: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
  pad3: u32,
  pad4: u32,
  pad5: u32,
  pad6: u32,
  pad7: u32,
};

@group(0) @binding(0) var<uniform> u: LiquidUniforms;
@group(0) @binding(1) var<storage, read> stateAIn: array<vec4f>;
@group(0) @binding(2) var<storage, read> stateBIn: array<vec4f>;
@group(0) @binding(3) var<storage, read> velIn: array<vec4f>;
@group(0) @binding(4) var<storage, read> framePos: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> sortedIdx: array<u32>;
@group(0) @binding(6) var<storage, read_write> cellStarts: array<u32>;
@group(0) @binding(7) var<storage, read_write> cellCounts: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> blockSums: array<u32>;
@group(0) @binding(9) var<storage, read_write> cellCursor: array<atomic<u32>>;
@group(0) @binding(10) var<storage, read_write> stateAOut: array<vec4f>;
@group(0) @binding(11) var<storage, read_write> stateBOut: array<vec4f>;
@group(0) @binding(12) var<storage, read> stageQIn: array<vec4f>;
@group(0) @binding(13) var<storage, read> stageAccelIn: array<vec4f>;
@group(0) @binding(14) var<storage, read> stageAqIn: array<vec4f>;
@group(0) @binding(15) var<storage, read_write> stageQOut: array<vec4f>;
@group(0) @binding(16) var<storage, read_write> stageAccelOut: array<vec4f>;
@group(0) @binding(17) var<storage, read_write> stageAqOut: array<vec4f>;
@group(0) @binding(18) var<storage, read_write> velOut: array<vec4f>;
@group(0) @binding(19) var<storage, read_write> residualPartials: array<vec2f>;
@group(0) @binding(20) var<storage, read_write> residualOut: array<vec2f>;

fn cellOf(p: vec3f) -> vec3u {
  let c = floor((p - vec3f(u.cellOrigin)) / u.cellSize);
  return vec3u(clamp(c, vec3f(0.0), vec3f(f32(u.dimX - 1u), f32(u.dimY - 1u), f32(u.dimZ - 1u))));
}

fn cellKey(cell: vec3u) -> u32 {
  return (cell.x * u.dimY + cell.y) * u.dimZ + cell.z;
}

fn kernelW(d: f32) -> f32 {
  let t = u.radius * u.radius - d * d;
  return u.poly6Coef * t * t * t;
}

fn kernelGrad(r: vec3f, d: f32) -> vec3f {
  let hd = u.radius - d;
  return r * (u.spikyCoef * hd * hd / d);
}

fn volumeOf(rhoJ: f32) -> f32 {
  if (rhoJ > 0.0) { return u.mass / rhoJ; }
  return 0.0;
}

fn justRespawned(i: u32) -> bool {
  return u.ageEnabled == 1u && framePos[i].w < u.frameDt * 1.5;
}
`;

// The 27-cell walk is written out per entry (WGSL has no
// macros); every walk judges candidates by the CURRENT
// working position in stateAIn with the product's pair
// condition (d < radius and d > 0), over the counting
// sort's exact cell ranges — the same candidate set the
// product's descending-sort walk visits.
export const LIQUID_DFSH_WGSL = /* wgsl */ `
${LIQUID_COMMON_WGSL}

// Seed stateA from the frame-start positions (the
// product's init kind 0): (pos, restDensity).
@compute @workgroup_size(${WORKGROUP})
fn seedA(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  stateAOut[i] = vec4f(stateAIn[i].xyz, u.restDensity);
}

// Seed stateB (the product's init kind 1, first step
// only): the zero initial pressure state at rest density.
@compute @workgroup_size(${WORKGROUP})
fn seedB(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  stateBOut[i] = vec4f(0.0, 0.0, 0.0, u.restDensity);
}

// Counting sort, pass 1: per-cell particle counts.
@compute @workgroup_size(${WORKGROUP})
fn gridCount(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  let cell = cellKey(cellOf(stateAIn[i].xyz));
  atomicAdd(&cellCounts[cell], 1u);
}

// Scan, pass 1: per-block sums of the counts (1024
// elements per workgroup, strided by thread).
var<workgroup> scanShared: array<u32, ${WORKGROUP}>;
@compute @workgroup_size(${WORKGROUP})
fn scanBlockSums(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  let tid = lid.x;
  let base = wid.x * ${SCAN_ELEMS_PER_BLOCK}u;
  var sum = 0u;
  for (var k = 0u; k < 4u; k++) {
    let idx = base + tid + k * ${WORKGROUP}u;
    if (idx < u.cellCount) { sum += atomicLoad(&cellCounts[idx]); }
  }
  scanShared[tid] = sum;
  workgroupBarrier();
  var stride = ${WORKGROUP / 2}u;
  loop {
    if (stride == 0u) { break; }
    if (tid < stride) { scanShared[tid] += scanShared[tid + stride]; }
    workgroupBarrier();
    stride = stride >> 1u;
  }
  if (tid == 0u) { blockSums[wid.x] = scanShared[0]; }
}

// Scan, pass 2: the block sums' exclusive scan, in place
// (one workgroup; at most 512 blocks under the cell cap).
@compute @workgroup_size(${WORKGROUP})
fn scanBlockScan(@builtin(local_invocation_id) lid: vec3u) {
  if (lid.x != 0u) { return; }
  var running = 0u;
  for (var b = 0u; b < u.blockCount; b++) {
    let v = blockSums[b];
    blockSums[b] = running;
    running += v;
  }
}

// Scan, pass 3: per-block exclusive scan into cellStarts,
// offset by the block's scanned sum.
@compute @workgroup_size(${WORKGROUP})
fn scanLocal(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  let tid = lid.x;
  let base = wid.x * ${SCAN_ELEMS_PER_BLOCK}u;
  var threadSum = 0u;
  for (var k = 0u; k < 4u; k++) {
    let idx = base + tid * 4u + k;
    if (idx < u.cellCount) { threadSum += atomicLoad(&cellCounts[idx]); }
  }
  scanShared[tid] = threadSum;
  workgroupBarrier();
  if (tid == 0u) {
    var running = 0u;
    for (var t = 0u; t < ${WORKGROUP}u; t++) {
      let v = scanShared[t];
      scanShared[t] = running;
      running += v;
    }
  }
  workgroupBarrier();
  var running = blockSums[wid.x] + scanShared[tid];
  for (var k = 0u; k < 4u; k++) {
    let idx = base + tid * 4u + k;
    if (idx < u.cellCount) {
      cellStarts[idx] = running;
      running += atomicLoad(&cellCounts[idx]);
    }
  }
}

// Counting sort, pass 2: scatter every particle exactly
// once into its cell's range (the cursor starts as a copy
// of cellStarts). No registration can be dropped: the
// ranges sum to the particle count by construction.
@compute @workgroup_size(${WORKGROUP})
fn gridScatter(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  let cell = cellKey(cellOf(stateAIn[i].xyz));
  let slot = atomicAdd(&cellCursor[cell], 1u);
  sortedIdx[slot] = i;
}

// Density (the product's LIQUID_DENSITY_FRAG): stateA
// becomes (x*, rho) at the substep's starting positions.
@compute @workgroup_size(${WORKGROUP})
fn density(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  if (justRespawned(i)) {
    stateAOut[i] = vec4f(framePos[i].xyz, u.restDensity);
    return;
  }
  let pos = stateAIn[i].xyz;
  var wSum = 0.0;
  let myCell = cellOf(pos);
  for (var gz = -1; gz <= 1; gz++) {
  for (var gy = -1; gy <= 1; gy++) {
  for (var gx = -1; gx <= 1; gx++) {
    let cx = i32(myCell.x) + gx;
    let cy = i32(myCell.y) + gy;
    let cz = i32(myCell.z) + gz;
    if (cx < 0 || cy < 0 || cz < 0 || cx >= i32(u.dimX) || cy >= i32(u.dimY) || cz >= i32(u.dimZ)) { continue; }
    let key = cellKey(vec3u(u32(cx), u32(cy), u32(cz)));
    let start = cellStarts[key];
    let end = select(u.particleCount, cellStarts[key + 1u], key + 1u < u.cellCount);
    for (var s = start; s < end; s++) {
      let j = sortedIdx[s];
      let r = pos - stateAIn[j].xyz;
      let d = length(r);
      if (d < u.radius && d > 0.0) {
        wSum += kernelW(d);
      }
    }
  }}}
  let rho = u.mass * (u.kernelWZero + wSum);
  stateAOut[i] = vec4f(pos, rho);
}

// Factor (the product's LIQUID_EVAL_FRAG): stateB becomes
// (factor, q_den parked, q_div parked, rho).
@compute @workgroup_size(${WORKGROUP})
fn factor(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  if (justRespawned(i)) {
    stateBOut[i] = vec4f(0.0, 0.0, 0.0, u.restDensity);
    return;
  }
  let parked = stateBIn[i];
  let pos = stateAIn[i].xyz;
  var term1 = 0.0;
  var sumG = vec3f(0.0);
  let myCell = cellOf(pos);
  for (var gz = -1; gz <= 1; gz++) {
  for (var gy = -1; gy <= 1; gy++) {
  for (var gx = -1; gx <= 1; gx++) {
    let cx = i32(myCell.x) + gx;
    let cy = i32(myCell.y) + gy;
    let cz = i32(myCell.z) + gz;
    if (cx < 0 || cy < 0 || cz < 0 || cx >= i32(u.dimX) || cy >= i32(u.dimY) || cz >= i32(u.dimZ)) { continue; }
    let key = cellKey(vec3u(u32(cx), u32(cy), u32(cz)));
    let start = cellStarts[key];
    let end = select(u.particleCount, cellStarts[key + 1u], key + 1u < u.cellCount);
    for (var s = start; s < end; s++) {
      let j = sortedIdx[s];
      let r = pos - stateAIn[j].xyz;
      let d = length(r);
      if (d < u.radius && d > 0.0) {
        let vg = volumeOf(stateAIn[j].w) * kernelGrad(r, d);
        term1 += dot(vg, vg);
        sumG += vg;
      }
    }
  }}}
  let denom = term1 + dot(sumG, sumG);
  let f = select(0.0, 1.0 / denom, denom > u.factorEps);
  stateBOut[i] = vec4f(f, parked.y, parked.z, stateAIn[i].w);
}

// Source (the product's LIQUID_SOURCE_FRAG): the stage's
// fixed source plus its warm-started q, (q0, source, 0,
// suppress flag). Mode 1 = divergence, 0 = density (the
// uniform slot carries the mode).
@compute @workgroup_size(${WORKGROUP})
fn source(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  let pos = stateAIn[i].xyz;
  let vel = velIn[i].xyz;
  var rate = 0.0;
  var neighbours = 0.0;
  let myCell = cellOf(pos);
  for (var gz = -1; gz <= 1; gz++) {
  for (var gy = -1; gy <= 1; gy++) {
  for (var gx = -1; gx <= 1; gx++) {
    let cx = i32(myCell.x) + gx;
    let cy = i32(myCell.y) + gy;
    let cz = i32(myCell.z) + gz;
    if (cx < 0 || cy < 0 || cz < 0 || cx >= i32(u.dimX) || cy >= i32(u.dimY) || cz >= i32(u.dimZ)) { continue; }
    let key = cellKey(vec3u(u32(cx), u32(cy), u32(cz)));
    let start = cellStarts[key];
    let end = select(u.particleCount, cellStarts[key + 1u], key + 1u < u.cellCount);
    for (var s = start; s < end; s++) {
      let j = sortedIdx[s];
      let r = pos - stateAIn[j].xyz;
      let d = length(r);
      if (d < u.radius && d > 0.0) {
        rate += volumeOf(stateAIn[j].w) * dot(vel - velIn[j].xyz, kernelGrad(r, d));
        neighbours += 1.0;
      }
    }
  }}}
  let parked = select(stateBIn[i].y, stateBIn[i].z, u.mode == 1u);
  var src = 0.0;
  var suppressed = 0.0;
  if (u.mode == 1u) {
    if (neighbours < u.minNeighbours) {
      suppressed = 1.0;
    } else {
      src = -max(rate, 0.0);
    }
  } else {
    src = 1.0 - (stateAIn[i].w / u.restDensity + u.subDt * rate);
  }
  let q0 = select(0.0, u.relaxation * parked, src < 0.0 && suppressed < 0.5);
  stageQOut[i] = vec4f(q0, src, 0.0, suppressed);
}

// Acceleration (the product's LIQUID_ACCEL_FRAG):
// a_i = -sum_j V_j (q_i + q_j) gradW_ij for the stage's
// current q.
@compute @workgroup_size(${WORKGROUP})
fn accel(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  let pos = stateAIn[i].xyz;
  let qI = stageQIn[i].x;
  var acc = vec3f(0.0);
  let myCell = cellOf(pos);
  for (var gz = -1; gz <= 1; gz++) {
  for (var gy = -1; gy <= 1; gy++) {
  for (var gx = -1; gx <= 1; gx++) {
    let cx = i32(myCell.x) + gx;
    let cy = i32(myCell.y) + gy;
    let cz = i32(myCell.z) + gz;
    if (cx < 0 || cy < 0 || cz < 0 || cx >= i32(u.dimX) || cy >= i32(u.dimY) || cz >= i32(u.dimZ)) { continue; }
    let key = cellKey(vec3u(u32(cx), u32(cy), u32(cz)));
    let start = cellStarts[key];
    let end = select(u.particleCount, cellStarts[key + 1u], key + 1u < u.cellCount);
    for (var s = start; s < end; s++) {
      let j = sortedIdx[s];
      let r = pos - stateAIn[j].xyz;
      let d = length(r);
      if (d < u.radius && d > 0.0) {
        acc -= volumeOf(stateAIn[j].w) * (qI + stageQIn[j].x) * kernelGrad(r, d);
      }
    }
  }}}
  stageAccelOut[i] = vec4f(acc, 0.0);
}

// Operator (the product's LIQUID_OPERATOR_FRAG):
// (Aq)_i = sum_j V_j (a_i - a_j) . gradW_ij.
@compute @workgroup_size(${WORKGROUP})
fn operator(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  let pos = stateAIn[i].xyz;
  let aI = stageAccelIn[i].xyz;
  var aq = 0.0;
  let myCell = cellOf(pos);
  for (var gz = -1; gz <= 1; gz++) {
  for (var gy = -1; gy <= 1; gy++) {
  for (var gx = -1; gx <= 1; gx++) {
    let cx = i32(myCell.x) + gx;
    let cy = i32(myCell.y) + gy;
    let cz = i32(myCell.z) + gz;
    if (cx < 0 || cy < 0 || cz < 0 || cx >= i32(u.dimX) || cy >= i32(u.dimY) || cz >= i32(u.dimZ)) { continue; }
    let key = cellKey(vec3u(u32(cx), u32(cy), u32(cz)));
    let start = cellStarts[key];
    let end = select(u.particleCount, cellStarts[key + 1u], key + 1u < u.cellCount);
    for (var s = start; s < end; s++) {
      let j = sortedIdx[s];
      let r = pos - stateAIn[j].xyz;
      let d = length(r);
      if (d < u.radius && d > 0.0) {
        aq += volumeOf(stateAIn[j].w) * dot(aI - stageAccelIn[j].xyz, kernelGrad(r, d));
      }
    }
  }}}
  stageAqOut[i] = vec4f(aq, 0.0, 0.0, 0.0);
}

// Update (the product's LIQUID_UPDATE_FRAG): the Jacobi
// update with the factor pre-scaled by 1/dtScale (the
// uniform slot carries the stage's dtScale: subDt for
// divergence, subDt^2 for density). Suppressed particles
// keep their q untouched.
@compute @workgroup_size(${WORKGROUP})
fn update(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  let qState = stageQIn[i];
  var q = qState.x;
  if (qState.w < 0.5) {
    let aq = stageAqIn[i].x;
    let factor = stateBIn[i].x;
    let residuum = qState.y - aq * u.dtScale;
    q = max(q - u.relaxation * residuum * (factor / u.dtScale), 0.0);
  }
  stageQOut[i] = vec4f(q, qState.y, 0.0, qState.w);
}

// Apply (the product's LIQUID_APPLY_FRAG): v += subDt *
// a(q_final), speed-clamped to the resolved maxSpeed,
// into the scratch; the step copies it over the velocity
// buffer (the product's spare + blit landing).
@compute @workgroup_size(${WORKGROUP})
fn apply(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  let velPrev = velIn[i];
  var vel = velPrev.xyz + u.subDt * stageAccelIn[i].xyz;
  let speed = length(vel);
  if (speed > u.maxSpeed) { vel *= u.maxSpeed / speed; }
  velOut[i] = vec4f(vel, velPrev.w);
}

// Commit (the product's LIQUID_COMMIT_FRAG): the stage's
// final q moves home into its stateB parking channel;
// every other channel copies through from the read side.
@compute @workgroup_size(${WORKGROUP})
fn commit(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  let b = stateBIn[i];
  let q = stageQIn[i].x;
  let qDen = select(b.y, q, u.mode == 0u);
  let qDiv = select(b.z, q, u.mode == 1u);
  stateBOut[i] = vec4f(b.x, qDen, qDiv, b.w);
}

// Advance (the product's LIQUID_ADVANCE_FRAG): stateA
// becomes (x* + v * subDt, rho from stateB).
@compute @workgroup_size(${WORKGROUP})
fn advance(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.particleCount) { return; }
  if (justRespawned(i)) {
    stateAOut[i] = vec4f(framePos[i].xyz, u.restDensity);
    return;
  }
  stateAOut[i] = vec4f(stateAIn[i].xyz + velIn[i].xyz * u.subDt, stateBIn[i].w);
}

// ── Measurement form (D-5, verification only) ──────────
// Per-iteration residual recording: the residuum the
// update pass just consumed (source - Aq * dtScale, the
// uniform slot carries the stage's dtScale), summed over
// the pool as |residuum| with a DF32 (double-float,
// TwoSum-compensated) reduction. DF32 lives ONLY in this
// measurement reduction — never in the neighbour sums
// (determination D-5). These entries dispatch only while
// the measurement is armed (armWebGPULiquidMeasure in
// lib/webgpuCompute.ts); the product path above is
// byte-identical whether or not they exist.

fn twoSum(a: f32, b: f32) -> vec2f {
  let s = a + b;
  let bb = s - a;
  let e = (a - (s - bb)) + (b - bb);
  return vec2f(s, e);
}

fn dfAdd(acc: vec2f, v: f32) -> vec2f {
  let t = twoSum(acc.x, v);
  return vec2f(t.x, acc.y + t.y);
}

var<workgroup> dfShared: array<vec2f, ${WORKGROUP}>;

@compute @workgroup_size(${WORKGROUP})
fn residualA(@builtin(local_invocation_id) lid: vec3u, @builtin(global_invocation_id) gid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  var acc = vec2f(0.0);
  if (gid.x < u.particleCount) {
    let residuum = stageQIn[gid.x].y - stageAqIn[gid.x].x * u.dtScale;
    acc = dfAdd(acc, abs(residuum));
  }
  dfShared[lid.x] = acc;
  workgroupBarrier();
  var stride = ${WORKGROUP / 2}u;
  loop {
    if (stride == 0u) { break; }
    if (lid.x < stride) {
      let other = dfShared[lid.x + stride];
      var merged = twoSum(dfShared[lid.x].x, other.x);
      merged.y += dfShared[lid.x].y + other.y;
      dfShared[lid.x] = merged;
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }
  if (lid.x == 0u) { residualPartials[wid.x] = dfShared[0]; }
}

// The measurement's second stage: one workgroup folds
// the partials (count in the uniform's blockCount) into
// the step's slot for this (stage, iteration) — the slot
// rides in the uniform's texSize-free field pad0.
@compute @workgroup_size(${WORKGROUP})
fn residualB(@builtin(local_invocation_id) lid: vec3u) {
  var acc = vec2f(0.0);
  var k = lid.x;
  loop {
    if (k >= u.blockCount) { break; }
    let p = residualPartials[k];
    acc = dfAdd(acc, p.x);
    acc = dfAdd(acc, p.y);
    k += ${WORKGROUP}u;
  }
  dfShared[lid.x] = acc;
  workgroupBarrier();
  var stride = ${WORKGROUP / 2}u;
  loop {
    if (stride == 0u) { break; }
    if (lid.x < stride) {
      let other = dfShared[lid.x + stride];
      var merged = twoSum(dfShared[lid.x].x, other.x);
      merged.y += dfShared[lid.x].y + other.y;
      dfShared[lid.x] = merged;
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }
  if (lid.x == 0u) { residualOut[u.pad0] = dfShared[0]; }
}
`;

// ── Host state ──────────────────────────────────────────

export type WebGPULiquidState = {
  device: GPUDevice;
  signature: string;
  texSize: number;
  particleCount: number;
  plan: LiquidGridPlan;
  pipelines: Record<LiquidDfsphEntry, GPUComputePipeline>;
  uBuf: GPUBuffer;
  uData: Float32Array<ArrayBuffer>;
  uDataU32: Uint32Array<ArrayBuffer>;
  stateA: [GPUBuffer, GPUBuffer];
  stateB: [GPUBuffer, GPUBuffer];
  /** Read-side indices of the two ping-pongs (the
   *  product's readIdx / bReadIdx). */
  aRead: 0 | 1;
  bRead: 0 | 1;
  stageQ: [GPUBuffer, GPUBuffer];
  stageAccel: GPUBuffer;
  stageAq: GPUBuffer;
  velScratch: GPUBuffer;
  countsBuf: GPUBuffer;
  startsBuf: GPUBuffer;
  blockSumsBuf: GPUBuffer;
  cursorBuf: GPUBuffer;
  sortedBuf: GPUBuffer;
  /** stateB has been seeded (the product's hasState):
   *  later steps re-seed only stateA and preserve the
   *  parked q. */
  hasState: boolean;
  framesStepped: number;
  substepsLastFrame: number;
  /** Measurement (D-5) readback bookkeeping, the DEM
   *  stats pattern. */
  measurePartialsBuf: GPUBuffer;
  measureOutBuf: GPUBuffer;
  measureStagingBuf: GPUBuffer;
  measurePending: boolean;
  measureCache: { divergence: number[]; density: number[]; steps: number };
};

export function createWebGPULiquidState(
  device: GPUDevice,
  texSize: number,
  plan: LiquidGridPlan,
): WebGPULiquidState {
  const particleCount = texSize * texSize;
  const module = device.createShaderModule({ code: LIQUID_DFSH_WGSL });
  const makePipeline = (entry: LiquidDfsphEntry): GPUComputePipeline => {
    const layout = createEntryPointBindGroupLayout(
      device,
      LIQUID_DFSH_BINDINGS,
      LIQUID_DFSH_ENTRY_BINDINGS[entry],
    );
    return device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: entry },
    });
  };
  const pipelines = Object.fromEntries(
    (Object.keys(LIQUID_DFSH_ENTRY_BINDINGS) as LiquidDfsphEntry[])
      .map((entry) => [entry, makePipeline(entry)]),
  ) as Record<LiquidDfsphEntry, GPUComputePipeline>;
  const storageOpts = (size: number): GPUBufferDescriptor => ({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  const vec4Bytes = particleCount * 16;
  // One backing store, two views (the DEM uniform
  // discipline): float fields and u32 fields share slots.
  const uShared = new ArrayBuffer(LIQUID_UNIFORM_BYTES * LIQUID_UNIFORM_SLOTS);
  const state: WebGPULiquidState = {
    device,
    signature: `${texSize}|${liquidGridPlanKey(plan)}`,
    texSize,
    particleCount,
    plan,
    pipelines,
    uBuf: device.createBuffer({
      size: LIQUID_UNIFORM_STRIDE * LIQUID_UNIFORM_SLOTS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    }),
    uData: new Float32Array(uShared),
    uDataU32: new Uint32Array(uShared),
    stateA: [device.createBuffer(storageOpts(vec4Bytes)), device.createBuffer(storageOpts(vec4Bytes))],
    stateB: [device.createBuffer(storageOpts(vec4Bytes)), device.createBuffer(storageOpts(vec4Bytes))],
    aRead: 0,
    bRead: 0,
    stageQ: [device.createBuffer(storageOpts(vec4Bytes)), device.createBuffer(storageOpts(vec4Bytes))],
    stageAccel: device.createBuffer(storageOpts(vec4Bytes)),
    stageAq: device.createBuffer(storageOpts(vec4Bytes)),
    velScratch: device.createBuffer(storageOpts(vec4Bytes)),
    countsBuf: device.createBuffer(storageOpts(plan.cellCount * 4)),
    startsBuf: device.createBuffer(storageOpts(plan.cellCount * 4)),
    blockSumsBuf: device.createBuffer(storageOpts(Math.ceil(plan.cellCount / SCAN_ELEMS_PER_BLOCK) * 4)),
    cursorBuf: device.createBuffer(storageOpts(plan.cellCount * 4)),
    sortedBuf: device.createBuffer(storageOpts(particleCount * 4)),
    hasState: false,
    framesStepped: 0,
    substepsLastFrame: 0,
    measurePartialsBuf: device.createBuffer(storageOpts(MEASURE_MAX_PARTIALS * 8)),
    measureOutBuf: device.createBuffer(storageOpts(LIQUID_MEASURE_BYTES)),
    measureStagingBuf: device.createBuffer({
      size: LIQUID_MEASURE_BYTES,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    }),
    measurePending: false,
    measureCache: { divergence: [], density: [], steps: 0 },
  };
  // CAND43-PREMISE-ACCOUNTING (M1): the solver state as
  // one aggregate entry (uniform block and readback
  // staging excluded, the MPM convention).
  registerGpuState(
    'wgpu:liquid',
    'solver-state',
    vec4Bytes * 8
      + plan.cellCount * 4 * 3
      + Math.ceil(plan.cellCount / SCAN_ELEMS_PER_BLOCK) * 4
      + particleCount * 4
      + MEASURE_MAX_PARTIALS * 8
      + LIQUID_MEASURE_BYTES,
  );
  return state;
}

export function destroyWebGPULiquidState(liquid: WebGPULiquidState): void {
  liquid.uBuf.destroy();
  liquid.stateA[0].destroy();
  liquid.stateA[1].destroy();
  liquid.stateB[0].destroy();
  liquid.stateB[1].destroy();
  liquid.stageQ[0].destroy();
  liquid.stageQ[1].destroy();
  liquid.stageAccel.destroy();
  liquid.stageAq.destroy();
  liquid.velScratch.destroy();
  liquid.countsBuf.destroy();
  liquid.startsBuf.destroy();
  liquid.blockSumsBuf.destroy();
  liquid.cursorBuf.destroy();
  liquid.sortedBuf.destroy();
  liquid.measurePartialsBuf.destroy();
  liquid.measureOutBuf.destroy();
  liquid.measureStagingBuf.destroy();
  unregisterGpuState('wgpu:liquid');
}

// ── Step encode ─────────────────────────────────────────

function writeUniformSlots(liquid: WebGPULiquidState, params: WebGPULiquidParams): void {
  const derived = liquidWgslDerived(params.radius);
  const plan = liquid.plan;
  const f = liquid.uData;
  const u32 = liquid.uDataU32;
  const slotBase = (slot: number) => slot * (LIQUID_UNIFORM_BYTES / 4);
  const scanBlocks = Math.ceil(plan.cellCount / SCAN_ELEMS_PER_BLOCK);
  const particleGroups = Math.ceil(liquid.particleCount / WORKGROUP);
  const fill = (slot: number, mode: number, dtScale: number, blockCount: number, measureSlot: number) => {
    const o = slotBase(slot);
    u32[o + 0] = liquid.texSize;
    u32[o + 1] = liquid.particleCount;
    u32[o + 2] = plan.cellCount;
    u32[o + 3] = mode;
    u32[o + 4] = plan.dimX;
    u32[o + 5] = plan.dimY;
    u32[o + 6] = plan.dimZ;
    u32[o + 7] = params.ageEnabled ? 1 : 0;
    f[o + 8] = plan.origin;
    f[o + 9] = plan.cellSize;
    f[o + 10] = Math.max(0.001, params.radius);
    f[o + 11] = derived.mass;
    f[o + 12] = params.restDensity;
    f[o + 13] = derived.poly6Coef;
    f[o + 14] = derived.spikyCoef;
    f[o + 15] = derived.kernelWZero;
    f[o + 16] = liquidPaperFactorEpsilon(params.restDensity, Math.max(0.001, params.radius));
    f[o + 17] = params.subDt;
    f[o + 18] = dtScale;
    f[o + 19] = LIQUID_PAPER_RELAXATION;
    f[o + 20] = LIQUID_PAPER_MIN_DIVERGENCE_NEIGHBORS;
    f[o + 21] = params.frameDt;
    f[o + 22] = params.maxSpeed;
    u32[o + 23] = blockCount;
    u32[o + 24] = measureSlot;
    for (let k = 25; k < 32; k++) f[o + k] = 0;
  };
  fill(SLOT_COMMON, 0, params.subDt, scanBlocks, 0);
  fill(SLOT_SOURCE_DIV, 1, params.subDt, scanBlocks, 0);
  fill(SLOT_SOURCE_DEN, 0, params.subDt * params.subDt, scanBlocks, 0);
  fill(SLOT_UPDATE_DIV, 1, params.subDt, scanBlocks, 0);
  fill(SLOT_UPDATE_DEN, 0, params.subDt * params.subDt, scanBlocks, 0);
  fill(SLOT_COMMIT_DIV, 1, params.subDt, scanBlocks, 0);
  fill(SLOT_COMMIT_DEN, 0, params.subDt * params.subDt, scanBlocks, 0);
  // Measurement slots (D-5): stage order index 0 =
  // divergence, 1 = density (the LIQUID_STAGE_ORDER
  // order); each carries its stage's dtScale, its own
  // measurement slot index in pad0, and the residual
  // workgroup count in blockCount (residualB's fold
  // count).
  for (let k = 0; k < LIQUID_MEASURE_MAX_ITERATIONS; k++) {
    fill(SLOT_RESIDUAL_BASE + k, 1, params.subDt, particleGroups, k);
    fill(SLOT_RESIDUAL_BASE + LIQUID_MEASURE_MAX_ITERATIONS + k, 0, params.subDt * params.subDt, particleGroups, LIQUID_MEASURE_MAX_ITERATIONS + k);
  }
  liquid.device.queue.writeBuffer(liquid.uBuf, 0, f);
}

/** Encode one frame's DFSPH solve into the step's
 *  encoder: seed, grid build, then per substep the
 *  density/factor evaluation, the two stages
 *  (divergence → density) and the working-position
 *  advance — the product runner's drive
 *  (runLiquidSolveStep) with the fixed plan only.
 *  `vel` is the velocity pass's fresh output buffer; the
 *  corrected velocity lands back into it per stage.
 *  Returns true when the measurement readback copy was
 *  queued (the caller consumes it after the submit). */
export function encodeWebGPULiquidStep(
  liquid: WebGPULiquidState,
  encoder: GPUCommandEncoder,
  args: {
    posIn: GPUBuffer;
    vel: GPUBuffer;
    params: WebGPULiquidParams;
    measure: boolean;
  },
): boolean {
  const { device } = liquid;
  const { params } = args;
  const N = liquid.particleCount;
  const particleGroups = Math.ceil(N / WORKGROUP);
  writeUniformSlots(liquid, params);

  const uniformEntry = (slot: number): GPUBindGroupEntry => ({
    binding: 0,
    resource: { buffer: liquid.uBuf, offset: slot * LIQUID_UNIFORM_STRIDE, size: LIQUID_UNIFORM_BYTES },
  });
  const dispatch = (
    entry: LiquidDfsphEntry,
    slot: number,
    bufs: Partial<Record<number, GPUBuffer>>,
    groups: number,
  ) => {
    const entries: GPUBindGroupEntry[] = [uniformEntry(slot)];
    for (const binding of LIQUID_DFSH_ENTRY_BINDINGS[entry]) {
      if (binding === 0) continue;
      const buffer = bufs[binding];
      if (!buffer) throw new Error(`webgpuLiquidDfsph: entry ${entry} missing buffer for binding ${binding}`);
      entries.push({ binding, resource: { buffer } });
    }
    const pass = encoder.beginComputePass();
    pass.setPipeline(liquid.pipelines[entry]);
    pass.setBindGroup(0, device.createBindGroup({
      layout: liquid.pipelines[entry].getBindGroupLayout(0),
      entries,
    }));
    pass.dispatchWorkgroups(groups);
    pass.end();
  };

  const aWrite = () => liquid.stateA[liquid.aRead === 0 ? 1 : 0];
  const bWrite = () => liquid.stateB[liquid.bRead === 0 ? 1 : 0];
  const flipA = () => { liquid.aRead = (liquid.aRead === 0 ? 1 : 0) as 0 | 1; };
  const flipB = () => { liquid.bRead = (liquid.bRead === 0 ? 1 : 0) as 0 | 1; };

  // Seed (the product's run()): stateA's working
  // positions from the frame-start positions; stateB
  // only on the first step, so the parked q survives.
  dispatch('seedA', SLOT_COMMON, { 1: args.posIn, 10: aWrite() }, particleGroups);
  flipA();
  if (!liquid.hasState) {
    dispatch('seedB', SLOT_COMMON, { 11: bWrite() }, particleGroups);
    flipB();
    liquid.hasState = true;
  }

  // Grid build over the seeded working positions (once
  // per step, the product's resolved-once supply).
  encoder.clearBuffer(liquid.countsBuf);
  dispatch('gridCount', SLOT_COMMON, { 1: liquid.stateA[liquid.aRead], 7: liquid.countsBuf }, particleGroups);
  const scanGroups = Math.ceil(liquid.plan.cellCount / SCAN_ELEMS_PER_BLOCK);
  dispatch('scanBlockSums', SLOT_COMMON, { 7: liquid.countsBuf, 8: liquid.blockSumsBuf }, scanGroups);
  dispatch('scanBlockScan', SLOT_COMMON, { 8: liquid.blockSumsBuf }, 1);
  dispatch('scanLocal', SLOT_COMMON, { 7: liquid.countsBuf, 8: liquid.blockSumsBuf, 6: liquid.startsBuf }, scanGroups);
  encoder.copyBufferToBuffer(liquid.startsBuf, 0, liquid.cursorBuf, 0, liquid.plan.cellCount * 4);
  dispatch('gridScatter', SLOT_COMMON, { 1: liquid.stateA[liquid.aRead], 9: liquid.cursorBuf, 5: liquid.sortedBuf }, particleGroups);

  const gridBufs = { 5: liquid.sortedBuf, 6: liquid.startsBuf };
  let measureCopyQueued = false;

  for (let s = 0; s < params.substeps; s++) {
    // The checkpoint bridge's substep note, the same
    // pure counter the GLSL pass's evaluateDensity
    // reports (no solver state is touched).
    noteCheckpointLiquidSubsteps(1);
    // Density + factor evaluation.
    dispatch('density', SLOT_COMMON, {
      1: liquid.stateA[liquid.aRead], 4: args.posIn, ...gridBufs, 10: aWrite(),
    }, particleGroups);
    flipA();
    dispatch('factor', SLOT_COMMON, {
      1: liquid.stateA[liquid.aRead], 2: liquid.stateB[liquid.bRead], 4: args.posIn, ...gridBufs, 11: bWrite(),
    }, particleGroups);
    flipB();

    // Stages in the paper order (divergence, then
    // density — LIQUID_STAGE_ORDER).
    for (const stage of [1, 0] as const) {
      const iterations = stage === 1 ? params.divergenceIterations : params.densityIterations;
      const sourceSlot = stage === 1 ? SLOT_SOURCE_DIV : SLOT_SOURCE_DEN;
      const updateSlot = stage === 1 ? SLOT_UPDATE_DIV : SLOT_UPDATE_DEN;
      const commitSlot = stage === 1 ? SLOT_COMMIT_DIV : SLOT_COMMIT_DEN;
      let qCur: 0 | 1 = 0;
      dispatch('source', sourceSlot, {
        1: liquid.stateA[liquid.aRead], 2: liquid.stateB[liquid.bRead], 3: args.vel, ...gridBufs, 15: liquid.stageQ[qCur],
      }, particleGroups);
      for (let k = 0; k < iterations; k++) {
        dispatch('accel', SLOT_COMMON, {
          1: liquid.stateA[liquid.aRead], 12: liquid.stageQ[qCur], ...gridBufs, 16: liquid.stageAccel,
        }, particleGroups);
        dispatch('operator', SLOT_COMMON, {
          1: liquid.stateA[liquid.aRead], 13: liquid.stageAccel, ...gridBufs, 17: liquid.stageAq,
        }, particleGroups);
        dispatch('update', updateSlot, {
          12: liquid.stageQ[qCur], 14: liquid.stageAq, 2: liquid.stateB[liquid.bRead], 15: liquid.stageQ[qCur === 0 ? 1 : 0],
        }, particleGroups);
        qCur = (qCur === 0 ? 1 : 0) as 0 | 1;
        if (args.measure) {
          // D-5 measurement: record this iteration's
          // residual sum into its own (stage, iteration)
          // slot. The residuum reads the post-update
          // stageQ (its .y is the source, carried through
          // the update verbatim) and the stage's Aq.
          const residualSlot = SLOT_RESIDUAL_BASE
            + (stage === 1 ? 0 : 1) * LIQUID_MEASURE_MAX_ITERATIONS + k;
          dispatch('residualA', residualSlot, {
            12: liquid.stageQ[qCur], 14: liquid.stageAq, 19: liquid.measurePartialsBuf,
          }, particleGroups);
          dispatch('residualB', residualSlot, {
            19: liquid.measurePartialsBuf, 20: liquid.measureOutBuf,
          }, 1);
        }
      }
      // Stage-end acceleration from the final q, the
      // single Δv application, and the closing commit.
      dispatch('accel', SLOT_COMMON, {
        1: liquid.stateA[liquid.aRead], 12: liquid.stageQ[qCur], ...gridBufs, 16: liquid.stageAccel,
      }, particleGroups);
      dispatch('apply', SLOT_COMMON, {
        3: args.vel, 13: liquid.stageAccel, 18: liquid.velScratch,
      }, particleGroups);
      encoder.copyBufferToBuffer(liquid.velScratch, 0, args.vel, 0, N * 16);
      dispatch('commit', commitSlot, {
        2: liquid.stateB[liquid.bRead], 12: liquid.stageQ[qCur], 11: bWrite(),
      }, particleGroups);
      flipB();
    }

    // Working-position advance.
    dispatch('advance', SLOT_COMMON, {
      1: liquid.stateA[liquid.aRead], 2: liquid.stateB[liquid.bRead], 3: args.vel, 4: args.posIn, 10: aWrite(),
    }, particleGroups);
    flipA();
  }

  liquid.framesStepped += 1;
  liquid.substepsLastFrame = params.substeps;

  if (args.measure && !liquid.measurePending && liquid.measureStagingBuf.mapState === 'unmapped') {
    encoder.copyBufferToBuffer(liquid.measureOutBuf, 0, liquid.measureStagingBuf, 0, LIQUID_MEASURE_BYTES);
    measureCopyQueued = true;
  }
  return measureCopyQueued;
}

/** Consume a queued measurement readback (fire-and-
 *  forget, the DEM stats pattern): folds the DF32 pairs
 *  into per-(stage, iteration) residual sums in f64.
 *  Failures keep the last known values. */
export function consumeWebGPULiquidMeasureReadback(liquid: WebGPULiquidState): void {
  if (liquid.measurePending) return;
  liquid.measurePending = true;
  liquid.measureStagingBuf
    .mapAsync(GPUMapMode.READ, 0, LIQUID_MEASURE_BYTES)
    .then(() => {
      const view = new Float32Array(liquid.measureStagingBuf.getMappedRange(0, LIQUID_MEASURE_BYTES));
      const fold = (base: number) => {
        const out: number[] = [];
        for (let k = 0; k < LIQUID_MEASURE_MAX_ITERATIONS; k++) {
          out.push(view[(base + k) * 2] + view[(base + k) * 2 + 1]);
        }
        return out;
      };
      liquid.measureCache.divergence = fold(0);
      liquid.measureCache.density = fold(LIQUID_MEASURE_MAX_ITERATIONS);
      liquid.measureCache.steps += 1;
      liquid.measureStagingBuf.unmap();
    })
    .catch(() => { /* keep the last known values */ })
    .finally(() => { liquid.measurePending = false; });
}
