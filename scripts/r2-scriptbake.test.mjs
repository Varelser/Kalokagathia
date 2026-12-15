// FIX-R2-MED-SCRIPTBAKE (MED-7) dedicated test: the
// output-hash stamp lands only on the config the bake
// ran against.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-scriptbake-entry.ts');
fs.writeFileSync(entry, `
export { GpgpuScriptBakeStore, hashScriptSource } from ${JSON.stringify(join(process.cwd(), 'lib/gpgpuScriptBake.ts'))};
`);
const out = join(tmpdir(), 'r2-scriptbake-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const outputs = { pos: new Float32Array([1, 2, 3]) };

// Matching provenance: the stamp lands.
{
  const store = new M.GpgpuScriptBakeStore({ gpgpuScriptSource: 'src-a', gpgpuScriptEnabled: true });
  const bake = store.recordGoodBake(outputs, 'hash-a', { sourceHash: M.hashScriptSource('src-a'), target: store.current.gpgpuScriptTarget });
  ok('matching bake records', bake.hash === 'hash-a' && bake.sourceHash === M.hashScriptSource('src-a'));
  ok('matching bake stamps the current config', store.current.gpgpuScriptOutputHash === 'hash-a');
}
// Config swapped mid-flight: the bake records with its
// own provenance, the new config keeps its own stamp.
{
  const store = new M.GpgpuScriptBakeStore({ gpgpuScriptSource: 'src-a', gpgpuScriptEnabled: true });
  const target = store.current.gpgpuScriptTarget;
  const applied = store.applyConfig({ gpgpuScriptSource: 'src-b' });
  ok('mid-flight config applies', applied.ok === true);
  const bake = store.recordGoodBake(outputs, 'hash-a', { sourceHash: M.hashScriptSource('src-a'), target });
  ok('stale bake still records with its provenance', bake.sourceHash === M.hashScriptSource('src-a'));
  ok('new config does NOT inherit the old hash', store.current.gpgpuScriptOutputHash !== 'hash-a');
  ok('new config source untouched', store.current.gpgpuScriptSource === 'src-b');
}
// Legacy no-provenance call: stamps as before.
{
  const store = new M.GpgpuScriptBakeStore({ gpgpuScriptSource: 'src-a' });
  store.recordGoodBake(outputs, 'hash-legacy');
  ok('legacy call stamps', store.current.gpgpuScriptOutputHash === 'hash-legacy');
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
