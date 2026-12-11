/**
 * Crowd ORCA drive (E04-S1b): the CPU side channel that
 * connects the ORCA twin (lib/gpgpuCrowdOrca.ts) to the
 * product. Per cycle it classifies the bounded agent
 * universe with the CPU crowd spec (lib/steering.ts
 * crowdStateFor over the analytic SDF obstacle — the same
 * inputs the velocity shader's crowd chunk evaluates),
 * converts steering forces into preferred velocities, runs
 * the twin for the MOVE agents, and packs the correction
 * supply the velocity pass consumes (XZ replacement +
 * mask). The scene owns the readback and the supply
 * texture; this module is the pure planning half, the
 * spawn-kin drive's shape.
 *
 * Scope (v1, by the approved connection design):
 * - The ORCA universe is the first CROWD_ORCA_MAX_AGENTS
 *   pool particles in index order. Particles past the cap
 *   are neither corrected nor neighbours; the overflow is
 *   counted and reported.
 * - Steering modes seek (0) and arrive (1) only. In path
 *   (2) or state (3) mode the plan is inactive (the drive
 *   never stands), rather than approximating the target.
 * - AVOID and IDLE agents are not corrected (their velocity
 *   belongs to the state machine's own laws) but ARE
 *   neighbours with reciprocates = false: the MOVE side
 *   takes the full reciprocal share against them.
 * - The obstacle is the analytic SDF primitive only (the
 *   crowd multi-obstacle mesh bodies are GPU-side; an agent
 *   whose nearest obstacle is a mesh body can be classified
 *   MOVE here while the shader puts it in AVOID — the known
 *   seam of the CPU channel, recorded in the unit record).
 */
import type { ParticleConfig } from '../types';
import { sdfDistance, sdfNormal, type SdfShapeId, type Vec3Like } from './particleLifeBehavior';
import {
  CROWD_STATE_IDS,
  crowdAvoidRangeResolved,
  crowdStateFor,
  resolveCrowd,
  resolveSteeringSeek,
  arriveForce,
  seekForce,
} from './steering';
import { orcaComputeVelocity, type OrcaAgentState } from './gpgpuCrowdOrca';

export const CROWD_ORCA_MAX_AGENTS = 512;

const SDF_SHAPE_ID_BY_NAME: Record<ParticleConfig['gpgpuSdfShape'], SdfShapeId> = {
  sphere: 0,
  box: 1,
  torus: 2,
  capsule: 3,
  gyroid: 4,
};

export interface CrowdOrcaPlan {
  active: boolean;
  timeHorizon: number;
  /** Agent radius (key, or half the particle size at 0). */
  radius: number;
  maxSpeed: number;
}

/** The single resolution point for the connection. */
export function resolveCrowdOrca(config: ParticleConfig): CrowdOrcaPlan {
  const steer = resolveSteeringSeek(config);
  const tauRaw = config.gpgpuCrowdOrcaTimeHorizon;
  const radiusRaw = config.gpgpuCrowdOrcaRadius;
  return {
    active: !!config.gpgpuCrowdOrcaEnabled
      && resolveCrowd(config).enabled
      && steer.active
      && (steer.modeId === 0 || steer.modeId === 1)
      && steer.maxSpeed > 0,
    timeHorizon: typeof tauRaw === 'number' && Number.isFinite(tauRaw) ? Math.min(10, Math.max(0.1, tauRaw)) : 2,
    radius: typeof radiusRaw === 'number' && radiusRaw > 0
      ? radiusRaw
      : Math.max(0.05, (config.gpgpuSize || 1) * 0.5),
    maxSpeed: steer.maxSpeed,
  };
}

export interface CrowdOrcaDriveResult {
  /** MOVE agents corrected this cycle. */
  corrected: number;
  /** Pool particles past the universe cap. */
  overflow: number;
  /** Agents in the universe by state. */
  moveCount: number;
  avoidCount: number;
  idleCount: number;
}

/**
 * Run one drive cycle. pos/vel are the readback pool
 * textures (RGBA, texSize x texSize); out is the supply
 * array (same layout): (corrected vx, 0, corrected vz,
 * mask) per texel, zeroed first. dt is the frame step the
 * preferred-velocity conversion integrates over.
 */
export function runCrowdOrcaDriveCycle(
  config: ParticleConfig,
  pos: Float32Array,
  vel: Float32Array,
  texSize: number,
  dt: number,
  out: Float32Array,
): CrowdOrcaDriveResult | null {
  const plan = resolveCrowdOrca(config);
  if (!plan.active) return null;
  const steer = resolveSteeringSeek(config);
  const crowd = resolveCrowd(config);
  const total = texSize * texSize;
  const universe = Math.min(total, CROWD_ORCA_MAX_AGENTS);
  out.fill(0);

  const sdfEnabled = !!config.gpgpuSdfEnabled;
  const sdfShape = SDF_SHAPE_ID_BY_NAME[config.gpgpuSdfShape] ?? 0;
  const sdfCenter: Vec3Like = { x: config.gpgpuSdfX || 0, y: config.gpgpuSdfY || 0, z: config.gpgpuSdfZ || 0 };
  const sdfSize = Math.max(0.001, config.gpgpuSdfSize || 0);
  const stateParams = {
    avoidRange: crowdAvoidRangeResolved(crowd.avoidRange, sdfSize),
    avoidHysteresis: crowd.avoidHysteresis,
    idleSpeed: crowd.idleSpeed,
    idleSpeedOut: crowd.idleSpeedOut,
    idleRadius: crowd.idleRadius > 0 ? crowd.idleRadius : steer.slowingRadius,
  };
  const target = steer.target;

  const agents: OrcaAgentState[] = [];
  const states: number[] = [];
  for (let i = 0; i < universe; i++) {
    const p: Vec3Like = { x: pos[i * 4], y: pos[i * 4 + 1], z: pos[i * 4 + 2] };
    const v: Vec3Like = { x: vel[i * 4], y: vel[i * 4 + 1], z: vel[i * 4 + 2] };
    const toTarget: Vec3Like = { x: target.x - p.x, y: target.y - p.y, z: target.z - p.z };
    const distToTarget = Math.hypot(toTarget.x, toTarget.y, toTarget.z);
    const speed = Math.hypot(v.x, v.y, v.z);
    let sd = Number.POSITIVE_INFINITY;
    let velNormal = 0;
    if (sdfEnabled) {
      sd = sdfDistance(sdfShape, p, sdfCenter, sdfSize);
      const n = sdfNormal(sdfShape, p, sdfCenter, sdfSize);
      velNormal = v.x * n.x + v.y * n.y + v.z * n.z;
    }
    const state = crowdStateFor({
      sdfEnabled,
      sd,
      velNormal,
      speed,
      distToTarget,
      towardTarget: distToTarget > 1e-9 ? (v.x * toTarget.x + v.y * toTarget.y + v.z * toTarget.z) / distToTarget : 0,
    }, stateParams);
    states.push(state);
    // Preferred velocity: the steering force integrated
    // over the step, clamped to maxSpeed in the XZ plane
    // (ORCA governs XZ only).
    let prefX = v.x;
    let prefZ = v.z;
    if (state === CROWD_STATE_IDS.move) {
      const force = steer.modeId === 1
        ? arriveForce(p, v, target, steer.maxSpeed, steer.slowingRadius, steer.maxForce)
        : seekForce(p, v, target, steer.maxSpeed, steer.maxForce);
      prefX = v.x + force.x * dt;
      prefZ = v.z + force.z * dt;
      const prefLen = Math.hypot(prefX, prefZ);
      if (prefLen > plan.maxSpeed) {
        prefX *= plan.maxSpeed / prefLen;
        prefZ *= plan.maxSpeed / prefLen;
      }
    }
    agents.push({
      position: [p.x, p.z],
      velocity: [v.x, v.z],
      preferredVelocity: [prefX, prefZ],
      radius: plan.radius,
      maxSpeed: plan.maxSpeed,
      reciprocates: state === CROWD_STATE_IDS.move,
    });
  }

  let corrected = 0;
  let moveCount = 0;
  let avoidCount = 0;
  let idleCount = 0;
  const params = { timeHorizon: plan.timeHorizon };
  for (let i = 0; i < universe; i++) {
    if (states[i] === CROWD_STATE_IDS.avoid) avoidCount++;
    else if (states[i] === CROWD_STATE_IDS.idle) idleCount++;
    else moveCount++;
    if (states[i] !== CROWD_STATE_IDS.move) continue;
    const next = orcaComputeVelocity(i, agents, params, dt);
    out[i * 4] = next[0];
    out[i * 4 + 1] = 0;
    out[i * 4 + 2] = next[1];
    out[i * 4 + 3] = 1;
    corrected++;
  }
  return { corrected, overflow: total - universe, moveCount, avoidCount, idleCount };
}
