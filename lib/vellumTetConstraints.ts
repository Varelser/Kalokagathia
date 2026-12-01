import {
  xpbdAlphaTilde,
  xpbdDeltaLambda,
  XPBD_JACOBI_RELAXATION,
} from './xpbdConstraints';
import { tetSignedVolume, type VellumTetTopology } from './vellumTetTopology';

/**
 * XPBD volume-element constraints for the constitutive
 * unit: per-tet volume preservation with physical
 * compliance, plus viscoelastic relaxation of the rest
 * volume (a single relaxation time — the material model's
 * starting depth, per the placement sheet).
 *
 * The constraint is C = V - V_target with the standard
 * tet gradients (each corner's gradient is the opposite
 * face's area vector / 6). The passes mirror the mesh
 * solver's CPU twins (simulateVellumMeshLambdaPass /
 * ApplyPass in lib/vellumMeshGpuSupply.ts) so the solver
 * behaviour is provable at this layer; the GPU substep
 * splice consumes the same payload (tetData / restData /
 * adjacency below) and is the follow-on stage.
 *
 * Viscoelasticity: the target is not the baked rest
 * volume but a RELAXED rest volume that creeps toward
 * the current volume with time constant tau:
 *   target += (V - target) * (1 - exp(-dt / tau))
 * tau = 0 (the default) never creeps — pure elasticity.
 */

/** The four volume gradients of one tet at the given
 *  positions, as [ax, ay, az, bx, ...] (12 numbers). */
export function tetVolumeGradients(
  pos: ArrayLike<number>,
  a: number,
  b: number,
  c: number,
  d: number,
): Float32Array {
  const p = (i: number) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]] as const;
  const [ax, ay, az] = p(a);
  const [bx, by, bz] = p(b);
  const [cx, cy, cz] = p(c);
  const [dx, dy, dz] = p(d);
  const cross = (
    ux: number, uy: number, uz: number,
    vx: number, vy: number, vz: number,
  ) => [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const;
  // From V = det(b-a, c-a, d-a) / 6 directly:
  //   grad_b = ((c-a) x (d-a)) / 6
  //   grad_c = ((d-a) x (b-a)) / 6
  //   grad_d = ((b-a) x (c-a)) / 6
  //   grad_a = -(grad_b + grad_c + grad_d)
  // (verified against finite differences in the unit test).
  const [gbx, gby, gbz] = cross(cx - ax, cy - ay, cz - az, dx - ax, dy - ay, dz - az);
  const [gcx, gcy, gcz] = cross(dx - ax, dy - ay, dz - az, bx - ax, by - ay, bz - az);
  const [gdx, gdy, gdz] = cross(bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az);
  const gax = -(gbx + gcx + gdx);
  const gay = -(gby + gcy + gdy);
  const gaz = -(gbz + gcz + gdz);
  const out = new Float32Array(12);
  out[0] = gax / 6;
  out[1] = gay / 6;
  out[2] = gaz / 6;
  out[3] = gbx / 6;
  out[4] = gby / 6;
  out[5] = gbz / 6;
  out[6] = gcx / 6;
  out[7] = gcy / 6;
  out[8] = gcz / 6;
  out[9] = gdx / 6;
  out[10] = gdy / 6;
  out[11] = gdz / 6;
  return out;
}

/** Advance the relaxed rest volumes toward the current
 *  volumes (the viscoelastic creep). Returns the state
 *  (a fresh array does not alias the input state). */
export function relaxTetRestVolumes(args: {
  restVolumes: ArrayLike<number>;
  currentVolumes: ArrayLike<number>;
  state: ArrayLike<number> | null;
  dt: number;
  tauSeconds: number;
}): Float32Array {
  const n = args.restVolumes.length;
  const out = new Float32Array(n);
  const tau = args.tauSeconds;
  if (!(tau > 0) || !(args.dt > 0)) {
    for (let i = 0; i < n; i++) out[i] = args.state ? args.state[i] : args.restVolumes[i];
    return out;
  }
  const k = 1 - Math.exp(-args.dt / tau);
  for (let i = 0; i < n; i++) {
    const prev = args.state ? args.state[i] : args.restVolumes[i];
    out[i] = prev + (args.currentVolumes[i] - prev) * k;
  }
  return out;
}

/** Lambda pass twin: one Δλ per tet. */
export function simulateVellumTetLambdaPass(args: {
  topology: VellumTetTopology;
  /** The (possibly relaxed) target volume per tet. */
  targetVolumes: ArrayLike<number>;
  invMass: ArrayLike<number>;
  pos: ArrayLike<number>;
  compliance: number;
  dtSub: number;
}): Float32Array {
  const { topology } = args;
  const aT = xpbdAlphaTilde(args.compliance, args.dtSub);
  const out = new Float32Array(topology.tetCount);
  for (let t = 0; t < topology.tetCount; t++) {
    const a = topology.tets[t * 4];
    const b = topology.tets[t * 4 + 1];
    const c = topology.tets[t * 4 + 2];
    const d = topology.tets[t * 4 + 3];
    const volume = tetSignedVolume(args.pos, a, b, c, d);
    const grads = tetVolumeGradients(args.pos, a, b, c, d);
    const corners = [a, b, c, d];
    let denom = 0;
    for (let i = 0; i < 4; i++) {
      const gx = grads[i * 3];
      const gy = grads[i * 3 + 1];
      const gz = grads[i * 3 + 2];
      denom += (args.invMass[corners[i]] ?? 0) * (gx * gx + gy * gy + gz * gz);
    }
    if (denom <= 0) continue;
    out[t] = xpbdDeltaLambda(volume - args.targetVolumes[t], 0, aT, denom);
  }
  return out;
}

/** Apply pass twin: Jacobi corrections + relaxation. */
export function simulateVellumTetApplyPass(args: {
  topology: VellumTetTopology;
  lambdas: ArrayLike<number>;
  invMass: ArrayLike<number>;
  pos: ArrayLike<number>;
}): Float32Array {
  const { topology } = args;
  const out = new Float32Array(args.pos.length);
  for (let i = 0; i < args.pos.length; i++) out[i] = args.pos[i];
  const delta = new Float32Array(args.pos.length);
  for (let t = 0; t < topology.tetCount; t++) {
    const lambda = args.lambdas[t];
    if (lambda === 0) continue;
    const corners = [
      topology.tets[t * 4],
      topology.tets[t * 4 + 1],
      topology.tets[t * 4 + 2],
      topology.tets[t * 4 + 3],
    ];
    const grads = tetVolumeGradients(args.pos, corners[0], corners[1], corners[2], corners[3]);
    for (let i = 0; i < 4; i++) {
      const w = args.invMass[corners[i]] ?? 0;
      if (w === 0) continue;
      delta[corners[i] * 3] += w * lambda * grads[i * 3];
      delta[corners[i] * 3 + 1] += w * lambda * grads[i * 3 + 1];
      delta[corners[i] * 3 + 2] += w * lambda * grads[i * 3 + 2];
    }
  }
  for (let i = 0; i < out.length; i++) out[i] += delta[i] * XPBD_JACOBI_RELAXATION;
  return out;
}

/** The GPU payload for the follow-on substep splice,
 *  mirroring the mesh supply's payload discipline. */
export interface VellumTetSupply {
  tetCount: number;
  /** (a, b, c, d) per tet. */
  tetData: Float32Array;
  /** Rest volume per tet. */
  restData: Float32Array;
  /** Per-vertex adjacency: (tetIndex + 1, corner, 0, 0)
   *  rows of maxDegree per vertex. */
  adjData: Float32Array;
  maxDegree: number;
}

export function buildVellumTetSupply(topology: VellumTetTopology): VellumTetSupply {
  const tetData = new Float32Array(topology.tetCount * 4);
  for (let i = 0; i < topology.tets.length; i++) tetData[i] = topology.tets[i];
  const adjacency = new Map<number, Array<[number, number]>>();
  for (let t = 0; t < topology.tetCount; t++) {
    for (let corner = 0; corner < 4; corner++) {
      const v = topology.tets[t * 4 + corner];
      const list = adjacency.get(v) ?? [];
      list.push([t, corner]);
      adjacency.set(v, list);
    }
  }
  let maxDegree = 0;
  for (const list of adjacency.values()) maxDegree = Math.max(maxDegree, list.length);
  const adjData = new Float32Array(topology.vertexCount * maxDegree * 4);
  for (const [v, list] of adjacency) {
    list.forEach(([t, corner], slot) => {
      const base = (v * maxDegree + slot) * 4;
      adjData[base] = t + 1;
      adjData[base + 1] = corner;
    });
  }
  return {
    tetCount: topology.tetCount,
    tetData,
    restData: new Float32Array(topology.restVolumes),
    adjData,
    maxDegree,
  };
}
