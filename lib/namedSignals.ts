import { isValidOscAddress, oscValueToRatio } from './oscControl';

/**
 * Named external signals (U7-7 E stage 2).
 *
 * The latest value of every named signal that reached the app, keyed
 * by the signal's own name (its OSC address). The OSC section feeds
 * this store with each numeric message it receives, next to — not
 * instead of — its address -> parameter assignments, and the
 * modulation engine reads it back by name (the 'signal' source kind
 * in lib/modulation.ts). Nothing here writes the config, so a named
 * signal drives a route without a catalogued parameter in between.
 *
 * Value convention: exactly the OSC one (oscValueToRatio) — negative
 * values are 0, values up to 1 pass through, larger ones are read on
 * the 0..127 scale and clamped to 1.
 *
 * Silence: a value older than 1 s counts as "no signal" and reads 0,
 * the discipline of lib/noiseLink.ts, so a dead sender can never
 * leave a parameter stuck mid-air. The name itself stays listed (in
 * memory only) so it can still be picked after the sender stopped.
 */

/** A value older than this is treated as "no signal". */
export const NAMED_SIGNAL_STALE_MS = 1000;
/** Names longer than this are neither stored nor kept in a route. */
export const NAMED_SIGNAL_NAME_MAX_LENGTH = 256;
/** Distinct names kept; the one received longest ago is dropped first. */
export const NAMED_SIGNAL_MAX_NAMES = 256;

export function isNamedSignalName(name: unknown): name is string {
  return isValidOscAddress(name) && name.length <= NAMED_SIGNAL_NAME_MAX_LENGTH;
}

interface NamedSignalEntry {
  value01: number;
  receivedAtMs: number;
}

export class NamedSignalStore {
  /** Insertion order is reception order: re-received names move last. */
  private readonly entries = new Map<string, NamedSignalEntry>();

  /** Record one received raw value. Returns false when it is unusable. */
  note(name: unknown, rawValue: unknown, nowMs: number): boolean {
    if (!isNamedSignalName(name)) return false;
    if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) return false;
    this.entries.delete(name);
    this.entries.set(name, { value01: oscValueToRatio(rawValue), receivedAtMs: nowMs });
    if (this.entries.size > NAMED_SIGNAL_MAX_NAMES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    return true;
  }

  /** Whether the named signal has a value no older than the stale limit. */
  isLive(name: string, nowMs: number): boolean {
    const entry = this.entries.get(name);
    return entry !== undefined && nowMs - entry.receivedAtMs <= NAMED_SIGNAL_STALE_MS;
  }

  /** Current value in 0..1; unknown and stale names read 0. */
  getValue(name: string, nowMs: number): number {
    const entry = this.entries.get(name);
    return entry && nowMs - entry.receivedAtMs <= NAMED_SIGNAL_STALE_MS ? entry.value01 : 0;
  }

  /** Every name received so far, sorted, stale ones included. */
  getNames(): string[] {
    return [...this.entries.keys()].sort();
  }

  clear(): void {
    this.entries.clear();
  }
}

const sharedStore = new NamedSignalStore();

export function noteNamedSignal(name: unknown, rawValue: unknown, nowMs: number = Date.now()): boolean {
  return sharedStore.note(name, rawValue, nowMs);
}

export function getNamedSignalValue(name: string, nowMs: number = Date.now()): number {
  return sharedStore.getValue(name, nowMs);
}

export function isNamedSignalLive(name: string, nowMs: number = Date.now()): boolean {
  return sharedStore.isLive(name, nowMs);
}

export function getNamedSignalNames(): string[] {
  return sharedStore.getNames();
}

/** Forget every received signal (tests). */
export function clearNamedSignals(): void {
  sharedStore.clear();
}
