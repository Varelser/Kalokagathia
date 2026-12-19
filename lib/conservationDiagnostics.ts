// Conservation diagnostics (Layer 1 WP12, phase A) — whole-system
// conserved quantities and their drift over time.
//
// The WP12 survey (kalokagathia-pro/LAYER1_WP12_INVESTIGATION.md
// §2 C7) found integrators but no conservation diagnostics: the
// existing diagnostic registry (lib/diagnosticPasses.ts) extracts
// PER-PARTICLE quantities (age / speed / position / velocity), while
// a conserved quantity is a REDUCTION over the whole particle set —
// one number (or one vector) per snapshot, not one value per
// particle. This module therefore keeps its own registry in the
// diagnosticPasses style (id / label / semantics, lookup helpers)
// instead of bending the per-particle pass contract; the five
// quantities are also named in DIAGNOSTIC_PASSES as 'deferred'
// passes, because the in-app GPU route would need a reduction step
// that does not exist yet. This module is the CPU reference.
//
// Definable range, stated plainly: from positions + velocities +
// masses alone, the recoverable quantities are kinetic energy,
// momentum, angular momentum about a reference point, and the
// potential energy of a UNIFORM gravity field (U = -m · g·(p - ref)).
// Constraint / spring / contact potentials are not functions of the
// instantaneous state alone (they depend on solver internals), so
// they are out of scope here by construction, not by omission.
//
// Buffers use the same readback layout lib/diagnosticPasses.ts
// accepts: positions RGBA = (x, y, z, age), velocities RGBA =
// (vx, vy, vz, phase). The A channels are ignored.
//
// Pure module: no imports from the app, no state between calls,
// inputs are read and never written. Nothing in the app imports
// this yet (phase C wiring); an unused diagnostics module cannot
// change the default configuration's behaviour.

export interface ConservationQuantityDefinition {
  id: string;
  label: string;
  /** 'scalar' quantities reduce to one number; 'vector3' to a
   *  3-vector (drift analysis tracks the vector's magnitude). */
  kind: 'scalar' | 'vector3';
  /** What the quantity means, in one line. */
  semantics: string;
}

export const CONSERVATION_QUANTITIES: readonly ConservationQuantityDefinition[] = [
  {
    id: 'kinetic-energy',
    label: 'Kinetic energy (total)',
    kind: 'scalar',
    semantics: 'Σ ½·m·|v|² over all particles.',
  },
  {
    id: 'potential-energy',
    label: 'Potential energy (gravity, total)',
    kind: 'scalar',
    semantics: 'Σ -m·(g · (p - ref)) for the uniform gravity vector g; zero when g is zero.',
  },
  {
    id: 'total-energy',
    label: 'Total energy',
    kind: 'scalar',
    semantics: 'kinetic-energy + potential-energy, as defined here (gravity potential only).',
  },
  {
    id: 'momentum',
    label: 'Momentum (total)',
    kind: 'vector3',
    semantics: 'Σ m·v over all particles.',
  },
  {
    id: 'angular-momentum',
    label: 'Angular momentum (total)',
    kind: 'vector3',
    semantics: 'Σ m·((p - ref) × v) about the reference point.',
  },
];

const QUANTITY_BY_ID = new Map(CONSERVATION_QUANTITIES.map((q) => [q.id, q]));

export function listConservationQuantityIds(): string[] {
  return CONSERVATION_QUANTITIES.map((q) => q.id);
}

export function getConservationQuantity(id: string): ConservationQuantityDefinition | undefined {
  return QUANTITY_BY_ID.get(id);
}

export interface ConservationParams {
  /** Uniform per-particle mass. Default 1. Ignored per-particle
   *  when `masses` is supplied. */
  mass?: number;
  /** Per-particle masses, length = particle count. Takes
   *  precedence over `mass`. */
  masses?: ArrayLike<number> | null;
  /** Uniform gravity acceleration vector (e.g. [0, -9.8, 0]).
   *  Default [0, 0, 0] ⇒ potential energy is identically zero. */
  gravity?: readonly [number, number, number];
  /** Reference point: the potential is anchored so U = 0 for a
   *  particle at this point, and angular momentum is taken about
   *  it. Default [0, 0, 0]. */
  reference?: readonly [number, number, number];
}

export interface ConservationSnapshot {
  particleCount: number;
  totalMass: number;
  kineticEnergy: number;
  potentialEnergy: number;
  totalEnergy: number;
  momentum: [number, number, number];
  momentumMagnitude: number;
  angularMomentum: [number, number, number];
  angularMomentumMagnitude: number;
}

function requireStateBuffer(
  name: 'positions' | 'velocities',
  buffer: Float32Array | null | undefined,
): Float32Array {
  if (!buffer) {
    throw new Error(`conservation diagnostics need the ${name} buffer, which was not supplied`);
  }
  if (buffer.length % 4 !== 0) {
    throw new Error(
      `conservation diagnostics: ${name} buffer length ${buffer.length} is not a multiple of 4 (RGBA texels)`,
    );
  }
  return buffer;
}

/**
 * Reduce one state snapshot to its conserved quantities. Pure.
 */
export function computeConservationTotals(
  buffers: { positions?: Float32Array | null; velocities?: Float32Array | null },
  params: ConservationParams = {},
): ConservationSnapshot {
  const positions = requireStateBuffer('positions', buffers.positions);
  const velocities = requireStateBuffer('velocities', buffers.velocities);
  if (positions.length !== velocities.length) {
    throw new Error(
      `conservation diagnostics: positions (${positions.length}) and velocities (${velocities.length}) length mismatch`,
    );
  }
  const particleCount = positions.length / 4;
  const uniformMass = params.mass ?? 1;
  const masses = params.masses ?? null;
  if (masses && masses.length !== particleCount) {
    throw new Error(
      `conservation diagnostics: masses length ${masses.length} does not match particle count ${particleCount}`,
    );
  }
  const [gx, gy, gz] = params.gravity ?? [0, 0, 0];
  const [rx, ry, rz] = params.reference ?? [0, 0, 0];

  let totalMass = 0;
  let kinetic = 0;
  let potential = 0;
  let px = 0;
  let py = 0;
  let pz = 0;
  let lx = 0;
  let ly = 0;
  let lz = 0;
  for (let i = 0; i < particleCount; i += 1) {
    const m = masses ? masses[i] : uniformMass;
    const x = positions[i * 4] - rx;
    const y = positions[i * 4 + 1] - ry;
    const z = positions[i * 4 + 2] - rz;
    const vx = velocities[i * 4];
    const vy = velocities[i * 4 + 1];
    const vz = velocities[i * 4 + 2];
    totalMass += m;
    kinetic += 0.5 * m * (vx * vx + vy * vy + vz * vz);
    potential += -m * (gx * x + gy * y + gz * z);
    px += m * vx;
    py += m * vy;
    pz += m * vz;
    lx += m * (y * vz - z * vy);
    ly += m * (z * vx - x * vz);
    lz += m * (x * vy - y * vx);
  }
  const momentum: [number, number, number] = [px, py, pz];
  const angularMomentum: [number, number, number] = [lx, ly, lz];
  return {
    particleCount,
    totalMass,
    kineticEnergy: kinetic,
    potentialEnergy: potential,
    totalEnergy: kinetic + potential,
    momentum,
    momentumMagnitude: Math.hypot(px, py, pz),
    angularMomentum,
    angularMomentumMagnitude: Math.hypot(lx, ly, lz),
  };
}

/** The scalar a drift analysis tracks for one quantity id:
 *  the value itself for scalar quantities, the magnitude for
 *  vector quantities. Throws on an unknown id (loud, by design). */
export function conservationQuantityValue(snapshot: ConservationSnapshot, id: string): number {
  switch (id) {
    case 'kinetic-energy':
      return snapshot.kineticEnergy;
    case 'potential-energy':
      return snapshot.potentialEnergy;
    case 'total-energy':
      return snapshot.totalEnergy;
    case 'momentum':
      return snapshot.momentumMagnitude;
    case 'angular-momentum':
      return snapshot.angularMomentumMagnitude;
    default:
      throw new Error(
        `unknown conservation quantity "${id}". Available: ${listConservationQuantityIds().join(', ')}`,
      );
  }
}

export interface ConservationSample {
  time: number;
  snapshot: ConservationSnapshot;
}

export type ConservationDriftTrend =
  | 'constant'
  | 'increasing'
  | 'decreasing'
  | 'non-monotone'
  /** The series contains a NaN or infinite value: no drift claim
   *  is made (relatives are NaN), so a broken or diverged series
   *  can never be reported as conserved. */
  | 'non-finite';

export interface ConservationDriftEntry {
  quantity: string;
  initial: number;
  final: number;
  /** final - initial. */
  absoluteChange: number;
  /** (final - initial) / scale. */
  relativeChange: number;
  /** max over the series of |value - initial| / scale. */
  maxRelativeDrift: number;
  trend: ConservationDriftTrend;
  /** (final - initial) / (t_last - t_first); 0 for a single
   *  sample or a zero time span. */
  driftPerSecond: number;
}

export interface ConservationDriftReport {
  sampleCount: number;
  /** t_last - t_first; 0 for a single sample. */
  duration: number;
  entries: ConservationDriftEntry[];
}

/**
 * Drift of every registered quantity over a time series of
 * snapshots. The relative scale of a quantity is
 * max(|initial|, peak |value| in the series): a quantity that
 * starts at exactly zero (e.g. the momentum of a symmetric
 * system) still gets meaningful relatives, measured against its
 * own peak. An all-zero series has scale 0 and relatives 0.
 *
 * Trend: successive differences within `trendTolerance` (relative
 * to the scale, default 1e-6) of zero count as flat; a series
 * whose differences never exceed the flat band is 'constant',
 * one that only rises is 'increasing', only falls 'decreasing',
 * anything else 'non-monotone'. A series containing a non-finite
 * value (NaN or ±Infinity — e.g. a diverged simulation) reports
 * trend 'non-finite' and NaN relatives instead: without this, the
 * NaN would poison the scale and the entry would read as drift 0
 * / 'constant', i.e. a divergence masquerading as perfect
 * conservation. Pure.
 */
export function analyzeConservationDrift(
  samples: readonly ConservationSample[],
  options: { trendTolerance?: number } = {},
): ConservationDriftReport {
  if (samples.length === 0) {
    throw new Error('conservation drift analysis needs at least one sample');
  }
  // Guard the tolerance itself (REVIEW2B-S8 residual #1, cut
  // out as #426): a non-finite tolerance would poison the flat
  // band — every comparison against NaN is false, so a changing
  // series would read as 'constant' — and a negative one would
  // invert the band. Non-finite falls back to the default; a
  // negative value is floored to 0 (any change counts).
  const requestedTrendTolerance = options.trendTolerance ?? 1e-6;
  const trendTolerance = Number.isFinite(requestedTrendTolerance)
    ? Math.max(0, requestedTrendTolerance)
    : 1e-6;
  const duration = samples.length > 1 ? samples[samples.length - 1].time - samples[0].time : 0;
  const entries: ConservationDriftEntry[] = CONSERVATION_QUANTITIES.map((quantity) => {
    const values = samples.map((s) => conservationQuantityValue(s.snapshot, quantity.id));
    const initial = values[0];
    const final = values[values.length - 1];
    if (!values.every((v) => Number.isFinite(v))) {
      return {
        quantity: quantity.id,
        initial,
        final,
        absoluteChange: final - initial,
        relativeChange: NaN,
        maxRelativeDrift: NaN,
        trend: 'non-finite' as const,
        driftPerSecond: NaN,
      };
    }
    let peak = 0;
    for (const v of values) peak = Math.max(peak, Math.abs(v));
    const scale = Math.max(Math.abs(initial), peak);
    let maxRelativeDrift = 0;
    if (scale > 0) {
      for (const v of values) {
        maxRelativeDrift = Math.max(maxRelativeDrift, Math.abs(v - initial) / scale);
      }
    }
    const flatBand = trendTolerance * scale;
    let rises = false;
    let falls = false;
    for (let i = 1; i < values.length; i += 1) {
      const d = values[i] - values[i - 1];
      if (d > flatBand) rises = true;
      else if (d < -flatBand) falls = true;
    }
    const trend: ConservationDriftTrend =
      rises && falls ? 'non-monotone' : rises ? 'increasing' : falls ? 'decreasing' : 'constant';
    return {
      quantity: quantity.id,
      initial,
      final,
      absoluteChange: final - initial,
      relativeChange: scale > 0 ? (final - initial) / scale : 0,
      maxRelativeDrift,
      trend,
      driftPerSecond: duration > 0 ? (final - initial) / duration : 0,
    };
  });
  return { sampleCount: samples.length, duration, entries };
}
