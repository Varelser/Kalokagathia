// R1 M-7 / L-8(4) — handler identity.
//  M-7: App built onApplyConfig / onApplyConfigSilent / onSaveBredPreset /
//       onSyncApplyPresets / onSyncNotice inline every render. ControlPanel's
//       take-playback effect lists onApplyConfig + onApplyConfigSilent as deps
//       (components/controlPanelPlayTabRender.tsx), so every tick's config
//       write re-rendered App and tore down / re-armed the 50ms interval.
//       The hooks that own the other suspected loops are already safe
//       (useConfigUndoRedo reads applyConfig through a ref) — pinned below
//       as the evidence that part of the finding's premise does not hold.
//  L-8(4): onTogglePlay flipped a closure value; now a functional update.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// evidence that the consumer really depends on identity
check('evidence: take-playback effect depends on onApplyConfig + onApplyConfigSilent',
  read('components/controlPanelPlayTabRender.tsx').includes('}, [isPlaying, take, loop, onApplyConfig, onApplyConfigSilent, interpolate]);'));
check('evidence: useConfigUndoRedo holds applyConfig in a ref (premise for that hook does not hold)',
  read('lib/useConfigUndoRedo.ts').includes('applyConfigRef.current = applyConfig;'));
check('evidence: AppEmbedPlayer holds embedControl in a ref (embedControl identity is harmless)',
  read('components/AppEmbedPlayer.tsx').includes('embedHandlersRef.current = embedControl;'));

const app = read('App.tsx');
check('App imports useStableCallbacks', app.includes("from './lib/useStableCallbacks'"));
check('App wraps the five handlers with useStableCallbacks', /const stableHandlers = useStableCallbacks\(\{[\s\S]*?onApplyConfig:[\s\S]*?onApplyConfigSilent:[\s\S]*?onSaveBredPreset:[\s\S]*?onSyncApplyPresets:[\s\S]*?onSyncNotice:/.test(app));
check('App feeds the stable handlers into the bridge', app.includes('...stableHandlers,'));
check('embed onTogglePlay is a functional update', app.includes('onTogglePlay={() => ui.setIsPlaying((playing) => !playing)}') && !app.includes('ui.setIsPlaying(!ui.isPlaying)'));

const BUNDLE = join(ROOT, 'scripts', `.r1-m7-test-${process.pid}.mjs`);
let lib = null;
try {
  await build({
    stdin: { contents: "export { useStableCallbacks } from './lib/useStableCallbacks.ts'; export { default as React } from 'react';", resolveDir: ROOT, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
    external: ['react'],
  });
  lib = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (error) {
  check(`useStableCallbacks bundles (${String(error.message).split('\n')[0]})`, false);
}
if (lib) {
  // Minimal hook dispatcher emulating one mounted component across renders.
  const internals = lib.React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots = []; let cursor = 0; let layoutEffects = [];
  const dispatcher = {
    useRef: (init) => { const i = cursor++; slots[i] ??= { current: init }; return slots[i]; },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || deps.some((d, k) => d !== slots[i].deps[k]) || deps.length !== slots[i].deps.length) slots[i] = { v: fn(), deps }; return slots[i].v; },
    useLayoutEffect: (fn) => { cursor++; layoutEffects.push(fn); },
  };
  const render = (handlers) => {
    cursor = 0; layoutEffects = [];
    const prev = internals.H; internals.H = dispatcher;
    try { const out = lib.useStableCallbacks(handlers); layoutEffects.forEach((f) => f()); return out; } finally { internals.H = prev; }
  };
  const calls = [];
  const r1 = render({ a: (x) => { calls.push(`a1:${x}`); return 'r1'; }, b: () => calls.push('b1') });
  const r2 = render({ a: (x) => { calls.push(`a2:${x}`); return 'r2'; }, b: () => calls.push('b2') });
  check('identity is stable across renders', r1.a === r2.a && r1.b === r2.b);
  check('same keys', Object.keys(r1).join() === 'a,b');
  check('a call runs the LATEST closure, forwards args and the return value', r2.a(7) === 'r2' && calls.join() === 'a2:7');
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
