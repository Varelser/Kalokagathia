#!/usr/bin/env node
// verify-pipeline-window.mjs — Stage 5 follow-up: the
// wiring canvas in its own window. Drives the real app in
// headless Chromium with two pages (main + popup) and
// measures:
//   (a) the popup opens at the requested preset geometry
//       (right half of the available screen);
//   (b) sync both ways: a node added in the main panel is
//       visible in the popup (host -> window), and a node
//       added in the popup is applied to the main config
//       (window -> host, observed after closing the popup);
//   (c) after moving/resizing the popup, reopening with
//       the "last" preset reproduces the size and place;
//   (d) no console errors / page errors on either page.
//
// Run: npm run dev (port 3000) in another shell, then
//   node scripts/verify-pipeline-window.mjs
// APP_URL overrides the base URL.

import { chromium } from 'playwright';

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:3000/';

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures += 1;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const clickButtonContaining = async (page, text) => {
  await page.evaluate((targetText) => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => node.textContent?.includes(targetText));
    if (!(button instanceof HTMLButtonElement)) throw new Error(`Button not found: ${targetText}`);
    button.scrollIntoView({ block: 'center' });
    button.click();
  }, text);
};

// Click a button inside the Pipeline Canvas section only:
// another section (the PCG graph editor) also has a
// 'ノード追加' button, and an unscoped search races it.
const clickSectionButton = async (page, text) => {
  await page.evaluate((targetText) => {
    const title = Array.from(document.querySelectorAll('h3')).find(
      (node) => node.textContent?.includes('Pipeline Canvas'),
    );
    const section = title?.closest('section');
    const button = Array.from(section?.querySelectorAll('button') ?? []).find((node) => node.textContent?.includes(targetText));
    if (!(button instanceof HTMLButtonElement)) throw new Error(`Section button not found: ${targetText}`);
    button.scrollIntoView({ block: 'center' });
    button.click();
  }, text);
};

const nodeCount = async (page) => page.evaluate(() => {
  const match = document.body.textContent?.match(/ノード\s*(\d+)\s*件/);
  return match ? Number(match[1]) : null;
});

const setPreset = async (page, value) => {
  await page.evaluate((target) => {
    const select = document.querySelector('select[aria-label="別ウィンドウの大きさと場所"]');
    if (!(select instanceof HTMLSelectElement)) throw new Error('preset select not found');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    setter?.call(select, target);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
};

const main = async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`main pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) errors.push(`main console: ${msg.text()}`); });

  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('button')).some((node) => node.textContent?.includes('別ウィンドウで開く')),
    undefined,
    { timeout: 120000 },
  );

  // Seed: one node added in the main panel.
  await clickSectionButton(page, 'ノード追加');
  await page.waitForFunction(() => document.body.textContent?.includes('ノード 1 件'), undefined, { timeout: 30000 });
  check('seed node in main panel', (await nodeCount(page)) === 1);

  // Capture the features the app requests from window.open
  // (headless window managers do not always honour the
  // requested position; the request itself is what the app
  // controls, and the stored/reopened round-trip below
  // proves the placement path end to end).
  await page.evaluate(() => {
    const original = window.open.bind(window);
    window.__requestedFeatures = null;
    window.open = (...args) => {
      window.__requestedFeatures = args[2] ?? '';
      return original(...args);
    };
  });

  // Open the popup at the right-half preset.
  await setPreset(page, 'right-half');
  const avail = await page.evaluate(() => ({
    left: window.screen.availLeft, top: window.screen.availTop,
    width: window.screen.availWidth, height: window.screen.availHeight,
  }));
  const popupPromise = page.waitForEvent('popup', { timeout: 30000 });
  await clickButtonContaining(page, '別ウィンドウで開く');
  const popup = await popupPromise;
  popup.on('pageerror', (err) => errors.push(`popup pageerror: ${err.message}`));
  popup.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) errors.push(`popup console: ${msg.text()}`); });
  await popup.waitForLoadState('domcontentloaded', { timeout: 30000 });
  await popup.waitForFunction(() => document.body.textContent?.includes('メイン画面と連動中'), undefined, { timeout: 120000 });

  // (b1) host -> window: the seeded node is visible in the popup.
  check('popup shows the seeded node (host -> window)', (await nodeCount(popup)) === 1, `count=${await nodeCount(popup)}`);

  // Main side shows the "open elsewhere" state, not a second canvas.
  check('main shows open-in-window state', await page.evaluate(() =>
    document.body.textContent?.includes('配線キャンバスは別ウィンドウで開いています') ?? false));

  // (a) geometry: right half of the available screen.
  const geom = await popup.evaluate(() => ({
    left: window.screenX, top: window.screenY, width: window.outerWidth, height: window.outerHeight,
  }));
  console.log(`avail=${JSON.stringify(avail)} popup=${JSON.stringify(geom)}`);
  check('(a) popup width is half the avail width', near(geom.width, Math.round(avail.width / 2), 24), `width=${geom.width}`);
  const requested = await page.evaluate(() => window.__requestedFeatures);
  console.log(`requested features: ${requested}`);
  check('(a) popup was requested on the right half', typeof requested === 'string'
    && requested.includes(`left=${avail.left + avail.width - Math.round(avail.width / 2)}`)
    && requested.includes(`width=${Math.round(avail.width / 2)}`)
    && requested.includes(`height=${avail.height}`), `features=${requested}`);
  check('(a) popup height fills the avail height', near(geom.height, avail.height, 24), `height=${geom.height}`);

  // (b2) window -> host: add a node in the popup.
  await clickSectionButton(popup, 'ノード追加');
  await popup.waitForFunction(() => document.body.textContent?.includes('ノード 2 件'), undefined, { timeout: 60000 });
  check('popup count after its own edit', (await nodeCount(popup)) === 2);
  await page.waitForTimeout(800); // let the patch land in the host

  // (c) move/resize the popup, then close and reopen on "last".
  await popup.evaluate(() => { window.moveTo(30, 40); window.resizeTo(700, 500); });
  await popup.waitForTimeout(2200); // geometry report: debounce 300ms + 1.5s poll
  const stored = await popup.evaluate(() => window.localStorage.getItem('kalokagathia.pipelineGraphWindow.geometry.v1'));
  check('(c) geometry was stored', typeof stored === 'string' && stored.includes('"width":700'), `stored=${stored}`);

  await clickButtonContaining(page, '別ウィンドウを閉じる');
  await page.waitForFunction(() => document.body.textContent?.includes('ノード 2 件'), undefined, { timeout: 30000 });
  check('(b2) main config received the popup edit', (await nodeCount(page)) === 2, `count=${await nodeCount(page)}`);

  await setPreset(page, 'last');
  const popup2Promise = page.waitForEvent('popup', { timeout: 30000 });
  await clickButtonContaining(page, '別ウィンドウで開く');
  const popup2 = await popup2Promise;
  popup2.on('pageerror', (err) => errors.push(`popup2 pageerror: ${err.message}`));
  popup2.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) errors.push(`popup2 console: ${msg.text()}`); });
  await popup2.waitForLoadState('domcontentloaded', { timeout: 30000 });
  await popup2.waitForFunction(() => document.body.textContent?.includes('メイン画面と連動中'), undefined, { timeout: 120000 });
  const geom2 = await popup2.evaluate(() => ({
    left: window.screenX, top: window.screenY, width: window.outerWidth, height: window.outerHeight,
  }));
  console.log(`reopened popup=${JSON.stringify(geom2)}`);
  const storedGeom = JSON.parse(stored);
  check('(c) reopened at the stored width', near(geom2.width, storedGeom.width, 32), `width=${geom2.width} stored=${storedGeom.width}`);
  check('(c) reopened at the stored height', near(geom2.height, storedGeom.height, 32), `height=${geom2.height} stored=${storedGeom.height}`);
  check('(c) reopened at the stored left', near(geom2.left, storedGeom.left, 32), `left=${geom2.left} stored=${storedGeom.left}`);
  check('(c) reopened at the stored top', near(geom2.top, storedGeom.top, 32), `top=${geom2.top} stored=${storedGeom.top}`);
  check('(b) reopened popup still shows 2 nodes', (await nodeCount(popup2)) === 2);

  await clickButtonContaining(page, '別ウィンドウを閉じる');
  await page.waitForTimeout(500);

  check('(d) no console/page errors', errors.length === 0, errors.slice(0, 5).join(' | '));

  await browser.close();
  console.log(failures === 0 ? 'verify-pipeline-window: ALL PASS' : `verify-pipeline-window: ${failures} FAILURES`);
  if (failures > 0) process.exit(1);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
