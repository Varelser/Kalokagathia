// FIX-456 dedicated checks: the three storageDb defects found by the
// Astra 6.3 full audit (B1/B2) and the startup-prune ordering defect.
//   (a) a failed IndexedDB read was collapsed to null ("absent"), so
//       hydration could migrate the stale localStorage mirror over a
//       newer IndexedDB payload;
//   (b) putStoragePayload hid write failures from callers and still
//       mirrored the new value into localStorage, leaving a value the
//       IndexedDB-first read path could never see again;
//   (c) the startup prune in index.tsx ran before migration and could
//       delete an unmigrated, legitimate oversized payload; the fix
//       moves the migrated keys' prune behind hydration via
//       pruneOversizedMirroredPayloads, which only removes a
//       localStorage copy IndexedDB provably holds.
// Driven against a fake IndexedDB with failure injection (same harness
// shape as fix-s5-store-cache). Each scenario group imports a fresh
// copy of the bundle because hydration is one-shot per module.
// On the pre-fix module the (a)/(b)/(c) checks FAIL; after the fix all
// checks pass.
// NOTE: globals are installed via Reflect.set on purpose — a plain
// assignment in an included JS file augments the global's declared
// type for the whole tsc program.
import { writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
let total = 0;
const check = (name, ok, detail) => {
  total += 1;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !detail ? '' : ` — ${detail}`));
  if (!ok) failures++;
};

// ---- fake browser environment ----
const idbData = new Map();
const lsData = new Map();
const flags = { failPut: false, failGets: 0 };
class FakeRequest {
  constructor() { this.result = undefined; this.onsuccess = null; this.onerror = null; }
  succeed(value) { this.result = value; queueMicrotask(() => this.onsuccess && this.onsuccess()); }
  fail() { queueMicrotask(() => this.onerror && this.onerror()); }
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
      if (flags.failGets > 0) { flags.failGets -= 1; req.fail(); return; }
      req.succeed(idbData.get(key));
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
const fakeWindow = {
  indexedDB: fakeIdb,
  localStorage: {
    getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
    setItem: (k, v) => { lsData.set(k, String(v)); },
    removeItem: (k) => { lsData.delete(k); },
  },
};
Reflect.set(globalThis, 'window', fakeWindow);

// ---- bundle the real module once; import fresh copies per group ----
const entry = 'scripts/.fix456-entry.mjs';
const bundleFiles = [];
let bundleText;
try {
  writeFileSync(ROOT + '/' + entry, `export * from ${JSON.stringify(ROOT + '/lib/storageDb.ts')};\n`);
  const bundled = await build({ entryPoints: [ROOT + '/' + entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  bundleText = bundled.outputFiles[0].text;
} finally {
  rmSync(ROOT + '/' + entry, { force: true });
}
const freshModule = async (tag) => {
  const file = `scripts/.fix456-bundle-${tag}.mjs`;
  bundleFiles.push(file);
  writeFileSync(ROOT + '/' + file, bundleText);
  return import(ROOT + '/' + file);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pollUntil = async (fn, timeoutMs = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { if (fn()) return true; await sleep(25); }
  return fn();
};
const resetStores = () => { idbData.clear(); lsData.clear(); flags.failPut = false; flags.failGets = 0; };
const seedIdb = (mod, key, value) => idbData.set(key, { key, value, updatedAt: '2026-01-01T00:00:00.000Z', sourceVersion: 1 });

try {
  // ---- (a) a failed read must not authorise overwriting IndexedDB ----
  {
    resetStores();
    const S = await freshModule('a');
    const KEY = S.PROJECT_PAYLOAD_KEY;
    seedIdb(S, KEY, 'B-NEW');
    lsData.set(KEY, 'A-OLD');
    flags.failGets = 1; // the first hydration read errors out
    const ok = await S.ensureStorageHydration();
    check('(a) hydration reports unavailable when a read fails', ok === false, `ok=${ok}`);
    check('(a) IndexedDB payload is NOT overwritten by the stale mirror',
      idbData.get(KEY)?.value === 'B-NEW', `idb=${idbData.get(KEY)?.value}`);
    check('(a) no payload is served from the cache after a failed read',
      S.getHydratedPayload(KEY) === undefined, `cache=${S.getHydratedPayload(KEY)}`);
    const ok2 = await S.ensureStorageHydration();
    check('(a) a later hydration retries and succeeds', ok2 === true, `ok2=${ok2}`);
    check('(a) after the retry the IndexedDB payload is served',
      S.getHydratedPayload(KEY) === 'B-NEW', `cache=${S.getHydratedPayload(KEY)}`);
  }

  // ---- (a-adjacent) a failed migration copy must not hide the payload ----
  {
    resetStores();
    const S = await freshModule('b');
    const KEY = S.PRESETS_PAYLOAD_KEY;
    lsData.set(KEY, 'P-OLD');
    flags.failPut = true; // the migration copy cannot land
    const ok = await S.ensureStorageHydration();
    check('(a2) hydration still settles when a migration copy fails', ok === true, `ok=${ok}`);
    check('(a2) the localStorage payload is served for the session, not hidden as absent',
      S.getHydratedPayload(KEY) === 'P-OLD', `cache=${S.getHydratedPayload(KEY)}`);
    check('(a2) nothing was stored in IndexedDB', idbData.has(KEY) === false);
    flags.failPut = false;
  }

  // ---- (b) put failures are reported and never mirrored ----
  {
    resetStores();
    const S = await freshModule('c');
    const KEY = 'k456';
    check('(b) hydration settles', (await S.ensureStorageHydration()) === true);
    check('(b) verified seed write succeeds', (await S.writePayloadVerified(KEY, 'OLD')) === 'idb');
    check('(b) seed is mirrored', lsData.get(KEY) === 'OLD');
    flags.failPut = true;
    const outcome = await S.putStoragePayload(KEY, 'NEW');
    await pollUntil(() => lsData.get(KEY) === 'NEW', 1500); // pre-fix sync signal only
    check('(b) a failed put reports "failed"', outcome === 'failed', `outcome=${outcome}`);
    check('(b) a failed put does NOT update the localStorage mirror',
      lsData.get(KEY) === 'OLD', `ls=${lsData.get(KEY)}`);
    check('(b) a failed put stores nothing in IndexedDB', idbData.get(KEY)?.value === 'OLD');
    check('(b) a failed put leaves the previous durable value cached',
      S.getHydratedPayload(KEY) === 'OLD', `cache=${S.getHydratedPayload(KEY)}`);
    flags.failPut = false;
    const outcome2 = await S.putStoragePayload(KEY, 'NEW2');
    check('(b) a successful put reports "idb"', outcome2 === 'idb', `outcome=${outcome2}`);
    check('(b) a successful put updates IndexedDB, mirror and cache',
      idbData.get(KEY)?.value === 'NEW2' && lsData.get(KEY) === 'NEW2' && S.getHydratedPayload(KEY) === 'NEW2');
  }

  // ---- (c) the guarded prune only removes copies IndexedDB holds ----
  {
    resetStores();
    const S = await freshModule('d');
    const KEY = S.PROJECT_PAYLOAD_KEY;
    const P = 'x'.repeat(500);
    lsData.set(KEY, P);
    const hasExport = typeof S.pruneOversizedMirroredPayloads === 'function';
    check('(c) pruneOversizedMirroredPayloads is exported', hasExport);
    if (hasExport) {
      const removed0 = S.pruneOversizedMirroredPayloads([KEY], 100);
      check('(c) before hydration the prune is a no-op and the sole copy survives',
        removed0 === 0 && lsData.get(KEY) === P, `removed=${removed0}`);
      check('(c) hydration migrates the oversized payload', (await S.ensureStorageHydration()) === true
        && S.getHydratedPayload(KEY) === P);
      const removed1 = S.pruneOversizedMirroredPayloads([KEY], 100);
      check('(c) after migration the oversized mirror is pruned',
        removed1 === 1 && lsData.has(KEY) === false, `removed=${removed1}`);
      check('(c) the payload itself survives in IndexedDB', idbData.get(KEY)?.value === P);
    } else {
      check('(c) before hydration the prune is a no-op and the sole copy survives', false, 'export missing');
      check('(c) hydration migrates the oversized payload', false, 'export missing');
      check('(c) after migration the oversized mirror is pruned', false, 'export missing');
      check('(c) the payload itself survives in IndexedDB', false, 'export missing');
    }
  }

  // ---- (c-guard) the prune keeps a sole copy IndexedDB does not hold ----
  {
    resetStores();
    const S = await freshModule('e');
    const KEY = S.PRESETS_PAYLOAD_KEY;
    const Q = 'y'.repeat(500);
    lsData.set(KEY, Q);
    flags.failPut = true; // migration cannot land: IndexedDB never holds Q
    await S.ensureStorageHydration();
    const hasExport = typeof S.pruneOversizedMirroredPayloads === 'function';
    check('(c2) pruneOversizedMirroredPayloads is exported', hasExport);
    if (hasExport) {
      const removed = S.pruneOversizedMirroredPayloads([KEY], 100);
      check('(c2) a payload IndexedDB does not hold is never pruned',
        removed === 0 && lsData.get(KEY) === Q, `removed=${removed}`);
    } else {
      check('(c2) a payload IndexedDB does not hold is never pruned', false, 'export missing');
    }
    flags.failPut = false;
  }
} finally {
  for (const file of bundleFiles) rmSync(ROOT + '/' + file, { force: true });
}

console.log(failures === 0 ? `ALL PASS (${total} checks)` : `${failures} FAILURES (${total} checks)`);
process.exit(failures === 0 ? 0 : 1);
