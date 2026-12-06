// B-REM-1 (defect B remainder, 2026-12-06): the notice
// store for the velocity texture-unit priority downgrade.
// The resolution itself lives in the velocity preamble
// (resolveVelocityUnitDowngrade); this store only mirrors
// WHICH classes were dropped for the current config so the
// root layout can show the banner — the downgrade is never
// silent (the design §4.3 discipline the Grains downgrade
// notice established). Class labels are the panel-facing
// names of the dropped additions.
import { useSyncExternalStore } from 'react';
import type { VelocityDowngradeClass } from '../components/gpgpuShaderSimulationVelocityPreamble';

export const VELOCITY_DOWNGRADE_CLASS_LABELS: Record<VelocityDowngradeClass, string> = {
  fx: 'ルール速度効果',
  crowdBehavior: '群衆の振る舞い',
  spawnKin: 'スポーン運動',
  ocean: '海洋',
  flow: 'フローフォース',
  column: '列データ（フィールド／パス）',
  live: 'ライブルール',
};

export interface VelocityUnitDowngradeState {
  active: boolean;
  dropped: VelocityDowngradeClass[];
}

export function velocityUnitDowngradeNotice(state: VelocityUnitDowngradeState): string {
  const names = state.dropped.map((cls) => VELOCITY_DOWNGRADE_CLASS_LABELS[cls]).join('、');
  return `この GPU ではテクスチャユニット上限のため 次の機能を落としています: ${names}`;
}

let state: VelocityUnitDowngradeState = { active: false, dropped: [] };
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((fn) => fn());
}

export function setVelocityUnitDowngrade(dropped: VelocityDowngradeClass[]): void {
  const next: VelocityUnitDowngradeState = { active: dropped.length > 0, dropped };
  if (state.active === next.active
    && state.dropped.length === next.dropped.length
    && state.dropped.every((cls, i) => cls === next.dropped[i])) return;
  state = next;
  emit();
}

export function getVelocityUnitDowngradeState(): VelocityUnitDowngradeState {
  return state;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useVelocityUnitDowngrade(): VelocityUnitDowngradeState {
  return useSyncExternalStore(subscribe, getVelocityUnitDowngradeState, getVelocityUnitDowngradeState);
}
