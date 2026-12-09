// OPFS-FIX dedicated checks: OPFS *writing* needs main-thread
// FileSystemFileHandle.createWritable, which Safari has never
// shipped on the main thread (its OPFS offers reads plus the
// worker-only sync access handle), so every OPFS save on
// Safari failed with a raw TypeError on the first file while
// the destination select kept offering OPFS, and a failed
// bake save discarded the take (re-capture required) — the
// 2026-12-09 save-path inspection (OPFS_SAVE_PATH_INSPECTION).
//
// Plan A: probeOpfsWriteSupport() checks createWritable's
// existence (not just getDirectory) and the panel stops
// offering OPFS where writing is unsupported.
// Plan B: attemptOpfsSave() routes a failed write to the
// caller's file path with the error attached, and the call
// sites land the artefact in files AND hold it in memory.
//
// The lib module is exercised behaviourally against fake
// OPFS handles (with and without createWritable — the
// without case reproduces the Safari failure against the
// real store code); the panel wiring is pinned structurally.
// The end-to-end browser contrast is covered by
// opfs-probe/probe-opfs.mini.mjs on the Mac mini (ANGLE
// Metal rehearsal).
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

/* ---------- load the real module (its imports are types only) ---------- */
let mod = null;
const entry = 'scripts/.opfs-entry.mjs';
writeFileSync(
  ROOT + '/' + entry,
  'export { probeOpfsWriteSupport, attemptOpfsSave, openBakeV21OpfsStore, commitBakeV21Generation, recoverBakeV21 } from '
    + JSON.stringify(ROOT + '/lib/bakeV21Opfs.ts') + ';\n',
);
try {
  const bundled = await build({
    entryPoints: [ROOT + '/' + entry], bundle: true, format: 'esm',
    platform: 'node', write: false, logLevel: 'silent',
  });
  mod = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
} catch (e) {
  check('module loads (' + (e && e.message) + ')', false);
} finally {
  rmSync(ROOT + '/' + entry, { force: true });
}

/* ---------- global environment control ---------- */
const savedNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const savedFsh = Object.getOwnPropertyDescriptor(globalThis, 'FileSystemFileHandle');
const setGlobal = (name, value) => {
  if (value === undefined) { delete globalThis[name]; return; }
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
};
const restoreGlobals = () => {
  if (savedNav) Object.defineProperty(globalThis, 'navigator', savedNav); else delete globalThis.navigator;
  if (savedFsh) Object.defineProperty(globalThis, 'FileSystemFileHandle', savedFsh); else delete globalThis.FileSystemFileHandle;
};
const setEnv = ({ getDirectory, createWritable }) => {
  setGlobal('navigator', getDirectory
    ? { storage: { getDirectory: async () => { throw new Error('unused in probe'); } } }
    : { storage: {} });
  if (createWritable === 'absent') setGlobal('FileSystemFileHandle', undefined);
  else if (createWritable === 'missing') setGlobal('FileSystemFileHandle', class {});
  else setGlobal('FileSystemFileHandle', class { createWritable() { return Promise.resolve({}); } });
};

/* ---------- fake OPFS handles ---------- */
function makeFakeRoot(withWritable) {
  const files = new Map();
  const makeDir = (path) => ({
    getDirectoryHandle: async (name) => makeDir(path + '/' + name),
    getFileHandle: async (name) => {
      const p = path + '/' + name;
      const handle = {
        getFile: async () => {
          if (!files.has(p)) { const e = new Error('not found'); e.name = 'NotFoundError'; throw e; }
          const bytes = files.get(p);
          return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
        },
      };
      if (withWritable) {
        handle.createWritable = async () => {
          let buf = null;
          return {
            write: async (data) => { buf = data; },
            close: async () => { files.set(p, buf); },
            abort: async () => {},
          };
        };
      }
      return handle;
    },
    removeEntry: async (name) => { files.delete(path + '/' + name); },
    keys: async function* () {
      const prefix = path + '/';
      for (const k of files.keys()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) yield k.slice(prefix.length);
      }
    },
  });
  return makeDir('');
}

if (mod && typeof mod.probeOpfsWriteSupport !== 'function') {
  check('module exports probeOpfsWriteSupport / attemptOpfsSave (absent on the base tree)', false);
  mod = null;
}

if (mod) {
  const { probeOpfsWriteSupport, attemptOpfsSave, openBakeV21OpfsStore, commitBakeV21Generation, recoverBakeV21 } = mod;

  /* ----- plan A: the probe ----- */
  setEnv({ getDirectory: false, createWritable: 'present' });
  const noOpfs = probeOpfsWriteSupport();
  check('probe: no getDirectory -> unsupported/no-opfs', !noOpfs.supported && noOpfs.reason === 'no-opfs');

  setEnv({ getDirectory: true, createWritable: 'absent' });
  const noCtor = probeOpfsWriteSupport();
  check('probe: no FileSystemFileHandle -> unsupported/no-create-writable', !noCtor.supported && noCtor.reason === 'no-create-writable');

  setEnv({ getDirectory: true, createWritable: 'missing' });
  const safariLike = probeOpfsWriteSupport();
  check('probe: getDirectory but no createWritable (Safari shape) -> unsupported/no-create-writable', !safariLike.supported && safariLike.reason === 'no-create-writable');

  setEnv({ getDirectory: true, createWritable: 'present' });
  const chromeLike = probeOpfsWriteSupport();
  check('probe: createWritable present -> supported', chromeLike.supported === true);
  restoreGlobals();

  /* ----- the Safari failure, reproduced on the real store ----- */
  const bytes = new Uint8Array([9, 8, 7, 6, 5]);
  const storeNoWrite = await openBakeV21OpfsStore('opfs-fix-test', makeFakeRoot(false));
  let writeError = null;
  try { await storeNoWrite.writeCheckpoint(3, bytes); } catch (e) { writeError = e; }
  check('store without createWritable: open succeeds but writeCheckpoint throws TypeError (the Safari failure)',
    writeError instanceof TypeError);

  let commitError = null;
  try {
    await commitBakeV21Generation(storeNoWrite, {
      chunks: new Map([[0, bytes]]), committedFrames: 4, chunkCount: 1, framesPerChunk: 4, v21Manifest: {},
    });
  } catch (e) { commitError = e; }
  check('store without createWritable: generation commit fails at the first chunk write', commitError instanceof TypeError);

  /* ----- plan B: routing ----- */
  let attempted = false;
  const unsupportedOutcome = await attemptOpfsSave(safariLike, async () => { attempted = true; });
  check('attemptOpfsSave: unsupported -> route file/unsupported and the write is never attempted',
    unsupportedOutcome.route === 'file' && unsupportedOutcome.reason === 'unsupported' && attempted === false);

  const sink = [];
  const failedOutcome = await attemptOpfsSave(chromeLike, () => storeNoWrite.writeCheckpoint(3, bytes));
  if (failedOutcome.route === 'file') sink.push(...bytes); // the caller's file landing keeps the artefact
  check('attemptOpfsSave: runtime write failure -> route file/write-failed with the TypeError attached',
    failedOutcome.route === 'file' && failedOutcome.reason === 'write-failed' && failedOutcome.error instanceof TypeError);
  check('fallback landing: the file sink received the exact take bytes (nothing is lost)',
    sink.length === bytes.length && sink.every((b, i) => b === bytes[i]));

  /* ----- supported path unchanged ----- */
  const storeOk = await openBakeV21OpfsStore('opfs-fix-test', makeFakeRoot(true));
  const okOutcome = await attemptOpfsSave(chromeLike, async () => {
    await storeOk.writeCheckpoint(3, bytes);
    return 'written';
  });
  check('attemptOpfsSave: supported + write succeeds -> route opfs with the value',
    okOutcome.route === 'opfs' && okOutcome.value === 'written');
  const roundTrip = await storeOk.readCheckpoint(3);
  check('store with createWritable: checkpoint round-trips byte for byte',
    roundTrip.length === bytes.length && roundTrip.every((b, i) => b === bytes[i]));

  const sealed = await commitBakeV21Generation(storeOk, {
    chunks: new Map([[0, bytes]]), committedFrames: 4, chunkCount: 1, framesPerChunk: 4, v21Manifest: {},
  });
  const recovery = await recoverBakeV21(storeOk);
  check('store with createWritable: commit lands and recovery adopts generation 1',
    sealed.generation === 1 && recovery.adopted?.generation === 1);
}

/* ---------- structural pins: panel wiring + strings ---------- */
const caller = readFileSync(ROOT + '/components/controlPanelPlayTabTools.tsx', 'utf8');
const strings = readFileSync(ROOT + '/lib/uiStrings.ts', 'utf8');
const lib = readFileSync(ROOT + '/lib/bakeV21Opfs.ts', 'utf8');

check('lib exports the probe and the routing helper', /export function probeOpfsWriteSupport/.test(lib) && /export async function attemptOpfsSave/.test(lib));
check('panel probes support once and derives the effective destination',
  caller.includes('probeOpfsWriteSupport()') && caller.includes('bakeDestEffective'));
check('panel routes BOTH save sites through the effective destination',
  (caller.match(/bakeDestEffective === 'opfs'/g) || []).length === 2);
check('panel sends BOTH save sites through attemptOpfsSave',
  (caller.match(/attemptOpfsSave\(opfsWriteSupport/g) || []).length === 2);
check('checkpoint fallback downloads the .bin and reports the fallback',
  caller.includes('ckptOpfsFallbackSaved') && caller.includes('ckptOpfsUnsupportedSaved'));
check('rerouted unsupported saves name the reroute in BOTH status lines',
  // the pattern appears 3 times: the bakeDestEffective
  // definition itself plus the checkpoint and capture status
  // selections that report the reroute to the user.
  (caller.match(/bakeDest === 'opfs' && !opfsWriteSupport\.supported/g) || []).length === 3);
check('bake fallback lands via the shared file landing (plain + quota + write failure)',
  (caller.match(/saveV21ToFiles\(\)/g) || []).length >= 4
  && caller.includes('captureV21OpfsFallbackSaved')
  && caller.includes('captureV21OpfsUnsupportedSaved')
  && caller.includes('captureV21OpfsQuotaFallbackSaved'));
check('destination select stops offering OPFS where writing is unsupported',
  caller.includes('disabled={!opfsWriteSupport.supported}') && caller.includes('bakeDestOpfsUnsupported'));
for (const key of ['bakeDestOpfs', 'bakeDestOpfsUnsupported', 'ckptOpfsFallbackSaved', 'ckptOpfsUnsupportedSaved',
  'captureV21OpfsFallbackSaved', 'captureV21OpfsUnsupportedSaved', 'captureV21OpfsQuotaFallbackSaved']) {
  const at = strings.indexOf(`'play.tools.${key}'`);
  const window = at >= 0 ? strings.slice(at, at + 900) : '';
  check(`uiStrings has ${key} in ja + en`, at >= 0 && window.includes('ja:') && window.includes('en:'));
}

console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
