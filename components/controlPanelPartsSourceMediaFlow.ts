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
    registerFlowField(estimateOpticalFlow(prev.data, current.data, width, height));
  }
  retainedByLayer.set(layerKey, current);
}

/** Drop a layer's retained frame (source cleared / replaced);
 *  clearing the supply layer also unregisters the field. */
export function clearMediaFlowSamples(layerKey: string): void {
  retainedByLayer.delete(layerKey);
  if (layerKey === FLOW_SUPPLY_LAYER_KEY) registerFlowField(null);
}
