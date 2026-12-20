/**
 * R1 M-3 / M-9: guards for the boot-time restore of persisted data.
 *
 * The restore used to call normalizeConfig inside a setState updater,
 * which React runs during render: an exception there fails the whole
 * render, and because the data lives in IndexedDB the next load fails in
 * the same place. These helpers keep the risky call out of render and
 * keep the stored data (never delete — copy aside, then tell the user).
 */

export type GuardResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

export function tryRun<T>(fn: () => T): GuardResult<T> {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error };
  }
}

export const PROJECT_QUARANTINE_KEY = 'kalokagathia.project.quarantine.v1';
/** Do not copy payloads this large into localStorage (quota). */
export const QUARANTINE_MAX_CHARS = 2_000_000;

/**
 * Copy the raw stored payload aside so a later autosave cannot destroy
 * the only copy. Never overwrites an earlier quarantine. Returns whether
 * a copy now exists.
 */
export function quarantineRawPayload(
  raw: string | null | undefined,
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null | undefined,
  key: string = PROJECT_QUARANTINE_KEY,
): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > QUARANTINE_MAX_CHARS || !storage) return false;
  try {
    if (storage.getItem(key) !== null) return true;
    storage.setItem(key, raw);
    return true;
  } catch {
    return false;
  }
}

export function restoreFailureMessage(kind: 'unreadable' | 'broken-config', quarantined: boolean): string {
  const head = kind === 'unreadable'
    ? '前回の自動保存データを読み込めませんでした。'
    : '前回の自動保存データの設定が壊れていたため復元できませんでした。';
  return `${head}スターターシーンで起動しています${quarantined ? '（保存データは別キーへ退避済み）' : ''}。`;
}
