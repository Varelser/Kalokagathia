// components/sceneGpgpuStrands.tsx
// Dynamic strands (E03 stage 1 + stage 2): a bundle of XPBD
// chains from lib/gpgpuStrandXpbd.ts, stepped on the CPU each
// frame and drawn as line segments (root bright → tip dim, the
// morph-fiber shading convention). Wind comes from the existing
// global wind keys via lib/gpgpuStrandSupply.ts.
//
// Stage 2 (S2b): the Cosserat twist twin (lib/
// gpgpuStrandTwist.ts) is stepped alongside, and when the ribbon
// width key is above zero the strands draw as ribbons oriented
// by their material frames (Bishop frames from lib/
// gpgpuStrandFrames.ts rotated by the twist angle), so the
// twist is visible. Ribbon width 0 keeps the stage-1 line form
// exactly. Display only: nothing feeds back into the GPGPU
// simulation, and the component renders nothing while the
// strand key is off, so the default scene is unchanged.
//
// Stage 2 (S2c): when the strand scatter key is on, the vertex
// colors are recomputed each frame from the Marschner hair
// scattering module (lib/gpgpuHairScatter.ts) — per particle,
// from its Bishop tangent, the scene light direction and the
// camera direction. While the key is off the baked gradient
// colors are never touched, so the drawing stays bit-identical
// to S2b.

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
  createStrandTwist,
  stepStrandTwist,
  type StrandTwistState,
} from '../lib/gpgpuStrandTwist';
import { computeBishopFrames, materialNormal } from '../lib/gpgpuStrandFrames';
import { shadeFiberPoint } from '../lib/gpgpuHairScatter';
import {
  resolveStrandBundleParams,
  resolveStrandWindInput,
  resolveStrandTwistParams,
  resolveStrandTwistInput,
  resolveStrandScatterParams,
} from '../lib/gpgpuStrandSupply';

type Props = {
  config: ParticleConfig;
};

const STRAND_DT = 1 / 60;

interface StrandSim {
  bundle: StrandBundleState;
  twist: StrandTwistState;
}

export const GpgpuStrands: React.FC<Props> = React.memo(({ config }) => {
  const enabled = config.gpgpuStrandEnabled;
  const ribbon = config.gpgpuStrandRibbonWidth > 0;
  // Structural signature: the sim is rebuilt only when a
  // structural key changes; stiffness / damping / wind / torque
  // resolve live each frame.
  const signature = enabled
    ? [
        config.gpgpuStrandCount,
        config.gpgpuStrandSegments,
        config.gpgpuStrandLength,
        config.gpgpuStrandRootSpacing,
      ].join('|')
    : '';
  const sim = useMemo<StrandSim | null>(() => {
    if (!enabled) return null;
    const bundle = createStrandBundle(resolveStrandBundleParams(config));
    const twist = createStrandTwist(resolveStrandTwistParams(config));
    return { bundle, twist };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  const simRef = useRef<StrandSim | null>(null);
  simRef.current = sim;
  const accRef = useRef(0);

  const lineGeometry = useMemo(() => {
    if (!sim || ribbon) return null;
    const { bundle } = sim;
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
  }, [sim, ribbon]);

  const ribbonGeometry = useMemo(() => {
    if (!sim || !ribbon) return null;
    const { bundle } = sim;
    const strands = bundle.strandStart.length;
    const per = bundle.params.particlesPerStrand;
    const vertCount = strands * (per - 1) * 6;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    let v = 0;
    const shade = (k: number) => 1 - (k / (per - 1)) * 0.75;
    for (let s = 0; s < strands; s++) {
      for (let k = 0; k < per - 1; k++) {
        // Triangle (Lk, Rk, Lk+1) and (Rk, Rk+1, Lk+1).
        const order = [shade(k), shade(k), shade(k + 1), shade(k), shade(k + 1), shade(k + 1)];
        for (const sh of order) {
          colors[v * 3] = sh; colors[v * 3 + 1] = sh; colors[v * 3 + 2] = sh; v++;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geo;
  }, [sim, ribbon]);

  useFrame((state, delta) => {
    const current = simRef.current;
    if (!current) return;
    const { bundle, twist } = current;
    // Live parameters without a rebuild.
    bundle.params.stretchStiffness = config.gpgpuStrandStretch;
    bundle.params.bendStiffness = config.gpgpuStrandBend;
    bundle.params.damping = config.gpgpuStrandDamping;
    twist.params.torsionalRigidity = config.gpgpuStrandTwistRigidity;
    accRef.current = Math.min(accRef.current + delta, STRAND_DT * 4);
    const windInput = resolveStrandWindInput(config);
    const twistInput = resolveStrandTwistInput(config);
    while (accRef.current >= STRAND_DT) {
      stepStrandBundle(bundle, windInput, STRAND_DT);
      stepStrandTwist(twist, twistInput, STRAND_DT);
      accRef.current -= STRAND_DT;
    }
    const per = bundle.params.particlesPerStrand;
    if (ribbonGeometry) {
      const attr = ribbonGeometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const half = config.gpgpuStrandRibbonWidth / 2;
      let v = 0;
      const put = (x: number, y: number, z: number) => {
        arr[v * 3] = x; arr[v * 3 + 1] = y; arr[v * 3 + 2] = z; v++;
      };
      for (let s = 0; s < bundle.strandStart.length; s++) {
        const start = bundle.strandStart[s];
        const frames = computeBishopFrames(bundle.positions, start * 3, per);
        const left: Array<[number, number, number]> = [];
        const right: Array<[number, number, number]> = [];
        for (let k = 0; k < per; k++) {
          const i = start + k;
          const m = materialNormal(frames, k, twist.phi[i]);
          const cx = bundle.positions[i * 3];
          const cy = bundle.positions[i * 3 + 1];
          const cz = bundle.positions[i * 3 + 2];
          left.push([cx - half * m[0], cy - half * m[1], cz - half * m[2]]);
          right.push([cx + half * m[0], cy + half * m[1], cz + half * m[2]]);
        }
        for (let k = 0; k < per - 1; k++) {
          put(...left[k]); put(...right[k]); put(...left[k + 1]);
          put(...right[k]); put(...right[k + 1]); put(...left[k + 1]);
        }
      }
      attr.needsUpdate = true;
      ribbonGeometry.computeBoundingSphere();
    } else if (lineGeometry) {
      const attr = lineGeometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      let v = 0;
      for (let s = 0; s < bundle.strandStart.length; s++) {
        const start = bundle.strandStart[s];
        for (let k = 0; k < per - 1; k++) {
          const a = start + k;
          const b = a + 1;
          arr[v * 3] = bundle.positions[a * 3];
          arr[v * 3 + 1] = bundle.positions[a * 3 + 1];
          arr[v * 3 + 2] = bundle.positions[a * 3 + 2];
          v++;
          arr[v * 3] = bundle.positions[b * 3];
          arr[v * 3 + 1] = bundle.positions[b * 3 + 1];
          arr[v * 3 + 2] = bundle.positions[b * 3 + 2];
          v++;
        }
      }
      attr.needsUpdate = true;
      lineGeometry.computeBoundingSphere();
    }
    // S2c: hair-scattering colors, recomputed per frame while
    // the scatter key is on (view dependent). The vertex order
    // matches each geometry's baked gradient order.
    const scatter = resolveStrandScatterParams(config);
    const colorGeo = ribbonGeometry ?? lineGeometry;
    if (scatter && colorGeo) {
      const colAttr = colorGeo.getAttribute('color') as THREE.BufferAttribute;
      const carr = colAttr.array as Float32Array;
      const cam = state.camera.position;
      let v = 0;
      const putC = (rgb: [number, number, number]) => {
        carr[v * 3] = rgb[0] * scatter.intensity;
        carr[v * 3 + 1] = rgb[1] * scatter.intensity;
        carr[v * 3 + 2] = rgb[2] * scatter.intensity;
        v++;
      };
      for (let s = 0; s < bundle.strandStart.length; s++) {
        const start = bundle.strandStart[s];
        const frames = computeBishopFrames(bundle.positions, start * 3, per);
        const shades: Array<[number, number, number]> = [];
        for (let k = 0; k < per; k++) {
          const i = start + k;
          const px = bundle.positions[i * 3];
          const py = bundle.positions[i * 3 + 1];
          const pz = bundle.positions[i * 3 + 2];
          const vx = cam.x - px;
          const vy = cam.y - py;
          const vz = cam.z - pz;
          const vl = Math.hypot(vx, vy, vz) || 1;
          const tangent: [number, number, number] = [
            frames.tangents[k * 3], frames.tangents[k * 3 + 1], frames.tangents[k * 3 + 2],
          ];
          shades.push(shadeFiberPoint(
            tangent, scatter.lightDir, [vx / vl, vy / vl, vz / vl], scatter.params,
          ));
        }
        if (ribbonGeometry) {
          for (let k = 0; k < per - 1; k++) {
            putC(shades[k]); putC(shades[k]); putC(shades[k + 1]);
            putC(shades[k]); putC(shades[k + 1]); putC(shades[k + 1]);
          }
        } else {
          for (let k = 0; k < per - 1; k++) {
            putC(shades[k]); putC(shades[k + 1]);
          }
        }
      }
      colAttr.needsUpdate = true;
    }
  });

  if (!enabled) return null;
  if (ribbonGeometry) {
    return (
      <mesh geometry={ribbonGeometry} frustumCulled={false}>
        <meshBasicMaterial vertexColors side={THREE.DoubleSide} transparent opacity={0.9} />
      </mesh>
    );
  }
  if (lineGeometry) {
    return (
      <lineSegments geometry={lineGeometry} frustumCulled={false}>
        <lineBasicMaterial vertexColors transparent opacity={0.9} />
      </lineSegments>
    );
  }
  return null;
});
