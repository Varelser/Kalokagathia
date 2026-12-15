// Rope prerequisite — strip （帯状） Vellum sheet: unit test
// for the 'strip' mode added to lib/gpgpuVellum.ts (GS-12's
// small implementation first, per the 2026-11-29 decision).
//
// Pins:
// - the strip bake IS the sheet's top band: active rows are
//   byte-identical to the sheet bake's first rows (same span,
//   same spacing, same seeded age draws)
// - dormant texels sit exactly on the band's bottom row
// - row clamping: rows < 2 -> 2; rows >= texSize reproduces
//   the sheet bake byte-for-byte
// - sheet / shell bakes are byte-identical to the pre-strip
//   product tree (golden FNV fingerprints recorded from
//   v2.27.0 before this change — the regression gate)
// - resolveVellum: strip -> modeId 2 + clamped stripRows;
//   other modes keep stripRows 0
// - component labelling: the band is one component, dormant
//   texels are singletons
// - the shared GLSL chunk in the shipped shader sources
//   carries the strip link / pin rules
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'rope-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const fnv = (arr) => {
  let h = 0x811c9dc5;
  const b = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  for (const x of b) { h ^= x; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16);
};
const bytesEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

await build({
  stdin: {
    contents: `
      export { buildVellumBakeData, resolveVellum, labelVellumComponents, clampVellumStripRows } from './lib/gpgpuVellum.ts';
      export { SIM_VELLUM_PROJ_FRAG, SIM_VELLUM_XPBD_LAMBDA_FRAG } from './components/gpgpuShaderSimulationVellum.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { buildVellumBakeData, resolveVellum, labelVellumComponents, clampVellumStripRows, SIM_VELLUM_PROJ_FRAG, SIM_VELLUM_XPBD_LAMBDA_FRAG } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const N = 16, RADIUS = 2.5, SEED = 7, AGE = 8;
const sheet = buildVellumBakeData(N, 'sheet', RADIUS, SEED, AGE);
const shell = buildVellumBakeData(N, 'shell', RADIUS, SEED, AGE);
const strip = buildVellumBakeData(N, 'strip', RADIUS, SEED, AGE, 4);

// ---- regression: sheet / shell bakes unchanged (product goldens)
check('sheet bake unchanged (golden FNV)', fnv(sheet.posData) === 'b13d1e3f', fnv(sheet.posData));
check('shell bake unchanged (golden FNV)', fnv(shell.posData) === 'a7b4a23f', fnv(shell.posData));
check('velocity bake unchanged (golden FNV)', fnv(sheet.velData) === '76efddc5', fnv(sheet.velData));

// ---- strip band == sheet top band, byte for byte (rows 0..3)
{
  let ok = true;
  for (let i = 0; i < 4 * N * 4; i++) if (strip.posData[i] !== sheet.posData[i]) { ok = false; break; }
  check('strip rows 0-3 byte-identical to sheet rows 0-3', ok);
}

// ---- dormant texels coincide with the band's bottom row
{
  let ok = true;
  for (let iy = 4; iy < N && ok; iy++) {
    for (let ix = 0; ix < N; ix++) {
      const a = (iy * N + ix) * 4, b = (3 * N + ix) * 4;
      if (strip.posData[a] !== strip.posData[b] || strip.posData[a + 1] !== strip.posData[b + 1] || strip.posData[a + 2] !== strip.posData[b + 2]) { ok = false; break; }
    }
  }
  check('dormant texels coincide with bottom row (same column)', ok);
  const distinct = new Set();
  for (let i = 0; i < strip.posData.length; i += 4) distinct.add(`${strip.posData[i]},${strip.posData[i + 1]},${strip.posData[i + 2]}`);
  check('distinct positions = cols x rows (64)', distinct.size === 64, String(distinct.size));
}

// ---- band geometry: full span in x, narrow in y
{
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (let i = 0; i < strip.posData.length; i += 4) {
    minX = Math.min(minX, strip.posData[i]); maxX = Math.max(maxX, strip.posData[i]);
    minY = Math.min(minY, strip.posData[i + 1]); maxY = Math.max(maxY, strip.posData[i + 1]);
  }
  const span = RADIUS * 1.2;
  check('x extent = full sheet span', Math.abs((maxX - minX) - span) < 1e-6, String(maxX - minX));
  check('y extent = 3 cells of the sheet spacing', Math.abs((maxY - minY) - 3 * (span / (N - 1))) < 1e-6, String(maxY - minY));
}

// ---- clamping and determinism
check('clamp rows 1 -> 2', clampVellumStripRows(1, N) === 2);
check('clamp rows 999 -> texSize', clampVellumStripRows(999, N) === N);
check('rows=1 bake equals rows=2 bake', bytesEqual(buildVellumBakeData(N, 'strip', RADIUS, SEED, AGE, 1).posData, buildVellumBakeData(N, 'strip', RADIUS, SEED, AGE, 2).posData));
check('rows>=texSize reproduces the sheet bake', bytesEqual(buildVellumBakeData(N, 'strip', RADIUS, SEED, AGE, 999).posData, sheet.posData));
check('default stripRows is 4', bytesEqual(buildVellumBakeData(N, 'strip', RADIUS, SEED, AGE).posData, strip.posData));
check('strip bake deterministic', bytesEqual(buildVellumBakeData(N, 'strip', RADIUS, SEED, AGE, 4).posData, strip.posData));
check('strip bake seed-sensitive', !bytesEqual(buildVellumBakeData(N, 'strip', RADIUS, 8, AGE, 4).posData, strip.posData));

// ---- resolveVellum
{
  const base = { gpgpuVellumEnabled: true };
  const rStrip = resolveVellum({ ...base, gpgpuVellumMode: 'strip', gpgpuVellumStripRows: 5 });
  check('resolve strip -> modeId 2', rStrip.modeId === 2, String(rStrip.modeId));
  check('resolve strip -> stripRows 5', rStrip.stripRows === 5, String(rStrip.stripRows));
  check('resolve strip rows clamp to 64', resolveVellum({ ...base, gpgpuVellumMode: 'strip', gpgpuVellumStripRows: 500 }).stripRows === 64);
  check('resolve sheet -> modeId 0, stripRows 0', (() => { const r = resolveVellum({ ...base, gpgpuVellumMode: 'sheet', gpgpuVellumStripRows: 5 }); return r.modeId === 0 && r.stripRows === 0; })());
  check('resolve shell -> modeId 1', resolveVellum({ ...base, gpgpuVellumMode: 'shell' }).modeId === 1);
}

// ---- component labelling in strip mode
{
  const n = 8;
  const state = new Float32Array(n * n * 4).fill(1);
  const labelled = labelVellumComponents(state, n, 2, null, 4, 3);
  const band = labelled.components.find((c) => c.texelCount === n * 3);
  check('band is a single component of cols x rows texels', !!band, JSON.stringify(labelled.components.map((c) => c.texelCount)));
  check('dormant texels are singletons (total = 1 + 40)', labelled.count === 1 + (n * n - n * 3), String(labelled.count));
  const sheetLabelled = labelVellumComponents(state, n, 0, null, 4, 0);
  check('sheet labelling unchanged (one component)', sheetLabelled.count === 1 && sheetLabelled.components[0].texelCount === n * n);
}

// ---- shipped GLSL carries the strip rules
check('projection shader declares the strip uniform via the shared chunk', SIM_VELLUM_PROJ_FRAG.includes('uniform float uVellumStripRows'));
check('projection shader has the strip link rule', SIM_VELLUM_PROJ_FRAG.includes('uVellumMode == 2'));
check('xpbd lambda shader carries the same chunk rules', SIM_VELLUM_XPBD_LAMBDA_FRAG.includes('uVellumStripRows') && SIM_VELLUM_XPBD_LAMBDA_FRAG.includes('uVellumMode == 2'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
