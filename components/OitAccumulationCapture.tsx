import React from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import {
  noteOitCaptureFrame,
  noteOitCapturePublished,
  noteOitCaptureSkip,
  oitTargetSize,
  probeOitFloatSupport,
  setOitCompositeSource,
} from '../lib/oitComposite';
import { resolveEffectiveTierSync } from '../lib/gpuTier';
import { useSceneDepthSource, type SceneDepthSource } from '../lib/sceneDepth';

// Weighted Blended OIT accumulation base (Wave C, foundation
// item 6, stage 1 — K6-2 / K6-3 / K6-7 stage-1 part).
//
// Mount discipline is the identity guarantee (the Phase 16
// depth-base pattern): AppScene mounts this component ONLY
// while gpgpuOitEnabled stands. At the default off it never
// mounts, no target exists, the store stays null and the
// render is unchanged.
//
// What stage 1 does: allocate the two RGBA16F targets
// (weighted colour sum + revealage), follow the drawing
// buffer size every frame under the tier pixel cap (the
// DynRes controller moves the buffer size, so the check is
// per-frame — the SceneDepthCapture discipline), clear them
// and publish them through lib/oitComposite.ts. The private
// scene is EMPTY in stage 1: the accumulation draws (the
// points / splat variant materials of stage 2, K6-4) will be
// added to it then. Nobody reads the store yet, so the main
// render's appearance cannot change in this stage.
//
// Capability gate (K6-3): RGBA16F rendering is extension-
// gated even on WebGL2. On the first frame the REAL renderer
// context is probed once; with neither EXT_color_buffer_
// half_float nor EXT_color_buffer_float the targets are never
// allocated, the store stays null and the skip reason is left
// in the lib diag state — consumers read null as "legacy
// sorted composite" (the decided fallback; an RGBA8
// accumulation is deliberately not a fallback, its dynamic
// range would split the picture by device).
//
// Depth source (K6-7 stage-1 part): the capture subscribes
// to the scene depth source and holds it for the stage-2
// variant materials (the Pyro pattern: occlusion where a
// source exists, legacy where it does not). Holding only in
// this stage — no uniform is fed yet. Recorded precision
// wall, inherited from the depth base: the depth capture
// holds only depth-writing opaque draws; particles and
// volumes (depthWrite: false) never appear on the occluding
// side, so OIT occlusion is limited to that range and
// particle-vs-particle ordering stays the weight's own job.

const OIT_ACCUM_CLEAR = new THREE.Color(0, 0, 0);
const OIT_REVEAL_CLEAR = new THREE.Color(0, 0, 0);

function makeOitTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
    type: THREE.HalfFloatType,
  });
}

export const OitAccumulationCapture: React.FC = () => {
  const gl = useThree((state) => state.gl);
  const accumRef = React.useRef<THREE.WebGLRenderTarget | null>(null);
  const revealRef = React.useRef<THREE.WebGLRenderTarget | null>(null);
  const sceneRef = React.useRef<THREE.Scene | null>(null);
  const floatSupportRef = React.useRef<boolean | null>(null);
  const clearColorRef = React.useRef<THREE.Color | null>(null);

  // K6-7 (stage-1 part): hold the scene depth source for the
  // stage-2 variant materials. Subscription only — the value
  // is not consumed yet.
  const depthSource = useSceneDepthSource();
  const depthSourceRef = React.useRef<SceneDepthSource | null>(null);
  depthSourceRef.current = depthSource;

  const ensureTargets = React.useCallback((width: number, height: number): { accum: THREE.WebGLRenderTarget; reveal: THREE.WebGLRenderTarget } => {
    let accum = accumRef.current;
    let reveal = revealRef.current;
    if (!accum || !reveal) {
      accum = makeOitTarget(width, height);
      reveal = makeOitTarget(width, height);
      accumRef.current = accum;
      revealRef.current = reveal;
    } else if (accum.width !== width || accum.height !== height) {
      accum.setSize(width, height);
      reveal.setSize(width, height);
    }
    return { accum, reveal };
  }, []);

  useFrame(({ camera }) => {
    noteOitCaptureFrame();
    if (floatSupportRef.current === null) {
      floatSupportRef.current = probeOitFloatSupport(gl.getContext()).supported;
    }
    if (!floatSupportRef.current) {
      noteOitCaptureSkip('float-unsupported');
      return;
    }
    const size = gl.getDrawingBufferSize(new THREE.Vector2());
    if (size.x <= 0 || size.y <= 0) {
      noteOitCaptureSkip('bad-buffer');
      return;
    }
    const target = oitTargetSize(size.x, size.y, resolveEffectiveTierSync());
    const { accum, reveal } = ensureTargets(target.width, target.height);

    if (!sceneRef.current) sceneRef.current = new THREE.Scene();
    const emptyScene = sceneRef.current;
    if (!clearColorRef.current) clearColorRef.current = new THREE.Color(0, 0, 0);

    const prevTarget = gl.getRenderTarget();
    const prevClearColor = gl.getClearColor(clearColorRef.current);
    const prevClearAlpha = gl.getClearAlpha();

    // Accumulation target: cleared to (0, 0, 0, 0) — the
    // weighted sums start at zero.
    gl.setRenderTarget(accum);
    gl.setClearColor(OIT_ACCUM_CLEAR, 0);
    gl.clear(true, false, false);
    gl.render(emptyScene, camera);
    // Revealage target: cleared to (0, 0, 0, 1) — alpha 1 is
    // "nothing covered yet" (the isolated verification's
    // clear value).
    gl.setRenderTarget(reveal);
    gl.setClearColor(OIT_REVEAL_CLEAR, 1);
    gl.clear(true, false, false);
    gl.render(emptyScene, camera);

    gl.setRenderTarget(prevTarget);
    gl.setClearColor(prevClearColor, prevClearAlpha);

    setOitCompositeSource({
      accumTexture: accum.texture,
      revealTexture: reveal.texture,
      width: accum.width,
      height: accum.height,
      scale: target.scale,
    });
    noteOitCapturePublished();
  });

  React.useEffect(() => () => {
    setOitCompositeSource(null);
    accumRef.current?.dispose();
    revealRef.current?.dispose();
    accumRef.current = null;
    revealRef.current = null;
    sceneRef.current = null;
  }, []);

  return null;
};
