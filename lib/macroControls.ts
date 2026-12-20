import type { ParticleConfig } from '../types';

/**
 * Macro controls (Phase 6A of the expression roadmap).
 *
 * A macro is a perceptual, high-level knob defined as data: it maps a
 * normalized position (0..1) onto a set of existing ParticleConfig fields.
 * Applying a macro only writes those underlying fields through the normal
 * config update path, so presets, project files, and serialization are
 * completely unaffected — a macro position is always *derived* from the
 * current config (see getMacroValue), never stored.
 *
 * Each target range is a perceptual sub-range of the field's full slider
 * range, chosen so the whole macro sweep stays usable.
 */
export interface MacroTarget {
  key: keyof ParticleConfig;
  /** Value written when the macro position is 0. */
  from: number;
  /** Value written when the macro position is 1. */
  to: number;
  /** 'log' interpolates geometrically (for counts and scales). */
  scale?: 'linear' | 'log';
  /** Round the written value to this step (for count-like fields). */
  roundTo?: number;
}

export interface MacroDefinition {
  id: string;
  label: string;
  gloss: string;
  lowLabel: string;
  highLabel: string;
  targets: MacroTarget[];
}

export const MACRO_DEFINITIONS: MacroDefinition[] = [
  {
    id: 'density',
    label: 'Density',
    gloss: '密度',
    lowLabel: 'sparse',
    highLabel: 'dense',
    targets: [
      { key: 'layer2Count', from: 200, to: 20000, scale: 'log', roundTo: 50 },
      { key: 'layer3Count', from: 100, to: 12000, scale: 'log', roundTo: 50 },
      { key: 'gpgpuCount', from: 1024, to: 10000000, scale: 'log', roundTo: 1024 },
    ],
  },
  {
    id: 'spread',
    label: 'Spread',
    gloss: '凝集 ⇄ 拡散',
    lowLabel: 'compact',
    highLabel: 'wide',
    targets: [
      { key: 'layer2RadiusScale', from: 0.3, to: 6 },
      { key: 'layer3RadiusScale', from: 0.3, to: 6 },
    ],
  },
  {
    id: 'chaos',
    label: 'Chaos',
    gloss: '秩序 ⇄ 混沌',
    lowLabel: 'ordered',
    highLabel: 'chaotic',
    targets: [
      { key: 'layer2Complexity', from: 0, to: 50 },
      { key: 'layer3Complexity', from: 0, to: 50 },
      { key: 'gpgpuTurbulence', from: 0, to: 1 },
    ],
  },
  {
    id: 'speed',
    label: 'Speed',
    gloss: '速さ',
    lowLabel: 'still',
    highLabel: 'fast',
    targets: [
      { key: 'layer2FlowSpeed', from: 0, to: 8 },
      { key: 'layer3FlowSpeed', from: 0, to: 8 },
      { key: 'gpgpuSpeed', from: 0.1, to: 5 },
      { key: 'rotationSpeedY', from: 0, to: 0.16 },
    ],
  },
  {
    id: 'weight',
    label: 'Weight',
    gloss: '重さ',
    lowLabel: 'buoyant',
    highLabel: 'heavy',
    targets: [
      { key: 'layer2Gravity', from: 0, to: -200 },
      { key: 'layer3Gravity', from: 0, to: -200 },
      { key: 'layer2Resistance', from: 0, to: 0.9 },
      { key: 'layer3Resistance', from: 0, to: 0.9 },
      { key: 'gpgpuGravity', from: 0, to: 2 },
    ],
  },
  {
    id: 'trails',
    label: 'Trails',
    gloss: '残像',
    lowLabel: 'crisp',
    highLabel: 'lingering',
    targets: [
      { key: 'screenPersistenceIntensity', from: 0, to: 0.99 },
      { key: 'layer2Trail', from: 0, to: 0.99 },
      { key: 'layer3Trail', from: 0, to: 0.99 },
    ],
  },
  {
    id: 'burst',
    label: 'Burst',
    gloss: '弾け',
    lowLabel: 'calm',
    highLabel: 'explosive',
    targets: [
      { key: 'layer2Burst', from: 0, to: 1.6 },
      { key: 'layer3Burst', from: 0, to: 1.6 },
      { key: 'screenBurstDrive', from: 0, to: 1.5 },
    ],
  },
  {
    id: 'glow',
    label: 'Glow',
    gloss: '光',
    lowLabel: 'matte',
    highLabel: 'radiant',
    targets: [
      { key: 'particleGlow', from: 0, to: 1.5 },
      { key: 'postBloomIntensity', from: 0, to: 5 },
      { key: 'opacity', from: 0.35, to: 1 },
    ],
  },
];

function interpolate(target: MacroTarget, position: number): number {
  // R1 L-8: a NaN position used to survive Math.min/max and write NaN
  // into the config; treat NaN as 0 (±Infinity still clamp to 0 / 1).
  const t = Number.isNaN(position) ? 0 : Math.min(1, Math.max(0, position));
  let value: number;
  if (target.scale === 'log' && target.from > 0 && target.to > 0) {
    value = Math.exp(Math.log(target.from) + (Math.log(target.to) - Math.log(target.from)) * t);
  } else {
    value = target.from + (target.to - target.from) * t;
  }
  if (target.roundTo) {
    value = Math.round(value / target.roundTo) * target.roundTo;
  }
  return value;
}

function invert(target: MacroTarget, raw: number): number {
  const { from, to } = target;
  if (to === from) return 0;
  if (target.scale === 'log' && from > 0 && to > 0) {
    if (raw <= 0) return 0;
    return (Math.log(raw) - Math.log(from)) / (Math.log(to) - Math.log(from));
  }
  return (raw - from) / (to - from);
}

/** Derive the macro's current position (0..1) from a config. */
export function getMacroValue(config: ParticleConfig, definition: MacroDefinition): number {
  if (definition.targets.length === 0) return 0;
  const sum = definition.targets.reduce((acc, target) => {
    const raw = config[target.key];
    const numeric = typeof raw === 'number' && Number.isFinite(raw) ? raw : target.from;
    return acc + Math.min(1, Math.max(0, invert(target, numeric)));
  }, 0);
  return sum / definition.targets.length;
}

/** Compute the concrete field updates for moving a macro to `position`. */
export function getMacroUpdates(
  definition: MacroDefinition,
  position: number,
): { key: keyof ParticleConfig; value: number }[] {
  return definition.targets.map((target) => ({
    key: target.key,
    value: interpolate(target, position),
  }));
}

/**
 * U1 finding 9/19: a macro position is the plain average of its targets,
 * so it cannot tell "all targets sit on the macro line" from "individual
 * parameters were edited elsewhere" (sheet, preset, project file). This
 * reports both: the same derived position as getMacroValue, plus a
 * `custom` flag that is true when the targets disagree (spread of the
 * un-clamped positions above MACRO_CUSTOM_SPREAD), when a value lies
 * outside its target range (beyond MACRO_CUSTOM_RANGE_TOLERANCE), or when
 * a value is missing / not finite. Pure; getMacroValue is unchanged.
 */
export const MACRO_CUSTOM_SPREAD = 0.1;
export const MACRO_CUSTOM_RANGE_TOLERANCE = 0.02;

export function getMacroState(
  config: ParticleConfig,
  definition: MacroDefinition,
): { position: number; custom: boolean } {
  const position = getMacroValue(config, definition);
  if (definition.targets.length === 0) return { position, custom: false };
  let min = Infinity;
  let max = -Infinity;
  let custom = false;
  for (const target of definition.targets) {
    const raw = config[target.key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      custom = true;
      continue;
    }
    const t = invert(target, raw);
    if (!Number.isFinite(t) || t < -MACRO_CUSTOM_RANGE_TOLERANCE || t > 1 + MACRO_CUSTOM_RANGE_TOLERANCE) {
      custom = true;
    }
    const clamped = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
    if (clamped < min) min = clamped;
    if (clamped > max) max = clamped;
  }
  if (max - min > MACRO_CUSTOM_SPREAD) custom = true;
  return { position, custom };
}

/**
 * U1 finding 4/20: the macro move as ONE patch object instead of one
 * write per target. `isKeyLocked` mirrors the per-key layer-lock check
 * of updateConfig (a locked layer's targets are skipped, exactly as the
 * individual writes would have been), so a patch writes the same keys
 * the sequential writes did — only atomically.
 */
export function buildMacroPatch(
  definition: MacroDefinition,
  position: number,
  isKeyLocked?: (key: keyof ParticleConfig) => boolean,
): Partial<ParticleConfig> {
  const patch: Record<string, number> = {};
  for (const { key, value } of getMacroUpdates(definition, position)) {
    if (isKeyLocked && isKeyLocked(key)) continue;
    patch[key as string] = value;
  }
  return patch as Partial<ParticleConfig>;
}

/** U1 finding 11: compact particle count for the Density HUD (1.2k / 3.4M). */
export function formatParticleCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '—';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(count));
}
