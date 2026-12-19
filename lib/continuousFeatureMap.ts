/** Kalokagathia • A1 continuous feature mapping. Pure logic; all clocks use seconds. */
export interface FeatureTrackConfig {
  readonly featureId: string;
  readonly unit: string;
  /** Time constant of the causal one-pole filter. Zero selects raw ZOH. */
  readonly tauS: number;
  /** Strictly positive lifetime counted from timeS, NOT from availability. */
  readonly maxAgeS: number;
}

export interface FeatureSample {
  readonly featureId: string;
  readonly unit: string;
  readonly windowStartS: number;
  readonly windowEndS: number;
  /** Representative time within this analysis window. */
  readonly timeS: number;
  /** First physical time at which this sample can affect a command. */
  readonly availableS: number;
  readonly valid: boolean;
  /** Finite, including silence (0), if valid; null otherwise. */
  readonly value: number | null;
  readonly reason?: string;
}

export interface FeatureReading {
  readonly status: 'valid' | 'not-arrived' | 'missing' | 'stale';
  readonly filtered: number | null;
  readonly held: number | null;
  readonly sample: FeatureSample | null;
  readonly reason: string | null;
  /** Expiry of the current valid sample only; never discloses a future release. */
  readonly nextBoundaryS: number | null;
}

export interface FeatureTrack {
  read(timeS: number): FeatureReading;
}

/**
 * Indexed causal playback. A batch released together contributes only its
 * latest sample. No backdating, interpolation from future samples or implicit
 * zero-fill. A missing sample or an interval of staleness resets the filter.
 * Contiguous holds (a replacement exactly at expiry) have no such gap.
 * Preprocessing O(n), random access O(log n), independent of read cadence.
 */
export function createFeatureTrack(
  config: FeatureTrackConfig,
  samples: readonly FeatureSample[],
): FeatureTrack {
  const { featureId, unit, tauS, maxAgeS } = config;
  if (typeof featureId !== 'string' || !featureId.trim() ||
      typeof unit !== 'string' || !unit.trim()) {
    throw new TypeError('A1: featureId and unit are required');
  }
  if (!Number.isFinite(tauS) || tauS < 0 || !Number.isFinite(maxAgeS) || maxAgeS <= 0) {
    throw new RangeError('A1: expected finite tauS >= 0 and maxAgeS > 0');
  }
  if (!Array.isArray(samples)) throw new TypeError('A1: samples must be an array');

  type Hold = { sample: FeatureSample; expiry: number; seed: number | null };
  const holds: Hold[] = [];
  for (let i = 0; i < samples.length; i++) {
    const s: FeatureSample | undefined = samples[i];
    if (!s || s.featureId !== featureId || s.unit !== unit) {
      throw new TypeError('A1: missing sample or feature/unit mismatch at ' + i);
    }
    const { windowStartS, timeS, windowEndS, availableS, valid, value, reason } = s;
    if (![windowStartS, timeS, windowEndS, availableS].every(Number.isFinite) ||
        !(windowStartS <= timeS && timeS <= windowEndS && windowEndS <= availableS)) {
      throw new RangeError('A1: invalid window or availability at ' + i);
    }
    if (typeof valid !== 'boolean' || (valid ? !Number.isFinite(value) : value !== null) ||
        (reason !== undefined && (typeof reason !== 'string' || !reason.trim()))) {
      throw new TypeError('A1: invalid feature payload at ' + i);
    }
    const expiry = timeS + maxAgeS;
    if (!Number.isFinite(expiry) || expiry <= timeS) {
      throw new RangeError('A1: unrepresentable expiry at ' + i);
    }
    const prev = holds[holds.length - 1];
    if (prev) {
      if (timeS <= prev.sample.timeS || availableS < prev.sample.availableS) {
        throw new RangeError('A1: need increasing timeS and nondecreasing availableS at ' + i);
      }
      if (availableS === prev.sample.availableS) holds.pop();
    }
    const sample: FeatureSample = Object.freeze({
      featureId, unit, windowStartS, windowEndS, timeS, availableS, valid, value,
      ...(reason === undefined ? {} : { reason }),
    });
    holds.push({ sample, expiry, seed: null });
  }

  // Exact solution for a constant input. Avoid cancellation on small dt
  // and avoid taking the difference of opposite-sign extreme finite values.
  function filteredAt(hold: Hold, t: number): number {
    const target = hold.sample.value!;
    const seed = hold.seed!;
    if (tauS === 0 || seed === target) return target;
    const u = (t - hold.sample.availableS) / tauS;
    const gain = -Math.expm1(-u);
    if ((seed < 0) !== (target < 0)) return seed * Math.exp(-u) + target * gain;
    return gain <= 0.5
      ? seed + (target - seed) * gain
      : target + (seed - target) * Math.exp(-u);
  }

  for (let i = 0; i < holds.length; i++) {
    const h = holds[i]!;
    const t = h.sample.availableS;
    if (!h.sample.valid || t >= h.expiry) continue;
    const prev = holds[i - 1];
    h.seed = prev && prev.seed !== null && t <= prev.expiry
      ? filteredAt(prev, t)
      : h.sample.value;
  }

  function read(timeS: number): FeatureReading {
    if (!Number.isFinite(timeS)) throw new RangeError('A1: nonfinite query time');
    let lo = 0, hi = holds.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (holds[mid]!.sample.availableS <= timeS) lo = mid + 1;
      else hi = mid;
    }
    const h = holds[lo - 1];
    if (!h || !h.sample.valid || timeS >= h.expiry) {
      const status = !h ? 'not-arrived' : !h.sample.valid ? 'missing' : 'stale';
      return Object.freeze({
        status, filtered: null, held: null, sample: h?.sample ?? null,
        reason: status === 'missing' ? h?.sample.reason ?? status : status,
        nextBoundaryS: null,
      });
    }
    return Object.freeze({
      status: 'valid', filtered: filteredAt(h, timeS), held: h.sample.value,
      sample: h.sample, reason: null, nextBoundaryS: h.expiry,
    });
  }
  return Object.freeze({ read });
}


// Smooth in the feature's unit first. Then clamp in that unit, map and clamp in target units.
export interface BindingBase {
  readonly id: string;
  readonly target: string;
  readonly inputMin: number;
  readonly inputMax: number;
  readonly outAtMin: number;
  readonly outAtMax: number;
  readonly limitMin: number;
  readonly limitMax: number;
}

type A1Axis = readonly [number, number, number];
type A1Route =
  | { readonly kind: "force"; readonly axis: A1Axis }
  | { readonly kind: "drag" }
  | { readonly kind: "property"; readonly key: string; readonly unit: string }
  | { readonly kind: "appearance"; readonly key: string; readonly unit: string };

export type FeatureBinding = BindingBase & A1Route;
export interface ContinuousMapperConfig {
  readonly enabled?: boolean;
  readonly track: FeatureTrackConfig;
  readonly bindings: readonly FeatureBinding[];
}

interface A1CommandBase {
  readonly id: string;       // binding ID
  readonly target: string;   // host-defined selector, not a mutable particle index
  readonly timeS: number;
  readonly value: number;
}
export type PhysicsCommand = A1CommandBase & (
  | { readonly kind: "force"; readonly axis: A1Axis; readonly unit: "N" }
  | { readonly kind: "drag"; readonly unit: "kg/s" }
  | { readonly kind: "property"; readonly key: string; readonly unit: string }
);
export type AppearanceCommand = A1CommandBase & {
  readonly kind: "appearance"; readonly key: string; readonly unit: string;
};

export interface BindingDiagnostic {
  readonly id: string;
  readonly input: number;         // filtered input; raw value and causal times in frame.feature.sample
  readonly clampedInput: number;
  readonly unclipped: number;     // affine output BEFORE the final output limits
  readonly value: number;
  readonly inputClipped: boolean;
  readonly outputClipped: boolean;
}

export interface ControlFrame {
  readonly timeS: number;
  readonly reason: string | null;
  readonly feature: FeatureReading | null;
  readonly physics: readonly PhysicsCommand[];
  readonly appearance: readonly AppearanceCommand[];
  readonly diagnostics: readonly BindingDiagnostic[];
}

function a1Label(s: string, what: string): string {
  if (typeof s !== "string" || !s.trim()) throw new TypeError("A1: invalid " + what);
  return s;
}

function a1UnitAxis(axis: A1Axis): A1Axis {
  if (!Array.isArray(axis) || axis.length !== 3) throw new TypeError("A1: expected a 3D axis");
  const [x, y, z] = axis;
  if (![x, y, z].every(Number.isFinite)) throw new RangeError("A1: nonfinite axis");
  const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (scale === 0) throw new RangeError("A1: zero force axis");
  const a = x / scale, b = y / scale, c = z / scale;
  const length = Math.hypot(a, b, c);
  return Object.freeze([a / length, b / length, c / length] as const);
}

function a1CopyBinding(b: FeatureBinding): FeatureBinding {
  const { id, target, inputMin, inputMax, outAtMin, outAtMax, limitMin, limitMax } = b;
  a1Label(id, "binding ID");
  a1Label(target, "target");
  if (![inputMin, inputMax, outAtMin, outAtMax, limitMin, limitMax].every(Number.isFinite)
      || inputMin >= inputMax || limitMin > limitMax) {
    throw new RangeError("A1: invalid range for " + id);
  }
  const base = { id, target, inputMin, inputMax, outAtMin, outAtMax, limitMin, limitMax };
  switch (b.kind) {
    case "force": return { ...base, kind: "force", axis: a1UnitAxis(b.axis) };
    case "drag":
      if (limitMin < 0) throw new RangeError("A1: drag must be nonnegative");
      return { ...base, kind: "drag" };
    case "property":
    case "appearance":
      return { ...base, kind: b.kind, key: a1Label(b.key, "key"), unit: a1Label(b.unit, "unit") };
    default: throw new TypeError("A1: unknown route");
  }
}

// The normalized coordinate and output endpoint difference may overflow even with finite endpoints.
function a1Map(b: FeatureBinding, input: number): BindingDiagnostic {
  if (!Number.isFinite(input)) throw new RangeError("A1: nonfinite filtered feature");
  const { inputMin: lo, inputMax: hi, outAtMin: start, outAtMax: end } = b;
  const x = Math.max(lo, Math.min(hi, input));
  const span = hi - lo;
  const u = Number.isFinite(span) ? (x - lo) / span
    : (x / 2 - lo / 2) / (hi / 2 - lo / 2);
  const raw = u <= 0 ? start : u >= 1 ? end
    : (start < 0) !== (end < 0) ? (1 - u) * start + u * end
    : u <= 0.5 ? start + u * (end - start) : end + (1 - u) * (start - end);
  if (!Number.isFinite(raw)) throw new RangeError("A1: nonfinite command " + b.id);
  const value = Math.max(b.limitMin, Math.min(b.limitMax, raw));
  return { id: b.id, input, clampedInput: x, unclipped: raw, value,
    inputClipped: input !== x, outputClipped: raw !== value };
}

/**
 * Read a complete replacement frame at an absolute simulation time. An empty frame
 * clears this mapper's contribution; it is neither a zero sample nor a hold instruction.
 * The host applies F = axis * value or F = -value * v, and resolves property keys.
 * A read has no side effects. Never integrate a force once per display read.
 */
export function createContinuousMapper(
  config: ContinuousMapperConfig, samples: readonly FeatureSample[],
): { read(timeS: number): ControlFrame } {
  if (config.enabled !== undefined && typeof config.enabled !== "boolean") {
    throw new TypeError("A1: enabled must be a boolean");
  }
  const enabled = config.enabled === true;
  const ids = new Set<string>(), destinations = new Set<string>();
  const bindings: FeatureBinding[] = [];
  if (enabled) {
    for (const source of config.bindings) {
      const b = a1CopyBinding(source);
      const destination = JSON.stringify([b.kind, b.target, "key" in b ? b.key : null]);
      if (ids.has(b.id) || destinations.has(destination)) {
        throw new RangeError("A1: duplicate ID or destination at " + b.id);
      }
      ids.add(b.id);
      destinations.add(destination);
      bindings.push(b);
    }
    if (!bindings.length) throw new RangeError("A1: enabled mapper needs a binding");
  }
  const track = enabled ? createFeatureTrack(config.track, samples) : null;
  return {
    read(timeS: number): ControlFrame {
      if (!Number.isFinite(timeS)) throw new RangeError("A1: nonfinite time");
      const physics: PhysicsCommand[] = [];
      const appearance: AppearanceCommand[] = [];
      const diagnostics: BindingDiagnostic[] = [];
      const feature = track ? track.read(timeS) : null;
      if (!feature || feature.status !== "valid" || feature.filtered === null) {
        return { timeS, reason: feature ? feature.reason ?? feature.status : "disabled",
          feature, physics, appearance, diagnostics };
      }
      for (const b of bindings) {
        const d = a1Map(b, feature.filtered);
        diagnostics.push(d);
        const cmd = { id: b.id, target: b.target, timeS, value: d.value };
        switch (b.kind) {
          case "force": physics.push({ ...cmd, kind: b.kind, axis: b.axis, unit: "N" }); break;
          case "drag": physics.push({ ...cmd, kind: b.kind, unit: "kg/s" }); break;
          case "property": physics.push({ ...cmd, kind: b.kind, key: b.key, unit: b.unit }); break;
          case "appearance": appearance.push({ ...cmd, kind: b.kind, key: b.key, unit: b.unit }); break;
        }
      }
      return { timeS, reason: null, feature, physics, appearance, diagnostics };
    },
  };
}
