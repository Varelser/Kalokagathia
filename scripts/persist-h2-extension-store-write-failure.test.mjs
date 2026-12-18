// R3-PERSIST H2 dedicated test: extension store write failures must not be
// silent. A failed localStorage write rolls the in-memory list back and is
// reported to the caller (register/remove/setEnabled).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'persist-h2-entry.ts');
fs.writeFileSync(entry, `export * from ${JSON.stringify(join(CWD, 'lib/gpgpuExtensionStore.ts'))};`);
const out = join(tmpdir(), 'persist-h2-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });

// Fake browser storage with a switchable failure.
const data = new Map();
let failWrites = false;
globalThis.window = {
  localStorage: {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { if (failWrites) throw new Error('QuotaExceededError'); data.set(k, v); },
  },
};
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const known = new Set(['particleSize']);
const pkgOf = (n) => ({
  manifest: { id: `test.pkg-${n}`, name: `P${n}`, nameEn: `P${n}`, version: '1.0.0', kind: 'rule-set', apiMin: 1, apiMax: 99 },
  items: [{ name: 'item', data: { n } }],
});
const probe = M.validateExtensionPackage(pkgOf(0), known);
if (!probe.ok) { console.log('SETUP: probe package invalid:', probe.errors); }

let notified = 0;
M.subscribeExtensionRecords(() => { notified++; });

// 1. healthy write
const r1 = M.registerExtensionPackage(pkgOf(1), known);
ok('healthy register succeeds', r1.ok === true && !!r1.record);
ok('healthy register persisted', JSON.parse(data.get('kalokagathia.extensions.v1')).length === 1);
const afterOk = notified;

// 2. register while storage fails
failWrites = true;
const r2 = M.registerExtensionPackage(pkgOf(2), known);
ok('failed register is reported (ok:false)', r2.ok === false);
ok('failed register carries a reason', Array.isArray(r2.errors) && r2.errors.length > 0);
ok('failed register rolled back in memory', M.getExtensionRecords().length === 1);
ok('failed register did not notify listeners', notified === afterOk);

// 3. enable while storage fails
ok('failed setEnabled returns false', M.setExtensionEnabled('test.pkg-1', true) === false);
ok('failed setEnabled leaves flag untouched', M.getExtensionRecord('test.pkg-1').enabled === false);

// 4. remove while storage fails
ok('failed remove returns false', M.removeExtension('test.pkg-1') === false);
ok('failed remove keeps the record', !!M.getExtensionRecord('test.pkg-1'));

// 5. storage recovers
failWrites = false;
ok('enable works after recovery', M.setExtensionEnabled('test.pkg-1', true) === true);
ok('enabled flag persisted', JSON.parse(data.get('kalokagathia.extensions.v1'))[0].enabled === true);
ok('remove works after recovery', M.removeExtension('test.pkg-1') === true && M.getExtensionRecords().length === 0);
ok('unknown id remove is false', M.removeExtension('nope.nope') === false);

console.log(`persist-h2-extension-store-write-failure: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
