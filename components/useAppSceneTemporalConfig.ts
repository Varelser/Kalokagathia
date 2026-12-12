import React from 'react';
import type { ParticleConfig } from '../types';
import { applyTemporalProfiles } from '../lib/temporalProfiles';
import { getLayerRuntimeTemporalSnapshot } from '../lib/sceneRenderRouting';
import { applyModulation, resolveModulationSetup, useResolvedModulationSetup } from '../lib/modulation';
import {
  applySequenceTracks,
  getSequenceClockTime,
  subscribeSequenceClock,
  useResolvedSequenceTracks,
} from '../lib/sequenceTracks';
import { diffConfigPatch, getLiveConfigStore } from '../lib/liveConfigOverlay';
import type { AudioLevels } from '../lib/audioControllerTypes';

/**
 * HS-04 D1: the effective config is delivered through the live
 * config overlay (lib/liveConfigOverlay.ts) instead of a fresh
 * object per tick. The evaluation itself is unchanged — the same
 * three pure stages (temporal profiles → modulation → sequence
 * tracks), on the same tick grid (50ms with modulation, 83ms
 * otherwise), with the same inputs — only the delivery changed:
 *
 * - tick / clock / morph-driven evaluations publish a patch to the
 *   overlay store; continuous values mutate the composed config in
 *   place (identity stable, no re-render), structural values bump
 *   the store's structural version, which is what re-renders.
 * - input changes (a new base config, playback toggles, setup
 *   changes) re-evaluate synchronously in the render pass, exactly
 *   like the legacy useMemo did.
 *
 * With nothing active the overlay holds no patch and the composed
 * config is the base config object itself — the legacy identity.
 */
export function useAppSceneTemporalConfig(
  config: ParticleConfig,
  isPlaying: boolean,
  audioRef?: React.MutableRefObject<AudioLevels>,
  isSequencePlaying = false,
) {
  const store = getLiveConfigStore();
  // WP9 Phase C: the config keys sequenceTracks / modulationSetup
  // are authoritative when authored (non-empty string); otherwise
  // the localStorage-backed stores apply, as before.
  const modulation = useResolvedModulationSetup(config.modulationSetup);
  const sequenceTracks = useResolvedSequenceTracks(config.sequenceTracks);

  const hasTemporalAnimation = React.useMemo(() => {
    const layer2Temporal = getLayerRuntimeTemporalSnapshot(config, 2);
    const layer3Temporal = getLayerRuntimeTemporalSnapshot(config, 3);
    return [layer2Temporal, layer3Temporal].some((snapshot) => snapshot.enabled && snapshot.profile !== 'steady' && snapshot.strength > 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- field-grained deps are deliberate: the memo reads only the listed config fields, and a whole-config dep would recompute on every change.
  }, [
    config.layer2Enabled,
    config.layer2TemporalProfile,
    config.layer2TemporalStrength,
    config.layer3Enabled,
    config.layer3TemporalProfile,
    config.layer3TemporalStrength,
  ]);

  // TD §7 face 4: a setup carried in the config (modulationGraph)
  // wins over the local performance setup; '' leaves the local one
  // in charge, exactly as before the key existed.
  const effectiveModulation = React.useMemo(
    () => resolveModulationSetup(config.modulationGraph, modulation),
    [config.modulationGraph, modulation],
  );
  const modulationActive = effectiveModulation.enabled && effectiveModulation.routes.length > 0;
  const ticking = hasTemporalAnimation || modulationActive;

  // Sequence tracks (Phase AN) sit after modulation in the effective
  // layer: the track is the sequence-side final word on its keys.
  // With an empty track set the evaluation is never called, and
  // outside sequence playback nothing is applied — the legacy path
  // stays byte-identical in both cases.
  const sequenceTracksActive = isSequencePlaying && sequenceTracks.length > 0;

  const temporalTimerRef = React.useRef(0);
  const lastTickTimeRef = React.useRef(0);

  const inputsRef = React.useRef({
    config,
    isPlaying,
    hasTemporalAnimation,
    modulationActive,
    effectiveModulation,
    sequenceTracksActive,
    sequenceTracks,
  });
  inputsRef.current = {
    config,
    isPlaying,
    hasTemporalAnimation,
    modulationActive,
    effectiveModulation,
    sequenceTracksActive,
    sequenceTracks,
  };

  // One evaluation of the legacy three-stage chain, published as a
  // temporal-channel patch. The evaluation base is the app-state
  // config with the morph channel applied (during a morph the app
  // state holds the morph's `from`, and the legacy chain ran on the
  // morph's intermediate config — base ⊕ morph patch is exactly
  // that intermediate).
  const evaluate = React.useCallback(() => {
    const inp = inputsRef.current;
    const morphPatch = store.getChannelPatch('morph');
    const base = Object.keys(morphPatch).length === 0
      ? inp.config
      : ({ ...inp.config, ...morphPatch } as ParticleConfig);
    const { modulationActive, isPlaying } = inp;
    let effective = base;
    if (inp.hasTemporalAnimation) {
      effective = applyTemporalProfiles(effective, lastTickTimeRef.current, isPlaying);
    }
    if (modulationActive && isPlaying) {
      effective = applyModulation(effective, inp.effectiveModulation, lastTickTimeRef.current, audioRef?.current);
    }
    if (inp.sequenceTracksActive) {
      effective = applySequenceTracks(effective, inp.sequenceTracks, getSequenceClockTime());
    }
    store.setChannelPatch('temporal', diffConfigPatch(base, effective));
  }, [store, audioRef]);

  // Render pass: keep the store's base current and re-evaluate
  // synchronously when an input changed, like the legacy useMemo.
  const lastInputsRef = React.useRef<typeof inputsRef.current | null>(null);
  const prev = lastInputsRef.current;
  if (
    !prev
    || prev.config !== config
    || prev.isPlaying !== isPlaying
    || prev.hasTemporalAnimation !== hasTemporalAnimation
    || prev.modulationActive !== modulationActive
    || prev.effectiveModulation !== effectiveModulation
    || prev.sequenceTracksActive !== sequenceTracksActive
    || prev.sequenceTracks !== sequenceTracks
  ) {
    lastInputsRef.current = inputsRef.current;
    store.setBaseConfig(config);
    evaluate();
  }

  // Structural changes are the only store events that re-render.
  React.useSyncExternalStore(store.subscribe, store.getStructuralVersion, store.getStructuralVersion);

  // Tick loop: same rAF cadence and interval gating as the legacy
  // setState loop; a tick whose gate passes evaluates and publishes.
  React.useEffect(() => {
    if (!ticking) {
      lastTickTimeRef.current = 0;
      temporalTimerRef.current = 0;
      evaluate();
      return;
    }
    const intervalMs = modulationActive ? 50 : 83;
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      if (!last || now - last >= intervalMs) {
        last = now;
        temporalTimerRef.current = now / 1000;
        lastTickTimeRef.current = now / 1000;
        evaluate();
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [ticking, modulationActive, evaluate]);

  // Sequence clock publishes drive sequence-track evaluations
  // (the legacy path re-rendered on every publish via
  // useSequenceClockTime; the values are the same, the re-render
  // is now gated on structural change only).
  React.useEffect(() => {
    if (!sequenceTracksActive) return;
    evaluate();
    return subscribeSequenceClock(() => evaluate());
  }, [sequenceTracksActive, evaluate]);

  // A morph publish moves the temporal evaluation base: re-evaluate
  // so temporal values track the morph's intermediate config at
  // frame rate, as they did when the morph drove renders directly.
  const lastMorphVersionRef = React.useRef(store.getPatchVersion('morph'));
  React.useEffect(() => store.subscribe(() => {
    const version = store.getPatchVersion('morph');
    if (version !== lastMorphVersionRef.current) {
      lastMorphVersionRef.current = version;
      evaluate();
    }
  }), [store, evaluate]);

  // On unmount the temporal channel must not leak into a later
  // mount of the scene.
  React.useEffect(() => () => {
    store.setChannelPatch('temporal', {});
  }, [store]);

  return store.getComposedConfig() ?? config;
}
