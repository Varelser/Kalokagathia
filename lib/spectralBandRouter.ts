/** Kalokagathia • A2 independent band routing. Pure logic; times in seconds. */
export interface BandTrackConfig {
  readonly streamId: string;
  /** Common additive linear unit for all band integrals. */
  readonly unit: string;
  /** Declared band order, also the column order of the routing matrix. */
  readonly bandIds: readonly string[];
  /** Positive lifetime measured from representative time, not from release. */
  readonly maxAgeS: number;
}

export interface BandValue {
  readonly bandId: string;
  readonly value: number;
}

export interface BandSample {
  readonly streamId: string;
  readonly unit: string;
  readonly windowStartS: number;
  readonly windowEndS: number;
  readonly timeS: number;
  readonly availableS: number;
  readonly valid: boolean;
  /** Complete frame, one integral per band (any order), or null when missing. */
  readonly values: readonly BandValue[] | null;
  readonly reason?: string;
}

export interface BandReading {
  readonly status: 'valid' | 'not-arrived' | 'missing' | 'stale';
  readonly raw: readonly number[] | null;
  readonly total: number | null;
  /** Null for silence (valid raw and total zero) or unavailable data. */
  readonly shape: readonly number[] | null;
  readonly sample: BandSample | null;
  readonly reason: string | null;
  /** Current valid hold's expiry only; no metadata about future arrivals. */
  readonly nextBoundaryS: number | null;
}

export interface BandTrack {
  readonly bandIds: readonly string[];
  readonly unit: string;
  read(timeS: number): BandReading;
}

/**
 * Caller supplies non-overlapping band integrals in a single linear unit,
 * not dB, spectral densities, per-bin means or unconverted RMS amplitudes.
 * The stream ID must bind a fixed analysis definition. T is the sum over
 * declared bands only. Shape is b/T, with no epsilon or substitute at T=0.
 * Indexed causal zero-order hold: no backdating, partial frames or zero-fill.
 * Equal release times resolve to the last representative time of the batch.
 */
export function createBandTrack(
  config: BandTrackConfig,
  samples: readonly BandSample[],
): BandTrack {
  const { streamId, unit, maxAgeS } = config;
  if (typeof streamId !== 'string' || !streamId.trim() ||
      typeof unit !== 'string' || !unit.trim()) {
    throw new TypeError('A2: streamId and unit are required');
  }
  if (!Number.isFinite(maxAgeS) || maxAgeS <= 0) {
    throw new RangeError('A2: expected finite maxAgeS > 0');
  }
  if (!Array.isArray(config.bandIds) || !config.bandIds.length || !Array.isArray(samples)) {
    throw new TypeError('A2: expected nonempty bandIds and an array of samples');
  }
  const bandIds: readonly string[] = Object.freeze([...config.bandIds]);
  const declared = new Set(bandIds);
  if (declared.size !== bandIds.length ||
      bandIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw new TypeError('A2: band IDs must be unique nonempty strings');
  }

  type Hold = {
    sample: BandSample; expiry: number; raw: readonly number[] | null;
    total: number | null; shape: readonly number[] | null;
  };
  const holds: Hold[] = [];
  for (let i = 0; i < samples.length; i++) {
    const s: BandSample | undefined = samples[i];
    if (!s || s.streamId !== streamId || s.unit !== unit) {
      throw new TypeError('A2: missing sample or stream/unit mismatch at ' + i);
    }
    const { windowStartS, windowEndS, timeS, availableS, valid, values, reason } = s;
    if (![windowStartS, timeS, windowEndS, availableS].every(Number.isFinite) ||
        !(windowStartS <= timeS && timeS <= windowEndS && windowEndS <= availableS)) {
      throw new RangeError('A2: invalid window or availability at ' + i);
    }
    if (typeof valid !== 'boolean' ||
        (valid ? !Array.isArray(values) || values.length !== bandIds.length : values !== null) ||
        (reason !== undefined && (typeof reason !== 'string' || !reason.trim()))) {
      throw new TypeError('A2: invalid frame at ' + i);
    }
    const expiry = timeS + maxAgeS;
    if (!Number.isFinite(expiry) || expiry <= timeS) {
      throw new RangeError('A2: unrepresentable expiry at ' + i);
    }
    const prev = holds[holds.length - 1];
    if (prev) {
      if (timeS <= prev.sample.timeS || availableS < prev.sample.availableS) {
        throw new RangeError('A2: need increasing timeS and nondecreasing availableS at ' + i);
      }
      if (availableS === prev.sample.availableS) holds.pop();
    }

    let canonical: readonly BandValue[] | null = null;
    let raw: readonly number[] | null = null;
    let total: number | null = null;
    let shape: readonly number[] | null = null;
    if (values !== null) {
      const byId = new Map<string, number>();
      for (const v of values) {
        if (!v || !declared.has(v.bandId) || byId.has(v.bandId)) {
          throw new TypeError('A2: unknown, missing or duplicate band at ' + i);
        }
        if (!Number.isFinite(v.value) || v.value < 0) {
          throw new RangeError('A2: invalid band integral at ' + i);
        }
        byId.set(v.bandId, v.value === 0 ? 0 : v.value);
      }
      // Equal lengths, membership and uniqueness imply full coverage.
      raw = Object.freeze(bandIds.map(id => byId.get(id)!));
      canonical = Object.freeze(bandIds.map(bandId =>
        Object.freeze({ bandId, value: byId.get(bandId)! })));
      // Compensated sum in the declared column order, not incoming wire order.
      let sum = 0, correction = 0;
      for (const x of raw) {
        const next = sum + x;
        correction += sum >= x ? (sum - next) + x : (x - next) + sum;
        sum = next;
      }
      const t = sum + correction;
      if (!Number.isFinite(t)) throw new RangeError('A2: total overflow at ' + i);
      total = t;
      if (t > 0) shape = Object.freeze(raw.map(x => x / t));
    }
    const sample: BandSample = Object.freeze({
      streamId, unit, windowStartS, windowEndS, timeS, availableS, valid,
      values: canonical, ...(reason === undefined ? {} : { reason }),
    });
    holds.push({ sample, expiry, raw, total, shape });
  }

  function read(timeS: number): BandReading {
    if (!Number.isFinite(timeS)) throw new RangeError('A2: nonfinite query time');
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
        status, raw: null, total: null, shape: null, sample: h?.sample ?? null,
        reason: status === 'missing' ? h?.sample.reason ?? status : status,
        nextBoundaryS: null,
      });
    }
    return Object.freeze({
      status: 'valid', raw: h.raw, total: h.total, shape: h.shape,
      sample: h.sample, reason: null, nextBoundaryS: h.expiry,
    });
  }
  return Object.freeze({ bandIds, unit, read });
}


// A2 rows operate on b, [T] or b/T. No implicit gains, rectification or row normalization.
export type BandLane = 'raw' | 'total' | 'shape';
export interface BandRoute {
  readonly id: string;
  readonly target: string;
  readonly key: string;
  readonly kind: 'physical' | 'appearance';
  readonly mode: BandLane;
  /** In track.bandIds order, except for total (one coefficient). Signed values allowed. */
  readonly weights: readonly number[];
  readonly outputUnit: string;
}
export interface BandRouterConfig {
  readonly enabled?: boolean;
  readonly track: BandTrackConfig;
  readonly routes: readonly BandRoute[];
}
export interface BandCommand {
  readonly id: string;
  readonly target: string;
  readonly key: string;
  readonly kind: BandRoute['kind'];
  readonly mode: BandLane;
  readonly value: number;
  readonly unit: string;
  readonly timeS: number;
}
export interface BandRouteDiagnostic {
  readonly id: string;
  readonly value: number | null;
  /** Per-column W_ij * input_j in the command unit. Null means no defined input. */
  readonly contributions: readonly number[] | null;
  readonly reason: string | null;
}
export interface BandControlFrame {
  readonly timeS: number;
  readonly reason: string | null;
  readonly feature: BandReading | null;
  readonly physics: readonly BandCommand[];
  readonly appearance: readonly BandCommand[];
  readonly diagnostics: readonly BandRouteDiagnostic[];
}

function a2CompileRows(routes: readonly BandRoute[], nBands: number): BandRoute[] {
  if (!Array.isArray(routes) || !routes.length) throw new RangeError('A2: routes required');
  const ids = new Set<string>(), destinations = new Set<string>();
  return Array.from(routes, (route: BandRoute) => {
    const { id, target, key, kind, mode, weights, outputUnit } = route;
    if (![id, target, key, outputUnit].every(s => typeof s === 'string' && s.trim().length > 0)
        || (kind !== 'physical' && kind !== 'appearance')
        || (mode !== 'raw' && mode !== 'total' && mode !== 'shape')) {
      throw new TypeError('A2: invalid route metadata');
    }
    const dest = JSON.stringify([kind, target, key]);
    if (ids.has(id) || destinations.has(dest)) throw new RangeError('A2: duplicate ID or destination at ' + id);
    ids.add(id);
    destinations.add(dest);
    if (!Array.isArray(weights) || weights.length !== (mode === 'total' ? 1 : nBands)) {
      throw new RangeError('A2: wrong number of columns at ' + id);
    }
    // Copy first: holes become undefined rather than silently skipping a matrix column.
    const row = Array.from(weights);
    if (!row.every(Number.isFinite)) throw new RangeError('A2: invalid coefficient at ' + id);
    return { id, target, key, kind, mode, weights: row, outputUnit };
  });
}

// Neumaier compensation preserves small contributions across opposite-signed terms.
// An unrepresentable product or partial sum is a data error, not a saturated command.
function a2Dot(row: BandRoute, input: readonly number[]): BandRouteDiagnostic & { value: number } {
  const contributions: number[] = [];
  let sum = 0, residual = 0;
  for (let j = 0; j < row.weights.length; j++) {
    const term = row.weights[j]! * input[j]!;
    const next = sum + term;
    if (!Number.isFinite(next)) throw new RangeError('A2: product or sum overflow at ' + row.id);
    residual += Math.abs(sum) >= Math.abs(term) ? (sum - next) + term : (term - next) + sum;
    sum = next;
    contributions.push(term === 0 ? 0 : term);
  }
  const value = sum + residual;
  if (!Number.isFinite(value)) throw new RangeError('A2: command overflow at ' + row.id);
  return Object.freeze({ id: row.id, value: value === 0 ? 0 : value,
    contributions: Object.freeze(contributions), reason: null });
}

/**
 * One independent replacement frame per read. Clear absent commands; never carry
 * them forward. Silence is valid for raw and total, undefined only for shape.
 * A route describes a destination, not a particle update or a draw operation.
 */
export function createBandRouter(
  config: BandRouterConfig, samples: readonly BandSample[],
): { read(timeS: number): BandControlFrame } {
  const enabled = config.enabled;
  if (enabled !== undefined && typeof enabled !== 'boolean') throw new TypeError('A2: invalid enabled');
  const track = enabled === true ? createBandTrack(config.track, samples) : null;
  const rows = track ? a2CompileRows(config.routes, track.bandIds.length) : [];
  return {
    read(timeS: number): BandControlFrame {
      if (!Number.isFinite(timeS)) throw new RangeError('A2: nonfinite time');
      const physics: BandCommand[] = [], appearance: BandCommand[] = [];
      const diagnostics: BandRouteDiagnostic[] = [];
      const feature = track ? track.read(timeS) : null;
      const finish = (reason: string | null): BandControlFrame => Object.freeze({
        timeS, reason, feature, physics: Object.freeze(physics),
        appearance: Object.freeze(appearance), diagnostics: Object.freeze(diagnostics),
      });
      if (!feature || feature.status !== 'valid') {
        return finish(feature ? feature.reason ?? feature.status : 'disabled');
      }
      if (feature.raw === null || feature.total === null) throw new Error('A2: incomplete valid reading');
      const total = [feature.total];
      for (const row of rows) {
        const input = row.mode === 'total' ? total : row.mode === 'shape' ? feature.shape : feature.raw;
        if (input === null) {
          diagnostics.push(Object.freeze({ id: row.id, value: null,
            contributions: null, reason: 'undefined-shape-at-silence' }));
          continue;
        }
        const d = a2Dot(row, input);
        diagnostics.push(d);
        const { id, target, key, kind, mode, outputUnit } = row;
        const commands = kind === 'physical' ? physics : appearance;
        commands.push(Object.freeze({ id, target, key, kind, mode, value: d.value, unit: outputUnit, timeS }));
      }
      return finish(null);
    },
  };
}
