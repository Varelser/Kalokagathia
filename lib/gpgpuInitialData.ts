/**
 * Seeded initial state for the GPGPU particle system.
 *
 * The position/velocity arrays used to seed both the WebGL and the
 * WebGPU backends are built here, as a pure function of
 * (texSize, bounceRadius, emitShape, seed) — plus, for the 'light'
 * emit shape only, the light position. Before this module
 * existed the runtime filled the arrays with Math.random(), so the
 * same preset produced a different initial cloud on every load.
 * With a seed stored in the config (gpgpuSeed), the same preset now
 * starts from exactly the same cloud on every load and machine.
 *
 * The distribution math is the original runtime code verbatim —
 * only the random source changed (Math.random -> mulberry32).
 */

/** The emit-shape union lives with the shared shape law
 * (lib/gpgpuEmitShapes.ts, stage 2 E1) and is re-exported
 * here for existing importers. */
import type { GpgpuEmitShape } from './gpgpuEmitShapes';
import { sampleEmitShape } from './gpgpuEmitShapes';
import type { GpgpuEmitterTransform } from './gpgpuEmitter';
import { applyEmitterTransform, emitterRotScaleElements, emitterTransformIsIdentity } from './gpgpuEmitter';
import type { ResolvedEmitter } from './gpgpuEmitterList';
import { emitterIndexForIndex } from './gpgpuEmitterList';
import { samplePathAt } from './gpgpuEmissionSource';
import type { DistOp } from './gpgpuDistribution';
import { applyDistributionOps } from './gpgpuDistribution';
import type { DeformOp } from './gpgpuDeformStack';
import { applyDeformOps } from './gpgpuDeformStack';
import type { EmissionPathResolved } from './gpgpuEmissionSource';
import type { CrowdSpawn } from './gpgpuCrowdFlow';
import { planSecondarySpawns, applySecondarySpawns, type SecondaryEmissionResolved } from './gpgpuSecondaryEmission';
export type { GpgpuEmitShape };

/** mulberry32: small, fast, seedable PRNG with a uniform [0, 1) output.
 * The implementation lives in lib/seededRng.ts (2026-11-14 perf stage-2
 * split) and is re-exported here for existing importers. */
import { createSeededRng } from './seededRng';
import { directedInitialVelocityEx } from './gpgpuLifecycle';
export { createSeededRng };

export interface GpgpuInitialData {
  posData: Float32Array;
  velData: Float32Array;
  /**
   * Orientation seed (bake A-2 premise fix): per-particle
   * accumulated posture, count x 4 quaternions (x, y, z, w —
   * the Orient render target's shape verbatim). Present only
   * when the state was restored from a frame that carried
   * posture (a v2 state cache frame); the seeded bake never
   * produces it — a fresh pool's posture starts at identity
   * inside the Orient pass itself, exactly as before. The
   * applier (components/useGpgpuRuntime.ts) is the only
   * consumer: it seeds the Orient pass from this lane and
   * refuses an apply whose posture it cannot place, rather
   * than dropping the lane silently.
   */
  orientData?: Float32Array;
  /**
   * Liquid q seed (BK-RF-FIX): per-particle parked DFSPH
   * state, count x 2 (q_den, q_div interleaved) — the liquid
   * solver's only frame-crossing state, restored from a
   * state-cache frame's liquid q channel. Present only when
   * the restored frame carried the channel; the seeded bake
   * never produces it — a fresh pool's solver starts from
   * q = 0 inside the liquid pass itself, exactly as before.
   * The applier is the only consumer: it injects the lane
   * into the liquid pass through the checkpoint bridge's
   * live hooks and refuses an apply whose q it cannot place,
   * rather than dropping the lane silently (the orientData
   * discipline, applied to the solver half).
   */
  liquidQData?: Float32Array;
}

export interface GpgpuAgePhaseOptions {
  /** Replica count the age phase is keyed to (<= 1 disables). */
  count: number;
  /** Per-copy lifecycle phase offset, as a fraction of ageMax. */
  step: number;
}

export interface GpgpuEmitOptions {
  /** Emitter position for the 'light' shape (Phase T): the 3D
   *  light's world position. Ignored by every other shape, so the
   *  legacy shapes' output stays byte-identical whether or not the
   *  caller passes it. */
  lightPos?: { x: number; y: number; z: number };
  /** Emitter transform (stage 2, E0): applied to the sampled
   *  positions — never to the velocities — so the baked cloud
   *  sits in the same transformed emitter frame the runtime
   *  respawn places into. Null / absent / identity leaves every
   *  array byte-identical to the legacy output. */
  transform?: GpgpuEmitterTransform | null;
  /** Directed initial velocity (stage 2, E2): the emitter's
   *  authored base direction (already normalised) + speed /
   *  spread of directedInitialVelocity in lib/gpgpuLifecycle.ts.
   *  The three velocity draws are still consumed from the
   *  seeded RNG (and discarded), so the positions and ages are
   *  bit-identical to the cube bake — only the velocities
   *  differ. Null / absent = the legacy cube scatter. */
  initialVelocity?: { dir: { x: number; y: number; z: number }; speed: number; spread: number; coneAngle?: number; speedWidth?: number } | null;
  /** Emission cloud (stage 2, E3): a baked sample cloud in
   *  the morph layout (texSize² × RGBA, world units) — the
   *  morph target's cloud or the bitmap cloud of
   *  lib/gpgpuEmissionSource.ts. While present, particle i is
   *  placed at cloud point i (the cloud IS the initial
   *  scatter, exactly like the morph target assignment). The
   *  shape law's draws are still consumed (and discarded) per
   *  particle, so ages and velocities stay bit-identical to
   *  the shape bake of the same seed. Null / absent = the
   *  shape placement. */
  /** Distribution operator layer (stage 2, B5): the resolved
   *  operators of lib/gpgpuDistribution.ts, applied to each
   *  shape sample right after the shape law draws it — before
   *  the path / cloud override (those sources replace the
   *  sample wholesale, layer included) and before the emitter
   *  transform, exactly where the respawn applies its twin.
   *  The layer consumes NO draws, so ages and velocities stay
   *  bit-identical; only shape placements move. Null / absent
   *  / empty = the legacy placement, bit-identical. */
  distribution?: readonly DistOp[] | null;
  /** Deform operator stack (Layer 1 WP8 phase A,
   *  lib/gpgpuDeformStack.ts): the resolved operators, applied
   *  to the final placed point — after the placement sources
   *  (shape / cloud / path), the emitter transform and the
   *  mask gate — mirroring the morph bake's post-clip position
   *  for its form deformation, so every source's placement is
   *  deformed. The stack consumes NO draws, so ages and
   *  velocities stay bit-identical; only placements move.
   *  Null / absent / empty = the legacy placement,
   *  bit-identical. */
  deform?: readonly DeformOp[] | null;
  cloud?: Float32Array | null;
  /** Emitter list (Layer 1 WP4 phase D1): the resolved list
   *  of lib/gpgpuEmitterList.ts (resolveEmitterList). While
   *  present and non-empty, particle i is placed by ITS
   *  emitter's law — the element emitterIndexForIndex assigns
   *  to it (a pure hash of the index; no RNG draws) supplies
   *  the shape, the light position, the transform and the
   *  initial velocity, superseding the single-emitter inputs
   *  above (the emitShape argument, lightPos, transform,
   *  initialVelocity) per particle. The emission sources
   *  (cloud / path / mask / distribution) stay pool-wide,
   *  exactly as the list design fixes them. Null / absent /
   *  empty = the legacy single-emitter bake, bit-identical;
   *  a list resolved from an unauthored config carries
   *  exactly the legacy emitter, so routing it here also
   *  reproduces the legacy arrays bit for bit. */
  emitterList?: readonly ResolvedEmitter[] | null;
  /** Per-element source clouds (EMIT-REF): sample clouds
   *  built by lib/gpgpuEmitterSource.ts
   *  buildEmitterSourceClouds, aligned with emitterList by
   *  index. While an element's cloud is present, ITS
   *  particles place from the cloud (the element transform
   *  still frames the placement), superseding the pool-wide
   *  cloud for those particles; null entries and elements
   *  without a cloud keep the existing law. Cloud placement
   *  consumes no draws, so ages and velocities stay
   *  bit-identical. Null / absent = no per-element sources. */
  emitterSources?: readonly (Float32Array | null)[] | null;
  /** Path emission (stage 2, E3): the resolved steering-path
   *  asset (lib/gpgpuEmissionSource.ts resolveEmissionPath).
   *  While present, each particle is placed on the polyline
   *  at a seeded arc parameter, and — while the asset's speed
   *  is above 0 — its initial velocity is the segment tangent
   *  times that speed (the velocity draws are consumed and
   *  discarded, as in the directed mode). Null / absent = the
   *  shape placement. Takes precedence over `cloud` when both
   *  are somehow present (the runtime resolves one source). */
  path?: EmissionPathResolved | null;
  /** Emission mask predicate (stage 2, E3): the bake-side
   *  raster-mask gate over normalized [-1, 1] XY (built by
   *  buildEmissionMaskPredicate in lib/gpgpuEmissionSource.ts
   *  from the Phase X mask grid). While present, a placement
   *  that fails the predicate is re-drawn (up to 12 attempts,
   *  the CPU sampler's discipline); the last candidate stands
   *  when none passes. The predicate receives the placed
   *  world position normalised by the bounce radius and a
   *  roll from the seeded stream. Null / absent = no gating,
   *  and the placement consumes exactly the legacy draws. */
  maskAccept?: ((nx: number, ny: number, roll: number) => boolean) | null;
  /** Crowd populate plan (CROWD-FLOW stage 2): the spawns
   *  planned by lib/gpgpuCrowdFlow.ts planCrowdPopulate.
   *  While present, the pool's first spawns.length particles
   *  take their initial position AND initial velocity from
   *  the plan (in plan order); the rest of the pool keeps
   *  the legacy bake. The override consumes NO draws — the
   *  legacy placement, age and velocity draws all run first,
   *  exactly like the path-emission velocity override — so
   *  every particle outside the plan, and every age inside
   *  it, stays bit-identical. A plan longer than the pool is
   *  cut at the pool size. Null / absent / empty = the
   *  legacy bake, bit-identical. */
  crowdSpawns?: readonly CrowdSpawn[] | null;
  /** Secondary emission (unit SECONDARY-EMISSION): the
   *  resolved grammar of lib/gpgpuSecondaryEmission.ts.
   *  After the legacy bake completes, the plan is computed
   *  from the baked arrays themselves and the pool's first
   *  plan-length particles are overwritten with the
   *  children — the crowd populate discipline, as a
   *  post-pass, so every other particle stays bit-identical
   *  and no draw order changes. Null / absent = the legacy
   *  bake, bit-identical. */
  secondary?: SecondaryEmissionResolved | null;
}

export function buildGpgpuInitialData(
  texSize: number,
  bounceRadius: number,
  emitShape: GpgpuEmitShape,
  seed: number,
  ageMax = 8,
  agePhase?: GpgpuAgePhaseOptions | null,
  emitOptions?: GpgpuEmitOptions | null,
): GpgpuInitialData {
  // Replica age phase (Phase M): particle i belongs to replica
  // block r = floor(i * count / total) — the same contiguous blocks
  // the morph bake uses (lib/gpgpuMorphTargets.ts) — and its
  // initial age is shifted by r * step of the lifecycle, wrapping
  // inside [0, ageMax). The shift is a pure function of the index:
  // it consumes NO random draws, so with step 0 / count <= 1 (or no
  // options at all) every array is bit-identical to the legacy
  // output, positions and velocities included.
  const agePhaseCount = agePhase ? Math.max(1, Math.min(8, Math.floor(agePhase.count) || 1)) : 1;
  const agePhaseStep = agePhase ? Math.max(0, Math.min(1, agePhase.step)) : 0;
  const agePhaseActive = agePhaseCount > 1 && agePhaseStep > 0;
  const random = createSeededRng(seed);
  const count = texSize * texSize;
  const posData = new Float32Array(count * 4);
  const velData = new Float32Array(count * 4);
  const r = bounceRadius;
  const shape = emitShape;
  // Emitter transform (stage 2, E0): resolved once; the
  // identity transform never enters the loop, so the legacy
  // arrays stay bit-identical by construction.
  const transform = emitOptions?.transform ?? null;
  const transformActive = transform !== null && !emitterTransformIsIdentity(transform);
  // Emission sources (stage 2, E3): resolved once. With none
  // of them present the placement below is exactly the legacy
  // shape sample (one attempt, no extra draws).
  const emitDistribution = emitOptions?.distribution && emitOptions.distribution.length > 0
    ? emitOptions.distribution
    : null;
  const emitDeform = emitOptions?.deform && emitOptions.deform.length > 0
    ? emitOptions.deform
    : null;
  const emitCloud = emitOptions?.cloud ?? null;
  const emitPath = emitOptions?.path ?? null;
  const emitMaskAccept = emitOptions?.maskAccept ?? null;
  // Emitter list (Layer 1 WP4 phase D1): resolved once. With
  // no list the per-particle values below ARE the legacy
  // single-emitter ones, so the loop body evaluates the
  // legacy expressions verbatim.
  const emitList = emitOptions?.emitterList && emitOptions.emitterList.length > 0
    ? emitOptions.emitterList
    : null;
  const emitSources = emitOptions?.emitterSources ?? null;
  // Crowd populate (CROWD-FLOW stage 2): the plan resolved
  // once; while absent the loop below is the legacy bake.
  const emitCrowd = emitOptions?.crowdSpawns && emitOptions.crowdSpawns.length > 0
    ? emitOptions.crowdSpawns
    : null;
  for (let i = 0; i < count; i++) {
    // The particle's own emitter (list route only): its law
    // supersedes the single-emitter inputs for this particle.
    const ekIndex = emitList ? emitterIndexForIndex(emitList, i, texSize) : -1;
    const ek = emitList && ekIndex >= 0 ? emitList[ekIndex] : null;
    const pShape = ek ? ek.def.shape : shape;
    const pLightPos = ek ? ek.lightPos : emitOptions?.lightPos;
    const pTransform = ek ? ek.def.transform : transform;
    const pTransformActive = ek ? !emitterTransformIsIdentity(ek.def.transform) : transformActive;
    // Shape sampling (stage 2, E1): the shared law in
    // lib/gpgpuEmitShapes.ts consumes the draws in the legacy
    // order and counts and evaluates the legacy expressions
    // verbatim, so the seeded positions are unchanged; the
    // runtime respawn now samples the same law's GLSL twin.
    //
    // Emission sources (E3): the shape sample is ALWAYS drawn
    // first, so the cloud mode — which consumes no draws of
    // its own — keeps the age and velocity streams bit-
    // identical to the shape bake of the same seed. The path
    // mode draws one extra value per attempt (the arc
    // parameter). While the emission mask gates, a rejected
    // candidate is re-drawn up to 12 attempts (the CPU
    // sampler's discipline) and the last candidate stands; a
    // rejected CLOUD point degrades to the following attempts'
    // shape samples (the cloud index is the particle's
    // identity and cannot be re-drawn), while path candidates
    // re-draw their arc parameter.
    let px = 0;
    let py = 0;
    let pz = 0;
    let pathTangent: [number, number, number] | null = null;
    // EMIT-REF: the particle's own emitter source cloud
    // supersedes the pool-wide cloud for this particle.
    let cloudForParticle = (ekIndex >= 0 && emitSources ? emitSources[ekIndex] ?? null : null) ?? emitCloud;
    const attempts = emitMaskAccept ? 12 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      let [cx, cy, cz] = sampleEmitShape(pShape, random, r, pLightPos);
      // Distribution layer (stage 2, B5): transforms the shape
      // sample in emitter space; consumes no draws.
      if (emitDistribution) {
        [cx, cy, cz] = applyDistributionOps(emitDistribution, cx, cy, cz, r);
      }
      let tangent: [number, number, number] | null = null;
      if (emitPath) {
        const s = samplePathAt(emitPath.points, emitPath.cum, emitPath.total, random());
        cx = s.pos.x;
        cy = s.pos.y;
        cz = s.pos.z;
        tangent = [s.tangent.x, s.tangent.y, s.tangent.z];
      } else if (cloudForParticle) {
        cx = cloudForParticle[i * 4];
        cy = cloudForParticle[i * 4 + 1];
        cz = cloudForParticle[i * 4 + 2];
      }
      if (pTransformActive && pTransform) {
        [cx, cy, cz] = applyEmitterTransform(pTransform, cx, cy, cz);
        if (tangent) {
          const e = emitterRotScaleElements(pTransform);
          tangent = [
            e[0] * tangent[0] + e[3] * tangent[1] + e[6] * tangent[2],
            e[1] * tangent[0] + e[4] * tangent[1] + e[7] * tangent[2],
            e[2] * tangent[0] + e[5] * tangent[1] + e[8] * tangent[2],
          ];
        }
      }
      px = cx;
      py = cy;
      pz = cz;
      pathTangent = tangent;
      if (!emitMaskAccept) break;
      if (emitMaskAccept(r > 0 ? px / r : 0, r > 0 ? py / r : 0, random())) break;
      // Rejected: a cloud point cannot be re-drawn, so the
      // remaining attempts fall back to shape samples.
      cloudForParticle = null;
    }
    // Deform stack (Layer 1 WP8 phase A): transforms the final
    // placed point, whatever source produced it; consumes no
    // draws. Skipped entirely while unconfigured, so the
    // legacy arrays stay bit-identical.
    if (emitDeform) {
      [px, py, pz] = applyDeformOps(emitDeform, px, py, pz);
    }
    // Crowd populate (CROWD-FLOW stage 2): the plan's spawn
    // point replaces the placed point for the pool's first
    // spawns — authored initial state, applied last (the
    // Initial State position). Every draw above already ran,
    // so the stream discipline is untouched.
    const crowdSpawn = emitCrowd && i < emitCrowd.length ? emitCrowd[i] : null;
    if (crowdSpawn) {
      px = crowdSpawn.position.x;
      py = crowdSpawn.position.y;
      pz = crowdSpawn.position.z;
    }
    posData[i * 4] = px;
    posData[i * 4 + 1] = py;
    posData[i * 4 + 2] = pz;
    // Age scatter (2026-11-16, iMac gate case 6): the initial age used to
    // be a constant 1 for every particle, so the whole pool respawned on
    // the same frame and vNormAge was identical across the field — any
    // age-driven look (age colour/size, the B2 blackbody gradient) pulsed
    // in sync with period ageMax. Seeding age uniformly in [0, ageMax)
    // gives each particle its own lifecycle phase while staying a pure
    // function of the seed, so determinism is preserved.
    const baseAge = random() * ageMax;
    posData[i * 4 + 3] = agePhaseActive
      ? (baseAge + Math.floor((i * agePhaseCount) / count) * agePhaseStep * ageMax) % ageMax
      : baseAge;
    // The three velocity draws are consumed in BOTH modes, so
    // the seeded stream (and therefore every position and age)
    // is identical between them; the directed mode discards
    // the draws and evaluates the hash-based law instead.
    const drawX = (random() - 0.5) * 4;
    const drawY = (random() - 0.5) * 4;
    const drawZ = (random() - 0.5) * 4;
    const directed = ek ? ek.velocity : (emitOptions?.initialVelocity ?? null);
    if (directed) {
      const u = ((i % texSize) + 0.5) / texSize;
      const v = (Math.floor(i / texSize) + 0.5) / texSize;
      // EMIT-VEL: the Ex law delegates to the legacy law
      // verbatim while neither direct value is authored, so
      // existing bakes stay bit-identical.
      const vel = directedInitialVelocityEx(directed.dir, u, v, directed.speed, directed.spread, directed.coneAngle ?? 0, directed.speedWidth ?? 0);
      velData[i * 4] = vel.x;
      velData[i * 4 + 1] = vel.y;
      velData[i * 4 + 2] = vel.z;
    } else {
      velData[i * 4] = drawX;
      velData[i * 4 + 1] = drawY;
      velData[i * 4 + 2] = drawZ;
    }
    // Path emission velocity (stage 2, E3): the initial
    // velocity runs along the path tangent at the authored
    // speed ("emit along the path"). The cube draws above
    // were still consumed, so the stream discipline matches
    // the directed mode's. The directed mode (E2) wins when
    // both are authored — it is the explicit velocity law;
    // the path speed is the source's own default motion.
    if (!directed && emitPath && emitPath.speed > 0 && pathTangent) {
      velData[i * 4] = pathTangent[0] * emitPath.speed;
      velData[i * 4 + 1] = pathTangent[1] * emitPath.speed;
      velData[i * 4 + 2] = pathTangent[2] * emitPath.speed;
    }
    // Crowd populate (CROWD-FLOW stage 2): the plan's
    // initial velocity — the flow field's direction at the
    // spawn point, scaled by the entry — replaces every
    // other velocity law for the planned particles. The
    // draws above were still consumed, so the stream (and
    // therefore every position and age) is unchanged.
    if (crowdSpawn) {
      velData[i * 4] = crowdSpawn.velocity.x;
      velData[i * 4 + 1] = crowdSpawn.velocity.y;
      velData[i * 4 + 2] = crowdSpawn.velocity.z;
    }
  }
  // Secondary emission (unit SECONDARY-EMISSION): the
  // post-pass over the completed bake (see the option's
  // comment). Skipped entirely while unconfigured.
  if (emitOptions?.secondary) {
    const spawns = planSecondarySpawns(posData, velData, count, ageMax, emitOptions.secondary, seed);
    if (spawns.length > 0) applySecondarySpawns(posData, velData, spawns);
  }
  return { posData, velData };
}

/**
 * Initial State (Grammar 2.0 stage 3, slice S1): build the
 * SAME GpgpuInitialData shape from one solved frame instead
 * of the seeded bake — the extension of this module's
 * texturization path that lets a state-cache frame
 * (lib/gpgpuStateCache.ts) seed the pool so the sim resumes
 * from the solved state. The output contract is the bake's,
 * byte for byte in layout: posData is xyz + age in w (the
 * age column the cache frame carries), velData is xyz + 0
 * in w — the velocity w lane is the Kuramoto phase, the
 * state-cache format stores velocities as triplets (the
 * phase is not in the format), and 0 is exactly the phase
 * the bake seeds, so a restored pool starts phase-coherent
 * just like a fresh bake. A v2 frame's orientation channel
 * (bake A-2 premise fix) rides along as the optional
 * orientData lane when supplied. Returns null when any
 * input length disagrees with count (the caller refuses
 * with the reason; nothing is padded or decimated here
 * either).
 */
export function buildGpgpuInitialDataFromStateFrame(args: {
  count: number;
  /** Frame positions, count x 3 (the cache's stored triplets). */
  positions: Float32Array;
  /** Frame velocities, count x 3. */
  velocities: Float32Array;
  /** Per-particle age, count wide (the cache's 'age' column). */
  ages: Float32Array;
  /** Per-particle accumulated posture, count x 4 quaternions
   *  (x, y, z, w), from a v2 cache frame's orientation
   *  channel. Optional: a v1 frame (or a v2 frame without
   *  the channel) has no posture to restore, and the result
   *  then carries no orientData — the pre-existing contract.
   *  A present-but-mis-sized buffer refuses the whole
   *  conversion (null), like every other lane here. */
  orientations?: Float32Array;
  /** Per-particle parked liquid q, count x 2 (q_den, q_div
   *  interleaved), from a v1 cache frame's liquid q channel
   *  (BK-RF-FIX). Optional under the same discipline as the
   *  posture lane: absent = no solver state to restore (the
   *  resume restarts the solver from q = 0, the pre-channel
   *  behaviour); present-but-mis-sized refuses the whole
   *  conversion (null). */
  liquidQ?: Float32Array;
}): GpgpuInitialData | null {
  const { count, positions, velocities, ages, orientations, liquidQ } = args;
  if (!Number.isInteger(count) || count <= 0) return null;
  if (positions.length !== count * 3 || velocities.length !== count * 3 || ages.length !== count) {
    return null;
  }
  if (orientations !== undefined && orientations.length !== count * 4) {
    return null;
  }
  if (liquidQ !== undefined && liquidQ.length !== count * 2) {
    return null;
  }
  const posData = new Float32Array(count * 4);
  const velData = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    posData[i * 4] = positions[i * 3];
    posData[i * 4 + 1] = positions[i * 3 + 1];
    posData[i * 4 + 2] = positions[i * 3 + 2];
    posData[i * 4 + 3] = ages[i];
    velData[i * 4] = velocities[i * 3];
    velData[i * 4 + 1] = velocities[i * 3 + 1];
    velData[i * 4 + 2] = velocities[i * 3 + 2];
    // velData w (Kuramoto phase) stays 0 — the bake's seed
    // value, see the header note.
  }
  const out: GpgpuInitialData = { posData, velData };
  if (orientations !== undefined) {
    // Posture lane: copied verbatim (the stored shape IS the
    // Orient target's shape, so no interleave is needed). The
    // copy detaches the seed from the cache's frame buffer.
    out.orientData = new Float32Array(orientations);
  }
  if (liquidQ !== undefined) {
    // Liquid q lane: copied verbatim (the stored interleaved
    // shape is the lane's shape end to end). The copy
    // detaches the seed from the cache's frame buffer.
    out.liquidQData = new Float32Array(liquidQ);
  }
  return out;
}
