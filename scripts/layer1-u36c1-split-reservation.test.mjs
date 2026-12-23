#!/usr/bin/env node
// layer1-u36c1-split-reservation.test.mjs — U3-6c1 (#472):
// the reservation junction for lifecycle splits. The rule
// side gains the fixed child count (LifecycleSplitDef.count,
// the RESERVED form of the U2-1 composition); the junction
// (lib/auxSplitReservation.ts) decides the grants.
//
// Pins (determination-u36c-20261223, the c1 form):
//  R1  a legacy split row (no count) parses as the
//      unreserved form and builds exactly the U2-1 pair;
//      legacy documents serialize byte-identically
//  R2  a reserved row parses with its count, round-trips
//      through serialize, and builds the same pair (the
//      pair is the request surface)
//  R3  a count that is present but not a positive integer
//      drops the row — a broken count can never kill a
//      parent (the daemon rows' discipline)
//  R4  the split cap and the merge discipline hold for
//      reserved rows; reservedLifecycleSplits enumerates
//      only the reserved rows, in row order
//  J1  a request that fits is granted whole: exactly N
//      slots, exactly N births, the true-kill confirmed
//  J2  a request that does not fit is refused whole: no
//      slots, no births, the true-kill NOT confirmed —
//      the parent does not die by the split (form (a))
//  J3  all-or-nothing across a tick: a refused request
//      consumes nothing, later smaller requests can still
//      be granted; granted ranges are pairwise disjoint
//      and the total births never exceed the capacity
//  J4  degenerate inputs refuse safely: capacity 0 or
//      invalid, counts that are not positive integers
//  J5  end to end at the junction level: document text ->
//      reserved rows -> requests -> decisions, with
//      exactly N for granted parents and survival for the
//      refused one
//
// Run: node scripts/layer1-u36c1-split-reservation.test.mjs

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

const LC = await loadFile('lib/gpgpuLifecycleRules.ts');
const RES = await loadFile('lib/auxSplitReservation.ts');

// --- R1: the unreserved (legacy) form is untouched ---
const legacyDoc = LC.parseLifecycle(JSON.stringify({
  splits: [{ condition: 'age > 0.5' }, { condition: '' }],
}));
check('R1 legacy rows parse with no count (unreserved)',
  legacyDoc !== null && legacyDoc.splits.length === 2
  && legacyDoc.splits.every((s) => s.count === undefined)
  && legacyDoc.splits.every((s) => LC.lifecycleSplitReservationCount(s) === null));
const legacyPair = LC.buildLifecycleRules(legacyDoc);
check('R1 legacy rows build exactly the U2-1 pair',
  legacyPair.map((r) => `${r.id}:${r.action.type}:${r.condition}`).join('|')
  === 'lifecycle-split-0:true-kill:age > 0.5|lifecycle-split-0-spawn:spawn:age > 0.5'
  + '|lifecycle-split-1:true-kill:|lifecycle-split-1-spawn:spawn:');
check('R1 a legacy document serializes byte-identically to its pre-#472 form',
  LC.serializeLifecycle(LC.parseLifecycle(JSON.stringify({
    birth: { condition: 'age < 0.05', action: { type: 'set-state', state: 1 } },
    daemons: [{ kind: 'age', mode: 'above', threshold: 0.9 }],
    splits: [{ condition: 'age > 0.5' }],
  }))) === '{"birth":{"condition":"age < 0.05","action":{"type":"set-state","state":1}},'
  + '"life":null,"death":null,"daemons":[{"kind":"age","mode":"above","threshold":0.9,"kill":"ordinary"}],'
  + '"splits":[{"condition":"age > 0.5"}]}');
check('R1 no reserved splits are enumerated for a legacy document',
  LC.reservedLifecycleSplits(legacyDoc).length === 0
  && LC.reservedLifecycleSplits(null).length === 0);

// --- R2: the reserved form ---
const reservedDoc = LC.parseLifecycle(JSON.stringify({
  splits: [{ condition: 'age > 0.5', count: 3 }, { condition: '', count: 1 }],
}));
check('R2 reserved rows parse with their counts',
  reservedDoc !== null && reservedDoc.splits.length === 2
  && reservedDoc.splits[0].count === 3 && reservedDoc.splits[1].count === 1
  && LC.lifecycleSplitReservationCount(reservedDoc.splits[0]) === 3);
check('R2 the count survives a serialize round-trip',
  JSON.stringify(LC.parseLifecycle(LC.serializeLifecycle(reservedDoc)).splits)
  === JSON.stringify(reservedDoc.splits));
const reservedPair = LC.buildLifecycleRules(reservedDoc);
check('R2 a reserved split builds the same pair as an unreserved one (request surface)',
  reservedPair.map((r) => `${r.id}:${r.action.type}:${r.condition}`).join('|')
  === 'lifecycle-split-0:true-kill:age > 0.5|lifecycle-split-0-spawn:spawn:age > 0.5'
  + '|lifecycle-split-1:true-kill:|lifecycle-split-1-spawn:spawn:');
check('R2 reservedLifecycleSplits enumerates the reserved rows in row order',
  JSON.stringify(LC.reservedLifecycleSplits(reservedDoc))
  === JSON.stringify([
    { index: 0, id: 'lifecycle-split-0', count: 3 },
    { index: 1, id: 'lifecycle-split-1', count: 1 },
  ]));

// --- R3: a broken count drops the row ---
for (const bad of [0, -1, 2.5, '3', Number.NaN, Number.POSITIVE_INFINITY, null, true]) {
  const doc = LC.parseLifecycle(JSON.stringify({
    splits: [{ condition: '', count: bad }, { condition: 'vel > 1', count: 2 }],
  }));
  check(`R3 count=${String(bad)} drops its row; the valid reserved row remains`,
    doc !== null && doc.splits.length === 1
    && doc.splits[0].condition === 'vel > 1' && doc.splits[0].count === 2);
}
check('R3 a document whose only split has a broken count is no definition at all',
  LC.parseLifecycle(JSON.stringify({ splits: [{ condition: '', count: 0 }] })) === null);

// --- R4: cap and merge discipline with reserved rows ---
const manyReserved = LC.parseLifecycle(JSON.stringify({
  splits: Array.from({ length: 20 }, () => ({ condition: '', count: 2 })),
}));
check('R4 the split cap holds for reserved rows',
  manyReserved !== null && manyReserved.splits.length === LC.LIFECYCLE_MAX_SPLITS
  && LC.reservedLifecycleSplits(manyReserved).length === LC.LIFECYCLE_MAX_SPLITS);
const mergedReserved = LC.resolveLiveRulesWithLifecycle({
  gpgpuParticleRulesLive: JSON.stringify([
    { id: 'mine', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } },
  ]),
  gpgpuLifecycle: JSON.stringify({ splits: [{ condition: '', count: 4 }] }),
});
check('R4 reserved split rules merge after user rules, pair intact',
  mergedReserved.length === 3 && mergedReserved[0].id === 'mine'
  && mergedReserved[1].id === 'lifecycle-split-0' && mergedReserved[2].id === 'lifecycle-split-0-spawn');
const mixedDoc = LC.buildLifecycleRules(LC.parseLifecycle(JSON.stringify({
  daemons: [{ kind: 'age', mode: 'above', threshold: 3, kill: 'true' }],
  splits: [{ condition: '', count: 2 }],
})));
check('R4 daemons and stages are unaffected by a split count',
  mixedDoc.map((r) => `${r.id}:${r.action.type}`).join(',')
  === 'lifecycle-daemon-0:true-kill,lifecycle-split-0:true-kill,lifecycle-split-0-spawn:spawn');

// --- J1: a fitting request is granted whole ---
const j1 = RES.decideSplitReservations(
  [{ id: 'lifecycle-split-0', parent: 7, count: 3 }], 10);
check('J1 a fitting request is granted with exactly N slots and births',
  j1.length === 1 && j1[0].granted === true && j1[0].slotStart === 0
  && j1[0].births === 3 && RES.splitReservationKillConfirmed(j1[0]) === true
  && RES.splitReservationTotalBirths(j1) === 3);
const j1b = RES.decideSplitReservations(
  [{ id: 'lifecycle-split-0', parent: 7, count: 1 }], 1);
check('J1 N=1 (single replacement) is granted at an exact fit',
  j1b[0].granted === true && j1b[0].births === 1 && j1b[0].slotStart === 0);

// --- J2: a request that does not fit is refused whole (form (a)) ---
const j2 = RES.decideSplitReservations(
  [{ id: 'lifecycle-split-0', parent: 7, count: 5 }], 4);
check('J2 an over-capacity request is refused: no slots, no births, kill not confirmed',
  j2[0].granted === false && j2[0].slotStart === -1 && j2[0].births === 0
  && RES.splitReservationKillConfirmed(j2[0]) === false
  && RES.splitReservationTotalBirths(j2) === 0);

// --- J3: all-or-nothing across a tick ---
const j3 = RES.decideSplitReservations([
  { id: 'lifecycle-split-0', parent: 1, count: 5 },
  { id: 'lifecycle-split-0', parent: 2, count: 3 },
  { id: 'lifecycle-split-1', parent: 3, count: 2 },
  { id: 'lifecycle-split-1', parent: 4, count: 1 },
], 4);
check('J3 decisions follow request order, all-or-nothing per request',
  j3.map((d) => (d.granted ? 'G' : 'R')).join('') === 'RGRG'
  && j3[1].slotStart === 0 && j3[3].slotStart === 3
  && RES.splitReservationTotalBirths(j3) === 4);
const ranges = j3.filter((d) => d.granted).map((d) => [d.slotStart, d.slotStart + d.births]);
check('J3 granted ranges are pairwise disjoint and inside the capacity',
  ranges.every(([a, b], i) => a >= 0 && b <= 4
    && ranges.every(([c, d], j) => i === j || b <= c || d <= a)));
check('J3 the decision is deterministic (same inputs, same decisions)',
  JSON.stringify(RES.decideSplitReservations([
    { id: 'lifecycle-split-0', parent: 1, count: 5 },
    { id: 'lifecycle-split-0', parent: 2, count: 3 },
  ], 4)) === JSON.stringify(RES.decideSplitReservations([
    { id: 'lifecycle-split-0', parent: 1, count: 5 },
    { id: 'lifecycle-split-0', parent: 2, count: 3 },
  ], 4)));

// --- J4: degenerate inputs refuse safely ---
check('J4 capacity 0 refuses everything',
  RES.decideSplitReservations([{ id: 's', parent: 0, count: 1 }], 0)
    .every((d) => !d.granted && d.births === 0));
check('J4 an invalid capacity behaves as 0',
  RES.decideSplitReservations([{ id: 's', parent: 0, count: 1 }], -3)
    .every((d) => !d.granted)
  && RES.decideSplitReservations([{ id: 's', parent: 0, count: 1 }], Number.NaN)
    .every((d) => !d.granted));
check('J4 a request whose count is not a positive integer is refused and consumes nothing',
  (() => {
    const ds = RES.decideSplitReservations([
      { id: 's', parent: 0, count: 0 },
      { id: 's', parent: 1, count: 2.5 },
      { id: 's', parent: 2, count: 2 },
    ], 2);
    return ds.map((d) => (d.granted ? 'G' : 'R')).join('') === 'RRG' && ds[2].slotStart === 0;
  })());
check('J4 an empty request list decides to an empty decision list',
  RES.decideSplitReservations([], 10).length === 0
  && RES.splitReservationTotalBirths([]) === 0);

// --- J5: end to end, document -> requests -> decisions ---
const e2eDoc = LC.parseLifecycle(JSON.stringify({
  splits: [
    { condition: 'age > 0.5', count: 2 },
    { condition: 'vel > 9' },
    { condition: '', count: 3 },
  ],
}));
const reserved = LC.reservedLifecycleSplits(e2eDoc);
check('J5 only the counted rows are reserved; the uncounted row stays unreserved',
  reserved.length === 2 && reserved[0].id === 'lifecycle-split-0'
  && reserved[1].id === 'lifecycle-split-2');
// The tick's matched parents, as the caller would gather
// them from the REP requests (rule order, then parent).
const matched = new Map([['lifecycle-split-0', [7]], ['lifecycle-split-2', [9, 10]]]);
const requests = reserved.flatMap((r) => (matched.get(r.id) ?? [])
  .map((parent) => ({ id: r.id, parent, count: r.count })));
const e2e = RES.decideSplitReservations(requests, 5);
check('J5 granted parents are replaced by exactly N; the refused parent survives',
  e2e.length === 3
  && e2e[0].granted === true && e2e[0].births === 2
  && RES.splitReservationKillConfirmed(e2e[0]) === true
  && e2e[1].granted === true && e2e[1].births === 3
  && RES.splitReservationKillConfirmed(e2e[1]) === true
  && e2e[2].granted === false && e2e[2].births === 0
  && RES.splitReservationKillConfirmed(e2e[2]) === false
  && RES.splitReservationTotalBirths(e2e) === 5);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
