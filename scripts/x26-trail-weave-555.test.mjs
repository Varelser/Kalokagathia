// #555 X-26 trail-weave dedicated test: the pure core
// (lib/stateCacheTrailWeave.ts) behaviour + the unit's
// judgment pins.
//
// Provenance: the fixtures are the reference draft's
// 13 test groups (answer-975, x26-core.spec.ts),
// carried over as product-side tests under brief
// judgment J-15 (b). Where an issue-time disposition
// (J-01..J-14) changes an expectation the draft left
// open, the check name carries the judgment number and
// the change is listed in the implementation record
// (brief §7.2). No assert was deleted or weakened: the
// draft's "stops here" outcomes become positive checks
// of the disposed behaviour.
//
// Groups: K1 plane / K2 rules (same point, endpoint
// contact, parallel, overlap, degenerate, adjacency) /
// K3 mask / K4 book (capacity, order, three-way tie,
// expiry, restart, depth independence) / K5 gate, plus
// the completion conditions C1 (depth swap keeps the
// record) and C2 (same two trajectories crossing twice
// reverse the second) at core level, the J-06 vertex
// merge, the J-07 degenerate-sandwich adjacency, the
// J-09 overflow-continues case, the runWeave restart
// discipline, and the B-12 scale case (256 particles x
// 240 frames, registered target 60 s on the unit's
// Node v24 environment).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'x26-555-entry.ts');
fs.writeFileSync(entry, `
export {
  WEAVE_EPS, WEAVE_SIDE, WEAVE_LIMIT,
  weavePlane, prepareWeaveSeg, sameWeavePoint, parallelWeaveDirections,
  classifyWeavePair, weaveMaskAt, weaveMaskedAt,
  WeaveBook, orderWeaveEvents, advanceWeave, runWeave, weaveGate,
} from ${JSON.stringify(join(CWD, 'lib/stateCacheTrailWeave.ts'))};
`);
const out = join(tmpdir(), 'x26-555-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);
const EPS = M.WEAVE_EPS;

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const eq = (name, a, b) => ok(`${name} (got ${String(a)}, want ${String(b)})`, a === b);
const rejects = () => { throw Error('unexpected diagnostic'); };

const f = M.weavePlane();
// Build a prepared segment from plane coords [x, z]; the
// world point is [x, y, z] with y defaulting to 0.
function seg(slot, from, to, seq, p, q, y = 0, y1 = y) {
  const t = M.prepareWeaveSeg(f, { slot, from, to, seq, p: [p[0], y, p[1]], q: [q[0], y1, q[1]] }, rejects);
  if (!t) throw Error('unexpected degenerate');
  return t;
}

/* ---- K1 / XZ plane ---- */
{
  for (const y of [-7, 0, 7]) {
    const p = f.uv([3, y, -2]);
    const q = f.world(p);
    eq('K1 uv x', p[0], 3); eq('K1 uv z', p[1], -2);
    eq('K1 world x', q[0], 3); eq('K1 world y', q[1], 0); eq('K1 world z', q[2], -2);
  }
  const g = M.weavePlane({ name: 'fixture YZ', reason: 'fixture only', origin: [4, 0, 0], normal: [1, 0, 0], along: [0, 1, 0] });
  for (const x of [3, 4, 5]) {
    const q = g.world(g.uv([x, 3, -2]));
    eq('K1 custom plane x', q[0], 4); eq('K1 custom u', q[1], 3); eq('K1 custom v', q[2], -2);
  }
  let threw = false;
  try { M.weavePlane({ name: '', reason: 'x', origin: [0, 0, 0], normal: [0, 1, 0], along: [1, 0, 0] }); } catch { threw = true; }
  ok('K1 unnamed plane refused (J-11b: name and reason required)', threw);
}

/* ---- K2 / same point ---- */
{
  eq('K2 same EPS/2', M.sameWeavePoint([0, 0], [EPS / 2, 0]), true);
  eq('K2 same EPS is not < EPS', M.sameWeavePoint([0, 0], [EPS, 0]), false);
  eq('K2 same 2EPS', M.sameWeavePoint([0, 0], [2 * EPS, 0]), false);
  ok('K2 diagonal is a distance, not per-component', !M.sameWeavePoint([0, 0], [0.75 * EPS, 0.75 * EPS]));
}

/* ---- K2 / endpoint contact (finite segment, never the infinite line) ---- */
{
  const a = seg(0, 0, 1, 0, [0, 0], [1, 0]);
  for (const [v, kind] of [[EPS / 2, 'touch'], [EPS, 'none'], [2 * EPS, 'none']]) {
    const b = seg(1, 1, 2, 0, [0.5, v], [0.5, 1]);
    eq(`K2 endpoint ${v}`, M.classifyWeavePair(a, b).kind, kind);
    eq(`K2 endpoint swapped ${v}`, M.classifyWeavePair(b, a).kind, kind);
  }
  eq('K2 no infinite-line contact', M.classifyWeavePair(a, seg(2, 1, 2, 0, [2, 0], [2, 1])).kind, 'none');
  const t = seg(1, 1, 2, 0, [0.5, 0], [0.5, 1]);
  const h = M.classifyWeavePair(a, t);
  eq('K2 T touch', h.kind, 'touch');
  eq('K2 T center on a', h.centers[0][0], 0.5);
  eq('K2 T center on b', h.centers[0][1], 0);
}

/* ---- K2 / parallel (J-01b unit directions, J-13b per-target rules) ---- */
{
  const dir = (sin) => [Math.sqrt(1 - sin * sin), sin];
  for (const [s, par] of [[EPS / 2, true], [EPS, false], [2 * EPS, false]]) {
    eq(`K2 unit-cross boundary sin=${s}`, M.parallelWeaveDirections([1, 0], dir(s)), par);
    eq(`K2 unit-cross sign`, M.parallelWeaveDirections([1, 0], dir(-s)), par);
  }
  // The draft's undecided fixture, decided by J-01 (b):
  // length-dependent raw cross said "needs-direction";
  // the unit rule decides "not parallel".
  const a = seg(0, 0, 1, 0, [0, 0], [1, 0]);
  const b = seg(1, 1, 2, 0, [2, 0], [2.5, 0.75 * EPS]);
  const h = M.classifyWeavePair(a, b);
  ok('K2 J-01b decides the short-segment fixture', h.kind === 'none' && h.parallel === false);
  // A real crossing of short segments the raw rule
  // missed (draft J-01 run): caught by the unit rule.
  const c = seg(0, 0, 1, 0, [0, 0], [0.0009, 0]);
  const d = seg(1, 1, 2, 0, [0.0002, -0.00004], [0.0007, 0.00004]);
  eq('K2 J-01b short crossing found', M.classifyWeavePair(c, d).kind, 'cross');
  // Right-angle short segments cross under either rule.
  const e = seg(0, 0, 1, 0, [-0.0005, 0], [0.0005, 0]);
  const g = seg(1, 1, 2, 0, [0, -0.0005], [0, 0.0005]);
  const hg = M.classifyWeavePair(e, g);
  ok('K2 short right-angle cross', hg.kind === 'cross' && hg.at[0] === 0.5 && hg.at[1] === 0.5);
}

/* ---- K2 / overlap (J-05c: positive-length overlap is not recorded) ---- */
{
  const a = seg(0, 0, 1, 0, [-1, 0], [0, 0]);
  const b = seg(1, 1, 2, 0, [1, 0], [-0.5, 0]);
  eq('K2 overlap kind', M.classifyWeavePair(a, b).kind, 'overlap');
  const book = new M.WeaveBook(rejects);
  const r = M.advanceWeave(book, [a], [b]);
  ok('K2 J-05c overlap passes over, increment completes', r.kind === 'complete' && book.entries().length === 0);
  for (const [gap, kind] of [[0, 'touch'], [EPS / 2, 'touch'], [EPS, 'none'], [2 * EPS, 'none']]) {
    eq(`K2 collinear gap ${gap}`, M.classifyWeavePair(a, seg(1, 1, 2, 0, [gap, 0], [1, 0])).kind, kind);
  }
  eq('K2 parallel offset is none', M.classifyWeavePair(a, seg(1, 1, 2, 0, [-1, 2 * EPS], [0, 2 * EPS])).kind, 'none');
  // Near-parallel band within the tolerance: no record
  // is fabricated (the draft stopped here as
  // "unresolvedBand"; J-05c records endpoint touches
  // only, and this pair's projections overlap).
  const book2 = new M.WeaveBook(rejects);
  M.advanceWeave(book2, [a], [seg(1, 1, 2, 0, [-1, EPS / 2], [0, EPS / 2])]);
  eq('K2 near band fabricates no record', book2.entries().length, 0);
}

/* ---- K2 / degenerate (projected length, strict <) ---- */
{
  for (const [v, omit] of [[0, true], [EPS / 2, true], [EPS, false], [2 * EPS, false]]) {
    const d = [];
    const s = M.prepareWeaveSeg(f, { slot: 4, from: 3, to: 5, seq: 0, p: [0, -10, 0], q: [v, 10, 0] }, (x) => d.push(x));
    eq(`K2 degenerate ${v} omitted`, s === undefined, omit);
    eq(`K2 degenerate ${v} report count`, d.length, omit ? 1 : 0);
    if (omit) {
      const x = d[0];
      ok('K2 degenerate identity', x.kind === 'degenerate' && x.slot === 4 && x.from === 3 && x.to === 5);
    }
  }
}

/* ---- K2 / adjacency and self-crossing (J-07a sequence adjacency) ---- */
{
  const a = seg(0, 0, 2, 0, [-1, 0], [1, 0]);
  eq('K2 same segment excluded', M.classifyWeavePair(a, a).kind, 'excluded');
  const b = seg(0, 2, 4, 1, [1, 0], [0, 1]);
  eq('K2 next adjacent', M.classifyWeavePair(a, b).kind, 'excluded');
  eq('K2 previous adjacent', M.classifyWeavePair(b, a).kind, 'excluded');
  const c = seg(0, 4, 6, 2, [0, 1], [0, -1]);
  eq('K2 self crossing in scope', M.classifyWeavePair(a, c).kind, 'cross');
  eq('K2 non-adjacent shared position', M.classifyWeavePair(a, seg(0, 8, 9, 4, [1, 0], [1, 1])).kind, 'touch');
  eq('K2 other trail touch', M.classifyWeavePair(a, seg(1, 2, 4, 0, [1, 0], [1, 1])).kind, 'touch');
  const bk = new M.WeaveBook(rejects);
  ok('K2 self accepted', M.advanceWeave(bk, [a], [c]).kind === 'complete');
  eq('K2 self counts once (J-08a)', bk.count(0), 1);
}
{
  // J-07 (a): a Y-only middle frame makes the middle
  // segment degenerate on the plane; the segments
  // before and after it are still neighbours, so the
  // shared vertex is not a fabricated touch.
  const diags = [];
  const r = M.runWeave(f, [
    { slot: 0, from: 0, to: 1, seq: 0, p: [0, 0, 0], q: [1, 0, 1] },
    { slot: 0, from: 1, to: 2, seq: 1, p: [1, 0, 1], q: [1, 9, 1] },
    { slot: 0, from: 2, to: 3, seq: 2, p: [1, 9, 1], q: [2, 9, 0] },
  ], (d) => diags.push(d));
  eq('K2 J-07a degenerate reported', diags.filter((d) => d.kind === 'degenerate').length, 1);
  eq('K2 J-07a no fabricated touch at own vertex', r.book.entries().length, 0);
}

/* ---- K3 / mask (J-02a plane length, J-03a clip, J-14 closed interval) ---- */
{
  const a = seg(0, 0, 1, 0, [-8, 0], [8, 0]);
  const b = seg(1, 1, 2, 0, [0, -5], [0, 5]);
  const r = M.weaveMaskAt(a, b, 0.5);
  eq('K3 side coefficient', M.WEAVE_SIDE, 0.05);
  eq('K3 half is 5% of shorter per side', r.half, 0.5);
  eq('K3 lo', r.lo, 15 / 32);
  eq('K3 hi', r.hi, 17 / 32);
  eq('K3 outside below', M.weaveMaskedAt(r, a, 14 / 32), false);
  eq('K3 J-14 boundary point hidden (lo)', M.weaveMaskedAt(r, a, 15 / 32), true);
  eq('K3 inside', M.weaveMaskedAt(r, a, 0.5), true);
  eq('K3 J-14 boundary point hidden (hi)', M.weaveMaskedAt(r, a, 17 / 32), true);
  eq('K3 outside above', M.weaveMaskedAt(r, a, 18 / 32), false);
  eq('K3 upper never masked', M.weaveMaskedAt(r, b, 0.5), false);
  const z = M.weaveMaskAt(b, a, 0.5);
  eq('K3 shorter is lower either way', z.half, 0.5);
  const e = M.weaveMaskAt(a, a, 0.5);
  eq('K3 equal lengths', e.half, 0.05 * 16);
  for (const t of [1 / 32, 0.5, 31 / 32]) eq(`K3 fits at ${t}`, M.weaveMaskAt(a, b, t).hi <= 1 && M.weaveMaskAt(a, b, t).lo >= 0, true);
  for (const t of [0, 1 / 64, 63 / 64, 1]) {
    const m = M.weaveMaskAt(a, b, t);
    ok(`K3 J-03a clipped at the segment end (${t})`, m.lo >= 0 && m.hi <= 1 && (t === 0 ? m.lo === 0 : t === 1 ? m.hi === 1 : true));
  }
  // J-02 (a): a tilted segment's 3D length does not
  // widen the mask; the plane length rules.
  const tilted = seg(1, 1, 2, 0, [0, -5], [0, 5], 0, 12);
  eq('K3 J-02a projected length rules', M.weaveMaskAt(a, tilted, 0.5).half, 0.5);
}

/* ---- K4 / capacity (J-08a both sides, J-09b skip and continue) ---- */
{
  eq('K4 registered capacity', M.WEAVE_LIMIT, 4096);
  const d = [];
  const k = new M.WeaveBook((x) => d.push(x));
  const a = seg(0, 0, 1, 0, [-1, 0], [1, 0]);
  const ev = (i, slot = 1) => ({ old: a, fresh: seg(slot, i + 2, i + 3, 0, [0, -1], [0, 1]), at: [0.5, 0.5] });
  for (let i = 0; i < 4095; i++) eq(`K4 below capacity ${i}`, k.put(ev(i)).kind, 'added');
  eq('K4 below count', k.count(0), 4095);
  eq('K4 at limit', k.put(ev(4095)).kind, 'added');
  eq('K4 counted on both trails (J-08a)', k.count(1), 4096);
  eq('K4 no premature notice', d.length, 0);
  eq('K4 same event is not overflow', k.put(ev(4095)).kind, 'existing');
  const skipped = k.put(ev(4096, 2));
  eq('K4 J-09b excess event skipped', skipped.kind, 'skipped-overflow');
  eq('K4 retained count', k.count(0), 4096);
  eq('K4 other side untouched', k.count(2), 0);
  eq('K4 no eviction or ghost row', k.entries().length, 4096);
  ok('K4 explicit report', d.length === 1 && d[0].kind === 'overflow' && d[0].slot === 0 && d[0].stored === 4096 && d[0].requested === 4097);
  eq('K4 recorded overflow count', k.reportedOverflows(0), 1);
  eq('K4 only the saturated trail reported', k.reportedOverflows(2), 0);
  k.expire(ev(0).fresh);
  eq('K4 capacity released by expiry', k.count(0), 4095);
  const retried = k.put(ev(4096, 2));
  ok('K4 skipped addition never flipped parity', retried.kind === 'added' && retried.entry.upper.slot === 2);
}
{
  // J-09 (b) at advance level: a saturated trail's
  // crossing is skipped, an unrelated later crossing in
  // the same increment is still recorded.
  const d = [];
  const k = new M.WeaveBook((x) => d.push(x));
  const a = seg(0, 0, 1, 0, [-1, 0], [1, 0]);
  for (let i = 0; i < 4096; i++) k.put({ old: a, fresh: seg(1, i + 2, i + 3, 0, [0, -1], [0, 1]), at: [0.5, 0.5] });
  const late = seg(2, 5000, 5001, 0, [0.25, -1], [0.25, 1]);
  const other = seg(3, 4999, 5000, 0, [-1, 0.25], [1, 0.25]);
  const r = M.advanceWeave(k, [a, other], [late]);
  ok('K4 J-09b increment completes', r.kind === 'complete');
  eq('K4 J-09b one skip counted', r.skippedOverflow, 1);
  ok('K4 J-09b unrelated crossing recorded', k.entries().some((e) => e.old.slot === 3 && e.fresh.slot === 2));
}

/* ---- K4 / order (judgments 4 and 7, J-04c tie-break) ---- */
{
  const a = seg(0, 0, 1, 0, [-1, 0], [1, 0]);
  const b = seg(2, 1, 2, 0, [0, -1], [0, 1]);
  const c = seg(1, 1, 2, 0, [0.5, -1], [0.5, 1]);
  const e1 = { old: a, fresh: b, at: [0.5, 0.5] };
  const e2 = { old: a, fresh: c, at: [0.75, 0.5] };
  const o = M.orderWeaveEvents([e1, e2]);
  ok('K4 simultaneous by slot, not input order', o[0] === e2);
  // The draft's undecided tie, decided by J-04 (c):
  // along the fresh segment from its start first.
  const other = seg(3, 0, 1, 0, [-1, 0.5], [1, 0.5]);
  const t1 = { old: a, fresh: b, at: [0.5, 0.5] };
  const t2 = { old: other, fresh: b, at: [0.5, 0.75] };
  const o2 = M.orderWeaveEvents([t2, t1]);
  ok('K4 J-04c along the fresh segment first', o2[0] === t1 && o2[1] === t2);
  const k = new M.WeaveBook(rejects);
  const r = M.advanceWeave(k, [a], [b, c]);
  ok('K4 increment complete', r.kind === 'complete');
  eq('K4 first by slot is upper', k.entries()[0].upper.slot, 1);
  eq('K4 each fresh slot starts upper', k.entries()[1].upper.slot, 2);
}

/* ---- K4 / three-way tie, expiry, restart, depth (C1, C3, C4 cores) ---- */
{
  const a = seg(0, 0, 1, 0, [-3, 0], [3, 0], 10);
  const b = seg(1, 1, 2, 0, [0, -3], [0, 3], -10);
  const c = seg(2, 2, 3, 0, [-1, 2], [1, 2], 20);
  const z = seg(2, 3, 4, 1, [1, 2], [1, -1], 20);
  const k = new M.WeaveBook(rejects);
  ok('K4 B over A', M.advanceWeave(k, [a], [b]).kind === 'complete');
  ok('K4 C over B', M.advanceWeave(k, [a, b], [c]).kind === 'complete');
  ok('K4 A over C', M.advanceWeave(k, [a, b, c], [z]).kind === 'complete');
  const old = k.entries();
  eq('K4 upper B', old[0].upper.slot, 1);
  eq('K4 upper C', old[1].upper.slot, 2);
  eq('K4 upper A', old[2].upper.slot, 0);
  eq('K4 mask on lower only', old[2].mask.lower.slot, 2);
  k.expire(c);
  eq('K4 C4 expiry drops its records', k.entries().length, 2);
  ok('K4 C4 no renumber', k.entries()[1] === old[2]);
  const dd = seg(2, 4, 5, 2, [1, -1], [2, 1]);
  ok('K4 after expiry', M.advanceWeave(k, [a], [dd]).kind === 'complete');
  eq('K4 J-10a alternation not rebuilt from survivors', k.entries()[2].upper.slot, 2);
  k.restart(2);
  eq('K4 restart drops the trail records', k.entries().length, 1);
  ok('K4 new life', M.advanceWeave(k, [a], [dd]).kind === 'complete');
  eq('K4 starts upper again', k.entries()[1].upper.slot, 2);
  // C1 core: swapping the depths changes nothing.
  const ga = M.classifyWeavePair(a, b);
  const gb = M.classifyWeavePair(
    seg(0, 0, 1, 0, [-3, 0], [3, 0], -10),
    seg(1, 1, 2, 0, [0, -3], [0, 3], 10),
  );
  ok('K4 C1 depth swap keeps the crossing', ga.kind === 'cross' && gb.kind === 'cross' && ga.at[0] === gb.at[0] && ga.at[1] === gb.at[1]);
}

/* ---- C2 core: the same two trajectories cross twice ---- */
{
  const a1 = seg(0, 0, 1, 0, [-3, 0], [3, 0]);
  const b1 = seg(1, 1, 2, 0, [0, -3], [0, 3]);
  const b2 = seg(1, 2, 3, 1, [2, 3], [2, -3]);
  const k = new M.WeaveBook(rejects);
  M.advanceWeave(k, [], [a1]);
  M.advanceWeave(k, [a1], [b1]);
  eq('C2 first crossing: fresh side upper', k.entries()[0].upper.slot, 1);
  M.advanceWeave(k, [a1, b1], [b2]);
  const e2 = k.entries().find((e) => e.fresh === b2);
  ok('C2 second crossing recorded', !!e2);
  eq('C2 second crossing reverses: old side upper', e2.upper.slot, 0);
  eq('C2 mask moved to the fresh (lower) segment', e2.mask.lower.slot, 1);
}

/* ---- J-06a vertex merge, both orientations ---- */
{
  // Fresh side's vertex lies on the old segment.
  const o = seg(0, 0, 1, 0, [-3, 0], [3, 0]);
  const f1 = seg(1, 1, 2, 0, [0, -2], [0, 0]);
  const f2 = seg(1, 2, 3, 1, [0, 0], [0, 2]);
  const k = new M.WeaveBook(rejects);
  M.advanceWeave(k, [o], [f1]);
  eq('J-06 first touch recorded', k.entries().length, 1);
  const r2 = M.advanceWeave(k, [o, f1], [f2]);
  ok('J-06 vertex continuation merged', r2.kind === 'complete' && k.entries().length === 1 && k.count(1) === 1);
  // Old side's vertex lies on the fresh segment.
  const o1 = seg(0, 0, 2, 0, [-2, 0], [0, 0]);
  const o2 = seg(0, 2, 4, 1, [0, 0], [2, 0]);
  const fv = seg(1, 4, 5, 0, [0, -2], [0, 2]);
  const k2 = new M.WeaveBook(rejects);
  M.advanceWeave(k2, [o1, o2], [fv]);
  eq('J-06 old-vertex touch merged to one', k2.entries().length, 1);
  // Cross-role: the same vertex touch met in two
  // increments with the shared segment's role flipped
  // (processing order interleaved the trajectories).
  const a0 = seg(0, 0, 1, 0, [-3, 0], [0, 0]);
  const b0 = seg(1, 0, 1, 0, [0, -3], [0, 3]);
  const a1 = seg(0, 1, 2, 1, [0, 0], [3, 0]);
  const b1 = seg(1, 1, 2, 1, [0, 3], [2, -3]);
  const k3 = new M.WeaveBook(rejects);
  M.advanceWeave(k3, [], [a0]);
  M.advanceWeave(k3, [a0], [b0]);
  eq('J-06 cross-role first touch', k3.entries().length, 1);
  const rm = M.advanceWeave(k3, [a0, b0], [a1]);
  ok('J-06 cross-role vertex touch merged', rm.kind === 'complete' && k3.entries().length === 1);
  M.advanceWeave(k3, [a0, b0, a1], [b1]);
  eq('J-06 cross-role then a real crossing', k3.entries().length, 2);
  eq('J-06 cross-role second record upper is the old side', k3.entries()[1].upper.slot, 0);
}

/* ---- runWeave: restart discipline across runs ---- */
{
  const diags = [];
  const r = M.runWeave(f, [
    { slot: 0, from: 0, to: 1, seq: 0, p: [0, 0, 0], q: [2, 0, 0] },
    { slot: 0, from: 2, to: 3, seq: 0, runStart: true, p: [1, 0, -1], q: [1, 0, 1] },
    { slot: 1, from: 3, to: 4, seq: 0, p: [0, 0, 0.5], q: [2, 0, 0.5] },
  ], (d) => diags.push(d));
  // The new life never crosses its own previous life;
  // its crossing with the other trail is recorded.
  eq('runWeave restart: one record', r.book.entries().length, 1);
  eq('runWeave restart: record is with the other trail', r.book.entries()[0].fresh.slot, 1);
}

/* ---- K5 / gate ---- */
{
  let n = 0;
  const src = Object.freeze({ slot: 0, from: 0, to: 1, seq: 0, p: Object.freeze([0, 2, 0]), q: Object.freeze([2, 2, 0]) });
  const read = () => { n++; return M.prepareWeaveSeg(f, src, rejects); };
  eq('K5 default off', M.weaveGate(false, 'webgl', read).kind, 'off');
  eq('K5 webgpu unsupported, no fallback', M.weaveGate(true, 'webgpu', read).kind, 'unsupported-webgpu');
  eq('K5 no reads while off or unsupported', n, 0);
  eq('K5 on reads', M.weaveGate(true, 'webgl', read).kind, 'on');
  eq('K5 exactly one read', n, 1);
  eq('K5 source untouched (read-only)', src.p[1], 2);
}

/* ---- B-12 scale case: 256 particles x 240 frames, all frames read (J-12b) ---- */
{
  // Deterministic LCG walks on a 400x400 plane area.
  let state = 0x55526;
  const rnd = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const sources = [];
  const SLOTS = 256, FRAMES = 240;
  for (let s = 0; s < SLOTS; s++) {
    let x = rnd() * 400, z = rnd() * 400;
    for (let fr = 0; fr < FRAMES - 1; fr++) {
      const nx = x + (rnd() - 0.5) * 4;
      const nz = z + (rnd() - 0.5) * 4;
      sources.push({ slot: s, from: fr, to: fr + 1, seq: fr, p: [x, 0, z], q: [nx, 0, nz] });
      x = nx; z = nz;
    }
  }
  eq('B-12 segment count', sources.length, SLOTS * (FRAMES - 1));
  const t0 = Date.now();
  const r = M.runWeave(f, sources, () => {});
  const ms = Date.now() - t0;
  ok(`B-12 full read completes within the registered 60 s target (took ${ms} ms)`, ms < 60000);
  ok('B-12 crossings recorded', r.book.entries().length > 0);
  const r2 = M.runWeave(f, sources, () => {});
  eq('B-12 deterministic recount', r2.book.entries().length, r.book.entries().length);
  console.log(`B-12 scale: ${ms} ms, entries=${r.book.entries().length}, skippedOverflow=${r.skippedOverflow}`);
}

/* ================= product level =================
 * The cache-level build and the series builder, on
 * synthetic held caches: completion conditions C1
 * (depth swap), C2 (twice-crossing pair), C3 (three-way
 * tie in the exported tubes), C4 (a vanished segment
 * leaves no record), C5 (default off = byte-identical
 * documents), C6 (the held cache is never written),
 * plus the gate outcomes and the rebirth line cut. */
const entry2 = join(tmpdir(), 'x26-555-entry2.ts');
fs.writeFileSync(entry2, `
export {
  buildStateCacheTrailGeometrySeries,
  buildTubeFromTrajectory,
} from ${JSON.stringify(join(CWD, 'lib/stateCacheTrailGeometry.ts'))};
export {
  buildStateCacheTrailWeave,
} from ${JSON.stringify(join(CWD, 'lib/stateCacheTrailWeaveBuild.ts'))};
export {
  STATE_CACHE_FORMAT, STATE_CACHE_VERSION,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuStateCache.ts'))};
`);
const out2 = join(tmpdir(), 'x26-555-bundle2.mjs');
esbuild.buildSync({ entryPoints: [entry2], bundle: true, format: 'esm', platform: 'node', outfile: out2, logLevel: 'silent' });
const G = await import(out2);

const PARAMS = { radius: 0.5, radialSegments: 8, maxParticles: 256, maxFrames: 240 };

function makeCache(trajectories, ages) {
  const count = trajectories.length;
  const frameCount = trajectories[0].length;
  const positions = [];
  for (let fr = 0; fr < frameCount; fr++) {
    const arr = new Float32Array(count * 3);
    trajectories.forEach((traj, p) => arr.set(traj[fr], p * 3));
    positions.push(arr);
  }
  const attrFrames = [];
  if (ages) {
    const col = [];
    for (let fr = 0; fr < frameCount; fr++) {
      const arr = new Float32Array(count);
      ages.forEach((per, p) => { arr[p] = per[fr]; });
      col.push(arr);
    }
    attrFrames.push(col);
  }
  return {
    manifest: {
      format: G.STATE_CACHE_FORMAT, version: G.STATE_CACHE_VERSION,
      fps: 60, count, texSize: 16, frameCount, startFrame: 0,
      loop: false, interpolation: 'linear',
      coordinates: { up: 'y', unit: 'world' },
      attributes: ages ? ['age'] : [], liquidQ: null, frameHashes: [],
    },
    positions,
    velocities: positions.map((a) => new Float32Array(a.length)),
    attrFrames,
    liquidQ: null,
  };
}
const hashCache = (cache) => {
  let h = 0;
  const mix = (arr) => { for (const v of arr) h = (h * 31 + (v * 1e6 | 0)) | 0; };
  cache.positions.forEach(mix);
  cache.velocities.forEach(mix);
  cache.attrFrames.flat().forEach(mix);
  return h;
};
const weaveOn = (cache, extra = {}) =>
  G.buildStateCacheTrailWeave(cache, PARAMS, { enabled: true, backend: 'webgl', ...extra });

/* ---- gate outcomes at product level ---- */
{
  const cache = makeCache([[[-3, 0, 0], [3, 0, 0]], [[0, 0, -3], [0, 0, 3]]]);
  eq('P gate off', G.buildStateCacheTrailWeave(cache, PARAMS, { enabled: false, backend: 'webgl' }).kind, 'off');
  eq('P gate webgpu', G.buildStateCacheTrailWeave(cache, PARAMS, { enabled: true, backend: 'webgpu' }).kind, 'unsupported-webgpu');
}

/* ---- C5 / C6: off is byte-identical, input untouched ---- */
{
  const cache = makeCache([
    [[-3, 10, 0], [-1, 10, 0], [3, 10, 0]],
    [[0, -10, -3], [0, -10, 1], [0, -10, 3]],
    [[-1, 20, 2], [1, 20, 2], [1, 20, -1]],
  ]);
  const before = hashCache(cache);
  const plain = G.buildStateCacheTrailGeometrySeries(cache, PARAMS, 'obj');
  ok('P C5 plain series ok', plain.ok);
  const w = weaveOn(cache);
  ok('P woven build on', w.kind === 'on');
  const woven = G.buildStateCacheTrailGeometrySeries(cache, PARAMS, 'obj', { masksByParticle: w.masksByParticle, stats: w.stats });
  ok('P woven series ok', woven.ok);
  const off = G.buildStateCacheTrailGeometrySeries(cache, PARAMS, 'obj');
  ok('P C5 off documents byte-identical', plain.files.every((file, i) => file.contents === off.files[i].contents));
  eq('P C6 held cache untouched', hashCache(cache), before);
  ok('P woven documents differ where masked', woven.files.some((file, i) => file.contents !== plain.files[i].contents));
}

/* ---- C3: three-way tie in the exported tubes ---- */
{
  const cache = makeCache([
    [[-3, 10, 0], [-1, 10, 0], [3, 10, 0]],
    [[0, -10, -3], [0, -10, 1], [0, -10, 3]],
    [[-1, 20, 2], [1, 20, 2], [1, 20, -1]],
  ]);
  const w = weaveOn(cache);
  ok('P C3 build on', w.kind === 'on');
  eq('P C3 three crossings', w.stats.crossings, 3);
  eq('P C3 one masked segment per particle', w.stats.maskedSegments, 3);
  for (let p = 0; p < 3; p++) eq(`P C3 particle ${p} masked once`, w.masksByParticle.get(p)?.size, 1);
  const plain = G.buildStateCacheTrailGeometrySeries(cache, PARAMS, 'obj');
  const woven = G.buildStateCacheTrailGeometrySeries(cache, PARAMS, 'obj', { masksByParticle: w.masksByParticle, stats: w.stats });
  for (let p = 0; p < 3; p++) {
    // Subdivision at the mask ends adds cut rings and
    // splits the strip; the hiding itself is pinned by
    // the tube-level axial test below.
    ok(`P C3 particle ${p} tube gains cut rings`, woven.files[p].vertices > plain.files[p].vertices);
    ok(`P C3 particle ${p} tube strip is split`, woven.files[p].faces > plain.files[p].faces);
  }
  eq('P C3 weave stats carried into the result', woven.weave?.crossings, 3);
}

/* ---- tube level: the masked interval emits no faces ---- */
{
  const pts = new Float32Array([-3, 0, 0, 3, 0, 0]);
  const plain = G.buildTubeFromTrajectory(pts, 2, 0.5, 8);
  const masks = new Map([['0:0', [{ lo: 0.4, hi: 0.6 }]]]);
  const woven = G.buildTubeFromTrajectory(pts, 2, 0.5, 8, masks);
  const axial = (mesh) => {
    let sum = 0;
    for (let f = 0; f < mesh.faces.length; f += 3) {
      const xs = [0, 1, 2].map((k) => mesh.vertices[mesh.faces[f + k] * 3]);
      sum += Math.max(...xs) - Math.min(...xs);
    }
    return sum;
  };
  eq('P tube plain axial coverage', axial(plain.mesh), 96);
  ok('P tube woven axial coverage drops by the masked span', Math.abs(axial(woven.mesh) - 76.8) < 1e-6);
  let inside = 0;
  for (let f = 0; f < woven.mesh.faces.length; f += 3) {
    const xs = [0, 1, 2].map((k) => woven.mesh.vertices[woven.mesh.faces[f + k] * 3]);
    const mn = Math.min(...xs), mx = Math.max(...xs);
    if (mn >= -0.6 - 1e-9 && mx <= 0.6 + 1e-9 && mx - mn > 1e-9) inside++;
  }
  eq('P tube no face inside the masked interval', inside, 0);
}

/* ---- C1: depth swap keeps the records ---- */
{
  const a = makeCache([
    [[-3, 10, 0], [-1, 10, 0], [3, 10, 0]],
    [[0, -10, -3], [0, -10, 1], [0, -10, 3]],
    [[-1, 20, 2], [1, 20, 2], [1, 20, -1]],
  ]);
  const b = makeCache([
    [[-3, -10, 0], [-1, -10, 0], [3, -10, 0]],
    [[0, 10, -3], [0, 10, 1], [0, 10, 3]],
    [[-1, -20, 2], [1, -20, 2], [1, -20, -1]],
  ]);
  const dump = (w) => JSON.stringify([...w.masksByParticle.entries()].map(([p, m]) =>
    [p, [...m.entries()].sort()]));
  const wa = weaveOn(a);
  const wb = weaveOn(b);
  eq('P C1 crossings survive the depth swap', wb.stats.crossings, wa.stats.crossings);
  eq('P C1 masks identical under the depth swap', dump(wb), dump(wa));
}

/* ---- C2 + J-06 at product level: one pair, two crossings ---- */
{
  const cache = makeCache([
    [[-3, 0, 0], [0, 0, 0], [3, 0, 0]],
    [[0, 0, -3], [0, 0, 3], [2, 0, -3]],
  ]);
  const w = weaveOn(cache);
  ok('P C2 build on', w.kind === 'on');
  eq('P C2 two records (vertex touch merged)', w.stats.crossings, 2);
  ok('P C2 second crossing masks the fresh side seg 1', (w.masksByParticle.get(1)?.get('0:1')?.length ?? 0) >= 1);
  ok('P C2 first record masks particle 0 seg 0', (w.masksByParticle.get(0)?.get('0:0')?.length ?? 0) >= 1);
}

/* ---- C4: a vanished segment leaves no record ---- */
{
  const before = weaveOn(makeCache([
    [[-3, 0, 0], [0, 0, 0], [3, 0, 0]],
    [[0, 0, -3], [0, 0, 3], [2, 0, -3]],
  ]));
  const after = weaveOn(makeCache([
    [[-3, 0, 0], [0, 0, 0], [3, 0, 0]],
    [[0, 0, -3], [0, 0, 3], [2, 0, 3]],
  ]));
  eq('P C4 crossings before', before.stats.crossings, 2);
  eq('P C4 crossings after the segment moved away', after.stats.crossings, 1);
  ok('P C4 no mask remains on the vanished segment', !after.masksByParticle.get(1)?.has('0:1'));
}

/* ---- rebirth: the age rollback cuts the line ---- */
{
  const positions = [
    [[-3, 0, 0], [3, 0, 0], [-3, 0, 0], [3, 0, 0]],
    [[0, 0, -3], [0, 0, 3], [0, 0, -3], [0, 0, 3]],
  ];
  const withAge = weaveOn(makeCache(positions, [[0, 0.1, 0, 0.1], [0, 0.1, 0.2, 0.3]]));
  const noAge = weaveOn(makeCache(positions));
  ok('P rebirth builds on', withAge.kind === 'on' && noAge.kind === 'on');
  // Without the age column all nine segment pairs cross
  // at the shared centre point. With the rollback at
  // frame 2, particle 0's span segment is cut and its
  // records restart with the new life: only the new
  // life's three crossings remain.
  eq('P rebirth crossings without the age column', noAge.stats.crossings, 9);
  eq('P rebirth crossings with the rollback cut', withAge.stats.crossings, 3);
  ok('P rebirth new life takes part again', (withAge.masksByParticle.get(0)?.size ?? 0) + (withAge.masksByParticle.get(1)?.size ?? 0) > 0);
}

console.log(`x26-trail-weave-555: ${pass} PASS, ${fail} FAIL`);
if (fail > 0) process.exit(1);
