// FIX-R2-GS-TRANSFER (REVIEW2 fix group, finding GS-21)
// — re-implementation for the rebuild queue (the original
// isolated tree was lost; this test is a re-creation from
// the unit manifest, pinning the same behaviour as the
// original 19 checks).
//
// GS-21 (lib/useProjectTransfer.ts), three defects:
//  1. A pending autosave was discarded on unmount: the
//     scheduling effect's cleanup only cleared the debounce
//     timer, so an edit inside the 300ms window was lost
//     when the hook unmounted without a pagehide.
//  2. Autosave starvation: continuous edits keep re-arming
//     the 300ms debounce, so the save could be postponed
//     indefinitely. A max-wait timer (2000ms, armed once at
//     the start of a burst) now bounds the postponement.
//  3. handleExportProject let a rejection from the save
//     destination escape as an unhandled rejection; it is
//     now caught and surfaced as an error notice, in the
//     same shape as the import side.
//
// Stage-6 adaptation (FIX-AUTOSAVE-ASYNC): the timer-path
// flush is now asynchronous (chunked build + serialize via a
// scheduler), so the projectState shim also provides
// buildProjectDataAsync and the scenarios await settle()
// (one macrotask, draining the async save) after advancing
// the clock before asserting saves. The synchronous flush
// (pagehide / beforeunload / visibility / unmount) is
// unchanged. All checks and their assertions are the same.
//
// Harness: the REAL hook is bundled with esbuild and
// driven by a fake React (hook slots, dependency
// comparison, cleanups in declaration order) and a manual
// clock. The save destination (saveProjectData) and the
// export destination (saveBlobFile) are counting /
// rejectable shims, as are the snapshot builder and the
// shared transfer helpers; the scheduling, flush and
// export logic under test is the real code. Saved content,
// destination and format are NOT under test here (they are
// unchanged by the fix and covered by
// scripts/verify-project-state.mjs).
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-gs-transfer-bundle-${process.pid}.mjs`);

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// ---------- world: manual clock, events, shims ----------
const shim = { saves: [], exportImpl: async () => 'saved' };
globalThis.__transferShim = shim;

let now = 0;
let nextTimerId = 1;
const timers = new Map();
const listeners = { window: new Map(), document: new Map() };
const addListener = (map, type, fn) => {
  if (!map.has(type)) map.set(type, new Set());
  map.get(type).add(fn);
};
const removeListener = (map, type, fn) => { map.get(type)?.delete(fn); };

globalThis.window = {
  setTimeout: (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, at: now + ms });
    return id;
  },
  clearTimeout: (id) => { timers.delete(id); },
  addEventListener: (type, fn) => addListener(listeners.window, type, fn),
  removeEventListener: (type, fn) => removeListener(listeners.window, type, fn),
};
globalThis.document = {
  visibilityState: 'visible',
  addEventListener: (type, fn) => addListener(listeners.document, type, fn),
  removeEventListener: (type, fn) => removeListener(listeners.document, type, fn),
};

function advance(ms) {
  const target = now + ms;
  for (;;) {
    let best = null;
    for (const [id, t] of timers) {
      if (t.at <= target && (best === null || t.at < best.t.at)) best = { id, t };
    }
    if (!best) break;
    now = best.t.at;
    timers.delete(best.id);
    best.t.fn();
  }
  now = target;
}
function fireEvent(target, type) {
  for (const fn of [...(listeners[target].get(type) ?? [])]) fn();
}

const errorLog = [];
const originalConsoleError = console.error;
console.error = (...args) => { errorLog.push(args); };

// ---------- fake React + module shims ----------
const FAKE_REACT = `
let slots = [];
let cursor = 0;
let pendingEffects = [];
let renderFn = null;
let unmounted = false;
export function __setRenderFn(fn) { renderFn = fn; }
export function __reset() { slots = []; cursor = 0; pendingEffects = []; unmounted = false; }
export function __begin() { cursor = 0; pendingEffects = []; }
function depsChanged(a, b) {
  if (a === undefined || b === undefined) return true;
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return true;
  return false;
}
export function useRef(init) {
  const i = cursor++;
  if (slots[i] === undefined) slots[i] = { current: init };
  return slots[i];
}
export function useState(init) {
  const i = cursor++;
  if (slots[i] === undefined) slots[i] = { value: typeof init === 'function' ? init() : init };
  const slot = slots[i];
  const set = (v) => {
    slot.value = typeof v === 'function' ? v(slot.value) : v;
    if (renderFn && !unmounted) renderFn();
  };
  return [slot.value, set];
}
export function useCallback(fn, deps) {
  const i = cursor++;
  const prev = slots[i];
  if (prev === undefined || depsChanged(prev.deps, deps)) slots[i] = { fn, deps };
  return slots[i].fn;
}
export function useEffect(fn, deps) {
  const i = cursor++;
  const prev = slots[i];
  if (prev === undefined || depsChanged(prev.deps, deps)) pendingEffects.push({ i, fn, deps });
}
export function __flush() {
  const list = pendingEffects;
  pendingEffects = [];
  for (const e of list) {
    const prev = slots[e.i];
    if (prev && prev.cleanup) prev.cleanup();
    const cleanup = e.fn();
    slots[e.i] = { deps: e.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
  }
}
export function __unmount() {
  unmounted = true;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s && s.cleanup) { s.cleanup(); s.cleanup = undefined; }
  }
}
`;

const SHIMS = {
  react: FAKE_REACT,
  projectState: `
export const buildProjectData = (args) => ({ name: args.name, config: args.config, exportedAt: '2026-01-01T00:00:00.000Z' });
export const buildProjectDataAsync = async (args) => ({ name: args.name, config: args.config, exportedAt: '2026-01-01T00:00:00.000Z' });
export const buildProjectManifest = () => ({});
export const saveProjectData = (data) => { globalThis.__transferShim.saves.push(data); };
`,
  platformFeatures: `
export const saveBlobFile = (...a) => globalThis.__transferShim.exportImpl(...a);
export const isOpenFilePickerSupported = () => false;
export const pickOpenFile = async () => null;
export const queryFileHandlePermission = async () => 'unsupported';
export const requestFileHandlePermission = async () => 'unsupported';
`,
  workspaces: `
export const mergeWorkspaceBundle = () => {};
`,
  projectTransferShared: `
export const buildProjectExportFileName = () => 'project.json';
export const buildProjectImportNotice = () => 'imported';
export const buildProjectMergeNotice = () => 'merged';
export const inspectProjectDataText = () => ({ parsed: null, message: 'n/a' });
export const prepareImportedProjectData = () => { throw new Error('not used in this test'); };
export const serializeProjectData = (d) => JSON.stringify(d);
`,
};

const shimPlugin = {
  name: 'transfer-shims',
  setup(b) {
    b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'shim' }));
    b.onResolve({ filter: /\/projectState$/ }, () => ({ path: 'projectState', namespace: 'shim' }));
    b.onResolve({ filter: /\/platformFeatures$/ }, () => ({ path: 'platformFeatures', namespace: 'shim' }));
    b.onResolve({ filter: /\/workspaces$/ }, () => ({ path: 'workspaces', namespace: 'shim' }));
    b.onResolve({ filter: /\/projectTransferShared$/ }, () => ({ path: 'projectTransferShared', namespace: 'shim' }));
    b.onLoad({ filter: /.*/, namespace: 'shim' }, (args) => ({ contents: SHIMS[args.path], loader: 'js' }));
  },
};

await build({
  stdin: {
    contents: `
      export { useProjectTransfer } from './lib/useProjectTransfer.ts';
      export * as fakeReact from 'react';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE,
  plugins: [shimPlugin], logLevel: 'silent',
});
const { useProjectTransfer, fakeReact } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// ---------- renderer ----------
const noop = () => {};
const SETTERS = {
  setActivePresetId: noop, setConfig: noop, setIsPanelOpen: noop, setIsPlaying: noop,
  setPresetBlendDuration: noop, setPresetSequence: noop, setPresets: noop,
  setSequenceLoopEnabled: noop, setVideoDurationSeconds: noop, setVideoExportMode: noop,
  setVideoFps: noop, stopPresetTransition: noop, stopSequencePlayback: noop,
};
function baseArgs(overrides = {}) {
  return {
    activePresetId: null,
    config: { marker: 0 },
    isPanelOpen: false,
    isPlaying: false,
    isPublicLibraryMode: false,
    presetBlendDuration: 0,
    presetSequence: [],
    presets: [],
    sequenceLoopEnabled: false,
    validPresetIds: new Set(),
    videoDurationSeconds: 0,
    videoExportMode: 'current',
    videoFps: 30,
    ...SETTERS,
    ...overrides,
  };
}

let args = null;
let result = null;
function render() {
  fakeReact.__begin();
  result = useProjectTransfer(args);
  fakeReact.__flush();
}
fakeReact.__setRenderFn(render);

function resetWorld() {
  timers.clear();
  listeners.window.clear();
  listeners.document.clear();
  now = 0;
  shim.saves.length = 0;
  shim.exportImpl = async () => 'saved';
  errorLog.length = 0;
  globalThis.document.visibilityState = 'visible';
}
function mount(overrides = {}) {
  resetWorld();
  fakeReact.__reset();
  args = baseArgs(overrides);
  render();
}
function edit(marker) {
  args = { ...args, config: { marker } };
  render();
}
function unmount() { fakeReact.__unmount(); }
// Drain pending microtasks plus one macrotask so an async
// (timer-path) save requested by the last advance() lands.
async function settle() { await new Promise((r) => setImmediate(r)); }

// ---------- guard checks (pass on both versions) ----------

mount();
edit(1); advance(100); edit(2); advance(100); edit(3); advance(300); await settle();
check('guard: a burst of edits coalesces into one save after the debounce settles',
  shim.saves.length === 1, `saves=${shim.saves.length}`);

mount();
edit(1); advance(299); await settle();
check('guard: no save before the 300ms debounce elapses',
  shim.saves.length === 0, `saves=${shim.saves.length}`);
advance(1); await settle();
check('guard: the save lands at the 300ms debounce',
  shim.saves.length === 1, `saves=${shim.saves.length}`);

mount();
edit(1); edit(2); advance(300); await settle();
check('guard: the coalesced save carries the latest snapshot',
  shim.saves.length === 1 && shim.saves[0].config.marker === 2,
  `saves=${JSON.stringify(shim.saves)}`);

mount();
edit(1); fireEvent('window', 'pagehide');
check('guard: pagehide flushes a pending save',
  shim.saves.length === 1, `saves=${shim.saves.length}`);

mount();
edit(1); fireEvent('window', 'beforeunload');
check('guard: beforeunload flushes a pending save',
  shim.saves.length === 1, `saves=${shim.saves.length}`);

mount();
edit(1);
globalThis.document.visibilityState = 'hidden';
fireEvent('document', 'visibilitychange');
check('guard: hiding the page flushes a pending save',
  shim.saves.length === 1, `saves=${shim.saves.length}`);

mount();
edit(1); advance(300); await settle(); fireEvent('window', 'pagehide');
check('guard: a flush after the save does not save twice',
  shim.saves.length === 1, `saves=${shim.saves.length}`);

mount({ isPublicLibraryMode: true });
edit(1); advance(5000); await settle(); fireEvent('window', 'pagehide');
check('guard: public library mode never autosaves',
  shim.saves.length === 0, `saves=${shim.saves.length}`);

mount({ isPublicLibraryMode: true });
await result.handleExportProject();
check('guard: export in public mode reports the disabled notice',
  result.projectNotice?.message === 'Project export is disabled in the public build.',
  `notice=${JSON.stringify(result.projectNotice)}`);

mount();
await result.handleExportProject();
check('guard: a successful export reports the success notice',
  result.projectNotice?.tone === 'success' && result.projectNotice?.message === 'Project exported.',
  `notice=${JSON.stringify(result.projectNotice)}`);

mount();
shim.exportImpl = async () => 'cancelled';
await result.handleExportProject();
check('guard: a cancelled export reports no notice',
  result.projectNotice === null, `notice=${JSON.stringify(result.projectNotice)}`);

// ---------- defect checks (fail on the unmodified base) ----------

mount();
edit(1); advance(100); unmount();
check('defect: unmount flushes a save still pending inside the debounce window',
  shim.saves.length === 1, `saves=${shim.saves.length}`);

mount();
edit(1); edit(2); unmount();
check('defect: the unmount flush saves the latest snapshot',
  shim.saves.length === 1 && shim.saves[0].config.marker === 2,
  `saves=${JSON.stringify(shim.saves)}`);

mount();
for (let t = 0; t < 2000; t += 200) { edit(t); advance(200); await settle(); }
check('defect: continuous edits still save within the 2000ms max-wait bound',
  shim.saves.length >= 1, `saves=${shim.saves.length} at t=${now}`);

advance(300); await settle(); // settle: tail save lands in both versions
const savesAfterFirstBurst = shim.saves.length;
for (let t = 0; t < 2000; t += 200) { edit(100 + t); advance(200); await settle(); }
check('defect: a later burst gets its own max-wait bound (the timer re-arms)',
  shim.saves.length > savesAfterFirstBurst,
  `saves=${shim.saves.length} after second burst, was ${savesAfterFirstBurst}`);

mount();
shim.exportImpl = async () => { throw new Error('destination unavailable'); };
let exportRejected = false;
try {
  await result.handleExportProject();
} catch {
  exportRejected = true;
}
check('defect: a rejected export does not escape as a rejection',
  !exportRejected, 'handleExportProject rejected');
check('defect: a rejected export surfaces the error notice',
  result.projectNotice?.tone === 'error' && result.projectNotice?.message === 'Project export failed.',
  `notice=${JSON.stringify(result.projectNotice)}`);
check('defect: a rejected export is logged like the import side',
  errorLog.some((a) => a[0] === 'Project export failed:'),
  `errorLog=${JSON.stringify(errorLog.map((a) => a[0]))}`);

console.error = originalConsoleError;
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
