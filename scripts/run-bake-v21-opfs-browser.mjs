/**
 * run-bake-v21-opfs-browser.mjs — Phase 2D driver (product-side variant,
 * 2026-11-29 integration: esbuild/playwright-core resolved from this
 * tree, cached Chromium): bundles
 * tests-browser/opfs-entry.ts, serves it on localhost, and
 * runs it in real Chromium (Playwright) against real OPFS.
 *
 * Run: node scripts/run-bake-v21-opfs-browser.mjs
 */
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEBDIR = join(ROOT, 'tests-browser');
// Generated files (bundle + index.html) go to a temp dir outside the
// tree: the product tsconfig's default include (**/*) would otherwise
// pick the bundle up and break tsc (observed 2026-11-29, TS6053).
const OUTDIR = mkdtempSync(join(tmpdir(), 'bake-v21-opfs-'));

await build({
  entryPoints: [join(WEBDIR, 'opfs-entry.ts')],
  bundle: true, platform: 'browser', format: 'esm',
  outfile: join(OUTDIR, 'opfs-bundle.js'), logLevel: 'silent',
});
writeFileSync(join(OUTDIR, 'index.html'),
  '<!doctype html><meta charset="utf-8"><title>bake v2.1 OPFS test</title>'
  + '<script type="module" src="./opfs-bundle.js"></script>');

const server = createServer((req, res) => {
  const name = req.url === '/' ? 'index.html' : req.url.slice(1);
  const path = join(OUTDIR, name);
  if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': name.endsWith('.js') ? 'text/javascript' : 'text/html' });
  res.end(readFileSync(path));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const require = createRequire(join(ROOT, 'package.json'));
const { chromium } = require('playwright-core');
const browser = await chromium.launch({ executablePath: join(process.env.HOME, '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'), args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.__OPFS_DONE__ === true, null, { timeout: 60000 });
  const results = await page.evaluate(() => window.__OPFS_RESULTS__);
  let failures = 0;
  for (const r of results) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
    if (!r.pass) failures++;
  }
  console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`} (${results.length - failures}/${results.length} passed, real Chromium + OPFS)`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  await browser.close();
  server.close();
}
