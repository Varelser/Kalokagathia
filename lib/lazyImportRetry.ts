/**
 * R1 M-1: retry + reload-loop guard for lazily imported chunks.
 *
 * `import()` of a mode-player chunk (kiosk / stream / embed) can fail
 * when the device is offline for a moment or when a deploy swapped the
 * hashed chunk names. React.lazy turns that rejection into a render-time
 * throw; without a boundary the page is blank. importWithRetry re-tries
 * the import a few times (covers transient network loss), and
 * shouldAutoReload bounds the unattended "reload the page" recovery used
 * by LazyChunkBoundary so a permanently missing chunk cannot reload-loop.
 */

export interface ImportRetryOptions {
  /** Extra attempts after the first (default 2 → 3 attempts total). */
  retries?: number;
  /** Base delay; attempt n waits delayMs * n (default 400ms). */
  delayMs?: number;
  /** Injectable sleeper (tests). */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => { setTimeout(resolve, ms); });

export async function importWithRetry<T>(
  factory: () => Promise<T>,
  options: ImportRetryOptions = {},
): Promise<T> {
  const retries = Math.max(0, options.retries ?? 2);
  const delayMs = Math.max(0, options.delayMs ?? 400);
  const sleep = options.sleep ?? defaultSleep;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await factory();
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(delayMs * (attempt + 1));
    }
  }
  throw lastError;
}

export interface ReloadGuardStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const CHUNK_RELOAD_GUARD_KEY = 'kalokagathia.chunkReload.v1';

/**
 * True when an unattended reload is still allowed: at most `max` reloads
 * inside `windowMs`. Records the attempt when it returns true. Storage
 * failures (private mode) answer false — never risk a reload loop that
 * cannot be counted.
 */
export function shouldAutoReload(
  storage: ReloadGuardStorage | null | undefined,
  now: number,
  options: { max?: number; windowMs?: number } = {},
): boolean {
  const max = options.max ?? 3;
  const windowMs = options.windowMs ?? 5 * 60_000;
  if (!storage) return false;
  try {
    const raw = storage.getItem(CHUNK_RELOAD_GUARD_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const stamps = (Array.isArray(parsed) ? parsed : [])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && now - v < windowMs);
    if (stamps.length >= max) return false;
    storage.setItem(CHUNK_RELOAD_GUARD_KEY, JSON.stringify([...stamps, now]));
    return true;
  } catch {
    return false;
  }
}
