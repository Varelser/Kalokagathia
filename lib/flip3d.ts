// FLIP 3D completion (Phase 19 stage 2): the data side and CPU
// mirror of the atlas-packed 3D FLIP solver whose GLSL lives in
// components/gpgpuShaderSimulationFlip3d.ts and whose pass
// orchestration lives in components/gpgpuFlip3dPasses.ts.
//
// The 3D grid reuses the Pyro grid's atlas machinery verbatim
// (lib/pyroGrid.ts): layouts, resolution rule, cell<->uv mapping
// and the GLSL sampling chunk are shared, not re-implemented —
// the atlas boundary behaviour (tile seams, edge clamps) is the
// accident-prone part and it is already pinned by the Pyro test
// suite. What FLIP adds on top of the atlas is the particle <->
// grid transfer, the liquid/air distinction and the free
// surface; none of that exists in the (Eulerian) Pyro solver.
//
// Free surface model (honest scope): a PSEUDO level set built
// from the P2G occupancy — chi (liquid occupancy, 0 = air,
// 1 = liquid) is the box-blurred P2G weight, phi = (0.5 - chi)
// * 2h with h = 1 cell. No signed-distance reinitialisation is
// performed; the surface tension curvature is therefore taken
// from chi/phi gradients (see flip3dCurvatureAt), which only
// needs the normal field, not an accurate distance.
//
// Discretisation follows the FLIP / Pyro precedent (the MAC-
// consistent pair): divergence uses backward differences, the
// gradient subtraction uses forward differences, so div(grad p)
// is the compact 7-point Laplacian. The pressure solve's free-
// surface boundary condition: only liquid cells (chi >= 0.5)
// carry pressure; an air neighbour contributes pressure 0
// (atmospheric) and is excluded from the Jacobi denominator.
//
// Field layout for every CPU mirror below: cell index
// (z * n + y) * n + x; velocities interleaved xyz per cell.

import { useSyncExternalStore } from 'react';
import {
  PYRO_GRID_LAYOUTS,
  PYRO_GRID_RESOLUTIONS,
  PYRO_GRID_TIER_DEFAULTS,
  pyroGridAtlasSize,
  pyroGridCellUv,
  pyroGridMergedLayout,
  resolvePyroGridResolution,
} from './pyroGrid';
import type { GpuTier } from './gpuTier';
import { getFlip3dQuantityB, type Flip3dGridSize } from './flip3dQuantityB';

export {
  PYRO_GRID_LAYOUTS as FLIP3D_LAYOUTS,
  PYRO_GRID_RESOLUTIONS as FLIP3D_RESOLUTIONS,
  pyroGridAtlasSize as flip3dAtlasSize,
};

/** Atlas uv of a cell's centre texel — the shared pyro mapping. */
export function flip3dCellUv(
  n: number,
  cell: { x: number; y: number; z: number },
): { u: number; v: number } | null {
  return pyroGridCellUv(n, cell);
}

/** Resolution rule — the shared pyro rule, re-exported under the
 *  FLIP name so callers never reach across solvers. */
export function resolveFlip3dResolution(tier: GpuTier, override: number): number {
  return resolvePyroGridResolution(tier, override);
}

// ---------------------------------------------------------------------------
// U4-1p: the resolution decision record (design §4-4). ONE pure
// function decides the FLIP 3D grid resolution and returns the
// full record (requested / resolved / route / reason / assets).
// U4-3a rewired the two call sites to decide through
// resolveFlip3dResolutionWiring below, which wraps this function
// with the §4-5 budget guard and the runtime decision record.
//
// The pure part is behaviour-identical to the current rule for
// every legacy input BY CONSTRUCTION: the legacy domain
// (override 0, the old candidates {32, 48, 64, 96} and unknown
// values) delegates to resolveFlip3dResolution untouched; only
// the reason label is derived alongside. Resolutions above 96
// are reachable only through the extended branch, which the S3
// switch below closes with a product-unreachable constant
// (design §4-7): while it is false, a >96 request falls back to
// the tier default with reason 'extended-disabled' — the same
// resolved value the current rule produces for 128 today (the
// shared rule's fallback, because the 2048px atlas exceeds every
// tier cap). U4-3a promoted the switch to the config key
// gpgpuFlip3dExtendedResolutionEnabled (S2); this constant remains
// only as the pure function's built-in default.
export const FLIP3D_EXTENDED_RESOLUTION_ENABLED = false;

export type Flip3dResolutionRoute = 'webgl' | 'webgpu';

export type Flip3dResolutionReason =
  | ''
  | 'inactive'
  | 'unsupported-float'
  | 'auto-tier-default'
  | 'unknown-override'
  | 'over-tier-cap'
  | 'over-device-limit'
  | 'over-budget'
  | 'extended-disabled';

export type Flip3dResolutionAsset = {
  role: string;
  width: number;
  height: number;
  bytes: number;
};

export type Flip3dResolutionDecision = {
  requested: number;
  resolved: number;
  route: Flip3dResolutionRoute;
  reason: Flip3dResolutionReason;
  assets: Flip3dResolutionAsset[];
};

// RGBA Float32 throughout the FLIP 3D target set (design §3-5:
// 16 B per pixel). The affine pair is sized by the particle
// texture, not the grid resolution, so it is not part of the
// per-resolution asset list (it is accounted separately, §3-3).
const FLIP3D_ASSET_BYTES_PER_PIXEL = 16;
const FLIP3D_SINGLE_FACE_ROLES: readonly string[] = [
  'velA', 'velB', 'presA', 'presB', 'transfer', 'phiA', 'phiB', 'scratch', 'curv',
];

/** The grid assets a resolved resolution allocates: the nine
 *  single-atlas faces plus the merged velocity / base face
 *  (atlasVelBase, twice the single height). Empty when nothing
 *  is allocated (resolved 0 or no layout for the value). */
export function flip3dResolutionAssets(resolved: number): Flip3dResolutionAsset[] {
  if (!resolved || resolved <= 0) return [];
  const single = pyroGridAtlasSize(resolved);
  const merged = pyroGridMergedLayout(resolved);
  if (!single || !merged) return [];
  const assets: Flip3dResolutionAsset[] = FLIP3D_SINGLE_FACE_ROLES.map((role) => ({
    role,
    width: single.width,
    height: single.height,
    bytes: single.width * single.height * FLIP3D_ASSET_BYTES_PER_PIXEL,
  }));
  assets.push({
    role: 'atlasVelBase',
    width: merged.mergedWidth,
    height: merged.mergedHeight,
    bytes: merged.mergedWidth * merged.mergedHeight * FLIP3D_ASSET_BYTES_PER_PIXEL,
  });
  return assets;
}

export type Flip3dResolutionDecisionInput = {
  config: {
    gpgpuFlipMode?: string;
    gpgpuFlipEnabled?: boolean;
    gpgpuFluidEnabled?: boolean;
    gpgpuFlip3dResolution?: number;
  };
  tier: GpuTier;
  route: Flip3dResolutionRoute;
  /** WebGL allocation gate (the useGpgpuRuntime call site
   *  checks it today; the WebGPU call site does not — design
   *  §3-2). Consulted only on the webgl route when provided. */
  support?: { ready: boolean; colorBufferFloat: boolean };
  /** Device 2D texture limit of the route (WebGL
   *  MAX_TEXTURE_SIZE / WebGPU maxTextureDimension2D). null =
   *  not measured; the device gate then does not fire. Only the
   *  extended branch consults it (design §4-5). */
  deviceLimits?: { maxTexture2D: number | null };
  /** The §4-7 switch. Defaults to the S3 constant
   *  (FLIP3D_EXTENDED_RESOLUTION_ENABLED). */
  extendedEnabled?: boolean;
  /** Remaining budget for the quantity gate (design §4-5
   *  gate 2): the wiring helper computes it as the tier budget
   *  minus the other simultaneously-live assets and hands it
   *  over as the value the grid faces are compared against.
   *  While the tier budget slot has no determined number, the
   *  caller passes no budget and keeps the extended path
   *  closed; the pure function only applies a budget it is
   *  handed. */
  budget?: { totalBytes: number };
};

export function decideFlip3dResolution(
  input: Flip3dResolutionDecisionInput,
): Flip3dResolutionDecision {
  const { config, tier, route } = input;
  const requested = config.gpgpuFlip3dResolution ?? 0;
  const none = (reason: Flip3dResolutionReason): Flip3dResolutionDecision => ({
    requested,
    resolved: 0,
    route,
    reason,
    assets: [],
  });

  if (!flip3dActive(config)) return none('inactive');
  if (route === 'webgl' && input.support) {
    if (!input.support.ready) return none('inactive');
    if (!input.support.colorBufferFloat) return none('unsupported-float');
  }

  const fallback = PYRO_GRID_TIER_DEFAULTS[tier];
  const extendedLayout = requested > 96 && Boolean(PYRO_GRID_LAYOUTS[requested]);

  if (!extendedLayout) {
    // Legacy domain: the shared rule decides (bit-identical by
    // construction); only the reason label is derived here.
    const resolved = resolveFlip3dResolution(tier, requested);
    let reason: Flip3dResolutionReason = '';
    if (!requested) reason = 'auto-tier-default';
    else if (!PYRO_GRID_LAYOUTS[requested]) reason = 'unknown-override';
    else if (resolved !== requested) reason = 'over-tier-cap';
    return { requested, resolved, route, reason, assets: flip3dResolutionAssets(resolved) };
  }

  // Extended branch (>96 with a layout — 128 today). Closed by
  // the S3 switch in the product; the gates below are the pure
  // form U4-3a will wire (design §4-5).
  const extended = input.extendedEnabled ?? FLIP3D_EXTENDED_RESOLUTION_ENABLED;
  if (!extended) {
    return {
      requested,
      resolved: fallback,
      route,
      reason: 'extended-disabled',
      assets: flip3dResolutionAssets(fallback),
    };
  }
  const assets = flip3dResolutionAssets(requested);
  const maxTexture2D = input.deviceLimits?.maxTexture2D ?? null;
  if (
    maxTexture2D !== null
    && assets.some((a) => a.width > maxTexture2D || a.height > maxTexture2D)
  ) {
    return {
      requested,
      resolved: fallback,
      route,
      reason: 'over-device-limit',
      assets: flip3dResolutionAssets(fallback),
    };
  }
  if (input.budget && assets.reduce((sum, a) => sum + a.bytes, 0) > input.budget.totalBytes) {
    return {
      requested,
      resolved: fallback,
      route,
      reason: 'over-budget',
      assets: flip3dResolutionAssets(fallback),
    };
  }
  return { requested, resolved: requested, route, reason: '', assets };
}

// ---------------------------------------------------------------------------
// U4-3a: the wiring around the decision. The two product call
// sites (the WebGL allocation path in useGpgpuRuntime and the
// WebGPU parameter build in gpgpuSimulationPasses) decide through
// resolveFlip3dResolutionWiring, which assembles everything the
// pure function needs: the device limit of the route, the
// remaining budget (the tier budget minus every other asset that
// lives at the same time, computed BEFORE allocation — the GPU
// state registry only records assets after they exist), and the
// fail-closed rule for the extended branch: while a value the
// decision needs (the tier budget number, the device limit) is
// unavailable, the extended path does not open and the reason is
// kept separately from the decision's own reason labels.
//
// The tier budget NUMBERS are determined separately from the G2 /
// G4 measurements (the budget-framework determination fixes the
// shape with the number slots empty until then). An empty slot
// reads as null, and null keeps every >96 request on the tier
// default. The flagship number was determined by J-3
// (determination-j3-u41-budget-numbers-20261224: the WebGL-route
// sum of every asset of a 128 grid living at the same time) and
// landed with U4-3a's integration; the other tiers' slots stay
// empty until their own determinations land in this table only.
//
// U4-3a2 (2026-12-26) re-determined the flagship number to
// 1,993,220,784 = 1,857,430,192 (J-3) + 35,127,296 (standing
// assets the registry carried but the estimate missed) +
// 100,663,296 (standing assets neither carried). It equals the
// WebGL full-load estimate at 128 / texSize 1024, slack 0, so:
//  - this number and the estimate items below move TOGETHER, in
//    one change (items alone drop the full-load 128 to 64);
//  - a new standing asset registers itself and joins the
//    estimate in the unit that introduces it.
// No narrow-band amount is included: it is added once measured.
// Reservation: this is a ceiling for a static estimate, not
// evidence that a device can hold it. The largest simultaneous
// allocation measured without a context loss is 636,223,488.
const FLIP3D_TIER_BUDGET_BYTES: Partial<Record<GpuTier, number>> = { flagship: 1993220784 };

export function flip3dTierBudgetBytes(tier: GpuTier): number | null {
  return FLIP3D_TIER_BUDGET_BYTES[tier] ?? null;
}

export type Flip3dExtendedBlockedReason =
  | ''
  | 'budget-unavailable'
  | 'device-limit-unavailable';

/** One line of the pre-allocation estimate. `registered` marks
 *  the assets the GPU state accounting registry carries once
 *  they are allocated (the grid faces, the affine pair, the main
 *  pools, the WebGPU grid, the secondary pools, the standing
 *  assets of U4-3a2); the tube /
 *  trajectory ring and the ribbon are real GPU memory the
 *  registry does NOT carry today, so the budget arithmetic must
 *  count them explicitly. The reseed helper IS registered since
 *  U4-1m ('flip3d:reseed:*'), and its flag here is true: the flag
 *  was aligned to the registration after U4-3a, and the U4-3a
 *  test pin was updated to match. The totals and the
 *  guard do not read the flag. `countedByDecision`
 *  marks the grid faces the decision function itself compares
 *  against the remaining budget. */
export type Flip3dBudgetEstimateItem = {
  role: string;
  bytes: number;
  registered: boolean;
  countedByDecision: boolean;
};

export type Flip3dBudgetEstimate = {
  items: Flip3dBudgetEstimateItem[];
  totalBytes: number;
  registeredBytes: number;
  unregisteredBytes: number;
  /** Everything except the decision-counted grid faces: the
   *  amount subtracted from the tier budget to form the
   *  remaining budget the decision compares against. */
  otherBytes: number;
};

const FLIP3D_BYTES_PER_TEXEL = 16;
// The five secondary (whitewater separation) pools: 5 pools x
// 4 faces at the fixed 64x64 pool size, allocated whenever the
// 3D solver's targets exist, separation on or off.
const FLIP3D_SECONDARY_POOL_BYTES = 5 * 4 * 64 * 64 * FLIP3D_BYTES_PER_TEXEL;
// Per-particle bytes the registry does not carry: the trajectory
// tube (448 B: an 8-vertex ring cross-section at 2 x f32x4 per
// vertex plus the index share) and the trajectory ring itself
// (256 B: 16 vertices at f32x4).
const FLIP3D_TUBE_BYTES_PER_PARTICLE = 448;
const FLIP3D_TRAJECTORY_RING_BYTES_PER_PARTICLE = 256;
// The ribbon's per-particle share (an 11-vertex strip at
// f32x2). A static figure from the design survey; the ribbon
// builder sizes its buffers from the same particle count.
const FLIP3D_RIBBON_BYTES_PER_PARTICLE = 88;
// Standing assets (U4-3a2): allocated with the particle runtime
// whether or not their feature is on. The fixed-size ones restate
// their owners' sizes (AUX_TEX_SIZE 128, FLUID_SIZE 64); the
// spawn-inheritance target is counted at its default-on state.
const FLIP3D_AUX_POOL_BYTES = 4 * 128 * 128 * FLIP3D_BYTES_PER_TEXEL;
const FLIP3D_AUX_INHERIT_BYTES = 128 * 128 * FLIP3D_BYTES_PER_TEXEL;
const FLIP3D_FLUID_2D_BYTES = 2 * 64 * 64 * FLIP3D_BYTES_PER_TEXEL;
const FLIP3D_FLIP_2D_BYTES = 2 * 64 * 64 * FLIP3D_BYTES_PER_TEXEL;
// Point-draw geometry: position f32x3 + texel coordinate f32x2.
const FLIP3D_DRAW_POINTS_BYTES_PER_PARTICLE = 20;
// 3D FLIP deposit points: position f32x3.
const FLIP3D_SPLAT_POINTS_BYTES_PER_PARTICLE = 12;

/** Pre-allocation byte estimate of every asset that lives
 *  alongside the 3D FLIP grid at `resolution` (design §4-2's
 *  table, as code). Pure arithmetic over the requested
 *  resolution and the particle texture size; nothing here reads
 *  the registry, because the registry is written after
 *  allocation and the budget gate runs before it. */
export function estimateFlip3dBudgetAssets(input: {
  resolution: number;
  particleTexSize: number;
  route: Flip3dResolutionRoute;
  reseedEnabled: boolean;
  ribbonEnabled: boolean;
}): Flip3dBudgetEstimate {
  const items: Flip3dBudgetEstimateItem[] = [];
  const push = (role: string, bytes: number, registered: boolean, countedByDecision: boolean) => {
    if (bytes > 0) items.push({ role, bytes, registered, countedByDecision });
  };
  const tex = Math.max(0, Math.floor(input.particleTexSize));
  const particleTexels = tex * tex;
  const atlas = input.resolution > 0 ? pyroGridAtlasSize(input.resolution) : null;
  if (atlas) {
    for (const asset of flip3dResolutionAssets(input.resolution)) {
      push(`grid:${asset.role}`, asset.bytes, true, true);
    }
  }
  // The APIC affine pair rides on the FLIP targets' own texture
  // (3*tex wide, tex tall, two faces).
  push('affine', 2 * (3 * tex) * tex * FLIP3D_BYTES_PER_TEXEL, true, false);
  // The main particle pools (posA / posB / velA / velB / prevPos).
  push('main-pools', 5 * particleTexels * FLIP3D_BYTES_PER_TEXEL, true, false);
  push(
    'tube-trajectory',
    particleTexels * (FLIP3D_TUBE_BYTES_PER_PARTICLE + FLIP3D_TRAJECTORY_RING_BYTES_PER_PARTICLE),
    false,
    false,
  );
  if (input.reseedEnabled && atlas) {
    // The reseed helper: 13 atlas faces + 2 particle faces + the
    // 1x1 scratch set + the quarter-step reduction chain.
    let bytes = 13 * atlas.width * atlas.height * FLIP3D_BYTES_PER_TEXEL
      + 2 * particleTexels * FLIP3D_BYTES_PER_TEXEL
      + 8 * FLIP3D_BYTES_PER_TEXEL;
    let w = atlas.width;
    let h = atlas.height;
    while (w > 1 || h > 1) {
      w = Math.max(1, Math.ceil(w / 4));
      h = Math.max(1, Math.ceil(h / 4));
      bytes += w * h * FLIP3D_BYTES_PER_TEXEL;
    }
    push('reseed', bytes, true, false);
  }
  if (input.ribbonEnabled) {
    push('ribbon', particleTexels * FLIP3D_RIBBON_BYTES_PER_PARTICLE, false, false);
  }
  if (input.route === 'webgpu' && atlas) {
    // The WebGPU-side grid duplicates the WebGL faces while both
    // routes' allocations live (the duplication is counted on
    // purpose until the G4 measurement retires it): 12 storage
    // buffers + 2 textures, each one single-face sized.
    push('webgpu-grid', 14 * atlas.width * atlas.height * FLIP3D_BYTES_PER_TEXEL, true, false);
  }
  push('secondary-pools', FLIP3D_SECONDARY_POOL_BYTES, true, false);
  // Standing assets, group A (U4-3a2): in the registry already,
  // missing from this estimate until the re-determination.
  push('sort', 2 * particleTexels * FLIP3D_BYTES_PER_TEXEL, true, false);
  push('aux-pool', FLIP3D_AUX_POOL_BYTES, true, false);
  push('fluid-2d', FLIP3D_FLUID_2D_BYTES, true, false);
  push('flip-2d', FLIP3D_FLIP_2D_BYTES, true, false);
  push('aux-inherit', FLIP3D_AUX_INHERIT_BYTES, true, false);
  // Standing assets, group B (U4-3a2): registered and estimated
  // from the same change on.
  push('birth-tag', 2 * particleTexels * FLIP3D_BYTES_PER_TEXEL, true, false);
  push('init-pos', particleTexels * FLIP3D_BYTES_PER_TEXEL, true, false);
  push('spawn-order', particleTexels * FLIP3D_BYTES_PER_TEXEL, true, false);
  push('draw-points', particleTexels * FLIP3D_DRAW_POINTS_BYTES_PER_PARTICLE, true, false);
  push('flip3d-splat-points', particleTexels * FLIP3D_SPLAT_POINTS_BYTES_PER_PARTICLE, true, false);
  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
  const registeredBytes = items.filter((item) => item.registered).reduce((sum, item) => sum + item.bytes, 0);
  const gridBytes = items.filter((item) => item.countedByDecision).reduce((sum, item) => sum + item.bytes, 0);
  return {
    items,
    totalBytes,
    registeredBytes,
    unregisteredBytes: totalBytes - registeredBytes,
    otherBytes: totalBytes - gridBytes,
  };
}

export type Flip3dResolutionWiring = {
  decision: Flip3dResolutionDecision;
  /** The extended switch value actually handed to the decision
   *  (the config key AND every required value being available). */
  extendedEnabled: boolean;
  /** Why the extended path stayed closed although the config
   *  key was on; '' when the key was off or the path opened. */
  extendedBlockedReason: Flip3dExtendedBlockedReason;
  estimate: Flip3dBudgetEstimate;
  tierBudgetBytes: number | null;
  remainingBudgetBytes: number | null;
};

/** The one entry point both call sites decide through. The
 *  estimate is computed for every call (the guards always run;
 *  only a >96 request can be refused by them), at the requested
 *  resolution — the size the assets would take if the request
 *  passes. */
export function resolveFlip3dResolutionWiring(input: {
  config: Flip3dResolutionDecisionInput['config'] & {
    gpgpuFlipReseedEnabled?: boolean;
    gpgpuRibbonEnabled?: boolean;
  };
  tier: GpuTier;
  route: Flip3dResolutionRoute;
  support?: { ready: boolean; colorBufferFloat: boolean };
  /** The route's device texture limit (WebGL: the probed
   *  MAX_TEXTURE_SIZE; WebGPU: the CREATED device's
   *  limits.maxTextureDimension2D — never the adapter's).
   *  null = not measured. */
  maxTexture2D: number | null;
  particleTexSize: number;
  /** The S2 config key's value (missing key = false). */
  extendedEnabled: boolean;
}): Flip3dResolutionWiring {
  const requestedRaw = Math.max(0, Math.floor(input.config.gpgpuFlip3dResolution ?? 0));
  // The estimate sizes the assets at the resolution they would
  // be built at: the requested value for an extended candidate
  // (the size if the request passes), the legacy-resolved value
  // otherwise (auto and unknown values build at the tier rule's
  // outcome).
  const estimateResolution = requestedRaw > 96
    ? requestedRaw
    : resolveFlip3dResolution(input.tier, requestedRaw);
  const estimate = estimateFlip3dBudgetAssets({
    resolution: estimateResolution,
    particleTexSize: input.particleTexSize,
    route: input.route,
    reseedEnabled: Boolean(input.config.gpgpuFlipReseedEnabled),
    ribbonEnabled: Boolean(input.config.gpgpuRibbonEnabled),
  });
  const tierBudgetBytes = flip3dTierBudgetBytes(input.tier);
  const remainingBudgetBytes = tierBudgetBytes === null
    ? null
    : tierBudgetBytes - estimate.otherBytes;
  // The blocked reason is recorded only when the extended path
  // was actually the one being asked for: an extended candidate
  // (a >96 value with a layout) on an active 3D config. Legacy
  // and unknown requests fall back for their own reasons, which
  // the decision's reason label already carries.
  const extendedCandidate = requestedRaw > 96
    && PYRO_GRID_LAYOUTS[requestedRaw] !== undefined
    && flip3dActive(input.config);
  let extendedBlockedReason: Flip3dExtendedBlockedReason = '';
  if (input.extendedEnabled && extendedCandidate) {
    if (remainingBudgetBytes === null) extendedBlockedReason = 'budget-unavailable';
    else if (input.maxTexture2D === null) extendedBlockedReason = 'device-limit-unavailable';
  }
  const extendedEnabled = input.extendedEnabled && extendedBlockedReason === '';
  const decision = decideFlip3dResolution({
    config: input.config,
    tier: input.tier,
    route: input.route,
    support: input.support,
    deviceLimits: { maxTexture2D: input.maxTexture2D },
    extendedEnabled,
    budget: remainingBudgetBytes !== null ? { totalBytes: remainingBudgetBytes } : undefined,
  });
  return {
    decision,
    extendedEnabled,
    extendedBlockedReason,
    estimate,
    tierBudgetBytes,
    remainingBudgetBytes,
  };
}

// ---------------------------------------------------------------------------
// U4-3a: the runtime decision record. The allocation call site
// publishes each wiring outcome here; the pass runners fold the
// record's fields into Flip3dRuntimeStatus when they publish
// (the status keeps requested / resolved / allocated / route /
// reason apart, and the narrow-band cell count rides in its own
// fields — never inside the quantity-B total).
export type Flip3dNarrowBandState = 'unobserved' | 'off' | 'not-established' | 'observed';

export type Flip3dDecisionRecord = {
  requested: number;
  resolved: number;
  allocated: number;
  route: Flip3dResolutionRoute | '';
  reason: Flip3dResolutionReason | '';
  extendedBlockedReason: Flip3dExtendedBlockedReason;
  estimateTotalBytes: number;
  estimateRegisteredBytes: number;
  estimateUnregisteredBytes: number;
  narrowBandCells: number | null;
  narrowBandState: Flip3dNarrowBandState;
  contextLost: boolean | null;
};

const FLIP3D_DECISION_RECORD_INITIAL: Flip3dDecisionRecord = {
  requested: 0,
  resolved: 0,
  allocated: 0,
  route: '',
  reason: '',
  extendedBlockedReason: '',
  estimateTotalBytes: 0,
  estimateRegisteredBytes: 0,
  estimateUnregisteredBytes: 0,
  narrowBandCells: null,
  narrowBandState: 'unobserved',
  contextLost: null,
};

let flip3dDecisionRecord: Flip3dDecisionRecord = { ...FLIP3D_DECISION_RECORD_INITIAL };
const flip3dDecisionRecordListeners = new Set<() => void>();

function publishFlip3dDecisionRecord(next: Flip3dDecisionRecord): void {
  const prev = flip3dDecisionRecord;
  if (
    prev.requested === next.requested
    && prev.resolved === next.resolved
    && prev.allocated === next.allocated
    && prev.route === next.route
    && prev.reason === next.reason
    && prev.extendedBlockedReason === next.extendedBlockedReason
    && prev.estimateTotalBytes === next.estimateTotalBytes
    && prev.estimateRegisteredBytes === next.estimateRegisteredBytes
    && prev.estimateUnregisteredBytes === next.estimateUnregisteredBytes
    && prev.narrowBandCells === next.narrowBandCells
    && prev.narrowBandState === next.narrowBandState
    && prev.contextLost === next.contextLost
  ) return;
  flip3dDecisionRecord = next;
  for (const listener of [...flip3dDecisionRecordListeners]) listener();
}

export function setFlip3dDecisionRecord(
  wiring: Flip3dResolutionWiring,
  allocated: number,
): void {
  publishFlip3dDecisionRecord({
    ...flip3dDecisionRecord,
    requested: wiring.decision.requested,
    resolved: wiring.decision.resolved,
    allocated,
    route: wiring.decision.route,
    reason: wiring.decision.reason,
    extendedBlockedReason: wiring.extendedBlockedReason,
    estimateTotalBytes: wiring.estimate.totalBytes,
    estimateRegisteredBytes: wiring.estimate.registeredBytes,
    estimateUnregisteredBytes: wiring.estimate.unregisteredBytes,
  });
}

/** The narrow-band receiving side (U4-2 contract, points 5 /
 *  7 / 8): the band's own implementation reports its in-band
 *  cell count here when it exists. The count is the raw cell
 *  number with its observation state beside it; no ratio
 *  against the main grid is derived. Until a writer exists the
 *  state stays 'unobserved' and the count null. */
export function setFlip3dNarrowBandCells(
  cells: number | null,
  state: Flip3dNarrowBandState,
): void {
  publishFlip3dDecisionRecord({
    ...flip3dDecisionRecord,
    narrowBandCells: cells,
    narrowBandState: state,
  });
}

/** GPU loss is recorded in its own field: registrations and
 *  stepped frames are not evidence of no-loss, so nothing
 *  derives this value; only an explicit observation sets it. */
export function setFlip3dContextLost(lost: boolean): void {
  publishFlip3dDecisionRecord({ ...flip3dDecisionRecord, contextLost: lost });
}

export function getFlip3dDecisionRecord(): Flip3dDecisionRecord {
  return flip3dDecisionRecord;
}

export function subscribeFlip3dDecisionRecord(listener: () => void): () => void {
  flip3dDecisionRecordListeners.add(listener);
  return () => {
    flip3dDecisionRecordListeners.delete(listener);
  };
}

export function useFlip3dDecisionRecord(): Flip3dDecisionRecord {
  return useSyncExternalStore(
    subscribeFlip3dDecisionRecord,
    getFlip3dDecisionRecord,
    getFlip3dDecisionRecord,
  );
}

/** The decision-derived fields of Flip3dRuntimeStatus, in the
 *  shape both pass runners publish. U4-1m: a runner names its
 *  route, and the four quantity-B values, the route and the
 *  reasons then come from that route's own record
 *  (lib/flip3dQuantityB.ts); the decision record is published by
 *  the WebGL call site only, so on the WebGPU route it would
 *  describe the grid that is not stepping. The estimate and
 *  narrow-band fields stay on the decision record. Without a
 *  route the fields mirror the decision record. */
export function flip3dDecisionStatusFields(route?: Flip3dResolutionRoute): Pick<
  Flip3dRuntimeStatus,
  | 'requested'
  | 'resolved'
  | 'allocated'
  | 'stepped'
  | 'route'
  | 'reason'
  | 'extendedBlockedReason'
  | 'estimateTotalBytes'
  | 'estimateRegisteredBytes'
  | 'estimateUnregisteredBytes'
  | 'narrowBandCells'
  | 'narrowBandState'
  | 'contextLost'
> {
  const record = flip3dDecisionRecord;
  const own = route ? getFlip3dQuantityB(route) : null;
  return {
    requested: own ? own.requested : record.requested,
    resolved: own ? own.resolved : record.resolved,
    allocated: own ? own.allocated : record.allocated,
    stepped: own ? own.stepped : 0,
    route: own ? own.route : record.route,
    reason: own ? own.reason : record.reason,
    extendedBlockedReason: own ? own.extendedBlockedReason : record.extendedBlockedReason,
    estimateTotalBytes: record.estimateTotalBytes,
    estimateRegisteredBytes: record.estimateRegisteredBytes,
    estimateUnregisteredBytes: record.estimateUnregisteredBytes,
    narrowBandCells: record.narrowBandCells,
    narrowBandState: record.narrowBandState,
    contextLost: record.contextLost,
  };
}

/** Mode resolution: anything but the literal '3d' is the legacy
 *  2D layer (the identity guarantee lives here — a missing or
 *  corrupt key can never allocate the 3D solver). */
export function flip3dMode(config: { gpgpuFlipMode?: string }): '2d' | '3d' {
  return config.gpgpuFlipMode === '3d' ? '3d' : '2d';
}

export function flip3dActive(config: {
  gpgpuFlipMode?: string;
  gpgpuFlipEnabled?: boolean;
  gpgpuFluidEnabled?: boolean;
}): boolean {
  return flip3dMode(config) === '3d'
    && Boolean(config.gpgpuFlipEnabled)
    && Boolean(config.gpgpuFluidEnabled);
}

/** Grid domain: the cube centred on the origin whose half
 *  extent matches the 2D field's planar extent (bounce radius
 *  times fluid scale), so x/z line up with the legacy field and
 *  y gets the same extent. */
export function flip3dHalfExtent(config: {
  gpgpuBounceRadius: number;
  gpgpuFluidScale: number;
}): number {
  return Math.max(1e-3, (config.gpgpuBounceRadius || 0) * (config.gpgpuFluidScale || 0));
}

/** Viscosity Jacobi iterations (fixed at 4 in v1 — see the
 *  design: viscosity needs damping of the low modes, not the
 *  pressure solve's exactness; a key would widen the verified
 *  surface for no measured gain). */
export const FLIP3D_VISCOSITY_ITERATIONS = 4;

/** Full-screen pass count of one 3D step (clears and the P2G
 *  point draws are not counted, the FLIP accounting convention):
 *  composite 1 + phi build 1 + phi advect 1 + viscosity Jacobi
 *  (0 or 4) + curvature/tension (0 or 2) + vorticity (0 or 2) +
 *  pressure Jacobi N + subtract 1. */
export function flip3dPassCount(args: {
  pressureIterations: number;
  viscosity?: number;
  surfaceTension?: number;
  vorticity?: boolean;
  oceanGuide?: boolean;
}): number {
  return 3
    + Math.max(0, Math.floor(args.pressureIterations))
    + 1
    + ((args.viscosity ?? 0) > 0 ? FLIP3D_VISCOSITY_ITERATIONS : 0)
    + ((args.surfaceTension ?? 0) > 0 ? 2 : 0)
    + (args.vorticity ? 2 : 0)
    + (args.oceanGuide ? 1 : 0);
}

// ── CPU mirrors (the unit tests pin the shipped arithmetic) ──

export function flip3dIndex(n: number, x: number, y: number, z: number): number {
  return (z * n + y) * n + x;
}

const clampCell = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));

/** Occupancy chi from raw P2G weights: coverage against the
 *  uniform-pool average weight, then the 3x3x3 box blur the phi
 *  build pass applies (the blur is load-bearing — curvature on
 *  the unblurred occupancy is noise). Mirrors FLIP3D_PHI_FRAG,
 *  which folds the normalisation and the blur into one pass. */
export function flip3dChiFromWeights(weights: Float32Array, n: number, avgWeight: number): Float32Array {
  const total = n * n * n;
  const raw = new Float32Array(total);
  const avg = Math.max(avgWeight, 1e-4);
  for (let i = 0; i < total; i++) raw[i] = Math.min(1, Math.max(0, weights[i] / avg));
  const chi = new Float32Array(total);
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let sum = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              sum += raw[flip3dIndex(n, clampCell(x + dx, n), clampCell(y + dy, n), clampCell(z + dz, n))];
            }
          }
        }
        chi[flip3dIndex(n, x, y, z)] = sum / 27;
      }
    }
  }
  return chi;
}

/** Pseudo level set from occupancy: phi = (0.5 - chi) * 2h,
 *  h = 1 cell. Negative inside the liquid, zero at chi = 0.5. */
export function flip3dPhiFromChi(chi: Float32Array): Float32Array {
  const phi = new Float32Array(chi.length);
  for (let i = 0; i < chi.length; i++) phi[i] = (0.5 - chi[i]) * 2;
  return phi;
}

/** The span between a cell's edge-clamped taps along one
 *  axis: 2 in the interior, 1 at an edge, 0 for a degenerate
 *  single-cell axis. Gradient differences divide by this
 *  span (MED-09C, review S1 B-4 family) instead of a
 *  uniform 2, which halved boundary gradients per-axis and
 *  tilted the normalized direction. */
const clampedTapSpan = (c: number, n: number) => Math.min(c + 1, n - 1) - Math.max(c - 1, 0);

/** Surface normal from phi's gradient (central differences,
 *  edge-clamped taps). Zero vector where the gradient vanishes. */
export function flip3dNormal(
  phi: Float32Array, n: number, x: number, y: number, z: number,
): { x: number; y: number; z: number } {
  const spanX = clampedTapSpan(x, n) > 0 ? clampedTapSpan(x, n) : 1;
  const spanY = clampedTapSpan(y, n) > 0 ? clampedTapSpan(y, n) : 1;
  const spanZ = clampedTapSpan(z, n) > 0 ? clampedTapSpan(z, n) : 1;
  const gx = (phi[flip3dIndex(n, clampCell(x + 1, n), y, z)] - phi[flip3dIndex(n, clampCell(x - 1, n), y, z)]) / spanX;
  const gy = (phi[flip3dIndex(n, x, clampCell(y + 1, n), z)] - phi[flip3dIndex(n, x, clampCell(y - 1, n), z)]) / spanY;
  const gz = (phi[flip3dIndex(n, x, y, clampCell(z + 1, n))] - phi[flip3dIndex(n, x, y, clampCell(z - 1, n))]) / spanZ;
  const len = Math.hypot(gx, gy, gz);
  if (len < 1e-9) return { x: 0, y: 0, z: 0 };
  return { x: gx / len, y: gy / len, z: gz / len };
}

/** Mean curvature kappa = div(normal). Sign convention: phi
 *  grows toward the air, so a convex liquid drop (sphere) has
 *  normals diverging outward and kappa > 0; a flat surface has
 *  kappa ~ 0; a concave pocket flips the sign. The CSF force
 *  f = sigma * kappa * grad(chi) then pulls a drop's surface
 *  cells inward (grad chi points into the liquid, opposite the
 *  outward normal) — the tests pin this sign chain. */
export function flip3dCurvatureAt(
  phi: Float32Array, n: number, x: number, y: number, z: number,
): number {
  const nxp = flip3dNormal(phi, n, clampCell(x + 1, n), y, z).x;
  const nxm = flip3dNormal(phi, n, clampCell(x - 1, n), y, z).x;
  const nyp = flip3dNormal(phi, n, x, clampCell(y + 1, n), z).y;
  const nym = flip3dNormal(phi, n, x, clampCell(y - 1, n), z).y;
  const nzp = flip3dNormal(phi, n, x, y, clampCell(z + 1, n)).z;
  const nzm = flip3dNormal(phi, n, x, y, clampCell(z - 1, n)).z;
  // Each axis divides by the span between its clamped taps
  // (2 interior, 1 at an edge) instead of a uniform 2, which
  // halved the boundary divergence (MED-09D, review S1 B-4
  // family; the span is written inline here so this unit
  // stays independent of the normal's own helper).
  const spanX = Math.min(x + 1, n - 1) - Math.max(x - 1, 0);
  const spanY = Math.min(y + 1, n - 1) - Math.max(y - 1, 0);
  const spanZ = Math.min(z + 1, n - 1) - Math.max(z - 1, 0);
  return (nxp - nxm) / (spanX > 0 ? spanX : 1)
    + (nyp - nym) / (spanY > 0 ? spanY : 1)
    + (nzp - nzm) / (spanZ > 0 ? spanZ : 1);
}

function flip3dDivergenceAt(vel: Float32Array, n: number, x: number, y: number, z: number): number {
  const c = flip3dIndex(n, x, y, z) * 3;
  const lx = flip3dIndex(n, clampCell(x - 1, n), y, z) * 3;
  const ly = flip3dIndex(n, x, clampCell(y - 1, n), z) * 3;
  const lz = flip3dIndex(n, x, y, clampCell(z - 1, n)) * 3;
  return (vel[c] - vel[lx]) + (vel[c + 1] - vel[ly + 1]) + (vel[c + 2] - vel[lz + 2]);
}

export function flip3dMaxDivergence(vel: Float32Array, chi: Float32Array, n: number): number {
  let max = 0;
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (chi[flip3dIndex(n, x, y, z)] < 0.5) continue;
        max = Math.max(max, Math.abs(flip3dDivergenceAt(vel, n, x, y, z)));
      }
    }
  }
  return max;
}

const DIRS = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
] as const;

/** Pressure projection mirror (FLIP3D_JACOBI_FRAG +
 *  FLIP3D_SUBTRACT_FRAG): Jacobi from zero pressure, the
 *  divergence recomputed from the fixed input velocity every
 *  iteration (the FLIP convention — no divergence texture).
 *  Air cells keep pressure 0 and their velocity verbatim. */
export function flip3dPressureProject(
  velIn: Float32Array, chi: Float32Array, n: number, iterations: number,
): { vel: Float32Array; pressure: Float32Array } {
  const total = n * n * n;
  const liquid = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= n || y >= n || z >= n) return false;
    return chi[flip3dIndex(n, x, y, z)] >= 0.5;
  };
  let presIn = new Float32Array(total);
  let presOut = new Float32Array(total);
  for (let it = 0; it < Math.max(0, Math.floor(iterations)); it++) {
    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const idx = flip3dIndex(n, x, y, z);
          if (!liquid(x, y, z)) { presOut[idx] = 0; continue; }
          // Free-surface BC, solver-consistent form: an air
          // neighbour contributes pressure 0 to the sum but
          // still counts in the diagonal (denominator) — the
          // standard MAC-style treatment. (Excluding air from
          // the denominator as well would leave a residual
          // divergence of airCount * p at surface cells,
          // because the gradient step reads air pressure as 0;
          // the design note's "exclude from the denominator"
          // is therefore realised as "exclude from the sum".
          // Domain-exterior neighbours are excluded from both:
          // the gradient there is zero by the clamped fetch.)
          let sum = 0;
          let count = 0;
          for (const [dx, dy, dz] of DIRS) {
            const nx = x + dx; const ny = y + dy; const nz = z + dz;
            if (nx < 0 || ny < 0 || nz < 0 || nx >= n || ny >= n || nz >= n) continue;
            count += 1;
            if (liquid(nx, ny, nz)) sum += presIn[flip3dIndex(n, nx, ny, nz)];
          }
          presOut[idx] = count > 0
            ? (sum - flip3dDivergenceAt(velIn, n, x, y, z)) / count
            : 0;
        }
      }
    }
    const swap = presIn; presIn = presOut; presOut = swap;
  }
  const vel = new Float32Array(velIn);
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (!liquid(x, y, z)) continue;
        const idx = flip3dIndex(n, x, y, z);
        const pC = presIn[idx];
        for (let axis = 0; axis < 3; axis++) {
          const [dx, dy, dz] = DIRS[axis * 2];
          const nx = x + dx; const ny = y + dy; const nz = z + dz;
          const outside = nx < 0 || ny < 0 || nz < 0 || nx >= n || ny >= n || nz >= n;
          // Liquid neighbour: its pressure. In-domain air:
          // 0 (atmospheric). Domain exterior: pC itself (zero
          // normal gradient — the GLSL clamped fetch reads the
          // boundary cell's own pressure the same way).
          const pNext = outside
            ? pC
            : liquid(nx, ny, nz)
              ? presIn[flip3dIndex(n, nx, ny, nz)]
              : 0;
          vel[idx * 3 + axis] -= pNext - pC;
        }
      }
    }
  }
  return { vel, pressure: presIn };
}

/** Viscosity mirror (FLIP3D_VISCOSITY_FRAG): implicit
 *  Helmholtz (I - alpha * lap) u = u* by Jacobi, alpha =
 *  nu * dt / h^2 with h = 1 cell. Non-liquid neighbours (and
 *  the domain exterior) are replaced by the centre value —
 *  zero-gradient at the free surface — which makes the solve
 *  conserve the liquid's total momentum exactly. alpha = 0 is
 *  the identity. Air cells keep their velocity verbatim. */
export function flip3dViscositySolve(
  velIn: Float32Array, chi: Float32Array, n: number, alpha: number, iterations: number,
): Float32Array {
  const cur = new Float32Array(velIn);
  if (!(alpha > 0)) return cur;
  const next = new Float32Array(velIn);
  const iters = Math.max(0, Math.floor(iterations));
  for (let it = 0; it < iters; it++) {
    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const idx = flip3dIndex(n, x, y, z);
          if (chi[idx] < 0.5) { for (let a = 0; a < 3; a++) next[idx * 3 + a] = cur[idx * 3 + a]; continue; }
          for (let a = 0; a < 3; a++) {
            let sum = 0;
            for (const [dx, dy, dz] of DIRS) {
              const nx = x + dx, ny = y + dy, nz = z + dz;
              const inside = nx >= 0 && ny >= 0 && nz >= 0 && nx < n && ny < n && nz < n;
              const nb = inside && chi[flip3dIndex(n, nx, ny, nz)] >= 0.5
                ? cur[flip3dIndex(n, nx, ny, nz) * 3 + a]
                : cur[idx * 3 + a];
              sum += nb;
            }
            next[idx * 3 + a] = (velIn[idx * 3 + a] + alpha * sum) / (1 + 6 * alpha);
          }
        }
      }
    }
    cur.set(next);
  }
  return cur;
}

// ── Transfer grammar (Layer 1 WP6 B1): PIC / FLIP / APIC ──
//
// The shipped solver's transfer family is the PIC/FLIP blend
// the velocity tail performs (components/
// gpgpuShaderSimulationVelocityMainTail.ts, the FLIP 3D
// coupling block): picVel = the gathered grid velocity,
// flipVel = the particle velocity plus the gathered grid
// change, target = mix(picVel, flipVel, gpgpuFlipBlend) and
// vel = mix(vel, target, gpgpuFlipTransfer). The scheme
// declaration below names which member of that family a
// transfer uses — 'pic' pins the blend to 0, 'flip' is the
// blend family itself (the shipped behaviour), 'apic' adds
// the affine velocity matrix the PIC/FLIP pair discards.
// This is a grammar surface only: no key is registered here
// and no pass reads the scheme yet; the resolver is written
// so a future key can carry the value verbatim (the legacy
// numeric gpgpuFlipTransfer is a strength, not a scheme, and
// resolves to the shipped 'flip' family).

export type Flip3dTransferScheme = 'pic' | 'flip' | 'apic';

export const FLIP3D_TRANSFER_SCHEMES: readonly Flip3dTransferScheme[] = ['pic', 'flip', 'apic'];

/** Scheme resolution: only the literal scheme names select a
 *  scheme; anything else (missing, garbage, the legacy numeric
 *  strength) resolves to 'flip', the family that contains the
 *  shipped behaviour — the same defensive shape as flip3dMode. */
export function resolveFlip3dTransferScheme(value: unknown): Flip3dTransferScheme {
  if (value === 'pic' || value === 'flip' || value === 'apic') return value;
  return 'flip';
}

/** The transfer scheme a config selects (F2-APIC-CONSUMPTION):
 *  the defensive read of the gpgpuFlip3dScheme key, in the
 *  flip3dMode shape — a missing or corrupt key resolves to
 *  'flip', the shipped family, so an old preset can never
 *  allocate the APIC state by accident. */
export function flip3dScheme(config: { gpgpuFlip3dScheme?: string }): Flip3dTransferScheme {
  return resolveFlip3dTransferScheme(config.gpgpuFlip3dScheme);
}

/** The blend the velocity tail's couple block must run for
 *  a config: the key's blend verbatim under 'flip' (the
 *  shipped arithmetic), and 0 under 'pic' and 'apic' — for
 *  both, the twin's G2P target is picVel itself (under APIC
 *  the affine matrix, not the blend, carries what PIC would
 *  lose), and mix(picVel, flipVel, 0) is picVel. */
export function flip3dCoupleBlend(config: {
  gpgpuFlip3dScheme?: string;
  gpgpuFlipBlend?: number;
}): number {
  if (flip3dScheme(config) !== 'flip') return 0;
  return typeof config.gpgpuFlipBlend === 'number' ? config.gpgpuFlipBlend : 0.95;
}

/** Particle state for the transfer mirrors. Positions are in
 *  grid coordinates — the splat's g space, where cell centres
 *  sit at integer coordinates and the domain spans
 *  [-0.5, n - 0.5] per axis. vel is interleaved xyz per
 *  particle; affine is the APIC velocity-gradient matrix,
 *  9 per particle, row-major (read only by the 'apic'
 *  scheme; the PIC/FLIP pair neither reads nor produces it). */
export type Flip3dParticles = {
  pos: Float32Array;
  vel: Float32Array;
  affine: Float32Array;
};

type Flip3dStencilNode = { cell: number; w: number; dx: number; dy: number; dz: number };

/** The trilinear stencil of FLIP3D_SPLAT_VERT: base =
 *  floor(g), the 8 kernel cells base + {0,1}^3, axis weights
 *  mix(1 - frac, frac, offset). Out-of-domain cells are
 *  dropped exactly as the vertex shader clips them, and
 *  zero-weight nodes contribute nothing, so both are omitted.
 *  The same stencil serves P2G and G2P (adjoint transfers —
 *  the pairing APIC's conservation properties rest on). */
function flip3dStencil(particles: Flip3dParticles, p: number, n: number): Flip3dStencilNode[] {
  const gx = particles.pos[p * 3];
  const gy = particles.pos[p * 3 + 1];
  const gz = particles.pos[p * 3 + 2];
  const bx = Math.floor(gx);
  const by = Math.floor(gy);
  const bz = Math.floor(gz);
  const fx = gx - bx;
  const fy = gy - by;
  const fz = gz - bz;
  const nodes: Flip3dStencilNode[] = [];
  for (let oz = 0; oz <= 1; oz++) {
    for (let oy = 0; oy <= 1; oy++) {
      for (let ox = 0; ox <= 1; ox++) {
        const cx = bx + ox;
        const cy = by + oy;
        const cz = bz + oz;
        if (cx < 0 || cy < 0 || cz < 0 || cx >= n || cy >= n || cz >= n) continue;
        const w = (ox ? fx : 1 - fx) * (oy ? fy : 1 - fy) * (oz ? fz : 1 - fz);
        if (w <= 0) continue;
        nodes.push({ cell: flip3dIndex(n, cx, cy, cz), w, dx: cx - gx, dy: cy - gy, dz: cz - gz });
      }
    }
  }
  return nodes;
}

/** P2G mirror (FLIP3D_SPLAT_VERT): momentum and weight
 *  deposits over the trilinear stencil. PIC and FLIP deposit
 *  the particle velocity itself; APIC deposits the affine
 *  reconstruction v + C * (x_node - x_p), which is what lets
 *  the grid see sub-cell rotational structure. */
export function flip3dP2GTransfer(
  particles: Flip3dParticles, n: number, scheme: Flip3dTransferScheme,
): { momentum: Float32Array; weights: Float32Array } {
  const total = n * n * n;
  const momentum = new Float32Array(total * 3);
  const weights = new Float32Array(total);
  const count = Math.floor(particles.pos.length / 3);
  for (let p = 0; p < count; p++) {
    const vx = particles.vel[p * 3];
    const vy = particles.vel[p * 3 + 1];
    const vz = particles.vel[p * 3 + 2];
    const a = p * 9;
    for (const node of flip3dStencil(particles, p, n)) {
      let dvx = vx;
      let dvy = vy;
      let dvz = vz;
      if (scheme === 'apic') {
        const af = particles.affine;
        dvx += af[a] * node.dx + af[a + 1] * node.dy + af[a + 2] * node.dz;
        dvy += af[a + 3] * node.dx + af[a + 4] * node.dy + af[a + 5] * node.dz;
        dvz += af[a + 6] * node.dx + af[a + 7] * node.dy + af[a + 8] * node.dz;
      }
      momentum[node.cell * 3] += dvx * node.w;
      momentum[node.cell * 3 + 1] += dvy * node.w;
      momentum[node.cell * 3 + 2] += dvz * node.w;
      weights[node.cell] += node.w;
    }
  }
  return { momentum, weights };
}

/** Composite mirror (FLIP3D_COMPOSITE_FRAG): grid velocity =
 *  momentum / weight where particles deposited, 0 (air)
 *  where the weight is at or below the shader's 1e-6 floor. */
export function flip3dGridVelocityFromTransfer(
  momentum: Float32Array, weights: Float32Array,
): Float32Array {
  const vel = new Float32Array(momentum.length);
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i];
    if (w > 1e-6) {
      vel[i * 3] = momentum[i * 3] / w;
      vel[i * 3 + 1] = momentum[i * 3 + 1] / w;
      vel[i * 3 + 2] = momentum[i * 3 + 2] / w;
    }
  }
  return vel;
}

/** APIC affine update: C = B * D^-1 with B = sum_i w_i v_i
 *  (x_i - x_p)^T and D = sum_i w_i (x_i - x_p)(x_i - x_p)^T
 *  over the stencil (Jiang et al. 2015, in the general-kernel
 *  form — D is evaluated from the actual trilinear weights,
 *  not the quadratic-B-spline constant). For an affine grid
 *  field this reproduces its gradient exactly. A (near-)
 *  singular D — a particle sitting exactly on a node, where
 *  the stencil collapses to one point — yields the zero
 *  matrix: no sub-cell structure is observable there. */
function flip3dApicAffine(
  gridVel: Float32Array, nodes: Flip3dStencilNode[],
): Float32Array {
  const B = new Float64Array(9);
  const D = new Float64Array(9);
  for (const node of nodes) {
    const vx = gridVel[node.cell * 3];
    const vy = gridVel[node.cell * 3 + 1];
    const vz = gridVel[node.cell * 3 + 2];
    const d = [node.dx, node.dy, node.dz];
    const v = [vx, vy, vz];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        B[r * 3 + c] += node.w * v[r] * d[c];
        D[r * 3 + c] += node.w * d[r] * d[c];
      }
    }
  }
  const out = new Float32Array(9);
  const [a, b, c] = [D[0], D[1], D[2]];
  const [d, e, f] = [D[3], D[4], D[5]];
  const [g, h, i] = [D[6], D[7], D[8]];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return out;
  // Inverse via the adjugate (D is symmetric, so the
  // cofactor matrix is its own transpose's adjugate either
  // way — the full form is written out for clarity).
  const inv = [
    (e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
  for (let r = 0; r < 3; r++) {
    for (let col = 0; col < 3; col++) {
      out[r * 3 + col] = B[r * 3] * inv[col]
        + B[r * 3 + 1] * inv[3 + col]
        + B[r * 3 + 2] * inv[6 + col];
    }
  }
  return out;
}

/** G2P mirror (the velocity tail's FLIP 3D coupling block,
 *  in grid units — the world scale and domain fade are
 *  presentation concerns of the tail, not of the transfer):
 *  picVel = sum_i w_i vNew_i; flipVel = v_p + sum_i w_i
 *  (vNew_i - vBase_i); target = picVel for 'pic', the
 *  blend mix for 'flip', picVel for 'apic' (the affine
 *  matrix, not the blend, carries what PIC would lose);
 *  vel' = mix(v_p, target, strength) — the gpgpuFlipBlend /
 *  gpgpuFlipTransfer arithmetic verbatim, both inputs on
 *  their keys' [0, 1] contract. The 'apic' scheme also
 *  returns the updated affine matrices (from the NEW grid
 *  velocity); the other schemes return zero affines. A
 *  particle whose stencil has no in-domain node is left
 *  untouched (the tail's domain fade made the same choice). */
export function flip3dG2PTransfer(
  gridVel: Float32Array, gridBaseVel: Float32Array,
  particles: Flip3dParticles, n: number,
  scheme: Flip3dTransferScheme, blend: number, strength: number,
): { vel: Float32Array; affine: Float32Array } {
  const count = Math.floor(particles.pos.length / 3);
  const vel = new Float32Array(particles.vel);
  const affine = new Float32Array(count * 9);
  for (let p = 0; p < count; p++) {
    const nodes = flip3dStencil(particles, p, n);
    if (nodes.length === 0) {
      if (scheme === 'apic') affine.set(particles.affine.subarray(p * 9, p * 9 + 9), p * 9);
      continue;
    }
    let picX = 0;
    let picY = 0;
    let picZ = 0;
    let dX = 0;
    let dY = 0;
    let dZ = 0;
    for (const node of nodes) {
      const nvx = gridVel[node.cell * 3];
      const nvy = gridVel[node.cell * 3 + 1];
      const nvz = gridVel[node.cell * 3 + 2];
      picX += node.w * nvx;
      picY += node.w * nvy;
      picZ += node.w * nvz;
      dX += node.w * (nvx - gridBaseVel[node.cell * 3]);
      dY += node.w * (nvy - gridBaseVel[node.cell * 3 + 1]);
      dZ += node.w * (nvz - gridBaseVel[node.cell * 3 + 2]);
    }
    const vx = particles.vel[p * 3];
    const vy = particles.vel[p * 3 + 1];
    const vz = particles.vel[p * 3 + 2];
    let tx = picX;
    let ty = picY;
    let tz = picZ;
    if (scheme === 'flip') {
      tx = picX + blend * ((vx + dX) - picX);
      ty = picY + blend * ((vy + dY) - picY);
      tz = picZ + blend * ((vz + dZ) - picZ);
    }
    vel[p * 3] = vx + (tx - vx) * strength;
    vel[p * 3 + 1] = vy + (ty - vy) * strength;
    vel[p * 3 + 2] = vz + (tz - vz) * strength;
    if (scheme === 'apic') {
      affine.set(flip3dApicAffine(gridVel, nodes), p * 9);
    }
  }
  return { vel, affine };
}

// ── Collision grammar (Layer 1 WP6 B1, F11): the solver's
// boundary-condition declaration ──
//
// The 3D solver today has no explicit solid boundary: the
// grid solves treat the domain exterior and non-liquid
// neighbours with zero-gradient (clamped-fetch) replacements,
// which is a free-slip-flavoured implicit condition. This
// grammar names the condition so a solver surface can declare
// it — and so the choice FLIP solvers actually offer (free
// slip, no slip, or viscous slip between them) exists as an
// authoring form with a CPU twin. Grammar surface only: no
// key is registered and no pass consumes the spec yet.

export type Flip3dBoundaryCondition = 'free-slip' | 'no-slip' | 'viscous-slip';

export const FLIP3D_BOUNDARY_CONDITIONS: readonly Flip3dBoundaryCondition[] = [
  'free-slip', 'no-slip', 'viscous-slip',
];

/** A collision declaration: the boundary condition plus, for
 *  'viscous-slip', the tangential friction coefficient in
 *  [0, 1] — 0 makes viscous slip coincide with free slip,
 *  1 with no slip, so the three conditions form one family. */
export type Flip3dCollisionSpec = {
  boundary: Flip3dBoundaryCondition;
  slipFriction: number;
};

export const FLIP3D_DEFAULT_COLLISION_SPEC: Flip3dCollisionSpec = {
  boundary: 'free-slip',
  slipFriction: 0,
};

/** Tolerant resolution of an authored collision declaration:
 *  a bare boundary name, or an object with boundary /
 *  slipFriction fields. Unknown names fall back to
 *  'free-slip' (the solver's implicit condition), a missing
 *  or non-finite friction to 0, and the friction is clamped
 *  to [0, 1]. Anything else resolves to the default spec. */
export function resolveFlip3dCollisionSpec(value: unknown): Flip3dCollisionSpec {
  let boundary: Flip3dBoundaryCondition = FLIP3D_DEFAULT_COLLISION_SPEC.boundary;
  let slipFriction = 0;
  const readBoundary = (v: unknown) => {
    if (v === 'free-slip' || v === 'no-slip' || v === 'viscous-slip') boundary = v;
  };
  if (typeof value === 'string') {
    readBoundary(value);
  } else if (value !== null && typeof value === 'object') {
    const obj = value as { boundary?: unknown; slipFriction?: unknown };
    readBoundary(obj.boundary);
    if (typeof obj.slipFriction === 'number' && Number.isFinite(obj.slipFriction)) {
      slipFriction = Math.max(0, Math.min(1, obj.slipFriction));
    }
  }
  return { boundary, slipFriction };
}

/** Collision twin: the velocity after meeting a solid whose
 *  outward normal (pointing into the fluid) is `normal`
 *  (need not be unit; a zero normal means no surface and the
 *  velocity passes verbatim). A separating velocity
 *  (v . n >= 0) is untouched under every condition. A
 *  penetrating one loses its normal component; the
 *  tangential remainder is kept whole by free slip, removed
 *  by no slip, and scaled by (1 - slipFriction) under
 *  viscous slip. */
export interface Flip3dBoundaryConfigLike {
  gpgpuFlipBoundary?: string;
  gpgpuFlipSlipFriction?: number;
}

/** The domain boundary spec a config declares (FLIP-BOUNDARY),
 *  resolved through the same normaliser the grammar uses, so
 *  an unknown mode falls back to 'free-slip' and the friction
 *  is clamped to [0, 1]. */
export function flip3dBoundarySpecFromConfig(
  config: Flip3dBoundaryConfigLike,
): Flip3dCollisionSpec {
  return resolveFlip3dCollisionSpec({
    boundary: config.gpgpuFlipBoundary as Flip3dBoundaryCondition | undefined,
    slipFriction: config.gpgpuFlipSlipFriction,
  });
}

/** Whether the boundary enforcement runs at all. At the
 *  default ('free-slip') it does not — the projected grid
 *  velocity is the stock solve's, unchanged. */
export function flip3dBoundaryEnforced(config: Flip3dBoundaryConfigLike): boolean {
  return flip3dBoundarySpecFromConfig(config).boundary !== 'free-slip';
}

/** Shader mode code for the enforcement (0 = off / free-slip,
 *  1 = no-slip, 2 = viscous-slip). */
export function flip3dBoundaryModeCode(spec: Flip3dCollisionSpec): number {
  return spec.boundary === 'no-slip' ? 1 : spec.boundary === 'viscous-slip' ? 2 : 0;
}

/**
 * CPU twin of the boundary enforcement the projection's
 * gradient subtraction applies (FLIP-BOUNDARY): for a
 * cell-centred grid velocity at `cell` in an n^3 domain, each
 * touched domain face contributes one application of
 * flip3dCollideVelocity with that face's inward normal (the
 * six faces; corners and edges apply their faces in x, y, z
 * order). Interior cells are returned unchanged, and a
 * 'free-slip' spec returns every cell unchanged — the
 * enforcement exists only for the other two conditions.
 */
export function flip3dBoundaryEnforceVelocity(
  velocity: { x: number; y: number; z: number },
  cell: { x: number; y: number; z: number },
  gridN: number,
  spec: Flip3dCollisionSpec,
): { x: number; y: number; z: number } {
  if (spec.boundary === 'free-slip' || !(gridN >= 1)) return { ...velocity };
  let v: { x: number; y: number; z: number } = { ...velocity };
  if (cell.x <= 0) v = flip3dCollideVelocity(v, { x: 1, y: 0, z: 0 }, spec);
  if (cell.x >= gridN - 1) v = flip3dCollideVelocity(v, { x: -1, y: 0, z: 0 }, spec);
  if (cell.y <= 0) v = flip3dCollideVelocity(v, { x: 0, y: 1, z: 0 }, spec);
  if (cell.y >= gridN - 1) v = flip3dCollideVelocity(v, { x: 0, y: -1, z: 0 }, spec);
  if (cell.z <= 0) v = flip3dCollideVelocity(v, { x: 0, y: 0, z: 1 }, spec);
  if (cell.z >= gridN - 1) v = flip3dCollideVelocity(v, { x: 0, y: 0, z: -1 }, spec);
  return v;
}

export function flip3dCollideVelocity(
  vel: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
  spec: Flip3dCollisionSpec,
): { x: number; y: number; z: number } {
  const len = Math.hypot(normal.x, normal.y, normal.z);
  if (len < 1e-9) return { x: vel.x, y: vel.y, z: vel.z };
  const nx = normal.x / len;
  const ny = normal.y / len;
  const nz = normal.z / len;
  const vn = vel.x * nx + vel.y * ny + vel.z * nz;
  if (vn >= 0) return { x: vel.x, y: vel.y, z: vel.z };
  const tx = vel.x - vn * nx;
  const ty = vel.y - vn * ny;
  const tz = vel.z - vn * nz;
  if (spec.boundary === 'no-slip') return { x: 0, y: 0, z: 0 };
  if (spec.boundary === 'viscous-slip') {
    const keep = 1 - Math.max(0, Math.min(1, spec.slipFriction));
    return { x: tx * keep, y: ty * keep, z: tz * keep };
  }
  return { x: tx, y: ty, z: tz };
}

// ── Surface-tension authoring surface (WP6 B1): the sigma
// resolution and the CSF force twin ──

/** Sigma resolution — verbatim the pass runner's rule
 *  (components/gpgpuFlip3dPasses.ts): the authored key
 *  gpgpuFlipSurfaceTension, floored at 0, IS the uSigma the
 *  tension pass receives; there is no second scaling. */
export function flip3dSurfaceTensionSigma(config: {
  gpgpuFlipSurfaceTension?: number;
}): number {
  return Math.max(0, config.gpgpuFlipSurfaceTension || 0);
}

/** CSF force twin (FLIP3D_TENSION_FRAG): the velocity delta
 *  dt * sigma * kappa * grad(chi) at one cell, with kappa
 *  from flip3dCurvatureAt and grad(chi) the central
 *  difference of chi — the pass's exact inputs (phi and chi
 *  are the phi target's r/g channels). Outside the surface
 *  band (|phi| > 2) or where chi <= 0.001 the pass adds
 *  nothing and the twin returns zero. sigma is the resolved
 *  key value (see flip3dSurfaceTensionSigma). */
export function flip3dSurfaceTensionDelta(
  phi: Float32Array, chi: Float32Array, n: number,
  x: number, y: number, z: number,
  sigma: number, dt: number,
): { x: number; y: number; z: number } {
  const idx = flip3dIndex(n, x, y, z);
  if (Math.abs(phi[idx]) > 2 || chi[idx] <= 0.001) return { x: 0, y: 0, z: 0 };
  // grad(chi) divides by the clamped tap span per axis,
  // like the curvature above (MED-09D).
  const gSpanX = Math.min(x + 1, n - 1) - Math.max(x - 1, 0);
  const gSpanY = Math.min(y + 1, n - 1) - Math.max(y - 1, 0);
  const gSpanZ = Math.min(z + 1, n - 1) - Math.max(z - 1, 0);
  const gx = (chi[flip3dIndex(n, clampCell(x + 1, n), y, z)] - chi[flip3dIndex(n, clampCell(x - 1, n), y, z)]) / (gSpanX > 0 ? gSpanX : 1);
  const gy = (chi[flip3dIndex(n, x, clampCell(y + 1, n), z)] - chi[flip3dIndex(n, x, clampCell(y - 1, n), z)]) / (gSpanY > 0 ? gSpanY : 1);
  const gz = (chi[flip3dIndex(n, x, y, clampCell(z + 1, n))] - chi[flip3dIndex(n, x, y, clampCell(z - 1, n))]) / (gSpanZ > 0 ? gSpanZ : 1);
  const kappa = flip3dCurvatureAt(phi, n, x, y, z);
  const s = dt * sigma * kappa;
  return { x: s * gx, y: s * gy, z: s * gz };
}

// Runtime status for the passes -> diagnostics consumers (the
// pyro store's shape). Written by the pass runner each stepped
// frame; never written while the mode is 2D. The U4-3a fields
// keep the decision apart from the stepping facts: requested /
// resolved / allocated are three different numbers (the config
// value, the decision's outcome, the size the targets were
// actually built at), the estimate fields carry the wiring's
// pre-allocation arithmetic with its registered / unregistered
// split, the narrow-band count rides in its own fields (never
// inside the quantity-B total), and context loss has its own
// field — registrations and stepped frames are not evidence of
// no-loss.
export type Flip3dRuntimeStatus = {
  active: boolean;
  resolution: number;
  passesPerStep: number;
  framesStepped: number;
  requested: Flip3dGridSize;
  resolved: Flip3dGridSize;
  allocated: Flip3dGridSize;
  /** The resolution of the grid that completed a step (U4-1m). */
  stepped: Flip3dGridSize;
  route: Flip3dResolutionRoute | '';
  reason: Flip3dResolutionReason | '';
  extendedBlockedReason: Flip3dExtendedBlockedReason;
  estimateTotalBytes: number;
  estimateRegisteredBytes: number;
  estimateUnregisteredBytes: number;
  narrowBandCells: number | null;
  narrowBandState: Flip3dNarrowBandState;
  contextLost: boolean | null;
};

let flip3dStatus: Flip3dRuntimeStatus = {
  active: false,
  resolution: 0,
  passesPerStep: 0,
  framesStepped: 0,
  requested: 0,
  resolved: 0,
  allocated: 0,
  stepped: 0,
  route: '',
  reason: '',
  extendedBlockedReason: '',
  estimateTotalBytes: 0,
  estimateRegisteredBytes: 0,
  estimateUnregisteredBytes: 0,
  narrowBandCells: null,
  narrowBandState: 'unobserved',
  contextLost: null,
};

export function setFlip3dRuntimeStatus(next: Flip3dRuntimeStatus): void {
  flip3dStatus = next;
}

export function getFlip3dRuntimeStatus(): Flip3dRuntimeStatus {
  return flip3dStatus;
}
