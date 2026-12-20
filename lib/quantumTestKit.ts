/** Shared check-recording framework for the quantum dedicated test suites
 * (#299 quantumState / #305 quantumPhase / #306 quantumScattering /
 * #307 quantumMeasurement / #308 quantumSpin). Extracted in QUANTUM-COMMON-4
 * (design candidate C9): the check record shape, the status formula, the
 * tolerance lookup and the tolerance-vocabulary validation were duplicated
 * per suite. The metric vocabularies, the messages and the per-suite
 * recording policies stay with each suite and are passed in through the
 * policy argument. The independent oracles inside the suites (direct DFT,
 * continuum transfer, scalar references) are deliberately not part of this
 * kit: their independence from the implementation is their purpose.
 */

export type QuantumCheckStatus = "unavailable" | "unrated" | "pass" | "fail";

export interface QuantumCheckRecord<Metric extends string = string> {
  name: string;
  metric: Metric | "structure";
  actual: number | boolean | null;
  expected: number | boolean;
  error: number | null;
  tolerance: number | null;
  status: QuantumCheckStatus;
  reason: string | null;
}

/** Validate a caller-supplied tolerance table against a suite's metric
 * vocabulary. The error message is suite-specific and supplied by the caller. */
export function validateQuantumTolerances<Metric extends string>(
  metrics: readonly Metric[],
  tolerances: Partial<Record<Metric, number>>,
  describe: (key: string) => string,
): void {
  for (const [key, value] of Object.entries(tolerances)) {
    if (!metrics.includes(key as Metric) || !Number.isFinite(value) || (value as number) < 0)
      throw new RangeError(describe(key));
  }
}

export interface QuantumRecorderPolicy<Metric extends string> {
  /** Reason recorded for a missing observation when the caller passes none. */
  defaultReason?: string;
  /** Reason recorded when a check has an error but no tolerance (unrated). */
  unratedReason?: string | null;
  /** When set, a non-finite expected value throws a RangeError carrying
   * this message. When unset, expected values are not checked. */
  expectedError?: (name: string) => string;
  /** When set, a non-null non-finite observation throws a RangeError
   * carrying this message. When unset, such an observation is recorded
   * as missing (null) instead. */
  actualError?: (name: string) => string;
  /** Error measure; defaults to the absolute difference. */
  errorOf?: (actual: number, expected: number, metric: Metric) => number;
  /** #305 records structure checks with tolerance before error; every other
   * suite uses error before tolerance. Key order is observable in the
   * serialized check output, so it is part of the policy. */
  structureToleranceFirst?: boolean;
}

export interface QuantumRecorder<Metric extends string> {
  checks: QuantumCheckRecord<Metric>[];
  measure(name: string, metric: Metric, actual: number | null | undefined,
          expected: number, reason?: string): void;
  invariant(name: string, actual: boolean | null, reason?: string): void;
}

export function createQuantumRecorder<Metric extends string>(
  tolerances: Partial<Record<Metric, number>>,
  policy: QuantumRecorderPolicy<Metric> = {},
): QuantumRecorder<Metric> {
  const checks: QuantumCheckRecord<Metric>[] = [];
  const defaultReason = policy.defaultReason ?? null;
  function measure(name: string, metric: Metric, actual: number | null | undefined,
                   expected: number, reason?: string): void {
    if (policy.expectedError !== undefined && !Number.isFinite(expected))
      throw new RangeError(policy.expectedError(name));
    if (policy.actualError !== undefined && actual !== null && !Number.isFinite(actual as number))
      throw new RangeError(policy.actualError(name));
    const value = actual !== null && Number.isFinite(actual as number) ? (actual as number) : null;
    const error = value === null ? null
      : policy.errorOf ? policy.errorOf(value, expected, metric) : Math.abs(value - expected);
    const tolerance = tolerances[metric] ?? null;
    checks.push({
      name, metric, actual: value, expected, error, tolerance,
      status: error === null ? "unavailable" : tolerance === null ? "unrated"
        : error <= tolerance ? "pass" : "fail",
      reason: error === null ? (reason ?? defaultReason)
        : tolerance === null ? (policy.unratedReason ?? null) : null,
    });
  }
  function invariant(name: string, actual: boolean | null, reason?: string): void {
    const status: QuantumCheckStatus =
      actual === null ? "unavailable" : actual ? "pass" : "fail";
    const resolved = actual === null ? (reason ?? defaultReason) : null;
    if (policy.structureToleranceFirst) {
      const record: QuantumCheckRecord<Metric> = {
        name, metric: "structure", actual, expected: true,
        tolerance: null, error: null, status, reason: resolved,
      };
      checks.push(record);
    } else {
      const record: QuantumCheckRecord<Metric> = {
        name, metric: "structure", actual, expected: true,
        error: null, tolerance: null, status, reason: resolved,
      };
      checks.push(record);
    }
  }
  return { checks, measure, invariant };
}

/** Largest absolute pointwise difference between two diagnostic arrays.
 * Callers keep their own length-mismatch errors and their own field-level
 * composition, so each suite's mismatch error stays exactly as it was;
 * lengths are assumed equal here. */
export function maxAbsDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let d = 0;
  for (let j = 0; j < a.length; j++) d = Math.max(d, Math.abs(a[j]! - b[j]!));
  return d;
}
