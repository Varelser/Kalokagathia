/**
 * Ocean surface display (OCEAN stage 2).
 *
 * Renders the sea surface the particles feel: the grid
 * geometry's heights come from the live supply registry
 * (lib/gpgpuOceanSupply.ts), updated on the supply
 * cadence by the GPGPU system's frame loop — so the
 * shown surface and the sampled surface are the same
 * field. Monochrome translucent material, in the
 * product's aesthetic. Mounted only while the ocean
 * stands.
 */

import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import type { ParticleConfig } from '../types';
import { getOceanDisplayField } from '../lib/gpgpuOceanSupply';
import { oceanActive, resolveOceanParams } from '../lib/gpgpuOcean';

export function OceanSurfaceMesh({ config }: { config: ParticleConfig }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const appliedVersionRef = useRef(-1);
  const params = resolveOceanParams(config);
  const geometry = useMemo(() => {
    const g = new THREE.PlaneGeometry(params.extent, params.extent, params.size - 1, params.size - 1);
    g.rotateX(-Math.PI / 2);
    return g;
  }, [params.extent, params.size]);
  useEffect(() => () => { geometry.dispose(); }, [geometry]);
  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const field = getOceanDisplayField(config);
    if (!field || field.size !== params.size) {
      mesh.visible = false;
      return;
    }
    mesh.visible = true;
    // S2-8: the supply regenerates on a cadence, not
    // every frame — while the registered field is the
    // one already on the mesh, the copy and the normal
    // recompute would reproduce the same vertices.
    if (field.version === appliedVersionRef.current) return;
    appliedVersionRef.current = field.version;
    const pos = geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const size = field.size;
    // After rotateX(-PI/2) the plane's first row sits at
    // z = -extent/2 — the same side as field row 0
    // (lib/gpgpuOcean.ts: cell row j maps to
    // z = ((j + 0.5) / size) * extent - extent / 2), so
    // rows are written straight; flipping them here
    // mirrored the shown surface against the physics.
    for (let v = 0; v < size * size; v++) {
      const row = Math.floor(v / size);
      arr[v * 3 + 1] = field.heights[row * size + (v % size)];
    }
    pos.needsUpdate = true;
    geometry.computeVertexNormals();
  });
  if (!oceanActive(config)) return null;
  return (
    <mesh ref={meshRef} geometry={geometry}>
      <meshStandardMaterial
        color="#a8adb3"
        transparent
        opacity={0.55}
        roughness={0.9}
        metalness={0}
        side={THREE.DoubleSide}
        depthWrite={false}
      />
    </mesh>
  );
}
