/**
 * U6-3 — the pair kernel: Lennard-Jones forces and their
 * directional derivative, evaluated together.
 *
 * J22: the force formula is NOT shared with U6-2. It is a copy of
 * lib/mdSolver.ts (makeLennardJonesPotential, minImage,
 * accumulatePair, computeForcesBrute), written with the same
 * operation order, and scripts/md-grad-u63-core.test.mjs pins the
 * forces to be bitwise equal to the original. When mdSolver.ts
 * changes its formula that test fails; update this copy then.
 *
 * Arrays are flat (n*3) and caller-owned. Nothing is allocated in
 * the pair loop. The force Jacobian is symmetric (the force is
 * conservative), so forceJvp serves both the forward tangent and
 * the adjoint.
 */

export interface LjKernelParameters { sigma: number; epsilon: number; cutoff: number }

/** Force factor f in F_i += f * (x_i - x_j). */
export function ljForceFactor(r2: number, p: LjKernelParameters): number {
  const s2 = p.sigma * p.sigma;
  const sr6 = Math.pow(s2 / r2, 3);
  return (24 * p.epsilon * (2 * sr6 * sr6 - sr6)) / r2;
}

/** d f / d(r^2). */
export function ljForceFactorDr2(r2: number, p: LjKernelParameters): number {
  const s2 = p.sigma * p.sigma;
  const sr6 = Math.pow(s2 / r2, 3);
  return (24 * p.epsilon * (4 * sr6 - 14 * sr6 * sr6)) / (r2 * r2);
}

/** Tracks what the force evaluations of one run passed through.
 *  Also builds a signature of the discrete branches taken, so two
 *  runs can be compared for a split (J9, J18). */
export interface BranchTracker {
  inRange: Uint8Array;
  image: Int32Array;
  evaluations: number;
  cutoffCrossings: number;
  imageSwitches: number;
  /** Coincident pairs (r2 === 0) skipped by the solver's guard. */
  guards: { evaluation: number; i: number; j: number }[];
  hashA: number;
  hashB: number;
}

export function createBranchTracker(n: number): BranchTracker {
  const pairs = (n * (n - 1)) / 2;
  return {
    inRange: new Uint8Array(pairs), image: new Int32Array(pairs), evaluations: 0,
    cutoffCrossings: 0, imageSwitches: 0, guards: [], hashA: 0x811c9dc5 | 0, hashB: 0x1234567 | 0,
  };
}

export function branchSignature(t: BranchTracker): string {
  return `${t.evaluations}:${t.hashA >>> 0}:${t.hashB >>> 0}:${t.guards.length}`;
}

function hashIn(t: BranchTracker, v: number): void {
  t.hashA = Math.imul(t.hashA ^ v, 0x01000193);
  t.hashB = (Math.imul(t.hashB, 0x5bd1e995) + v + 0x3c6ef372) | 0;
}

/** Forces only. `images` are the net periodic wraps per coordinate;
 *  they are read only when a tracker is given. */
export function evaluateForces(
  n: number, pos: Float64Array, L: number, p: LjKernelParameters, force: Float64Array,
  tracker: BranchTracker | null, images: Int32Array | null,
): void {
  force.fill(0);
  const { epsilon, cutoff: rc } = p;
  const s2 = p.sigma * p.sigma;
  const rc2 = rc * rc;
  const first = tracker !== null && tracker.evaluations === 0;
  let pair = -1;
  for (let i = 0; i < n; i++) {
    const a = i * 3;
    for (let j = i + 1; j < n; j++) {
      pair++;
      const b = j * 3;
      const rx = pos[a] - pos[b], ry = pos[a + 1] - pos[b + 1], rz = pos[a + 2] - pos[b + 2];
      const kx = Math.round(rx / L), ky = Math.round(ry / L), kz = Math.round(rz / L);
      const dx = rx - L * kx, dy = ry - L * ky, dz = rz - L * kz;
      const r2 = dx * dx + dy * dy + dz * dz;
      if (r2 >= rc2 || r2 === 0) {
        if (tracker !== null) {
          if (r2 === 0) {
            tracker.guards.push({ evaluation: tracker.evaluations, i, j });
            hashIn(tracker, ~pair);
          }
          if (tracker.inRange[pair] === 1) {
            tracker.inRange[pair] = 0;
            tracker.cutoffCrossings++;
          }
        }
        continue;
      }
      if (tracker !== null) {
        // Image index of the pair in continuous coordinates, so that
        // a wrap of i or j is not mistaken for an image switch.
        let mx = kx, my = ky, mz = kz;
        if (images !== null) {
          mx += images[a] - images[b]; my += images[a + 1] - images[b + 1]; mz += images[a + 2] - images[b + 2];
        }
        const code = (Math.imul(mx, 1000003) + Math.imul(my, 1009) + mz) | 0;
        if (tracker.inRange[pair] === 0) {
          tracker.inRange[pair] = 1;
          if (!first) tracker.cutoffCrossings++;
        } else if (tracker.image[pair] !== code) {
          tracker.imageSwitches++;
        }
        tracker.image[pair] = code;
        hashIn(tracker, pair);
        hashIn(tracker, code);
      }
      const sr6 = Math.pow(s2 / r2, 3);
      const f = (24 * epsilon * (2 * sr6 * sr6 - sr6)) / r2;
      force[a] += f * dx; force[a + 1] += f * dy; force[a + 2] += f * dz;
      force[b] -= f * dx; force[b + 1] -= f * dy; force[b + 2] -= f * dz;
    }
  }
  if (tracker !== null) {
    tracker.evaluations++;
    hashIn(tracker, -1);
  }
}

export interface ForceJvpOutput {
  force: Float64Array;
  /** J(pos) * dpos, plus the parameter directions when given. */
  dforce: Float64Array;
  /** Per-component sum of |terms| added into dforce, or null. */
  scale: Float64Array | null;
  /** sum_i dpos_i . dF_i/d(epsilon) and .../d(sigma): what the
   *  adjoint needs when dpos is the force cotangent. */
  dotEpsilon: number;
  dotSigma: number;
  /** Sums of |terms| behind the two above; 0 without `scale`. */
  dotEpsilonScale: number;
  dotSigmaScale: number;
}

export function createForceJvpOutput(n: number, withScale: boolean): ForceJvpOutput {
  return {
    force: new Float64Array(n * 3), dforce: new Float64Array(n * 3),
    scale: withScale ? new Float64Array(n * 3) : null, dotEpsilon: 0, dotSigma: 0,
    dotEpsilonScale: 0, dotSigmaScale: 0,
  };
}

/** Force and directional derivative in one pair loop. The cutoff is
 *  held fixed: which pairs interact is taken from `pos` (J14: the
 *  derivative is along the recorded branches). */
export function forceJvp(
  n: number, pos: Float64Array, L: number, p: LjKernelParameters,
  dpos: Float64Array, depsilon: number, dsigma: number, out: ForceJvpOutput,
): void {
  const { force, dforce, scale } = out;
  force.fill(0); dforce.fill(0);
  if (scale !== null) scale.fill(0);
  let dotEpsilon = 0, dotSigma = 0, dotEpsilonScale = 0, dotSigmaScale = 0;
  const { epsilon, sigma, cutoff: rc } = p;
  const s2 = sigma * sigma;
  const rc2 = rc * rc;
  for (let i = 0; i < n; i++) {
    const a = i * 3;
    for (let j = i + 1; j < n; j++) {
      const b = j * 3;
      const rx = pos[a] - pos[b], ry = pos[a + 1] - pos[b + 1], rz = pos[a + 2] - pos[b + 2];
      const dx = rx - L * Math.round(rx / L);
      const dy = ry - L * Math.round(ry / L);
      const dz = rz - L * Math.round(rz / L);
      const r2 = dx * dx + dy * dy + dz * dz;
      if (r2 >= rc2 || r2 === 0) continue;
      const sr6 = Math.pow(s2 / r2, 3);
      const f = (24 * epsilon * (2 * sr6 * sr6 - sr6)) / r2;
      force[a] += f * dx; force[a + 1] += f * dy; force[a + 2] += f * dz;
      force[b] -= f * dx; force[b + 1] -= f * dy; force[b + 2] -= f * dz;

      const fr2 = (24 * epsilon * (4 * sr6 - 14 * sr6 * sr6)) / (r2 * r2);
      const fEps = f / epsilon;
      const fSig = (24 * epsilon * (24 * sr6 * sr6 - 6 * sr6)) / (sigma * r2);
      const ex = dpos[a] - dpos[b], ey = dpos[a + 1] - dpos[b + 1], ez = dpos[a + 2] - dpos[b + 2];
      const de = dx * ex + dy * ey + dz * ez;
      const g = 2 * fr2 * de + fEps * depsilon + fSig * dsigma;
      const tx = f * ex + g * dx, ty = f * ey + g * dy, tz = f * ez + g * dz;
      dforce[a] += tx; dforce[a + 1] += ty; dforce[a + 2] += tz;
      dforce[b] -= tx; dforce[b + 1] -= ty; dforce[b + 2] -= tz;
      dotEpsilon += fEps * de;
      dotSigma += fSig * de;
      if (scale !== null) {
        const ux = Math.abs(f * ex) + Math.abs(g * dx);
        const uy = Math.abs(f * ey) + Math.abs(g * dy);
        const uz = Math.abs(f * ez) + Math.abs(g * dz);
        scale[a] += ux; scale[a + 1] += uy; scale[a + 2] += uz;
        scale[b] += ux; scale[b + 1] += uy; scale[b + 2] += uz;
        const deAbs = Math.abs(dx * ex) + Math.abs(dy * ey) + Math.abs(dz * ez);
        dotEpsilonScale += Math.abs(fEps) * deAbs;
        dotSigmaScale += Math.abs(fSig) * deAbs;
      }
    }
  }
  out.dotEpsilon = dotEpsilon;
  out.dotSigma = dotSigma;
  out.dotEpsilonScale = dotEpsilonScale;
  out.dotSigmaScale = dotSigmaScale;
}
