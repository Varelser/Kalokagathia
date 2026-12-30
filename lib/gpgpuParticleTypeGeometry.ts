import * as THREE from 'three';
import { PLATE_UV_ATTRIBUTE, buildStreakletLayout } from './gpgpuParticleType';

// Geometry builders of the particle types in
// lib/gpgpuParticleType.ts (kept apart so the routing code that
// only asks about types does not pull three.js in).

/** The plate base geometry: PlaneGeometry(1, 1) with its UV
 *  moved to the plate attribute (v = 1 is the image top, the
 *  sprite bake's row convention). */
export function buildPlateBaseGeometry(): THREE.BufferGeometry {
  const plane = new THREE.PlaneGeometry(1, 1);
  const uv = plane.attributes.uv;
  const plateUv = new Float32Array(uv.count * 3);
  for (let i = 0; i < uv.count; i++) {
    plateUv[i * 3] = uv.getX(i);
    plateUv[i * 3 + 1] = uv.getY(i);
    plateUv[i * 3 + 2] = 1;
  }
  plane.setAttribute(PLATE_UV_ATTRIBUTE, new THREE.BufferAttribute(plateUv, 3));
  return plane;
}

/**
 * The streaklet draw geometry over a points geometry: one
 * instance per particle (the source's aTexCoord), one vertex
 * per dot. Particle-major order keeps a particle's dots
 * together, so the depth sort's particle order still decides
 * the blend order. The source geometry is not modified.
 */
export function buildStreakletDrawGeometry(
  source: THREE.BufferGeometry,
  count: number,
  seed: number,
): THREE.InstancedBufferGeometry {
  const layout = buildStreakletLayout(count, seed);
  const coords = source.getAttribute('aTexCoord') as THREE.BufferAttribute;
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(layout.length), 3));
  geo.setAttribute('aStreaklet', new THREE.BufferAttribute(layout, 3));
  geo.setAttribute('aTexCoord', new THREE.InstancedBufferAttribute(coords.array, 2));
  geo.instanceCount = coords.count;
  return geo;
}
