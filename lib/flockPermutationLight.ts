// Flock permutation light (unit #449 FLOCK-PERMUTATION-LIGHT):
// after a flock returns to the same outline, can the EXCHANGE of
// places — who ended up occupying which seat — be read as a beat
// of light travelling along the permutation's cycles?
//
// The registered design (showcase-stage1/registration-449-
// flock-permutation-light-20261219.md): let P(i) be the seat that
// the individual who started at seat i returned to. Decompose the
// closed permutation into cycles and send the beat along each
// cycle in arrow order, starting from the cycle's smallest seat
// number. A fixed seat (P(i) = i) keeps the ground brightness.
// The brightening is added only to the display attribute of the
// particle occupying a seat; the input physical state is
// read-only, and the additional state lives in this module's own
// region. Optional, default off: with no consumer wired, the
// existing paths are untouched byte-for-byte.
//
// Registered scope conditions (registration §2, fixed by the
// commander on the probe's measurements) — all four are carried
// into this module's premises, validation and dedicated test:
// 1. One-to-one seat configurations only: the permutation is
//    defined only when the number of DISTINCT seats equals the
//    number of individuals. The probe measured duplicate seats
//    in the shipped bake (geodesic 512 distinct of 1024,
//    cymatic 720 of 1024; the other 13 targets had none), so a
//    build refuses a noted seat-position set whose distinct
//    count differs from the individual count, and refuses any
//    assignment that is not a bijection.
// 2. Lifecycle-disabled performances only: with age respawn /
//    kill on, the texel = seat correspondence survives but the
//    individual's identity does not cross a lifespan. This
//    module has no separate individual ID; enabling the
//    lifecycle flag makes a build refuse, and a lifecycle event
//    destroys the staged assignment and the built tables.
// 3. The permutation is read inside a single bake only: seats
//    are rebuilt by a re-bake. beginBake() drops the assignment
//    and the tables, so no reading survives into the next bake.
// 4. A non-identity permutation is made by RECOMBINING the seat
//    assignment: the morph ownership mechanism alone yields the
//    identity. Seats themselves stay fixed by the bake; the
//    performance side recombines which individual returns to
//    which seat. flockPermutationSwapAssignment is the primitive
//    (any permutation is a product of assignment swaps), and
//    the dedicated test builds every test permutation from the
//    identity by swaps alone.
//
// Form B (reading the return against a formation template by
// correspondence matching) and form C (a free flock) are outside
// the registration and outside this module: P here is an input
// given by the assignment recombination, never estimated from
// measured return positions.
//
// Plumbing status, measured against the shipped code at
// implementation time (probe record PROBE_H4_SEAT_CORRESPONDENCE
// _RECORD_20261219, form A): the stable ID is the texel index —
// the simulation passes never reorder or compact texels, so an
// index names the same particle for the whole bake; morph
// targets are baked one owned target point per particle into a
// float texture with the same texel layout, sampled by the
// particle's own uv, which is exactly "seat ID fixed in object
// coordinates, independent of the GPU storage order"; the
// attribute texture (lib/gpgpuAttributes.ts) has named slots in
// the same layout a wiring could carry the seat reading on, and
// a full position readback path exists. This module is the CPU
// twin of that reading: seats and individuals are indices here,
// and nothing in the shipped bake, solver or renderer consumes
// it yet. No registry key is registered by this unit.
//
// The beat itself: this module fixes the phase, not a waveform.
// Within a cycle of length L, the seat at position k (position 0
// is the cycle's smallest seat, positions follow the arrows
// i -> P(i)) has phase frac(k / L - t / T) at time t for beat
// period T; the phase is 0 exactly when the beat is at that
// seat, and the brightness addition offered here is 1 - phase
// (a pulse peaking at the beat's arrival). A fixed seat's phase
// is null and its brightness addition is 0 — it keeps the
// ground brightness. The phase is a pure function of time, so a
// mid-way restart that rebuilds the same assignment reads the
// same phases; the tables are built from seat IDs alone, so the
// storage order of the particles cannot change the beat (the
// registration's rejection line (d) is pinned in the test).

/** Build outcome reasons (flockPermutationBuildReason). */
export const FLOCK_PERM_REASON_OK = 0;
export const FLOCK_PERM_REASON_NOT_BIJECTIVE = 1;
export const FLOCK_PERM_REASON_DUPLICATE_SEATS = 2;
export const FLOCK_PERM_REASON_LIFECYCLE_ENABLED = 3;
export const FLOCK_PERM_REASON_NO_ASSIGNMENT = 4;

export interface FlockPermutationState {
  count: number;
  /** The bake this state belongs to; -1 before the first
   *  beginBake. Readings are valid only inside this bake. */
  bakeId: number;
  /** assignment[i] = P(i), the seat individual i returns to;
   *  -1 while unset. The module's own copy: caller arrays are
   *  never aliased or written. */
  assignment: Int32Array;
  assignmentSet: boolean;
  /** Distinct seat count noted from baked seat positions;
   *  -1 while not noted. */
  uniqueSeatCount: number;
  /** Scope condition 2: the registered form is lifecycle-off. */
  lifecycleEnabled: boolean;
  /** True once a build has produced the tables below for the
   *  current bake and assignment. */
  built: boolean;
  /** FLOCK_PERM_REASON_* of the last build attempt. */
  buildReason: number;
  /** The bake the tables were built in; -1 while unbuilt. */
  builtBakeId: number;
  /** inverse[seat] = the individual occupying the seat. */
  inverse: Int32Array;
  /** Cycle number per seat; cycles are numbered in increasing
   *  order of their smallest seat. -1 while unbuilt. */
  cycleIndexOfSeat: Int32Array;
  /** Position along the beat within the cycle: the cycle's
   *  smallest seat is 0, the next seat follows the arrow
   *  i -> P(i). -1 while unbuilt. */
  positionInCycle: Int32Array;
  /** Length of the cycle each seat belongs to. 0 while
   *  unbuilt. */
  cycleLengthOfSeat: Int32Array;
  cycleCount: number;
  /** Per cycle index: length, and the smallest seat (the
   *  beat's starting seat). */
  cycleLengths: Int32Array;
  cycleMinSeats: Int32Array;
}

export function createFlockPermutationState(count: number): FlockPermutationState {
  const n = Math.max(0, Math.floor(count));
  return {
    count: n,
    bakeId: -1,
    assignment: new Int32Array(n).fill(-1),
    assignmentSet: false,
    uniqueSeatCount: -1,
    lifecycleEnabled: false,
    built: false,
    buildReason: FLOCK_PERM_REASON_OK,
    builtBakeId: -1,
    inverse: new Int32Array(n).fill(-1),
    cycleIndexOfSeat: new Int32Array(n).fill(-1),
    positionInCycle: new Int32Array(n).fill(-1),
    cycleLengthOfSeat: new Int32Array(n),
    cycleCount: 0,
    cycleLengths: new Int32Array(0),
    cycleMinSeats: new Int32Array(0),
  };
}

const inRange = (state: FlockPermutationState, index: number): boolean =>
  Number.isInteger(index) && index >= 0 && index < state.count;

function clearTables(state: FlockPermutationState): void {
  state.built = false;
  state.builtBakeId = -1;
  state.inverse.fill(-1);
  state.cycleIndexOfSeat.fill(-1);
  state.positionInCycle.fill(-1);
  state.cycleLengthOfSeat.fill(0);
  state.cycleCount = 0;
  state.cycleLengths = new Int32Array(0);
  state.cycleMinSeats = new Int32Array(0);
}

/** Begin a bake: the seat identity lives inside one bake
 *  (scope condition 3), so the staged assignment, the noted
 *  seat count and any built tables are dropped. Returns false
 *  for a bake id that is not a non-negative integer. */
export function flockPermutationBeginBake(
  state: FlockPermutationState,
  bakeId: number,
): boolean {
  if (!Number.isInteger(bakeId) || bakeId < 0) return false;
  state.bakeId = bakeId;
  state.assignment.fill(-1);
  state.assignmentSet = false;
  state.uniqueSeatCount = -1;
  clearTables(state);
  return true;
}

/** Set the lifecycle flag (scope condition 2). Enabling it
 *  invalidates any built tables: the registered form covers
 *  lifecycle-off performances only. */
export function flockPermutationSetLifecycleEnabled(
  state: FlockPermutationState,
  enabled: boolean,
): void {
  state.lifecycleEnabled = enabled === true;
  if (state.lifecycleEnabled) clearTables(state);
}

/** A lifecycle event (age respawn / kill) inside the bake: the
 *  texel keeps its seat but the individual does not survive, so
 *  the assignment — a statement about individuals — and the
 *  built tables are destroyed. A fresh assignment must be
 *  staged before the next build. */
export function flockPermutationNoteLifecycleEvent(state: FlockPermutationState): void {
  state.assignment.fill(-1);
  state.assignmentSet = false;
  clearTables(state);
}

/** Count the distinct seat positions in a baked seat set
 *  (positions: count * stride numbers, exact coordinate
 *  equality — the probe's duplicate test). Returns -1 when the
 *  count cannot be confirmed (short input, or a non-finite
 *  coordinate). */
export function flockPermutationCountUniqueSeatPositions(
  positions: ArrayLike<number>,
  count: number,
  stride = 3,
): number {
  const n = Math.max(0, Math.floor(count));
  const s = Math.max(1, Math.floor(stride));
  if (positions.length < n * s) return -1;
  const seen = new Set<string>();
  for (let i = 0; i < n; i++) {
    const parts: string[] = [];
    for (let k = 0; k < s; k++) {
      const v = positions[i * s + k];
      if (!Number.isFinite(v)) return -1;
      parts.push(String(v));
    }
    seen.add(parts.join(','));
  }
  return seen.size;
}

/** Note the baked seat positions on the state (scope
 *  condition 1): stores their distinct count, which a build
 *  then requires to equal the individual count. Returns the
 *  distinct count, or -1 when it cannot be confirmed (in
 *  which case a build will refuse). Invalidates built tables. */
export function flockPermutationNoteSeatPositions(
  state: FlockPermutationState,
  positions: ArrayLike<number>,
  stride = 3,
): number {
  state.uniqueSeatCount = flockPermutationCountUniqueSeatPositions(
    positions, state.count, stride,
  );
  clearTables(state);
  return state.uniqueSeatCount;
}

/** The identity assignment: every individual returns to its
 *  own seat. The starting point for recombination (scope
 *  condition 4). */
export function flockPermutationAssignmentIdentity(count: number): Int32Array {
  const n = Math.max(0, Math.floor(count));
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) out[i] = i;
  return out;
}

/** Recombine an assignment by exchanging the target seats of
 *  two individuals: individual i now returns to the seat j was
 *  assigned, and j to i's seat (scope condition 4 — a
 *  non-identity permutation is made by recombining the
 *  assignment, never by moving a seat). Returns a NEW array;
 *  the input is never written. Returns null for a bad index. */
export function flockPermutationSwapAssignment(
  assignment: ArrayLike<number>,
  i: number,
  j: number,
): Int32Array | null {
  const n = assignment.length;
  if (!Number.isInteger(i) || !Number.isInteger(j)) return null;
  if (i < 0 || j < 0 || i >= n || j >= n) return null;
  const out = Int32Array.from(assignment);
  const tmp = out[i];
  out[i] = out[j];
  out[j] = tmp;
  return out;
}

/** Stage an assignment (assignment[i] = P(i)). Entries must be
 *  integers inside [0, count); bijectivity itself is the
 *  build's check, so a staged non-bijection is diagnosed there
 *  with its reason. The input is copied, never aliased or
 *  written. Returns false (state unchanged) for a wrong length
 *  or an out-of-range / non-integer entry. Invalidates built
 *  tables. */
export function flockPermutationSetAssignment(
  state: FlockPermutationState,
  assignment: ArrayLike<number>,
): boolean {
  if (assignment.length !== state.count) return false;
  for (let i = 0; i < state.count; i++) {
    if (!inRange(state, assignment[i])) return false;
  }
  for (let i = 0; i < state.count; i++) state.assignment[i] = assignment[i];
  state.assignmentSet = true;
  clearTables(state);
  return true;
}

/** Stage an assignment from (individual, seat) pairs, in ANY
 *  order: the beat must not depend on the order the pairs are
 *  presented in (the storage order of the particles). Every
 *  individual must appear exactly once. Returns false (state
 *  unchanged) for a malformed pair list. Invalidates built
 *  tables. */
export function flockPermutationSetAssignmentPairs(
  state: FlockPermutationState,
  pairs: ArrayLike<ArrayLike<number>>,
): boolean {
  if (pairs.length !== state.count) return false;
  const staged = new Int32Array(state.count).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    const pair = pairs[k];
    if (!pair || pair.length < 2) return false;
    const individual = pair[0];
    const seat = pair[1];
    if (!inRange(state, individual) || !inRange(state, seat)) return false;
    if (staged[individual] !== -1) return false;
    staged[individual] = seat;
  }
  for (let i = 0; i < state.count; i++) state.assignment[i] = staged[i];
  state.assignmentSet = true;
  clearTables(state);
  return true;
}

/** Build the return-time tables: the inverse lookup and, per
 *  seat, its cycle, its position along the beat and its cycle
 *  length. This is the only moment the tables are composed
 *  (registration §3-2: the inverse lookup and the in-cycle
 *  order are built at return time; during playback each
 *  particle reads its phase from the time alone). Refusals, in
 *  check order: lifecycle enabled (scope condition 2), a noted
 *  distinct seat count different from the individual count
 *  (scope condition 1), no staged assignment, an assignment
 *  that is not a bijection (scope condition 1). On a refusal
 *  the tables are cleared and the reason is on the state. */
export function flockPermutationBuild(state: FlockPermutationState): boolean {
  clearTables(state);
  if (state.lifecycleEnabled) {
    state.buildReason = FLOCK_PERM_REASON_LIFECYCLE_ENABLED;
    return false;
  }
  if (state.uniqueSeatCount >= 0 && state.uniqueSeatCount !== state.count) {
    state.buildReason = FLOCK_PERM_REASON_DUPLICATE_SEATS;
    return false;
  }
  if (state.uniqueSeatCount < 0 && state.assignmentSet && state.count > 0) {
    // The distinct-seat count was never noted (or could not be
    // confirmed): the one-to-one premise is unverified, so the
    // build refuses rather than assume it.
    state.buildReason = FLOCK_PERM_REASON_DUPLICATE_SEATS;
    return false;
  }
  if (!state.assignmentSet) {
    state.buildReason = FLOCK_PERM_REASON_NO_ASSIGNMENT;
    return false;
  }
  const n = state.count;
  const hits = new Int32Array(n);
  for (let i = 0; i < n; i++) hits[state.assignment[i]] += 1;
  for (let s = 0; s < n; s++) {
    if (hits[s] !== 1) {
      state.buildReason = FLOCK_PERM_REASON_NOT_BIJECTIVE;
      return false;
    }
  }
  for (let i = 0; i < n; i++) state.inverse[state.assignment[i]] = i;
  const lengths: number[] = [];
  const minSeats: number[] = [];
  for (let s = 0; s < n; s++) {
    if (state.cycleIndexOfSeat[s] !== -1) continue;
    // s is the smallest seat of its cycle: any smaller seat in
    // the same cycle would already have been visited from that
    // seat's own walk.
    const cycleIndex = lengths.length;
    let cur = s;
    let position = 0;
    const members: number[] = [];
    while (state.cycleIndexOfSeat[cur] === -1) {
      state.cycleIndexOfSeat[cur] = cycleIndex;
      state.positionInCycle[cur] = position;
      members.push(cur);
      position += 1;
      cur = state.assignment[cur];
    }
    lengths.push(position);
    minSeats.push(s);
    for (const member of members) state.cycleLengthOfSeat[member] = position;
  }
  state.cycleCount = lengths.length;
  state.cycleLengths = Int32Array.from(lengths);
  state.cycleMinSeats = Int32Array.from(minSeats);
  state.built = true;
  state.builtBakeId = state.bakeId;
  state.buildReason = FLOCK_PERM_REASON_OK;
  return true;
}

/** The build reason of the last attempt (FLOCK_PERM_REASON_*). */
export function flockPermutationBuildReason(state: FlockPermutationState): number {
  return state.buildReason;
}

export interface FlockPermutationSeatInfo {
  seat: number;
  /** The individual occupying the seat (the inverse lookup). */
  occupant: number;
  /** The seat this seat's occupant came from is the occupant's
   *  own index; the seat the beat travels to next is
   *  P(seat) — see flockPermutationDirectedEdges. */
  cycleIndex: number;
  /** Position along the beat within the cycle (0 = the
   *  cycle's smallest seat). */
  position: number;
  cycleLength: number;
  /** A fixed seat (P(seat) = seat, a cycle of length 1): it
   *  keeps the ground brightness and has no phase. */
  fixed: boolean;
}

/** The reading of one seat, or null while unbuilt / for a bad
 *  seat. */
export function flockPermutationSeatInfo(
  state: FlockPermutationState,
  seat: number,
): FlockPermutationSeatInfo | null {
  if (!state.built || !inRange(state, seat)) return null;
  const cycleLength = state.cycleLengthOfSeat[seat];
  return {
    seat,
    occupant: state.inverse[seat],
    cycleIndex: state.cycleIndexOfSeat[seat],
    position: state.positionInCycle[seat],
    cycleLength,
    fixed: cycleLength === 1,
  };
}

/** The seats of one cycle in beat order (position order), or
 *  null while unbuilt / for a bad cycle index. */
export function flockPermutationCycleSeats(
  state: FlockPermutationState,
  cycleIndex: number,
): Int32Array | null {
  if (!state.built) return null;
  if (!Number.isInteger(cycleIndex) || cycleIndex < 0 || cycleIndex >= state.cycleCount) {
    return null;
  }
  const length = state.cycleLengths[cycleIndex];
  const out = new Int32Array(length);
  for (let s = 0; s < state.count; s++) {
    if (state.cycleIndexOfSeat[s] === cycleIndex) {
      out[state.positionInCycle[s]] = s;
    }
  }
  return out;
}

/** The directed edges of the permutation, reconstructed from
 *  the recorded seat sequences alone: within each cycle, the
 *  seat at position k points to the seat at position k + 1
 *  (wrapping to position 0). Returned as [from, to] pairs in
 *  cycle order. Null while unbuilt. This is the reconstruction
 *  the layer-B acceptance compares against the input. */
export function flockPermutationDirectedEdges(
  state: FlockPermutationState,
): Array<[number, number]> | null {
  if (!state.built) return null;
  const edges: Array<[number, number]> = [];
  for (let c = 0; c < state.cycleCount; c++) {
    const seats = flockPermutationCycleSeats(state, c);
    if (!seats) return null;
    for (let k = 0; k < seats.length; k++) {
      edges.push([seats[k], seats[(k + 1) % seats.length]]);
    }
  }
  return edges;
}

const frac01 = (x: number): number => x - Math.floor(x);

/** The beat phase of a seat at a time: frac(position / length
 *  - time / period), in [0, 1). The phase is 0 exactly when
 *  the beat is at the seat, and the seats of a cycle are
 *  visited in position order as time advances. A pure
 *  function of the time — a mid-way restart that rebuilds the
 *  same assignment reads the same phase. Null while unbuilt,
 *  for a fixed seat (it keeps the ground brightness and has
 *  no beat), or for a non-finite time / non-positive period. */
export function flockPermutationPhase(
  state: FlockPermutationState,
  seat: number,
  time: number,
  period: number,
): number | null {
  if (!state.built || !inRange(state, seat)) return null;
  if (!Number.isFinite(time) || !Number.isFinite(period) || !(period > 0)) return null;
  const length = state.cycleLengthOfSeat[seat];
  if (length <= 1) return null;
  return frac01(state.positionInCycle[seat] / length - time / period);
}

/** The brightness ADDITION for the display attribute of the
 *  particle occupying a seat: 1 - phase for a seat on a cycle
 *  (a pulse peaking when the beat arrives), and exactly 0 for
 *  a fixed seat — a fixed seat keeps the ground brightness.
 *  Null while unbuilt or for bad arguments. The module adds
 *  nothing anywhere else: the physical state is never read or
 *  written here beyond the staged assignment. */
export function flockPermutationBrightness(
  state: FlockPermutationState,
  seat: number,
  time: number,
  period: number,
): number | null {
  if (!state.built || !inRange(state, seat)) return null;
  if (state.cycleLengthOfSeat[seat] <= 1) {
    if (!Number.isFinite(time) || !Number.isFinite(period) || !(period > 0)) return null;
    return 0;
  }
  const phase = flockPermutationPhase(state, seat, time, period);
  return phase === null ? null : 1 - phase;
}
