/**
 * Media optical-flow feeder (Golden Showcase GS-07 premise
 * work): the previous-frame retention + estimation + supply
 * registration that connects the media sampler to the flow
 * force.
 *
 * The sampler's luma map is overwritten in place on every video
 * sample, so nothing downstream can recover the previous frame
 * — the retention lives here, one frame per layer, next to the
 * sampler. Estimation is demand-driven (the map supply's
 * predicate discipline): the Lucas-Kanade estimator in
 * lib/opticalFlow.ts runs only while the flow force key is on,
 * and the estimated field is published through the generic map
 * supply (lib/mapSourceSupply.ts, 'flow-field'), never through
 * a dedicated channel.
 *
 * Only the layer-2 samples are registered: layer 2 is the media
 * layer the GPGPU runtime's media plumbing reads
 * (layer2MediaLumaMap), so its sequence is the one the flow
 * force follows. Layer 3 frames are retained (its own previous
 * frame, per the per-layer retention rule) but not registered —
 * no consumer reads a second field yet.
 *
 * GS-07 latency countermeasures (2026-12-06):
 *  - C5 (same-frame ordering): feedMediaFlowSample only retains
 *    the newest pair and marks it pending; the estimation and
 *    publication happen in flushMediaFlowField, which the GPGPU
 *    step calls at its head (immediately before the passes
 *    resolve the field), so the velocity pass binds the
 *    freshest field available this frame instead of one
 *    published at an arbitrary phase of an earlier frame. The
 *    ocean supply's in-frame regeneration is the placement
 *    precedent. A pair fed while demand is off is never marked
 *    pending (the standing demand discipline, unchanged).
 *  - C1 (duplicate pairs): a pair whose frames are identical
 *    within one 8-bit luma step carries no motion; estimating
 *    it would publish a near-zero field over the last real one
 *    and leave the step that binds it powerless (the column-48
 *    decomposition: the first step after a reversal was
 *    powerless at 8 of 12 points, its rate consistent with a
 *    bound zero field). Isolated duplicate pairs are therefore
 *    skipped — the last real field is held. If duplicates
 *    persist beyond FLOW_DUPLICATE_HOLD_MAX consecutive pairs
 *    the picture is taken to have stopped: the estimator's own
 *    (zero) field is published once, and holding that zero
 *    continues while the duplicates last, so a stopped video
 *    never leaves a stale moving field bound forever.
 */
import { estimateOpticalFlow } from '../lib/opticalFlow';
import { configUsesFlowSupply, registerFlowField } from '../lib/mapSourceSupply';
import type { ParticleConfig } from '../types';

interface RetainedFrame {
  data: Float32Array;
  width: number;
  height: number;
}

const retainedByLayer = new Map<string, RetainedFrame>();

/** The layer whose media sequence feeds the flow supply. */
export const FLOW_SUPPLY_LAYER_KEY = 'layer2';

/** C1: two luma frames whose largest per-pixel difference is
 *  at most one 8-bit step are the same presented frame sampled
 *  twice. The sampler's values are weighted sums of 8-bit
 *  channels, so a re-sample of one decoded frame is bit-exact;
 *  the step of slack only absorbs sub-LSB jitter. */
export const FLOW_DUPLICATE_EPSILON = 1 / 255;

/** C1: how many consecutive duplicate pairs the last real field
 *  is held through before the pair stream is taken to be a
 *  still picture. At the sampler's nominal 24 fps one video
 *  frame can account for one duplicate pair in a row (two
 *  under timer phase drift); three in a row means the picture
 *  has stopped. */
export const FLOW_DUPLICATE_HOLD_MAX = 2;

export function lumaFramesNearlyIdentical(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > FLOW_DUPLICATE_EPSILON) return false;
  }
  return true;
}

interface PendingFlowPair {
  prev: RetainedFrame;
  current: RetainedFrame;
}

let pendingFlowPair: PendingFlowPair | null = null;
let duplicatePairStreak = 0;
let duplicateZeroPublished = false;

export function feedMediaFlowSample(
  layerKey: string,
  map: ArrayLike<number>,
  width: number,
  height: number,
  config: ParticleConfig,
): void {
  const prev = retainedByLayer.get(layerKey);
  // The retention copy is unconditional and cheap (one 64x64
  // frame); estimation is the expensive part and stays gated.
  const current: RetainedFrame = { data: Float32Array.from(map as ArrayLike<number>), width, height };
  if (
    prev
    && prev.width === width
    && prev.height === height
    && layerKey === FLOW_SUPPLY_LAYER_KEY
    && configUsesFlowSupply(config)
  ) {
    // C5: do not estimate here. The pair is marked pending;
    // the step's head (flushMediaFlowField) estimates and
    // publishes it in the frame that consumes it.
    pendingFlowPair = { prev, current };
  }
  retainedByLayer.set(layerKey, current);
}

/** C5: estimate and publish the pending pair, if any. Called
 *  by the GPGPU step at its head (sceneGpgpuSystem's useFrame,
 *  immediately before runSimulationPasses resolves the field),
 *  so publication is ordered into the same frame as the step
 *  that binds the field. A pending pair whose demand has gone
 *  off in the meantime is dropped unestimated; with no pending
 *  pair this is a no-op. */
export function flushMediaFlowField(config: ParticleConfig): void {
  const pair = pendingFlowPair;
  if (!pair) return;
  pendingFlowPair = null;
  if (!configUsesFlowSupply(config)) return;
  const { prev, current } = pair;
  // C1: duplicate pairs do not overwrite the field (see the
  // header). The estimator runs — and its zero field is
  // published — only once the duplicates persist past the
  // hold, i.e. the picture is still.
  if (lumaFramesNearlyIdentical(prev.data, current.data)) {
    duplicatePairStreak += 1;
    if (duplicatePairStreak <= FLOW_DUPLICATE_HOLD_MAX) return;
    if (duplicateZeroPublished) return;
    duplicateZeroPublished = true;
  } else {
    duplicatePairStreak = 0;
    duplicateZeroPublished = false;
  }
  registerFlowField(estimateOpticalFlow(prev.data, current.data, current.width, current.height));
}

/** Drop a layer's retained frame (source cleared / replaced);
 *  clearing the supply layer also unregisters the field. */
export function clearMediaFlowSamples(layerKey: string): void {
  retainedByLayer.delete(layerKey);
  if (layerKey === FLOW_SUPPLY_LAYER_KEY) {
    pendingFlowPair = null;
    duplicatePairStreak = 0;
    duplicateZeroPublished = false;
    registerFlowField(null);
  }
}
