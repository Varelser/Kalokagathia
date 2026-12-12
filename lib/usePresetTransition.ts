import { Dispatch, MutableRefObject, SetStateAction, useCallback, useEffect, useRef } from 'react';
import type { ParticleConfig, SequenceTransitionEasing } from '../types';
import { applyTransitionEasing, DEFAULT_SEQUENCE_EASING, interpolateConfig, normalizeConfig } from './appState';
import { interpolateConfigShaped } from './appStateInterpolation';
import { bumpGrainsDemConfigEpoch } from './gpgpuGrains';
import { diffConfigPatch, getLiveConfigStore } from './liveConfigOverlay';
import { requestSceneAutoRotationReset } from './sceneAutoRotationReset';
import { resolveTransitionShape } from './transitionShape';

type UsePresetTransitionArgs = {
  config: ParticleConfig;
  setActivePresetId: Dispatch<SetStateAction<string | null>>;
  setConfig: Dispatch<SetStateAction<ParticleConfig>>;
  setIsPresetTransitioning: Dispatch<SetStateAction<boolean>>;
};

/**
 * HS-04 D2: the morph driver. The legacy implementation pushed a
 * freshly interpolated config through app state on every rAF tick
 * (60 commits/second, each re-rendering the whole tree). The driver
 * keeps the same interpolation — same functions, same eased
 * progress from the same rAF timestamps — but delivers it through
 * the live config overlay (lib/liveConfigOverlay.ts, the D1
 * receptacle):
 *
 * - the app-state config stays at the morph's `from` for the whole
 *   morph; each tick publishes the interpolation diff as the
 *   overlay's morph patch, so the composed config the scene reads
 *   equals the legacy per-tick config value-for-value;
 * - completion clears the patch and commits `to` to app state
 *   exactly once;
 * - interruption materializes the current composite (from ⊕ patch,
 *   which is the last tick's interpolated config) into app state
 *   before the interrupting operation proceeds, so the legacy
 *   "next morph starts from the last intermediate" semantics hold;
 * - an instant apply discards the morph without materializing (it
 *   replaces the config wholesale, as before).
 *
 * The driver is framework-free (rAF / clock / setters are injected)
 * so the delivery semantics are unit-testable without a DOM.
 */
export interface PresetMorphDriverDeps {
  commitConfig: (config: ParticleConfig) => void;
  setActivePresetId: (id: string | null) => void;
  setTransitioning: (on: boolean) => void;
  requestFrame: (cb: (now: number) => void) => number;
  cancelFrame: (id: number) => void;
  now: () => number;
  getLatestConfig: () => ParticleConfig;
  setLatestConfig: (config: ParticleConfig) => void;
}

export interface PresetMorphDriver {
  applyInstant: (nextConfig: ParticleConfig, nextPresetId?: string | null) => boolean;
  applyMorph: (
    targetConfig: ParticleConfig,
    durationSeconds: number,
    nextPresetId?: string | null,
    easing?: SequenceTransitionEasing,
  ) => boolean;
  stop: () => void;
  dispose: () => void;
  isMorphing: () => boolean;
}

export function createPresetMorphDriver(deps: PresetMorphDriverDeps): PresetMorphDriver {
  const store = getLiveConfigStore();
  let frameId: number | null = null;
  let morph: { from: ParticleConfig; to: ParticleConfig } | null = null;

  const cancelPendingFrame = () => {
    if (frameId !== null) {
      deps.cancelFrame(frameId);
      frameId = null;
    }
  };

  const clearMorphPatch = () => {
    morph = null;
    store.setChannelPatch('morph', {});
  };

  // The app-state value the legacy path would hold right now:
  // `from` with the current morph patch applied — by construction
  // the last tick's interpolated config.
  const materialize = (): ParticleConfig | null => {
    if (!morph) return null;
    const materialized = { ...morph.from, ...store.getChannelPatch('morph') } as ParticleConfig;
    clearMorphPatch();
    deps.setLatestConfig(materialized);
    deps.commitConfig(materialized);
    return materialized;
  };

  const stop = () => {
    cancelPendingFrame();
    if (morph) materialize();
    deps.setTransitioning(false);
  };

  const applyInstant = (nextConfig: ParticleConfig, nextPresetId: string | null = null) => {
    cancelPendingFrame();
    if (morph) clearMorphPatch();
    deps.setTransitioning(false);
    // Config load: the DEM engine re-initialises its contact
    // history on the next stepped frame (design section 7).
    bumpGrainsDemConfigEpoch();
    // Recipe / link application: restart the scene's accumulated
    // auto-rotation from zero (GS-14 product fix), so the new
    // config does not inherit the previous config's rotation
    // offset - a speed-0 recipe included.
    requestSceneAutoRotationReset();
    deps.commitConfig(normalizeConfig(nextConfig));
    deps.setActivePresetId(nextPresetId);
    return true;
  };

  const applyMorph = (
    targetConfig: ParticleConfig,
    durationSeconds: number,
    nextPresetId: string | null = null,
    easing: SequenceTransitionEasing = DEFAULT_SEQUENCE_EASING,
  ) => {
    // Interrupting a running morph starts the new one from the
    // materialized intermediate, exactly like the legacy
    // stop + latestConfigRef read did.
    const interrupted = morph ? materialize() : null;
    cancelPendingFrame();
    deps.setTransitioning(false);
    // Config load: the DEM engine re-initialises its contact
    // history on the next stepped frame (design section 7).
    bumpGrainsDemConfigEpoch();
    // Recipe / link application: restart the scene's accumulated
    // auto-rotation from zero (GS-14 product fix) at the start of
    // the morph; the morph's own interpolated speeds re-accumulate
    // from there, as decided.
    requestSceneAutoRotationReset();

    const fromConfig = normalizeConfig(interrupted ?? deps.getLatestConfig());
    const toConfig = normalizeConfig(targetConfig);
    const durationMs = Math.max(50, durationSeconds * 1000);
    const startTime = deps.now();

    deps.setActivePresetId(nextPresetId);
    deps.setTransitioning(true);

    // Transition shape (Phase AW): the TARGET config's shape
    // governs the morph; 'crossfade' (the default) takes the
    // legacy interpolateConfig path verbatim.
    const shape = resolveTransitionShape(toConfig.presetTransitionShape);
    morph = { from: fromConfig, to: toConfig };

    const tick = (now: number) => {
      if (!morph) return;
      const linearProgress = Math.min(1, (now - startTime) / durationMs);
      const easedProgress = applyTransitionEasing(linearProgress, easing);

      const interpolated = shape === 'crossfade'
        ? interpolateConfig(fromConfig, toConfig, easedProgress)
        : interpolateConfigShaped(fromConfig, toConfig, easedProgress, shape);
      store.setChannelPatch('morph', diffConfigPatch(fromConfig, interpolated));

      if (linearProgress < 1) {
        frameId = deps.requestFrame(tick);
        return;
      }

      frameId = null;
      clearMorphPatch();
      deps.commitConfig(toConfig);
      deps.setTransitioning(false);
    };

    frameId = deps.requestFrame(tick);
    return true;
  };

  const dispose = () => {
    cancelPendingFrame();
    if (morph) clearMorphPatch();
  };

  return {
    applyInstant,
    applyMorph,
    stop,
    dispose,
    isMorphing: () => morph !== null,
  };
}

export function usePresetTransition({
  config,
  setActivePresetId,
  setConfig,
  setIsPresetTransitioning,
}: UsePresetTransitionArgs) {
  const latestConfigRef = useRef(config);

  useEffect(() => {
    latestConfigRef.current = config;
  }, [config]);

  const driverRef = useRef<PresetMorphDriver | null>(null);
  if (driverRef.current === null) {
    driverRef.current = createPresetMorphDriver({
      commitConfig: (next) => setConfig(next),
      setActivePresetId: (id) => setActivePresetId(id),
      setTransitioning: (on) => setIsPresetTransitioning(on),
      requestFrame: (cb) => requestAnimationFrame(cb),
      cancelFrame: (id) => cancelAnimationFrame(id),
      now: () => performance.now(),
      getLatestConfig: () => latestConfigRef.current,
      setLatestConfig: (next) => {
        latestConfigRef.current = next;
      },
    });
  }
  const driver = driverRef.current;

  useEffect(() => () => {
    driver.dispose();
  }, [driver]);

  const stopPresetTransition = useCallback(() => {
    driver.stop();
  }, [driver]);

  const applyConfigInstant = useCallback((nextConfig: ParticleConfig, nextPresetId: string | null = null) => {
    return driver.applyInstant(nextConfig, nextPresetId);
  }, [driver]);

  const applyConfigMorph = useCallback((
    targetConfig: ParticleConfig,
    durationSeconds: number,
    nextPresetId: string | null = null,
    easing: SequenceTransitionEasing = DEFAULT_SEQUENCE_EASING,
  ) => {
    return driver.applyMorph(targetConfig, durationSeconds, nextPresetId, easing);
  }, [driver]);

  return {
    applyConfigInstant,
    applyConfigMorph,
    latestConfigRef: latestConfigRef as MutableRefObject<ParticleConfig>,
    stopPresetTransition,
  };
}
