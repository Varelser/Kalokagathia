import type { ParticleConfig } from '../types';
import { PARAMETER_CATALOG } from './parameterCatalog';

/**
 * Live config overlay (HS-04 D1 receptacle, shared with D2).
 *
 * Time-driven config changes (temporal profiles / modulation /
 * sequence tracks in D1, preset morphs in D2) used to be delivered
 * by building a brand-new effective config object on every tick and
 * pushing it through React state, which re-rendered the whole scene
 * tree and defeated every identity-keyed memo downstream (HS-04).
 *
 * This module is the receptacle that replaces that delivery path:
 *
 * - Writers publish a *patch* per channel: the set of fields whose
 *   current effective value differs from the channel's composition
 *   base. Patches are replaced wholesale on every publish, so a
 *   field whose override ends simply drops out of the patch and the
 *   composed value falls back to the next channel / the base config.
 * - The store composes `base ⊕ morph ⊕ temporal` into one live
 *   config object. Fields are split into two channels by nature:
 *   - **continuous** fields (plain numbers consumed as uniforms /
 *     per-frame parameters) are mutated in place on the composed
 *     object. The object's identity is stable, so identity-keyed
 *     memos keep hitting, while per-frame readers (useFrame) see
 *     the current value on the very object they already hold.
 *   - **structural** fields (anything a render body can branch on:
 *     counts and other integer-stepped values, non-number values,
 *     and an explicit render-read set) replace the composed object
 *     (new identity) when — and only when — their composed value
 *     actually changes, which re-renders exactly like the legacy
 *     path did for those values.
 * - Composition order matches the legacy evaluation order: the app
 *   state config is the base, the morph channel overrides it, and
 *   the temporal channel (whose values are *evaluated on* the
 *   morph-composited base) overrides both.
 *
 * The store is a module-level singleton, following the sequence
 * clock store precedent in lib/sequenceTracks.ts. It holds no
 * React state; hooks subscribe for structural-version changes.
 */

export type LiveConfigChannel = 'morph' | 'temporal';

const CHANNEL_ORDER: readonly LiveConfigChannel[] = ['morph', 'temporal'];

/**
 * Layer-prefixed suffixes the temporal profiles write with
 * `round: true` (integer-valued by construction). Verified against
 * lib/temporalProfilesLayer.ts by the D1 field-inventory test —
 * the set of round-written suffixes in the source must equal this
 * set, and every field the apply functions actually write on the
 * preset corpus must be covered by the classification below.
 */
const STRUCTURAL_LAYER_SUFFIXES: ReadonlySet<string> = new Set([
  'Count',
  'GrowthBranches',
  'PatchResolution',
  'DepositionBands',
]);

/**
 * Fields AppScene's render body (or an identity-keyed memo in it)
 * reads for mount conditions / camera wiring, whose catalog step
 * is fractional — a stale composed value would change what is
 * mounted, so they are structural regardless of step. Camera keys
 * are the sequence-track supplements (not catalog entries): the
 * render body feeds them to the camera mount / ortho zoom wiring.
 */
const EXPLICIT_STRUCTURAL_KEYS: ReadonlySet<string> = new Set([
  'gpgpuDepthOcclusion',
  'gpgpuShadowMapStrength',
  'cameraDistance',
  'manualRotationX',
  'manualRotationY',
  'manualRotationZ',
]);

const CATALOG_STEP_BY_KEY = new Map<string, number>();
for (const entry of PARAMETER_CATALOG) {
  if (!CATALOG_STEP_BY_KEY.has(entry.key)) CATALOG_STEP_BY_KEY.set(entry.key, entry.step);
}

/**
 * Channel classification for one field value. Conservative by
 * construction: anything that is not provably a plain continuous
 * number is structural. A continuous misclassification would let a
 * render body read a stale value; a structural misclassification
 * only costs a re-render.
 *
 * Layer-prefixed fields are the one place an unlisted key is
 * continuous: their complete time-writable set is enumerable —
 * temporal profiles write only the suffixes in the
 * temporalProfilesLayer source (integer-valued ones always with
 * `round: true`), and modulation / sequence tracks can only reach
 * layer fields through the parameter catalog, whose step then
 * decides. A layer suffix in neither set cannot be written by any
 * time source at all.
 */
export function isStructuralLiveField(key: string, value: unknown): boolean {
  if (typeof value !== 'number') return true;
  if (EXPLICIT_STRUCTURAL_KEYS.has(key)) return true;
  if (key.startsWith('layer2') || key.startsWith('layer3')) {
    if (STRUCTURAL_LAYER_SUFFIXES.has(key.slice(6))) return true;
    const layerStep = CATALOG_STEP_BY_KEY.get(key);
    return layerStep !== undefined && layerStep >= 1;
  }
  const step = CATALOG_STEP_BY_KEY.get(key);
  if (step === undefined) return true;
  return step >= 1;
}

type Patch = Readonly<Record<string, unknown>>;

const EMPTY_PATCH: Patch = {};

export class LiveConfigStore {
  private base: ParticleConfig | null = null;
  private patches: Record<LiveConfigChannel, Patch> = { morph: EMPTY_PATCH, temporal: EMPTY_PATCH };
  private patchVersions: Record<LiveConfigChannel, number> = { morph: 0, temporal: 0 };
  private composed: ParticleConfig | null = null;
  private composedKeys = new Set<string>();
  private structuralSnapshot = new Map<string, unknown>();
  private structuralVersion = 0;
  private listeners = new Set<() => void>();

  /**
   * The app-state config (composition base). Called by the owner
   * hook on every render. Never notifies: a base change only
   * happens while the owner is already rendering (that is how the
   * new base arrived), and the owner reads the recomposed config
   * fresh in the same pass.
   */
  setBaseConfig(config: ParticleConfig): void {
    if (this.base === config) return;
    this.base = config;
    this.recompose();
  }

  getBaseConfig(): ParticleConfig | null {
    return this.base;
  }

  /** Replace one channel's patch wholesale and recompose. */
  setChannelPatch(channel: LiveConfigChannel, patch: Patch): void {
    this.patches[channel] = patch;
    this.patchVersions[channel] += 1;
    if (this.recompose()) this.structuralVersion += 1;
    // Patch publishes can matter to other subscribers (e.g. the
    // temporal evaluation re-runs when the morph patch moves) even
    // when no structural value changed, so always notify; React
    // subscribers gate re-renders on the structural version.
    this.notify();
  }

  getChannelPatch(channel: LiveConfigChannel): Patch {
    return this.patches[channel];
  }

  getPatchVersion(channel: LiveConfigChannel): number {
    return this.patchVersions[channel];
  }

  /** The composed live config. Identity is stable while only continuous values move. */
  getComposedConfig(): ParticleConfig | null {
    return this.composed;
  }

  getStructuralVersion = (): number => this.structuralVersion;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }

  /** Rebuild / mutate the composed config. Returns true when a structural value changed. */
  private recompose(): boolean {
    const base = this.base;
    if (!base) {
      this.composed = null;
      this.composedKeys.clear();
      this.structuralSnapshot.clear();
      return false;
    }
    const patchTotal = CHANNEL_ORDER.reduce((n, ch) => n + Object.keys(this.patches[ch]).length, 0);
    if (patchTotal === 0) {
      // Legacy identity: with no live overrides the composed
      // config IS the base config object.
      if (this.composed !== base) {
        this.composed = base;
        this.composedKeys = new Set(Object.keys(base));
        this.structuralSnapshot = this.snapshotStructural(base as unknown as Record<string, unknown>);
        return true;
      }
      return false;
    }
    const next: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
    for (const ch of CHANNEL_ORDER) Object.assign(next, this.patches[ch]);

    let structuralChanged = this.composed === null || this.composed === base;
    if (!structuralChanged) {
      const keys = new Set<string>([...this.structuralSnapshot.keys(), ...Object.keys(next)]);
      for (const key of keys) {
        const value = next[key];
        if (isStructuralLiveField(key, value) && !Object.is(value, this.structuralSnapshot.get(key))) {
          structuralChanged = true;
          break;
        }
      }
    }

    if (structuralChanged || !this.composed || this.composed === base) {
      this.composed = next as unknown as ParticleConfig;
      this.composedKeys = new Set(Object.keys(next));
      this.structuralSnapshot = this.snapshotStructural(next);
      return true;
    } else {
      // Continuous-only move: mutate the live object in place so
      // per-frame readers see current values and identity-keyed
      // memos keep hitting.
      const live = this.composed as unknown as Record<string, unknown>;
      for (const key of this.composedKeys) {
        if (!(key in next)) delete live[key];
      }
      Object.assign(live, next);
      this.composedKeys = new Set(Object.keys(next));
      return false;
    }
  }

  private snapshotStructural(source: Record<string, unknown>): Map<string, unknown> {
    const snapshot = new Map<string, unknown>();
    for (const key of Object.keys(source)) {
      if (isStructuralLiveField(key, source[key])) snapshot.set(key, source[key]);
    }
    return snapshot;
  }
}

const sharedStore = new LiveConfigStore();

export function getLiveConfigStore(): LiveConfigStore {
  return sharedStore;
}

/**
 * Diff an evaluated config against the base it was evaluated on:
 * the patch is exactly the fields whose values differ (Object.is).
 * Fields the evaluation left untouched stay out of the patch, so
 * lower channels / the base keep showing through.
 */
export function diffConfigPatch(
  base: ParticleConfig,
  evaluated: ParticleConfig,
): Record<string, unknown> {
  if (base === evaluated) return {};
  const patch: Record<string, unknown> = {};
  const baseRec = base as unknown as Record<string, unknown>;
  const evalRec = evaluated as unknown as Record<string, unknown>;
  for (const key of Object.keys(evalRec)) {
    if (!Object.is(evalRec[key], baseRec[key])) patch[key] = evalRec[key];
  }
  return patch;
}

/**
 * Field-wise identity of two channel patches (the same Object.is
 * comparison diffConfigPatch uses to build a patch). Two patches
 * are equal when they carry the same key set with identical values.
 */
export function livePatchesEqual(a: Patch, b: Patch): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const key of aKeys) {
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/**
 * FIX #443 (FIX-RENDER-PHASE-PUBLISH): a channel publish staged
 * during a render pass and flushed after commit.
 *
 * The owner hook evaluates synchronously in its render pass (the
 * legacy useMemo shape), but publishing from there — the store
 * write, the structural-version advance and the synchronous
 * subscriber notification — is what re-entered subscribers
 * mid-render (EXP185: in the modulation state 432 of 459 version
 * advances originated in the render-pass evaluation, and removing
 * only the render-phase publish made both the advances and the
 * React render-phase warning disappear). The evaluation therefore
 * stages its patch here during render, and the hook flushes it
 * from a layout effect (commit phase, before paint):
 *
 * - flush publishes at most once, and only when the staged patch
 *   differs from the channel's currently published patch — a
 *   re-evaluation with an identical result advances nothing and
 *   notifies nobody (design condition 2);
 * - the flush runs after every commit, so a final evaluation that
 *   no tick will ever re-run (e.g. the last boundary crossing
 *   before input stops) is still delivered (design condition 3);
 * - the staged patch stays readable until the flush, so the
 *   rendering pass can read the value-identical preview of the
 *   composed config it would have published (design condition 1).
 *
 * Framework-free on purpose (the preset morph driver precedent):
 * the hook wires stage/flush to its render pass / layout effect,
 * and the delivery semantics are unit-testable without a DOM.
 */
export class DeferredLivePublish {
  private staged: Patch | null = null;

  constructor(
    private readonly store: LiveConfigStore,
    private readonly channel: LiveConfigChannel,
  ) {}

  /** Stage the patch a render-pass evaluation produced. Never touches the store. */
  stage(patch: Patch): void {
    this.staged = patch;
  }

  /** The staged patch, or null when nothing awaits the commit-phase flush. */
  get stagedPatch(): Patch | null {
    return this.staged;
  }

  /**
   * Publish the staged patch if it differs from the channel's
   * current patch. Returns true when a publish happened. Clears
   * the stage either way, so a staged patch is delivered at most
   * once.
   */
  flush(): boolean {
    const patch = this.staged;
    this.staged = null;
    if (patch === null) return false;
    if (livePatchesEqual(patch, this.store.getChannelPatch(this.channel))) return false;
    this.store.setChannelPatch(this.channel, patch);
    return true;
  }
}
