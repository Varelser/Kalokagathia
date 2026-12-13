/**
 * CAND43-SPEC-CORE: speculative execution of the attribute
 * stage-1 step (design: kalokagathia-perf-kit/
 * CANDIDATE43_DESIGN_DRAFT_20261210.md §3; section-6 judgments
 * fixed 2026-12-11).
 *
 * The mechanism, in one paragraph: while the GPU has idle
 * capacity, the attribute stage-1 step (feedback or dyn) for
 * the NEXT frame is evaluated ahead of time into a shadow
 * render-target set held inside the pass instance. When the
 * next frame arrives, the inputs the step actually receives
 * are collated against the inputs the speculation was run
 * with — on the PROJECTION the step's fragment shader
 * actually reads (bit equality, §3.5). On a hit the shadow
 * set is promoted by a role swap (the pair exchange of §2.6 /
 * §3.3, C_save ~ 0); on a miss the speculative result is
 * discarded and the step runs normally. Speculation never
 * changes the confirmed result: hit or miss, the frame's
 * determined state is bit-identical to the speculation-off
 * path (the pass functions are pure in their inputs).
 *
 * Scope of the first form (section-6 judgment 3): the
 * speculative set is narrow — stage 1 only (feedback when it
 * stands, otherwise dyn), the WebGL2 attribute-solver path
 * only, and only fragments whose read set does not include
 * the density texture (its contents are produced inside the
 * frame from that frame's positions, so they cannot be
 * predicted by holding). Latency reduction (meter V4) is
 * NOT observable in this initial set; it belongs to the
 * follow-up unit that widens the set to the main solver.
 *
 * Time t (section-6 judgment 4, design §2.7 form (a)): t is
 * EXCLUDED from the projection. The input record carries the
 * dt the step consumed; the speculative step is run with
 * t = confirmedTime + predictedDt, and the collation compares
 * the dt values (only when the fragment reads uTime).
 *
 * Revision (FIX-SPEC-PENDING-VALIDITY, #238): the record now
 * also carries the t the step consumed, and the collation
 * compares t itself (bit equality, under the same
 * readSet.time gate, reported as the 't' mismatch next to
 * 'dt'). Judgment 4's exclusion of t from the projection is
 * revised for the collation only; the form-(a)
 * reconstitution of the speculative run's t is unchanged.
 * Rationale: between issuance and collation the scene clock
 * can move by something other than the frame's dt (the
 * checkpoint bridge setSimTimeSec), and with dt alone such a
 * jump was invisible to the collation — a false hit that
 * promoted a result computed for a different t.
 *
 * The premise monitor (§3.7) is fed by the wiring and gates
 * every speculation: idle-window p50 against the P1 floor
 * (1 ms) and the estimated speculative cost, miss-rate stop
 * with a cooldown, a shadow-VRAM cap, an input-quiet
 * suspension, and a one-way latch for anomalies. All of its
 * thresholds are internal constants in this first form
 * (section-6 judgment 2); key-ification waits for the
 * hit-rate measurements.
 *
 * This module is pure (no three.js, no DOM): the pass
 * classes own the shadow targets, the scene owns the wiring,
 * and everything here is the decision arithmetic.
 */

// --- Internal constants (§3.7; section-6 judgment 2) -------

/** Idle-judgment window, in frames (§3.7: 120 frames). */
export const SPEC_IDLE_WINDOW_FRAMES = 120;
/** Miss-rate window, in speculative steps (§3.7: 60). */
export const SPEC_MISS_WINDOW_STEPS = 60;
/** Stop when the window miss rate exceeds this (§3.7: half). */
export const SPEC_MISS_STOP_FRACTION = 0.5;
/** Outcomes required before the miss-rate stop can engage.
 *  An implementation guard so a single first miss cannot
 *  stop the mechanism before the window means anything. */
export const SPEC_MISS_MIN_SAMPLES = 10;
/** Cooldown after a miss-rate stop (§3.7: a few seconds). */
export const SPEC_STOP_COOLDOWN_MS = 3000;
/** Shadow-set VRAM cap (§3.7: 64 MiB). */
export const SPEC_SHADOW_VRAM_CAP_BYTES = 64 * 1024 * 1024;
/** P1 idle floor: the premise measurement fixed 1 ms as
 *  the "idle exists" line (design §2.1). */
export const SPEC_IDLE_FLOOR_MS = 1.0;
/** Idle samples required before the idle gate can pass. */
export const SPEC_IDLE_MIN_SAMPLES = 30;
/** Frames without a projected-input change (dt excluded)
 *  after which speculation suspends as input-quiet (§3.7:
 *  no input for a while -> nothing to predict). */
export const SPEC_QUIET_FRAMES = 240;

// --- Read set / projection (§3.5) --------------------------

/** Which inputs a stage-1 fragment actually reads, derived
 *  from its source. The projection of the input record is
 *  exactly this set (plus bake identity, always compared). */
export interface SpecReadSet {
  /** Fragment declares uTime (the step's time uniform). */
  time: boolean;
  /** Fragment declares uSrc2 (second bake texture). */
  src2: boolean;
  /** Fragment declares uPosTex (frame positions). */
  pos: boolean;
  /** Fragment declares uVelTex (frame velocities). */
  vel: boolean;
  /** Fragment declares uAgeDenom. */
  ageDenom: boolean;
  /** Fragment declares uRadiusDenom. */
  radiusDenom: boolean;
  /** Fragment declares uDenTex (frame density). A step that
   *  reads it is outside the initial speculative set: the
   *  density contents are produced inside the frame from
   *  that frame's positions, so holding cannot predict them
   *  (identity of the target could match while the contents
   *  differ). */
  den: boolean;
  /** Fragment declares uAggData (the aggregate supply the
   *  rule-evaluation pass computes from the frame's state).
   *  Also outside the initial set, for the same reason: the
   *  vectors are produced inside the frame they belong to. */
  agg: boolean;
}

export function specReadSetFromFragment(fragment: string): SpecReadSet {
  return {
    time: fragment.includes('uTime'),
    src2: fragment.includes('uSrc2'),
    pos: fragment.includes('uPosTex'),
    vel: fragment.includes('uVelTex'),
    ageDenom: fragment.includes('uAgeDenom'),
    radiusDenom: fragment.includes('uRadiusDenom'),
    den: fragment.includes('uDenTex'),
    agg: fragment.includes('uAggData'),
  };
}

/** Whether a step with this read set belongs to the initial
 *  speculative set at all. */
export function specStepSpeculatable(readSet: SpecReadSet): boolean {
  return !readSet.den && !readSet.agg;
}

// --- Input record / prediction / collation (§3.4, §3.5) ----

/** The full input record of one stage-1 step. Texture fields
 *  are opaque identities (the wiring passes texture objects;
 *  collation compares them by identity). dt is the step's
 *  consumed dt in seconds; t is the scene time the step
 *  consumed (the timeRef value handed to the confirmed run).
 *  Both are carried since #238 (see the header revision
 *  note): dt stays the record form the predictor advances,
 *  t is what the collation checks the prediction against. */
export interface SpecInputRecord {
  dt: number;
  t: number;
  /** Bake texture identity. Always part of the projection:
   *  a bake swap re-seeds the step's prev state. */
  bake: unknown;
  src2: unknown;
  posTex: unknown;
  velTex: unknown;
  ageDenom: number;
  radiusDenom: number;
}

/** The hold predictor (§3.4): the next record is predicted
 *  to equal the current one, field for field — with one
 *  exception: t is not held but reconstituted, advancing by
 *  the current dt exactly as form (a) prescribes (the next
 *  frame's step consumes confirmedTime + dt). No other
 *  extrapolation in this form. */
export function predictNextSpecRecord(current: SpecInputRecord): SpecInputRecord {
  return { ...current, t: specTimeForPrediction(current.t, current.dt) };
}

/** The time the speculative step is run with: the confirmed
 *  clock plus the predicted dt (form (a)). */
export function specTimeForPrediction(confirmedTimeSec: number, predictedDtSec: number): number {
  return confirmedTimeSec + predictedDtSec;
}

export interface SpecCollation {
  hit: boolean;
  /** Projected fields that differed (empty on a hit). */
  mismatches: string[];
}

/** Bit-equality collation on the projection (§3.5): a field
 *  is compared only when the fragment reads it. bake is
 *  always compared. Numbers compare with Object.is (the
 *  record carries the exact values the step consumed). */
export function collateSpeculation(
  predicted: SpecInputRecord,
  actual: SpecInputRecord,
  readSet: SpecReadSet,
): SpecCollation {
  const mismatches: string[] = [];
  if (!Object.is(predicted.bake, actual.bake)) mismatches.push('bake');
  if (readSet.time && !Object.is(predicted.dt, actual.dt)) mismatches.push('dt');
  if (readSet.time && !Object.is(predicted.t, actual.t)) mismatches.push('t');
  if (readSet.src2 && !Object.is(predicted.src2, actual.src2)) mismatches.push('src2');
  if (readSet.pos && !Object.is(predicted.posTex, actual.posTex)) mismatches.push('posTex');
  if (readSet.vel && !Object.is(predicted.velTex, actual.velTex)) mismatches.push('velTex');
  if (readSet.ageDenom && !Object.is(predicted.ageDenom, actual.ageDenom)) mismatches.push('ageDenom');
  if (readSet.radiusDenom && !Object.is(predicted.radiusDenom, actual.radiusDenom)) mismatches.push('radiusDenom');
  return { hit: mismatches.length === 0, mismatches };
}

// --- Premise monitor (§3.7) --------------------------------

export interface SpecMonitorSnapshot {
  /** Whether speculation is currently allowed (the last
   *  canSpeculate inputs are not retained; this is the latch
   *  / cooldown state only — the wiring's per-frame decision
   *  is canSpeculate's return). */
  latchedOff: boolean;
  latchReason: string | null;
  inCooldown: boolean;
  hits: number;
  misses: number;
  discards: number;
  promotions: number;
  /** hits / (hits + misses); null before any outcome. */
  hitRate: number | null;
  /** Miss fraction over the current miss window. */
  missRateWindow: number | null;
  /** p50 of the idle window (ms); null before any sample. */
  idleP50Ms: number | null;
  idleSamples: number;
  /** Frames since the projected record last changed. */
  quietFrames: number;
  /** Wall time of the most recent speculative run (ms). */
  lastSpecBusyMs: number | null;
}

function p50Of(samples: number[]): number | null {
  if (samples.length === 0) return null;
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.5))];
}

export class SpecPremiseMonitor {
  private idleWindow: number[] = [];

  private missWindow: boolean[] = [];

  private stoppedUntilMs = 0;

  private latchReason: string | null = null;

  private quiet = 0;

  private hits = 0;

  private misses = 0;

  private discards = 0;

  private promotions = 0;

  private lastSpecBusyMs: number | null = null;

  reset(): void {
    this.idleWindow = [];
    this.missWindow = [];
    this.stoppedUntilMs = 0;
    this.latchReason = null;
    this.quiet = 0;
    this.hits = 0;
    this.misses = 0;
    this.discards = 0;
    this.promotions = 0;
    this.lastSpecBusyMs = null;
  }

  /** Per-frame feed. idleMs is the frame's estimated GPU
   *  idle (frame interval minus busy), or null when no busy
   *  source exists this frame (the sample is skipped, never
   *  fabricated). recordChanged says whether the projected
   *  record (dt excluded) differed from the previous frame. */
  observeFrame(idleMs: number | null, recordChanged: boolean): void {
    if (idleMs !== null && Number.isFinite(idleMs)) {
      this.idleWindow.push(Math.max(0, idleMs));
      if (this.idleWindow.length > SPEC_IDLE_WINDOW_FRAMES) this.idleWindow.shift();
    }
    this.quiet = recordChanged ? 0 : this.quiet + 1;
  }

  /** Collation outcome feed. Engages the miss-rate stop
   *  (with cooldown) when the window supports it. */
  observeOutcome(hit: boolean, nowMs: number): void {
    if (hit) this.hits += 1;
    else this.misses += 1;
    this.missWindow.push(hit);
    if (this.missWindow.length > SPEC_MISS_WINDOW_STEPS) this.missWindow.shift();
    if (this.missWindow.length >= SPEC_MISS_MIN_SAMPLES) {
      const missCount = this.missWindow.filter((h) => !h).length;
      if (missCount / this.missWindow.length > SPEC_MISS_STOP_FRACTION) {
        this.stoppedUntilMs = nowMs + SPEC_STOP_COOLDOWN_MS;
        this.missWindow = [];
      }
    }
  }

  /** A pending speculation that never reached collation
   *  (its step did not stand, or the stage changed). */
  observeDiscard(): void {
    this.discards += 1;
  }

  notePromotion(): void {
    this.promotions += 1;
  }

  noteSpecBusy(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) this.lastSpecBusyMs = ms;
  }

  /** One-way stop for anomalies (e.g. the wiring caught an
   *  exception around a speculative run). Stays off until
   *  reset (a fresh mount). */
  latchOff(reason: string): void {
    if (this.latchReason === null) this.latchReason = reason;
  }

  /** The per-frame gate. specBusyEstimateMs is the cost the
   *  speculation is expected to occupy (the last measured
   *  speculative run, or the stage's known step cost before
   *  the first run — the wiring supplies it).
   *  prospectiveShadowBytes is the shadow allocation the
   *  issuance-target pass will register on its first
   *  speculative run (0 once its shadow exists); the VRAM
   *  cap judges held + prospective, so a configuration
   *  whose first allocation alone crosses the cap never
   *  starts (FIX-SPEC-SHADOW-BUDGET). */
  canSpeculate(nowMs: number, shadowBytes: number, specBusyEstimateMs: number, prospectiveShadowBytes = 0): { ok: boolean; reason: string } {
    if (this.latchReason !== null) return { ok: false, reason: `latched:${this.latchReason}` };
    if (nowMs < this.stoppedUntilMs) return { ok: false, reason: 'miss-rate-cooldown' };
    if (shadowBytes + prospectiveShadowBytes > SPEC_SHADOW_VRAM_CAP_BYTES) return { ok: false, reason: 'shadow-vram-cap' };
    if (this.quiet >= SPEC_QUIET_FRAMES) return { ok: false, reason: 'input-quiet' };
    if (this.idleWindow.length < SPEC_IDLE_MIN_SAMPLES) return { ok: false, reason: 'idle-window-warming' };
    const idleP50 = p50Of(this.idleWindow);
    if (idleP50 === null) return { ok: false, reason: 'idle-unknown' };
    const need = Math.max(SPEC_IDLE_FLOOR_MS, specBusyEstimateMs);
    if (idleP50 < need) return { ok: false, reason: 'idle-below-cost' };
    return { ok: true, reason: 'ok' };
  }

  snapshot(nowMs: number): SpecMonitorSnapshot {
    const outcomes = this.hits + this.misses;
    return {
      latchedOff: this.latchReason !== null,
      latchReason: this.latchReason,
      inCooldown: nowMs < this.stoppedUntilMs,
      hits: this.hits,
      misses: this.misses,
      discards: this.discards,
      promotions: this.promotions,
      hitRate: outcomes > 0 ? this.hits / outcomes : null,
      missRateWindow: this.missWindow.length > 0
        ? this.missWindow.filter((h) => !h).length / this.missWindow.length
        : null,
      idleP50Ms: p50Of(this.idleWindow),
      idleSamples: this.idleWindow.length,
      quietFrames: this.quiet,
      lastSpecBusyMs: this.lastSpecBusyMs,
    };
  }
}

// --- Module singleton (the scene wiring + diag surface) ----

const sharedMonitor = new SpecPremiseMonitor();

export function getSpecPremiseMonitor(): SpecPremiseMonitor {
  return sharedMonitor;
}

export interface SpeculationSnapshot {
  constants: {
    idleWindowFrames: number;
    missWindowSteps: number;
    missStopFraction: number;
    stopCooldownMs: number;
    shadowVramCapBytes: number;
    idleFloorMs: number;
    quietFrames: number;
  };
  monitor: SpecMonitorSnapshot;
}

export function getSpeculationSnapshot(nowMs: number): SpeculationSnapshot {
  return {
    constants: {
      idleWindowFrames: SPEC_IDLE_WINDOW_FRAMES,
      missWindowSteps: SPEC_MISS_WINDOW_STEPS,
      missStopFraction: SPEC_MISS_STOP_FRACTION,
      stopCooldownMs: SPEC_STOP_COOLDOWN_MS,
      shadowVramCapBytes: SPEC_SHADOW_VRAM_CAP_BYTES,
      idleFloorMs: SPEC_IDLE_FLOOR_MS,
      quietFrames: SPEC_QUIET_FRAMES,
    },
    monitor: sharedMonitor.snapshot(nowMs),
  };
}

/** Test / remount hygiene: clear the shared monitor. */
export function resetSpeculationState(): void {
  sharedMonitor.reset();
}
