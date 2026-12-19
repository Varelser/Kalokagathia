// Dedicated tests for #449 FLOCK-PERMUTATION-LIGHT: after a
// flock returns to the same outline, the permutation P (the seat
// individual i returned to) is decomposed into cycles and a beat
// of light travels each cycle in arrow order from its smallest
// seat; fixed seats keep the ground brightness. Pins: the
// layer-B acceptance (registration §3-3 / §4) — the four test
// permutations on the same four seats (forward cycle (1 2 3 4),
// inverse cycle (1 4 3 2), swap pairs (1 2)(3 4), identity),
// with final position set / velocities / base lighting held
// identical, the directed edges reconstructed from the recorded
// seat sequences compared against the input, and the beat order
// unchanged under shuffled presentation and a mid-way restart;
// the two controls (distance-only emission cannot tell the
// forward cycle from its inverse; a seat-index scan does not
// reproduce the edges); and the four registered scope
// conditions — (1) one-to-one configurations only (a bijection
// is required, a duplicated seat set refuses the build),
// (2) lifecycle off (enabling it refuses the build; a lifecycle
// event destroys the assignment), (3) inside a single bake
// (a new bake drops every reading until rebuilt), (4) swaps
// are made by recombining the assignment (every test
// permutation below is built from the identity by assignment
// swaps alone). Seats in the comments are 1-based as in the
// registration; indices in code are 0-based.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const F = await loadFile('lib/flockPermutationLight.ts');

const sameArray = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
const approx = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;

// ── The layer-B scene: four seats on a square ────────────────
// Seat positions (object coordinates), velocities and base
// lighting are THE SAME for all four test permutations — only
// the assignment differs. 1-based seat k is index k - 1.
const SEAT_POSITIONS = new Float32Array([
  0, 0, 0,
  1, 0, 0,
  1, 1, 0,
  0, 1, 0,
]);
const SEAT_VELOCITIES = new Float32Array(12); // all zero, all cases
const BASE_LIGHTING = new Float32Array([1, 1, 1, 1]); // equal, all cases

/** Build one layer-B case state: bake 1, unique seats noted,
 *  the given assignment staged, tables built. */
function layerB(assignment) {
  const st = F.createFlockPermutationState(4);
  F.flockPermutationBeginBake(st, 1);
  F.flockPermutationNoteSeatPositions(st, SEAT_POSITIONS);
  F.flockPermutationSetAssignment(st, assignment);
  const ok = F.flockPermutationBuild(st);
  return { st, ok };
}

const edgesOf = (assignment) => [...assignment].map((to, from) => `${from}->${to}`).sort();
const edgesFromTables = (st) => F.flockPermutationDirectedEdges(st).map(([a, b]) => `${a}->${b}`).sort();

/** Beat order of one cycle, read off the phases: a seat's beat
 *  arrival time within one period is period * phase(seat, 0). */
function beatOrderFromPhases(st, cycleIndex, period) {
  const seats = F.flockPermutationCycleSeats(st, cycleIndex);
  return [...seats].sort((a, b) =>
    (period * F.flockPermutationPhase(st, a, 0, period))
    - (period * F.flockPermutationPhase(st, b, 0, period)));
}

// ── Case 0: the four assignments, built by swaps alone ──────
// Scope condition 4: seats are fixed by the bake; a
// non-identity permutation is made by recombining which
// individual returns to which seat.
const IDENTITY = F.flockPermutationAssignmentIdentity(4);
check('identity assignment is [0,1,2,3]', sameArray(IDENTITY, [0, 1, 2, 3]));

function swaps(assignment, pairs) {
  let cur = assignment;
  for (const [i, j] of pairs) {
    const next = F.flockPermutationSwapAssignment(cur, i, j);
    if (next === null) return null;
    cur = next;
  }
  return cur;
}
// (1 2 3 4): P = [1,2,3,0]
const FORWARD = swaps(IDENTITY, [[0, 1], [1, 2], [2, 3]]);
// (1 4 3 2): P = [3,0,1,2]
const INVERSE = swaps(IDENTITY, [[0, 3], [1, 3], [2, 3]]);
// (1 2)(3 4): P = [1,0,3,2]
const PAIRS = swaps(IDENTITY, [[0, 1], [2, 3]]);

check('forward cycle built by swaps alone', sameArray(FORWARD, [1, 2, 3, 0]));
check('inverse cycle built by swaps alone', sameArray(INVERSE, [3, 0, 1, 2]));
check('swap pairs built by swaps alone', sameArray(PAIRS, [1, 0, 3, 2]));
check('swaps never mutate their input', sameArray(IDENTITY, [0, 1, 2, 3]));
check('swap with a bad index is null', F.flockPermutationSwapAssignment(IDENTITY, 0, 4) === null);

// The scene inputs other than the assignment are identical
// across the four cases (final position set, velocities and
// lighting equalised, as the registration's layer B requires).
check('scene inputs are byte-identical across cases',
  sameArray(SEAT_POSITIONS, new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]))
  && SEAT_VELOCITIES.every((v) => v === 0)
  && BASE_LIGHTING.every((v) => v === 1));

// ── Case 1: the forward cycle (1 2 3 4) ─────────────────────
{
  const { st, ok } = layerB(FORWARD);
  check('forward: build succeeds', ok === true);
  check('forward: one cycle of length 4', st.cycleCount === 1 && st.cycleLengths[0] === 4);
  check('forward: beat order is [0,1,2,3]',
    sameArray(F.flockPermutationCycleSeats(st, 0), [0, 1, 2, 3]));
  check('forward: positions follow the arrows',
    [0, 1, 2, 3].every((s) => F.flockPermutationSeatInfo(st, s).position === s));
  check('forward: occupant of seat s is the individual from seat s-1',
    [0, 1, 2, 3].every((s) => F.flockPermutationSeatInfo(st, s).occupant === (s + 3) % 4));
  check('forward: no seat is fixed',
    [0, 1, 2, 3].every((s) => F.flockPermutationSeatInfo(st, s).fixed === false));
  check('forward: reconstructed edges equal the input edges',
    sameArray(edgesFromTables(st), edgesOf(FORWARD)));
  check('forward: beat order from phases matches the cycle order',
    sameArray(beatOrderFromPhases(st, 0, 8), [0, 1, 2, 3]));
}

// ── Case 2: the inverse cycle (1 4 3 2) ─────────────────────
{
  const { st, ok } = layerB(INVERSE);
  check('inverse: build succeeds', ok === true);
  check('inverse: one cycle of length 4', st.cycleCount === 1 && st.cycleLengths[0] === 4);
  check('inverse: beat order is [0,3,2,1] (arrow order, not scan order)',
    sameArray(F.flockPermutationCycleSeats(st, 0), [0, 3, 2, 1]));
  check('inverse: reconstructed edges equal the input edges',
    sameArray(edgesFromTables(st), edgesOf(INVERSE)));
  check('inverse: beat order from phases matches the cycle order',
    sameArray(beatOrderFromPhases(st, 0, 8), [0, 3, 2, 1]));
}

// ── Case 3: swap pairs (1 2)(3 4) ───────────────────────────
{
  const { st, ok } = layerB(PAIRS);
  check('pairs: build succeeds', ok === true);
  check('pairs: two cycles of length 2', st.cycleCount === 2
    && st.cycleLengths[0] === 2 && st.cycleLengths[1] === 2);
  check('pairs: cycle order is [0,1] and [2,3] (cycles numbered by smallest seat)',
    sameArray(F.flockPermutationCycleSeats(st, 0), [0, 1])
    && sameArray(F.flockPermutationCycleSeats(st, 1), [2, 3]));
  check('pairs: reconstructed edges equal the input edges',
    sameArray(edgesFromTables(st), edgesOf(PAIRS)));
  // The two exchanges are separate back-and-forths, not one
  // shared scan: seat 2 does not continue seat 1's beat.
  check('pairs: seats 1 and 2 belong to different cycles',
    F.flockPermutationSeatInfo(st, 1).cycleIndex !== F.flockPermutationSeatInfo(st, 2).cycleIndex);
}

// ── Case 4: identity — everyone back at their own seat ──────
{
  const { st, ok } = layerB(IDENTITY);
  check('identity: build succeeds', ok === true);
  check('identity: four fixed seats', st.cycleCount === 4
    && [0, 1, 2, 3].every((s) => F.flockPermutationSeatInfo(st, s).fixed === true));
  check('identity: fixed seats keep the ground brightness (addition 0)',
    [0, 1, 2, 3].every((s) => F.flockPermutationBrightness(st, s, 1.5, 8) === 0));
  check('identity: fixed seats have no phase',
    [0, 1, 2, 3].every((s) => F.flockPermutationPhase(st, s, 1.5, 8) === null));
  check('identity: reconstructed edges are the four self-loops',
    sameArray(edgesFromTables(st), edgesOf(IDENTITY)));
}

// ── Case 5: the beat itself — phase and brightness ──────────
{
  const { st } = layerB(FORWARD);
  const T = 8;
  // At t=0 the beat is at seat 0 (position 0); it then visits
  // seats 1, 2, 3 at t = 2, 4, 6 (T * position / length).
  check('beat: phase 0 at the arrival times',
    [0, 1, 2, 3].every((s) => F.flockPermutationPhase(st, s, T * s / 4, T) === 0));
  check('beat: brightness peaks (1) at the arrival times',
    [0, 1, 2, 3].every((s) => F.flockPermutationBrightness(st, s, T * s / 4, T) === 1));
  check('beat: phases are the position fractions at t=0',
    [0, 1, 2, 3].every((s) => approx(F.flockPermutationPhase(st, s, 0, T), s / 4)));
  check('beat: brightness stays inside [0, 1]',
    [0, 0.7, 1.3, 2.9, 5.1, 7.99].every((t) =>
      [0, 1, 2, 3].every((s) => {
        const b = F.flockPermutationBrightness(st, s, t, T);
        return b !== null && b >= 0 && b <= 1;
      })));
  check('beat: the phase is periodic with the period',
    [0, 1, 2, 3].every((s) =>
      F.flockPermutationPhase(st, s, 3.25, T) === F.flockPermutationPhase(st, s, 3.25 + T, T)));
  check('beat: bad time / period read as null',
    F.flockPermutationPhase(st, 0, NaN, T) === null
    && F.flockPermutationPhase(st, 0, 0, 0) === null
    && F.flockPermutationPhase(st, 0, 0, -1) === null);
}

// ── Case 6: storage order and mid-way restart ───────────────
// Rejection line (d): if the beat changed with the particles'
// storage order, the permutation explanation is rejected. The
// pairs form presents the assignment in shuffled order; the
// tables must come out byte-identical.
{
  const { st: a } = layerB(FORWARD);
  const st = F.createFlockPermutationState(4);
  F.flockPermutationBeginBake(st, 1);
  F.flockPermutationNoteSeatPositions(st, SEAT_POSITIONS);
  const shuffledPairs = [[2, 3], [0, 1], [3, 0], [1, 2]]; // FORWARD, shuffled
  check('pairs form accepts a shuffled presentation',
    F.flockPermutationSetAssignmentPairs(st, shuffledPairs) === true);
  check('pairs form builds', F.flockPermutationBuild(st) === true);
  check('shuffled presentation: tables are byte-identical to the array form',
    sameArray(st.inverse, a.inverse)
    && sameArray(st.cycleIndexOfSeat, a.cycleIndexOfSeat)
    && sameArray(st.positionInCycle, a.positionInCycle)
    && sameArray(st.cycleLengthOfSeat, a.cycleLengthOfSeat));
  // Mid-way restart: a fresh state, same assignment, reads the
  // same phases at the same times.
  const { st: restarted } = layerB(FORWARD);
  check('mid-way restart: phases are identical at sampled times',
    [0, 0.7, 1.3, 2.9, 5.1, 7.99].every((t) =>
      [0, 1, 2, 3].every((s) =>
        F.flockPermutationPhase(restarted, s, t, 8) === F.flockPermutationPhase(a, s, t, 8))));
  check('build is deterministic: rebuilding gives byte-identical tables',
    (() => {
      const { st: again } = layerB(FORWARD);
      return sameArray(again.positionInCycle, a.positionInCycle)
        && sameArray(again.inverse, a.inverse);
    })());
}

// ── Case 7: control — distance-only emission ────────────────
// Forward and inverse cycles move every individual by the
// same distances, so an emission driven by distance alone
// cannot tell the direction of the exchange; the beat can.
{
  const distProfile = (assignment) => assignment.map((to, from) => {
    const dx = SEAT_POSITIONS[to * 3] - SEAT_POSITIONS[from * 3];
    const dy = SEAT_POSITIONS[to * 3 + 1] - SEAT_POSITIONS[from * 3 + 1];
    const dz = SEAT_POSITIONS[to * 3 + 2] - SEAT_POSITIONS[from * 3 + 2];
    return Math.hypot(dx, dy, dz);
  });
  check('control distance: forward and inverse distance profiles are identical',
    sameArray(distProfile(FORWARD), distProfile(INVERSE)));
  const { st: fwd } = layerB(FORWARD);
  const { st: inv } = layerB(INVERSE);
  check('control distance: the beat orders are mutual reverses',
    sameArray(F.flockPermutationCycleSeats(fwd, 0), [0, 1, 2, 3])
    && sameArray(F.flockPermutationCycleSeats(inv, 0), [0, 3, 2, 1]));
}

// ── Case 8: control — seat-index scan ───────────────────────
// A scan in seat order produces the forward edges for every
// input, so it cannot be what carries the permutation: for
// the inverse cycle and the swap pairs its edges differ from
// the input edges, while the beat reconstruction matches.
{
  const scanEdges = ['0->1', '1->2', '2->3', '3->0'];
  const { st: inv } = layerB(INVERSE);
  const { st: pairs } = layerB(PAIRS);
  check('control scan: scan edges differ from the inverse input edges',
    !sameArray(scanEdges, edgesOf(INVERSE)));
  check('control scan: scan edges differ from the swap-pair input edges',
    !sameArray(scanEdges, edgesOf(PAIRS)));
  check('control scan: the beat reconstruction still matches both inputs',
    sameArray(edgesFromTables(inv), edgesOf(INVERSE))
    && sameArray(edgesFromTables(pairs), edgesOf(PAIRS)));
}

// ── Case 9: scope condition 1 — one-to-one only ─────────────
{
  check('unique count: the scene seats are 4 distinct of 4',
    F.flockPermutationCountUniqueSeatPositions(SEAT_POSITIONS, 4) === 4);
  const dup = new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0]); // seat 1 twice
  check('unique count: a duplicated seat counts 3 of 4',
    F.flockPermutationCountUniqueSeatPositions(dup, 4) === 3);
  check('unique count: a non-finite coordinate cannot be confirmed (-1)',
    F.flockPermutationCountUniqueSeatPositions(new Float32Array([0, 0, 0, NaN, 0, 0, 1, 1, 0, 0, 1, 0]), 4) === -1);
  // A bake with duplicated seats (the geodesic / cymatic
  // shape): the build refuses — no permutation is defined.
  const st = F.createFlockPermutationState(4);
  F.flockPermutationBeginBake(st, 1);
  F.flockPermutationNoteSeatPositions(st, dup);
  F.flockPermutationSetAssignment(st, FORWARD);
  check('duplicated seats: build refuses with DUPLICATE_SEATS',
    F.flockPermutationBuild(st) === false
    && F.flockPermutationBuildReason(st) === F.FLOCK_PERM_REASON_DUPLICATE_SEATS);
  check('duplicated seats: no reading is offered after the refusal',
    F.flockPermutationSeatInfo(st, 0) === null);
  // A non-bijective assignment refuses too.
  const st2 = F.createFlockPermutationState(4);
  F.flockPermutationBeginBake(st2, 1);
  F.flockPermutationNoteSeatPositions(st2, SEAT_POSITIONS);
  F.flockPermutationSetAssignment(st2, [1, 1, 3, 0]); // seat 2 never taken
  check('non-bijective assignment: build refuses with NOT_BIJECTIVE',
    F.flockPermutationBuild(st2) === false
    && F.flockPermutationBuildReason(st2) === F.FLOCK_PERM_REASON_NOT_BIJECTIVE);
  // Malformed staging is refused at the door, state unchanged.
  const st3 = F.createFlockPermutationState(4);
  F.flockPermutationBeginBake(st3, 1);
  check('staging refuses out-of-range / non-integer / wrong-length entries',
    F.flockPermutationSetAssignment(st3, [0, 1, 2, 4]) === false
    && F.flockPermutationSetAssignment(st3, [0, 1, 2, 2.5]) === false
    && F.flockPermutationSetAssignment(st3, [0, 1, 2]) === false
    && st3.assignmentSet === false);
  check('pairs staging refuses a repeated individual',
    F.flockPermutationSetAssignmentPairs(st3, [[0, 1], [0, 2], [1, 0], [3, 3]]) === false
    && st3.assignmentSet === false);
  check('build with no assignment refuses with NO_ASSIGNMENT',
    F.flockPermutationBuild(st3) === false
    && F.flockPermutationBuildReason(st3) === F.FLOCK_PERM_REASON_NO_ASSIGNMENT);
  // The caller's array is copied, never aliased.
  const caller = Int32Array.from(FORWARD);
  const st4 = F.createFlockPermutationState(4);
  F.flockPermutationBeginBake(st4, 1);
  F.flockPermutationNoteSeatPositions(st4, SEAT_POSITIONS);
  F.flockPermutationSetAssignment(st4, caller);
  caller[0] = 9;
  check('staging copies the caller array (later caller edits do not leak in)',
    st4.assignment[0] === FORWARD[0]);
}

// ── Case 10: scope condition 2 — lifecycle off ──────────────
{
  const st = F.createFlockPermutationState(4);
  F.flockPermutationBeginBake(st, 1);
  F.flockPermutationNoteSeatPositions(st, SEAT_POSITIONS);
  F.flockPermutationSetAssignment(st, FORWARD);
  F.flockPermutationSetLifecycleEnabled(st, true);
  check('lifecycle enabled: build refuses with LIFECYCLE_ENABLED',
    F.flockPermutationBuild(st) === false
    && F.flockPermutationBuildReason(st) === F.FLOCK_PERM_REASON_LIFECYCLE_ENABLED);
  F.flockPermutationSetLifecycleEnabled(st, false);
  check('lifecycle disabled again: build succeeds',
    F.flockPermutationBuild(st) === true);
  // A lifecycle event mid-bake destroys the individual
  // identity: assignment and readings are gone.
  F.flockPermutationNoteLifecycleEvent(st);
  check('lifecycle event: the assignment and readings are destroyed',
    st.assignmentSet === false && st.built === false
    && F.flockPermutationPhase(st, 0, 0, 8) === null);
}

// ── Case 11: scope condition 3 — inside a single bake ───────
{
  const { st } = layerB(FORWARD);
  check('readings carry the bake they were built in', st.builtBakeId === 1);
  F.flockPermutationBeginBake(st, 2);
  check('a new bake drops every reading until rebuilt',
    st.built === false && F.flockPermutationSeatInfo(st, 0) === null
    && F.flockPermutationPhase(st, 0, 0, 8) === null);
  F.flockPermutationNoteSeatPositions(st, SEAT_POSITIONS);
  F.flockPermutationSetAssignment(st, FORWARD);
  check('rebuilt inside the new bake: the same tables return',
    F.flockPermutationBuild(st) === true && st.builtBakeId === 2
    && sameArray(F.flockPermutationCycleSeats(st, 0), [0, 1, 2, 3]));
  check('beginBake refuses a bad bake id',
    F.flockPermutationBeginBake(st, -1) === false
    && F.flockPermutationBeginBake(st, 1.5) === false);
}

// ── Case 12: unbuilt reads and edge cases ───────────────────
{
  const st = F.createFlockPermutationState(4);
  check('unbuilt: seat info / edges / phase are null',
    F.flockPermutationSeatInfo(st, 0) === null
    && F.flockPermutationDirectedEdges(st) === null
    && F.flockPermutationPhase(st, 0, 0, 8) === null);
  const { st: built } = layerB(FORWARD);
  check('bad seat reads are null',
    F.flockPermutationSeatInfo(built, 4) === null
    && F.flockPermutationPhase(built, -1, 0, 8) === null
    && F.flockPermutationCycleSeats(built, 1) === null);
  const one = F.createFlockPermutationState(1);
  F.flockPermutationBeginBake(one, 1);
  F.flockPermutationNoteSeatPositions(one, new Float32Array([0, 0, 0]));
  F.flockPermutationSetAssignment(one, [0]);
  check('a single seat builds as one fixed seat',
    F.flockPermutationBuild(one) === true
    && F.flockPermutationSeatInfo(one, 0).fixed === true);
}

// ── Case 13: a larger deterministic permutation (layer-C ────
// reference measurement: build cost is recorded, not gated)
{
  const n = 1024;
  // Deterministic shuffle (mulberry32 with a fixed seed).
  let seedState = 0x12345678;
  const rand = () => {
    seedState = (seedState + 0x6D2B79F5) | 0;
    let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const assignment = F.flockPermutationAssignmentIdentity(n);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = assignment[i]; assignment[i] = assignment[j]; assignment[j] = tmp;
  }
  // Distinct seat positions on a grid (32 x 32), all unique.
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    positions[i * 3] = i % 32;
    positions[i * 3 + 1] = Math.floor(i / 32);
    positions[i * 3 + 2] = 0;
  }
  const st = F.createFlockPermutationState(n);
  F.flockPermutationBeginBake(st, 1);
  check('1024 seats: all distinct', F.flockPermutationNoteSeatPositions(st, positions) === n);
  F.flockPermutationSetAssignment(st, assignment);
  const t0 = performance.now();
  const okBuild = F.flockPermutationBuild(st);
  const buildMs = performance.now() - t0;
  console.log(`INFO layer-C reference: build for n=1024 took ${buildMs.toFixed(2)} ms`);
  check('1024: build succeeds', okBuild === true);
  check('1024: cycle lengths sum to the seat count',
    [...st.cycleLengths].reduce((a, b) => a + b, 0) === n);
  check('1024: reconstructed edges equal the input edges',
    sameArray(edgesFromTables(st), edgesOf([...assignment])));
  check('1024: every seat has a consistent reading',
    [...Array(n).keys()].every((s) => {
      const info = F.flockPermutationSeatInfo(st, s);
      return info !== null && info.occupant === st.inverse[s]
        && info.position >= 0 && info.position < info.cycleLength;
    }));
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
