import type { ParticleConfig } from '../types';
import { normalizeConfig } from './appStateConfigNormalization';

// R1 H-2: configs that arrive from outside (share links #c= / #p=,
// catalog records) are normalized before they reach applyConfigMorph,
// and any exception from normalizing or applying is contained here
// instead of escaping from a useEffect (which, with no boundary,
// white-screens the app on every reload of the same URL hash).
// Returns true when applied, false when it failed (onFailure gets the reason).
export function safeApplySharedConfig(
  rawConfig: unknown,
  apply: (config: ParticleConfig) => void,
  onFailure?: (reason: string) => void,
): boolean {
  try {
    if (rawConfig === null || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
      throw new Error('config is not an object');
    }
    apply(normalizeConfig(rawConfig as Partial<ParticleConfig>));
    return true;
  } catch (error) {
    try {
      onFailure?.(error instanceof Error ? error.message : String(error));
    } catch {
      /* notification must never throw */
    }
    return false;
  }
}
