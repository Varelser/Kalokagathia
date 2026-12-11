/**
 * Observable extractors operating directly on deterministic GPU readback
 * snapshots (ReadbackSample = DeterministicMeasureSample from
 * lib/gpgpuDeterministicMeasure.ts).
 *
 * Pure post-processing over GPU-readback particle positions/velocities:
 * does NOT implement or require any CPU time-stepping twin.
 */

import type {
  DemHeapObservables,
  DemReferenceTarget,
  EvaluationOutcome,
  ReadbackSample,
  SphDropletObservables,
  SphReferenceTarget,
} from './types.ts';

const PARKED_RADIUS_THRESHOLD = 1000;

function percentileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const clamped = Math.min(1, Math.max(0, q));
  const pos = clamped * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

/**
 * Extract full-field DEM heap morphology and surface angle of repose from
 * a deterministic GPU readback sample.
 *
 * Addresses single-scalar angle non-uniqueness by returning both the flank
 * surface angle of repose AND the full-field radial height profile h(r),
 * aspect ratio, and settled mean speed.
 */
export function measureDemHeapObservables(
  sample: ReadbackSample,
  options?: { numBins?: number; parkedRadius?: number },
): DemHeapObservables {
  const numBins = Math.max(4, options?.numBins ?? 12);
  const parkedRadius = options?.parkedRadius ?? PARKED_RADIUS_THRESHOLD;
  const pos = sample.positions;
  const vel = sample.velocities;
  const totalCount = Math.floor(pos.length / 4);

  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  let speedSum = 0;

  for (let i = 0; i < totalCount; i++) {
    const px = pos[i * 4];
    const py = pos[i * 4 + 1];
    const pz = pos[i * 4 + 2];
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    if (Math.hypot(px, py, pz) > parkedRadius) continue;
    xs.push(px);
    ys.push(py);
    zs.push(pz);
    const vx = vel[i * 4] ?? 0;
    const vy = vel[i * 4 + 1] ?? 0;
    const vz = vel[i * 4 + 2] ?? 0;
    if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)) {
      speedSum += Math.hypot(vx, vy, vz);
    }
  }

  const activeCount = xs.length;
  const parkedFraction = totalCount > 0 ? 1 - activeCount / totalCount : 1;
  if (activeCount < 8) {
    return {
      activeCount,
      parkedFraction,
      centroidXZ: [0, 0],
      floorY: 0,
      peakHeight: 0,
      baseRadiusP95: 0,
      aspectRatio: 0,
      angleDeg: 0,
      flankR2: 0,
      radialBins: Array.from({ length: numBins }, () => 0),
      heightProfile: Array.from({ length: numBins }, () => 0),
      meanSpeed: 0,
    };
  }

  let cx = 0;
  let cz = 0;
  for (let i = 0; i < activeCount; i++) {
    cx += xs[i];
    cz += zs[i];
  }
  cx /= activeCount;
  cz /= activeCount;

  const ySorted = [...ys].sort((a, b) => a - b);
  const floorY = percentileSorted(ySorted, 0.02);

  const radii = new Float64Array(activeCount);
  const heights = new Float64Array(activeCount);
  let peakHeight = 0;
  for (let i = 0; i < activeCount; i++) {
    const r = Math.hypot(xs[i] - cx, zs[i] - cz);
    const h = Math.max(0, ys[i] - floorY);
    radii[i] = r;
    heights[i] = h;
    if (h > peakHeight) peakHeight = h;
  }

  const rSorted = Array.from(radii).sort((a, b) => a - b);
  const baseRadiusP95 = Math.max(1e-6, percentileSorted(rSorted, 0.95));
  const maxR = Math.max(baseRadiusP95, 1e-6);
  const binWidth = maxR / numBins;

  const binHeights: number[][] = Array.from({ length: numBins }, () => []);
  for (let i = 0; i < activeCount; i++) {
    const b = Math.min(numBins - 1, Math.floor(radii[i] / binWidth));
    if (b >= 0) binHeights[b].push(heights[i]);
  }

  const radialBins: number[] = [];
  const heightProfile: number[] = [];
  for (let b = 0; b < numBins; b++) {
    radialBins.push((b + 0.5) * binWidth);
    if (binHeights[b].length === 0) {
      heightProfile.push(0);
    } else {
      binHeights[b].sort((a, c) => a - c);
      heightProfile.push(percentileSorted(binHeights[b], 0.95));
    }
  }

  // Flank linear regression over active slope bins (excluding apex bin 0 and outer skirt)
  const startBin = Math.max(1, Math.floor(numBins * 0.15));
  const endBin = Math.min(numBins - 1, Math.ceil(numBins * 0.85));
  const flankR: number[] = [];
  const flankH: number[] = [];
  for (let b = startBin; b < endBin; b++) {
    if (binHeights[b].length >= 2 && heightProfile[b] > peakHeight * 0.05) {
      flankR.push(radialBins[b]);
      flankH.push(heightProfile[b]);
    }
  }
  // Fallback if pile is very narrow: use all non-empty bins
  if (flankR.length < 2) {
    flankR.length = 0;
    flankH.length = 0;
    for (let b = 0; b < numBins; b++) {
      if (binHeights[b].length > 0) {
        flankR.push(radialBins[b]);
        flankH.push(heightProfile[b]);
      }
    }
  }

  let angleDeg = 0;
  let flankR2 = 0;
  if (flankR.length >= 2) {
    const n = flankR.length;
    let meanR = 0;
    let meanH = 0;
    for (let i = 0; i < n; i++) {
      meanR += flankR[i];
      meanH += flankH[i];
    }
    meanR /= n;
    meanH /= n;
    let cov = 0;
    let varR = 0;
    let varH = 0;
    for (let i = 0; i < n; i++) {
      const dr = flankR[i] - meanR;
      const dh = flankH[i] - meanH;
      cov += dr * dh;
      varR += dr * dr;
      varH += dh * dh;
    }
    const slope = varR > 1e-12 ? cov / varR : 0;
    // Surface descends as r increases -> positive repose angle is atan(-slope)
    angleDeg = Math.max(0, Math.atan(-slope) * (180 / Math.PI));
    flankR2 = varR > 1e-12 && varH > 1e-12 ? Math.min(1, Math.max(0, (cov * cov) / (varR * varH))) : 0;
  }

  return {
    activeCount,
    parkedFraction,
    centroidXZ: [cx, cz],
    floorY,
    peakHeight,
    baseRadiusP95,
    aspectRatio: peakHeight / baseRadiusP95,
    angleDeg,
    flankR2,
    radialBins,
    heightProfile,
    meanSpeed: speedSum / activeCount,
  };
}

/**
 * Evaluate multi-observable loss for a DEM heap against a target angle and
 * optional full-field height profile / aspect ratio.
 */
export function evaluateDemHeapLoss(
  obs: DemHeapObservables,
  target: DemReferenceTarget,
): EvaluationOutcome {
  const wAngle = target.weights?.angle ?? 1.0;
  const wProfile = target.weights?.profile ?? (target.referenceProfile ? 0.5 : 0);
  const wAspect = target.weights?.aspectRatio ?? (target.targetAspectRatio !== undefined ? 0.3 : 0);
  const wUnsettled = target.weights?.unsettled ?? 0.25;

  const angleErr = Math.abs(obs.angleDeg - target.targetAngleDeg) / Math.max(5, target.targetAngleDeg);

  let profileErr = 0;
  if (target.referenceProfile && target.referenceProfile.length > 0) {
    const ref = target.referenceProfile;
    const peak = Math.max(1e-6, obs.peakHeight);
    const refPeak = Math.max(1e-6, ...ref);
    const len = Math.min(obs.heightProfile.length, ref.length);
    let sqSum = 0;
    for (let i = 0; i < len; i++) {
      const d = obs.heightProfile[i] / peak - ref[i] / refPeak;
      sqSum += d * d;
    }
    profileErr = Math.sqrt(sqSum / Math.max(1, len));
  }

  let aspectErr = 0;
  if (target.targetAspectRatio !== undefined && target.targetAspectRatio > 0) {
    aspectErr = Math.abs(obs.aspectRatio - target.targetAspectRatio) / target.targetAspectRatio;
  }

  const maxSpeed = target.maxSettledSpeed ?? 0.5;
  const unsettledErr = obs.meanSpeed > maxSpeed ? (obs.meanSpeed - maxSpeed) / Math.max(0.1, maxSpeed) : 0;

  const loss =
    wAngle * angleErr * angleErr +
    wProfile * profileErr * profileErr +
    wAspect * aspectErr * aspectErr +
    wUnsettled * unsettledErr * unsettledErr;

  const components: Record<string, number> = {
    angleErr,
    unsettledErr,
  };
  if (target.referenceProfile) components.profileErr = profileErr;
  if (target.targetAspectRatio !== undefined) components.aspectErr = aspectErr;

  return {
    loss,
    components,
    observables: {
      angleDeg: obs.angleDeg,
      flankR2: obs.flankR2,
      aspectRatio: obs.aspectRatio,
      peakHeight: obs.peakHeight,
      baseRadiusP95: obs.baseRadiusP95,
      meanSpeed: obs.meanSpeed,
      heightProfile: obs.heightProfile,
    },
  };
}

/**
 * Poly6 SPH density kernel W(r, h) = (315 / (64 * pi * h^9)) * (h^2 - r^2)^3
 * normalized so the density matches the product SPH kernel convention.
 * Alternatively, when `normalizedUnitKernel` is true, uses dimensionless
 * (1 - q^2)^3 matching the lattice droplet calibration convention.
 */
function estimateInteriorDensity(
  xs: readonly number[],
  ys: readonly number[],
  zs: readonly number[],
  cx: number,
  cy: number,
  cz: number,
  coreRadius: number,
  h: number,
  useUnitKernel: boolean,
): number {
  const n = xs.length;
  if (n === 0 || h <= 0) return 0;

  // Spatial hash grid with cell size = h for O(N) neighbour lookup
  const invH = 1 / h;
  const grid = new Map<string, number[]>();
  const keyOf = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;
  for (let i = 0; i < n; i++) {
    const ix = Math.floor(xs[i] * invH);
    const iy = Math.floor(ys[i] * invH);
    const iz = Math.floor(zs[i] * invH);
    const k = keyOf(ix, iy, iz);
    const bucket = grid.get(k);
    if (bucket) bucket.push(i);
    else grid.set(k, [i]);
  }

  const h2 = h * h;
  const poly6Scale = useUnitKernel ? 1 : 315 / (64 * Math.PI * Math.pow(h, 9));
  let rhoSum = 0;
  let coreCount = 0;

  for (let i = 0; i < n; i++) {
    const drC = Math.hypot(xs[i] - cx, ys[i] - cy, zs[i] - cz);
    if (drC > coreRadius) continue;
    const ix = Math.floor(xs[i] * invH);
    const iy = Math.floor(ys[i] * invH);
    const iz = Math.floor(zs[i] * invH);
    let rho = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(keyOf(ix + dx, iy + dy, iz + dz));
          if (!bucket) continue;
          for (let m = 0; m < bucket.length; m++) {
            const j = bucket[m];
            const rx = xs[i] - xs[j];
            const ry = ys[i] - ys[j];
            const rz = zs[i] - zs[j];
            const r2 = rx * rx + ry * ry + rz * rz;
            if (r2 < h2 && r2 > 1e-6) {
              if (useUnitKernel) {
                // Exact product SPH density weight (gpgpuShaderSimulationVelocityMainSphGrains.ts:60):
                // w = max(0, 1 - q^2) with self excluded.
                rho += Math.max(0, 1 - r2 / h2);
              } else {
                const d = h2 - r2;
                rho += poly6Scale * d * d * d;
              }
            }
          }
        }
      }
    }
    rhoSum += rho;
    coreCount += 1;
  }

  return coreCount > 0 ? rhoSum / coreCount : 0;
}

/**
 * Extract SPH droplet morphology and static Laplace surface tension sigma_fit
 * from a deterministic GPU readback sample.
 *
 * Uses the product EOS form documented on SPH_AKINCI_SIGMA_TABLE
 * (lib/gpgpuLifecycle.ts:939):
 *   p_in = eosStiffness * max(0, rho_in - restDensity)
 *   sigma_fit = p_in * R_eff / 2
 *   T_fit = sigma_fit * restDensity
 */
export function measureSphDropletObservables(
  sample: ReadbackSample,
  options: {
    kernelRadius: number;
    restDensity: number;
    eosStiffness?: number;
    coreFraction?: number;
    useUnitKernel?: boolean;
    parkedRadius?: number;
  },
): SphDropletObservables {
  const h = options.kernelRadius;
  const restDensity = Math.max(1e-4, options.restDensity);
  const eosStiffness = options.eosStiffness ?? 3.0;
  const coreFraction = options.coreFraction ?? 0.45;
  const useUnitKernel = options.useUnitKernel ?? true;
  const parkedRadius = options.parkedRadius ?? PARKED_RADIUS_THRESHOLD;

  const pos = sample.positions;
  const vel = sample.velocities;
  const totalCount = Math.floor(pos.length / 4);

  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  let v2Sum = 0;

  for (let i = 0; i < totalCount; i++) {
    const px = pos[i * 4];
    const py = pos[i * 4 + 1];
    const pz = pos[i * 4 + 2];
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    if (Math.hypot(px, py, pz) > parkedRadius) continue;
    xs.push(px);
    ys.push(py);
    zs.push(pz);
    const vx = vel[i * 4] ?? 0;
    const vy = vel[i * 4 + 1] ?? 0;
    const vz = vel[i * 4 + 2] ?? 0;
    if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)) {
      v2Sum += vx * vx + vy * vy + vz * vz;
    }
  }

  const activeCount = xs.length;
  if (activeCount < 8) {
    return {
      activeCount,
      centroid: [0, 0, 0],
      radiusOfGyration: 0,
      effectiveRadius: 0,
      radiusP95: 0,
      sphericity: 0,
      interiorDensity: 0,
      interiorPressure: 0,
      sigmaFit: 0,
      tableTFit: 0,
      rmsSpeed: 0,
    };
  }

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < activeCount; i++) {
    cx += xs[i];
    cy += ys[i];
    cz += zs[i];
  }
  cx /= activeCount;
  cy /= activeCount;
  cz /= activeCount;

  const radii: number[] = [];
  let r2Sum = 0;
  let vxSum = 0;
  let vySum = 0;
  let vzSum = 0;
  for (let i = 0; i < activeCount; i++) {
    const dx = xs[i] - cx;
    const dy = ys[i] - cy;
    const dz = zs[i] - cz;
    const r2 = dx * dx + dy * dy + dz * dz;
    r2Sum += r2;
    vxSum += dx * dx;
    vySum += dy * dy;
    vzSum += dz * dz;
    radii.push(Math.sqrt(r2));
  }

  radii.sort((a, b) => a - b);
  const radiusOfGyration = Math.sqrt(r2Sum / activeCount);
  // For a uniform solid sphere of radius R, Rg = sqrt(3/5) * R => R = sqrt(5/3) * Rg
  const effectiveRadius = Math.sqrt(5 / 3) * radiusOfGyration;
  const radiusP95 = percentileSorted(radii, 0.95);

  const axisSpreads = [
    Math.sqrt(vxSum / activeCount),
    Math.sqrt(vySum / activeCount),
    Math.sqrt(vzSum / activeCount),
  ];
  const minSpread = Math.min(...axisSpreads);
  const maxSpread = Math.max(1e-9, ...axisSpreads);
  const sphericity = Math.min(1, minSpread / maxSpread);

  const coreRadius = Math.max(h * 0.5, effectiveRadius * coreFraction);
  const interiorDensity = estimateInteriorDensity(
    xs,
    ys,
    zs,
    cx,
    cy,
    cz,
    coreRadius,
    h,
    useUnitKernel,
  );
  const interiorPressure = eosStiffness * Math.max(0, interiorDensity - restDensity);
  const sigmaFit = (interiorPressure * effectiveRadius) / 2;
  const tableTFit = sigmaFit * restDensity;

  return {
    activeCount,
    centroid: [cx, cy, cz],
    radiusOfGyration,
    effectiveRadius,
    radiusP95,
    sphericity,
    interiorDensity,
    interiorPressure,
    sigmaFit,
    tableTFit,
    rmsSpeed: Math.sqrt(v2Sum / activeCount),
  };
}

/**
 * Evaluate multi-observable loss for an SPH droplet against target sigma / T
 * and optional radius / sphericity / equilibration constraints.
 */
export function evaluateSphDropletLoss(
  obs: SphDropletObservables,
  target: SphReferenceTarget,
): EvaluationOutcome {
  const wSigma = target.weights?.sigma ?? 1.0;
  const wRadius = target.weights?.radius ?? (target.targetRadius !== undefined ? 0.35 : 0);
  const wSphericity = target.weights?.sphericity ?? 0.25;
  const wSpeed = target.weights?.speed ?? 0.2;

  let sigmaErr = 0;
  if (target.targetT !== undefined && target.targetT > 0) {
    sigmaErr = Math.abs(obs.tableTFit - target.targetT) / target.targetT;
  } else if (target.targetSigma !== undefined && target.targetSigma > 0) {
    sigmaErr = Math.abs(obs.sigmaFit - target.targetSigma) / target.targetSigma;
  }

  let radiusErr = 0;
  if (target.targetRadius !== undefined && target.targetRadius > 0) {
    radiusErr = Math.abs(obs.effectiveRadius - target.targetRadius) / target.targetRadius;
  }

  const minSph = target.minSphericity ?? 0.85;
  const sphericityErr = obs.sphericity < minSph ? (minSph - obs.sphericity) / minSph : 0;

  const maxSpeed = target.maxRmsSpeed ?? 0.5;
  const speedErr = obs.rmsSpeed > maxSpeed ? (obs.rmsSpeed - maxSpeed) / Math.max(0.1, maxSpeed) : 0;

  const loss =
    wSigma * sigmaErr * sigmaErr +
    wRadius * radiusErr * radiusErr +
    wSphericity * sphericityErr * sphericityErr +
    wSpeed * speedErr * speedErr;

  const components: Record<string, number> = {
    sigmaErr,
    sphericityErr,
    speedErr,
  };
  if (target.targetRadius !== undefined) components.radiusErr = radiusErr;

  return {
    loss,
    components,
    observables: {
      sigmaFit: obs.sigmaFit,
      tableTFit: obs.tableTFit,
      effectiveRadius: obs.effectiveRadius,
      sphericity: obs.sphericity,
      interiorDensity: obs.interiorDensity,
      interiorPressure: obs.interiorPressure,
      rmsSpeed: obs.rmsSpeed,
    },
  };
}

/**
 * Generic multi-observable normalized residual loss (supports custom physical
 * targets or externally extracted live-action summary statistics / profiles).
 */
export function computeMultiObservableLoss(
  measured: Record<string, number>,
  reference: ReadonlyArray<{ key: string; target: number; scale?: number; weight?: number }>,
): EvaluationOutcome {
  let loss = 0;
  const components: Record<string, number> = {};
  for (const spec of reference) {
    const val = measured[spec.key];
    const scale = Math.max(1e-9, spec.scale ?? Math.max(1e-3, Math.abs(spec.target)));
    const weight = spec.weight ?? 1;
    const err = Number.isFinite(val) ? Math.abs(val - spec.target) / scale : 10;
    components[spec.key] = err;
    loss += weight * err * err;
  }
  return {
    loss,
    components,
    observables: { ...measured },
  };
}
