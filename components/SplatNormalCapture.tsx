import React from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import {
  getSplatNormalDrawSupply,
  setSplatNormalSource,
} from '../lib/splatNormals';

// Splat normal capture (WC-KI9P2 SVGF2 — the SVGF stage's
// second stage): the mirror draw that derives the splat
// plane normals the minimal form deferred
// (foundation-impl/ki9-svgf/PREMISE_CHECK.md premise #7).
//
// Mount discipline is the identity guarantee (the Phase 16
// depth-base pattern): AppScene mounts this component ONLY
// while the SVGF key stands (svgfOn). At the default off it
// never mounts, no target exists, the store stays null and
// the render is unchanged.
//
// The frame body follows the OIT accumulation capture's
// form: a private scene holds one mirror mesh built from
// the draw supply the assets hook publishes
// (lib/splatNormals.ts) — the normal variant material over
// the main splat draw's geometry, sharing the main draw's
// uniform dictionary, so the bindings the scene loop wrote
// are read verbatim and this component writes nothing into
// the dictionary. The variant writes (normal · strength ·
// w, w) per fragment with the Gaussian weight w, and the
// target accumulates with ONE / ONE custom blending (the
// OIT capture's discipline: THREE's AdditiveBlending would
// multiply the source by its alpha, which the weighted sum
// must not do — the factors are set on the material where
// the supply is created). The published texel decodes as
// rgb/a = the coverage-averaged strength-weighted normal
// (lib/splatNormals.ts splatNormalGuideWeight is the
// consumer-side twin).
//
// Reach (recorded): only the pool form's splat draw is
// mirrored — the columns form keeps its independent path
// (the OIT accumulation's K6-5 reach, inherited); with the
// splat draw inactive or in columns form the store stays
// null and the stage runs without the normal guide. The
// capture mounts ahead of the GPGPU system in the scene
// graph (the SceneDepthCapture / OIT discipline), so the
// mirror draw reads the previous completed frame's state.

const NORMAL_CLEAR = new THREE.Color(0, 0, 0);

function makeNormalTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
    type: THREE.HalfFloatType,
  });
}

export const SplatNormalCapture: React.FC = () => {
  const gl = useThree((state) => state.gl);
  const targetRef = React.useRef<THREE.WebGLRenderTarget | null>(null);
  const sceneRef = React.useRef<THREE.Scene | null>(null);
  const meshRef = React.useRef<THREE.Mesh | null>(null);
  const clearColorRef = React.useRef<THREE.Color | null>(null);

  useFrame(({ camera }) => {
    const size = gl.getDrawingBufferSize(new THREE.Vector2());
    if (size.x <= 0 || size.y <= 0) {
      setSplatNormalSource(null);
      return;
    }
    const supply = getSplatNormalDrawSupply();
    if (!supply || !supply.splatActive || supply.splatForm !== 'pool') {
      setSplatNormalSource(null);
      return;
    }
    let target = targetRef.current;
    if (!target) {
      target = makeNormalTarget(size.x, size.y);
      targetRef.current = target;
    } else if (target.width !== size.x || target.height !== size.y) {
      target.setSize(size.x, size.y);
    }
    if (!sceneRef.current) sceneRef.current = new THREE.Scene();
    const scene = sceneRef.current;
    if (!meshRef.current) {
      const obj = new THREE.Mesh(supply.splatGeometry, supply.splatMaterial);
      obj.frustumCulled = false;
      scene.add(obj);
      meshRef.current = obj;
    }
    meshRef.current.geometry = supply.splatGeometry;
    meshRef.current.material = supply.splatMaterial;
    if (!clearColorRef.current) clearColorRef.current = new THREE.Color(0, 0, 0);

    const prevTarget = gl.getRenderTarget();
    const prevClearColor = gl.getClearColor(clearColorRef.current);
    const prevClearAlpha = gl.getClearAlpha();
    gl.setRenderTarget(target);
    gl.setClearColor(NORMAL_CLEAR, 0);
    gl.clear(true, false, false);
    gl.render(scene, camera);
    gl.setRenderTarget(prevTarget);
    gl.setClearColor(prevClearColor, prevClearAlpha);

    setSplatNormalSource({ texture: target.texture });
  });

  React.useEffect(() => () => {
    setSplatNormalSource(null);
    targetRef.current?.dispose();
    targetRef.current = null;
    sceneRef.current = null;
    meshRef.current = null;
  }, []);

  return null;
};
