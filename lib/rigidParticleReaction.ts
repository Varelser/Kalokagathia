/**
 * U3-1 — rigid ⇄ free-particle two-way reaction: CPU side.
 *
 * Two pure pieces live here (design u3-1 §4-2, §4-4):
 *
 * 1. The exchange formula twin. A character-level TS copy of the
 *    stage 2 velocity reflection (components/
 *    gpgpuShaderSimulationVelocityMainTail.ts, VEL_FRAG_TAIL_RIGID_FREE):
 *
 *      d = p − c_b ; dist = length(d)
 *      if (dist < r_b && dist > 1e-6) {
 *        n = d / dist ; vn = dot(v0, n)
 *        if (vn < 0) δv_ib = −(n · vn) · (1 + e)
 *      }
 *
 *    evaluated per sphere from the loop-entry velocity v0 (the
 *    "twin" semantics of lib/coupling.ts collideParticleWithBodiesTwin:
 *    every sphere's exchange is computed from the ORIGINAL p and v0,
 *    not from the sequentially overwritten GPU velocity). The
 *    predicate is the GLSL one (length compare, centre-coincidence
 *    gives no exchange), NOT the twin's `d2 >= r*r` / +Y fallback —
 *    those differences are classified separately (design §4-6 C/D).
 *
 *    S_b = Σ_i δv_ib is in PARTICLE velocity units with the
 *    PARTICLE's sign (m = 1 per particle). No calibration scale is
 *    applied here: the ×60 conversion is applied exactly once, by
 *    the rigid step (lib/rigidBodies.ts, RIGID_PARTICLE_CONTACT_SCALE).
 *
 * 2. The consumption ledger (design §4-4, judgments U-3 / U-7).
 *    One readback (= one particle-side contact update) → one record.
 *    Records are consumed only by a rigid step that ran ≥ 1 substep,
 *    expire (counted per reason, never dropped silently) on solver
 *    identity change, key / route changes, checkpoint restore and
 *    time reset, and satisfy
 *      generated = consumed + expired + pending
 *    counted in ORIGINAL records (a merged box keeps its source count).
 *
 * 0. The effective-state resolution (resolveRigidFreeReaction): key
 *    ON/OFF and the feature-level refusals (WebGPU, replica stacks).
 *
 * Nothing in this module touches the GPU, the scene or the config;
 * runtime wiring is stage 2 of the unit.
 */

// ---------------------------------------------------------------------------
// (0) Effective-state resolution (design §4-8, §4-10, §4-11; D-6 / D-9 / U-4)
// ---------------------------------------------------------------------------

/** Why an enabled reaction does not run (feature-level refusal). */
export type RigidFreeReactionRefusal = 'webgpu' | 'replica-stacks';

export interface RigidFreeReactionKeys {
  /** resolveRigid(config).active (gpgpuRigidEnabled). */
  active: boolean;
  /** resolveRigid(config).freeEnabled (gpgpuRigidFreeEnabled). */
  freeEnabled: boolean;
  /** The reaction key (gpgpuRigidFreeReaction, default false). An
   *  absent / non-true value is OFF. The typed key and its
   *  resolveRigid field are wired in stage 2 (design #9 / #11). */
  freeReaction?: boolean | null;
}

export interface RigidFreeReactionRoute {
  /** routing.useWebGPU. */
  useWebGPU: boolean;
  /** Replica stacks active (the rigid step does not run). */
  stacksActive: boolean;
  /** A rigid solver is bound this frame. Absent = true. */
  solverBound?: boolean;
}

export interface RigidFreeReactionState {
  /** true only when capture / aggregate / readback / externalImpulse all run. */
  active: boolean;
  /** Set only when the key is ON but the route cannot honour it.
   *  null when the key is OFF (nothing to report) or when active. */
  refused: RigidFreeReactionRefusal | null;
}

/**
 * The single resolution point of the reaction's effective state:
 *   active = rigid.active && rigid.freeEnabled && rigid.freeReaction
 *            && !useWebGPU && !stacksActive && solver bound.
 * Key OFF (or unset) → { active: false, refused: null }: the legacy
 * path verbatim, nothing displayed. Key ON on a refused route →
 * { active: false, refused }: replica stacks take precedence over
 * WebGPU because the stacks branch masks the WebGPU route.
 */
export function resolveRigidFreeReaction(
  keys: RigidFreeReactionKeys,
  route: RigidFreeReactionRoute,
): RigidFreeReactionState {
  const keyOn = keys.active === true && keys.freeEnabled === true && keys.freeReaction === true;
  if (!keyOn) return { active: false, refused: null };
  if (route.stacksActive) return { active: false, refused: 'replica-stacks' };
  if (route.useWebGPU) return { active: false, refused: 'webgpu' };
  if (route.solverBound === false) return { active: false, refused: null };
  return { active: true, refused: null };
}

/**
 * The string-variant gate of new part 1 (design §4-1 / #5): the
 * velocity shader's capture form is built only while the free key
 * AND the reaction key are on. It is a config-only predicate (the
 * built string cannot depend on the per-frame route); the route
 * refusals are resolved per frame by resolveRigidFreeReaction, and
 * a refused frame never renders into the capture target.
 */
export function rigidFreeCaptureVariantActive(config: {
  gpgpuRigidFreeEnabled?: boolean | null;
  gpgpuRigidFreeReaction?: boolean | null;
}): boolean {
  return !!config.gpgpuRigidFreeEnabled && config.gpgpuRigidFreeReaction === true;
}

// ---------------------------------------------------------------------------
// (1) Exchange formula twin
// ---------------------------------------------------------------------------

/** Centre-coincidence guard of the GLSL predicate (`dist > 0.000001`). */
export const RIGID_REACTION_DIST_EPS = 0.000001;

/** Numeric mode of the twin: plain float64, or every operation
 *  rounded to float32 (Math.fround) to mirror the GPU's highp float. */
export type ReactionPrecision = 'f64' | 'f32';

const identity = (x: number): number => x;

/**
 * Velocity increment the stage 2 reflection gives a particle at
 * `p` with loop-entry velocity `v0` against ONE sphere (c, r), or
 * null when the GLSL predicate yields no reflection (outside /
 * boundary-outside, centre coincidence, separating or tangential).
 * Operation order follows the GLSL line by line:
 *   d = pos - bp.xyz; dist = length(d); n = d / dist;
 *   vn = dot(vel, n); vel -= n * vn * (1.0 + e)
 * so δv = −((n · vn) · (1 + e)) per component.
 */
export function rigidReactionExchangeDv(
  px: number, py: number, pz: number,
  vx: number, vy: number, vz: number,
  cx: number, cy: number, cz: number,
  r: number,
  bounce: number,
  precision: ReactionPrecision = 'f64',
): [number, number, number] | null {
  const f = precision === 'f32' ? Math.fround : identity;
  // f32: inputs are rounded first (textures / uniforms hold float32).
  const dx = f(f(px) - f(cx));
  const dy = f(f(py) - f(cy));
  const dz = f(f(pz) - f(cz));
  vx = f(vx); vy = f(vy); vz = f(vz);
  const dist = f(Math.sqrt(f(f(f(dx * dx) + f(dy * dy)) + f(dz * dz))));
  if (!(dist < f(r) && dist > f(RIGID_REACTION_DIST_EPS))) return null;
  const nx = f(dx / dist);
  const ny = f(dy / dist);
  const nz = f(dz / dist);
  const vn = f(f(f(vx * nx) + f(vy * ny)) + f(vz * nz));
  if (!(vn < 0)) return null;
  const k = f(1 + f(bounce));
  return [-f(f(nx * vn) * k), -f(f(ny * vn) * k), -f(f(nz * vn) * k)];
}

/** Sphere table as the velocity pass reads it (uRigidBodyTex row 0:
 *  xyz = centre, w = radius) for the first `bodyCount` bodies. */
export interface ReactionSphereTable {
  /** 3 floats per body. */
  centers: ArrayLike<number>;
  /** 1 float per body. */
  radii: ArrayLike<number>;
  bodyCount: number;
}

export interface ReactionAggregateInput {
  /** Particle texture side; particle i ↔ texel (i mod T, floor(i / T)). */
  texSize: number;
  /** posIn, RGBA per texel (only xyz read), length ≥ 4·T². */
  posIn: ArrayLike<number>;
  /** Capture output 1, RGBA per texel: xyz = v0, w = reach mark. */
  capture: ArrayLike<number>;
  spheres: ReactionSphereTable;
  /** e = uRigidFreeBounce (rigid restitution). */
  bounce: number;
  precision?: ReactionPrecision;
  /** Row fold factor of the reduce chain (2:1 or 4:1). Default 2. */
  reduceFactor?: 2 | 4;
}

export interface ReactionAggregate {
  bodyCount: number;
  /** S_b, 3 floats per body (particle velocity units, particle sign). */
  sum: Float64Array;
  /** Number of exchanges (δv ≠ null) per body. */
  count: Float64Array;
}

/** A particle's reach mark counts only above 0.5 (mark 1 = reached). */
export const RIGID_REACTION_REACH_THRESHOLD = 0.5;

/**
 * Per-sphere aggregate in the fixed order the GPU passes use
 * (design §4-2): stage 0 `gather` sums, per (body b, row y), the
 * row's texels in x-ascending order; the reduce chain then folds
 * rows with a fixed tree (factor 2 or 4: groups of consecutive
 * rows summed left to right, a short last group passes through)
 * down to one row. The same inputs give the same result.
 */
export function aggregateRigidReaction(input: ReactionAggregateInput): ReactionAggregate {
  const T = input.texSize;
  const B = Math.max(0, Math.min(input.spheres.bodyCount, Math.floor(input.spheres.radii.length)));
  const precision = input.precision ?? 'f64';
  const f = precision === 'f32' ? Math.fround : identity;
  const factor = input.reduceFactor ?? 2;
  const { centers, radii } = input.spheres;
  const pos = input.posIn;
  const cap = input.capture;
  // rows[b][y] = [sx, sy, sz, count]
  let rows: Float64Array[] = [];
  for (let b = 0; b < B; b++) rows.push(new Float64Array(T * 4));
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      const t = (y * T + x) * 4;
      if (!(cap[t + 3] > RIGID_REACTION_REACH_THRESHOLD)) continue;
      for (let b = 0; b < B; b++) {
        const dv = rigidReactionExchangeDv(
          pos[t], pos[t + 1], pos[t + 2],
          cap[t], cap[t + 1], cap[t + 2],
          centers[b * 3], centers[b * 3 + 1], centers[b * 3 + 2],
          radii[b], input.bounce, precision,
        );
        if (!dv) continue;
        const row = rows[b];
        const o = y * 4;
        row[o] = f(row[o] + dv[0]);
        row[o + 1] = f(row[o + 1] + dv[1]);
        row[o + 2] = f(row[o + 2] + dv[2]);
        row[o + 3] = f(row[o + 3] + 1);
      }
    }
  }
  let height = T;
  while (height > 1) {
    const nextH = Math.ceil(height / factor);
    const next: Float64Array[] = [];
    for (let b = 0; b < B; b++) {
      const src = rows[b];
      const dst = new Float64Array(nextH * 4);
      for (let y = 0; y < nextH; y++) {
        for (let c = 0; c < 4; c++) {
          let acc = src[(y * factor) * 4 + c];
          for (let k = 1; k < factor; k++) {
            const yy = y * factor + k;
            if (yy < height) acc = f(acc + src[yy * 4 + c]);
          }
          dst[y * 4 + c] = acc;
        }
      }
      next.push(dst);
    }
    rows = next;
    height = nextH;
  }
  const sum = new Float64Array(B * 3);
  const count = new Float64Array(B);
  for (let b = 0; b < B; b++) {
    sum[b * 3] = rows[b][0];
    sum[b * 3 + 1] = rows[b][1];
    sum[b * 3 + 2] = rows[b][2];
    count[b] = rows[b][3];
  }
  return { bodyCount: B, sum, count };
}

// ---------------------------------------------------------------------------
// (2) Consumption ledger
// ---------------------------------------------------------------------------

export type ReactionExpireReason =
  | 'solver'            // solver identity changed (rebuild / unbind)
  | 'body-count'        // same solver, body count differs (no D-3 rule; counted separately)
  | 'key-off'           // reaction / free / rigid key turned off
  | 'replica-stacks'    // replica stacks active (U-4 refusal)
  | 'webgpu'            // WebGPU route (D-9 refusal)
  | 'checkpoint-restore'// rigid checkpoint restored (U-7)
  | 'time-reset'        // simulation time reset
  | 'cap';              // pending box over the merge cap (U-3)

export const REACTION_EXPIRE_REASONS: readonly ReactionExpireReason[] = [
  'solver', 'body-count', 'key-off', 'replica-stacks', 'webgpu', 'checkpoint-restore', 'time-reset', 'cap',
];

/** One pending box: one or more original records of the same
 *  solver / body count merged in arrival order (U-3). */
export interface ReactionLedgerBox {
  /** Solver the records were generated against (identity = generation). */
  solver: object;
  bodyCount: number;
  /** seq of the first / last merged record. */
  seqFirst: number;
  seqLast: number;
  /** Number of original records merged into this box. */
  sourceCount: number;
  /** S_b summed in arrival order, 3 floats per body. */
  sum: Float64Array;
  /** Exchange counts summed, per body. */
  count: Float64Array;
}

export interface ReactionLedgerOptions {
  /** U-3 cap: the largest number of original records one pending
   *  box may merge. A record that would exceed it is expired with
   *  reason 'cap' (counted, not dropped silently). Absent = no cap.
   *  The product value is REACTION_MAX_MERGED_SOURCES (below). */
  maxMergedSources?: number;
}

/**
 * U-3 cap, decided (design addenda 2026-12-21: provisional 3,600,
 * then candidate A — kept at 3,600). A safety valve: about 60 s of
 * records at 60 fps; only an accumulation far beyond an intended
 * pause is expired (reason 'cap') instead of firing in one take.
 * The scene's ledger is created with this value
 * (components/sceneGpgpuSystem.tsx).
 */
export const REACTION_MAX_MERGED_SOURCES = 3600;

export interface ReactionLedger {
  readonly options: ReactionLedgerOptions;
  /** Next seq to assign (= number of records generated so far). */
  nextSeq: number;
  /** Pending boxes (at most one per solver / bodyCount pair). */
  pending: ReactionLedgerBox[];
  generated: number;
  consumed: number;
  expired: Record<ReactionExpireReason, number>;
  /** Commit calls that named a box no longer pending (double-consume guard). */
  rejectedCommits: number;
}

export function createReactionLedger(options: ReactionLedgerOptions = {}): ReactionLedger {
  const expired = {} as Record<ReactionExpireReason, number>;
  for (const r of REACTION_EXPIRE_REASONS) expired[r] = 0;
  return { options: { ...options }, nextSeq: 0, pending: [], generated: 0, consumed: 0, expired, rejectedCommits: 0 };
}

/**
 * Record one readback (one particle-side contact update). Always
 * generates exactly one record (even when every exchange count is
 * 0, so the counts reconcile) and returns its seq. The record
 * merges into the pending box of the same solver and body count.
 */
export function pushReactionRecord(
  ledger: ReactionLedger,
  record: { solver: object; bodyCount: number; sum: ArrayLike<number>; count: ArrayLike<number> },
): number {
  const seq = ledger.nextSeq;
  ledger.nextSeq += 1;
  ledger.generated += 1;
  const B = record.bodyCount;
  let box = ledger.pending.find((p) => p.solver === record.solver && p.bodyCount === B);
  const cap = ledger.options.maxMergedSources;
  if (box && cap !== undefined && box.sourceCount + 1 > cap) {
    ledger.expired.cap += 1;
    return seq;
  }
  if (!box) {
    box = {
      solver: record.solver, bodyCount: B, seqFirst: seq, seqLast: seq, sourceCount: 0,
      sum: new Float64Array(B * 3), count: new Float64Array(B),
    };
    ledger.pending.push(box);
  }
  for (let i = 0; i < B * 3; i++) box.sum[i] += record.sum[i] ?? 0;
  for (let i = 0; i < B; i++) box.count[i] += record.count[i] ?? 0;
  box.sourceCount += 1;
  box.seqLast = seq;
  return seq;
}

/** Expire every pending box (all reasons except solver / body-count
 *  mismatch, which takeReactionImpulse detects itself). Returns the
 *  number of original records expired. */
export function expireReactionLedger(ledger: ReactionLedger, reason: ReactionExpireReason): number {
  let n = 0;
  for (const box of ledger.pending) n += box.sourceCount;
  ledger.expired[reason] += n;
  ledger.pending = [];
  return n;
}

export interface ReactionTake {
  /** Boxes summed into `impulse`, to be committed after the step. */
  boxes: ReactionLedgerBox[];
  /** S_b summed over the boxes, 3 floats per body; null when nothing
   *  is pending (the caller passes null = legacy path). */
  impulse: Float32Array | null;
}

/**
 * Collect the pending records of the CURRENT solver generation for
 * the step that is about to run. Boxes of another solver expire
 * ('solver'); boxes of the same solver with another body count
 * expire ('body-count'). Does not consume: commitReactionTake does,
 * and only when the step ran ≥ 1 substep.
 */
export function takeReactionImpulse(ledger: ReactionLedger, solver: object, bodyCount: number): ReactionTake {
  const keep: ReactionLedgerBox[] = [];
  for (const box of ledger.pending) {
    if (box.solver !== solver) {
      ledger.expired.solver += box.sourceCount;
    } else if (box.bodyCount !== bodyCount) {
      ledger.expired['body-count'] += box.sourceCount;
    } else {
      keep.push(box);
    }
  }
  ledger.pending = keep;
  if (keep.length === 0) return { boxes: [], impulse: null };
  const acc = new Float64Array(bodyCount * 3);
  for (const box of keep) for (let i = 0; i < bodyCount * 3; i++) acc[i] += box.sum[i];
  return { boxes: keep.slice(), impulse: Float32Array.from(acc) };
}

/**
 * Settle a take against the step's return value (substeps run).
 * stepsRun ≥ 1: the boxes were applied in the first substep → consumed
 * (each original record exactly once). stepsRun = 0: nothing was
 * applied → they stay pending. A box no longer pending (already
 * consumed / expired) is not counted again (rejectedCommits += 1).
 * Returns the number of original records consumed.
 */
export function commitReactionTake(ledger: ReactionLedger, take: ReactionTake, stepsRun: number): number {
  if (!(stepsRun >= 1)) return 0;
  let n = 0;
  for (const box of take.boxes) {
    const i = ledger.pending.indexOf(box);
    if (i < 0) {
      ledger.rejectedCommits += 1;
      continue;
    }
    ledger.pending.splice(i, 1);
    ledger.consumed += box.sourceCount;
    n += box.sourceCount;
  }
  return n;
}

export interface ReactionLedgerStats {
  generated: number;
  consumed: number;
  expired: number;
  expiredByReason: Record<ReactionExpireReason, number>;
  pending: number;
  pendingBoxes: number;
  rejectedCommits: number;
  /** generated === consumed + expired + pending. */
  balanced: boolean;
}

export function reactionLedgerStats(ledger: ReactionLedger): ReactionLedgerStats {
  let expired = 0;
  for (const r of REACTION_EXPIRE_REASONS) expired += ledger.expired[r];
  let pending = 0;
  for (const box of ledger.pending) pending += box.sourceCount;
  return {
    generated: ledger.generated,
    consumed: ledger.consumed,
    expired,
    expiredByReason: { ...ledger.expired },
    pending,
    pendingBoxes: ledger.pending.length,
    rejectedCommits: ledger.rejectedCommits,
    balanced: ledger.generated === ledger.consumed + expired + pending,
  };
}
