/** Isolated verification for 追275. Reports measurements, not a release grade. */
export interface RadiationCheck {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function radCheck(
  metric: string, observed: number | null, expected: number | null,
  tolerances: Readonly<Record<string, number>>, reason: string | null = null,
): RadiationCheck {
  const tolerance = Object.prototype.hasOwnProperty.call(tolerances, metric)
    ? tolerances[metric] ?? null : null;
  if (tolerance !== null && (!Number.isFinite(tolerance) || tolerance < 0))
    throw new RangeError('Invalid absolute tolerance: ' + metric);
  if (expected !== null && !Number.isFinite(expected)) throw new RangeError('Invalid reference: ' + metric);
  if (observed === null || !Number.isFinite(observed))
    return { metric, observed: null, expected, error: null, tolerance, pass: null,
      reason: reason ?? 'observation-unavailable' };
  if (expected === null)
    return { metric, observed, expected, error: null, tolerance, pass: null, reason: reason ?? 'descriptive-only' };
  const error = Math.abs(observed - expected);
  if (!Number.isFinite(error))
    return { metric, observed, expected, error: null, tolerance, pass: null,
      reason: reason ?? 'difference-not-finite' };
  return { metric, observed, expected, error, tolerance,
    pass: tolerance === null ? null : error <= tolerance, reason };
}

import * as evtRad from './radiativeTransport.ts';

/** Packet-level checks. No selection of a sample by its post-scattering exit. */
export function runTransportEvents(
  tolerances: Readonly<Record<string, number>> = {},
): RadiationCheck[] {
  const rows: RadiationCheck[] = [];
  const note = (key: string, observed: number, expected = 0) =>
    rows.push(radCheck('events.' + key, observed, expected, tolerances));
  const seed = 0x275a9c10;
  const n = 4096;
  const eventLimit = 4;
  // The RNG returns U>=2^-53. At extinction 2 the first five free paths,
  // even when added collinearly, are shorter than half this slab. Hence no
  // boundary conditioning of the path or angular statistics in this fixture.
  const base = { seed, length: 256, maxCollisions: eventLimit };
  const pure = { ...base, absorption: 2, scattering: 0 };
  const elastic = { ...base, absorption: 0, scattering: 2 };
  const mixed = { ...base, absorption: 0.5, scattering: 1.5 };
  const packet = evtRad.emitPacket({ id: 0, x: base.length / 2,
    weight: 2.5, wavelength: 0.75, direction: [3, 0, 0] });
  const old = JSON.stringify(packet);
  const newSource = evtRad.emitPacket({ ...packet, id: 1 });
  if (newSource === packet || newSource.direction === packet.direction ||
      newSource.id !== 1 || newSource.wavelength !== packet.wavelength)
    throw new Error('Emission did not create a separate packet');
  note('emission.energy', newSource.weight, 2.5);
  note('emission.unitX', packet.direction[0], 1);
  const gap = (a: evtRad.Direction, b: evtRad.Direction) =>
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  let pathError = 0, path1 = 0, path2 = 0, absorbedError = 0, absorbedRotation = 0;
  let directionNorm = 0, directionLink = 0, elasticLoss = 0, firstMu = 0;
  let firstMuSq = 0, firstY = 0, firstZ = 0, secondCos = 0;
  let mixedSplit = 0, ledger = 0, mixedPath = 0, mixedLive = 0;
  for (let id = 0; id < n; id++) {
    const p = { ...packet, id };
    const a = evtRad.tracePacket(pure, p, e => {
      if (e.scattered || e.id !== id || e.collisionIndex !== 0)
        throw new Error('Absorption-only history contains a scattering or extra collision');
      absorbedRotation = Math.max(absorbedRotation, gap(e.directionAfter, e.directionBefore));
      absorbedError = Math.max(absorbedError, Math.abs(e.absorbed - p.weight), Math.abs(e.weightAfter));
    });
    if (a.status !== 'absorbed' || a.collisionCount !== 1 || a.scatterCount !== 0)
      throw new Error('Missing pure absorption event');
    absorbedError = Math.max(absorbedError, Math.abs(a.absorbedWeight - p.weight), Math.abs(a.remainingWeight));
    absorbedRotation = Math.max(absorbedRotation, gap(a.direction, p.direction));
    const path = a.x - p.x;
    path1 += path; path2 += path * path;
    pathError = Math.max(pathError, Math.abs(path + Math.log(evtRad.packetUniform(seed, id, 0)) / 2));
    const scatterEvents: evtRad.CollisionEvent[] = [];
    const s = evtRad.tracePacket(elastic, p, e => {
      const i = scatterEvents.length;
      if (!e.scattered || e.collisionIndex !== i || e.id !== id)
        throw new Error('Broken elastic event sequence');
      const [mu, y, z] = e.directionAfter;
      if (i === 0) {
        firstMu += mu; firstMuSq += mu * mu; firstY += y; firstZ += z;
      }
      const prev = i === 0 ? p.direction : scatterEvents[i - 1]!.directionAfter;
      if (i === 1) secondCos += mu * prev[0] + y * prev[1] + z * prev[2];
      directionLink = Math.max(directionLink, gap(prev, e.directionBefore));
      directionNorm = Math.max(directionNorm, Math.abs(Math.hypot(mu, y, z) - 1));
      const x0 = i === 0 ? p.x : scatterEvents[i - 1]!.x;
      const dx = -Math.log(evtRad.packetUniform(seed, id, 3 * i)) * prev[0] / 2;
      pathError = Math.max(pathError, Math.abs((e.x - x0) - dx));
      elasticLoss = Math.max(elasticLoss, Math.abs(e.weightBefore - p.weight),
        Math.abs(e.weightAfter - p.weight), Math.abs(e.absorbed));
      scatterEvents.push(e);
    });
    if (s.status !== 'unfinished' || s.reason !== 'collision-limit' ||
        s.wavelength !== p.wavelength || s.collisionCount !== eventLimit ||
        s.scatterCount !== eventLimit || scatterEvents.length !== eventLimit)
      throw new Error('Elastic fixture did not retain the collision-limited history');
    elasticLoss = Math.max(elasticLoss, Math.abs(s.remainingWeight - p.weight), Math.abs(s.absorbedWeight));
    let loss = 0, index = 0;
    const m = evtRad.tracePacket(mixed, p, e => {
      const same = scatterEvents[index];
      if (!same || !e.scattered || e.id !== id || e.collisionIndex !== index)
        throw new Error('Broken mixed event sequence');
      const before = p.weight * 0.75 ** index;
      mixedSplit = Math.max(mixedSplit, Math.abs(e.weightBefore - before),
        Math.abs(e.weightAfter - 0.75 * before), Math.abs(e.absorbed - 0.25 * before));
      mixedPath = Math.max(mixedPath, Math.abs(e.x - same.x), gap(e.directionAfter, same.directionAfter));
      loss += e.absorbed;
      index++;
    });
    if (m.status !== 'unfinished' || m.reason !== 'collision-limit' ||
        m.wavelength !== p.wavelength || index !== eventLimit)
      throw new Error('Missing mixed history or unfinished weight');
    mixedLive = Math.max(mixedLive, Math.abs(m.remainingWeight - p.weight * 0.75 ** eventLimit));
    ledger = Math.max(ledger, Math.abs(loss - m.absorbedWeight),
      Math.abs(loss + m.remainingWeight - p.weight));
  }
  note('flight.maxProjectedError', pathError);
  note('flight.meanPath', path1 / n, 1 / 2);
  note('flight.secondMoment', path2 / n, 2 / 2 ** 2);
  note('absorption.maxEnergyError', absorbedError);
  note('absorption.maxDirectionChange', absorbedRotation);
  note('scatter.maxWeightError', elasticLoss);
  note('scatter.maxDirectionNormError', directionNorm);
  note('scatter.maxDirectionLinkError', directionLink);
  note('scatter.meanX', firstMu / n);
  note('scatter.meanY', firstY / n);
  note('scatter.meanZ', firstZ / n);
  note('scatter.meanXSquared', firstMuSq / n, 1 / 3);
  note('scatter.meanSuccessiveCosine', secondCos / n);
  note('mixed.maxSplitError', mixedSplit);
  note('mixed.maxPathChangeAtSameExtinction', mixedPath);
  note('mixed.maxResidualWeightError', mixedLive);
  note('mixed.maxLedgerError', ledger);

  const empty = { ...base, maxCollisions: 0, absorption: 0, scattering: 0 };
  const tangent: evtRad.Packet = { ...packet, direction: [0, 1, 0] };
  const unresolved = evtRad.tracePacket(empty, tangent);
  const capped = evtRad.tracePacket({ ...pure, maxCollisions: 0 }, packet);
  if (unresolved.reason !== 'tangent-vacuum' || capped.reason !== 'collision-limit' ||
      [unresolved, capped].some(r => r.status !== 'unfinished' || r.collisionCount !== 0))
    throw new Error('Unfinished histories are not absorption or escape');
  for (const [key, result] of [['vacuumTangent', unresolved], ['zeroCap', capped]] as const) {
    note(key + '.liveEnergy', result.remainingWeight, packet.weight);
    note(key + '.absorbed', result.absorbedWeight);
  }
  const exit = evtRad.tracePacket(empty, { ...packet, direction: [-1, 0, 0] });
  if (exit.status !== 'reflected' || exit.collisionCount !== 0)
    throw new Error('Boundary crossing must precede the collision limit');
  note('vacuum.leftExitPosition', exit.x);
  note('vacuum.liveEnergy', exit.remainingWeight, packet.weight);
  if (JSON.stringify(packet) !== old) throw new Error('Source packet was mutated');
  return rows;
}

import * as statRad from './radiativeTransport.ts';

/**
 * Normal incidence, same packet IDs and seed in all arms (paired comparisons,
 * not independent samples between arms). All fractions refer to the input,
 * never to just the packets that have already escaped.
 */
export function runTransportEnsembles(
  tolerances: Readonly<Record<string, number>> = {},
): RadiationCheck[] {
  const rows: RadiationCheck[] = [];
  const seed = 0x2750268, n = 16384, weight = 2, input = n * weight;
  const packets: statRad.Packet[] = Array.from({ length: n }, (_, id) =>
    ({ id, x: 0, direction: [1, 0, 0] as const, weight, wavelength: 5.5e-7 }));
  const add = (key: string, value: number, expected: number | null) => {
    rows.push(radCheck('ensemble.' + key, value, expected, tolerances));
  };
  function arm(name: string, absorption: number, scattering: number, cap = 512) {
    const length = 2;
    const t = statRad.transportSlab({
      length, absorption, scattering, maxCollisions: cap, seed,
    }, packets);
    const p = Math.exp(-(absorption + scattering) * length);
    const { directTransmitted: d, scatteredTransmitted: s,
      reflected: r, absorbed: a, unfinished: u } = t;
    add(name + '.injected', t.injected, input);
    add(name + '.packetCount', t.packetCount, n);
    add(name + '.zeroCollisionFraction', d / input, p);
    // Theory scale for equal weights under independent sampling; not a limit.
    add(name + '.directReferenceSE', Math.sqrt(p * (1 - p) / n), null);
    add(name + '.accounting', (d + s + r + a + u - input) / input, 0);
    add(name + '.reportedResidual', t.balanceResidual / input, 0);
    if (scattering === 0) {
      add(name + '.absorbed', a / input, -Math.expm1(-absorption * length));
      add(name + '.reflected', r / input, 0);
      add(name + '.diffuseTransmission', s / input, 0);
      add(name + '.scatters', t.scatterCount, 0);
      add(name + '.unfinished', u / input, 0);
    } else if (cap !== 1) {
      add(name + '.absorbed', a / input, absorption === 0 ? 0 : null);
      add(name + '.reflected', r / input, null);
      add(name + '.diffuseTransmission', s / input, null);
      add(name + '.unfinished', u / input, null);
      if (absorption === 0) {
        add(name + '.elasticReturnIncludingLive', (d + s + r + u) / input, 1);
      }
    }
    return { direct: d / input, forward: s / input, back: r / input,
      absorbed: a / input, live: u / input };
  }

  arm('vacuum', 0, 0);
  arm('absTau025', 0.125, 0);
  const abs = arm('absTau1', 0.5, 0);
  arm('absTau3', 1.5, 0);
  const scattering = arm('elastic', 0, 0.5);
  const mixed = arm('mixed', 0.125, 0.375);
  add('elastic.pairedDirect', scattering.direct, abs.direct);
  add('mixed.pairedDirect', mixed.direct, abs.direct);
  // Mixed absorbed energy must include at least the first capture.
  // Measure the excess separately; it is not expected to vanish.
  add('mixed.laterCapture', mixed.absorbed - 0.25 * abs.absorbed, null);

  // Same extinction, same ray history. Reconstruct each mixture destination
  // independently from the *purely scattering* chain with k collisions.
  // An unfinished history is weighted up to its current collision, not
  // completed artificially. This checks repeated capture, not just the first.
  const pureConfig = { length: 2, absorption: 0, scattering: 0.5, maxCollisions: 512, seed };
  let predictedAbsorption = 0, predictedBack = 0, predictedForward = 0, predictedLive = 0;
  for (const packet of packets) {
    const hit = statRad.tracePacket(pureConfig, packet);
    const survival = 0.75 ** hit.collisionCount;
    predictedAbsorption += packet.weight * (1 - survival);
    if (hit.status === 'reflected') predictedBack += packet.weight * survival;
    if (hit.status === 'transmitted' && hit.collisionCount > 0)
      predictedForward += packet.weight * survival;
    if (hit.status === 'unfinished') predictedLive += packet.weight * survival;
  }
  add('mixed.byOrder.absorbed', mixed.absorbed, predictedAbsorption / input);
  add('mixed.byOrder.forward', mixed.forward, predictedForward / input);
  add('mixed.byOrder.back', mixed.back, predictedBack / input);
  add('mixed.byOrder.unfinished', mixed.live, predictedLive / input);

  // One interaction allowed, then test the next free flight against the
  // boundary BEFORE stopping. Integrate over m=|cos theta| independently
  // of the simulated directions. At optical depth z in [0,tau] the joint
  // escape density is (albedo/2) exp(-z - distanceToFace/m) dz dm.
  function onceReference(tau: number, panels: number) {
    let back = 0, forward = 0;
    for (let j = 0; j < panels; j++) {
      const m = (j + 0.5) / panels, a = 1 / m + 1, b = 1 / m - 1;
      back += -Math.expm1(-tau * a) / a;
      forward += Math.exp(-tau) * (-Math.expm1(-tau * b)) / b;
    }
    return { back: back / (2 * panels), forward: forward / (2 * panels) };
  }
  const ref = onceReference(1, 8192), coarse = onceReference(1, 4096);
  add('once.quadratureChangeBack', Math.abs(ref.back - coarse.back), null);
  add('once.quadratureChangeForward', Math.abs(ref.forward - coarse.forward), null);
  const elasticOne = arm('elasticOne', 0, 0.5, 1);
  const mixedOne = arm('mixedOne', 0.125, 0.375, 1);
  for (const [key, data, omega] of [
    ['elasticOne', elasticOne, 1], ['mixedOne', mixedOne, 0.75],
  ] as const) {
    add(key + '.frontEscape', data.forward, omega * ref.forward);
    add(key + '.backEscape', data.back, omega * ref.back);
    add(key + '.firstAbsorbed', data.absorbed, (1 - omega) * (-Math.expm1(-1)));
    add(key + '.stillLive', data.live, omega * (-Math.expm1(-1) - ref.back - ref.forward));
    add(key + '.pairedFirstCapture', data.absorbed, (1 - omega) * abs.absorbed);
  }
  for (const channel of ['forward', 'back', 'live'] as const) {
    add('once.paired.' + channel, mixedOne[channel], 0.75 * elasticOne[channel]);
  }
  return rows;
}

/** Supply metric-specific absolute tolerances, or leave all numeric results unrated. */
export function runRadiationChecks(tolerances: Readonly<Record<string, number>> = {}): RadiationCheck[] {
  return [...runTransportEvents(tolerances), ...runTransportEnsembles(tolerances)];
}
