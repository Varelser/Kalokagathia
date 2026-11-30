import React from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import {
  getOitCaptureDiag,
  getOitCompositeSource,
  getOitDrawSupply,
  noteOitCaptureFrame,
  noteOitCapturePublished,
  noteOitCaptureSkip,
  oitDepthRange,
  oitOcclusionSoftness,
  oitTargetSize,
  probeOitFloatSupport,
  resolveOitAccumulatedDraws,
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
//
// Stage 2 (K6-4 / K6-7 / K6-8 / K6-9) extends the frame body:
// the private scene now holds two mirror draws (points +
// pool-form splat) built from the draw supply the assets hook
// publishes (lib/oitComposite.ts) — variant materials sharing
// the main draws' uniform dictionaries, so the scene loop's
// per-frame bindings are read verbatim and this component
// only feeds the OIT entries (centre depth / radius / weight
// scale / scene depth) and switches each variant between the
// two passes (uOitMode + blending: accumulation ONE/ONE,
// revealage ZERO/ONE_MINUS_SRC_COLOR — the isolated
// verification's factors). A draw accumulates only while it
// is active in the render plan AND Normal-blended (additive
// draws are already order-independent and stay legacy, K6-4)
// — and the published source names exactly the draws that
// accumulated, so the render outputs hide those main draws
// and show the composite quad on the same frames. The draws
// read the previous completed frame's state (this capture
// mounts ahead of the GPGPU system in the scene graph — the
// SceneDepthCapture / ParticleVelocityCapture discipline).
// Diag (K6-9): under ?diag=1 the component also installs the
// sibling surface window.__kaloOitDiag (the GPGPU system's
// hook table in sceneGpgpuSystem.tsx is NOT touched) whose
// captureOitStats() reads the two targets back and reports
// their aggregate state.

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

/** Feed the OIT uniform entries of one shared dictionary
 *  (guarded writes, the gpgpuVisualUpdates discipline — the
 *  entries exist from material creation, the guards keep a
 *  future dictionary change from ever throwing here). */
function feedOitUniforms(
  uniforms: Record<string, { value: unknown }>,
  args: {
    centerViewDepth: number;
    radius: number;
    weightScale: number;
    depthSource: SceneDepthSource | null;
    fallbackNear: number;
    fallbackFar: number;
    width: number;
    height: number;
  },
): void {
  if (uniforms.uOitCenterDepth) uniforms.uOitCenterDepth.value = args.centerViewDepth;
  if (uniforms.uOitRadius) uniforms.uOitRadius.value = args.radius;
  if (uniforms.uOitWeightScale) uniforms.uOitWeightScale.value = args.weightScale;
  if (uniforms.uOitSceneDepth) uniforms.uOitSceneDepth.value = args.depthSource ? args.depthSource.texture : null;
  if (uniforms.uOitDepthReady) uniforms.uOitDepthReady.value = args.depthSource ? 1 : 0;
  if (uniforms.uOitCamNear) uniforms.uOitCamNear.value = args.depthSource ? args.depthSource.near : args.fallbackNear;
  if (uniforms.uOitCamFar) uniforms.uOitCamFar.value = args.depthSource ? args.depthSource.far : args.fallbackFar;
  if (uniforms.uOitResolution) (uniforms.uOitResolution.value as THREE.Vector2).set(args.width, args.height);
  if (uniforms.uOitDepthSoftness) uniforms.uOitDepthSoftness.value = oitOcclusionSoftness(args.radius);
}

/** Switch one accumulation variant material to a pass:
 *  mode 0 = accumulation (ONE / ONE), mode 1 = revealage
 *  (ZERO / ONE_MINUS_SRC_COLOR) — the isolated verification's
 *  blend factors, as explicit custom blending (THREE's
 *  AdditiveBlending would multiply the source by its alpha,
 *  which the accumulation sum must not do). */
function setOitPassMode(material: THREE.ShaderMaterial, mode: 0 | 1): void {
  material.blending = THREE.CustomBlending;
  material.blendEquation = THREE.AddEquation;
  if (mode === 0) {
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneFactor;
  } else {
    material.blendSrc = THREE.ZeroFactor;
    material.blendDst = THREE.OneMinusSrcColorFactor;
  }
  if (material.uniforms.uOitMode) material.uniforms.uOitMode.value = mode;
}

export const OitAccumulationCapture: React.FC = () => {
  const gl = useThree((state) => state.gl);
  const accumRef = React.useRef<THREE.WebGLRenderTarget | null>(null);
  const revealRef = React.useRef<THREE.WebGLRenderTarget | null>(null);
  const sceneRef = React.useRef<THREE.Scene | null>(null);
  const pointsObjRef = React.useRef<THREE.Points | null>(null);
  const splatObjRef = React.useRef<THREE.Mesh | null>(null);
  const forwardRef = React.useRef<THREE.Vector3 | null>(null);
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
    const scene = sceneRef.current;
    if (!clearColorRef.current) clearColorRef.current = new THREE.Color(0, 0, 0);

    // Stage 2: resolve this frame's accumulation set and
    // feed the OIT uniforms. The variant materials share the
    // main draws' dictionaries, so the bindings the scene
    // loop wrote last frame are already in place; only the
    // OIT entries are written here.
    const supply = getOitDrawSupply();
    const accumulated = resolveOitAccumulatedDraws(supply, THREE.NormalBlending);
    if (supply) {
      if (!forwardRef.current) forwardRef.current = new THREE.Vector3();
      const forward = camera.getWorldDirection(forwardRef.current);
      const range = oitDepthRange(camera.position, forward, supply.bounceRadius);
      const persp = camera as THREE.PerspectiveCamera;
      const feedArgs = {
        centerViewDepth: range.centerViewDepth,
        radius: range.radius,
        weightScale: supply.weightScale,
        depthSource: depthSourceRef.current,
        fallbackNear: typeof persp.near === 'number' ? persp.near : 0.1,
        fallbackFar: typeof persp.far === 'number' ? persp.far : 10000,
        width: accum.width,
        height: accum.height,
      };
      feedOitUniforms(supply.pointsMaterial.uniforms as Record<string, { value: unknown }>, feedArgs);
      feedOitUniforms(supply.splatMaterial.uniforms as Record<string, { value: unknown }>, feedArgs);

      // Mirror draws in the private scene (the
      // ParticleVelocityCapture form): geometry / material
      // follow the supply, visibility follows the frame's
      // accumulation set. The geometries are the main draws'
      // own objects, so the LOD draw range the scene loop
      // maintains applies to the accumulation verbatim.
      if (!pointsObjRef.current) {
        const obj = new THREE.Points(supply.pointsGeometry, supply.pointsMaterial);
        obj.frustumCulled = false;
        scene.add(obj);
        pointsObjRef.current = obj;
      }
      pointsObjRef.current.geometry = supply.pointsGeometry;
      pointsObjRef.current.material = supply.pointsMaterial;
      pointsObjRef.current.visible = accumulated.points;
      if (!splatObjRef.current) {
        const obj = new THREE.Mesh(supply.splatGeometry, supply.splatMaterial);
        obj.frustumCulled = false;
        scene.add(obj);
        splatObjRef.current = obj;
      }
      splatObjRef.current.geometry = supply.splatGeometry;
      splatObjRef.current.material = supply.splatMaterial;
      splatObjRef.current.visible = accumulated.splat;
    }

    const prevTarget = gl.getRenderTarget();
    const prevClearColor = gl.getClearColor(clearColorRef.current);
    const prevClearAlpha = gl.getClearAlpha();

    // Accumulation pass: cleared to (0, 0, 0, 0) — the
    // weighted sums start at zero — then the visible mirror
    // draws add (col * a * W, a * W) with ONE / ONE blending.
    if (supply) {
      setOitPassMode(supply.pointsMaterial, 0);
      setOitPassMode(supply.splatMaterial, 0);
    }
    gl.setRenderTarget(accum);
    gl.setClearColor(OIT_ACCUM_CLEAR, 0);
    gl.clear(true, false, false);
    gl.render(scene, camera);
    // Revealage pass: cleared to (0, 0, 0, 1) — alpha 1 is
    // "nothing covered yet" (the isolated verification's
    // clear value) — then the same draws multiply the alpha
    // channel by (1 - a) per fragment (ZERO /
    // ONE_MINUS_SRC_COLOR).
    if (supply) {
      setOitPassMode(supply.pointsMaterial, 1);
      setOitPassMode(supply.splatMaterial, 1);
    }
    gl.setRenderTarget(reveal);
    gl.setClearColor(OIT_REVEAL_CLEAR, 1);
    gl.clear(true, false, false);
    gl.render(scene, camera);

    gl.setRenderTarget(prevTarget);
    gl.setClearColor(prevClearColor, prevClearAlpha);

    setOitCompositeSource({
      accumTexture: accum.texture,
      revealTexture: reveal.texture,
      width: accum.width,
      height: accum.height,
      scale: target.scale,
      points: accumulated.points,
      splat: accumulated.splat,
    });
    noteOitCapturePublished();
  });

  // K6-9 diag AOV: under ?diag=1, expose the accumulation
  // targets' aggregate state on the sibling surface
  // window.__kaloOitDiag (installed here, NOT in the GPGPU
  // system's hook table). captureOitStats reads both targets
  // back (strided — aggregates only) and reports means, the
  // covered fraction, and the lib diag counters.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('diag') !== '1') return;
    const hook = {
      captureOitStats: () => {
        const diag = getOitCaptureDiag();
        const source = getOitCompositeSource();
        const accum = accumRef.current;
        const reveal = revealRef.current;
        if (!accum || !reveal || !source) {
          return { available: false, diag, source: null };
        }
        try {
          const width = accum.width;
          const height = accum.height;
          const total = width * height;
          const stride = Math.max(1, Math.floor(total / 65536));
          const readStats = (target: THREE.WebGLRenderTarget) => {
            const buf = new Uint16Array(total * 4);
            gl.readRenderTargetPixels(target, 0, 0, width, height, buf);
            let r = 0, g = 0, b = 0, a = 0, covered = 0, n = 0;
            for (let p = 0; p < total; p += stride) {
              const i = p * 4;
              r += THREE.DataUtils.fromHalfFloat(buf[i]);
              g += THREE.DataUtils.fromHalfFloat(buf[i + 1]);
              b += THREE.DataUtils.fromHalfFloat(buf[i + 2]);
              const av = THREE.DataUtils.fromHalfFloat(buf[i + 3]);
              a += av;
              if (av < 0.999) covered += 1;
              n += 1;
            }
            return { mean: [r / n, g / n, b / n, a / n], coveredFraction: covered / n, samples: n };
          };
          const accumStats = readStats(accum);
          const revealStats = readStats(reveal);
          return {
            available: true,
            width,
            height,
            scale: source.scale,
            points: source.points === true,
            splat: source.splat === true,
            accumMean: accumStats.mean,
            revealMeanAlpha: revealStats.mean[3],
            coveredFraction: revealStats.coveredFraction,
            diag,
          };
        } catch (e) {
          return { available: true, readbackError: String(e).slice(0, 200), diag };
        }
      },
    };
    const win = window as unknown as { __kaloOitDiag?: typeof hook };
    win.__kaloOitDiag = hook;
    return () => {
      delete win.__kaloOitDiag;
    };
  }, [gl]);

  React.useEffect(() => () => {
    setOitCompositeSource(null);
    accumRef.current?.dispose();
    revealRef.current?.dispose();
    accumRef.current = null;
    revealRef.current = null;
    sceneRef.current = null;
    pointsObjRef.current = null;
    splatObjRef.current = null;
  }, []);

  return null;
};
