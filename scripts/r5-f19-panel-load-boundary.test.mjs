// R5-F19 (control-deck load failure) dedicated checks.
//
// Defect: AppRootLayout mounts the lazily loaded ControlPanel inside
// `<React.Suspense fallback={null}>` with no error boundary anywhere
// above it (the only boundary in the tree is the shelf preview's own).
// When the ControlPanel chunk fails to load (offline, stale deploy)
// the lazy import rejects, React rethrows it into the tree, and the
// whole app unmounts: the canvas disappears together with the deck and
// nothing is shown. Fix: a small error boundary around the deck keeps
// the scene mounted and shows a one-line notice with a reload action.
//
// (The other three R5-F19 sub-points were checked against the real
// code and do not hold; see REPORT.md.)
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

let mod = null;
const entry = 'scripts/.r5f19-entry.mjs';
const outFile = 'scripts/.r5f19-bundle.mjs';
writeFileSync(ROOT + '/' + entry,
  `export * from ${JSON.stringify(ROOT + '/components/controlPanelLoadBoundary.tsx')};\n`);
try {
  const bundled = await build({
    entryPoints: [ROOT + '/' + entry], bundle: true, format: 'esm', platform: 'node',
    write: false, logLevel: 'silent', jsx: 'automatic', external: ['react', 'react/jsx-runtime'],
  });
  // A data: URL cannot resolve the bare `react` specifier; write the bundle
  // next to the project so node resolves react from node_modules.
  writeFileSync(ROOT + '/' + outFile, bundled.outputFiles[0].text);
  mod = await import(pathToFileURL(ROOT + '/' + outFile).href);
} catch (err) {
  console.log('FAIL module load: ' + (err && err.message ? err.message : err));
  failures++;
} finally {
  rmSync(ROOT + '/' + entry, { force: true });
  rmSync(ROOT + '/' + outFile, { force: true });
}

const Boundary = mod && mod.ControlPanelLoadBoundary;
check('the boundary component is exported', typeof Boundary === 'function');

if (typeof Boundary === 'function') {
  check('derives failed state from a thrown error',
    Boundary.getDerivedStateFromError(new Error('Failed to fetch dynamically imported module')).failed === true);
  const child = { type: 'span', props: {} };
  const ok = new Boundary({ children: child });
  ok.state = { failed: false };
  check('healthy: renders its children untouched', ok.render() === child);
  const bad = new Boundary({ children: child });
  bad.state = { failed: true };
  const out = bad.render();
  check('failed: renders a notice instead of the children', out && out !== child);
  const flat = JSON.stringify(out, (k, v) => (typeof v === 'function' ? 'fn' : v));
  check('failed: the notice carries its test id', flat.includes('control-panel-load-failed'));
  check('failed: the notice has a reload button', flat.includes('"button"') && flat.includes('fn'));
  check('failed: the notice never covers the canvas (corner, pointer-events-none wrapper)',
    flat.includes('pointer-events-none') && flat.includes('pointer-events-auto'));
}

const layout = readFileSync(ROOT + '/components/AppRootLayout.tsx', 'utf8');
// Landing adjustment (BP-1 (a), cc3-judgments-20261219.md): the deck boundary
// is unified into CC-1's AppErrorBoundary and ControlPanelLoadBoundary is
// withdrawn from the layout wiring (it stays an unwired standalone unit, so
// the component checks above still apply). The two wiring pins below assert
// the unified form instead of the withdrawn wrap.
check('wiring: the layout wraps the deck in the unified AppErrorBoundary',
  /<AppErrorBoundary label="deck" placement="bottom">\s*<React\.Suspense fallback=\{null\}>/.test(layout)
  && !layout.includes('<ControlPanelLoadBoundary>'));
check('wiring: the load boundary is not wired into the layout (unified form)',
  !layout.includes("from './controlPanelLoadBoundary'"));
const ui = readFileSync(ROOT + '/lib/uiStrings.ts', 'utf8');
check('strings: both language entries exist',
  /'app\.panelLoadFailed': \{\s*ja: '[^']+',\s*en: '[^']+',?\s*\}/.test(ui) && /'app\.panelLoadReload': \{ ja: '[^']+', en: '[^']+' \}/.test(ui));

console.log(failures === 0 ? 'R5-F19: ALL PASS' : `R5-F19: ${failures} FAILURES`);
if (failures > 0) process.exit(1);
