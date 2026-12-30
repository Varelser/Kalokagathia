/**
 * Trail crossing weave (X-26, T-15): read particle
 * trajectories from the held state cache, decide an
 * alternating over / under at every crossing between
 * trajectories, and mask the LOWER segment only in the
 * neighbourhood of each crossing point. Added to the
 * existing state-cache shaping family as one small,
 * default-off operator (determination-x26-20261226,
 * judgment 3 / 14). Not a solver, not a new trail
 * display, and read-only with respect to the cache: the
 * particle positions, velocities and the history data
 * format are never written back (judgment 14).
 *
 * This module is the pure core: plane projection,
 * segment classification, the crossing book (records,
 * capacity, lifetime) and the incremental advance. The
 * reading side (lib/stateCacheTrailGeometry.ts) supplies
 * already-cut segment samples; this core introduces no
 * generation counter and no new auxiliary distance value
 * (determination judgment 6, and the reference draft's
 * note 3).
 *
 * Provenance and dispositions: ported under brief
 * judgment J-15 (b) from the isolated reference draft
 * (answer-975, x26-core.ts), after two independent
 * 13/13 PASS runs of its draft tests. The issue-time
 * dispositions of brief-x26-20261228 are applied over
 * the draft wherever the draft left a point open:
 *   J-01 (b) parallel is judged on unit directions.
 *   J-02 (a) the mask width is measured on the plane.
 *   J-03 (a) a mask that overruns the segment end is
 *            clipped at that end.
 *   J-04 (c) event order: along the fresh segment from
 *            its start, then the other side's slot,
 *            then the smaller frame.
 *   J-05 (c) endpoint touches are recorded; overlaps
 *            with positive length are NOT recorded.
 *   J-06 (a) contacts at the same point are merged into
 *            one record (including the vertex case,
 *            where the two segments sharing a vertex
 *            both touch the other segment).
 *   J-07 (a) segments separated only by a degenerate
 *            segment still count as adjacent (the kept
 *            sequence index decides, not frame numbers).
 *   J-08 (a) a crossing counts once for EACH of the two
 *            trajectories involved (once for a
 *            self-crossing).
 *   J-09 (b) on overflow only the excess crossing is
 *            skipped, reported, and processing
 *            continues; the alternation counts recorded
 *            crossings only.
 *   J-10 (a) records are kept and only the increment is
 *            added; the book is never rebuilt from the
 *            surviving segments alone.
 *   J-11 (b) a named, reasoned non-default plane may be
 *            specified; the default is the registered
 *            world XZ plane at height 0.
 *   J-12 (b) the reading side reads all held frames
 *            (its own concern; this core imposes no
 *            frame or particle cap of its own).
 *   J-13 (b) the 1e-6 rules are stated per target:
 *            parallel uses the unit-direction cross
 *            product, distance and length rules use
 *            lengths. Every comparison is strict (<).
 *   J-14     mask boundary points are hidden (the mask
 *            interval is closed) and the mask edge is
 *            sharp (no feathering anywhere).
 *
 * Registered values (disposition-x24-points-and-
 * x25-x26-20261228 §3): default plane = world XZ,
 * height 0; mask half-width = 5% of the shorter of the
 * two crossing segments, per side; capacity = 4,096
 * records per trajectory, overflow is reported, never
 * silently decimated; tolerance base = the existing
 * 1e-6.
 */

export type V2 = readonly [number, number];
export type V3 = readonly [number, number, number];

/** Registered tolerance base (1e-6, strict comparisons). */
export const WEAVE_EPS = 1e-6;
/** Registered mask half-width ratio (5% per side). */
export const WEAVE_SIDE = 0.05;
/** Registered per-trajectory record capacity. */
export const WEAVE_LIMIT = 4096;

const sub = (p: V2, q: V2): V2 => [p[0] - q[0], p[1] - q[1]];
const dot = (p: V2, q: V2): number => p[0] * q[0] + p[1] * q[1];
const finite = (x: number): number => {
  if (!Number.isFinite(x)) throw Error('unrepresentable arithmetic');
  return x;
};
const det = (p: V2, q: V2): number => finite(p[0] * q[1] - p[1] * q[0]);
const norm = (p: V2): number => Math.hypot(p[0], p[1]);
const dist = (p: V2, q: V2): number => norm(sub(p, q));
const bound = (v: number): number => Math.max(0, Math.min(1, v));
const mix = (a: V2, b: V2, t: number): V2 => (t === 0 ? a : t === 1 ? b
  : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function unit3(a: V3): V3 {
  const n = Math.hypot(a[0], a[1], a[2]);
  if (!(n > 0) || !Number.isFinite(n)) throw Error('unusable plane frame');
  return [a[0] / n, a[1] / n, a[2] / n];
}

/* ---------------- K1: the production plane ---------------- */

export interface PlaneSpec {
  name: string;
  reason: string;
  origin: V3;
  normal: V3;
  along: V3;
}

export interface Plane {
  name: string;
  reason: string;
  /** Project a world point onto the plane (2D coordinates). */
  uv: (p: V3) => V2;
  /** Lift a plane point back to the world (on the plane). */
  world: (p: V2) => V3;
}

/**
 * Build a production plane. The default is the
 * registered plane (world XZ, height 0). A non-default
 * plane must carry a name and a reason (J-11 (b)); the
 * numeric frame is copied at construction and the camera
 * is never an input, so recorded over / under relations
 * do not move with the viewpoint (judgment 5).
 */
export function weavePlane(spec?: PlaneSpec): Plane {
  const s = spec ?? {
    name: 'world XZ, y=0',
    reason: 'default',
    origin: [0, 0, 0] as V3,
    normal: [0, -1, 0] as V3,
    along: [1, 0, 0] as V3,
  };
  if (!s.name.trim() || !s.reason.trim() || !s.origin.every(Number.isFinite)) {
    throw Error('missing plane record');
  }
  const o: V3 = [...s.origin];
  const n = unit3(s.normal);
  const v = unit3(cross3(n, s.along));
  const u = unit3(cross3(v, n));
  const uv = (p: V3): V2 => {
    const d = sub3(p, o);
    return [dot3(d, u), dot3(d, v)];
  };
  const world = (p: V2): V3 => [
    o[0] + p[0] * u[0] + p[1] * v[0],
    o[1] + p[0] * u[1] + p[1] * v[1],
    o[2] + p[0] * u[2] + p[1] * v[2],
  ];
  return { name: s.name, reason: s.reason, uv, world };
}

/* ---------------- segments ---------------- */

/**
 * One continuous sample of one trajectory, supplied by
 * the reading side: the segment between two consecutive
 * kept stations of one run. `from` / `to` are the frame
 * numbers of the two stations (their difference is not
 * necessarily 1, because near-duplicate stations are
 * collapsed upstream). `seq` is the segment's index in
 * the kept sequence of its slot (degenerate segments
 * never become samples, so sequence neighbours are the
 * trajectory's neighbours — J-07 (a)). `runStart` marks
 * the first sample of a new life of the slot (rebirth /
 * reseed / initial-state application, already judged by
 * the reading side): the driver restarts the slot's
 * records before this sample is processed.
 */
export interface WeaveSource {
  readonly slot: number;
  readonly from: number;
  readonly to: number;
  readonly seq: number;
  readonly p: V3;
  readonly q: V3;
  readonly runStart?: boolean;
}

/** A prepared (projected, non-degenerate) segment. */
export interface WeaveSeg {
  readonly slot: number;
  readonly from: number;
  readonly to: number;
  readonly seq: number;
  readonly a: V2;
  readonly b: V2;
  /** Length on the production plane. */
  readonly projected: number;
  readonly runStart?: boolean;
}

export type WeaveDiagnostic =
  | { kind: 'degenerate'; slot: number; from: number; to: number }
  | { kind: 'overflow'; slot: number; stored: number; requested: number; limit: number };

const segId = (s: WeaveSeg): string => `${s.slot}:${s.from}:${s.to}:${s.seq}`;

/**
 * Project one sample onto the plane. A sample whose
 * projected length is below the tolerance is degenerate:
 * it is excluded and reported (registered rule 4), and
 * never silently kept.
 */
export function prepareWeaveSeg(
  plane: Plane,
  s: WeaveSource,
  report: (d: WeaveDiagnostic) => void,
): WeaveSeg | undefined {
  if (
    !Number.isSafeInteger(s.slot) || s.slot < 0
    || !Number.isSafeInteger(s.from) || !Number.isSafeInteger(s.to)
    || !(s.from < s.to)
    || !Number.isSafeInteger(s.seq) || s.seq < 0
    || !s.p.every(Number.isFinite) || !s.q.every(Number.isFinite)
  ) throw Error('invalid sample');
  const a = plane.uv(s.p);
  const b = plane.uv(s.q);
  const projected = dist(a, b);
  if (!Number.isFinite(projected)) throw Error('unrepresentable length');
  if (projected < WEAVE_EPS) {
    report({ kind: 'degenerate', slot: s.slot, from: s.from, to: s.to });
    return undefined;
  }
  return { slot: s.slot, from: s.from, to: s.to, seq: s.seq, a, b, projected, runStart: s.runStart };
}

/* ---------------- K2: classification ---------------- */

/** Two points are the same point below the tolerance
 *  (a pure distance relation — never transitively
 *  closed, never averaged into a fabricated position). */
export const sameWeavePoint = (p: V2, q: V2): boolean => dist(p, q) < WEAVE_EPS;

/** J-01 (b) / J-13 (b): parallel is judged on the
 *  cross product of the UNIT directions, so the 1e-6
 *  line is a uniform angular rule, independent of the
 *  segments' lengths. */
export const parallelWeaveDirections = (u: V2, v: V2): boolean => {
  const nu = norm(u);
  const nv = norm(v);
  if (!(nu > 0) || !(nv > 0)) return true;
  return Math.abs(det([u[0] / nu, u[1] / nu], [v[0] / nv, v[1] / nv])) < WEAVE_EPS;
};

type PairT = readonly [number, number];

export type WeaveShape =
  | { kind: 'excluded'; why: 'same segment' | 'adjacent' }
  | { kind: 'none'; parallel: boolean }
  | { kind: 'touch'; centers: readonly PairT[] }
  | { kind: 'overlap' }
  | { kind: 'cross'; at: PairT };

/** Parameter of a point on a segment (unclamped). */
function parameterOn(p: V2, s: WeaveSeg): number {
  const v = sub(s.b, s.a);
  return finite(dot(sub(p, s.a), [v[0] / s.projected, v[1] / s.projected]) / s.projected);
}

/**
 * Endpoint contacts: for each endpoint of each segment,
 * the closest point on the OTHER (finite) segment; a
 * contact when that distance is below the tolerance
 * (registered rule 4). The infinite line is never
 * extended. Parameters are the clamped pair, kept as
 * measured — near points are not averaged together.
 */
function contactPairs(a: WeaveSeg, b: WeaveSeg): PairT[] {
  const out: PairT[] = [];
  const put = (s: number, t: number) => {
    const x = mix(a.a, a.b, s);
    const y = mix(b.a, b.b, t);
    if (sameWeavePoint(x, y) && !out.some((z) => z[0] === s && z[1] === t)) out.push([s, t]);
  };
  for (const s of [0, 1]) put(s, bound(parameterOn(s === 0 ? a.a : a.b, b)));
  for (const t of [0, 1]) put(bound(parameterOn(t === 0 ? b.a : b.b, a)), t);
  return out;
}

/**
 * J-06 (a): merge contacts that sit at the same point
 * into one representative pair per point. The
 * representative is the measured pair whose two sides
 * are closest; ties break by generation order, so the
 * choice is deterministic and no position is invented.
 */
function mergedCenters(contacts: PairT[], a: WeaveSeg, b: WeaveSeg): PairT[] {
  const measured = contacts.map(([s, t]) => {
    const pa = mix(a.a, a.b, s);
    const pb = mix(b.a, b.b, t);
    return { pair: [s, t] as PairT, pa, pb, gap: dist(pa, pb) };
  });
  measured.sort((x, y) => (x.gap - y.gap) || (x.pair[0] - y.pair[0]) || (x.pair[1] - y.pair[1]));
  const reps: typeof measured = [];
  for (const m of measured) {
    if (reps.some((r) => sameWeavePoint(r.pa, m.pa) || sameWeavePoint(r.pb, m.pb))) continue;
    reps.push(m);
  }
  return reps.map((r) => r.pair);
}

function weaveAdjacent(a: WeaveSeg, b: WeaveSeg): boolean {
  return a.slot === b.slot && Math.abs(a.seq - b.seq) === 1
    && (sameWeavePoint(a.b, b.a) || sameWeavePoint(b.b, a.a));
}

/**
 * Classify the relation of two segments on the plane.
 * Adjacent segments of one trajectory (sharing an
 * endpoint of the kept sequence) and the segment itself
 * are excluded; non-adjacent segments of one trajectory
 * are in scope (judgment 10). Endpoint touches are
 * recorded (J-05 (c)); a positive-length overlap is
 * reported as `overlap` and never recorded, because a
 * crossing position cannot be fixed to one point
 * without inventing it.
 */
export function classifyWeavePair(a: WeaveSeg, b: WeaveSeg): WeaveShape {
  if (segId(a) === segId(b)) return { kind: 'excluded', why: 'same segment' };
  if (weaveAdjacent(a, b)) return { kind: 'excluded', why: 'adjacent' };
  const u = sub(a.b, a.a);
  const v = sub(b.b, b.a);
  const w = sub(b.a, a.a);
  const contacts = contactPairs(a, b);
  if (parallelWeaveDirections(u, v)) {
    // Collinearity as a length rule (J-13 (b)): both of
    // b's endpoints lie within the tolerance of a's line.
    const un = norm(u);
    const off1 = Math.abs(det([u[0] / un, u[1] / un], w));
    const off2 = Math.abs(det([u[0] / un, u[1] / un], sub(b.b, a.a)));
    if (off1 < WEAVE_EPS && off2 < WEAVE_EPS) {
      const t0 = parameterOn(b.a, a);
      const t1 = parameterOn(b.b, a);
      const lo = Math.max(0, Math.min(t0, t1));
      const hi = Math.min(1, Math.max(t0, t1));
      if ((hi - lo) * a.projected >= WEAVE_EPS) return { kind: 'overlap' };
    }
    if (contacts.length) return { kind: 'touch', centers: mergedCenters(contacts, a, b) };
    return { kind: 'none', parallel: true };
  }
  if (contacts.length) return { kind: 'touch', centers: mergedCenters(contacts, a, b) };
  const z = det(u, v);
  if (z === 0) return { kind: 'none', parallel: false };
  const s = det(w, v) / z;
  const t = det(w, u) / z;
  return s >= 0 && s <= 1 && t >= 0 && t <= 1
    ? { kind: 'cross', at: [s, t] }
    : { kind: 'none', parallel: false };
}

/* ---------------- K3: the local mask ---------------- */

export interface WeaveMask {
  lower: WeaveSeg;
  /** Mask interval on the lower segment, 0..1, closed
   *  (boundary points are hidden — J-14). */
  lo: number;
  hi: number;
  /** The half width, in plane length units. */
  half: number;
}

/**
 * The mask at a crossing: centred on the crossing
 * point, extending per side by 5% of the shorter of
 * the two segments, measured on the plane (J-02 (a)).
 * Only the LOWER segment is ever masked. An interval
 * that overruns the segment's end is clipped at that
 * end (J-03 (a)); it never continues into the
 * neighbouring segment.
 */
export function weaveMaskAt(lower: WeaveSeg, upper: WeaveSeg, t: number): WeaveMask {
  if (!(t >= 0 && t <= 1)) throw Error('invalid center');
  const half = WEAVE_SIDE * Math.min(lower.projected, upper.projected);
  const dt = half / lower.projected;
  return { lower, half, lo: bound(t - dt), hi: bound(t + dt) };
}

/** True when the parameter position on the segment is
 *  inside the mask (boundary included — J-14 (a)). */
export function weaveMaskedAt(mask: WeaveMask, s: WeaveSeg, t: number): boolean {
  if (!Number.isFinite(t) || segId(mask.lower) !== segId(s)) return false;
  return t >= mask.lo && t <= mask.hi;
}

/* ---------------- K4: the crossing book ---------------- */

export interface WeaveEvent {
  old: WeaveSeg;
  fresh: WeaveSeg;
  /** Parameters along (old, fresh). */
  at: PairT;
}

export interface WeaveEntry {
  old: WeaveSeg;
  fresh: WeaveSeg;
  at: PairT;
  upper: WeaveSeg;
  mask: WeaveMask;
}

export type WeavePutResult =
  | { kind: 'added'; entry: WeaveEntry }
  | { kind: 'existing'; entry: WeaveEntry }
  | { kind: 'merged'; entry: WeaveEntry }
  | { kind: 'skipped-overflow'; issues: readonly WeaveDiagnostic[] };

/** Processing order inside one increment: by the fresh
 *  segment's end frame, then its slot (the draft's base
 *  order). */
function eventAge(a: WeaveSeg, b: WeaveSeg): number {
  return a.to - b.to || a.slot - b.slot;
}

/**
 * J-04 (c): order the events of one fresh segment along
 * the segment itself, from its start; ties go to the
 * other side's slot, then to the smaller frame. The
 * order is total for the events of one increment, so no
 * silent input-order tie-break remains.
 */
export function orderWeaveEvents<T extends WeaveEvent>(input: readonly T[]): T[] {
  return [...input].sort((x, y) => eventAge(x.fresh, y.fresh)
    || (x.at[1] - y.at[1])
    || (x.old.slot - y.old.slot)
    || (x.old.from - y.old.from)
    || (x.old.seq - y.old.seq)
    || (x.at[0] - y.at[0]));
}

export class WeaveBook {
  private rows = new Map<string, WeaveEntry>();
  private bySlot = new Map<number, number>();
  private nextUnder = new Set<number>();
  private overflowAttempts = new Map<number, number>();

  constructor(private report: (d: WeaveDiagnostic) => void) {}

  count(slot: number): number {
    return this.bySlot.get(slot) ?? 0;
  }

  entries(): readonly WeaveEntry[] {
    return [...this.rows.values()];
  }

  /** How many overflow reports this book has issued for
   *  a trajectory during its lifetime. */
  reportedOverflows(slot: number): number {
    return this.overflowAttempts.get(slot) ?? 0;
  }

  /**
   * Record one ordered, centred event. The same event
   * re-sent is the same result. A crossing counts once
   * for each of the two trajectories (once for a
   * self-crossing — J-08 (a)) and is recorded only when
   * both sides have room; a partial write never happens.
   * On overflow the event alone is skipped and reported,
   * and the alternation is NOT advanced for it (J-09
   * (b)). A contact at the same point as an existing
   * record whose other segment is the kept-sequence
   * neighbour of this event's segment (the vertex case)
   * is merged into that record (J-06 (a)).
   */
  put(e: WeaveEvent, opts?: { touch?: boolean }): WeavePutResult {
    const { old, fresh, at } = e;
    if (eventAge(old, fresh) >= 0 || weaveAdjacent(old, fresh)
      || !at.every((t) => t >= 0 && t <= 1)) throw Error('invalid ordered event');
    const k = `${segId(old)}|${segId(fresh)}`;
    const prev = this.rows.get(k);
    if (prev) return { kind: 'existing', entry: prev };
    // The vertex merge applies to endpoint touches only;
    // a proper crossing at one point is unique per pair.
    const merged = opts?.touch ? this.findVertexMerge(e) : undefined;
    if (merged) return { kind: 'merged', entry: merged };
    const slots = [...new Set([old.slot, fresh.slot])];
    const issues: WeaveDiagnostic[] = slots
      .filter((s) => this.count(s) >= WEAVE_LIMIT)
      .map((s) => ({
        kind: 'overflow' as const,
        slot: s,
        stored: this.count(s),
        requested: this.count(s) + 1,
        limit: WEAVE_LIMIT,
      }));
    if (issues.length) {
      for (const d of issues) {
        if (d.kind === 'overflow') {
          this.overflowAttempts.set(d.slot, this.reportedOverflows(d.slot) + 1);
        }
        this.report(d);
      }
      return { kind: 'skipped-overflow', issues };
    }
    const below = this.nextUnder.has(fresh.slot);
    const upper = below ? old : fresh;
    const mask = weaveMaskAt(below ? fresh : old, upper, below ? at[1] : at[0]);
    const entry: WeaveEntry = { old, fresh, at, upper, mask };
    this.rows.set(k, entry);
    for (const s of slots) this.bySlot.set(s, this.count(s) + 1);
    if (below) this.nextUnder.delete(fresh.slot);
    else this.nextUnder.add(fresh.slot);
    return { kind: 'added', entry };
  }

  /** J-06 (a), the vertex case: an existing record at
   *  the same point, on the same counterpart segment,
   *  whose segment on this event's side is the
   *  kept-sequence neighbour sharing that point. */
  private findVertexMerge(e: WeaveEvent): WeaveEntry | undefined {
    const pointOnOld = mix(e.old.a, e.old.b, e.at[0]);
    const pointOnFresh = mix(e.fresh.a, e.fresh.b, e.at[1]);
    for (const r of this.rows.values()) {
      if (segId(r.old) === segId(e.old) && r.fresh.slot === e.fresh.slot
        && Math.abs(r.fresh.seq - e.fresh.seq) === 1
        && sameWeavePoint(mix(r.old.a, r.old.b, r.at[0]), pointOnOld)) return r;
      if (segId(r.fresh) === segId(e.fresh) && r.old.slot === e.old.slot
        && Math.abs(r.old.seq - e.old.seq) === 1
        && sameWeavePoint(mix(r.fresh.a, r.fresh.b, r.at[1]), pointOnFresh)) return r;
      // Cross-role: the shared segment is the fresh
      // side of the record and the old side of the new
      // event (or the reverse). Processing order can
      // interleave the two trajectories so the same
      // vertex touch is met in two increments with the
      // roles flipped; it is still the same one contact.
      if (segId(r.fresh) === segId(e.old) && r.old.slot === e.fresh.slot
        && Math.abs(r.old.seq - e.fresh.seq) === 1
        && sameWeavePoint(mix(r.fresh.a, r.fresh.b, r.at[1]), pointOnOld)
        && sameWeavePoint(mix(r.old.a, r.old.b, r.at[0]), pointOnFresh)) return r;
      if (segId(r.old) === segId(e.fresh) && r.fresh.slot === e.old.slot
        && Math.abs(r.fresh.seq - e.old.seq) === 1
        && sameWeavePoint(mix(r.old.a, r.old.b, r.at[0]), pointOnFresh)
        && sameWeavePoint(mix(r.fresh.a, r.fresh.b, r.at[1]), pointOnOld)) return r;
    }
    return undefined;
  }

  private drop(matches: (r: WeaveEntry) => boolean): void {
    for (const [k, r] of this.rows) {
      if (matches(r)) {
        this.rows.delete(k);
        for (const s of new Set([r.old.slot, r.fresh.slot])) {
          const n = this.count(s) - 1;
          if (n) this.bySlot.set(s, n);
          else this.bySlot.delete(s);
        }
      }
    }
  }

  /** A segment disappeared: drop the records it takes
   *  part in. The surviving records are not renumbered
   *  and the alternation is not rebuilt (judgment 8). */
  expire(seg: WeaveSeg): void {
    this.drop((r) => segId(r.old) === segId(seg) || segId(r.fresh) === segId(seg));
  }

  /** A trajectory was reborn / reseeded / reset: drop
   *  its records and start its alternation from "up"
   *  again (judgments 6 and 8). */
  restart(slot: number): void {
    this.drop((r) => r.old.slot === slot || r.fresh.slot === slot);
    this.nextUnder.delete(slot);
  }
}

/* ---------------- K5: the gate ---------------- */

/**
 * The boundary where the operator attaches to the
 * existing shaping: off means the read itself is never
 * called and existing output is untouched; WebGPU means
 * the operator does not run and says so (judgment 12);
 * there is no automatic WebGL fallback.
 */
export function weaveGate<T>(
  enabled: boolean,
  backend: 'webgl' | 'webgpu',
  read: () => T,
): { kind: 'off' | 'unsupported-webgpu' } | { kind: 'on'; value: T } {
  if (!enabled) return { kind: 'off' };
  if (backend === 'webgpu') return { kind: 'unsupported-webgpu' };
  return { kind: 'on', value: read() };
}

/* ---------------- advance (one increment) ---------------- */

export interface WeaveAdvanceResult {
  kind: 'complete';
  entries: readonly WeaveEntry[];
  added: number;
  skippedOverflow: number;
}

/**
 * One increment: the fresh segments against the existing
 * set (and against the earlier fresh segments of the
 * same increment). Pairs inside the existing set are
 * never reprocessed (J-10 (a)). Overlaps are passed
 * over without a record (J-05 (c)); overflow skips only
 * the excess event and the increment completes (J-09
 * (b)).
 */
export function advanceWeave(
  book: WeaveBook,
  existing: readonly WeaveSeg[],
  fresh: readonly WeaveSeg[],
): WeaveAdvanceResult {
  const ordered = [...fresh].sort(eventAge);
  const seen = [...existing];
  const events: (WeaveEvent & { touch: boolean })[] = [];
  for (const b of ordered) {
    for (const a of seen) {
      if (eventAge(a, b) >= 0) throw Error('old/new sequence or duplicate');
      const g = classifyWeavePair(a, b);
      if (g.kind === 'cross') events.push({ old: a, fresh: b, at: g.at, touch: false });
      else if (g.kind === 'touch') {
        for (const at of g.centers) events.push({ old: a, fresh: b, at, touch: true });
      }
    }
    seen.push(b);
  }
  let added = 0;
  let skippedOverflow = 0;
  for (const e of orderWeaveEvents(events)) {
    const r = book.put(e, { touch: e.touch });
    if (r.kind === 'added') added++;
    else if (r.kind === 'skipped-overflow') skippedOverflow++;
  }
  return { kind: 'complete', entries: book.entries(), added, skippedOverflow };
}

/* ---------------- full driver (grid-indexed) ---------------- */

export interface WeaveRunResult {
  book: WeaveBook;
  /** All prepared segments, in processing order. */
  segments: readonly WeaveSeg[];
  added: number;
  skippedOverflow: number;
}

/**
 * Process a whole set of samples in one pass: prepare,
 * order by (end frame, slot, sequence), and advance
 * segment by segment against a uniform grid index on
 * the plane, so the pair scan stays proportional to the
 * neighbourhood instead of the square of the segment
 * count (the registered processing-time target is met
 * by this index; the read range is never narrowed to
 * make the target). A sample flagged `runStart` first
 * restarts its slot's records and removes the slot's
 * earlier segments from the index, so the new life never
 * crosses its own previous life.
 */
export function runWeave(
  plane: Plane,
  sources: readonly WeaveSource[],
  report: (d: WeaveDiagnostic) => void,
): WeaveRunResult {
  const book = new WeaveBook(report);
  const segs: WeaveSeg[] = [];
  // seq is the position in the KEPT sequence of the
  // current run (J-07 (a)): a source may number its
  // segments across ones that preparation drops, so
  // the surviving segments are renumbered here.
  const keptSeq = new Map<number, number>();
  for (const s of sources) {
    if (s.runStart) keptSeq.set(s.slot, 0);
    const prepared = prepareWeaveSeg(plane, s, report);
    if (!prepared) continue;
    const seq = keptSeq.get(s.slot) ?? 0;
    keptSeq.set(s.slot, seq + 1);
    segs.push({ ...prepared, seq });
  }
  segs.sort((a, b) => eventAge(a, b) || (a.seq - b.seq));
  if (segs.length === 0) return { book, segments: segs, added: 0, skippedOverflow: 0 };

  const avg = segs.reduce((n, s) => n + s.projected, 0) / segs.length;
  const cell = Math.max(avg, WEAVE_EPS);
  const cellKey = (x: number, y: number): string => `${x},${y}`;
  const cellsOf = (s: WeaveSeg): string[] => {
    const x0 = Math.floor(Math.min(s.a[0], s.b[0]) / cell);
    const x1 = Math.floor(Math.max(s.a[0], s.b[0]) / cell);
    const y0 = Math.floor(Math.min(s.a[1], s.b[1]) / cell);
    const y1 = Math.floor(Math.max(s.a[1], s.b[1]) / cell);
    const out: string[] = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) out.push(cellKey(x, y));
    }
    return out;
  };
  const cellsOfInflated = (s: WeaveSeg): string[] => {
    // Query cells: the AABB widened by the tolerance, so
    // an endpoint contact whose closest point sits in a
    // neighbouring cell is still found.
    const x0 = Math.floor((Math.min(s.a[0], s.b[0]) - WEAVE_EPS) / cell);
    const x1 = Math.floor((Math.max(s.a[0], s.b[0]) + WEAVE_EPS) / cell);
    const y0 = Math.floor((Math.min(s.a[1], s.b[1]) - WEAVE_EPS) / cell);
    const y1 = Math.floor((Math.max(s.a[1], s.b[1]) + WEAVE_EPS) / cell);
    const out: string[] = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) out.push(cellKey(x, y));
    }
    return out;
  };
  const grid = new Map<string, Set<WeaveSeg>>();
  const bySlotSegs = new Map<number, WeaveSeg[]>();
  const insert = (s: WeaveSeg) => {
    for (const k of cellsOf(s)) {
      let set = grid.get(k);
      if (!set) {
        set = new Set();
        grid.set(k, set);
      }
      set.add(s);
    }
    const list = bySlotSegs.get(s.slot);
    if (list) list.push(s);
    else bySlotSegs.set(s.slot, [s]);
  };
  const purgeSlot = (slot: number) => {
    for (const s of bySlotSegs.get(slot) ?? []) {
      for (const k of cellsOf(s)) grid.get(k)?.delete(s);
    }
    bySlotSegs.set(slot, []);
  };

  let added = 0;
  let skippedOverflow = 0;
  const seenSlots = new Set<number>();
  for (const seg of segs) {
    if (seg.runStart && seenSlots.has(seg.slot)) {
      book.restart(seg.slot);
      purgeSlot(seg.slot);
    }
    seenSlots.add(seg.slot);
    const candidates = new Set<WeaveSeg>();
    for (const k of cellsOfInflated(seg)) {
      for (const s of grid.get(k) ?? []) candidates.add(s);
    }
    const existing = [...candidates].sort((a, b) => eventAge(a, b) || (a.seq - b.seq));
    const r = advanceWeave(book, existing, [seg]);
    added += r.added;
    skippedOverflow += r.skippedOverflow;
    insert(seg);
  }
  return { book, segments: segs, added, skippedOverflow };
}
