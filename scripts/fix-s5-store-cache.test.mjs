// FIX-S5-STORE dedicated checks: the payload cache is the
// authoritative read path once hydration settles, so it may
// only name values IndexedDB actually holds. Before the fix,
// putStoragePayload cached the value synchronously before the
// async write (whose boolean result it ignored), and
// writePayloadVerified cached before its read-back check —
// a failed write poisoned the rest of the session's reads.
// Driven against a fake IndexedDB with failure injection.
// NOTE: globals are installed via Reflect.set on purpose —
// a plain assignment in an included JS file augments the
// global's declared type for the whole tsc program.
import { writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

// ---- fake browser environment ----
const idbData = new Map();
const flags = { failPut: false, corruptGet: false };
class FakeRequest {
  constructor() { this.result = undefined; this.onsuccess = null; this.onerror = null; }
  succeed(value) { this.result = value; queueMicrotask(() => this.onsuccess && this.onsuccess()); }
}
class FakeObjectStore {
  constructor(tx) { this.tx = tx; }
  put(record) {
    const req = new FakeRequest();
    this.tx.ops.push(() => {
      if (flags.failPut) { this.tx.fail(); return; }
      idbData.set(record.key, { ...record });
      req.succeed(undefined);
    });
    return req;
  }
  get(key) {
    const req = new FakeRequest();
    this.tx.ops.push(() => {
      const rec = idbData.get(key);
      const out = rec && flags.corruptGet ? { ...rec, value: rec.value + 'X' } : rec;
      req.succeed(out);
    });
    return req;
  }
}
class FakeTransaction {
  constructor() { this.ops = []; this.oncomplete = null; this.onerror = null; this.onabort = null; this.failed = false; }
  objectStore() { return new FakeObjectStore(this); }
  fail() {
    if (this.failed) return;
    this.failed = true;
    queueMicrotask(() => { if (this.onerror) this.onerror(); });
  }
  run() {
    setTimeout(() => {
      for (const op of this.ops) { if (!this.failed) op(); }
      if (!this.failed) queueMicrotask(() => this.oncomplete && this.oncomplete());
    }, 0);
  }
}
class FakeDb {
  constructor() { this.objectStoreNames = { contains: () => true }; }
  createObjectStore() {}
  transaction() { const tx = new FakeTransaction(); tx.run(); return tx; }
}
const fakeDb = new FakeDb();
const fakeIdb = {
  open() {
    const req = new FakeRequest();
    req.onupgradeneeded = null; req.onblocked = null;
    setTimeout(() => { req.result = fakeDb; if (req.onsuccess) req.onsuccess(); }, 0);
    return req;
  },
};
const lsData = new Map();
const fakeWindow = {
  indexedDB: fakeIdb,
  localStorage: {
    getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
    setItem: (k, v) => { lsData.set(k, String(v)); },
    removeItem: (k) => { lsData.delete(k); },
  },
};
Reflect.set(globalThis, 'window', fakeWindow);

// ---- bundle and import the real module ----
const entry = 'scripts/.store-entry.mjs';
writeFileSync(ROOT + '/' + entry, `export { ensureStorageHydration, getHydratedPayload, putStoragePayload, writePayloadVerified } from ${JSON.stringify(ROOT + '/lib/storageDb.ts')};\n`);
let mod;
try {
  const bundled = await build({ entryPoints: [ROOT + '/' + entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  mod = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
} finally {
  rmSync(ROOT + '/' + entry, { force: true });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pollUntil = async (fn, timeoutMs = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { if (fn()) return true; await sleep(25); }
  return fn();
};

check('hydration settles with the fake IndexedDB', (await mod.ensureStorageHydration()) === true);
check('unknown key reads as null after hydration', mod.getHydratedPayload('k1') === null);

// put: success path caches the stored value
mod.putStoragePayload('k1', 'v1');
check('successful put becomes the cached read', await pollUntil(() => mod.getHydratedPayload('k1') === 'v1'));

// put: failure leaves the previous durable value cached
flags.failPut = true;
mod.putStoragePayload('k1', 'v2-bad');
await pollUntil(() => lsData.get('k1') === 'v2-bad'); // the task ran (mirror written after the failed put)
await sleep(50);
check('failed put does not poison the cache', mod.getHydratedPayload('k1') === 'v1');
check('failed put stored nothing in IndexedDB', idbData.get('k1').value === 'v1');
flags.failPut = false;

// verified write: success
check('verified write returns idb', (await mod.writePayloadVerified('k2', 'w1')) === 'idb');
check('verified write is cached', mod.getHydratedPayload('k2') === 'w1');

// verified write: put failure
flags.failPut = true;
check('verified write with failing put returns failed', (await mod.writePayloadVerified('k2', 'w2-bad')) === 'failed');
check('failed verified write does not poison the cache', mod.getHydratedPayload('k2') === 'w1');
flags.failPut = false;

// verified write: read-back mismatch
flags.corruptGet = true;
check('verified write with corrupt read-back returns failed', (await mod.writePayloadVerified('k2', 'w3-bad')) === 'failed');
check('mismatched verified write does not poison the cache', mod.getHydratedPayload('k2') === 'w1');
flags.corruptGet = false;

console.log(failures === 0 ? 'ALL PASS (11 checks)' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
