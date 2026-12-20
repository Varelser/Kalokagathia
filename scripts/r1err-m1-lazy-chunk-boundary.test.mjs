// R1 M-1: lazy mode-player chunks (kiosk / stream / embed) had no
// boundary — a rejected import() blanked the page with no recovery.
// Pins: importWithRetry, the reload-loop guard, the boundary, and the
// App.tsx wiring (every Suspense for a lazy player sits inside the
// boundary; kiosk / stream reload unattended, embed shows a button).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };

const app = readFileSync(join(ROOT, 'App.tsx'), 'utf8');
// --- App wiring (runs first so it works against a tree without the new modules)
check('App imports LazyChunkBoundary', app.includes("from './components/LazyChunkBoundary'"));
check('App imports importWithRetry', app.includes("from './lib/lazyImportRetry'"));
check('all three lazy factories go through importWithRetry', (app.match(/React\.lazy\(\(\) =>\s*\n?\s*importWithRetry\(/g) ?? []).length === 3);
const boundaryOpen = (app.match(/<LazyChunkBoundary mode="(auto|manual)">\s*\n?\s*<React\.Suspense/g) ?? []).length;
check('each of the 3 Suspense wrappers is inside a LazyChunkBoundary', boundaryOpen === 3);
check('kiosk is auto-reload', /<LazyChunkBoundary mode="auto">\s*<React\.Suspense fallback=\{null\}>\s*<AppKioskPlayer/.test(app));
check('stream is auto-reload', /<LazyChunkBoundary mode="auto">\s*<React\.Suspense fallback=\{null\}>\s*<AppStreamPlayer/.test(app));
check('embed is manual', /<LazyChunkBoundary mode="manual">\s*<React\.Suspense fallback=\{null\}>\s*<AppEmbedPlayer/.test(app));

let lib;
try {
  const BUNDLE = join(ROOT, 'scripts', `.r1-m1-test-${process.pid}.mjs`);
  await build({
    stdin: {
      contents: `
        export * from './lib/lazyImportRetry.ts';
        export { LazyChunkBoundary } from './components/LazyChunkBoundary.tsx';
        export { renderToStaticMarkup } from 'react-dom/server';
        export { default as React } from 'react';
      `,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent', jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime'],
  });
  lib = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (error) {
  check(`new modules bundle (${String(error.message).split('\n')[0]})`, false);
}

if (lib) {
  const { importWithRetry, shouldAutoReload, CHUNK_RELOAD_GUARD_KEY, LazyChunkBoundary, renderToStaticMarkup } = lib;
  const noSleep = async () => {};

  // importWithRetry
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls < 3) throw new Error(`fail ${calls}`); return 'ok'; };
  check('retries until success (3rd attempt)', (await importWithRetry(flaky, { sleep: noSleep })) === 'ok' && calls === 3);
  calls = 0;
  const dead = async () => { calls += 1; throw new Error(`dead ${calls}`); };
  let thrown = null;
  try { await importWithRetry(dead, { sleep: noSleep, retries: 2 }); } catch (e) { thrown = e; }
  check('gives up after retries+1 attempts and throws the LAST error', calls === 3 && thrown?.message === 'dead 3');
  calls = 0;
  try { await importWithRetry(dead, { sleep: noSleep, retries: 0 }); } catch { /* expected */ }
  check('retries:0 means a single attempt', calls === 1);
  const waits = [];
  calls = 0;
  try { await importWithRetry(dead, { sleep: async (ms) => { waits.push(ms); }, retries: 2, delayMs: 100 }); } catch { /* expected */ }
  check('backoff grows linearly (100, 200)', waits.join(',') === '100,200');

  // shouldAutoReload
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } }; };
  const st = mem();
  const r = [0, 1000, 2000, 3000].map((t) => shouldAutoReload(st, t));
  check('3 reloads allowed, 4th refused inside the window', r.join(',') === 'true,true,true,false');
  check('allowed again after the window passes', shouldAutoReload(st, 10 * 60_000) === true);
  check('null storage never reloads', shouldAutoReload(null, 0) === false);
  check('throwing storage never reloads', shouldAutoReload({ getItem() { throw new Error('x'); }, setItem() {} }, 0) === false);
  const garbage = mem(); garbage.setItem(CHUNK_RELOAD_GUARD_KEY, '{not json');
  check('corrupt guard record fails closed', shouldAutoReload(garbage, 0) === false);

  // boundary
  const derived = LazyChunkBoundary.getDerivedStateFromError(new Error('Failed to fetch dynamically imported module'));
  check('getDerivedStateFromError keeps the Error', derived.error instanceof Error);
  check('non-Error throw is wrapped', LazyChunkBoundary.getDerivedStateFromError('x').error instanceof Error);
  const inst = new LazyChunkBoundary({ mode: 'manual', children: 'child' });
  check('renders children while healthy', inst.render() === 'child');
  inst.state = { ...inst.state, ...derived };
  const html = renderToStaticMarkup(inst.render());
  check('fallback has the alert + reload button (not a blank page)', html.includes('data-testid="lazy-chunk-error"') && html.includes('data-testid="lazy-chunk-reload"'));

  // componentDidCatch: manual never reloads; auto schedules once when allowed
  const prevWindow = globalThis.window;
  const prevConsoleError = console.error;
  console.error = () => {};
  let reloads = 0;
  const sessionStorage = mem();
  globalThis.window = { sessionStorage, location: { reload: () => { reloads += 1; } } };
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  const auto = new LazyChunkBoundary({ mode: 'auto', children: null, autoReloadDelayMs: 1234 });
  let setStateCalls = 0;
  auto.setState = () => { setStateCalls += 1; };
  auto.componentDidCatch(new Error('boom'));
  check('auto mode schedules ONE reload with the configured delay', timers.length === 1 && timers[0].ms === 1234 && setStateCalls === 1);
  timers[0].fn();
  check('scheduled callback reloads the page', reloads === 1);
  const manual = new LazyChunkBoundary({ mode: 'manual', children: null });
  manual.setState = () => {};
  manual.componentDidCatch(new Error('boom'));
  check('manual mode schedules nothing', timers.length === 1);
  globalThis.setTimeout = realSetTimeout;
  console.error = prevConsoleError;
  globalThis.window = prevWindow;
  if (prevWindow === undefined) delete globalThis.window;
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
