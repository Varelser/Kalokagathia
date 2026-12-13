// Progressive depth-sort repair (PERF31): pure decision and
// planning logic for reusing the previous frame's sorted
// order instead of running the full bitonic network every
// frame. The GPU driver lives in
// components/gpgpuVisualUpdates.ts (runDepthSortPassProgressive);
// everything in this module is plain data so the twin tests
// can drive the exact product decisions on CPU.
//
// The shape of the optimisation:
//   1. REKEY — the previous frame's sorted entries (each
//      stores its particle uv) get their viewZ recomputed
//      against the current positions and camera. Same cost
//      as the stock depth stage it replaces, and the entry
//      multiset afterwards is exactly the one the stock
//      depth stage would have produced this frame —
//      PROVIDED the texture being rekeyed is the one the
//      previous frame's result was actually written into.
//      That provenance is not automatic: the runtime
//      recreates the sort targets on every reseed, and a
//      fresh target holds no order at all (rekeying it
//      yields a degenerate multiset whose key sequence is
//      trivially sorted, so the exact check alone cannot
//      catch it). The state therefore records the identity
//      of the sort-target pair that produced the stored
//      result, and decideSortRepairMode admits the repair
//      path only when the current pair is that same pair
//      (FIX-PERF31-SORT-EQUIV).
//   2. REPAIR — odd-even transposition rounds (distance-1
//      compare-exchange in both pair alignments, uniform
//      descending direction). One round provably reduces
//      every element's rank displacement by at least one,
//      and every swap strictly reduces the total inversion
//      count, so the repair only ever improves the order. (The bitonic tail stages the premise
//      sketch suggested do NOT have this property: their
//      alternating block directions assume bitonic inputs,
//      and the PERF31 twin measured them leaving even a
//      single adjacent swap unrepaired.)
//   3. CHECK — an exact count of adjacent inversions in the
//      repaired sequence (a full scan + reduction, NOT a
//      statistical sample: a sample cannot prove the order
//      equals the full sort). Zero adjacent inversions means
//      the sequence is sorted descending, i.e. identical to
//      the full sort's output as a key order.
//   4. FALLBACK — if the count is positive, the full bitonic
//      network runs on the current state (bitonic sorts any
//      input), so the frame's output is still exactly the
//      full sort. Correctness never depends on the repair
//      being sufficient; the camera gate and the latch below
//      exist only to keep fallback frames rare.
//
// The camera gate: the sort key is viewZ, so a large camera
// move permutes the order wholesale and repair would be
// wasted work. Above the thresholds the driver takes the
// stock full path directly. Repeated check-fallbacks latch
// the driver to the full path for a cooldown, so an
// adversarial motion profile costs at most the stock sort.

/** One compare-exchange pass of the bitonic network. */
export interface BitonicStep {
  stage: number;
  step: number;
}

/** log2 of the element count for a square sort texture. */
export function bitonicLogN(texSize: number): number {
  return Math.round(Math.log2(texSize * texSize));
}

/** The stock full network: stages 0..logN-1, each running
 *  steps stage..0 — the same loop runDepthSortPass drives. */
export function planFullBitonicSteps(logN: number): BitonicStep[] {
  const steps: BitonicStep[] = [];
  for (let stage = 0; stage < logN; stage++) {
    for (let step = stage; step >= 0; step--) steps.push({ stage, step });
  }
  return steps;
}

/** One odd-even transposition pass: distance-1 compare-
 *  exchange in one of the two pair alignments. A round is
 *  one pass of each alignment. */
export interface RepairPass {
  shifted: boolean;
}

/** Repair rounds for a sort texture of this side. The
 *  required rounds track the largest per-frame rank
 *  displacement, which grows with the element count for a
 *  fixed world-space motion (the key spacing shrinks as
 *  1/N). Grounded by the PERF31 twin sweep
 *  (tools/measure-sort-repair.mjs): gas-like independent
 *  motion at 60 fps needed 8 rounds at texSize 64 and 16
 *  at texSize 128 — hence texSize/8, clamped so the repair
 *  plan always stays cheaper than the full network. The
 *  budget only tunes where the repair wins; correctness
 *  never depends on it (exact check + fallback). */
export function sortRepairRounds(texSize: number): number {
  return Math.min(96, Math.max(8, Math.round(texSize / 8)));
}

/** The repair plan: sortRepairRounds(texSize) odd-even
 *  rounds (two passes each, alternating alignment). */
export function planRepairPasses(texSize: number): RepairPass[] {
  const passes: RepairPass[] = [];
  const rounds = sortRepairRounds(texSize);
  for (let r = 0; r < rounds; r++) {
    passes.push({ shifted: false });
    passes.push({ shifted: true });
  }
  return passes;
}

/** Total render passes the progressive path spends on a
 *  repaired frame: rekey + repair + check (flag + reduction
 *  chain + verdict). The driver takes the full path
 *  whenever this is not cheaper than the full network. */
export function progressivePassCount(texSize: number): number {
  return 1 + planRepairPasses(texSize).length + 1 + planInversionCheckSizes(texSize).length + 1;
}

/** Camera gate thresholds (world units / radians). These
 *  bound only the repair's expected usefulness — the exact
 *  check, not the gate, is what guarantees the output. */
export const SORT_REPAIR_CAMERA_POS_EPS = 0.5;
export const SORT_REPAIR_CAMERA_ANGLE_EPS = 0.03;

/** After this many consecutive check-fallbacks, latch to
 *  the full path for SORT_REPAIR_LATCH_FRAMES frames. */
export const SORT_REPAIR_LATCH_THRESHOLD = 3;
export const SORT_REPAIR_LATCH_FRAMES = 30;

/** Below this logN the full network is cheap enough that
 *  the repair machinery (rekey + check + readback) is not
 *  worth engaging. */
export const SORT_REPAIR_MIN_LOGN = 8;

export interface SortRepairCameraSnapshot {
  pos: [number, number, number];
  quat: [number, number, number, number];
}

export function snapshotCamera(
  pos: { x: number; y: number; z: number },
  quat: { x: number; y: number; z: number; w: number },
): SortRepairCameraSnapshot {
  return { pos: [pos.x, pos.y, pos.z], quat: [quat.x, quat.y, quat.z, quat.w] };
}

/** Frame-to-frame camera motion: translation distance and
 *  the rotation angle between the two orientations. */
export function cameraDelta(
  a: SortRepairCameraSnapshot,
  b: SortRepairCameraSnapshot,
): { posDelta: number; angleDelta: number } {
  const dx = b.pos[0] - a.pos[0];
  const dy = b.pos[1] - a.pos[1];
  const dz = b.pos[2] - a.pos[2];
  const posDelta = Math.sqrt(dx * dx + dy * dy + dz * dz);
  let dot =
    a.quat[0] * b.quat[0] + a.quat[1] * b.quat[1] + a.quat[2] * b.quat[2] + a.quat[3] * b.quat[3];
  dot = Math.min(1, Math.abs(dot));
  const angleDelta = 2 * Math.acos(dot);
  return { posDelta, angleDelta };
}

export interface SortRepairState {
  /** A previous result exists and matches texSize. */
  valid: boolean;
  /** Which of the two sort targets holds the last result. */
  resultInB: boolean;
  texSize: number;
  camera: SortRepairCameraSnapshot | null;
  consecutiveFallbacks: number;
  latchFramesLeft: number;
  /** Identity token of the sortRTA that held the recorded
   *  result (opaque object identity, compared with !==
   *  only). The runtime recreates the sort targets on
   *  reseed without changing texSize; unless the pair that
   *  produced the stored result is still the current pair,
   *  resultInB points at a target that was never written. */
  pairA: object | null;
  /** Same, for sortRTB. The pair is compared per slot:
   *  either side recreated invalidates the stored result. */
  pairB: object | null;
}

export function createSortRepairState(): SortRepairState {
  return {
    valid: false,
    resultInB: false,
    texSize: 0,
    camera: null,
    consecutiveFallbacks: 0,
    latchFramesLeft: 0,
    pairA: null,
    pairB: null,
  };
}

export type SortRepairMode = 'full' | 'repair';

export function decideSortRepairMode(
  state: SortRepairState,
  texSize: number,
  camera: SortRepairCameraSnapshot,
  pairA: object | null,
  pairB: object | null,
): SortRepairMode {
  if (!state.valid || state.texSize !== texSize || !state.camera) return 'full';
  if (state.pairA !== pairA || state.pairB !== pairB) return 'full';
  if (bitonicLogN(texSize) < SORT_REPAIR_MIN_LOGN) return 'full';
  if (progressivePassCount(texSize) >= 1 + planFullBitonicSteps(bitonicLogN(texSize)).length) return 'full';
  if (state.latchFramesLeft > 0) return 'full';
  const d = cameraDelta(state.camera, camera);
  if (d.posDelta > SORT_REPAIR_CAMERA_POS_EPS || d.angleDelta > SORT_REPAIR_CAMERA_ANGLE_EPS) {
    return 'full';
  }
  return 'repair';
}

export type SortRepairOutcome = 'full' | 'repaired' | 'fallback';

/** Records a finished frame: which target holds the result,
 *  the identity of the pair that holds it, the camera that
 *  produced it, and the fallback bookkeeping (latch arming /
 *  cooldown). Every outcome records the current pair: on all
 *  paths the result lies inside the current pair's targets. */
export function noteSortRepairOutcome(
  state: SortRepairState,
  outcome: SortRepairOutcome,
  resultInB: boolean,
  texSize: number,
  camera: SortRepairCameraSnapshot,
  pairA: object | null,
  pairB: object | null,
): void {
  state.valid = true;
  state.resultInB = resultInB;
  state.texSize = texSize;
  state.camera = camera;
  state.pairA = pairA;
  state.pairB = pairB;
  if (outcome === 'fallback') {
    state.consecutiveFallbacks += 1;
    if (state.consecutiveFallbacks >= SORT_REPAIR_LATCH_THRESHOLD) {
      state.latchFramesLeft = SORT_REPAIR_LATCH_FRAMES;
      state.consecutiveFallbacks = 0;
    }
  } else if (outcome === 'repaired') {
    state.consecutiveFallbacks = 0;
  } else if (state.latchFramesLeft > 0) {
    state.latchFramesLeft -= 1;
  }
}

export function invalidateSortRepairState(state: SortRepairState): void {
  state.valid = false;
  state.camera = null;
  state.consecutiveFallbacks = 0;
  state.latchFramesLeft = 0;
  state.pairA = null;
  state.pairB = null;
}

/** Exact adjacent-inversion count for a descending key
 *  order: the number of i with keys[i] < keys[i+1]. Zero
 *  iff the sequence is sorted descending. This is the CPU
 *  reference for the GPU check the driver runs; the twin
 *  tests assert the two agree. */
export function countAdjacentInversions(keys: ArrayLike<number>): number {
  let count = 0;
  for (let i = 0; i + 1 < keys.length; i++) {
    if (keys[i] < keys[i + 1]) count++;
  }
  return count;
}

/** The reduction plan for the GPU inversion check: the flag
 *  texture is texSize x texSize; each reduction pass sums a
 *  2x2 block, halving the side, down to 1x1. Returns the
 *  output side of each reduction pass, in order. */
export function planInversionCheckSizes(texSize: number): number[] {
  const sizes: number[] = [];
  for (let s = texSize / 2; s >= 1; s /= 2) sizes.push(s);
  return sizes;
}
