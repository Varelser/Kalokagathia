// FIX-S2-CONFIG — GpgpuScriptBakeStore.applyConfig takes
// a Partial patch; it must merge over the current slice.
// Validating the raw candidate filled every unmentioned
// key from the defaults, so a one-key patch silently
// reset the rest of the script configuration
// (review S2 #8).
import { build } from 'esbuild';
import {mkdtempSync,  writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.fix-s2-config-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-s2-config-apply-')), 'bundle.mjs');
writeFileSync(ENTRY, `export { GpgpuScriptBakeStore } from ${JSON.stringify(join(ROOT, 'lib/gpgpuScriptBake.ts'))};`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const { GpgpuScriptBakeStore } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

const SRC = 'import numpy as np\ndef bake(state):\n    state["channels"]["rand"] = state["pos"][:, 0]\n';
const store = new GpgpuScriptBakeStore({
  gpgpuScriptEnabled: true,
  gpgpuScriptTarget: 'attrBake',
  gpgpuScriptSource: SRC,
  gpgpuScriptSeed: 42,
});
ok(store.current.gpgpuScriptSeed === 42 && store.current.gpgpuScriptSource === SRC, 'fixture store carries the custom slice');

// A seed-only patch keeps source, target and enabled.
{
  const v = store.applyConfig({ gpgpuScriptSeed: 7 });
  ok(v.ok, 'seed patch validates', v.ok ? '' : v.error);
  ok(store.current.gpgpuScriptSeed === 7, 'seed patch applies');
  ok(store.current.gpgpuScriptSource === SRC, 'seed patch keeps the source');
  ok(store.current.gpgpuScriptTarget === 'attrBake' && store.current.gpgpuScriptEnabled === true, 'seed patch keeps target and enabled');
}

// A target-only patch keeps the seed set above.
{
  const v = store.applyConfig({ gpgpuScriptTarget: 'initialState' });
  ok(v.ok && store.current.gpgpuScriptTarget === 'initialState' && store.current.gpgpuScriptSeed === 7,
    'target patch keeps the previously patched seed');
}

// An explicit value still wins over the current slice
// (a deliberate reset remains possible).
{
  const v = store.applyConfig({ gpgpuScriptSeed: 0 });
  ok(v.ok && store.current.gpgpuScriptSeed === 0, 'explicit seed 0 applies');
}

// A failing patch retains the current slice exactly.
{
  const before = { ...store.current };
  const v = store.applyConfig({ gpgpuScriptSeed: -1 });
  ok(!v.ok, 'invalid patch is refused');
  ok(JSON.stringify(store.current) === JSON.stringify(before), 'invalid patch retains the current slice');
  ok(v.retained && JSON.stringify(v.retained) === JSON.stringify(before), 'refusal reports the retained slice');
}

console.log(`fix-s2-config: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
