#!/usr/bin/env node
// U7-7 B stage 2 — the built app in a browser: the injected shader
// compiles, moving particles and a drawn stroke paint the selected
// copy only, the paint is on screen, is saved, and survives a
// reload. With the feature off, every shader source handed to
// WebGL is compared with the build of the tree before the change.
// A rehearsal, not the formal real-GPU gate.
//
//   npx vite build
//   node scripts/u77b-surface-paint-browser.mjs <Chrome executable> [out dir]
// BASE_DIST=<dist of the tree before the change> adds the shader
// comparison; ANGLE picks the backend (default metal); ONLY=<text>
// runs the scenes whose name contains it.
//
// It needs a production build: under the dev server React
// StrictMode mounts twice, and the autosave flush of the first
// unmount replaces the stored project before it is restored.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [executablePath, outDir] = process.argv.slice(2);
if (!executablePath || !existsSync(join(ROOT, 'dist/index.html'))) {
  console.error('usage: node scripts/u77b-surface-paint-browser.mjs <Chrome executable> [out dir]   (after: npx vite build)');
  process.exit(2);
}
if (outDir) mkdirSync(outDir, { recursive: true });

const file = join(ROOT, 'scripts', `.u77b-browser-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `export { buildProjectData } from './lib/projectStateStorage.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { SAMPLE_OBJ_SPHERE, SAMPLE_OBJ_TORUS_KNOT } from './lib/objMorph.ts';
      export { decodeSurfaceCanvas, writeSurfacePaint } from './lib/surfacePaint.ts';
      export { applySurfacePaintProjectBlock, buildSurfacePaintProjectBlock, resolvePaintSurface } from './lib/surfacePaintStore.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: file, logLevel: 'silent',
});
const M = await import(pathToFileURL(file).href);
unlinkSync(file);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const serve = (dir) => new Promise((done) => {
  const server = http.createServer((req, res) => {
    let path = decodeURIComponent(req.url.split('?')[0]);
    if (path.endsWith('/')) path += 'index.html';
    const at = join(dir, path);
    if (!at.startsWith(dir) || !existsSync(at)) { res.statusCode = 404; res.end(); return; }
    res.setHeader('content-type', TYPES[extname(at)] ?? 'application/octet-stream');
    res.end(readFileSync(at));
  }).listen(0, '127.0.0.1', () => done({ server, url: `http://127.0.0.1:${server.address().port}/` }));
});

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const BASE = {
  layer1Enabled: false,
  gpgpuObjMeshEnabled: true,
  gpgpuObjMeshDisplay: 'solid',
  gpgpuMorphObjSource: M.SAMPLE_OBJ_SPHERE,
  gpgpuSurfacePaintColor: '#ff2010',
  gpgpuSurfacePaintAmount: 1,
};

const app = await serve(join(ROOT, 'dist'));
const before = process.env.BASE_DIST ? await serve(resolve(process.env.BASE_DIST)) : null;
const browser = await chromium.launch({ executablePath, headless: true, timeout: 30000, args: ['--use-gl=angle', `--use-angle=${process.env.ANGLE || 'metal'}`] });

async function open(over, { url = app.url, surfacePaint, slowdown = 1 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text().slice(0, 300)); });
  const project = {
    ...M.buildProjectData({ config: M.normalizeConfig({ ...BASE, ...over }), activePresetId: null, presetBlendDuration: 1, sequenceLoopEnabled: true, presets: [], presetSequence: [] }),
    ...(surfacePaint ? { surfacePaint } : {}),
  };
  await page.addInitScript((text) => {
    if (!sessionStorage.getItem('u77b')) {
      sessionStorage.setItem('u77b', '1');
      localStorage.setItem('kalokagathia.visited.v1', '1');
      localStorage.setItem('monosphere-project-v3', text);
    }
    const audit = { painted: 0, fails: [], sources: [] };
    window.__audit = audit;
    const proto = WebGL2RenderingContext.prototype;
    const { shaderSource, linkProgram } = proto;
    proto.shaderSource = function source(shader, src) {
      audit.sources.push(String(src));
      if (String(src).includes('uSurfacePaintColor')) audit.painted += 1;
      return shaderSource.call(this, shader, src);
    };
    proto.linkProgram = function link(program) {
      const r = linkProgram.call(this, program);
      if (!this.getProgramParameter(program, this.LINK_STATUS)) audit.fails.push(this.getProgramInfoLog(program));
      return r;
    };
  }, JSON.stringify(project));
  if (slowdown > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slowdown });
  await page.goto(url, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForSelector('canvas', { timeout: 90000 });
  return { page, errors, context };
}
const audit = (page) => page.evaluate(() => ({ painted: window.__audit.painted, fails: window.__audit.fails }));
/** The project as the app has saved it (IndexedDB). */
const savedProject = async (page) => {
  const text = await page.evaluate(() => new Promise((done) => {
    const r = indexedDB.open('kalokagathia');
    r.onerror = () => done(null);
    r.onsuccess = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('payloads')) { db.close(); done(null); return; }
      const g = db.transaction('payloads').objectStore('payloads').get('monosphere-project-v3');
      g.onsuccess = () => { db.close(); done(g.result?.value ?? null); };
      g.onerror = () => { db.close(); done(null); };
    };
  }));
  return text ? JSON.parse(text) : null;
};
const state = async (page) => {
  const project = await savedProject(page);
  const surfaces = project?.surfacePaint?.surfaces ?? [];
  const copies = surfaces.map((record) => {
    const canvas = M.decodeSurfaceCanvas(record);
    let texels = 0;
    if (canvas) for (let i = 3; i < canvas.color.length; i += 4) if (canvas.color[i]) texels += 1;
    return { copy: record.copy, texels, writes: record.writes, checksum: record.checksum };
  });
  return { copies, mesh: project?.currentConfig?.gpgpuObjMeshEnabled };
};
const until = async (page, test, ms = 30000) => {
  const end = Date.now() + ms;
  let s = await state(page);
  while (!test(s) && Date.now() < end) { await wait(500); s = await state(page); }
  return s;
};
const shot = async (page, name) => {
  const png = await page.screenshot();
  if (outDir) writeFileSync(join(outDir, `${name}.png`), png);
  return png;
};
/** Red pixels of a screenshot (the mesh itself is grey). */
const red = (page, png) => page.evaluate(async (data) => {
  const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
  const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
  c.drawImage(img, 0, 0);
  const d = c.getImageData(0, 0, img.width, img.height).data;
  let n = 0; let x0 = 1e9; let x1 = -1; let y0 = 1e9; let y1 = -1;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] > 60 && d[i] > d[i + 1] * 2 && d[i] > d[i + 2] * 2) {
      const x = (i / 4) % img.width; const y = Math.floor(i / 4 / img.width);
      n += 1; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  return { n, x0, x1, y0, y1 };
}, png.toString('base64'));
/** Pixels that are not red although most of their neighbours are:
 *  holes in a fully painted surface. */
const pinholes = (page, png) => page.evaluate(async (data) => {
  const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
  const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const { width: w, height: h } = img;
  const c = new OffscreenCanvas(w, h).getContext('2d');
  c.drawImage(img, 0, 0);
  const d = c.getImageData(0, 0, w, h).data;
  // Share of red: 1 = pure paint, 0 = grey.
  const paint = (x, y) => { const i = (y * w + x) * 4; return d[i] > 40 ? 1 - Math.max(d[i + 1], d[i + 2]) / d[i] : 0; };
  let surface = 0;
  let holes = 0;
  for (let y = 1; y < h - 1; y += 1) for (let x = 1; x < w - 1; x += 1) {
    let around = 0;
    let sum = 0;
    for (let j = -1; j <= 1; j += 1) for (let i = -1; i <= 1; i += 1) if (i || j) { const p = paint(x + i, y + j); if (p > 0.7) around += 1; sum += p; }
    if (around < 6) continue;
    surface += 1;
    // Black is the background between two parts, not bare mesh.
    if (d[(y * w + x) * 4] > 40 && paint(x, y) < sum / 8 - 0.12) holes += 1;
  }
  return { surface, holes };
}, png.toString('base64'));
/** Hashes of the distinct sources, once no new one has come for 4 s. */
const shaderHashes = async (page) => {
  let seen = -1;
  let since = Date.now();
  while (Date.now() - since < 4000) {
    const n = await page.evaluate(() => window.__audit.sources.length);
    if (n !== seen) { seen = n; since = Date.now(); }
    await wait(250);
  }
  const sources = await page.evaluate(() => [...new Set(window.__audit.sources)]);
  return {
    hashes: sources.map((s) => createHash('sha256').update(s).digest('hex')).sort(),
    // What the comparison covers: the scene must really have compiled these.
    mesh: sources.some((s) => /#define (STANDARD|SHADER_NAME MeshBasicMaterial)/.test(s) || s.includes('MeshBasicMaterial')),
    simulation: sources.some((s) => s.includes('uniform sampler2D uPosTex;') && s.includes('uniform sampler2D uVelTex;')),
    lengths: sources.map((s) => s.length).sort((x, y) => y - x),
  };
};

/** Every scene runs even when another one throws. */
const only = process.env.ONLY;
const scene = async (name, run) => {
  if (only && !name.includes(only)) return;
  try { await run(); } catch (e) { check(`${name}: ran to the end`, false, String(e).slice(0, 400)); }
};

try {
  await Promise.all([
    scene('off', async () => {
      for (const display of ['solid', 'wireframe']) {
        const over = { gpgpuEnabled: true, gpgpuObjMeshScale: 0.5, gpgpuObjMeshDisplay: display };
        const { page, errors, context } = await open(over);
        const compiled = await shaderHashes(page);
        const now = compiled.hashes;
        const s = await until(page, (v) => v.mesh === true, 15000);
        const a = await audit(page);
        await shot(page, `off-${display}`);
        check(`off (${display}): the mesh scene is restored, nothing painted, no injected shader`, s.mesh === true && s.copies.length === 0 && a.painted === 0, JSON.stringify([s, a]));
        check(`off (${display}): no link failures or errors`, a.fails.length === 0 && errors.length === 0, JSON.stringify([a.fails, errors]));
        await context.close();
        if (before) {
          const old = await open(over, { url: before.url });
          const then = (await shaderHashes(old.page)).hashes;
          await old.context.close();
          const extra = now.filter((h) => !then.includes(h));
          const gone = then.filter((h) => !now.includes(h));
          check(`off (${display}): every compiled shader equals the build before the change`, compiled.mesh && compiled.simulation && extra.length === 0 && gone.length === 0, `new ${extra.length}, missing ${gone.length}, mesh ${compiled.mesh}, simulation ${compiled.simulation}, lengths ${compiled.lengths}`);
          console.log(`INFO  off (${display}): ${now.length} / ${then.length} distinct shader sources, set hash ${createHash('sha256').update(now.join()).digest('hex')} / ${createHash('sha256').update(then.join()).digest('hex')}`);
        }
      }
    }),
    scene('seams', async () => {
      // A saved result that covers the whole mesh, seen from afar
      // (many texels per pixel) and from near.
      const over = { gpgpuSurfacePaintEnabled: true, gpgpuSurfacePaintWetness: 0, rotationSpeedX: 0, rotationSpeedY: 0 };
      for (const [name, source, scale] of [['sphere, far', M.SAMPLE_OBJ_SPHERE, 0.3], ['sphere, near', M.SAMPLE_OBJ_SPHERE, 1], ['torus knot', M.SAMPLE_OBJ_TORUS_KNOT, 0.7]]) {
        const config = M.normalizeConfig({ ...BASE, ...over, gpgpuMorphObjSource: source, gpgpuObjMeshScale: scale });
        M.applySurfacePaintProjectBlock(undefined);
        const surface = M.resolvePaintSurface(config);
        const { x, y, z } = surface.placement;
        for (let i = 0; i < 2; i += 1) M.writeSurfacePaint(surface, [x, y, z], 100000, 1, [255, 32, 16]);
        const surfacePaint = JSON.parse(JSON.stringify(M.buildSurfacePaintProjectBlock()));
        M.applySurfacePaintProjectBlock(undefined);
        const { page, context } = await open({ ...over, gpgpuMorphObjSource: source, gpgpuObjMeshScale: scale }, { surfacePaint });
        await wait(5000);
        const p = await pinholes(page, await shot(page, `seams-${name.replace(/\W+/g, '-')}`));
        check(`seams (${name}): no unpainted pixel shows through a fully painted mesh`, p.surface > 5000 && p.holes === 0, JSON.stringify(p));
        console.log(`INFO  seams (${name}): ${p.holes} holes in ${p.surface} pixels`);
        await context.close();
      }
    }),
    scene('row 3', async () => {
      const { page, errors, context } = await open({
        gpgpuEnabled: true, gpgpuObjMeshScale: 0.4, gpgpuObjMeshRepeat: 2, gpgpuSurfacePaintEnabled: true,
        gpgpuSurfacePaintFromParticles: true, gpgpuSurfacePaintCopy: 1,
      });
      const s = await until(page, (v) => v.copies.some((c) => c.texels > 20000));
      const r = await red(page, await shot(page, 'row3'));
      const a = await audit(page);
      const at = (n) => s.copies.find((c) => c.copy === n)?.texels ?? 0;
      check('row 3: moving particles paint the selected copy', at(1) > 0, JSON.stringify(s));
      check('row 3: the other copy stays unpainted', at(1) > 0 && at(0) === 0, JSON.stringify(s));
      check('row 3: the paint is on screen', r.n > 200, JSON.stringify(r));
      check('row 3: the injected shader links, no errors', a.painted > 0 && a.fails.length === 0 && errors.length === 0, JSON.stringify([a, errors]));
      console.log(`INFO  row 3: ${JSON.stringify(s.copies)}, red pixels ${JSON.stringify(r)}`);
      await context.close();
    }),
    scene('row 4', async () => {
      const { page, errors, context } = await open({
        gpgpuSurfacePaintEnabled: true, gpgpuSurfaceBrushEnabled: true, gpgpuSurfaceBrushForceY: 0, gpgpuSurfaceBrushSpread: 1, rotationSpeedX: 0, rotationSpeedY: 0,
      });
      await wait(6000);
      const clean = await red(page, await shot(page, 'row4-before'));
      await page.mouse.move(740, 500);
      await page.mouse.down();
      for (let i = 0; i <= 24; i += 1) { await page.mouse.move(740 + i * 5, 500); await wait(30); }
      await page.mouse.up();
      await until(page, (v) => v.copies.length > 0, 10000);
      await wait(5000); // longer than the brush life + one autosave window
      const s = await state(page);
      const r = await red(page, await shot(page, 'row4-after'));
      const a = await audit(page);
      check('row 4: the drawn stroke paints', (s.copies[0]?.texels ?? 0) > 0, JSON.stringify(s));
      check('row 4: the paint appears along the drag (740-860, 500) and nowhere else',
        clean.n === 0 && r.n > 200 && r.x0 > 700 && r.x0 < 780 && r.x1 > 820 && r.x1 < 900 && r.y0 > 460 && r.y1 < 540, JSON.stringify([clean, r]));
      check('row 4: the injected shader links, no errors', a.painted > 0 && a.fails.length === 0 && errors.length === 0, JSON.stringify([a, errors]));
      console.log(`INFO  row 4: ${JSON.stringify(s.copies)}, red pixels ${JSON.stringify(r)}`);
      const saved = await savedProject(page);
      await page.reload({ waitUntil: 'commit' });
      await page.waitForSelector('canvas', { timeout: 90000 });
      await wait(6000);
      const back = await red(page, await shot(page, 'row4-reloaded'));
      // At start-up the app may first save its opening scene and then
      // the restored one, so wait for the save that follows.
      const again = await until(page, (v) => v.copies.length > 0);
      check('row 4: after a reload it is on screen again, in the same place', back.n > 200
        && Math.abs(back.x0 - r.x0) <= 3 && Math.abs(back.x1 - r.x1) <= 3 && Math.abs(back.y0 - r.y0) <= 3 && Math.abs(back.y1 - r.y1) <= 3, JSON.stringify([r, back]));
      check('row 4: and the saved result is unchanged', s.copies.length === 1 && again.copies[0]?.checksum === s.copies[0].checksum,
        JSON.stringify([s.copies, again.copies]));
      await context.close();

      // The same saved result on a project whose mesh was replaced.
      const other = await open({ gpgpuSurfacePaintEnabled: true, gpgpuMorphObjSource: M.SAMPLE_OBJ_TORUS_KNOT }, { surfacePaint: saved.surfacePaint });
      await wait(6000);
      const wrong = await red(other.page, await shot(other.page, 'mesh-changed'));
      const kept = await state(other.page);
      check('changed mesh: the saved paint is not pasted, and is kept', wrong.n === 0 && kept.mesh === true
        && kept.copies.some((c) => c.checksum === s.copies[0].checksum), JSON.stringify([wrong, kept]));
      await other.context.close();
    }),
  ]);
  // Alone: it measures time.
  await scene('slow machine', async () => {
    // Particles that never stop painting ask for a save again and
    // again; the save has to finish even when building it takes
    // longer than the interval between two requests. (The first
    // save after start-up normalises the whole library; slowed
    // down like this it alone takes about half a minute.)
    const { page, context } = await open({
      gpgpuEnabled: true, gpgpuObjMeshScale: 0.4, gpgpuSurfacePaintEnabled: true, gpgpuSurfacePaintFromParticles: true,
    }, { slowdown: 4 });
    const start = Date.now();
    const s = await until(page, (v) => v.copies.length > 0, 100000);
    check('slow machine: paint that keeps coming is saved', s.copies.length > 0, JSON.stringify(s));
    console.log(`INFO  slow machine: first saved paint after ${((Date.now() - start) / 1000).toFixed(1)} s`);
    const later = await until(page, (v) => (v.copies[0]?.writes ?? 0) > (s.copies[0]?.writes ?? Infinity), 45000);
    check('slow machine: and saved again as it goes on', (later.copies[0]?.writes ?? 0) > (s.copies[0]?.writes ?? Infinity), JSON.stringify([s, later]));
    await context.close();
  });
} finally {
  await browser.close();
  app.server.close();
  before?.server.close();
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
