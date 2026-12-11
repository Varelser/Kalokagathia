/**
 * Static calibration table builders and formatters (batch3 u7).
 *
 * Converts fitted BO results into the exact formats consumed by the existing
 * product calibration tables:
 *   1. GRAINS_DEM_REPOSE_TABLE in lib/gpgpuGrains.ts
 *      -> readonly GrainsDemReposeRow[] = [{ angleDeg, muS, rollingFriction }, ...]
 *   2. SPH_AKINCI_SIGMA_TABLE in lib/gpgpuLifecycle.ts
 *      -> ReadonlyArray<readonly [number, number]> = [[strength, T], ...]
 *
 * Does NOT mutate product files automatically: outputs validated JSON and
 * drop-in TypeScript source snippets for commander review / adoption.
 */

import type { DemReposeTableRow, SphAkinciSigmaTableEntry } from './types.ts';

export interface DemTableValidation {
  ok: boolean;
  errors: string[];
  rows: DemReposeTableRow[];
}

export interface SphTableValidation {
  ok: boolean;
  errors: string[];
  entries: SphAkinciSigmaTableEntry[];
  maxRelativeResidual: number;
}

function roundTo(v: number, digits: number): number {
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

/**
 * Build and validate a GRAINS_DEM_REPOSE_TABLE-compatible table from fitted
 * target-angle calibration runs.
 *
 * Matches the invariants pinned by scripts/phase20-dem.test.mjs:
 * - Strictly increasing angleDeg
 * - Non-decreasing rollingFriction (enforced by monotone envelope if requested)
 * - Finite non-negative muS and rollingFriction
 */
export function buildDemReposeTable(
  fitted: readonly DemReposeTableRow[],
  options?: { enforceMonotoneRolling?: boolean; roundDigits?: number },
): DemTableValidation {
  const enforceMonotone = options?.enforceMonotoneRolling ?? true;
  const digits = options?.roundDigits ?? 4;
  const errors: string[] = [];

  if (fitted.length < 2) {
    return { ok: false, errors: ['DEM repose table requires at least 2 rows'], rows: [] };
  }

  const sorted = [...fitted]
    .map((r) => ({
      angleDeg: roundTo(r.angleDeg, digits),
      muS: roundTo(Math.max(0, r.muS), digits),
      rollingFriction: roundTo(Math.max(0, r.rollingFriction), digits),
    }))
    .sort((a, b) => a.angleDeg - b.angleDeg);

  if (enforceMonotone) {
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].rollingFriction < sorted[i - 1].rollingFriction) {
        sorted[i].rollingFriction = sorted[i - 1].rollingFriction;
      }
      if (sorted[i].muS < sorted[i - 1].muS) {
        sorted[i].muS = sorted[i - 1].muS;
      }
    }
  }

  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    if (!Number.isFinite(r.angleDeg) || !Number.isFinite(r.muS) || !Number.isFinite(r.rollingFriction)) {
      errors.push(`Row ${i} has non-finite values`);
    }
    if (i > 0) {
      if (r.angleDeg <= sorted[i - 1].angleDeg) {
        errors.push(`angleDeg must be strictly increasing at row ${i} (${r.angleDeg} <= ${sorted[i - 1].angleDeg})`);
      }
      if (r.rollingFriction < sorted[i - 1].rollingFriction) {
        errors.push(`rollingFriction decreased at row ${i} (${r.rollingFriction} < ${sorted[i - 1].rollingFriction})`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    rows: sorted,
  };
}

/**
 * Evaluate log-log piecewise power interpolation on an SPH_AKINCI_SIGMA_TABLE
 * (mirrors akinciSigmaTableT in lib/gpgpuLifecycle.ts).
 */
export function interpolateSphSigmaTableT(
  table: readonly SphAkinciSigmaTableEntry[],
  strength: number,
): number {
  if (strength <= 0 || table.length < 2) return 0;
  let i = 0;
  if (strength >= table[table.length - 1][0]) i = table.length - 2;
  else while (i < table.length - 2 && strength > table[i + 1][0]) i++;
  const [a0, t0] = table[i];
  const [a1, t1] = table[i + 1];
  const p = Math.log(t1 / t0) / Math.log(a1 / a0);
  return t0 * Math.pow(strength / a0, p);
}

/**
 * Build and validate an SPH_AKINCI_SIGMA_TABLE-compatible table from fitted
 * (strength, T) or (strength, sigma, restDensity) calibration points.
 *
 * Matches the invariants pinned by scripts/surface-force.test.mjs:
 * - Strictly increasing positive strength (node[0])
 * - Strictly increasing positive T = sigma * rho0 (node[1])
 * - Relative residual against all supplied calibration points reported
 */
export function buildSphAkinciSigmaTable(
  fitted: ReadonlyArray<{ strength: number; tableT?: number; sigma?: number; restDensity?: number }>,
  options?: { roundDigits?: number },
): SphTableValidation {
  const digits = options?.roundDigits ?? 4;
  const errors: string[] = [];

  if (fitted.length < 2) {
    return {
      ok: false,
      errors: ['SPH Akinci sigma table requires at least 2 nodes'],
      entries: [],
      maxRelativeResidual: Infinity,
    };
  }

  const rawPairs = fitted
    .map((pt) => {
      const tVal =
        pt.tableT !== undefined
          ? pt.tableT
          : pt.sigma !== undefined && pt.restDensity !== undefined
            ? pt.sigma * pt.restDensity
            : NaN;
      return {
        strength: roundTo(pt.strength, digits),
        t: roundTo(tVal, digits),
      };
    })
    .sort((a, b) => a.strength - b.strength);

  const entries: SphAkinciSigmaTableEntry[] = rawPairs.map((p) => [p.strength, p.t] as const);

  for (let i = 0; i < entries.length; i++) {
    const [a, t] = entries[i];
    if (!Number.isFinite(a) || a <= 0) errors.push(`Node ${i} strength must be positive finite (got ${a})`);
    if (!Number.isFinite(t) || t <= 0) errors.push(`Node ${i} T must be positive finite (got ${t})`);
    if (i > 0) {
      if (a <= entries[i - 1][0]) errors.push(`strength must be strictly increasing at node ${i}`);
      if (t <= entries[i - 1][1]) errors.push(`T must be strictly increasing at node ${i} (${t} <= ${entries[i - 1][1]})`);
    }
  }

  let maxRelativeResidual = 0;
  if (errors.length === 0) {
    for (const pt of rawPairs) {
      const pred = interpolateSphSigmaTableT(entries, pt.strength);
      const rel = Math.abs(pred / pt.t - 1);
      if (rel > maxRelativeResidual) maxRelativeResidual = rel;
    }
  } else {
    maxRelativeResidual = Infinity;
  }

  return {
    ok: errors.length === 0,
    errors,
    entries,
    maxRelativeResidual,
  };
}

/** Format a validated DEM table as a drop-in TypeScript snippet for lib/gpgpuGrains.ts. */
export function formatDemReposeTableTs(rows: readonly DemReposeTableRow[]): string {
  const lines = [
    'export const GRAINS_DEM_REPOSE_TABLE: readonly GrainsDemReposeRow[] = [',
    ...rows.map(
      (r) =>
        `  { angleDeg: ${r.angleDeg}, muS: ${r.muS}, rollingFriction: ${r.rollingFriction} },`,
    ),
    '];',
  ];
  return lines.join('\n') + '\n';
}

/** Format a validated SPH table as a drop-in TypeScript snippet for lib/gpgpuLifecycle.ts. */
export function formatSphAkinciSigmaTableTs(entries: readonly SphAkinciSigmaTableEntry[]): string {
  const lines = [
    'export const SPH_AKINCI_SIGMA_TABLE: ReadonlyArray<readonly [number, number]> = [',
    ...entries.map(([a, t]) => `  [${a}, ${t}],`),
    '];',
  ];
  return lines.join('\n') + '\n';
}
