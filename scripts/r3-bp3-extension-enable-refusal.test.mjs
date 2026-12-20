#!/usr/bin/env node
// r3-bp3-extension-enable-refusal.test.mjs — setExtensionEnabledDetailed returns a
// reason; setExtensionEnabled stays the boolean wrapper; UI separates the
// hash-mismatch message from the persist-failed message.
// Run: node scripts/r3-bp3-extension-enable-refusal.test.mjs
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let failures = 0; let checks = 0;
const check = (name, cond) => { checks += 1; if (!cond) { failures += 1; console.error(`FAIL: ${name}`); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const KEY = 'kalokagathia.extensions.v1';
const store = new Map();
let failWrites = false;
globalThis.window = {
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { if (failWrites) throw new Error('QuotaExceededError'); store.set(k, v); },
    removeItem: (k) => { store.delete(k); },
  },
  addEventListener: () => {},
  removeEventListener: () => {},
};

const root = new URL('..', import.meta.url).pathname;
const manifest = (id) => ({ id, name: 'A', nameEn: 'A', version: '1.0.0', kind: 'rule-set', apiMin: 1, apiMax: 1 });
const rec = (id, enabled = false) => ({ manifest: manifest(id), items: [{ name: 'x', data: { v: 1 } }], contentHash: '', enabled });
const dir = mkdtempSync(join(tmpdir(), 'r3bp3-'));
async function bundle(name) {
  const outfile = join(dir, name);
  await build({
    stdin: { contents: `export * from './lib/gpgpuExtensionStore';`, resolveDir: root, loader: 'ts' },
    bundle: true, format: 'esm', outfile, logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href + '?t=' + Math.random());
}
const H = await bundle('hash.mjs');
const withHash = (r, enabled = false) => ({ ...r, enabled, contentHash: H.extensionContentHash({ manifest: r.manifest, items: r.items }) });
const tamper = (r) => ({ ...r, items: [{ name: 'x', data: { v: 2 } }] });
const load = (list, name) => { store.set(KEY, JSON.stringify(list)); return bundle(name); };

// ---- detailed version ----
{
  const S = await load([withHash(rec('ex.ok')), tamper(withHash(rec('ex.bad')))], 'd1.mjs');
  check('d1 success -> { ok: true }', same(S.setExtensionEnabledDetailed('ex.ok', true), { ok: true }) && S.getExtensionRecord('ex.ok').enabled === true);
  check('d2 missing -> not-found', same(S.setExtensionEnabledDetailed('ex.none', true), { ok: false, reason: 'not-found' }));
  check('d3 tampered enable -> hash-mismatch', same(S.setExtensionEnabledDetailed('ex.bad', true), { ok: false, reason: 'hash-mismatch' }));
  check('d4 tampered record stays disabled', S.getExtensionRecord('ex.bad').enabled === false);
  check('d5 disabling a tampered record -> { ok: true } (guard is enable-only)', same(S.setExtensionEnabledDetailed('ex.bad', false), { ok: true }));
  check('d6 disabling an enabled record -> { ok: true }', same(S.setExtensionEnabledDetailed('ex.ok', false), { ok: true }) && S.getExtensionRecord('ex.ok').enabled === false);
  failWrites = true;
  check('d7 write throws -> persist-failed', same(S.setExtensionEnabledDetailed('ex.ok', true), { ok: false, reason: 'persist-failed' }));
  check('d8 persist-failed leaves memory unchanged', S.getExtensionRecord('ex.ok').enabled === false);
  failWrites = false;
}

// ---- boolean wrapper ----
{
  const S = await load([withHash(rec('ex.ok')), tamper(withHash(rec('ex.bad')))], 'b1.mjs');
  let notified = 0;
  S.subscribeExtensionRecords(() => { notified += 1; });
  check('b1 success -> true', S.setExtensionEnabled('ex.ok', true) === true && notified === 1);
  check('b2 missing -> false', S.setExtensionEnabled('ex.none', true) === false);
  check('b3 hash-mismatch -> false, no notify', S.setExtensionEnabled('ex.bad', true) === false && notified === 1);
  check('b4 disabling tampered -> true', S.setExtensionEnabled('ex.bad', false) === true);
  failWrites = true;
  const before = notified;
  check('b5 persist failure -> false, no notify', S.setExtensionEnabled('ex.ok', false) === false && notified === before);
  failWrites = false;
}

// ---- UI wiring (source pins) ----
{
  const src = readFileSync(join(root, 'components/controlPanelSettingsExtensions.tsx'), 'utf8');
  check('u1 component imports and calls setExtensionEnabledDetailed', /setExtensionEnabledDetailed,/.test(src) && /setExtensionEnabledDetailed\(record\.manifest\.id/.test(src));
  check('u2 component no longer calls the boolean setExtensionEnabled', !/\bsetExtensionEnabled\(/.test(src));
  check('u3 hash-mismatch uses t(settings.extEnableHashMismatch)', /reason === 'hash-mismatch' \? t\('settings\.extEnableHashMismatch'\)/.test(src));
  check('u4 other failures keep EXTENSION_PERSIST_FAILED_MESSAGE', /: EXTENSION_PERSIST_FAILED_MESSAGE\]\)/.test(src));
  check('u5 remove button unchanged', src.includes("setLoadErrors(removeExtension(record.manifest.id) ? [] : [EXTENSION_PERSIST_FAILED_MESSAGE])"));
}

// ---- uiStrings ----
{
  const src = readFileSync(join(root, 'lib/uiStrings.ts'), 'utf8');
  const m = src.match(/'settings\.extEnableHashMismatch': \{ ja: '([^']+)', en: '([^']+)' \}/);
  check('s1 key has non-empty ja and en', !!m && m[1].length > 0 && m[2].length > 0);
  check('s2 key defined exactly once', (src.match(/'settings\.extEnableHashMismatch'/g) || []).length === 1);
}

console.log(`r3-bp3-extension-enable-refusal: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
