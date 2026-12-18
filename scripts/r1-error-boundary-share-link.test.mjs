// R1 H-1 / H-2 dedicated test (2026-12-17).
// H-2: an external (share-link / catalog) config must be normalized and
//      any exception while normalizing/applying must be contained.
// H-1: App must be wrapped by AppErrorBoundary at the root, and the
//      boundary must turn a thrown render error into a recovery panel
//      (getDerivedStateFromError) that can be retried.
import { build } from 'esbuild';
import { unlinkSync, rmdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const BUNDLE = join(mkdtempSync(join(ROOT, '.r1-eb-')), 'bundle.mjs');
await build({
  stdin: {
    contents: [
      `export { safeApplySharedConfig } from ${JSON.stringify(join(ROOT, 'lib/safeApplySharedConfig.ts'))};`,
      `export { AppErrorBoundary, describeBoundaryError } from ${JSON.stringify(join(ROOT, 'components/AppErrorBoundary.tsx'))};`,
      `export { DEFAULT_CONFIG } from ${JSON.stringify(join(ROOT, 'lib/appStateConfig.ts'))};`,
      `export { default as React } from 'react';`,
      `export { renderToStaticMarkup } from 'react-dom/server';`,
    ].join('\n'),
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  jsx: 'automatic', external: ['three', 'react', 'react-dom', 'react/jsx-runtime', 'react-dom/server'],
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); rmdirSync(dirname(BUNDLE)); } catch { /* best effort */ }

let pass = 0; let fail = 0;
function check(name, cond) { if (cond) { pass += 1; } else { fail += 1; console.log(`FAIL: ${name}`); } }

// ---- H-2 ----
{
  let got = null; let failure = null;
  const ok = M.safeApplySharedConfig({ cameraDistance: Number.NaN, bogus: 1 }, (c) => { got = c; }, (r) => { failure = r; });
  check('NaN field: applied', ok === true && failure === null);
  check('NaN field: normalized to finite number', got && Number.isFinite(got.cameraDistance));
  check('missing keys: default-filled', got && Object.keys(got).length > 50);
}
{
  let failure = null; let called = false;
  const ok = M.safeApplySharedConfig({}, () => { called = true; throw new Error('morph exploded'); }, (r) => { failure = r; });
  check('apply throws: contained, returns false', ok === false && called);
  check('apply throws: reason reported', failure === 'morph exploded');
}
for (const bad of [null, undefined, 42, 'x', [1, 2]]) {
  let failure = null; let called = false;
  const ok = M.safeApplySharedConfig(bad, () => { called = true; }, (r) => { failure = r; });
  check(`non-object ${JSON.stringify(bad)}: rejected without applying`, ok === false && !called && typeof failure === 'string');
}
{
  // a throwing notifier must not escape either
  let threw = false;
  try { M.safeApplySharedConfig(null, () => {}, () => { throw new Error('notify'); }); } catch { threw = true; }
  check('throwing onFailure does not escape', !threw);
}

// ---- H-1 ----
{
  const err = new Error('Pass.setRenderer boom');
  const st = M.AppErrorBoundary.getDerivedStateFromError(err);
  check('gDSFE keeps the error', st.error === err);
  check('gDSFE wraps non-Error', M.AppErrorBoundary.getDerivedStateFromError('s').error.message === 's');
  check('describeBoundaryError', M.describeBoundaryError(err) === 'Pass.setRenderer boom');
  const h = M.React.createElement;
  const Ok = () => h('p', null, 'child-ok');
  const html = M.renderToStaticMarkup(h(M.AppErrorBoundary, { label: 't' }, h(Ok)));
  check('healthy child renders through boundary', html.includes('child-ok') && !html.includes('app-error-boundary'));
  const inst = new M.AppErrorBoundary({ children: null, label: 'canvas' });
  inst.state = { error: err, attempt: 0 };
  const fallback = M.renderToStaticMarkup(inst.render());
  check('error state renders recovery panel with message + retry', fallback.includes('app-error-boundary') && fallback.includes('Pass.setRenderer boom') && fallback.includes('再描画'));
}

// ---- wiring: App root wrapped, share-link sites use the safe helper ----
{
  const app = readFileSync(join(ROOT, 'App.tsx'), 'utf8');
  const root = app.slice(app.indexOf('export default function App'));
  check('App root: AppErrorBoundary wraps AppModeGate', /<AppErrorBoundary[^>]*>\s*<AppModeGate[\s\S]*<\/AppModeGate>\s*<\/AppErrorBoundary>/.test(root));
  const eff = app.slice(app.indexOf('const [shareHash, setShareHash]'), app.indexOf('initialPresetSequenceRef.current === null'));
  check('share link effect section located', eff.length > 1000);
  check('share link: no raw applyConfigMorph on external configs', !/applyConfigMorph\((data\.config|local\.config|hit\.config|rec\.config)/.test(eff));
  check('share link: 4 safeApplySharedConfig call sites', (app.match(/safeApplySharedConfig\(/g) ?? []).length === 4);
}

console.log(`r1-error-boundary-share-link: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
