// Dynamic resolution for the LIVE view (Phase CX).
//
// Until now the canvas DPR came from getAdaptiveDprRange()
// (components/AppSceneCameraRig.tsx): a STATIC cap derived from the
// config's performance score — R3F clamps the device pixel ratio into
// that range once, and nothing ever reacts to how fast the machine
// actually renders. This module adds the measured feedback loop
// (adapted from the Abyssal Garden transfer experiment,
// ~/workspace/abyssal-transfer-lab): average the frame time over a
// period, and when the average sits outside the target band, move the
// DPR — down only after TWO consecutive slow periods, back up only
// after a wait that doubles with every downgrade, so the loop settles
// instead of oscillating. WebGL exposes no portable GPU timer here, so
// this uses the frame-time path (the original's no-GPU-timing
// fallback) with the same constants.
//
// Settled values are remembered per PERFORMANCE SIGNATURE (render
// quality + bucketed performance score + GPGPU toggle), not per
// preset id: a preset apply replaces the whole config, and configs
// with similar heaviness share a signature, while slider tweaks that
// do not move the bucket never churn the key. The store is plain
// localStorage, capped at 64 signatures; it is NOT a config key and
// never enters presets, project files or exports.
//
// Hard boundaries:
// - Deterministic renders never see this: the controller component
//   stops feeding while the camera determinism lock is held (the lock
//   the DeterministicRenderManager holds for the whole job), and the
//   export path renders offscreen at the job's own resolution anyway.
// - The DPR never leaves the existing getAdaptiveDprRange() range for
//   the current config, so the static cap stays the outer contract.
// - Canvas resizes are expensive: a new DPR is only APPLIED when it
//   differs from the applied one by >= 0.02, and at most once per
//   measurement period (~0.9 s at 60 fps).
//
// Flicker fix (2026-12-20): on a machine whose frame time sits
// permanently above the slow threshold, the loop above walked the
// DPR down step by step to the range floor, and every boot /
// signature switch re-ran "start at the range maximum, then apply
// the settled floor value" — each application reallocating the
// canvas and every render target, which reads as the whole view
// flickering. Two changes, neither of which lowers the reachable
// resolution (the range itself is untouched):
// - Plan A (session lock): the FIRST determination — a restored
//   settled value applied at mount / retarget, or the loop's first
//   applied decision — fixes the DPR for the rest of the session.
//   The loop keeps measuring and its target keeps tracking the
//   load, but later candidates are learning only: the caller
//   persists them (learnedDpr) as the NEXT launch's starting
//   point, and the canvas does not move again. The one exception
//   is the range itself: if a signature change's range excludes
//   the locked DPR, the applied value is clamped into the range,
//   because the range stays the outer contract.
// - Plan B (session DPR store, bottom of this module): once the
//   controller has determined the session DPR it publishes it, and
//   AppScene uses the published value AS the Canvas dpr prop, so
//   an R3F prop re-application on config-driven re-renders sets
//   exactly the value already applied instead of stomping it back
//   to the range maximum (the prop fight behind the 1.5 <-> 1.0
//   oscillation). Before the first publication the prop is the
//   adaptive range exactly as before.

import type { ParticleConfig } from '../types';
import { getConfigPerformanceScore } from './performanceHints';

export const DYNRES_STORAGE_KEY = 'kalokagathia.dynres.v1';
export const DYNRES_MAX_SIGNATURES = 64;
export const DYNRES_PERIOD_FRAMES = 54;
export const DYNRES_WARMUP_PERIODS = 2;
export const DYNRES_SLOW_MS = 17.6;
export const DYNRES_FAST_MS = 12.5;
export const DYNRES_TARGET_MS = 15;
export const DYNRES_APPLY_EPSILON = 0.02;

/** Signature under which a settled DPR is remembered. Bucketed so
 *  that trivial slider movement does not churn the key. */
export function dynResSignature(config: ParticleConfig): string {
  const score = getConfigPerformanceScore(config);
  const bucket = Math.min(12, Math.round(score * 2) / 2).toFixed(1);
  return `${config.renderQuality}|s${bucket}|g${config.gpgpuEnabled ? 1 : 0}`;
}

export interface DynResStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): DynResStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadDynResSettled(storage: DynResStorage | null = defaultStorage()): Record<string, number> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(DYNRES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0.5 && value <= 4) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveDynResSettled(
  signature: string,
  dpr: number,
  storage: DynResStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const map = loadDynResSettled(storage);
    delete map[signature]; // re-insert: most-recently-settled last
    map[signature] = dpr;
    const keys = Object.keys(map);
    while (keys.length > DYNRES_MAX_SIGNATURES) {
      const oldest = keys.shift()!;
      delete map[oldest];
    }
    storage.setItem(DYNRES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // storage full / unavailable: the loop simply starts from the
    // range maximum next visit, exactly the pre-CX behaviour.
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const quantize = (v: number) => Math.round(v * 100) / 100;

export class DynResController {
  private range: [number, number];
  /** Continuous internal target; `applied` is what the canvas runs at. */
  private target: number;
  applied: number;
  /** Plan A session lock: true once this session's DPR has been
   *  determined (see the module header). While locked, feed()
   *  never returns a value to apply. */
  private locked = false;
  private samples = 0;
  private timeSum = 0;
  private warmupPeriods = DYNRES_WARMUP_PERIODS;
  private badPeriods = 0;
  private goodPeriods = 0;
  private waitPeriods = 3;

  constructor(range: [number, number], initialDpr: number) {
    this.range = range;
    this.target = clamp(initialDpr, range[0], range[1]);
    this.applied = quantize(this.target);
  }

  /** Whether this session's DPR has been determined (Plan A). */
  get sessionLocked(): boolean {
    return this.locked;
  }

  /** The DPR the loop currently points at, whether or not it may
   *  be applied: after the session lock this is the learned value,
   *  which the caller persists as the next launch's starting
   *  point. Before the lock it equals the (quantized) target the
   *  next decision would apply. */
  get learnedDpr(): number {
    return quantize(clamp(this.target, this.range[0], this.range[1]));
  }

  /** Mark the currently applied DPR as this session's determined
   *  value. The caller invokes this when it applies a restored
   *  settled value (at construction / retarget); feed() locks on
   *  its own first applied decision. */
  lockSession(): void {
    this.locked = true;
  }

  /** Retarget on a signature / range change: start from the restored
   *  settled value when one exists, else from the current applied DPR
   *  clamped into the new range. Counters and warmup restart.
   *  Plan A: the lock survives a retarget. While locked, the
   *  restored value only reseeds LEARNING for the new signature —
   *  the applied DPR does not move, except that the new range
   *  still clamps it (the range is the outer contract). */
  retarget(range: [number, number], restoredDpr: number | null): void {
    this.range = range;
    this.target = clamp(restoredDpr ?? this.applied, range[0], range[1]);
    // A restored settled value is applied immediately by the caller
    // (first determination); without one — and always while locked —
    // the applied DPR only moves if the new range excludes it.
    this.applied = quantize(
      restoredDpr !== null && !this.locked ? this.target : clamp(this.applied, range[0], range[1]),
    );
    this.samples = 0;
    this.timeSum = 0;
    this.warmupPeriods = DYNRES_WARMUP_PERIODS;
    this.badPeriods = 0;
    this.goodPeriods = 0;
    this.waitPeriods = 3;
  }

  /** Adopt a DPR that was applied to the canvas externally before
   *  this controller took authority (e.g. R3F resolving the dpr
   *  prop during boot): the core's premise is "start from the
   *  current applied DPR", so an external value that predates the
   *  first decision becomes the starting point instead of being
   *  fought. Counters are untouched. */
  syncApplied(dpr: number): void {
    this.target = clamp(dpr, this.range[0], this.range[1]);
    this.applied = quantize(this.target);
  }

  /** Feed one rendered frame's delta (ms). Returns the DPR to apply
   *  when — and only when — the applied value should change. */
  feed(frameMs: number): number | null {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 250) return null; // tab-switch hiccups are not load
    this.samples += 1;
    this.timeSum += frameMs;
    if (this.samples < DYNRES_PERIOD_FRAMES) return null;
    const avg = this.timeSum / this.samples;
    this.samples = 0;
    this.timeSum = 0;
    if (this.warmupPeriods > 0) {
      this.warmupPeriods -= 1;
      return null;
    }
    if (avg > DYNRES_SLOW_MS) {
      this.goodPeriods = 0;
      this.badPeriods += 1;
      if (this.badPeriods >= 2) {
        this.badPeriods = 0;
        const factor = clamp(Math.sqrt(DYNRES_TARGET_MS / avg), 0.6, 0.95);
        this.target = clamp(this.target * factor, this.range[0], this.range[1]);
        this.waitPeriods = Math.min(this.waitPeriods * 2, 12);
      }
    } else if (avg < DYNRES_FAST_MS) {
      this.badPeriods = 0;
      this.goodPeriods += 1;
      if (this.goodPeriods > this.waitPeriods) {
        this.goodPeriods = 0;
        const factor = Math.min(1.15, Math.sqrt(DYNRES_TARGET_MS / avg));
        this.target = clamp(this.target * factor, this.range[0], this.range[1]);
      }
    } else {
      this.badPeriods = 0;
      this.goodPeriods = 0;
    }
    const candidate = quantize(this.target);
    if (Math.abs(candidate - this.applied) >= DYNRES_APPLY_EPSILON) {
      if (this.locked) {
        // Plan A: the session DPR is already determined. The new
        // candidate is learning only — it stays readable via
        // learnedDpr and the caller persists it for the NEXT
        // launch; the canvas does not move again this session.
        return null;
      }
      this.applied = candidate;
      // The first applied decision determines the session DPR.
      this.locked = true;
      return candidate;
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Session DPR store — Plan B of the flicker fix: the single
// decision-maker for the Canvas dpr prop.
//
// AppScene passes the adaptive DPR RANGE as the Canvas dpr prop,
// and R3F re-applies that prop on config-driven re-renders,
// resolving it against the live devicePixelRatio — back at the
// range's maximum side — which stomped the controller's applied
// DPR; the controller then re-asserted its value, and every
// stomp / re-assert pair reallocated the canvas and all render
// targets (the visible flicker, measured as a 1.5 <-> 1.0
// oscillation). The fix makes the prop itself carry the
// controller's determined value: once the controller publishes a
// DPR here (at its determination points only — a restored settled
// value applied at mount / retarget, the loop's first applied
// decision, or a range clamp of the locked value), AppScene uses
// it as the prop, so a prop re-application sets exactly the value
// already applied and nothing moves. Before the first publication
// the prop is the range exactly as before, and scenes without the
// controller never publish. Publication deliberately does NOT
// happen on syncApplied: pre-determination adoption keeps its
// existing semantics, including following range changes.
// Module scope = page-session scope: a reload starts a fresh
// session and re-decides.
let sessionDpr: number | null = null;
const sessionDprListeners = new Set<() => void>();

export function getDynResSessionDpr(): number | null {
  return sessionDpr;
}

export function publishDynResSessionDpr(dpr: number): void {
  const value = quantize(dpr);
  if (sessionDpr === value) return;
  sessionDpr = value;
  for (const listener of [...sessionDprListeners]) listener();
}

export function subscribeDynResSessionDpr(listener: () => void): () => void {
  sessionDprListeners.add(listener);
  return () => {
    sessionDprListeners.delete(listener);
  };
}
