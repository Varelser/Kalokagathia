// FIX-R2-S2-STORE (S2-18) dedicated test: the host keeps
// one standing store across runs, so a failed run after a
// successful one reports the retained last-good bake.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-store-entry.ts');
fs.writeFileSync(entry, `
export { executeScriptBakeRun, resetScriptBakeHostStore } from ${JSON.stringify(join(process.cwd(), 'lib/gpgpuScriptBakeHost.ts'))};
export { hashScriptSource, SCRIPT_CONFIG_DEFAULTS } from ${JSON.stringify(join(process.cwd(), 'lib/gpgpuScriptBake.ts'))};
`);
const out = join(tmpdir(), 'r2-store-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const inputs = { positions: new Float32Array(12), velocities: new Float32Array(12) };
const sliceA = { ...M.SCRIPT_CONFIG_DEFAULTS, gpgpuScriptSource: '# src a\n', gpgpuScriptEnabled: true };
const sliceB = { ...M.SCRIPT_CONFIG_DEFAULTS, gpgpuScriptSource: '# src b\n', gpgpuScriptEnabled: true };

const seenStores = [];
function fakeFactory(mode) {
  return (store) => {
    seenStores.push(store);
    return {
      async bakeOne() {
        if (mode === 'good') {
          const src = store.current.gpgpuScriptSource;
          store.recordGoodBake({ pos: new Float32Array(3) }, `hash-${src}`, {
            sourceHash: M.hashScriptSource(src), target: store.current.gpgpuScriptTarget,
          });
          return { ok: true, hash: `hash-${src}`, target: store.current.gpgpuScriptTarget, retained: null, workerExecMs: 5, startupMs: 0, channels: {} };
        }
        return { ok: false, error: 'boom', retained: store.lastGoodBake, workerExecMs: 1, startupMs: 0 };
      },
      dispose() {},
    };
  };
}

M.resetScriptBakeHostStore();
const r1 = await M.executeScriptBakeRun({ slice: sliceA, inputs, createRunner: fakeFactory('good') });
ok('first run succeeds', r1.ok === true && r1.outputHash === 'hash-# src a\n');
const r2 = await M.executeScriptBakeRun({ slice: sliceB, inputs, createRunner: fakeFactory('bad') });
ok('second run fails', r2.ok === false);
ok('the SAME store served both runs', seenStores.length === 2 && seenStores[0] === seenStores[1]);
ok('failed run reports the retained last-good bake', r2.summary.includes('直前の動作版のベイク出力を維持しています'));
ok('standing store config advanced to the second slice', seenStores[1].current.gpgpuScriptSource === '# src b\n');
ok('standing store still holds the first good bake', seenStores[1].lastGoodBake?.hash === 'hash-# src a\n');

M.resetScriptBakeHostStore();
const r3 = await M.executeScriptBakeRun({ slice: sliceA, inputs, createRunner: fakeFactory('good') });
ok('after reset a fresh store is created', seenStores.length === 3 && seenStores[2] !== seenStores[0] && r3.ok === true);

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
