// FLIP 3D Reseeding (Golden Showcase GS-06): the live WebGL
// runner for the deterministic particle redistribution
// designed in works-gs06 RESEED_DESIGN and pinned by the
// CLAIM_TRIAL prototype. Called from sceneGpgpuSystem right
// after runFlip3dPasses, inside the same WebGL-route guard,
// so it acts on the step that just finished: the projected
// field is complete (atlas merge done) and the reseated
// distribution is what the next step's P2G reads.
//
// Structural absence is the OFF contract: while reseeding is
// disabled, while the frame did not step, on non-opportunity
// steps and on guard-suppressed opportunities this function
// draws nothing at all, so the default-off path stays
// bit-identical to the product without reseeding.
//
// Firing sequence (the plan's P1..P5): count splat -> deficit
// derivation -> JS totals readback (the move cap M) -> claim
// state init -> threshold search (binary search by counting
// splats) -> pre-selection + fill election -> target claim ->
// acceptance election rounds -> accepted count -> (only when
// the cap binds) cap threshold search + cap fill + cap final
// -> position/velocity write-back into the frame's posIn /
// velIn targets. The firing guard accumulates its D quantity
// on every stepped frame (GPU diff + reduction, two scalars
// read back) and judges on the JS side over a 40-step window
// (form F1 of GUARD_REDESIGN: opportunities before the first
// closed window are never suppressed; a suppression does not
// advance the event counter, so the hash phase is preserved).

import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { pyroGridVelScale } from '../lib/pyroGrid';
import { registerGpuState, renderTargetBytes, unregisterGpuState } from '../lib/gpuStateAccounting';
import { FLIP3D_RESEED_ACCOUNTING_PREFIX } from '../lib/flip3dQuantityB';
import { flip3dCurrentVelTexture, type Flip3dTargets } from './gpgpuFlip3dPasses';

// The guard's window length and threshold are mechanism
// constants fixed by the GS-06 addendum approval (the D-bar
// 40-step single form) — deliberately NOT config keys.
//
// THETA_D premise block (FIX-R2-GS-GUARD, review 2 GS-4):
// the threshold's derivation premises are named constants
// below, so the dependency is checkable in code and pinned
// by test, not only stated in prose. THETA_D itself — the
// value the suppression comparison reads — is the
// unchanged literal and is NOT recomputed from the premise
// constants at runtime: the two recorded computations
// agree to 1.1e-19 (the stage C4 record's figure), not
// bit-for-bit, and the placed value is the record-form
// midpoint exactly.
//
// Derivation (GS-06 recalibration, stage C4;
// RECAL_C4_THETA_DERIVATION section 4): the live
// separation band fixed the EXECUTION-form value
// FLIP3D_RESEED_GUARD_THETA_D_EXEC (cells/s; the
// Σd_all / 32768 form). On this file's comparison scale
// (P units per mask cell) the value is the execution form
// divided by the readback bridge
// FLIP3D_RESEED_GUARD_READBACK_DIVISOR (the records
// equate it to 60 / 14.0625), and it independently equals
// the midpoint of the record-form band
// [0.00017751750638126396, 0.0016828162624733523].
//
// PREMISE: the conversion lands on this scale only while
// the live mask denominator is
// FLIP3D_RESEED_GUARD_MASK_CELLS (32768), which is a
// consequence of the w = 1 P2G base. If that base ever
// disappears and the mask cell count changes, THETA_D
// must be re-derived; the EXEC value is fixed by the
// band's own definition and carries no denominator
// dependency — the dependency rides on the conversion
// alone. The compared quantity itself
// (dNow = sums[0] / sums[1]) divides by the readback's
// own mask count and is not fixed to 32768.
export const FLIP3D_RESEED_GUARD_WINDOW = 40;
export const FLIP3D_RESEED_GUARD_THETA_D = 0.0009301668844273081;
/** Stage C4 execution-form derivation (cells/s). */
export const FLIP3D_RESEED_GUARD_THETA_D_EXEC = 0.003968715140779463;
/** Premise: the live mask-cell denominator under the
 * w = 1 P2G base. */
export const FLIP3D_RESEED_GUARD_MASK_CELLS = 32768;
/** Premise: the readback bridge divisor from the
 * execution form to this file's comparison scale (the
 * records equate it to 60 / 14.0625). */
export const FLIP3D_RESEED_GUARD_READBACK_DIVISOR = 4.26667;

export interface Flip3dReseedState {
  /** Firing event counter (the hash phase; advances only on
   * an actual firing, never on a suppression). */
  event: number;
  /** framesStepped value seen at the previous call. */
  lastFramesStepped: number;
  /** Enable-edge tracking: a re-enable restarts the guard's
   * accumulation (previous field + window) from empty. */
  wasEnabled: boolean;
  guardWasOn: boolean;
  hasPrev: boolean;
  /** D values ring, indexed by step % window; null = the
   * step's D was undefined (no previous field / no liquid). */
  dRing: (number | null)[];
  /** Stepped frames accumulated since the guard last
   * (re)started — the (re-)enable edge empties the ring and
   * resets this to 0, and every accumulation push advances
   * it. The suppression judgment waits until this reaches
   * the window length (FIX-R2-GS-RESEED): the window that
   * closes is then always fully accumulated since the
   * restart, matching the mirror's form F1, whose step
   * counter IS the accumulation age. The absolute step
   * number cannot express this after a mid-scene restart,
   * because framesStepped keeps counting across the edge
   * while the ring restarts empty. */
  guardAge: number;
}

export const createFlip3dReseedState = (): Flip3dReseedState => ({
  event: 0,
  lastFramesStepped: -1,
  wasEnabled: false,
  guardWasOn: false,
  hasPrev: false,
  dRing: new Array<number | null>(FLIP3D_RESEED_GUARD_WINDOW).fill(null),
  guardAge: 0,
});

export interface Flip3dReseedTargets {
  texSize: number;
  // Atlas-sized.
  count: THREE.WebGLRenderTarget;
  deficit: THREE.WebGLRenderTarget;
  tauStateA: THREE.WebGLRenderTarget;
  tauStateB: THREE.WebGLRenderTarget;
  tauMid: THREE.WebGLRenderTarget;
  tauCount: THREE.WebGLRenderTarget;
  tauFinal: THREE.WebGLRenderTarget;
  fill: THREE.WebGLRenderTarget;
  claimHi: THREE.WebGLRenderTarget;
  claimLo: THREE.WebGLRenderTarget;
  claimP: THREE.WebGLRenderTarget;
  prevVel: THREE.WebGLRenderTarget;
  guardWork: THREE.WebGLRenderTarget;
  // Particle-sized claim state (ping-ponged by the runner).
  stateA: THREE.WebGLRenderTarget;
  stateB: THREE.WebGLRenderTarget;
  // 1x1 (cap search + counts).
  capTauStateA: THREE.WebGLRenderTarget;
  capTauStateB: THREE.WebGLRenderTarget;
  capTauMid: THREE.WebGLRenderTarget;
  capTauCount: THREE.WebGLRenderTarget;
  capTauFinal: THREE.WebGLRenderTarget;
  capFill: THREE.WebGLRenderTarget;
  accCount: THREE.WebGLRenderTarget;
  // 1x1 placeholder bound to elect samplers that must not
  // reference the stage's own draw target (feedback loop).
  dummy: THREE.WebGLRenderTarget;
  // Reduction chain from the atlas size down to 1x1.
  reduceChain: THREE.WebGLRenderTarget[];
}

export interface Flip3dReseedMaterials {
  flip3dReseedFillMat: THREE.ShaderMaterial;
  flip3dReseedCountMat: THREE.ShaderMaterial;
  flip3dReseedDeficitMat: THREE.ShaderMaterial;
  flip3dReseedTauInitMat: THREE.ShaderMaterial;
  flip3dReseedTauMidMat: THREE.ShaderMaterial;
  flip3dReseedTauUpdateMat: THREE.ShaderMaterial;
  flip3dReseedTauFinalMat: THREE.ShaderMaterial;
  flip3dReseedTauCountMat: THREE.ShaderMaterial;
  flip3dReseedStateInitMat: THREE.ShaderMaterial;
  flip3dReseedPreselectMat: THREE.ShaderMaterial;
  flip3dReseedFillSplatMat: THREE.ShaderMaterial;
  flip3dReseedFillMarkMat: THREE.ShaderMaterial;
  flip3dReseedClaimMat: THREE.ShaderMaterial;
  flip3dReseedElectMat: THREE.ShaderMaterial;
  flip3dReseedElectResolveMat: THREE.ShaderMaterial;
  flip3dReseedAccCountMat: THREE.ShaderMaterial;
  flip3dReseedCapInitMat: THREE.ShaderMaterial;
  flip3dReseedCapFinalMat: THREE.ShaderMaterial;
  flip3dReseedWritePosMat: THREE.ShaderMaterial;
  flip3dReseedWriteVelMat: THREE.ShaderMaterial;
  flip3dReseedGuardDiffMat: THREE.ShaderMaterial;
  flip3dReseedReduceMat: THREE.ShaderMaterial;
  flip3dReseedCopyMat: THREE.ShaderMaterial;
}

const makeReseedRT = (w: number, h: number) => new THREE.WebGLRenderTarget(w, h, {
  minFilter: THREE.NearestFilter,
  magFilter: THREE.NearestFilter,
  format: THREE.RGBAFormat,
  type: THREE.FloatType,
  wrapS: THREE.ClampToEdgeWrapping,
  wrapT: THREE.ClampToEdgeWrapping,
  depthBuffer: false,
  stencilBuffer: false,
});

/** Lazily allocate the reseed targets (atlas-sized from the
 * FLIP targets, particle-sized from the pool texSize) on the
 * first enabled call; recreated when the pool size changes. */
export function ensureFlip3dReseedTargets(
  targets: Flip3dTargets,
  texSize: number,
): Flip3dReseedTargets {
  if (targets.reseed && targets.reseed.texSize === texSize) return targets.reseed;
  if (targets.reseed) disposeFlip3dReseedTargets(targets);
  const aw = targets.atlasWidth;
  const ah = targets.atlasHeight;
  const chain: THREE.WebGLRenderTarget[] = [];
  let cw = aw;
  let ch = ah;
  while (cw > 1 || ch > 1) {
    cw = Math.max(1, Math.ceil(cw / 4));
    ch = Math.max(1, Math.ceil(ch / 4));
    chain.push(makeReseedRT(cw, ch));
  }
  targets.reseed = {
    texSize,
    count: makeReseedRT(aw, ah),
    deficit: makeReseedRT(aw, ah),
    tauStateA: makeReseedRT(aw, ah),
    tauStateB: makeReseedRT(aw, ah),
    tauMid: makeReseedRT(aw, ah),
    tauCount: makeReseedRT(aw, ah),
    tauFinal: makeReseedRT(aw, ah),
    fill: makeReseedRT(aw, ah),
    claimHi: makeReseedRT(aw, ah),
    claimLo: makeReseedRT(aw, ah),
    claimP: makeReseedRT(aw, ah),
    prevVel: makeReseedRT(aw, ah),
    guardWork: makeReseedRT(aw, ah),
    stateA: makeReseedRT(texSize, texSize),
    stateB: makeReseedRT(texSize, texSize),
    capTauStateA: makeReseedRT(1, 1),
    capTauStateB: makeReseedRT(1, 1),
    capTauMid: makeReseedRT(1, 1),
    capTauCount: makeReseedRT(1, 1),
    capTauFinal: makeReseedRT(1, 1),
    capFill: makeReseedRT(1, 1),
    accCount: makeReseedRT(1, 1),
    dummy: makeReseedRT(1, 1),
    reduceChain: chain,
  };
  // U4-1m (J-7, design §4-6): one entry per target, under
  // flip3d:reseed:*. Registered here, not with the other flip3d:*
  // faces, because this set has its own lifetime: it is built
  // lazily and rebuilt on a pool size change, while the FLIP
  // targets (affine pair included) are not (G3).
  for (const [role, target] of flip3dReseedTargetEntries(targets.reseed)) {
    registerGpuState(`${FLIP3D_RESEED_ACCOUNTING_PREFIX}${role}`, 'solver-state', renderTargetBytes(target));
  }
  return targets.reseed;
}

const RESEED_FACES = [
  'count', 'deficit', 'tauStateA', 'tauStateB', 'tauMid', 'tauCount',
  'tauFinal', 'fill', 'claimHi', 'claimLo', 'claimP', 'prevVel',
  'guardWork', 'stateA', 'stateB', 'capTauStateA', 'capTauStateB',
  'capTauMid', 'capTauCount', 'capTauFinal', 'capFill', 'accCount',
  'dummy',
] as const satisfies readonly (keyof Flip3dReseedTargets)[];

/** Every render target of one reseed set with its accounting
 * role: the list the disposal and the accounting share, so
 * neither can miss a face. The reduction chain's levels are
 * reduce0 (largest) onwards; their number follows the atlas. */
export function flip3dReseedTargetEntries(rt: Flip3dReseedTargets): [string, THREE.WebGLRenderTarget][] {
  return [
    ...RESEED_FACES.map((role): [string, THREE.WebGLRenderTarget] => [role, rt[role]]),
    ...rt.reduceChain.map((target, level): [string, THREE.WebGLRenderTarget] => [`reduce${level}`, target]),
  ];
}

export function disposeFlip3dReseedTargets(targets: Flip3dTargets): void {
  const rt = targets.reseed;
  if (!rt) return;
  for (const [role, target] of flip3dReseedTargetEntries(rt)) {
    target.dispose();
    unregisterGpuState(`${FLIP3D_RESEED_ACCOUNTING_PREFIX}${role}`);
  }
  targets.reseed = null;
}

export interface Flip3dReseedRunArgs {
  config: ParticleConfig;
  targets: Flip3dTargets;
  materials: Flip3dReseedMaterials;
  simMesh: THREE.Mesh;
  gl: THREE.WebGLRenderer;
  simScene: THREE.Scene;
  simCamera: THREE.Camera;
  /** The FLIP points object (texel-UV geometry); its material
   * is swapped per splat draw and restored on exit. */
  splatPoints: THREE.Points;
  /** This frame's ping-pong: posIn/velIn are the stale pair
   * (already consumed by the main pass — the write targets),
   * posOut/velOut hold the frame-end state (the read side). */
  posIn: THREE.WebGLRenderTarget;
  posOut: THREE.WebGLRenderTarget;
  velIn: THREE.WebGLRenderTarget;
  velOut: THREE.WebGLRenderTarget;
  texSize: number;
}

/**
 * Run the reseed firing (and the guard's per-step
 * accumulation) for the FLIP 3D step that just completed.
 * Returns fired=true only when the write-back passes ran —
 * the caller then keeps this frame's ping-pong orientation
 * (the reseated state lives in the posIn/velIn targets).
 */
export function runFlip3dReseedPasses(args: Flip3dReseedRunArgs): { fired: boolean } {
  const { config, targets, materials: M, simMesh, gl, simScene, simCamera, splatPoints } = args;
  const { posIn, posOut, velIn, velOut, texSize } = args;
  const state = targets.reseedState;
  if (!config.gpgpuFlipReseedEnabled) {
    state.wasEnabled = false;
    state.guardWasOn = false;
    return { fired: false };
  }
  // A step must have completed since the previous call;
  // framesStepped is the step counter (absolute step numbers
  // drive the interval phase and the guard window). The > 0
  // term keeps a never-stepped target set (framesStepped 0)
  // from being mistaken for a completed step 0.
  if (targets.framesStepped <= 0 || targets.framesStepped === state.lastFramesStepped) return { fired: false };
  const step = targets.framesStepped;
  state.lastFramesStepped = step;
  const rt = ensureFlip3dReseedTargets(targets, texSize);
  const guardEnabled = !!config.gpgpuFlipReseedGuardEnabled;
  if (!state.wasEnabled || (guardEnabled && !state.guardWasOn)) {
    // (Re-)enable edge: the guard restarts from an empty
    // window and no previous field (the mirror's semantics
    // for a stepper that starts accumulating now). The
    // accumulation age restarts with the ring, so the
    // first window closes a full window of steps later
    // (FIX-R2-GS-RESEED).
    state.hasPrev = false;
    state.dRing.fill(null);
    state.guardAge = 0;
  }
  state.wasEnabled = true;
  state.guardWasOn = guardEnabled;

  const n = targets.resolution;
  const originalPointsMaterial = splatPoints.material as THREE.Material;
  const drawInto = (mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget) => {
    simMesh.material = mat;
    gl.setRenderTarget(target);
    gl.render(simScene, simCamera);
  };
  const drawPoints = (mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget) => {
    splatPoints.material = mat;
    simScene.add(splatPoints);
    simMesh.visible = false;
    // The visibility restore and the scene removal are in
    // a finally (FIX-R2-GS-RESEEDRESTORE): a render
    // exception must not leave the sim mesh hidden and the
    // splat points parented to the sim scene.
    try {
      gl.setRenderTarget(target);
      gl.render(simScene, simCamera);
    } finally {
      simMesh.visible = true;
      simScene.remove(splatPoints);
    }
  };
  const fillRT = (target: THREE.WebGLRenderTarget, r: number, g: number, b: number, a: number) => {
    (M.flip3dReseedFillMat.uniforms.uValue.value as THREE.Vector4).set(r, g, b, a);
    drawInto(M.flip3dReseedFillMat, target);
  };
  const readTexel = (target: THREE.WebGLRenderTarget) => {
    const buf = new Float32Array(4);
    gl.readRenderTargetPixels(target, 0, 0, 1, 1, buf);
    return buf;
  };
  const setAtlasUniforms = (mat: THREE.ShaderMaterial) => {
    mat.uniforms.uGridN.value = n;
    (mat.uniforms.uAtlasSize.value as THREE.Vector2).set(targets.atlasWidth, targets.atlasHeight);
    (mat.uniforms.uAtlasTiles.value as THREE.Vector2).set(targets.tilesX, targets.tilesY);
    mat.uniforms.uManualTrilinear.value = !targets.floatLinear;
  };
  const setPointsUniforms = (mat: THREE.ShaderMaterial) => {
    setAtlasUniforms(mat);
    mat.uniforms.uPosTex.value = posOut.texture;
    mat.uniforms.uBounceRadius.value = config.gpgpuBounceRadius;
    mat.uniforms.uFluidScale.value = config.gpgpuFluidScale;
    mat.uniforms.uTexSize.value = texSize;
    mat.uniforms.uEvent.value = state.event;
  };
  const reduceTo1x1 = (src: THREE.WebGLRenderTarget, w: number, h: number) => {
    let cur = src;
    let cw = w;
    let ch = h;
    for (const next of rt.reduceChain) {
      const nw = Math.max(1, Math.ceil(cw / 4));
      const nh = Math.max(1, Math.ceil(ch / 4));
      const mat = M.flip3dReseedReduceMat;
      mat.uniforms.uSrcTex.value = cur.texture;
      (mat.uniforms.uSrcSize.value as THREE.Vector2).set(cw, ch);
      (mat.uniforms.uOutSize.value as THREE.Vector2).set(nw, nh);
      mat.uniforms.uBlock.value = 4;
      drawInto(mat, next);
      cur = next;
      cw = nw;
      ch = nh;
      if (cw === 1 && ch === 1) break;
    }
    return cur;
  };

  // The plan-generation segment depends on sentinel fills
  // surviving until the following points draw (the MIN
  // election starts from 65536 / 16777216) and on splat
  // accumulation in general. The ambient renderer state
  // has autoClear on, and every render would clear the
  // target first, wiping the sentinels and zeroing the
  // election (measured on the real GPU: accepted count
  // permanently 0). Disable autoClear for this runner's
  // draws only and restore it on every exit path — the
  // same local pattern the Physarum / DLA systems use.
  // Every target this runner reads after writing is
  // either explicitly filled or fully overwritten by a
  // fullscreen pass within the same call, so no draw here
  // relies on the clear.
  const prevAutoClear = gl.autoClear;
  gl.autoClear = false;
  // The renderer's current render target is saved and
  // restored on every exit path too (FIX-R2-GS-
  // RESEEDRESTORE): every draw below retargets the
  // renderer, and the caller continues with whatever
  // target was current before this runner ran.
  const prevRenderTarget = gl.getRenderTarget();
  try {
    // ── Guard accumulation (every stepped frame) ──
    if (guardEnabled) {
      const diffMat = M.flip3dReseedGuardDiffMat;
      setAtlasUniforms(diffMat);
      diffMat.uniforms.uVelTex.value = flip3dCurrentVelTexture(targets);
      diffMat.uniforms.uPrevVelTex.value = rt.prevVel.texture;
      diffMat.uniforms.uTransferTex.value = targets.transfer.texture;
      diffMat.uniforms.uHasPrev.value = state.hasPrev ? 1 : 0;
      drawInto(diffMat, rt.guardWork);
      const sums = readTexel(reduceTo1x1(rt.guardWork, targets.atlasWidth, targets.atlasHeight));
      const dNow = state.hasPrev && sums[1] > 0 ? sums[0] / sums[1] : null;
      state.dRing[step % FLIP3D_RESEED_GUARD_WINDOW] = dNow;
      state.guardAge += 1;
      M.flip3dReseedCopyMat.uniforms.uTex.value = flip3dCurrentVelTexture(targets);
      drawInto(M.flip3dReseedCopyMat, rt.prevVel);
      state.hasPrev = true;
    }

    // ── Firing opportunity ──
    const interval = Math.min(240, Math.max(1, Math.round(config.gpgpuFlipReseedInterval || 10)));
    if (step % interval !== 0) return { fired: false };
    // Judgment gate (FIX-R2-GS-RESEED): the window must
    // have closed SINCE the guard last (re)started — the
    // accumulation age, not the absolute step. Gating on
    // the absolute step let a mid-scene re-enable judge
    // over the first few samples after the edge (the mean
    // below divides by the non-null count only), breaking
    // form F1's "no judgment before the first window
    // closes". From a scene-start enable the age equals
    // the step, so the original behaviour there is
    // unchanged (the mirror's step-1 D is undefined too:
    // both first windows close with 39 defined samples).
    if (guardEnabled && state.guardAge >= FLIP3D_RESEED_GUARD_WINDOW) {
      let sum = 0;
      let cnt = 0;
      for (let t = step - FLIP3D_RESEED_GUARD_WINDOW + 1; t <= step; t++) {
        const d = state.dRing[t % FLIP3D_RESEED_GUARD_WINDOW];
        if (d !== null && d !== undefined) { sum += d; cnt += 1; }
      }
      const dBar = cnt > 0 ? sum / cnt : null;
      // Suppression: the firing is skipped and the event
      // counter does NOT advance (hash phase preserved).
      if (dBar !== null && dBar < FLIP3D_RESEED_GUARD_THETA_D) return { fired: false };
    }

    const target = Math.min(32, Math.max(1, Math.round(config.gpgpuFlipReseedTarget || 8)));
    const maxMove = Math.min(1, Math.max(0, config.gpgpuFlipReseedMaxMove));
    const event = state.event;

    // ── P1 count splat + deficit derivation ──
    setPointsUniforms(M.flip3dReseedCountMat);
    fillRT(rt.count, 0, 0, 0, 0);
    drawPoints(M.flip3dReseedCountMat, rt.count);
    const deficitMat = M.flip3dReseedDeficitMat;
    setAtlasUniforms(deficitMat);
    deficitMat.uniforms.uCountTex.value = rt.count.texture;
    deficitMat.uniforms.uTarget.value = target;
    drawInto(deficitMat, rt.deficit);
    const totals = readTexel(reduceTo1x1(rt.deficit, targets.atlasWidth, targets.atlasHeight));
    const totalDeficit = Math.round(totals[0]);
    const totalSurplus = Math.round(totals[1]);
    const capM = Math.min(totalSurplus, totalDeficit, Math.floor(maxMove * texSize * texSize));
    if (capM <= 0) {
      // A firing with nothing to move still advances the
      // event (the mirror's empty-plan firing).
      state.event = event + 1;
      return { fired: false };
    }

    // ── Claim state ──
    let stateCur = rt.stateA;
    let stateNext = rt.stateB;
    drawInto(M.flip3dReseedStateInitMat, stateCur);
    const statePass = (mat: THREE.ShaderMaterial, setup?: (m: THREE.ShaderMaterial) => void) => {
      mat.uniforms.uStateTex.value = stateCur.texture;
      if (setup) setup(mat);
      drawInto(mat, stateNext);
      const swap = stateCur;
      stateCur = stateNext;
      stateNext = swap;
    };

    // ── Threshold search (shared by pre-selection and cap) ──
    const tauSearch = (opts: {
      stateA: THREE.WebGLRenderTarget;
      stateB: THREE.WebGLRenderTarget;
      mid: THREE.WebGLRenderTarget;
      count: THREE.WebGLRenderTarget;
      final: THREE.WebGLRenderTarget;
      capMode: boolean;
      k: number;
    }) => {
      drawInto(M.flip3dReseedTauInitMat, opts.stateA);
      let tauCur = opts.stateA;
      let tauNext = opts.stateB;
      const countMat = M.flip3dReseedTauCountMat;
      setPointsUniforms(countMat);
      countMat.uniforms.uCapMode.value = opts.capMode ? 1 : 0;
      countMat.uniforms.uStateTex.value = stateCur.texture;
      for (let i = 0; i < 32; i++) {
        M.flip3dReseedTauMidMat.uniforms.uTauStateTex.value = tauCur.texture;
        drawInto(M.flip3dReseedTauMidMat, opts.mid);
        fillRT(opts.count, 0, 0, 0, 0);
        countMat.uniforms.uTauMidTex.value = opts.mid.texture;
        drawPoints(countMat, opts.count);
        const upd = M.flip3dReseedTauUpdateMat;
        upd.uniforms.uTauStateTex.value = tauCur.texture;
        upd.uniforms.uTauMidTex.value = opts.mid.texture;
        upd.uniforms.uTauCountTex.value = opts.count.texture;
        upd.uniforms.uDeficitTex.value = rt.deficit.texture;
        upd.uniforms.uKMode.value = opts.capMode ? 1 : 0;
        upd.uniforms.uK.value = opts.k;
        drawInto(upd, tauNext);
        const swap = tauCur;
        tauCur = tauNext;
        tauNext = swap;
      }
      fillRT(opts.count, 0, 0, 0, 0);
      countMat.uniforms.uTauMidTex.value = tauCur.texture;
      drawPoints(countMat, opts.count);
      const fin = M.flip3dReseedTauFinalMat;
      fin.uniforms.uTauStateTex.value = tauCur.texture;
      fin.uniforms.uTauCountTex.value = opts.count.texture;
      fin.uniforms.uDeficitTex.value = rt.deficit.texture;
      fin.uniforms.uKMode.value = opts.capMode ? 1 : 0;
      fin.uniforms.uK.value = opts.k;
      drawInto(fin, opts.final);
    };

    // ── Pre-selection: threshold search + strict-below mark
    // + fill election for the threshold-equal remainder ──
    tauSearch({
      stateA: rt.tauStateA, stateB: rt.tauStateB, mid: rt.tauMid,
      count: rt.tauCount, final: rt.tauFinal, capMode: false, k: 0,
    });
    statePass(M.flip3dReseedPreselectMat, (m) => {
      setAtlasUniforms(m);
      m.uniforms.uPosTex.value = posOut.texture;
      m.uniforms.uTauTex.value = rt.tauFinal.texture;
      m.uniforms.uBounceRadius.value = config.gpgpuBounceRadius;
      m.uniforms.uFluidScale.value = config.gpgpuFluidScale;
      m.uniforms.uTexSize.value = texSize;
      m.uniforms.uEvent.value = event;
    });
    const maxRemaining = readTexel(reduceTo1x1(rt.tauFinal, targets.atlasWidth, targets.atlasHeight))[3];
    const fillSplat = M.flip3dReseedFillSplatMat;
    setPointsUniforms(fillSplat);
    fillSplat.uniforms.uTauTex.value = rt.tauFinal.texture;
    fillSplat.uniforms.uMode.value = 0;
    // Round cap (FIX-R2-GS-RESEEDRESTORE): each round
    // elects at least one remaining candidate, so the
    // round count can never legitimately exceed the
    // particle count; the cap only binds on a corrupt
    // readback, which must not spin the election.
    const fillRounds = Math.min(Math.round(maxRemaining), texSize * texSize);
    for (let r = 0; r < fillRounds; r++) {
      fillRT(rt.fill, 16777216, 0, 0, 1);
      fillSplat.uniforms.uStateTex.value = stateCur.texture;
      drawPoints(fillSplat, rt.fill);
      statePass(M.flip3dReseedFillMarkMat, (m) => {
        setAtlasUniforms(m);
        m.uniforms.uPosTex.value = posOut.texture;
        m.uniforms.uTauTex.value = rt.tauFinal.texture;
        m.uniforms.uFillTex.value = rt.fill.texture;
        m.uniforms.uBounceRadius.value = config.gpgpuBounceRadius;
        m.uniforms.uFluidScale.value = config.gpgpuFluidScale;
        m.uniforms.uTexSize.value = texSize;
        m.uniforms.uEvent.value = event;
        m.uniforms.uMode.value = 0;
      });
    }

    // ── Target claim ──
    statePass(M.flip3dReseedClaimMat, (m) => {
      setAtlasUniforms(m);
      m.uniforms.uPosTex.value = posOut.texture;
      m.uniforms.uDeficitTex.value = rt.deficit.texture;
      m.uniforms.uBounceRadius.value = config.gpgpuBounceRadius;
      m.uniforms.uFluidScale.value = config.gpgpuFluidScale;
      m.uniforms.uTexSize.value = texSize;
      m.uniforms.uEvent.value = event;
    });

    // ── Acceptance election: target rounds of the
    // lexicographic (key, particle) minimum per cell ──
    const electMat = M.flip3dReseedElectMat;
    setPointsUniforms(electMat);
    for (let round = 0; round < target; round++) {
      fillRT(rt.claimHi, 65536, 0, 0, 1);
      fillRT(rt.claimLo, 65536, 0, 0, 1);
      fillRT(rt.claimP, 16777216, 0, 0, 1);
      electMat.uniforms.uStateTex.value = stateCur.texture;
      // Feedback-loop guard: the elect program has active
      // samplers for both claim textures at every stage, and
      // WebGL drops a draw with INVALID_OPERATION when a
      // texture attached to the draw target is bound to any
      // of the program's samplers — even when that stage's
      // code path never samples it (measured on the real
      // GPU: stages 0 and 1 deposited nothing at all, and
      // the accepted count stayed permanently 0). A stage
      // only samples the claim textures of EARLIER stages,
      // so the binding for the stage's own target can point
      // at the dummy texture instead.
      electMat.uniforms.uStage.value = 0;
      electMat.uniforms.uClaimHiTex.value = rt.dummy.texture;
      electMat.uniforms.uClaimLoTex.value = rt.claimLo.texture;
      drawPoints(electMat, rt.claimHi);
      electMat.uniforms.uStage.value = 1;
      electMat.uniforms.uClaimHiTex.value = rt.claimHi.texture;
      electMat.uniforms.uClaimLoTex.value = rt.dummy.texture;
      drawPoints(electMat, rt.claimLo);
      electMat.uniforms.uStage.value = 2;
      electMat.uniforms.uClaimHiTex.value = rt.claimHi.texture;
      electMat.uniforms.uClaimLoTex.value = rt.claimLo.texture;
      drawPoints(electMat, rt.claimP);
      statePass(M.flip3dReseedElectResolveMat, (m) => {
        setAtlasUniforms(m);
        m.uniforms.uClaimHiTex.value = rt.claimHi.texture;
        m.uniforms.uClaimLoTex.value = rt.claimLo.texture;
        m.uniforms.uClaimPTex.value = rt.claimP.texture;
        m.uniforms.uDeficitTex.value = rt.deficit.texture;
        m.uniforms.uTexSize.value = texSize;
        m.uniforms.uEvent.value = event;
        m.uniforms.uRound.value = round;
      });
    }

    // ── Move cap (only when the accepted count binds) ──
    const accMat = M.flip3dReseedAccCountMat;
    setPointsUniforms(accMat);
    accMat.uniforms.uStateTex.value = stateCur.texture;
    fillRT(rt.accCount, 0, 0, 0, 0);
    drawPoints(accMat, rt.accCount);
    const accepted = Math.round(readTexel(rt.accCount)[0]);
    if (accepted > capM) {
      tauSearch({
        stateA: rt.capTauStateA, stateB: rt.capTauStateB, mid: rt.capTauMid,
        count: rt.capTauCount, final: rt.capTauFinal, capMode: true, k: capM,
      });
      const need = Math.round(readTexel(rt.capTauFinal)[3]);
      statePass(M.flip3dReseedCapInitMat, (m) => {
        m.uniforms.uTauTex.value = rt.capTauFinal.texture;
        m.uniforms.uTexSize.value = texSize;
        m.uniforms.uEvent.value = event;
      });
      const capFillSplat = M.flip3dReseedFillSplatMat;
      capFillSplat.uniforms.uTauTex.value = rt.capTauFinal.texture;
      capFillSplat.uniforms.uMode.value = 1;
      // Round cap, same invariant as the pre-selection
      // fill (FIX-R2-GS-RESEEDRESTORE).
      const capFillRounds = Math.min(need, texSize * texSize);
      for (let r = 0; r < capFillRounds; r++) {
        fillRT(rt.capFill, 16777216, 0, 0, 1);
        capFillSplat.uniforms.uStateTex.value = stateCur.texture;
        drawPoints(capFillSplat, rt.capFill);
        statePass(M.flip3dReseedFillMarkMat, (m) => {
          m.uniforms.uTauTex.value = rt.capTauFinal.texture;
          m.uniforms.uFillTex.value = rt.capFill.texture;
          m.uniforms.uTexSize.value = texSize;
          m.uniforms.uEvent.value = event;
          m.uniforms.uMode.value = 1;
        });
      }
      statePass(M.flip3dReseedCapFinalMat, (m) => {
        m.uniforms.uTexSize.value = texSize;
        m.uniforms.uEvent.value = event;
      });
    }

    // ── P3 write-back into this frame's posIn / velIn ──
    const writePos = M.flip3dReseedWritePosMat;
    writePos.uniforms.uGridN.value = n;
    writePos.uniforms.uStateTex.value = stateCur.texture;
    writePos.uniforms.uPosTex.value = posOut.texture;
    writePos.uniforms.uBounceRadius.value = config.gpgpuBounceRadius;
    writePos.uniforms.uFluidScale.value = config.gpgpuFluidScale;
    writePos.uniforms.uTexSize.value = texSize;
    writePos.uniforms.uEvent.value = event;
    drawInto(writePos, posIn);
    const writeVel = M.flip3dReseedWriteVelMat;
    writeVel.uniforms.uGridN.value = n;
    (writeVel.uniforms.uAtlasSize.value as THREE.Vector2).set(targets.mergedAtlasWidth, targets.mergedAtlasHeight);
    (writeVel.uniforms.uAtlasTiles.value as THREE.Vector2).set(targets.mergedTilesX, targets.mergedTilesY);
    writeVel.uniforms.uManualTrilinear.value = !targets.floatLinear;
    writeVel.uniforms.uStateTex.value = stateCur.texture;
    writeVel.uniforms.uVelTex.value = velOut.texture;
    writeVel.uniforms.uAtlasTex.value = targets.atlasVelBase.texture;
    writeVel.uniforms.uVelScale.value = pyroGridVelScale(config.gpgpuBounceRadius * config.gpgpuFluidScale, n);
    writeVel.uniforms.uTexSize.value = texSize;
    writeVel.uniforms.uEvent.value = event;
    drawInto(writeVel, velIn);

    state.event = event + 1;
    return { fired: true };
  } finally {
    gl.setRenderTarget(prevRenderTarget);
    gl.autoClear = prevAutoClear;
    splatPoints.material = originalPointsMaterial;
  }
}
