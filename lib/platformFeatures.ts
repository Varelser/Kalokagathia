// Platform / convenience features (2026-11-13 tech batch).
//
// Every helper here is feature-detected: on a browser without the API the
// helper is a silent no-op (or reports "unsupported" so the caller can hide
// its control). Nothing in this file may throw into React render paths.
//
// Covered: persistent-storage request, File System Access save with an
// anchor-download fallback, fullscreen toggling, and a Document
// Picture-in-Picture mirror of the WebGL canvas. The mirror only READS the
// source canvas (captureStream, or drawImage as a fallback) — the renderer
// is never touched.

type SaveFilePickerOptionsLike = {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
};

type FileSystemFileHandleLike = {
  createWritable: () => Promise<{
    write: (data: Blob) => Promise<void>;
    close: () => Promise<void>;
  }>;
};

type WindowWithSavePicker = Window & {
  showSaveFilePicker?: (options?: SaveFilePickerOptionsLike) => Promise<FileSystemFileHandleLike>;
};

export function isSaveFilePickerSupported(): boolean {
  return typeof window !== 'undefined'
    && typeof (window as WindowWithSavePicker).showSaveFilePicker === 'function';
}

export function isPngClipboardSupported(): boolean {
  return typeof window !== 'undefined'
    && typeof ClipboardItem !== 'undefined'
    && typeof navigator !== 'undefined'
    && !!navigator.clipboard
    && typeof navigator.clipboard.write === 'function';
}

export function isWakeLockSupported(): boolean {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

type DocumentPictureInPictureLike = {
  requestWindow: (options?: { width?: number; height?: number }) => Promise<Window>;
  window: Window | null;
};

type WindowWithDocumentPip = Window & {
  documentPictureInPicture?: DocumentPictureInPictureLike;
};

export function getDocumentPictureInPicture(): DocumentPictureInPictureLike | null {
  if (typeof window === 'undefined') return null;
  const pip = (window as WindowWithDocumentPip).documentPictureInPicture;
  return pip && typeof pip.requestWindow === 'function' ? pip : null;
}

export function isDocumentPipSupported(): boolean {
  return getDocumentPictureInPicture() !== null;
}

/**
 * Save a blob through the File System Access picker when available
 * (Chrome/Edge desktop), otherwise through the classic anchor download.
 * Returns 'picker' when the picker completed, 'cancelled' when the user
 * dismissed it, and 'download' when the fallback path ran.
 */
export async function saveBlobFile(
  blob: Blob,
  suggestedName: string,
  options?: { description?: string; accept?: Record<string, string[]> },
): Promise<'picker' | 'download' | 'cancelled'> {
  const picker = typeof window !== 'undefined'
    ? (window as WindowWithSavePicker).showSaveFilePicker
    : undefined;
  if (typeof picker === 'function') {
    const dot = suggestedName.lastIndexOf('.');
    const ext = dot > 0 ? suggestedName.slice(dot) : '';
    try {
      const handle = await picker.call(window, {
        suggestedName,
        types: [{
          description: options?.description ?? 'File',
          accept: options?.accept ?? { [blob.type || 'application/octet-stream']: ext ? [ext] : [] },
        }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return 'picker';
    } catch (error) {
      if ((error as DOMException | null)?.name === 'AbortError') return 'cancelled';
      // Any other picker failure falls through to the download path.
    }
  }
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = suggestedName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => window.URL.revokeObjectURL(url), 4000);
  return 'download';
}

let persistRequested = false;

export type PersistentStorageResult = 'persistent' | 'best-effort' | 'unsupported';

/**
 * R1 L-7: the request itself, reporting the outcome. Never throws; the
 * outcome is delivered through onResult (previously console-only).
 */
export function requestPersistentStorage(
  storage: (StorageManager & { persisted?: () => Promise<boolean>; persist?: () => Promise<boolean> }) | null | undefined,
  onResult?: (result: PersistentStorageResult) => void,
): void {
  const report = (result: PersistentStorageResult) => {
    try { onResult?.(result); } catch { /* observer must not break boot */ }
  };
  try {
    if (!storage || typeof storage.persist !== 'function' || typeof storage.persisted !== 'function') {
      report('unsupported');
      return;
    }
    storage.persisted()
      .then((already) => (already ? true : storage.persist!()))
      .then((granted) => {
        console.info(`[kalokagathia] storage.persist → ${granted ? 'persistent' : 'best-effort'}`);
        report(granted ? 'persistent' : 'best-effort');
      })
      .catch(() => { report('unsupported'); });
  } catch {
    report('unsupported');
  }
}

export const PERSIST_NOTICE_OPT_IN_KEY = 'kalokagathia.persistNotice';
export const PERSIST_NOTICE_SHOWN_KEY = 'kalokagathia.persistNotice.shown.v1';
export const PERSIST_NOTICE_MESSAGE =
  'ブラウザが保存領域の永続化を許可していません。容量が逼迫すると、保存データが消去される可能性があります。書き出しでバックアップしてください。';

/**
 * Show the "storage may be evicted" note at most once, and only when the
 * visitor opted in (best-effort is the normal state for many browsers, so
 * an always-on notice would be noise on every first visit).
 */
export function shouldShowPersistNotice(
  result: PersistentStorageResult,
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null | undefined,
): boolean {
  if (result !== 'best-effort' || !storage) return false;
  try {
    if (storage.getItem(PERSIST_NOTICE_OPT_IN_KEY) !== '1') return false;
    if (storage.getItem(PERSIST_NOTICE_SHOWN_KEY) !== null) return false;
    storage.setItem(PERSIST_NOTICE_SHOWN_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

/** Ask the browser to keep this origin's storage (IndexedDB) persistent. */
export function requestPersistentStorageOnce(onResult?: (result: PersistentStorageResult) => void): void {
  if (persistRequested) return;
  persistRequested = true;
  requestPersistentStorage(typeof navigator !== 'undefined' ? navigator.storage : undefined, onResult);
}

export function toggleFullscreen(): void {
  try {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => { /* not allowed here */ });
    } else if (typeof document.documentElement.requestFullscreen === 'function') {
      void document.documentElement.requestFullscreen().catch(() => { /* not allowed here */ });
    }
  } catch {
    /* fullscreen unavailable: silent no-op */
  }
}

/**
 * Open a Document Picture-in-Picture window mirroring the given canvas.
 * Primary path: captureStream() into a <video> (works regardless of
 * preserveDrawingBuffer). Fallback: a 2D canvas repainted from the source
 * on every animation frame (the same rAF drawImage trick the deck's gloss
 * sampler already relies on). Calls onClose when the PiP window closes.
 * Returns false when Document PiP is unsupported or the open failed.
 */
export async function openCanvasPictureInPicture(
  source: HTMLCanvasElement,
  onClose: () => void,
): Promise<boolean> {
  const pip = getDocumentPictureInPicture();
  if (!pip) return false;
  try {
    if (pip.window) {
      pip.window.close();
      return true;
    }
    const pipWindow = await pip.requestWindow({ width: 520, height: 380 });
    const doc = pipWindow.document;
    doc.title = 'Kalokagathia — Mini View';
    const style = doc.createElement('style');
    style.textContent = 'html,body{margin:0;height:100%;background:#000;overflow:hidden}'
      + 'video,canvas{display:block;width:100%;height:100%;object-fit:contain}';
    doc.head.appendChild(style);

    let stopMirror: (() => void) | null = null;
    const captureStream = (source as HTMLCanvasElement & {
      captureStream?: (fps?: number) => MediaStream;
    }).captureStream;
    if (typeof captureStream === 'function') {
      const video = doc.createElement('video');
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.srcObject = captureStream.call(source, 30);
      doc.body.appendChild(video);
      void video.play().catch(() => { /* autoplay nudge only */ });
    } else {
      const mirror = doc.createElement('canvas');
      mirror.width = source.width || 640;
      mirror.height = source.height || 360;
      doc.body.appendChild(mirror);
      const ctx = mirror.getContext('2d');
      let raf = 0;
      let stopped = false;
      const draw = () => {
        if (stopped) return;
        try {
          if (ctx && source.width > 0) {
            if (mirror.width !== source.width || mirror.height !== source.height) {
              mirror.width = source.width;
              mirror.height = source.height;
            }
            ctx.drawImage(source, 0, 0);
          }
        } catch {
          /* source gone: keep the last frame */
        }
        raf = pipWindow.requestAnimationFrame(draw);
      };
      draw();
      stopMirror = () => {
        stopped = true;
        pipWindow.cancelAnimationFrame(raf);
      };
    }
    pipWindow.addEventListener('pagehide', () => {
      stopMirror?.();
      onClose();
    }, { once: true });
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* File System Access — open side (FSA-OPEN-HANDLES).                  */
/*                                                                     */
/* The save side above uses showSaveFilePicker; this section adds the  */
/* mirror image: showOpenFilePicker plus the permission flow that     */
/* lets a persisted handle (see lib/fileHandleStore.ts) be re-opened   */
/* on a later visit. Same discipline as the rest of this file:         */
/* feature-detected, nothing throws, unsupported reports a sentinel    */
/* so callers can fall back to the classic <input type="file"> path.   */
/* ------------------------------------------------------------------ */

type OpenFilePickerOptionsLike = {
  types?: { description?: string; accept: Record<string, string[]> }[];
  multiple?: boolean;
};

export type FileHandlePermissionMode = 'read' | 'readwrite';
export type FileHandlePermissionResult = 'granted' | 'denied' | 'prompt' | 'unsupported';

/**
 * The slice of FileSystemFileHandle the open side relies on. Declared
 * locally (like the save-side Like types above) because the picker and
 * the permission methods are not in the standard DOM lib types.
 */
export type OpenFileHandleLike = {
  name: string;
  getFile: () => Promise<File>;
  queryPermission?: (options?: { mode?: FileHandlePermissionMode }) => Promise<string>;
  requestPermission?: (options?: { mode?: FileHandlePermissionMode }) => Promise<string>;
};

type WindowWithOpenPicker = Window & {
  showOpenFilePicker?: (options?: OpenFilePickerOptionsLike) => Promise<OpenFileHandleLike[]>;
};

export type PickedOpenFile = { file: File; handle: OpenFileHandleLike };

export function isOpenFilePickerSupported(): boolean {
  return typeof window !== 'undefined'
    && typeof (window as WindowWithOpenPicker).showOpenFilePicker === 'function';
}

/**
 * Open a single file through the File System Access picker.
 * Returns the picked file together with its handle (so the caller can
 * persist the handle for a later reconnect), 'cancelled' when the user
 * dismissed the picker, and null when the API is unsupported or the
 * pick failed unexpectedly — null is the caller's cue to fall back to
 * the classic <input type="file"> path.
 */
export async function pickOpenFile(options?: {
  description?: string;
  accept?: Record<string, string[]>;
}): Promise<PickedOpenFile | 'cancelled' | null> {
  const picker = typeof window !== 'undefined'
    ? (window as WindowWithOpenPicker).showOpenFilePicker
    : undefined;
  if (typeof picker !== 'function') return null;
  const pickerOptions: OpenFilePickerOptionsLike = { multiple: false };
  if (options?.accept) {
    pickerOptions.types = [{
      description: options.description ?? 'File',
      accept: options.accept,
    }];
  }
  try {
    const handles = await picker.call(window, pickerOptions);
    const handle = handles?.[0];
    if (!handle) return 'cancelled';
    const file = await handle.getFile();
    return { file, handle };
  } catch (error) {
    if ((error as DOMException | null)?.name === 'AbortError') return 'cancelled';
    return null;
  }
}

function normalizePermissionResult(value: unknown): FileHandlePermissionResult {
  return value === 'granted' || value === 'denied' || value === 'prompt' ? value : 'unsupported';
}

/**
 * Read the current permission state of a persisted handle without
 * prompting. Returns 'unsupported' when the handle has no permission
 * API (or it fails), so callers can decide to try getFile() directly.
 */
export async function queryFileHandlePermission(
  handle: OpenFileHandleLike | null | undefined,
  mode: FileHandlePermissionMode = 'read',
): Promise<FileHandlePermissionResult> {
  if (!handle || typeof handle.queryPermission !== 'function') return 'unsupported';
  try {
    return normalizePermissionResult(await handle.queryPermission({ mode }));
  } catch {
    return 'unsupported';
  }
}

/**
 * Ask for permission on a persisted handle. Must be called from a user
 * gesture (a click handler) for the browser to show the prompt. A
 * throwing request (e.g. no gesture) is reported as 'denied': access
 * was not granted either way.
 */
export async function requestFileHandlePermission(
  handle: OpenFileHandleLike | null | undefined,
  mode: FileHandlePermissionMode = 'read',
): Promise<FileHandlePermissionResult> {
  if (!handle || typeof handle.requestPermission !== 'function') return 'unsupported';
  try {
    return normalizePermissionResult(await handle.requestPermission({ mode }));
  } catch {
    return 'denied';
  }
}
