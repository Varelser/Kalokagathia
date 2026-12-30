// Phase CA: Pyro grid solver pass orchestration. One step =
// 6 + Jacobi passes over the atlas targets (see
// lib/pyroGrid.ts pyroGridPassCount). Buffer discipline (two
// velocity buffers are enough because every stage's input has
// been fully consumed before its output slot is reused):
//
//   advect scalar : scalarCur  -> scalarScratch   (reads velCur)
//   advect species: speciesCur -> speciesScratch  (U2-3, species steps
//                   only; reads velCur)
//   advect vel    : velCur     -> velScratch      (reads velCur)
//   forces        : velScratch -> velCur          (reads scalarScratch)
//   shaping       : velCur     -> velScratch      (U2-5, list-active
//                   steps only; the pair then swaps, see below)
//   scalar update : scalarScratch -> scalarCur    (CB: + combustion;
//                   U2-3 species steps also read speciesScratch and
//                   publish the burn in scalarCur's a channel)
//   species update: speciesScratch -> speciesCur  (U2-3, species steps
//                   only; reads scalarCur's burn)
//   vorticity     : velCur -> curl; velCur -> velScratch  (CB, eps > 0
//                   only; the live/free pair swaps, see below)
//   divergence    : velLive    -> div
//   jacobi x N    : presA <-> presB (both cleared first, FLIP rule)
//   subtract      : velLive    -> velFree         (reads final pressure)
//   velCur := velFree (ping recorded on the targets)
//
// Phase CB: the velocity entering the projection is tracked as
// velLive with velFree as its write slot. Without vorticity
// velLive/velFree are exactly velCur/velScratch (the CA flow,
// unchanged); the confinement force consumes velCur into
// velScratch, so the pair swaps. baseVelTexture records velLive
// (the pre-projection velocity) for the particle FLIP coupling.
//
// U7-4 V9: after the solver step, the uprez detail stage (step
// 8) transfers the solved scalar field one step up the ladder
// into the fine target — only while the uprez key is on and the
// resolution has a step up. The fog feed then publishes the
// fine field (see sceneGpgpuSystem's feed block); off, the feed
// keeps publishing the coarse field and the step is unchanged.
//
// The runner is a no-op unless the grid is enabled AND targets
// exist — targets are only allocated while the key is on and the
// diagnostics gate has confirmed float render targets, so the
// disabled path structurally cannot reach a single draw here.

import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import {
  parsePyroSources,
  pyroSourceCenterCells,
  pyroSourceRadiusCells,
} from '../lib/pyroSources';
import {
  packPyroShapes,
  parsePyroShapes,
  type PyroShapePacked,
} from '../lib/pyroShapes';
import {
  PYRO_GRID_BUOY_ACCEL,
  PYRO_GRID_COMBUSTION_DEFAULTS,
  PYRO_GRID_COMBUSTION_PRODUCT_YIELD,
  PYRO_GRID_COMBUSTION_STOICH,
  PYRO_GRID_DENSITY_DECAY_RATE,
  PYRO_GRID_EMIT_DENSITY,
  PYRO_GRID_EMIT_TEMP_RATE,
  PYRO_GRID_FUEL_EMIT,
  PYRO_GRID_FUEL_HEAT,
  PYRO_GRID_FUEL_IGNITE_HI,
  PYRO_GRID_FUEL_IGNITE_LO,
  PYRO_GRID_FUEL_REACTION_K,
  PYRO_GRID_JACOBI_MAX,
  PYRO_GRID_MAX_SPEED_CELLS,
  PYRO_GRID_OXIDIZER_AMBIENT,
  PYRO_GRID_RADIATIVE_COOL_RATE,
  PYRO_GRID_SCALAR_DIFFUSE,
  PYRO_GRID_SOURCE_Y,
  PYRO_GRID_TEMP_COOL_RATE,
  PYRO_GRID_LAYOUTS,
  PYRO_GRID_TEMP_MAX,
  pyroGridAtlasSize,
  pyroGridPassCount,
  pyroGridSourceRadius,
  setPyroGridRuntimeStatus,
} from '../lib/pyroGrid';
import {
  clampPyroUprezStrength,
  pyroUprezDetailMeanAtlasData,
  pyroUprezTargetResolution,
  resolvePyroUprezSeed,
} from '../lib/pyroUprez';

export type PyroGridTargets = {
  velA: THREE.WebGLRenderTarget;
  velB: THREE.WebGLRenderTarget;
  scalarA: THREE.WebGLRenderTarget;
  scalarB: THREE.WebGLRenderTarget;
  presA: THREE.WebGLRenderTarget;
  presB: THREE.WebGLRenderTarget;
  div: THREE.WebGLRenderTarget;
  // Vorticity confinement field (Phase CB): rgb = curl,
  // a = |curl|. Allocated with the other targets; only written
  // on steps where epsilon > 0.
  curl: THREE.WebGLRenderTarget;
  // Species field (U2-3): the second scalar atlas — r =
  // oxidizer, g = product, b / a spare. Allocated with the
  // other targets and initialised to the ambient oxidizer
  // level; only advected / updated on steps where the species
  // key is on. speciesA is the current field (like scalarA);
  // speciesB is the scratch.
  speciesA: THREE.WebGLRenderTarget;
  speciesB: THREE.WebGLRenderTarget;
  // Uprez (U7-4 V9): the fine scalar atlas the post-solve detail
  // stage writes — the solved field transferred one step up the
  // configuration ladder with the procedural detail added. Null
  // when the solver resolution has no step up (96).
  // uprezMeanTexture is the detail field's per-coarse-cell mean
  // packed into the COARSE atlas tiling (a DataTexture rebuilt
  // only when the seed changes; uprezMeanSeed records the seed
  // it was built for, NaN = never built).
  uprezScalar: THREE.WebGLRenderTarget | null;
  uprezResolution: number;
  uprezMeanTexture: THREE.DataTexture | null;
  uprezMeanSeed: number;
  // Pre-projection velocity texture of the latest step (the
  // particle coupling's FLIP base). Null until the first step.
  baseVelTexture: THREE.Texture | null;
  resolution: number;
  atlasWidth: number;
  atlasHeight: number;
  tilesX: number;
  tilesY: number;
  // Sampling path the targets were allocated for (hardware
  // trilinear when float linear filtering exists).
  floatLinear: boolean;
  velPingIsA: boolean;
  framesStepped: number;
};

export type PyroGridMaterials = {
  pyroAdvectVelMat: THREE.ShaderMaterial;
  pyroAdvectScalarMat: THREE.ShaderMaterial;
  pyroForcesVelMat: THREE.ShaderMaterial;
  pyroScalarUpdateMat: THREE.ShaderMaterial;
  pyroDivergenceMat: THREE.ShaderMaterial;
  pyroJacobiMat: THREE.ShaderMaterial;
  pyroSubtractMat: THREE.ShaderMaterial;
  pyroCurlMat: THREE.ShaderMaterial;
  pyroVorticityForceMat: THREE.ShaderMaterial;
  pyroClearMat: THREE.ShaderMaterial;
  // Species wiring (U2-3): the advect shader's second instance
  // (species field) and the species-update material.
  pyroAdvectSpeciesMat: THREE.ShaderMaterial;
  pyroSpeciesUpdateMat: THREE.ShaderMaterial;
  // Shaping grammar (U2-5): the velocity shaping pass.
  pyroShapeVelMat: THREE.ShaderMaterial;
  // Uprez (U7-4 V9): the post-solve detail stage.
  pyroUprezMat: THREE.ShaderMaterial;
};

// Shaping grammar (U2-5): fill a material's shaping uniforms
// from the single packing (lib/pyroShapes.ts), so the scalar
// update and the velocity shaping pass can never disagree
// about a shape.
function setPyroShapeUniforms(
  mat: THREE.ShaderMaterial,
  packed: PyroShapePacked,
): void {
  const u = mat.uniforms;
  if (u.uShapeCount) u.uShapeCount.value = packed.count;
  const fill = (
    name: string,
    rows: [number, number, number, number][],
  ): void => {
    const arr = u[name]?.value as THREE.Vector4[] | undefined;
    if (!arr) return;
    rows.forEach((row, i) => {
      arr[i]?.set(row[0], row[1], row[2], row[3]);
    });
  };
  fill('uShapeCenter', packed.center);
  fill('uShapeGeom', packed.geom);
  fill('uShapeCurve', packed.curve);
  fill('uShapeCurve2', packed.curve2);
  fill('uShapeParams', packed.params);
  fill('uShapeRates', packed.rates);
  fill('uShapeVel', packed.vel);
  fill('uShapeAxis', packed.axis);
}

function setPyroCommonUniforms(
  mat: THREE.ShaderMaterial,
  targets: PyroGridTargets,
): void {
  const u = mat.uniforms;
  if (u.uGridN) u.uGridN.value = targets.resolution;
  if (u.uAtlasSize) (u.uAtlasSize.value as THREE.Vector2).set(targets.atlasWidth, targets.atlasHeight);
  if (u.uAtlasTiles) (u.uAtlasTiles.value as THREE.Vector2).set(targets.tilesX, targets.tilesY);
  if (u.uManualTrilinear) u.uManualTrilinear.value = !targets.floatLinear;
}

export function runPyroGridPasses(args: {
  config: ParticleConfig;
  targets: PyroGridTargets | null;
  materials: PyroGridMaterials;
  simMesh: THREE.Object3D & { material: THREE.Material | THREE.Material[] };
  gl: THREE.WebGLRenderer;
  simScene: THREE.Scene;
  simCamera: THREE.Camera;
  dt: number;
}): void {
  const { config, targets, materials, simMesh, gl, simScene, simCamera } = args;
  if (!config.gpgpuPyroGridEnabled || !targets) return;
  const dt = Math.min(Math.max(args.dt, 0), 0.05);
  if (!(dt > 0)) return;

  const n = targets.resolution;
  let velCur = targets.velPingIsA ? targets.velA : targets.velB;
  let velScratch = targets.velPingIsA ? targets.velB : targets.velA;
  const scalarCur = targets.scalarA;
  const scalarScratch = targets.scalarB;
  const speciesCur = targets.speciesA;
  const speciesScratch = targets.speciesB;
  // Species wiring (U2-3): the two species passes and the
  // oxidizer cap exist only on steps where the key is on — at
  // off, the step below is the shipped CA/CB flow unchanged.
  const speciesActive = !!config.gpgpuPyroSpeciesEnabled;
  // Shaping grammar (U2-5): the authored primitive list. At
  // inactive the scalar update's shaping loop runs zero times
  // (count 0) and the velocity shaping pass does not exist in
  // the step, so the step is the shipped flow unchanged.
  const shapeDefs = parsePyroShapes(config.gpgpuPyroShapes);
  const shapesActive = shapeDefs.length > 0;
  const shapePacked = packPyroShapes(shapeDefs, n);
  const maxSpeed = PYRO_GRID_MAX_SPEED_CELLS * n;

  const drawInto = (mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) => {
    (simMesh as THREE.Mesh).material = mat;
    gl.setRenderTarget(target);
    gl.render(simScene, simCamera);
  };
  const clearInto = (target: THREE.WebGLRenderTarget) => {
    drawInto(materials.pyroClearMat, target);
  };

  // 1. Advect scalar through the current velocity.
  {
    const mat = materials.pyroAdvectScalarMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uScalarIn.value = scalarCur.texture;
    mat.uniforms.uVelIn.value = velCur.texture;
    mat.uniforms.uDelta.value = dt;
    drawInto(mat, scalarScratch);
  }

  // 1b. Advect species through the same velocity (U2-3): the
  // advect shader is channel-agnostic, so the species field
  // rides the same semi-Lagrangian pass through its second
  // material instance. Species steps only.
  if (speciesActive) {
    const mat = materials.pyroAdvectSpeciesMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uScalarIn.value = speciesCur.texture;
    mat.uniforms.uVelIn.value = velCur.texture;
    mat.uniforms.uDelta.value = dt;
    drawInto(mat, speciesScratch);
  }

  // 2. Advect velocity through itself.
  {
    const mat = materials.pyroAdvectVelMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uVelIn.value = velCur.texture;
    mat.uniforms.uDelta.value = dt;
    mat.uniforms.uMaxSpeed.value = maxSpeed;
    drawInto(mat, velScratch);
  }

  // 3. Buoyancy + walls (reads the advected scalar).
  {
    const mat = materials.pyroForcesVelMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uVelIn.value = velScratch.texture;
    mat.uniforms.uScalarIn.value = scalarScratch.texture;
    mat.uniforms.uDelta.value = dt;
    mat.uniforms.uBuoyancy.value = config.gpgpuPyroBuoyancy;
    mat.uniforms.uBuoyAccel.value = PYRO_GRID_BUOY_ACCEL;
    mat.uniforms.uDensityWeight.value = 0;
    mat.uniforms.uMaxSpeed.value = maxSpeed;
    drawInto(mat, velCur);
  }

  // 3b. Velocity shaping (U2-5, V6): the authored primitives
  // relax the forced velocity toward their drive + swirl
  // targets. The shaped velocity lands in the scratch buffer
  // and the pair swaps, so the vorticity / projection stages
  // below consume the shaped field. Shaping steps only.
  if (shapesActive) {
    const mat = materials.pyroShapeVelMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uVelIn.value = velCur.texture;
    mat.uniforms.uDelta.value = dt;
    mat.uniforms.uMaxSpeed.value = maxSpeed;
    setPyroShapeUniforms(mat, shapePacked);
    drawInto(mat, velScratch);
    const swapVel = velCur;
    velCur = velScratch;
    velScratch = swapVel;
  }

  // 4. Scalar update: diffusion, cooling/decay, source emission.
  {
    const mat = materials.pyroScalarUpdateMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uScalarIn.value = scalarScratch.texture;
    mat.uniforms.uDelta.value = dt;
    mat.uniforms.uDiffuse.value = PYRO_GRID_SCALAR_DIFFUSE;
    mat.uniforms.uCooling.value = config.gpgpuPyroCooling;
    mat.uniforms.uTempCoolRate.value = PYRO_GRID_TEMP_COOL_RATE;
    mat.uniforms.uRadiativeCooling.value = config.gpgpuPyroRadiativeCooling;
    mat.uniforms.uRadiativeCoolRate.value = PYRO_GRID_RADIATIVE_COOL_RATE;
    mat.uniforms.uDensityDecayRate.value = PYRO_GRID_DENSITY_DECAY_RATE;
    mat.uniforms.uEmitTempRate.value = PYRO_GRID_EMIT_TEMP_RATE;
    // Sources (WP23 smoke rows): the authored list when active;
    // otherwise exactly the legacy single source (floor centre,
    // config-driven amounts), so the shader loop reduces term
    // for term to the shipped arithmetic.
    const sourceDefs = parsePyroSources(config.gpgpuPyroSources);
    const sourceVecs = mat.uniforms.uSources.value as THREE.Vector4[];
    const sourceRates = mat.uniforms.uSourceRates.value as THREE.Vector3[];
    if (sourceDefs.length > 0) {
      mat.uniforms.uSourceCount.value = sourceDefs.length;
      sourceDefs.forEach((def, i) => {
        const [cx, cy, cz] = pyroSourceCenterCells(def, n);
        sourceVecs[i].set(cx, cy, cz, pyroSourceRadiusCells(def, n));
        sourceRates[i].set(def.densityRate, def.emitTemp, def.fuelFactor);
      });
    } else {
      mat.uniforms.uSourceCount.value = 1;
      sourceVecs[0].set((n - 1) / 2, PYRO_GRID_SOURCE_Y, (n - 1) / 2, pyroGridSourceRadius(n));
      sourceRates[0].set(PYRO_GRID_EMIT_DENSITY, config.gpgpuPyroTemperature, 1);
    }
    mat.uniforms.uFuelRate.value = config.gpgpuPyroFuelRate;
    mat.uniforms.uFuelEmit.value = PYRO_GRID_FUEL_EMIT;
    mat.uniforms.uFuelReactionK.value = PYRO_GRID_FUEL_REACTION_K;
    mat.uniforms.uFuelHeat.value = PYRO_GRID_FUEL_HEAT;
    mat.uniforms.uIgniteLo.value = PYRO_GRID_FUEL_IGNITE_LO;
    mat.uniforms.uIgniteHi.value = PYRO_GRID_FUEL_IGNITE_HI;
    mat.uniforms.uTempMax.value = PYRO_GRID_TEMP_MAX;
    // Species wiring (U2-3): the advected species field and the
    // oxidizer cap. At species off the enabled flag is 0 and the
    // shader's combustion block is the shipped arithmetic.
    mat.uniforms.uSpeciesIn.value = speciesScratch.texture;
    mat.uniforms.uSpeciesEnabled.value = speciesActive ? 1 : 0;
    mat.uniforms.uCombustionStoich.value = PYRO_GRID_COMBUSTION_STOICH;
    // Shaping grammar (U2-5): the packed primitive list (count
    // 0 when inactive — the shader loop then runs zero times).
    setPyroShapeUniforms(mat, shapePacked);
    drawInto(mat, scalarCur);
  }

  // 4a. Species update (U2-3): applies the burn the scalar
  // update just published (scalarCur's a channel) to the
  // species field — diffusion, oxidizer consumption, product
  // generation, replenishment. The GPU partner of
  // pyroGridSpeciesApplyBurn. Species steps only.
  if (speciesActive) {
    const mat = materials.pyroSpeciesUpdateMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uSpeciesIn.value = speciesScratch.texture;
    mat.uniforms.uScalarIn.value = scalarCur.texture;
    mat.uniforms.uDelta.value = dt;
    mat.uniforms.uDiffuse.value = PYRO_GRID_SCALAR_DIFFUSE;
    mat.uniforms.uCombustionStoich.value = PYRO_GRID_COMBUSTION_STOICH;
    mat.uniforms.uProductYield.value = PYRO_GRID_COMBUSTION_PRODUCT_YIELD;
    mat.uniforms.uOxidizerAmbient.value = PYRO_GRID_OXIDIZER_AMBIENT;
    mat.uniforms.uOxidizerReplenish.value = PYRO_GRID_COMBUSTION_DEFAULTS.oxidizerReplenish;
    drawInto(mat, speciesCur);
  }

  // 4b. Vorticity confinement (Phase CB): curl of the forced
  // velocity, then the confinement force into the free buffer.
  // Only on steps where epsilon > 0 — at epsilon 0 the pair of
  // passes does not exist and the CA flow runs unchanged.
  let velLive = velCur;
  let velFree = velScratch;
  const vorticityActive = config.gpgpuPyroVorticityEpsilon > 0;
  if (vorticityActive) {
    const curlMat = materials.pyroCurlMat;
    setPyroCommonUniforms(curlMat, targets);
    curlMat.uniforms.uVelIn.value = velCur.texture;
    drawInto(curlMat, targets.curl);
    const forceMat = materials.pyroVorticityForceMat;
    setPyroCommonUniforms(forceMat, targets);
    forceMat.uniforms.uVelIn.value = velCur.texture;
    forceMat.uniforms.uCurlIn.value = targets.curl.texture;
    forceMat.uniforms.uDelta.value = dt;
    forceMat.uniforms.uEpsilon.value = config.gpgpuPyroVorticityEpsilon;
    forceMat.uniforms.uMaxSpeed.value = maxSpeed;
    drawInto(forceMat, velScratch);
    velLive = velScratch;
    velFree = velCur;
  }
  // The pre-projection velocity (the coupling's FLIP base).
  targets.baseVelTexture = velLive.texture;

  // 5. Divergence of the forced velocity (computed once; the
  // Jacobi iteration reads it every pass).
  {
    const mat = materials.pyroDivergenceMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uVelIn.value = velLive.texture;
    drawInto(mat, targets.div);
  }

  // 6. Jacobi pressure solve from zero (FLIP clears every step).
  clearInto(targets.presA);
  clearInto(targets.presB);
  const jacobiIterations = Math.min(
    PYRO_GRID_JACOBI_MAX,
    Math.max(0, Math.floor(config.gpgpuPyroGridJacobiIterations) || 0),
  );
  let presIn = targets.presA;
  let presOut = targets.presB;
  for (let i = 0; i < jacobiIterations; i++) {
    const mat = materials.pyroJacobiMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uPresIn.value = presIn.texture;
    mat.uniforms.uDivTex.value = targets.div.texture;
    drawInto(mat, presOut);
    const swap = presIn;
    presIn = presOut;
    presOut = swap;
  }

  // 7. Gradient subtraction (+ walls re-applied).
  {
    const mat = materials.pyroSubtractMat;
    setPyroCommonUniforms(mat, targets);
    mat.uniforms.uVelIn.value = velLive.texture;
    mat.uniforms.uPresTex.value = presIn.texture;
    mat.uniforms.uMaxSpeed.value = maxSpeed;
    drawInto(mat, velFree);
  }

  // 8. Uprez (U7-4 V9): the post-solve detail stage — the
  // solved scalar field is transferred one step up the ladder
  // and the procedural detail is added (lib/pyroUprez.ts).
  // Runs only while the key is on AND the set carries the fine
  // target for this resolution's step up; at key off (or at 96,
  // which has no step up) the pass does not exist and the step
  // is the shipped flow unchanged.
  let uprezRan = false;
  const uprezRes = config.gpgpuPyroUprezEnabled ? pyroUprezTargetResolution(n) : null;
  if (uprezRes !== null && targets.uprezScalar !== null && targets.uprezResolution === uprezRes) {
    const fineLayout = PYRO_GRID_LAYOUTS[uprezRes];
    const fineSize = pyroGridAtlasSize(uprezRes);
    const coarseSize = pyroGridAtlasSize(n);
    if (fineLayout && fineSize && coarseSize) {
      const mat = materials.pyroUprezMat;
      const seed = resolvePyroUprezSeed(config.gpgpuPyroUprezSeed);
      // The detail-mean texture depends only on (n, uprezRes,
      // seed); rebuild it only when the seed changed.
      if (!targets.uprezMeanTexture || targets.uprezMeanSeed !== seed) {
        const meanData = pyroUprezDetailMeanAtlasData(n, uprezRes, seed);
        if (meanData) {
          if (!targets.uprezMeanTexture) {
            const meanTex = new THREE.DataTexture(
              meanData, coarseSize.width, coarseSize.height, THREE.RGBAFormat, THREE.FloatType,
            );
            meanTex.minFilter = THREE.NearestFilter;
            meanTex.magFilter = THREE.NearestFilter;
            targets.uprezMeanTexture = meanTex;
          } else {
            (targets.uprezMeanTexture.image.data as Float32Array).set(meanData);
          }
          targets.uprezMeanTexture.needsUpdate = true;
          targets.uprezMeanSeed = seed;
        }
      }
      const u = mat.uniforms;
      if (u.uGridN) u.uGridN.value = uprezRes;
      if (u.uAtlasSize) (u.uAtlasSize.value as THREE.Vector2).set(fineSize.width, fineSize.height);
      if (u.uAtlasTiles) (u.uAtlasTiles.value as THREE.Vector2).set(fineLayout.cols, fineLayout.rows);
      if (u.uManualTrilinear) u.uManualTrilinear.value = !targets.floatLinear;
      if (u.uCoarseN) u.uCoarseN.value = n;
      if (u.uCoarseAtlasSize) (u.uCoarseAtlasSize.value as THREE.Vector2).set(targets.atlasWidth, targets.atlasHeight);
      if (u.uCoarseAtlasTiles) (u.uCoarseAtlasTiles.value as THREE.Vector2).set(targets.tilesX, targets.tilesY);
      if (u.uCoarseManualTrilinear) u.uCoarseManualTrilinear.value = !targets.floatLinear;
      mat.uniforms.uScalarIn.value = scalarCur.texture;
      mat.uniforms.uDetailMeanIn.value = targets.uprezMeanTexture;
      mat.uniforms.uStrength.value = clampPyroUprezStrength(config.gpgpuPyroUprezStrength);
      mat.uniforms.uSeed.value = seed;
      drawInto(mat, targets.uprezScalar);
      uprezRan = true;
    }
  }

  targets.velPingIsA = velFree === targets.velA;
  targets.framesStepped += 1;
  setPyroGridRuntimeStatus({
    active: true,
    resolution: n,
    passesPerStep: pyroGridPassCount(jacobiIterations, vorticityActive, speciesActive, shapesActive, uprezRan),
    framesStepped: targets.framesStepped,
  });
}

// The velocity field as it stands after the latest step
// (post-projection) — the particle coupling's PIC/FLIP source.
export function pyroGridCurrentVelTexture(targets: PyroGridTargets): THREE.Texture {
  return (targets.velPingIsA ? targets.velA : targets.velB).texture;
}

// The scalar field as it stands after the latest step — the fog
// feed's source. The scalar buffers never ping (scalarA always
// holds the current value; see the step-1/4 pairing above).
export function pyroGridCurrentScalarTexture(targets: PyroGridTargets): THREE.Texture {
  return targets.scalarA.texture;
}

// The species field as it stands after the latest step (U2-3).
// Like the scalars, the species buffers never ping (speciesA
// always holds the current value; see the step-1b/4a pairing).
export function pyroGridCurrentSpeciesTexture(targets: PyroGridTargets): THREE.Texture {
  return targets.speciesA.texture;
}

// The fine scalar field as it stands after the latest step
// (U7-4 V9) — the fog feed's source while the uprez key is on.
// Null when the set has no fine target (the solver resolution
// has no step up).
export function pyroGridUprezScalarTexture(targets: PyroGridTargets): THREE.Texture | null {
  return targets.uprezScalar ? targets.uprezScalar.texture : null;
}

export function disposePyroGridTargets(targets: PyroGridTargets | null): void {
  if (!targets) return;
  targets.velA.dispose();
  targets.velB.dispose();
  targets.scalarA.dispose();
  targets.scalarB.dispose();
  targets.presA.dispose();
  targets.presB.dispose();
  targets.div.dispose();
  targets.curl.dispose();
  targets.speciesA.dispose();
  targets.speciesB.dispose();
  targets.uprezScalar?.dispose();
  targets.uprezMeanTexture?.dispose();
}
