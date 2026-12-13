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

import React, { useEffect, useMemo, useRef } from 'react';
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
import {
  computeBishopFramesInto,
  createStrandFramesScratch,
  materialNormal,
  type StrandFrames,
} from '../lib/gpgpuStrandFrames';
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
  isPlaying: boolean;
};

const STRAND_DT = 1 / 60;

interface StrandSim {
  bundle: StrandBundleState;
  twist: StrandTwistState;
}

export const GpgpuStrands: React.FC<Props> = React.memo(({ config, isPlaying }) => {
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
  // A rebuilt sim starts its accumulator from zero (E03S1B-2):
  // leftover time from the previous bundle would otherwise fire
  // a burst of steps in the new one.
  useEffect(() => {
    accRef.current = 0;
  }, [sim]);
  // HOTSPOT-14: per-frame scratch for the Bishop-frame pass,
  // sized to the current bundle and reused across frames
  // (rebuilt only when the bundle dimensions change).
  const frameScratchRef = useRef<{
    per: number;
    total: number;
    frames: StrandFrames;
    left: Float32Array;
    right: Float32Array;
    // Float64 on purpose: the original code kept shade tuples in
    // float64 until the final intensity multiply; a Float32Array
    // here would double-round and break bit-identity of colors.
    shades: Float64Array;
    m: [number, number, number];
    tangent: [number, number, number];
    view: [number, number, number];
  } | null>(null);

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

  // Release the GPU buffers when a geometry is replaced or the
  // component unmounts (E03S1B-1): without this every rebuild
  // (signature change, ribbon toggle) leaked one buffer pair.
  useEffect(() => {
    return () => {
      lineGeometry?.dispose();
    };
  }, [lineGeometry]);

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

  useEffect(() => {
    return () => {
      ribbonGeometry?.dispose();
    };
  }, [ribbonGeometry]);

  useFrame((state, delta) => {
    const current = simRef.current;
    if (!current) return;
    const { bundle, twist } = current;
    // Live parameters without a rebuild.
    bundle.params.stretchStiffness = config.gpgpuStrandStretch;
    bundle.params.bendStiffness = config.gpgpuStrandBend;
    bundle.params.damping = config.gpgpuStrandDamping;
    twist.params.torsionalRigidity = config.gpgpuStrandTwistRigidity;
    // Pause + delta hygiene (E03S1B-2): while paused the bundle
    // holds still (the draw below still runs, so the frozen
    // strands render and the scatter colors follow the camera).
    // A non-finite or negative delta used to NaN the accumulator
    // and stop the sim permanently; it now contributes nothing.
    if (isPlaying) {
      const d = Number.isFinite(delta) && delta > 0 ? delta : 0;
      accRef.current = Math.min(accRef.current + d, STRAND_DT * 4);
      const windInput = resolveStrandWindInput(config);
      const twistInput = resolveStrandTwistInput(config);
      while (accRef.current >= STRAND_DT) {
        stepStrandBundle(bundle, windInput, STRAND_DT);
        stepStrandTwist(twist, twistInput, STRAND_DT);
        accRef.current -= STRAND_DT;
      }
    }
    const per = bundle.params.particlesPerStrand;
    // S2c scatter parameters are resolved once per frame (the
    // original code resolved them after the geometry pass; the
    // resolver is pure, so the value is the same).
    const scatter = resolveStrandScatterParams(config);
    // HOTSPOT-14: Bishop frames are computed exactly once per
    // strand per frame, into a reused scratch, and shared by the
    // ribbon pass and the scatter pass. Previously the scatter
    // pass recomputed the same frames a second time, and every
    // call allocated three Float32Arrays plus per-particle
    // tuples. All arithmetic (operations and order) is unchanged,
    // so vertex and color data are bit-identical.
    let fs = frameScratchRef.current;
    if (!fs || fs.per !== per || fs.total !== bundle.count) {
      fs = {
        per,
        total: bundle.count,
        frames: createStrandFramesScratch(per),
        left: new Float32Array(per * 3),
        right: new Float32Array(per * 3),
        shades: new Float64Array(bundle.count * 3),
        m: [0, 0, 0],
        tangent: [0, 0, 0],
        view: [0, 0, 0],
      };
      frameScratchRef.current = fs;
    }
    // Per-particle scatter shades for strand s, from the frames
    // currently held in fs.frames; written into fs.shades.
    const camPos = state.camera.position;
    const computeShades = (
      sc: NonNullable<ReturnType<typeof resolveStrandScatterParams>>,
      s: number,
    ) => {
      const start = bundle.strandStart[s];
      for (let k = 0; k < per; k++) {
        const i = start + k;
        const px = bundle.positions[i * 3];
        const py = bundle.positions[i * 3 + 1];
        const pz = bundle.positions[i * 3 + 2];
        const vx = camPos.x - px;
        const vy = camPos.y - py;
        const vz = camPos.z - pz;
        const vl = Math.hypot(vx, vy, vz) || 1;
        fs.tangent[0] = fs.frames.tangents[k * 3];
        fs.tangent[1] = fs.frames.tangents[k * 3 + 1];
        fs.tangent[2] = fs.frames.tangents[k * 3 + 2];
        fs.view[0] = vx / vl;
        fs.view[1] = vy / vl;
        fs.view[2] = vz / vl;
        const rgb = shadeFiberPoint(fs.tangent, sc.lightDir, fs.view, sc.params);
        fs.shades[i * 3] = rgb[0];
        fs.shades[i * 3 + 1] = rgb[1];
        fs.shades[i * 3 + 2] = rgb[2];
      }
    };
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
        computeBishopFramesInto(bundle.positions, start * 3, per, fs.frames);
        for (let k = 0; k < per; k++) {
          const i = start + k;
          const m = materialNormal(fs.frames, k, twist.phi[i], fs.m);
          const cx = bundle.positions[i * 3];
          const cy = bundle.positions[i * 3 + 1];
          const cz = bundle.positions[i * 3 + 2];
          fs.left[k * 3] = cx - half * m[0];
          fs.left[k * 3 + 1] = cy - half * m[1];
          fs.left[k * 3 + 2] = cz - half * m[2];
          fs.right[k * 3] = cx + half * m[0];
          fs.right[k * 3 + 1] = cy + half * m[1];
          fs.right[k * 3 + 2] = cz + half * m[2];
        }
        for (let k = 0; k < per - 1; k++) {
          put(fs.left[k * 3], fs.left[k * 3 + 1], fs.left[k * 3 + 2]);
          put(fs.right[k * 3], fs.right[k * 3 + 1], fs.right[k * 3 + 2]);
          put(fs.left[(k + 1) * 3], fs.left[(k + 1) * 3 + 1], fs.left[(k + 1) * 3 + 2]);
          put(fs.right[k * 3], fs.right[k * 3 + 1], fs.right[k * 3 + 2]);
          put(fs.right[(k + 1) * 3], fs.right[(k + 1) * 3 + 1], fs.right[(k + 1) * 3 + 2]);
          put(fs.left[(k + 1) * 3], fs.left[(k + 1) * 3 + 1], fs.left[(k + 1) * 3 + 2]);
        }
        if (scatter) computeShades(scatter, s);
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
        if (scatter) {
          computeBishopFramesInto(bundle.positions, start * 3, per, fs.frames);
          computeShades(scatter, s);
        }
      }
      attr.needsUpdate = true;
      lineGeometry.computeBoundingSphere();
    }
    // S2c: hair-scattering colors, recomputed per frame while
    // the scatter key is on (view dependent). The vertex order
    // matches each geometry's baked gradient order. Shades were
    // computed above from the same single frame computation.
    const colorGeo = ribbonGeometry ?? lineGeometry;
    if (scatter && colorGeo) {
      const colAttr = colorGeo.getAttribute('color') as THREE.BufferAttribute;
      const carr = colAttr.array as Float32Array;
      let v = 0;
      const putC = (i: number) => {
        carr[v * 3] = fs.shades[i * 3] * scatter.intensity;
        carr[v * 3 + 1] = fs.shades[i * 3 + 1] * scatter.intensity;
        carr[v * 3 + 2] = fs.shades[i * 3 + 2] * scatter.intensity;
        v++;
      };
      for (let s = 0; s < bundle.strandStart.length; s++) {
        const start = bundle.strandStart[s];
        if (ribbonGeometry) {
          for (let k = 0; k < per - 1; k++) {
            putC(start + k); putC(start + k); putC(start + k + 1);
            putC(start + k); putC(start + k + 1); putC(start + k + 1);
          }
        } else {
          for (let k = 0; k < per - 1; k++) {
            putC(start + k); putC(start + k + 1);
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
