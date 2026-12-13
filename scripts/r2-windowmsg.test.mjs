// FIX-R2-S2-WINDOWMSG (S2-20 / MED-11) dedicated test:
// the guards accept well-formed messages of every
// variant and reject right-envelope / broken-payload
// messages that used to crash the consumers.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-windowmsg-entry.ts');
fs.writeFileSync(entry, `
export { isScriptBakeWindowHostMessage, isScriptBakeWindowClientMessage, isScriptBakeWindowSlice, buildScriptBakeWindowSlice, pickScriptBakeWindowPatch } from ${JSON.stringify(join(process.cwd(), 'lib/scriptBakeWindow.ts'))};
export { SCRIPT_CONFIG_DEFAULTS } from ${JSON.stringify(join(process.cwd(), 'lib/gpgpuScriptBake.ts'))};
`);
const out = join(tmpdir(), 'r2-windowmsg-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const S = 'sess-1';
const slice = M.buildScriptBakeWindowSlice(M.SCRIPT_CONFIG_DEFAULTS);

// Well-formed messages pass.
ok('connect passes', M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-connect', sessionId: S, slice }));
ok('slice passes', M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-slice', sessionId: S, slice }));
ok('bake-result passes', M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-bake-result', sessionId: S, ok: true, summary: 'x', outputHash: 'h' }));
ok('ready passes', M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-ready', sessionId: S }));
ok('closed passes', M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-closed', sessionId: S }));
ok('patch passes', M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-patch', sessionId: S, patch: { gpgpuScriptSource: 'x' } }));
ok('run-bake passes', M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-run-bake', sessionId: S, source: 'src' }));

// Broken payloads are refused (these used to pass).
ok('connect without slice refused', !M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-connect', sessionId: S }));
ok('slice with a numeric source refused', !M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-slice', sessionId: S, slice: { ...slice, gpgpuScriptSource: 42 } }));
ok('slice with an unknown target refused', !M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-slice', sessionId: S, slice: { ...slice, gpgpuScriptTarget: 'nope' } }));
ok('slice with a NaN seed refused', !M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-slice', sessionId: S, slice: { ...slice, gpgpuScriptSeed: NaN } }));
ok('bake-result without ok refused', !M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-bake-result', sessionId: S, summary: 'x', outputHash: 'h' }));
ok('patch = null refused', !M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-patch', sessionId: S, patch: null }));
ok('patch = string refused', !M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-patch', sessionId: S, patch: 'x' }));
ok('run-bake without source refused', !M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-run-bake', sessionId: S }));
ok('unknown type still refused', !M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-bogus', sessionId: S, slice }));
ok('slice validator agrees with the builder', M.isScriptBakeWindowSlice(slice) && !M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptEnabled: 'yes' }));

// The accepted patch still flows through the sanitizer.
{
  const msg = { type: 'script-bake-window-patch', sessionId: S, patch: { gpgpuScriptSource: 'ok', gpgpuScriptOutputHash: 'forged' } };
  ok('accepted patch is sanitised as before', M.isScriptBakeWindowClientMessage(msg)
    && M.pickScriptBakeWindowPatch(msg.patch).gpgpuScriptSource === 'ok'
    && !('gpgpuScriptOutputHash' in M.pickScriptBakeWindowPatch(msg.patch)));
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
