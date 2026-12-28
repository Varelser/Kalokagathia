import type * as THREE from 'three';
import type { VolumeGrid, VolumeResult } from '../lib/volumeGrid';
import { volumeGridFromPyroAtlases } from '../lib/pyroVolumeGrid';
import type { PyroGridTargets } from './gpgpuPyroGridPasses';

/**
 * GPU -> CPU read of the Phlox grid's current fields (U4-7b).
 * Reads the two atlases that hold the latest completed step: the
 * scalars (always scalarA) and the post-projection velocity (the
 * ping side the runner recorded). Both are RGBA32F, so the read
 * returns the stored floats. Runs only on request.
 */
export function capturePyroVolume(
  gl: THREE.WebGLRenderer,
  targets: PyroGridTargets | null,
  info: { halfExtent: number; timeSeconds: number },
): VolumeResult<VolumeGrid> {
  if (!targets || targets.framesStepped === 0) {
    return { ok: false, error: 'Phlox グリッドがまだ1ステップも進んでいません（グリッドが無効、WebGPU 使用中、または起動直後です）。' };
  }
  const read = (target: THREE.WebGLRenderTarget): Float32Array => {
    const out = new Float32Array(targets.atlasWidth * targets.atlasHeight * 4);
    gl.readRenderTargetPixels(target, 0, 0, targets.atlasWidth, targets.atlasHeight, out);
    return out;
  };
  return volumeGridFromPyroAtlases({
    resolution: targets.resolution,
    scalar: read(targets.scalarA),
    velocity: read(targets.velPingIsA ? targets.velA : targets.velB),
    halfExtent: info.halfExtent,
    step: targets.framesStepped,
    timeSeconds: info.timeSeconds,
  });
}
