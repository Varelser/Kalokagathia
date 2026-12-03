// components/sceneGpgpuStrands.tsx
// Dynamic strands (E03 stage 1): a bundle of XPBD chains from
// lib/gpgpuStrandXpbd.ts, stepped on the CPU each frame and drawn
// as line segments (root bright → tip dim, the morph-fiber
// shading convention). Wind comes from the existing global wind
// keys via lib/gpgpuStrandSupply.ts. Display only: nothing feeds
// back into the GPGPU simulation, and the component renders
// nothing while the strand key is off, so the default scene is
// unchanged.

import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import {
  createStrandBundle,
  stepStrandBundle,
  type StrandBundleState,
} from '../lib/gpgpuStrandXpbd';
import {
  resolveStrandBundleParams,
  resolveStrandWindInput,
} from '../lib/gpgpuStrandSupply';

type Props = {
  config: ParticleConfig;
};

const STRAND_DT = 1 / 60;

export const GpgpuStrands: React.FC<Props> = React.memo(({ config }) => {
  const enabled = config.gpgpuStrandEnabled;
  // Structural signature: the bundle is rebuilt only when a
  // structural key changes; stiffness / damping / wind resolve
  // live each frame.
  const signature = enabled
    ? [
        config.gpgpuStrandCount,
        config.gpgpuStrandSegments,
        config.gpgpuStrandLength,
        config.gpgpuStrandRootSpacing,
      ].join('|')
    : '';
  const bundle = useMemo<StrandBundleState | null>(() => {
    if (!enabled) return null;
    return createStrandBundle(resolveStrandBundleParams(config));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  const stateRef = useRef<StrandBundleState | null>(null);
  stateRef.current = bundle;
  const accRef = useRef(0);

  const geometry = useMemo(() => {
    if (!bundle) return null;
    const strands = bundle.strandStart.length;
    const per = bundle.params.particlesPerStrand;
    const segCount = strands * (per - 1);
    const positions = new Float32Array(segCount * 2 * 3);
    const colors = new Float32Array(segCount * 2 * 3);
    let v = 0;
    for (let s = 0; s < strands; s++) {
      for (let k = 0; k < per - 1; k++) {
        const shadeA = 1 - (k / (per - 1)) * 0.75;
        const shadeB = 1 - ((k + 1) / (per - 1)) * 0.75;
        colors[v * 3] = shadeA; colors[v * 3 + 1] = shadeA; colors[v * 3 + 2] = shadeA; v++;
        colors[v * 3] = shadeB; colors[v * 3 + 1] = shadeB; colors[v * 3 + 2] = shadeB; v++;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geo;
  }, [bundle]);

  useFrame((_, delta) => {
    const state = stateRef.current;
    if (!state || !geometry) return;
    // Live parameters (stiffness / damping) without a rebuild.
    state.params.stretchStiffness = config.gpgpuStrandStretch;
    state.params.bendStiffness = config.gpgpuStrandBend;
    state.params.damping = config.gpgpuStrandDamping;
    accRef.current = Math.min(accRef.current + delta, STRAND_DT * 4);
    const input = resolveStrandWindInput(config);
    while (accRef.current >= STRAND_DT) {
      stepStrandBundle(state, input, STRAND_DT);
      accRef.current -= STRAND_DT;
    }
    const attr = geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    const per = state.params.particlesPerStrand;
    let v = 0;
    for (let s = 0; s < state.strandStart.length; s++) {
      const start = state.strandStart[s];
      for (let k = 0; k < per - 1; k++) {
        const a = start + k;
        const b = a + 1;
        arr[v * 3] = state.positions[a * 3];
        arr[v * 3 + 1] = state.positions[a * 3 + 1];
        arr[v * 3 + 2] = state.positions[a * 3 + 2];
        v++;
        arr[v * 3] = state.positions[b * 3];
        arr[v * 3 + 1] = state.positions[b * 3 + 1];
        arr[v * 3 + 2] = state.positions[b * 3 + 2];
        v++;
      }
    }
    attr.needsUpdate = true;
    geometry.computeBoundingSphere();
  });

  if (!enabled || !geometry) return null;
  return (
    <lineSegments geometry={geometry} frustumCulled={false}>
      <lineBasicMaterial vertexColors transparent opacity={0.9} />
    </lineSegments>
  );
});
