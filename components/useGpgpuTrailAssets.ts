import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { ParticleConfig } from "../types";
import { MAX_TRAIL, RIBBON_FRAG, RIBBON_VERT, TRAIL_FRAG, TRAIL_VERT, TUBE_FRAG, TUBE_SIDES, TUBE_VERT } from "./gpgpuShaders";
import { makeRT } from "./gpgpuAssetShared";
import { trailAuxActive } from "../lib/trailAux";

export function useGpgpuTrailAssets(config: ParticleConfig, texSize: number) {
  // Trail mechanism (stage 4, S6): in 'aux' trail mode the
  // history ring is never built — the trail lives in the Aux
  // pool instead (design §0: the ring is MAX_TRAIL ×
  // texSize^2 RGBA-float targets, ≈16 MB at texSize 256,
  // freed while the Aux mode is selected). The materials and
  // geometries below stay allocated (plain JS objects, no
  // GPU targets) and simply never render: the routing plans
  // close the history draws in 'aux' mode, pushTrailFrame
  // records nothing, and syncVisualUniforms skips the ring
  // while it is empty. In 'history' mode (the default) the
  // ring is built exactly as before.
  const auxTrail = trailAuxActive(config);
  const trailRTs = useMemo(
    () => (auxTrail ? [] : Array.from({ length: MAX_TRAIL }, () => makeRT(texSize))),
    [texSize, auxTrail],
  );

  const trailMats = useMemo(() => Array.from({ length: MAX_TRAIL }, () => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:       { value: null },
      uVelTex:       { value: null },
      uColor:        { value: new THREE.Color(config.gpgpuColor) },
      uSize:         { value: config.gpgpuSize },
      uAlpha:        { value: 0 },
      uRingOffsetZ:  { value: 0 },
      uVelocityScale:{ value: config.gpgpuTrailVelocityScale },
      uKuramotoEnabled:   { value: config.gpgpuKuramotoEnabled },
      uKuramotoInfluence: { value: config.gpgpuKuramotoInfluence },
    },
    vertexShader: TRAIL_VERT, fragmentShader: TRAIL_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  })), []);

  const trailHead = useRef(0);

  const ribbonGeo = useMemo(() => {
    const N = texSize * texSize;
    const geo = new THREE.BufferGeometry();
    const texCoords = new Float32Array(N * 4 * 2);
    const sides     = new Float32Array(N * 4);
    const isBArr    = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      const u = ((i % texSize) + 0.5) / texSize;
      const v = (Math.floor(i / texSize) + 0.5) / texSize;
      const b = i * 4;
      for (let j = 0; j < 4; j++) { texCoords[(b + j) * 2] = u; texCoords[(b + j) * 2 + 1] = v; }
      sides[b]   = -1; sides[b+1]   = 1; sides[b+2]   = -1; sides[b+3]   = 1;
      isBArr[b]  =  0; isBArr[b+1]  = 0; isBArr[b+2]  =  1; isBArr[b+3]  = 1;
    }
    const indices = new Uint32Array(N * 6);
    for (let i = 0; i < N; i++) {
      const b = i * 4, bi = i * 6;
      indices[bi]   = b;   indices[bi+1] = b+2; indices[bi+2] = b+1;
      indices[bi+3] = b+1; indices[bi+4] = b+2; indices[bi+5] = b+3;
    }
    geo.setAttribute('aTexCoord', new THREE.BufferAttribute(texCoords, 2));
    geo.setAttribute('aSide',     new THREE.BufferAttribute(sides, 1));
    geo.setAttribute('aIsB',      new THREE.BufferAttribute(isBArr, 1));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    return geo;
   
  }, [texSize]);

  const ribbonMats = useMemo(() => Array.from({ length: MAX_TRAIL - 1 }, () => new THREE.ShaderMaterial({
    uniforms: {
      uPosTexA:   { value: null },
      uPosTexB:   { value: null },
      uVelTex:    { value: null },
      uKuramotoEnabled:   { value: config.gpgpuKuramotoEnabled },
      uKuramotoInfluence: { value: config.gpgpuKuramotoInfluence },
      uColor:     { value: new THREE.Color(config.gpgpuColor) },
      uWidth:     { value: config.gpgpuRibbonWidth },
      uAlpha:     { value: 0 },
      uRingOffsetZ: { value: 0 },
      uTaper:     { value: config.gpgpuRibbonTaper },
      uMaxSegLen: { value: config.gpgpuRibbonMaxSegLen },
    },
    vertexShader: RIBBON_VERT, fragmentShader: RIBBON_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  })), []);

  const tubeGeo = useMemo(() => {
    const N = texSize * texSize;
    const geo = new THREE.BufferGeometry();
    // #545 (u41c-tubework-reduction): index-only geometry. The
    // tube vertex shader derives aTexCoord / aTubeSide / aIsB
    // from gl_VertexID (they were a pure function of the vertex
    // index), so the three attribute buffers are no longer
    // built or uploaded: at texSize 1024 that removes ~470 MB
    // of resident buffers per generation and the per-frame
    // attribute reads over them. The index layout below is
    // unchanged (TUBE_SIDES * 6 = 48 indices per particle), so
    // the drawRange accounting in gpgpuVisualUpdates and the
    // drawn triangle set are untouched.
    const vertsPerParticle = TUBE_SIDES * 2;
    const indicesPerParticle = TUBE_SIDES * 6;
    const indices = new Uint32Array(N * indicesPerParticle);
    for (let i = 0; i < N; i++) {
      const base = i * vertsPerParticle;
      const bi   = i * indicesPerParticle;
      for (let s = 0; s < TUBE_SIDES; s++) {
        const s1 = (s + 1) % TUBE_SIDES;
        const ii = bi + s * 6;
        indices[ii]   = base + s;              indices[ii+1] = base + TUBE_SIDES + s;
        indices[ii+2] = base + s1;             indices[ii+3] = base + s1;
        indices[ii+4] = base + TUBE_SIDES + s; indices[ii+5] = base + TUBE_SIDES + s1;
      }
    }
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    return geo;
   
  }, [texSize]);

  const tubeMats = useMemo(() => Array.from({ length: MAX_TRAIL - 1 }, () => new THREE.ShaderMaterial({
    uniforms: {
      uPosTexA:    { value: null },
      uPosTexB:    { value: null },
      uVelTex:     { value: null },
      uKuramotoEnabled:   { value: config.gpgpuKuramotoEnabled },
      uKuramotoInfluence: { value: config.gpgpuKuramotoInfluence },
      uColor:      { value: new THREE.Color(config.gpgpuColor) },
      uTubeRadius: { value: config.gpgpuTubeRadius },
      uAlpha:      { value: 0 },
      uRingOffsetZ: { value: 0 },
      uTaper:      { value: 0.8 },
      uMaxSegLen:  { value: config.gpgpuRibbonMaxSegLen },
    },
    vertexShader: TUBE_VERT, fragmentShader: TUBE_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  })), []);

  // Dispose the texSize-sized GPU resources when they are replaced (a
  // gpgpuCount change rebuilds them at a new texSize) or on unmount. The
  // runtime hook already disposed its simulation targets the same way;
  // without this, every generation stayed resident — at texSize 1024
  // (e.g. Coverage 456) that is 16 float render targets (~256MB) plus the
  // tube/ribbon geometries (~0.5GB of buffers) per generation, which is
  // what degraded long sessions and poisoned subsequent presets.
  useEffect(() => () => {
    trailRTs.forEach((rt) => rt.dispose());
  }, [trailRTs]);
  useEffect(() => () => {
    ribbonGeo.dispose();
  }, [ribbonGeo]);
  useEffect(() => () => {
    tubeGeo.dispose();
  }, [tubeGeo]);

  return {
    trailRTs,
    trailMats,
    trailHead,
    ribbonGeo,
    ribbonMats,
    tubeGeo,
    tubeMats,
  };
}
