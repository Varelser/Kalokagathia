import type { ParticleConfig, SequenceTransitionEasing } from '../types';
import { shapedKeyProgress, type PresetTransitionShape } from './transitionShape';

/** Number keys that carry an identifier, not a quantity: the
 *  MPM material preset number (U5-1 stage 2, hole 2-a).
 *  Blending two material numbers would run a third,
 *  unselected material midway through a transition, so a
 *  transition switches these once, at the midpoint, and
 *  never blends them. The preset-breeding crossover applies
 *  the same rule (lib/presetBreeding.ts). */
export const NON_INTERPOLATED_NUMBER_KEYS: ReadonlySet<string> = new Set([
  'gpgpuMpmMaterialPreset',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function interpolateValue(fromValue: unknown, toValue: unknown, progress: number): unknown {
  if (typeof fromValue === 'number' && typeof toValue === 'number') {
    return fromValue + (toValue - fromValue) * progress;
  }

  if (Array.isArray(fromValue) && Array.isArray(toValue)) {
    // Verified review S8 #10: scanning to the longer length and
    // letting missing elements fall back to the other side broke
    // both endpoints — progress 0 picked up elements that exist
    // only in `to`, and progress 1 kept the tail of `from`. The
    // result takes the length of the side the discrete switch
    // below would pick (from before 0.5, to from 0.5 on): the
    // shared prefix interpolates element-wise and the tail is
    // taken verbatim from the owning side, so progress 0 is
    // exactly `from` and progress 1 is exactly `to`.
    const sharedLength = Math.min(fromValue.length, toValue.length);
    const resultLength = progress < 0.5 ? fromValue.length : toValue.length;
    return Array.from({ length: resultLength }, (_, index) => (
      index < sharedLength
        ? interpolateValue(fromValue[index], toValue[index], progress)
        : (progress < 0.5 ? fromValue[index] : toValue[index])
    ));
  }

  if (isPlainObject(fromValue) && isPlainObject(toValue)) {
    const keys = new Set([...Object.keys(fromValue), ...Object.keys(toValue)]);
    return Array.from(keys).reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = NON_INTERPOLATED_NUMBER_KEYS.has(key)
        ? (progress < 0.5 ? (fromValue[key] ?? toValue[key]) : (toValue[key] ?? fromValue[key]))
        : interpolateValue(fromValue[key], toValue[key], progress);
      return acc;
    }, {});
  }

  return progress < 0.5 ? (fromValue ?? toValue) : (toValue ?? fromValue);
}

export function interpolateConfig(fromConfig: ParticleConfig, toConfig: ParticleConfig, progress: number): ParticleConfig {
  return interpolateValue(fromConfig, toConfig, progress) as ParticleConfig;
}

/**
 * Shaped preset morph (Phase AW, lib/transitionShape.ts): each
 * top-level key advances on its own shaped progress (its whole
 * subtree follows its window, so a key's value morphs as a
 * unit); the per-value interpolation itself is the legacy
 * interpolateValue verbatim. 'crossfade' delegates to
 * interpolateConfig, so the default morph is bit-identical.
 */
export function interpolateConfigShaped(
  fromConfig: ParticleConfig,
  toConfig: ParticleConfig,
  progress: number,
  shape: PresetTransitionShape,
): ParticleConfig {
  if (shape === 'crossfade') return interpolateConfig(fromConfig, toConfig, progress);
  const from = fromConfig as unknown as Record<string, unknown>;
  const to = toConfig as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const keyProgress = shapedKeyProgress(shape, key, progress);
    out[key] = NON_INTERPOLATED_NUMBER_KEYS.has(key)
      ? (keyProgress < 0.5 ? (from[key] ?? to[key]) : (to[key] ?? from[key]))
      : interpolateValue(from[key], to[key], keyProgress);
  }
  return out as unknown as ParticleConfig;
}

function easeInOutCubic(progress: number) {
  return progress < 0.5
    ? 4 * progress * progress * progress
    : 1 - Math.pow(-2 * progress + 2, 3) / 2;
}

export function applyTransitionEasing(progress: number, easing: SequenceTransitionEasing) {
  switch (easing) {
    case 'linear':
      return progress;
    case 'ease-in':
      return progress * progress * progress;
    case 'ease-out':
      return 1 - Math.pow(1 - progress, 3);
    case 'ease-in-out':
    default:
      return easeInOutCubic(progress);
  }
}
