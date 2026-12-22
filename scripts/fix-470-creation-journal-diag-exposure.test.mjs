// #470 supplement FIX-470-CREATION-JOURNAL-DIAG-EXPOSURE
// dedicated test: the creation journal's read-only window
// surface (window.__kaloCreationJournal), installed by the
// layout only under ?diag=1 so the real-GPU confirmation
// kit can read an episode's journal while the scene
// subtree — the __kaloDiag hook's home — is unmounted
// after a refused creation.
//
// The stage-1 journal itself is pinned by
// fix-470-creation-journal.test.mjs; this test pins only
// the exposure:
// (a) the install/uninstall pair exists, is inert with no
//     window, and installs a single reader on a window;
// (b) install is idempotent and uninstall removes only
//     the window surface (the journal itself is untouched);
// (c) the reader returns the journal's content as-is
//     (driven through the singleton's real note path) and
//     every call is a fresh snapshot — mutating a returned
//     array or entry changes nothing, and reading leaves
//     the machine's state (journal + snapshot) unchanged;
// (d) the reader's result is plain JSON data (the kit
//     preserves the journal as JSON);
// (w) wiring pins: the layout installs the surface under
//     the ?diag=1 gate (the same gate line as the
//     __kaloDiag hook) and removes it on unmount; the
//     window property's name is owned by the lib alone.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'fix-470-exposure-entry.ts');
fs.writeFileSync(entry, `
export {
  installCreationJournalSurface,
  uninstallCreationJournalSurface,
  getCanvasRecoveryCreationJournal,
  getCanvasRecoverySnapshot,
  noteCanvasRecoveryContextLost,
  noteCanvasRecoveryContextCreationFailed,
  requestCanvasRebuild,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
`);
const out = join(tmpdir(), 'fix-470-exposure-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const kinds = (j) => j.map((e) => e.kind);

// --- (a) surface mechanics with no window, then a stub window ---
ok('a install/uninstall are exported functions', typeof M.installCreationJournalSurface === 'function' && typeof M.uninstallCreationJournalSurface === 'function');
ok('a install with no window is an inert no-op', (() => { try { M.installCreationJournalSurface(); return true; } catch { return false; } })());
ok('a uninstall with no window is an inert no-op', (() => { try { M.uninstallCreationJournalSurface(); return true; } catch { return false; } })());

globalThis.window = {};
M.installCreationJournalSurface();
ok('a install sets the reader on the window', typeof globalThis.window.__kaloCreationJournal === 'function');
ok('a the reader returns the (empty) journal as an array', Array.isArray(globalThis.window.__kaloCreationJournal()) && globalThis.window.__kaloCreationJournal().length === 0);
ok('a each call returns a fresh array', globalThis.window.__kaloCreationJournal() !== globalThis.window.__kaloCreationJournal());

// --- (b) idempotent install; uninstall removes only the surface ---
{
  const first = globalThis.window.__kaloCreationJournal;
  M.installCreationJournalSurface();
  ok('b a second install keeps the same reader (idempotent)', globalThis.window.__kaloCreationJournal === first);
  M.uninstallCreationJournalSurface();
  ok('b uninstall removes the window surface', !('__kaloCreationJournal' in globalThis.window));
  M.installCreationJournalSurface();
  ok('b the surface can be installed again after uninstall', typeof globalThis.window.__kaloCreationJournal === 'function');
}

// --- (c)+(d) real journal content through the singleton's note path ---
{
  M.noteCanvasRecoveryContextLost(0);
  ok('c the rebuild request fires on the singleton', M.requestCanvasRebuild() === true);
  M.noteCanvasRecoveryContextCreationFailed(1, 'SURFACE-TEST-MESSAGE', { canvasWidth: 640, canvasHeight: 360 });

  const viaSurface = globalThis.window.__kaloCreationJournal();
  const viaAccessor = M.getCanvasRecoveryCreationJournal();
  ok('c the journal holds the driven episode', kinds(viaAccessor).join(',') === 'episode-opened,rebuild-started,creation-refused');
  ok('c the surface reads the journal as-is', JSON.stringify(viaSurface) === JSON.stringify(viaAccessor));
  const refusal = viaSurface[2];
  ok('c the refusal entry carries message and canvas size verbatim', refusal.message === 'SURFACE-TEST-MESSAGE' && refusal.canvasWidth === 640 && refusal.canvasHeight === 360);
  ok('d the surface result is plain JSON data', JSON.stringify(JSON.parse(JSON.stringify(viaSurface))) === JSON.stringify(viaSurface));

  const snapshotBefore = JSON.stringify(M.getCanvasRecoverySnapshot());
  viaSurface[2].message = 'MUTATED-BY-READER';
  viaSurface.push({ kind: 'creation-refused', atMs: -1, episode: -1, generation: -1 });
  const reread = globalThis.window.__kaloCreationJournal();
  ok('c mutating a returned entry changes nothing', reread[2].message === 'SURFACE-TEST-MESSAGE');
  ok('c mutating a returned array changes nothing', reread.length === 3 && M.getCanvasRecoveryCreationJournal().length === 3);
  ok('c reading leaves the machine state unchanged', JSON.stringify(M.getCanvasRecoverySnapshot()) === snapshotBefore);

  M.uninstallCreationJournalSurface();
  ok('b uninstall after reads leaves the journal itself readable', M.getCanvasRecoveryCreationJournal().length === 3);
}

// --- wiring pins (source shape) ---
{
  const layout = fs.readFileSync(join(CWD, 'components/AppRootLayout.tsx'), 'utf8');
  ok('w layout installs the surface', layout.includes('installCreationJournalSurface()'));
  ok('w layout uninstalls the surface', layout.includes('uninstallCreationJournalSurface()'));
  ok('w layout applies the ?diag=1 gate (same line as the __kaloDiag hook)', layout.includes("if (new URLSearchParams(window.location.search).get('diag') !== '1') return;"));
  ok('w the gate precedes the install in the layout', layout.indexOf("get('diag') !== '1'") < layout.indexOf('installCreationJournalSurface()'));
  ok('w the window property name is owned by the lib alone', !layout.includes('__kaloCreationJournal'));
  const lib = fs.readFileSync(join(CWD, 'lib/gpgpuCanvasRecovery.ts'), 'utf8');
  ok('w lib exports the install/uninstall pair', lib.includes('export function installCreationJournalSurface') && lib.includes('export function uninstallCreationJournalSurface'));
  ok('w lib installs the single reader under the family name', lib.includes('__kaloCreationJournal'));
  ok('w the reader snapshots entry copies', lib.includes('getCreationJournal().map((entry) => ({ ...entry }))'));
}

console.log(`pass ${pass} fail ${fail}`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
process.exit(0);
