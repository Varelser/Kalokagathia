/**
 * 追275 — classical packet transport. Directions are 3D; the slab normal is +x.
 * Use one coherent set of units. Packet weight IS energy, not a photon count.
 * Prescribed emission only: there is no thermal source law or material feedback.
 */
export type Direction = readonly [number, number, number];

export interface Packet {
  readonly id: number; // unique uint32 within the launch ensemble
  readonly x: number;
  readonly direction: Direction;
  readonly weight: number;
  readonly wavelength: number; // unchanged in elastic scattering
}

function radiationUint32(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
    throw new RangeError(name + ' must be a uint32');
}

export function validateRadiationSeed(seed: number): void {
  radiationUint32(seed, 'seed');
}

function radiationUnitVector(d: Direction): Direction {
  if (d.length !== 3 || !Number.isFinite(d[0]) ||
      !Number.isFinite(d[1]) || !Number.isFinite(d[2]))
    throw new RangeError('Expected three finite direction components');
  const scale = Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2]));
  if (scale === 0) throw new RangeError('Zero emission direction');
  // Preserve an already normalized direction to roundoff, even on re-emission.
  if (Math.abs(Math.hypot(...d) - 1) <= 4 * Number.EPSILON) return [d[0], d[1], d[2]];
  // Avoid overflow or vanishing norm for very large or subnormal vectors.
  const x = d[0] / scale, y = d[1] / scale, z = d[2] / scale;
  const norm = Math.hypot(x, y, z);
  const result: Direction = [x / norm, y / norm, z / norm];
  for (let i = 0; i < 3; i++)
    if (d[i] !== 0 && result[i] === 0) throw new RangeError('Direction component underflow');
  return result;
}

/** Produce a fresh packet. The caller supplies the ID; the slab checks x against its limits. */
export function emitPacket(input: Packet): Packet {
  const { id, x, weight, wavelength } = input;
  radiationUint32(id, 'packet id');
  if (!Number.isFinite(x) || !(Number.isFinite(weight) && weight > 0) ||
      !(Number.isFinite(wavelength) && wavelength > 0))
    throw new RangeError('Expected finite x and finite positive energy and wavelength');
  return { id, x, weight, wavelength, direction: radiationUnitVector(input.direction) };
}

export const RADIATION_RNG_VERSION = 'splitmix64-id32-draw32-mid52-v1';

// SplitMix64 finalizer; see S. Vigna https://prng.di.unimi.it/splitmix.c
// This module defines its own counter mapping, not a stateful reference PRNG.
const radiationMask64 = 0xffffffffffffffffn;
function radiationMix64(x: bigint): bigint {
  const a = ((x ^ (x >> 30n)) * 0xbf58476d1ce4e5b9n) & radiationMask64;
  const b = ((a ^ (a >> 27n)) * 0x94d049bb133111ebn) & radiationMask64;
  return b ^ (b >> 31n);
}

/**
 * Stateless per-(seed,id,draw) sample. Unique IDs keep other packets' paths
 * independent of processing order or early exits. This is not cryptographic.
 */
export function packetUniform(seed: number, id: number, draw: number): number {
  validateRadiationSeed(seed);
  radiationUint32(id, 'packet id');
  radiationUint32(draw, 'draw index');
  const index = (BigInt(id) << 32n) | BigInt(draw);
  const key = radiationMix64(BigInt(seed));
  const bits = radiationMix64((key + (index + 1n) * 0x9e3779b97f4a7c15n) & radiationMask64);
  // All 52-bit midpoints are exactly representable in binary64. No log(0) or U=1.
  return (Number(bits >> 12n) + 0.5) / 2 ** 52;
}

/** Uniform per unit solid angle, not uniform in polar angle. */
export function isotropicDirection(u: number, v: number): Direction {
  if (!(u > 0 && u < 1 && v > 0 && v < 1 && Number.isFinite(u) && Number.isFinite(v)))
    throw new RangeError('Scattering variates must lie in the open interval (0,1)');
  const mu = 2 * u - 1, r = 2 * Math.sqrt(u * (1 - u)), phi = 2 * Math.PI * v;
  return [mu, r * Math.cos(phi), r * Math.sin(phi)];
}

/** Plane-parallel homogeneous slab. Coefficients are inverse lengths. */
export interface SlabConfig {
  readonly length: number;
  readonly absorption: number;
  readonly scattering: number;
  readonly maxCollisions: number;
  readonly seed: number;
}

export interface CollisionEvent {
  readonly id: number;
  readonly collisionIndex: number; // zero-based, counts actual interactions
  readonly x: number;
  readonly weightBefore: number;
  readonly weightAfter: number;
  readonly absorbed: number;
  readonly directionBefore: Direction;
  readonly directionAfter: Direction;
  readonly scattered: boolean; // false on pure absorption: no outgoing ray
}

export interface PacketResult {
  readonly status: 'transmitted' | 'reflected' | 'absorbed' | 'unfinished';
  readonly id: number;
  readonly wavelength: number;
  readonly x: number;
  readonly direction: Direction;
  readonly initialWeight: number;
  readonly remainingWeight: number;
  readonly absorbedWeight: number;
  readonly collisionCount: number;
  readonly scatterCount: number;
  readonly reason: string | null;
}

export function validateSlab(c: SlabConfig): void {
  validateRadiationSeed(c.seed);
  if (!Number.isFinite(c.length) || c.length <= 0)
    throw new RangeError('Slab length must be finite and positive');
  if (!(Number.isFinite(c.absorption) && Number.isFinite(c.scattering) &&
        c.absorption >= 0 && c.scattering >= 0 && Number.isFinite(c.absorption + c.scattering)))
    throw new RangeError('Coefficients must be nonnegative with finite extinction');
  // Each interaction reserves three uint32 counters; allow one final free flight.
  if (!Number.isInteger(c.maxCollisions) || c.maxCollisions < 0 || 3 * c.maxCollisions > 0xffffffff)
    throw new RangeError('Collision limit must be an integer in [0,1431655765]');
}

/**
 * Implicit capture, NOT analog capture plus a second attenuation.
 * Each flight samples Exp(absorption + scattering). At a collision, transfer
 * the absorbed share to the ledger, then scatter the rest elastically.
 * 'transmitted' always means the +x exit; 'reflected' the -x exit, measured
 * relative to illumination from the left. A tangent in vacuum never exits.
 * Unfinished packets retain their last resolvable state and residual energy.
 */
export function tracePacket(
  config: SlabConfig, packet: Packet, onCollision?: (event: CollisionEvent) => void,
): PacketResult {
  validateSlab(config);
  const { length, absorption, scattering, maxCollisions, seed } = config;
  const { id, weight: initialWeight, wavelength, ...source } = emitPacket(packet);
  let { x, direction } = source;
  if (x < 0 || x > length) throw new RangeError('Emission point outside the slab');
  const extinction = absorption + scattering;
  let weight = initialWeight, captured = 0, compensation = 0;
  let collisionCount = 0, scatterCount = 0;
  function finish(status: PacketResult['status'], reason: string | null = null): PacketResult {
    const absorbedWeight = captured + compensation;
    if (!Number.isFinite(absorbedWeight)) throw new RangeError('Absorbed energy overflow');
    return { status, id, wavelength, x, direction, initialWeight, remainingWeight: weight,
      absorbedWeight, collisionCount, scatterCount, reason };
  }

  for (;;) {
    const mu = direction[0];
    const counter = 3 * collisionCount;
    const forward = mu > 0;
    const gap = forward ? length - x : x;
    if (mu === 0 && extinction === 0) return finish('unfinished', 'tangent-vacuum');
    let nextX = x;
    if (mu !== 0) {
      const tau = -Math.log(packetUniform(seed, id, counter));
      const distance = extinction === 0 ? Infinity : tau / extinction;
      // If the path overflows but its x projection may be finite, project first.
      const move = Number.isFinite(distance)
        ? Math.abs(mu) * distance
        : extinction === 0 ? Infinity : (Math.abs(mu) * tau) / extinction;
      if (move >= gap) {
        x = forward ? length : 0;
        return finish(forward ? 'transmitted' : 'reflected');
      }
      nextX = forward ? x + move : x - move;
      if (nextX === x || nextX <= 0 || nextX >= length)
        return finish('unfinished', 'position-resolution');
    }
    // Capping is not absorption. Even after the last allowed collision a
    // free flight is still tested for escape before another collision is refused.
    if (collisionCount >= maxCollisions) return finish('unfinished', 'collision-limit');

    let after = weight, absorbed = 0;
    if (scattering === 0) {
      after = 0;
      absorbed = weight;
    } else if (absorption > 0) {
      // Evaluate the smaller fraction directly, to avoid subtracting nearly
      // equal coefficients. Do not silently convert a mixed medium to a pure one.
      const lossSmaller = absorption <= scattering;
      const fraction = Math.min(absorption, scattering) / extinction;
      if (fraction === 0) return finish('unfinished', 'coefficient-resolution');
      if (lossSmaller) {
        absorbed = weight * fraction;
        after = weight - absorbed;
      } else {
        after = weight * fraction;
        absorbed = weight - after;
      }
      if (!(after > 0 && absorbed > 0 && after < weight && absorbed < weight))
        return finish('unfinished', 'weight-resolution');
    }
    const scattered = after > 0;
    const outgoing = scattered ? isotropicDirection(
      packetUniform(seed, id, counter + 1), packetUniform(seed, id, counter + 2),
    ) : direction;
    // Never expose mutable internal direction arrays to an observer.
    if (onCollision) onCollision({ id, collisionIndex: collisionCount, x: nextX,
      weightBefore: weight, weightAfter: after, absorbed, scattered,
      directionBefore: [...direction], directionAfter: [...outgoing] });
    const next = captured + absorbed;
    compensation += captured >= absorbed ? (captured - next) + absorbed : (absorbed - next) + captured;
    captured = next;
    x = nextX;
    weight = after;
    direction = outgoing;
    collisionCount++;
    if (!scattered) return finish('absorbed');
    scatterCount++;
  }
}

export interface SlabTally {
  readonly seed: number;
  readonly rngVersion: typeof RADIATION_RNG_VERSION;
  readonly packetCount: number;
  readonly collisionCount: number;
  readonly scatterCount: number;
  /** Energy sums, not normalized fractions. The five destinations below injected are disjoint. */
  readonly injected: number;
  readonly directTransmitted: number;    // +x exit, no interactions
  readonly scatteredTransmitted: number; // +x exit after one or more interactions
  readonly reflected: number;            // any -x exit, including an internal source
  readonly absorbed: number;             // all absorbed increments, regardless of final status
  readonly unfinished: number;           // live weight not yet assigned to either exit
  /** Signed: injected minus all five destinations. Not an estimate of absorption. */
  readonly balanceResidual: number;
  readonly directTransmittedCount: number;
  readonly scatteredTransmittedCount: number;
  readonly reflectedCount: number;
  /** Terminal packet count only; partial absorption also occurs in other histories. */
  readonly fullyAbsorbedCount: number;
  readonly unfinishedCount: number;
  /** Breakdown of unfinished only. Do not add this twice. */
  readonly unfinishedByReason: readonly {
    readonly reason: string; readonly count: number; readonly weight: number;
  }[];
}

/** Analytic uncollided energy fraction for normal incidence from x=0, not a transport rule. */
export function normalDirectFraction(c: SlabConfig): number {
  validateSlab(c);
  return Math.exp(-(c.absorption + c.scattering) * c.length);
}

// Compensated summation is also used for the signed per-history budget so that
// a small residual need not be inferred by subtracting two large rounded totals.
function tallyAccumulator() {
  let sum = 0, correction = 0;
  return {
    add(v: number): void {
      const next = sum + v;
      correction += Math.abs(sum) >= Math.abs(v) ? (sum - next) + v : (v - next) + sum;
      if (!Number.isFinite(next) || !Number.isFinite(correction))
        throw new RangeError('Transport tally overflow or nonfinite input');
      sum = next;
    },
    total(): number {
      const result = sum + correction;
      if (!Number.isFinite(result)) throw new RangeError('Unrepresentable transport total');
      return result;
    },
  };
}

/**
 * Independent prescribed emissions, one unique counter stream per id.
 * No post-hoc attenuation, cosine reweighting, escape normalization or thermal source.
 * For general source positions "transmitted"/"reflected" label the right/left face.
 * Empty input yields zero absolute totals, not an inferred transmission fraction.
 */
export function transportSlab(c: SlabConfig, packets: readonly Packet[]): SlabTally {
  validateSlab(c);
  const seen = new Set<number>();
  const injected = tallyAccumulator(), direct = tallyAccumulator(), diffuse = tallyAccumulator();
  const back = tallyAccumulator(), absorbed = tallyAccumulator(), live = tallyAccumulator();
  const residual = tallyAccumulator();
  const pending = new Map<string, { count: number; weight: ReturnType<typeof tallyAccumulator> }>();
  let collisionCount = 0, scatterCount = 0;
  let directTransmittedCount = 0, scatteredTransmittedCount = 0, reflectedCount = 0;
  let fullyAbsorbedCount = 0, unfinishedCount = 0;
  for (const p of packets) {
    if (seen.has(p.id)) throw new RangeError('Duplicate packet id within batch: ' + p.id);
    seen.add(p.id);
    const r = tracePacket(c, p);
    collisionCount += r.collisionCount;
    scatterCount += r.scatterCount;
    if (!Number.isSafeInteger(collisionCount) || !Number.isSafeInteger(scatterCount))
      throw new RangeError('Transport count exceeds exact integer range');
    injected.add(r.initialWeight);
    absorbed.add(r.absorbedWeight);
    residual.add(r.initialWeight);
    residual.add(-r.absorbedWeight);
    const w = r.remainingWeight;
    switch (r.status) {
      case 'transmitted':
        if (r.collisionCount === 0) {
          direct.add(w);
          directTransmittedCount++;
        } else {
          diffuse.add(w);
          scatteredTransmittedCount++;
        }
        break;
      case 'reflected':
        back.add(w);
        reflectedCount++;
        break;
      case 'absorbed':
        if (w !== 0) throw new Error('Absorbed packet has live weight');
        fullyAbsorbedCount++;
        break;
      case 'unfinished': {
        if (!r.reason) throw new Error('Missing reason for unfinished packet');
        live.add(w);
        unfinishedCount++;
        const group = pending.get(r.reason) ?? { count: 0, weight: tallyAccumulator() };
        group.count++;
        group.weight.add(w);
        pending.set(r.reason, group);
        break;
      }
      default: throw new Error('Unknown packet disposition');
    }
    residual.add(-w);
  }
  const unfinishedByReason = [...pending.keys()].sort().map(reason => {
    const group = pending.get(reason)!;
    return { reason, count: group.count, weight: group.weight.total() };
  });
  return {
    seed: c.seed, rngVersion: RADIATION_RNG_VERSION, packetCount: seen.size,
    collisionCount, scatterCount, injected: injected.total(),
    directTransmitted: direct.total(), scatteredTransmitted: diffuse.total(),
    reflected: back.total(), absorbed: absorbed.total(), unfinished: live.total(),
    balanceResidual: residual.total(),
    directTransmittedCount, scatteredTransmittedCount, reflectedCount,
    fullyAbsorbedCount, unfinishedCount, unfinishedByReason,
  };
}
