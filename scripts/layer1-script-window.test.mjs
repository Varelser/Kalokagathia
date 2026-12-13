// Layer-1 test: script authoring window (SCRIPT-WINDOW)
// — the window protocol: the slice carries the six
// authoring keys, a patch can only move the four writable
// ones (never the format version or the recorded output
// hash), the message guards and the URL builder follow
// the established window discipline, and the panel keeps
// only a summary (no source editor) while the window
// carries the editing surface.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'script-window-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.script-window-entry.ts'), `
export {
  SCRIPT_BAKE_WINDOW_MODE_VALUE, buildScriptBakeWindowSlice, pickScriptBakeWindowPatch,
  isScriptBakeWindowHostMessage, isScriptBakeWindowClientMessage,
  buildScriptBakeWindowUrl, createScriptBakeWindowSessionId,
} from '${ROOT}/lib/scriptBakeWindow';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.script-window-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};

const sliceIn = {
  gpgpuScriptEnabled: true, gpgpuScriptTarget: 'attrBake', gpgpuScriptSource: 'import math',
  gpgpuScriptSeed: 7, gpgpuScriptFormatVersion: 1, gpgpuScriptOutputHash: 'abc',
  unrelated: 'nope',
};

// ── Protocol ───────────────────────────────────────────
{
  const slice = M.buildScriptBakeWindowSlice(sliceIn);
  ok(Object.keys(slice).length === 6 && slice.gpgpuScriptOutputHash === 'abc' && !('unrelated' in slice),
    'the slice carries exactly the six authoring keys');
  const patch = M.pickScriptBakeWindowPatch({
    gpgpuScriptEnabled: false, gpgpuScriptTarget: 'emitterList', gpgpuScriptSource: 'x = 1',
    gpgpuScriptSeed: 12.9, gpgpuScriptFormatVersion: 99, gpgpuScriptOutputHash: 'forged',
  });
  ok(patch.gpgpuScriptEnabled === false && patch.gpgpuScriptTarget === 'emitterList'
    && patch.gpgpuScriptSource === 'x = 1' && patch.gpgpuScriptSeed === 12,
    'a patch keeps the four writable keys (seed floored)');
  ok(!('gpgpuScriptFormatVersion' in patch) && !('gpgpuScriptOutputHash' in patch),
    'a patch can never move the format version or the recorded output hash');
  ok(M.pickScriptBakeWindowPatch({ gpgpuScriptTarget: 'bogus' }).gpgpuScriptTarget === undefined,
    'an unknown target is dropped from the patch');
  ok(M.pickScriptBakeWindowPatch({ gpgpuScriptSeed: -4 }).gpgpuScriptSeed === 0
    && M.pickScriptBakeWindowPatch({ gpgpuScriptSeed: Number.NaN }).gpgpuScriptSeed === undefined,
    'the seed clamps into range and a non-finite seed is dropped');
}
{
  ok(M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-connect', sessionId: 's', slice: { gpgpuScriptEnabled: true, gpgpuScriptTarget: 'attrBake', gpgpuScriptSource: '', gpgpuScriptSeed: 0, gpgpuScriptFormatVersion: 1, gpgpuScriptOutputHash: '' } })
    && !M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-patch', sessionId: 's', patch: {} })
    && !M.isScriptBakeWindowHostMessage({ type: 'other', sessionId: 's' })
    && !M.isScriptBakeWindowHostMessage(null),
    'the host-message guard accepts only connect/slice');
  ok(M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-ready', sessionId: 's' })
    && M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-closed', sessionId: 's' })
    && !M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-connect', sessionId: 's' }),
    'the client-message guard accepts only ready/patch/closed');
  const url = M.buildScriptBakeWindowUrl('http://localhost:5173/', 'sess1');
  ok(url.includes('appMode=script-bake') && url.includes('scriptBakeBridgeSession=sess1'),
    'the URL builder routes the mode and the session');
  ok(M.createScriptBakeWindowSessionId().startsWith('script-bake-window-'), 'session ids carry the window prefix');
}

// ── Surfaces (source pins) ─────────────────────────────
{
  const panel = readFileSync(join(ROOT, 'components', 'controlPanelGlobalDisplayGpgpuScriptBake.tsx'), 'utf8');
  ok(!panel.includes('<textarea'), 'the panel no longer carries a source editor');
  // F1-U1-GLOBAL follow-up (2026-12-07): both strings moved
  // into the deep dictionary; the pin follows the references
  // (the exact strings must still exist verbatim, in their
  // new home).
  const uiStrings = readFileSync(join(ROOT, 'lib', 'uiStrings.ts'), 'utf8');
  ok(panel.includes("t('global.gpgpuScriptBake.editInWindow')") && panel.includes("t('global.gpgpuScriptBake.outputHashLabel')")
    && uiStrings.includes("'global.gpgpuScriptBake.editInWindow': { ja: '別ウィンドウで編集'")
    && uiStrings.includes("'global.gpgpuScriptBake.outputHashLabel': { ja: '出力ハッシュ:'"),
    'the panel is a summary plus the window entry');
  ok(panel.includes('validateScriptConfig(merged)'), 'the host validates every patch through the script contract');
  const win = readFileSync(join(ROOT, 'components', 'ScriptBakeWindow.tsx'), 'utf8');
  ok(win.includes('<textarea') && win.includes('検証を実行') && win.includes('最後に動いた版が立っています'),
    'the window carries the editor, the validation run and the standing notice');
  ok(win.includes("event.key === 'Escape'") && win.includes('script-bake-window-closed'),
    'the window follows the close discipline (Esc + closed notice)');
  const gate = readFileSync(join(ROOT, 'components', 'AppModeGate.tsx'), 'utf8');
  ok(gate.includes('SCRIPT_BAKE_WINDOW_MODE_VALUE') && gate.includes('<ScriptBakeWindow />'),
    'the app-mode gate routes the new window');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
