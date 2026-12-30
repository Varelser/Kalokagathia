import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { surfacePaintColor } from '../lib/surfacePaint';
import {
  ParticlePaintTracker,
  particleDisplayIsDisplaced,
  particlePathIsContinuous,
} from '../lib/surfacePaintParticles';
import { noteSurfacePaintWritten, resolvePaintSurface } from '../lib/surfacePaintStore';

/** Row 3 of U7-7 B is on: moving particles paint the selected
 *  copy. */
export function surfacePaintFeedActive(config: ParticleConfig): boolean {
  return config.gpgpuSurfacePaintEnabled && config.gpgpuSurfacePaintFromParticles;
}

/**
 * Hands one stepped frame's positions to the receiving surface.
 * Every particle of the pool is read (one synchronous readback per
 * stepped frame, only while the feature is on): sampling a subset
 * would leave contacts out.
 */
export class SurfacePaintParticleFeed {
  private readonly tracker = new ParticlePaintTracker();

  private buffer = new Float32Array(0);

  run(args: {
    config: ParticleConfig;
    gl: THREE.WebGLRenderer;
    target: THREE.WebGLRenderTarget;
    texSize: number;
    /** An object at the origin of the particles' parent group. */
    anchor: THREE.Object3D | null;
    /** Draw-side z offset (attractor ring mode). */
    offsetZ: number;
    dt: number;
    /** The pool was re-seeded: no path from the last frame. */
    restarted: boolean;
  }): void {
    const { config, gl, target, texSize, anchor, offsetZ, dt, restarted } = args;
    if (restarted) this.tracker.reset();
    if (dt === 0 || !anchor || particleDisplayIsDisplaced(config)) return;
    const surface = resolvePaintSurface(config);
    if (!surface) return;
    if (this.buffer.length !== texSize * texSize * 4) this.buffer = new Float32Array(texSize * texSize * 4);
    gl.readRenderTargetPixels(target, 0, 0, texSize, texSize, this.buffer);
    if (offsetZ !== 0) {
      for (let i = 2; i < this.buffer.length; i += 4) this.buffer[i] += offsetZ;
    }
    anchor.updateWorldMatrix(true, false);
    const writes = this.tracker.update(surface, this.buffer, anchor.matrixWorld.elements, {
      radius: config.gpgpuSurfacePaintRadius,
      amount: config.gpgpuSurfacePaintAmount,
      color: surfacePaintColor(config.gpgpuSurfacePaintColor),
      contact: config.gpgpuSurfacePaintContactDistance,
      sweep: dt > 0 && particlePathIsContinuous(config),
    });
    if (writes > 0) noteSurfacePaintWritten();
  }
}
