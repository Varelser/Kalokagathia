import type { ParticleConfig, SequenceDriveMode, SequenceDriveStrengthMode, SequenceTransitionEasing, SynthScale } from '../types';
import { DEFAULT_CONFIG } from './appStateConfigDefaults';
import { resolveSceneParticleMaterial } from './gpgpuParticleMaterials';



const DEFAULT_SYNTH_PATTERN = DEFAULT_CONFIG.synthPattern;

const SYNTH_SCALE_INTERVALS: Record<SynthScale, number[]> = {
  'minor-pentatonic': [0, 3, 5, 7, 10],
  'natural-minor': [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
};

/**
 * REVIEW2-ZOOM-FIX: the canonical range for config.cameraDistance.
 * Before this unit every zoom path kept its own range (rail
 * 10..5200, slider 0..5000, OrbitControls radius 10..5200,
 * normalizeConfig unbounded — a share link could carry -50 or
 * 99999 straight into the live config). The config value is now
 * the single source: every entry path (share links, project
 * loads, preset loads, the rail, the slider, sequence tracks)
 * funnels through normalizeConfig, which clamps to this range,
 * and the controls / display ranges are derived from it
 * (OrbitControls radius = distance + 200, ortho zoom =
 * 1500 / distance — see components/AppScene.tsx and
 * lib/hudState.ts).
 */
export const CAMERA_DISTANCE_MIN = 10;
export const CAMERA_DISTANCE_MAX = 5000;

export function clampCameraDistance(value: number): number {
  return Math.min(CAMERA_DISTANCE_MAX, Math.max(CAMERA_DISTANCE_MIN, value));
}

export const DEFAULT_SEQUENCE_EASING: SequenceTransitionEasing = 'ease-in-out';
export const DEFAULT_SEQUENCE_DRIVE_MODE: SequenceDriveMode = 'inherit';
export const DEFAULT_SEQUENCE_DRIVE_STRENGTH_MODE: SequenceDriveStrengthMode = 'inherit';
export const DEFAULT_SEQUENCE_DRIVE_MULTIPLIER = 1;

export function normalizeSynthPattern(candidate: unknown): number[] {
  if (!Array.isArray(candidate)) return [...DEFAULT_SYNTH_PATTERN];

  return Array.from({ length: DEFAULT_SYNTH_PATTERN.length }, (_, index) => {
    const value = candidate[index];
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.min(15, Math.round(value)))
      : DEFAULT_SYNTH_PATTERN[index];
  });
}

export function resolveSynthSemitoneOffset(scale: SynthScale, degree: number) {
  const intervals = SYNTH_SCALE_INTERVALS[scale] ?? SYNTH_SCALE_INTERVALS['minor-pentatonic'];
  const octave = Math.floor(degree / intervals.length);
  const interval = intervals[degree % intervals.length] ?? 0;
  return interval + octave * 12;
}

export function normalizeParticleContrast<T extends Pick<ParticleConfig, 'particleColor' | 'backgroundColor'>>(config: T): T {
  if (config.particleColor !== config.backgroundColor) {
    return config;
  }

  return {
    ...config,
    backgroundColor: config.particleColor === 'black' ? 'white' : 'black',
  };
}

// ---------------------------------------------------------------------------
// Colour master switch (Layer 1 WP7 Phase A)
//
// Layer 0 decision: colour is an on/off feature and the
// default is OFF — with colour off, the draw must be
// completely identical to the legacy monochrome rendering.
// The colour features each carry their own opt-in key (all
// default off):
//
//   velocity colour   gpgpuVelColorEnabled
//   age colour        gpgpuAgeColorEnabled
//   gradient          gpgpuGradEnabled
//   attribute colour  gpgpuAttrColorEnabled
//   group colour      gpgpuGroupColorEnabled
//   cluster colour    gpgpuRigidClusterColorEnabled
//   aux inherit mix   gpgpuAuxInheritColor (> 0 is active)
//
// The slot inheritance rates (GS-03 gap 2: gpgpuAuxInherit-
// Slot0Mix / Slot1Mix / Slot2Mix) are NOT colour features
// and are never rewritten here, but their priority is fixed
// by the same resolution order: they take effect only
// through the inheritance colour read (auxInheritSlotMix-
// Active in lib/auxInherit.ts requires the colour mix
// active), so with the master off — which forces
// gpgpuAuxInheritColor to 0 — the rates are inert, and with
// gpgpuAuxInheritSlots at 0 (no inheritance texture) they
// are inert regardless of the master.
//
// The master key gpgpuColorMasterEnabled sits in front of
// all of them HERE, in the config resolution layer — not
// inside the shader builders — so a resolved config with
// the master off is indistinguishable from a config that
// never opted into colour: every downstream predicate,
// resolver and uniform sync reads the feature keys off and
// the generated draw strings stay the stock ones
// byte-identically. The single-colour tints (gpgpuColor,
// gpgpuAuxColor, gpgpuAux2Color) are NOT colour features
// and are never touched by this resolution.

/** The colour-feature keys the master switch gates. */
export const COLOR_MASTER_FEATURE_KEYS = [
  'gpgpuVelColorEnabled',
  'gpgpuAgeColorEnabled',
  'gpgpuGradEnabled',
  'gpgpuNodeColorEnabled',
  'gpgpuAttrColorEnabled',
  'gpgpuGroupColorEnabled',
  'gpgpuRigidClusterColorEnabled',
  'gpgpuSplatSh1Enabled',
  'gpgpuAuxInheritColor',
] as const satisfies readonly (keyof ParticleConfig)[];

export function colorMasterEnabled(
  config: Pick<ParticleConfig, 'gpgpuColorMasterEnabled'>,
): boolean {
  return config.gpgpuColorMasterEnabled === true;
}

/**
 * Resolve the colour master switch: master ON returns the
 * config untouched (every feature keeps its own key's
 * meaning, exactly as before this switch existed); master
 * OFF returns a config whose colour features are all off —
 * the feature booleans false and the aux inheritance colour
 * mix 0 — regardless of the individual keys' values. When
 * every feature is already off the input is returned as-is,
 * so the default configuration resolves to itself.
 */
export function resolveColorMaster(config: ParticleConfig): ParticleConfig {
  if (colorMasterEnabled(config)) return config;
  // MED-26 (verified review S8 #7): the gated set is derived from
  // COLOR_MASTER_FEATURE_KEYS — the published list previously
  // named only seven keys while this function gated nine (node
  // colour and splat SH1 were missing from the list), and the
  // registry loader carried a third, divergent copy.
  const anyOn = COLOR_MASTER_FEATURE_KEYS.some((k) => (k === 'gpgpuAuxInheritColor'
    ? config.gpgpuAuxInheritColor > 0
    : config[k] === true));
  if (!anyOn) return config;
  const offPatch: Record<string, unknown> = {};
  for (const k of COLOR_MASTER_FEATURE_KEYS) {
    offPatch[k] = k === 'gpgpuAuxInheritColor' ? 0 : false;
  }
  return { ...config, ...(offPatch as Partial<ParticleConfig>) };
}

/**
 * Monochrome Fast Path eligibility (Area 3, Phase 3A —
 * design: kalokagathia-pro/AREA3_PHASE3A_IMPL_DESIGN.md).
 *
 * The splat draw's colour branches (attribute colour drive
 * and columns DC colour) are live only while the colour
 * master is on: the supply resolves both drives from the
 * master-resolved config, so with the master off they are
 * guaranteed inactive and the splat's colour is exactly its
 * single tint. In exactly that state the draw may use the
 * specialised monochrome variant (buildSplatVert's
 * monochromeFastPath), whose output is the tint's Rec.709
 * luminance — equal to the colour path's luminance by
 * linearity. No new persistent key: eligibility is derived
 * from the existing master and splat keys, so the key
 * fingerprint does not move.
 *
 * GS-15 branch: within this eligible state, when the
 * columns payload carries a per-splat shY (file ingest
 * only), the variant is the SH sub-variant instead — its
 * output is the per-splat Y = shY * SH_DEGREE_0_BASIS + 0.5
 * rather than the tint's luminance. Payload presence is
 * not a config fact, so that half of the branch is the
 * predicate splatColumnsShYActive in
 * lib/gpgpuSplatColumns.ts (next to splatColumnsColorActive;
 * this layer cannot import the columns store without a
 * cycle), and the draw assets compose the two halves.
 */
export function splatFastPathEligible(
  config: Pick<ParticleConfig, 'gpgpuColorMasterEnabled' | 'gpgpuSplatEnabled'>,
): boolean {
  return config.gpgpuSplatEnabled === true && !colorMasterEnabled(config);
}

/**
 * GS-03 gap closure, unit 2 (stage B): the Aux-side REP is
 * seeded from the stage-A lineage snapshot, so its enabling
 * key cannot stand alone — wherever gpgpuAuxRulesEnabled is
 * on, gpgpuAuxLineageEnabled is resolved on with it (the
 * seed's source). A config with the rules key off is
 * returned untouched, and an already-satisfied config is
 * returned as-is. The runtime applies the same resolution
 * at its allocation point (useGpgpuRuntime), so the lineage
 * targets exist for every config view that has the rules
 * key on.
 */
export function resolveAuxRulesLineage(config: ParticleConfig): ParticleConfig {
  // "On" is a finite non-zero number — the reading auxRep
  // applies (`!== 0`) — but an absent or non-finite rules key
  // must not force the lineage on: the old guard treated
  // anything that was not === 0 (undefined, NaN) as "on"
  // (FIX-S8-NORMALIZE).
  const rulesOn =
    typeof config.gpgpuAuxRulesEnabled === 'number' &&
    Number.isFinite(config.gpgpuAuxRulesEnabled) &&
    config.gpgpuAuxRulesEnabled !== 0;
  if (!rulesOn || config.gpgpuAuxLineageEnabled === 1) {
    return config;
  }
  return { ...config, gpgpuAuxLineageEnabled: 1 };
}

export function normalizeConfig(candidate: Partial<ParticleConfig> | null | undefined): ParticleConfig {
  const merged = { ...DEFAULT_CONFIG, ...(candidate ?? {}) } as ParticleConfig;
  // Validate the merged values against DEFAULT_CONFIG, whose
  // value types are the schema: an array default requires an
  // array, a number default requires a finite number, and a
  // boolean / string default requires the same type. Anything
  // else — a wrong type, NaN / Infinity, an explicit undefined
  // overwriting the default — falls back to the default. The
  // old body only re-checked the hand-listed array keys and
  // let every scalar through untouched (FIX-S8-NORMALIZE).
  // Null defaults (the route-from keys) and the one object
  // default (gpgpuCustomForceCtrlValues) have no scalar
  // contract to validate against and keep the merged value.
  const mergedRecord = merged as unknown as Record<string, unknown>;
  const defaultRecord = DEFAULT_CONFIG as unknown as Record<string, unknown>;
  for (const key of Object.keys(defaultRecord)) {
    const defaultValue = defaultRecord[key];
    const value = mergedRecord[key];
    if (Array.isArray(defaultValue)) {
      mergedRecord[key] = Array.isArray(value) ? [...value] : [...defaultValue];
    } else if (typeof defaultValue === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) mergedRecord[key] = defaultValue;
    } else if (typeof defaultValue === 'boolean' || typeof defaultValue === 'string') {
      if (typeof value !== typeof defaultValue) mergedRecord[key] = defaultValue;
    }
  }
  // gpgpuRigidConvexEnabled is the one boolean-or-enum key (U3-2):
  // its default is boolean false, so the type loop above degrades
  // the string forms ('off' / 'obb' / 'hull') to false, and the Hull
  // mode the UI toggle and the starter presets author would
  // silently fall back to sphere collision. Restore a valid
  // authored value from the candidate here; invalid values keep the
  // default the loop already wrote. resolveRigid
  // (normalizeRigidConvexMode in rigidBodies.ts) stays the single
  // place that maps the value to a mode.
  const convexAuthored = (candidate ?? {}).gpgpuRigidConvexEnabled;
  if (
    convexAuthored === true ||
    convexAuthored === false ||
    convexAuthored === 'off' ||
    convexAuthored === 'obb' ||
    convexAuthored === 'hull'
  ) {
    merged.gpgpuRigidConvexEnabled = convexAuthored;
  }
  // REVIEW2-ZOOM-FIX: range-clamp cameraDistance (see
  // CAMERA_DISTANCE_MIN/MAX above). The validation loop only
  // guarantees a finite number; without this clamp an
  // out-of-range value from a share link or a project file
  // passed straight through.
  merged.cameraDistance = clampCameraDistance(merged.cameraDistance);
  merged.synthPattern = normalizeSynthPattern(merged.synthPattern);
  return resolveSceneParticleMaterial(normalizeParticleContrast(resolveAuxRulesLineage(resolveColorMaster(merged))));
}

export function normalizeSequenceTransitionEasing(value: unknown): SequenceTransitionEasing {
  return value === 'linear' || value === 'ease-in' || value === 'ease-out' || value === 'ease-in-out'
    ? value
    : DEFAULT_SEQUENCE_EASING;
}

export function normalizeSequenceDriveMode(value: unknown): SequenceDriveMode {
  return value === 'inherit' || value === 'on' || value === 'off'
    ? value
    : DEFAULT_SEQUENCE_DRIVE_MODE;
}

export function normalizeSequenceDriveStrengthMode(value: unknown): SequenceDriveStrengthMode {
  return value === 'inherit' || value === 'override'
    ? value
    : DEFAULT_SEQUENCE_DRIVE_STRENGTH_MODE;
}

export function normalizeSequenceDriveStrengthOverride(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(1.5, value))
    : null;
}

export function normalizeSequenceDriveMultiplier(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(2, value))
    : DEFAULT_SEQUENCE_DRIVE_MULTIPLIER;
}
