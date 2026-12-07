import React from 'react';
import type { ParticleConfig } from '../types';
import {
  getErodedTerrainFieldBakeStats,
  isErodedTerrainFieldCurrent,
  rebakeErodedTerrainField,
  terrainFieldSeedFor,
} from '../lib/gpgpuMorphTargets';
import { terrainOptionsFromConfig } from '../lib/terrainDerivedMaps';
import { useT } from '../lib/i18n';

/**
 * Erosion manual rebake + status (Phase 21 stage 4).
 *
 * The erosion bake normally runs lazily on the first consumer that
 * needs the field and is cached under its parameter key. This block
 * adds the two things that were missing: a manual trigger (rebake
 * NOW with the current parameters — the bake is pure, so the
 * result is bit-identical) and a status line (whether the current
 * parameters are baked, how many bakes have run, and how long the
 * last one took). The bake itself stays a single synchronous pass:
 * the button first paints its "baking" state, then runs the bake
 * on a deferred tick so the state is actually visible.
 */
export const ErosionRebakeBlock: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const t = useT();
  const [phase, setPhase] = React.useState<'idle' | 'baking' | 'done'>('idle');
  const [message, setMessage] = React.useState('');
  const [, setTick] = React.useState(0);

  const terrain = terrainOptionsFromConfig(config);
  const fieldSeed = terrainFieldSeedFor(config.gpgpuSeed, terrain.seed);
  const erosionActive = (config.gpgpuMorphTerrainErosionWater ?? 0) > 0 || (config.gpgpuMorphTerrainErosionThermal ?? 0) > 0;
  const current = erosionActive && isErodedTerrainFieldCurrent(terrain, fieldSeed);
  const stats = getErodedTerrainFieldBakeStats();

  // Keep the "current / pending" readout fresh while the panel is
  // open (bakes can also be triggered by scene consumers).
  React.useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 700);
    return () => window.clearInterval(id);
  }, []);

  const rebake = () => {
    if (phase === 'baking') return;
    setPhase('baking');
    setMessage(t('bake.erosion.bakingMessage'));
    window.setTimeout(() => {
      const started = performance.now();
      const field = rebakeErodedTerrainField(terrainOptionsFromConfig(config), terrainFieldSeedFor(config.gpgpuSeed, terrainOptionsFromConfig(config).seed));
      const ms = performance.now() - started;
      if (field) {
        setPhase('done');
        setMessage(t('bake.erosion.doneMessage', { ms: ms.toFixed(1) }));
      } else {
        setPhase('idle');
        setMessage(t('bake.erosion.skippedMessage'));
      }
      setTick((t) => t + 1);
    }, 40);
  };

  return (
    <div className="mt-2">
      <div className="text-[10px] leading-relaxed text-white/60">
        {!erosionActive
          ? t('bake.erosion.statusInactive')
          : current
            ? t('bake.erosion.statusCurrent', { bakes: stats.bakes, lastMs: stats.lastDurationMs.toFixed(1) })
            : t('bake.erosion.statusPending')}
      </div>
      <button
        type="button"
        onClick={rebake}
        disabled={!erosionActive || phase === 'baking'}
        className="mt-1 px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
      >
        {phase === 'baking' ? t('bake.erosion.baking') : t('bake.erosion.rebakeNow')}
      </button>
      {message && <div className="mt-1 text-[10px] leading-relaxed text-white/60">{message}</div>}
    </div>
  );
};
