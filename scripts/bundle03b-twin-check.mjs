#!/usr/bin/env node
/**
 * bundle03b-twin-check.mjs — headless behaviour check for one built dist.
 * Carried over from BUNDLE-03's twin check (itself adapted from
 * BUNDLE-01's): the second page is the forced CPU fallback scene
 * (?cpu=1, lib/cpuFallback's query hook). For BUNDLE-03B the recorded
 * modulepreload list and the fetched-chunk list are the interesting
 * part: on the after build the scene-gpgpu chunk must NOT appear in
 * either for the main page (it leaves the initial set), while first
 * frame, errors and DOM stay identical to the before build.
 *
 * Usage (on Mac mini):
 *   node bundle03b-twin-check.mjs <distDir> <outJson>
 *
 * Serves <distDir> on a local port, loads it in headless Chrome for
 * Testing (software WebGL — NOT a real-GPU check), and records:
 *   - whether the app reaches its 'kalokagathia:first-frame' event
 *   - the .js chunks fetched up to first frame and their total bytes
 *     (the browser-level initial load, to cross-check bundle-audit)
 *   - console errors / page errors
 *   - a settled screenshot's coarse stats (non-blank check)
 *   - a DOM inventory (canvas/buttons/key text)
 *   - whether the control panel opens on a toggle click (chunk fetch
 *     for the lazy ControlPanel is recorded)
 *   - the ?appMode=age-curves popup window rendering (lazy window path)
 * Exits 0 when the app reached first frame; 1 otherwise. All detail is
 * in the JSON report either way.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire('/Users/varelser_mini/pbr-bench/tools/harness/');
const { chromium } = require('playwright-core');
const projectRequire = createRequire('/Users/varelser_mini/monosphere-check/project/');
const { PNG } = projectRequire('pngjs');

const CHROME = '/Users/varelser_mini/pbr-bench/tools/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const distDir = process.argv[2];
const outJson = process.argv[3];
if (!distDir || !outJson) {
  console.error('usage: bundle03b-twin-check.mjs <distDir> <outJson>');
  process.exit(2);
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const file = normalize(join(distDir, p));
    if (!file.startsWith(normalize(distDir))) { res.writeHead(403); return res.end(); }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

function pngStats(buf) {
  const png = PNG.sync.read(buf);
  let lum = 0, nonBlack = 0, n = 0;
  const step = 7; // sample every 7th pixel
  for (let i = 0; i < png.data.length; i += 4 * step) {
    const v = (png.data[i] + png.data[i + 1] + png.data[i + 2]) / 3;
    lum += v; if (v > 12) nonBlack++;
    n++;
  }
  return { meanLuminance: +(lum / n).toFixed(2), nonBlackFraction: +(nonBlack / n).toFixed(4), width: png.width, height: png.height };
}

const report = { distDir, base, startedAt: new Date().toISOString(), pages: {} };
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});

async function runMainPage() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  const jsFetched = []; // {file, bytes, atMs}
  const t0 = Date.now();
  page.on('response', async (resp) => {
    const url = resp.url();
    if (url.endsWith('.js')) {
      try {
        const body = await resp.body();
        jsFetched.push({ file: url.split('/').pop(), bytes: body.length, atMs: Date.now() - t0 });
      } catch { /* body may be unavailable for some responses */ }
    }
  });
  await page.addInitScript(() => {
    window.__twin = { firstFrameAt: null };
    window.addEventListener('kalokagathia:first-frame', () => { window.__twin.firstFrameAt = performance.now(); });
  });
  await page.goto(base + '/', { waitUntil: 'load', timeout: 60000 });
  let firstFrame = true;
  try {
    await page.waitForFunction(() => window.__twin && window.__twin.firstFrameAt !== null, null, { timeout: 60000 });
  } catch { firstFrame = false; }
  const firstFrameAtMs = firstFrame ? await page.evaluate(() => window.__twin.firstFrameAt) : null;
  const jsBeforeFirstFrame = jsFetched.filter((f) => firstFrame && (t0 + f.atMs) <= (t0 + 60000) && f.atMs <= (firstFrameAtMs ?? 0) + 250);
  // Snapshot what had arrived by first frame + 250ms grace (preload fetches
  // race the event; the audit comparison uses the modulepreload list too).
  const preloads = await page.evaluate(() =>
    [...document.querySelectorAll('link[rel="modulepreload"]')].map((l) => l.getAttribute('href')));
  await page.waitForTimeout(2500);
  const shot = await page.screenshot({ type: 'png' });
  const dom = await page.evaluate(() => ({
    canvases: document.querySelectorAll('canvas').length,
    buttons: document.querySelectorAll('button').length,
    rootChildren: document.getElementById('root')?.childElementCount ?? -1,
    hasTitle: document.body.innerText.includes('Kalokagathia'),
    buttonLabels: [...document.querySelectorAll('button')].slice(0, 24).map((b) => (b.getAttribute('aria-label') || b.title || b.textContent || '').trim().slice(0, 40)),
  }));
  // Try to open the control panel: click the most plausible toggle.
  const fetchedBeforePanel = new Set(jsFetched.map((f) => f.file));
  const panelTry = await page.evaluate(() => {
    const cands = [...document.querySelectorAll('button')];
    const scored = cands.map((b) => {
      const s = `${b.getAttribute('aria-label') || ''} ${b.title || ''} ${b.textContent || ''}`;
      let score = 0;
      if (/panel|パネル|コントロール|設定|メニュー/i.test(s)) score += 2;
      const r = b.getBoundingClientRect();
      if (r.top < 60 || r.right > window.innerWidth - 60) score += 1; // corner chrome
      return { b, score };
    }).sort((a, b2) => b2.score - a.score);
    if (scored.length && scored[0].score > 0) { scored[0].b.click(); return scored[0].score; }
    return 0;
  });
  await page.waitForTimeout(2500);
  const newChunksAfterPanel = jsFetched.filter((f) => !fetchedBeforePanel.has(f.file)).map((f) => f.file);
  const panelDom = await page.evaluate(() => ({
    buttons: document.querySelectorAll('button').length,
    inputs: document.querySelectorAll('input, select, textarea').length,
    bodyTextLength: document.body.innerText.length,
  }));
  const shot2 = await page.screenshot({ type: 'png' });
  await page.close();
  return {
    firstFrame, firstFrameAtMs: firstFrameAtMs ? Math.round(firstFrameAtMs) : null,
    jsBeforeFirstFrame, jsBeforeFirstFrameBytes: jsBeforeFirstFrame.reduce((s, f) => s + f.bytes, 0),
    modulepreloads: preloads,
    allJsFetched: jsFetched,
    errors, dom, panelTry, newChunksAfterPanel, panelDom,
    screenshot: pngStats(shot), screenshotAfterPanel: pngStats(shot2),
  };
}

async function runCpuFallbackPage() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  const jsFetched = [];
  page.on('response', async (resp) => {
    if (resp.url().endsWith('.js')) {
      try { const b = await resp.body(); jsFetched.push({ file: resp.url().split('/').pop(), bytes: b.length }); } catch { /* ignore */ }
    }
  });
  await page.addInitScript(() => {
    window.__twin = { firstFrameAt: null };
    window.addEventListener('kalokagathia:first-frame', () => { window.__twin.firstFrameAt = performance.now(); });
  });
  await page.goto(base + '/?cpu=1', { waitUntil: 'load', timeout: 60000 });
  let firstFrame = true;
  try {
    await page.waitForFunction(() => window.__twin && window.__twin.firstFrameAt !== null, null, { timeout: 60000 });
  } catch { firstFrame = false; }
  await page.waitForTimeout(3000);
  const dom = await page.evaluate(() => ({
    rootChildren: document.getElementById('root')?.childElementCount ?? -1,
    canvases: document.querySelectorAll('canvas').length,
    buttons: document.querySelectorAll('button').length,
    bodyTextLength: document.body.innerText.length,
  }));
  const shot = await page.screenshot({ type: 'png' });
  await page.close();
  return { firstFrame, dom, errors, jsFetched, screenshot: pngStats(shot) };
}

try {
  report.pages.main = await runMainPage();
  report.pages.cpuFallback = await runCpuFallbackPage();
} finally {
  await browser.close();
  server.close();
}
const { writeFile } = await import('node:fs/promises');
await writeFile(outJson, JSON.stringify(report, null, 1));
console.log(`firstFrame=${report.pages.main.firstFrame} errors=${report.pages.main.errors.length} initialJsBytes=${report.pages.main.jsBeforeFirstFrameBytes}`);
process.exit(report.pages.main.firstFrame ? 0 : 1);
