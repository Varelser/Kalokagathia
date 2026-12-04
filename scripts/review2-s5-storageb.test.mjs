/**
 * REVIEW2 S5/B-9 dedicated test (isolated unit REVIEW2-S5-STORAGE-B):
 * connection recovery in lib/storageDb.ts, exercised against a real
 * IndexedDB in headless Chrome on the Mac mini (the Playwright
 * headless shell for this tree's Playwright version is not installed
 * on the mini, so the Chrome for Testing build is used when present —
 * same pattern as the F1 / E12 probes).
 *
 * Scenarios, all through the module's exported API:
 *   1. Normal path (compatibility): hydration settles with IndexedDB
 *      available, a verified write lands in IndexedDB with the exact
 *      record shape {key, value, updatedAt, sourceVersion}, the
 *      localStorage mirror is written, the hydrated cache serves the
 *      value, and the fire-and-forget write chain persists too.
 *   2. Connection death: deleting the database from the page must not
 *      be blocked by the module's open connection (its versionchange
 *      handler closes it), and a verified write afterwards must
 *      recover on a freshly opened connection.
 *   3. Transient open failure: with the connection gone, one stubbed
 *      failed open resolves the write as 'unavailable', and the NEXT
 *      write must retry the open and succeed — a cached null result
 *      (the pre-fix behaviour) fails this check.
 *
 * On the pre-fix code the deletion in (2) times out blocked and the
 * retry in (3) never happens, so those checks FAIL there.
 *
 * Browser lifecycle discipline: every launched browser is registered
 * on launch; session setup happens inside the cleanup try; the end
 * of the script closes every registered browser, closes the server
 * and exits explicitly.
 */
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = path.join(ROOT, 'scripts', `.review2-s5-storageb-bundle-${process.pid}.js`);

let failures = 0;
let passes = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (cond) passes += 1;
  else failures += 1;
};

const browsers = [];
let server = null;

async function launch() {
  const cftPath = path.join(
    process.env.HOME ?? '',
    'gate51-mini/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  );
  const launchOpts = { args: ['--use-angle=swiftshader'] };
  if (fs.existsSync(cftPath)) launchOpts.executablePath = cftPath;
  const browser = await chromium.launch(launchOpts);
  browsers.push(browser);
  return browser;
}

const PAGE_SCENARIO = async () => {
  const S = window.StorageDb;
  const results = [];
  const check = (name, cond, detail = '') => {
    results.push({ name, pass: !!cond, detail: String(detail) });
  };
  const KEY = 'review2-s5-storageb-probe';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const rawGet = (key) =>
    // Timeout-guarded: on the pre-fix code a blocked deleteDatabase
    // leaves every later open queued behind it forever, and an
    // unguarded read would hang the whole scenario instead of
    // recording the failure.
    Promise.race([
      rawGetUnbounded(key),
      sleep(3000).then(() => null),
    ]);

  const rawGetUnbounded = (key) =>
    new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open(S.IDB_DATABASE_NAME);
      } catch {
        resolve(null);
        return;
      }
      req.onsuccess = () => {
        const db = req.result;
        try {
          const g = db.transaction('payloads', 'readonly').objectStore('payloads').get(key);
          g.onsuccess = () => {
            const rec = g.result ?? null;
            db.close();
            resolve(rec);
          };
          g.onerror = () => {
            db.close();
            resolve(null);
          };
        } catch {
          db.close();
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    });

  const deleteDb = (timeoutMs) =>
    new Promise((resolve) => {
      let settled = false;
      const finish = (v) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      let req;
      try {
        req = indexedDB.deleteDatabase(S.IDB_DATABASE_NAME);
      } catch {
        finish('threw');
        return;
      }
      req.onsuccess = () => finish('deleted');
      req.onerror = () => finish('error');
      req.onblocked = () => {};
      setTimeout(() => finish('timeout'), timeoutMs);
    });

  // ---- 1. normal path / compatibility --------------------------------
  const hydrated = await S.ensureStorageHydration();
  check('hydration settles with IndexedDB available', hydrated === true && S.isIndexedDbAvailable() === true);

  const w1 = await S.writePayloadVerified(KEY, 'v1-value');
  check('verified write succeeds', w1 === 'idb', `outcome=${w1}`);

  const rec1 = await rawGet(KEY);
  check(
    'stored record keeps the exact {key, value, updatedAt, sourceVersion} shape',
    rec1 !== null &&
      rec1.key === KEY &&
      rec1.value === 'v1-value' &&
      typeof rec1.updatedAt === 'string' &&
      rec1.sourceVersion === 1,
    `record=${JSON.stringify(rec1)}`,
  );
  check(
    'localStorage mirror is written for a small payload',
    window.localStorage.getItem(KEY) === 'v1-value',
  );
  check('hydrated cache serves the written value', S.getHydratedPayload(KEY) === 'v1-value');

  S.putStoragePayload(KEY, 'v1b-value');
  let chained = null;
  for (let i = 0; i < 30; i += 1) {
    chained = await rawGet(KEY);
    if (chained && chained.value === 'v1b-value') break;
    await sleep(100);
  }
  check(
    'fire-and-forget write chain persists',
    chained !== null && chained.value === 'v1b-value',
    `record=${JSON.stringify(chained)}`,
  );

  // ---- 2. connection death: deletion must not be blocked, writes recover
  const del1 = await deleteDb(4000);
  check(
    'database deletion is not blocked by the module connection',
    del1 === 'deleted',
    `delete=${del1}`,
  );

  const w2 = await S.writePayloadVerified(KEY, 'v2-value');
  check('verified write recovers after the connection died', w2 === 'idb', `outcome=${w2}`);
  const rec2 = await rawGet(KEY);
  check(
    'recovered write is actually stored',
    rec2 !== null && rec2.value === 'v2-value',
    `record=${JSON.stringify(rec2)}`,
  );
  check('hydrated cache follows the recovered write', S.getHydratedPayload(KEY) === 'v2-value');

  // ---- 3. transient open failure is retried, not cached --------------
  const del2 = await deleteDb(4000);
  check('second deletion also completes', del2 === 'deleted', `delete=${del2}`);

  const realOpen = indexedDB.open.bind(indexedDB);
  let stubEnabled = true;
  let failArmed = true;
  indexedDB.open = function (...args) {
    if (stubEnabled && failArmed && args[0] === S.IDB_DATABASE_NAME) {
      failArmed = false;
      const fake = {};
      setTimeout(() => {
        if (typeof fake.onerror === 'function') fake.onerror(new Event('error'));
      }, 0);
      return fake;
    }
    return realOpen(...args);
  };

  const w3 = await S.writePayloadVerified(KEY, 'v3-value');
  check('a transiently failed open resolves the write as unavailable', w3 === 'unavailable', `outcome=${w3}`);

  stubEnabled = false;
  const w4 = await S.writePayloadVerified(KEY, 'v3-value');
  check('the next write retries the open and succeeds', w4 === 'idb', `outcome=${w4}`);
  const rec4 = await rawGet(KEY);
  check(
    'retried write is actually stored',
    rec4 !== null && rec4.value === 'v3-value',
    `record=${JSON.stringify(rec4)}`,
  );

  return results;
};

let exitCode = 1;
try {
  await build({
    entryPoints: [path.join(ROOT, 'scripts/review2-s5-storageb-entry.ts')],
    outfile: BUNDLE,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'StorageDb',
    logLevel: 'silent',
  });
  const bundleCode = fs.readFileSync(BUNDLE, 'utf8');

  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><meta charset="utf-8"><title>storageb</title></head><body></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;

  const browser = await launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base, { waitUntil: 'load' });
  await page.addScriptTag({ content: bundleCode });

  const results = await Promise.race([
    page.evaluate(PAGE_SCENARIO),
    new Promise((_, reject) => setTimeout(() => reject(new Error('scenario timeout (60s)')), 60000)),
  ]);
  for (const r of results) {
    check(r.name, r.pass, r.detail);
  }
  exitCode = failures > 0 ? 1 : 0;
} catch (error) {
  check('scenario completed without harness error', false, String(error && error.message ? error.message : error));
  exitCode = 1;
} finally {
  for (const browser of browsers) {
    try {
      await browser.close();
    } catch {
      // Already closed.
    }
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    fs.unlinkSync(BUNDLE);
  } catch {
    // Bundle already removed.
  }
}

console.log(
  exitCode === 0
    ? 'review2-s5-storageb: all checks passed'
    : `review2-s5-storageb: ${failures} check(s) failed`,
);
process.exit(exitCode);
