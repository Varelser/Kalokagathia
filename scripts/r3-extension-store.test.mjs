#!/usr/bin/env node
// r3-extension-store.test.mjs — R3 findings M5 (cross-tab overwrite) and
// M6 (shallow load-time validation of persisted records).
// Run: node scripts/r3-extension-store.test.mjs
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let failures = 0; let checks = 0;
const check = (name, cond) => { checks += 1; if (!cond) { failures += 1; console.error(`FAIL: ${name}`); } };

// Minimal window + localStorage with a storage-event hook.
const KEY = 'kalokagathia.extensions.v1';
const store = new Map();
const handlers = {};
globalThis.window = {
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, v); },
    removeItem: (k) => { store.delete(k); },
  },
  addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
  removeEventListener: () => {},
};

const goodManifest = (id = 'example.a') => ({ id, name: 'A', nameEn: 'A', version: '1.0.0', kind: 'rule-set', apiMin: 1, apiMax: 1 });
const goodRecord = (id = 'example.a', enabled = false) => ({ manifest: goodManifest(id), items: [{ name: 'x', data: { v: 1 } }], contentHash: '', enabled });

// Seed the store BEFORE the module loads (it reads once at import time).
// Helpers need the hash function, so build a first bundle for hashing only.
const dir = mkdtempSync(join(tmpdir(), 'r3ext-'));
async function bundle(name) {
  const outfile = join(dir, name);
  await build({
    stdin: {
      contents: `export * from './lib/gpgpuExtensionStore';`,
      resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
    },
    bundle: true, format: 'esm', outfile, logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href + '?t=' + Math.random());
}
const H = await bundle('hash.mjs');
const withHash = (rec, enabled) => ({ ...rec, enabled, contentHash: H.extensionContentHash({ manifest: rec.manifest, items: rec.items }) });

// ---- M6: load-time validation (pure parse function) --------------------------------
{
  const ok = withHash(goodRecord('example.ok'), true);
  const badKind = { ...goodRecord('example.kind'), manifest: { ...goodManifest('example.kind'), kind: 'widget' } };
  const badVersion = { ...goodRecord('example.ver'), manifest: { ...goodManifest('example.ver'), version: 'x' } };
  const badId = { ...goodRecord('Bad Id') };
  const badApi = { ...goodRecord('example.api'), manifest: { ...goodManifest('example.api'), apiMin: 'a', apiMax: 1 } };
  const badItem = { ...goodRecord('example.item'), items: [42] };
  const outOfRange = withHash({ ...goodRecord('example.range'), manifest: { ...goodManifest('example.range'), apiMin: 5, apiMax: 6 } }, true);
  const tampered = { ...withHash(goodRecord('example.tamper'), true), items: [{ name: 'x', data: { v: 2 } }] };
  const parsed = H.parseExtensionRecords(JSON.stringify([ok, badKind, badVersion, badId, badApi, badItem, outOfRange, tampered]), { verifyHash: true });
  const ids = parsed.map((r) => r.manifest.id);
  check('m6a well-formed enabled record survives enabled', ids.includes('example.ok') && parsed.find((r) => r.manifest.id === 'example.ok').enabled === true);
  check('m6b unknown kind dropped', !ids.includes('example.kind'));
  check('m6c bad version dropped', !ids.includes('example.ver'));
  check('m6d malformed id dropped', !ids.includes('Bad Id'));
  check('m6e non-numeric api range dropped', !ids.includes('example.api'));
  check('m6f non-object item dropped', !ids.includes('example.item'));
  const range = parsed.find((r) => r.manifest.id === 'example.range');
  check('m6g out-of-range API record is kept but forced disabled', range !== undefined && range.enabled === false);
  const tamp = parsed.find((r) => r.manifest.id === 'example.tamper');
  check('m6h2 the bare parser (no verifyHash) stays hash-agnostic, as ext1 case 5 pins', H.parseExtensionRecords(JSON.stringify([tampered])).find((r) => r.manifest.id === 'example.tamper').enabled === true);
  check('m6h enabled record whose content no longer matches its hash is forced disabled', tamp !== undefined && tamp.enabled === false);
}

// ---- M6: enabling verifies the hash ---------------------------------------------------
{
  store.set(KEY, JSON.stringify([{ ...withHash(goodRecord('example.t'), false), items: [{ name: 'x', data: { v: 9 } }] }]));
  const S = await bundle('s1.mjs');
  check('m6i enabling a record whose hash does not match is refused', S.setExtensionEnabled('example.t', true) === false
    && S.getExtensionRecord('example.t').enabled === false);
  store.set(KEY, JSON.stringify([withHash(goodRecord('example.u'), false)]));
  const S2 = await bundle('s2.mjs');
  check('m6j enabling an intact record still works', S2.setExtensionEnabled('example.u', true) === true && S2.getExtensionRecord('example.u').enabled === true);
}

// ---- M5: another tab's write is picked up -----------------------------------------------
{
  store.set(KEY, JSON.stringify([withHash(goodRecord('example.one'), false)]));
  for (const k of Object.keys(handlers)) delete handlers[k];
  const S = await bundle('s3.mjs');
  check('m5a store subscribes to storage events', (handlers.storage ?? []).length === 1);
  let notified = 0;
  S.subscribeExtensionRecords(() => { notified += 1; });
  // Another tab registers example.two and writes the full list.
  const next = JSON.stringify([withHash(goodRecord('example.one'), false), withHash(goodRecord('example.two'), false)]);
  store.set(KEY, next);
  for (const fn of handlers.storage ?? []) fn({ key: KEY, newValue: next });
  check('m5b other tab registration appears in this tab', S.getExtensionRecords().some((r) => r.manifest.id === 'example.two'));
  check('m5c listeners are notified', notified === 1);
  for (const fn of handlers.storage ?? []) fn({ key: 'unrelated', newValue: '[]' });
  check('m5d unrelated keys are ignored', S.getExtensionRecords().length === 2 && notified === 1);
  // A later local edit must not erase the other tab's record.
  S.setExtensionEnabled('example.one', true);
  const persisted = JSON.parse(store.get(KEY));
  check('m5e a local edit after the sync keeps the other tab\'s record', persisted.some((r) => r.manifest.id === 'example.two'));
  // Clearing storage in another tab (key === null) empties the list.
  for (const fn of handlers.storage ?? []) fn({ key: null, newValue: null });
  check('m5f storage.clear() in another tab empties the list', S.getExtensionRecords().length === 0);
}

console.log(`r3-extension-store: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
