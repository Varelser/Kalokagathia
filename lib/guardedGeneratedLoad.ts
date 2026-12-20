/**
 * R1 M-4: the generated-collection shelf load, with its failure modes
 * handled and the "late result overwrites edits" race closed.
 *
 * Previously App.handleLoadGeneratedPreset awaited fetchCatalogPreset
 * with no try/catch (a reject escaped as an unhandled rejection of the
 * shelf's promise) and applied the fetched config unconditionally after
 * the await, over whatever the visitor had done meanwhile.
 */
import type { ParticleConfig, PresetRecord } from '../types';

export interface GuardedGeneratedLoadDeps {
  presetId: string;
  hasPreset: (id: string) => boolean;
  loadExisting: (id: string) => void;
  fetchPreset: (id: string) => Promise<PresetRecord | null>;
  /** Live config accessor (latestConfigRef.current). */
  getConfig: () => ParticleConfig;
  /** When false the edit guard is skipped (sequence / morph in flight rewrite the config themselves). */
  guardEdits: boolean;
  stopSequencePlayback: () => void;
  warnHeavy: (rec: PresetRecord) => void;
  addToLibrary: (rec: PresetRecord) => void;
  applyInstant: (rec: PresetRecord) => void;
  notify: (notice: { tone: 'success' | 'error'; message: string }) => void;
}

export async function loadGeneratedPresetGuarded(deps: GuardedGeneratedLoadDeps): Promise<boolean> {
  const { presetId } = deps;
  if (deps.hasPreset(presetId)) {
    deps.loadExisting(presetId);
    return true;
  }
  const before = deps.getConfig();
  let rec: PresetRecord | null;
  try {
    rec = await deps.fetchPreset(presetId);
  } catch (error) {
    console.warn('[kalokagathia] generated preset fetch failed:', error);
    deps.notify({ tone: 'error', message: 'プリセットを取得できませんでした。通信状態を確認してください。' });
    return false;
  }
  if (!rec) return false;
  if (deps.guardEdits && deps.getConfig() !== before) {
    // The visitor changed the scene while the fetch was in flight: keep
    // their work, but still make the fetched preset available.
    deps.addToLibrary(rec);
    deps.notify({ tone: 'success', message: `「${rec.name}」を取得しました。作業中のシーンは変更せず、ライブラリへ追加しました。` });
    return true;
  }
  try {
    deps.stopSequencePlayback();
    try { deps.warnHeavy(rec); } catch (error) { console.warn('[kalokagathia] heavy-preset warning failed:', error); }
    deps.addToLibrary(rec);
    deps.applyInstant(rec);
  } catch (error) {
    console.warn('[kalokagathia] generated preset apply failed:', error);
    deps.notify({ tone: 'error', message: 'プリセットを適用できませんでした。' });
    return false;
  }
  return true;
}
