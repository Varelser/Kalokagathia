// wcki16c-splat-glb-export.test.mjs — WC-KI16C dedicated test.
//
// The (c) 3DGS GLB writer is connected to the (a) export
// framework: entry exportGaussianSplattingGlb in
// lib/csgExport.ts, supply in lib/gaussianSplattingSupply.ts.
// What is pinned here (node side):
//   - columns form: texels with opacity 0 (pads) are excluded,
//     the surviving payloads round-trip float32-exact through
//     the product's own reader, colours stay RAW;
//   - pool form: the seeded local bakes feed the export, the
//     count matches the supply's own count, colours are the
//     untinted base white (the uniform tint is NOT folded in —
//     a separate, undecided topic);
//   - the declared colour space is the determined
//     srgb_rec709_display;
//   - an all-pad supply refuses with the recorded reason;
//   - the output shape follows the framework (filename / mime).
// The external-viewer appearance check is a gate-side item,
// NOT judged here.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'wcki16c-'));
writeFileSync(join(outDir, 'entry.ts'), `
export { exportGaussianSplattingGlb } from ${JSON.stringify(join(root, 'lib/csgExport.ts'))};
export { buildSplatExportSupply, poolSplatTexSize } from ${JSON.stringify(join(root, 'lib/gaussianSplattingSupply.ts'))};
export { parseGlb, readSplats } from ${JSON.stringify(join(root, 'lib/gaussianSplattingExport.ts'))};
export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib/appStateConfigDefaults.ts'))};
`);
await build({
  entryPoints: [join(outDir, 'entry.ts')],
  bundle: true, format: 'esm', platform: 'node',
  outfile: join(outDir, 'lib.mjs'), logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const L = await import(pathToFileURL(join(outDir, 'lib.mjs')).href);

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name} ${detail}`); }
}
function throws(name, fn, pattern) {
  try { fn(); check(name, false, 'no throw'); }
  catch (e) { check(name, pattern.test(String(e && e.message)), `threw: ${e && e.message}`); }
}
function exact(actual, expected, label) {
  if (actual.length !== expected.length) return `${label}: length ${actual.length} vs ${expected.length}`;
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== Math.fround(expected[i])) return `${label}[${i}]: ${actual[i]} vs ${expected[i]}`;
  }
  return '';
}

// ── columns form: pad exclusion + RAW colour round-trip ──────
{
  const texSize = 2;
  const n = texSize * texSize;
  const centerData = new Float32Array(n * 4);
  const paramData = new Float32Array(n * 4);
  const rotData = new Float32Array(n * 4);
  const colorData = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    centerData.set([i * 1.5, i * -0.5, i * 0.25, 1], i * 4);
    paramData.set([0.1 + i * 0.05, 0.2, 0.3, i === 2 ? 0 : 0.25 + i * 0.2], i * 4);
    rotData.set([0, 0, 0, 1], i * 4);
    colorData.set([0.2 + i * 0.2, 0.4, 0.6, 1], i * 4);
  }
  const columns = {
    count: n, texSize, centerData, paramData, rotData, colorData,
    hasColor: true, hasShY: false, hasSh1: false, sh1Data: null,
  };
  const config = { ...L.DEFAULT_CONFIG, gpgpuSplatEnabled: true };
  const supply = L.buildSplatExportSupply(config, columns);
  check('columns form resolves', supply.form === 'columns', supply.form);
  check('pad texel (opacity 0) excluded', supply.count === 3 && supply.sourceTexels === 4,
    `count=${supply.count} source=${supply.sourceTexels}`);

  const out = L.exportGaussianSplattingGlb(config, columns);
  check('framework output shape', out.filename === 'monosphere-splats.glb' && out.mime === 'model/gltf-binary',
    `${out.filename} ${out.mime}`);
  check('splatCount matches supply', out.splatCount === 3, `${out.splatCount}`);
  const { json, bin } = L.parseGlb(new Uint8Array(out.bytes));
  const back = L.readSplats(json, bin);
  check('declared colour space is the determined srgb', back.colorSpace === 'srgb_rec709_display', back.colorSpace);
  check('round-trip count', back.count === 3, `${back.count}`);
  const keepIdx = [0, 1, 3];
  const expPos = new Float32Array(keepIdx.flatMap((i) => [centerData[i * 4], centerData[i * 4 + 1], centerData[i * 4 + 2]]));
  const expScale = new Float32Array(keepIdx.flatMap((i) => [paramData[i * 4], paramData[i * 4 + 1], paramData[i * 4 + 2]]));
  const expOpacity = new Float32Array(keepIdx.map((i) => paramData[i * 4 + 3]));
  check('positions exact', exact(back.positions, expPos, 'positions') === '', exact(back.positions, expPos, 'positions'));
  check('scales exact', exact(back.scales, expScale, 'scales') === '', exact(back.scales, expScale, 'scales'));
  check('opacities exact', exact(back.opacities, expOpacity, 'opacities') === '', exact(back.opacities, expOpacity, 'opacities'));
  let colorDetail = '';
  for (let k = 0; k < 3 && !colorDetail; k++) {
    const i = keepIdx[k];
    for (let c = 0; c < 3; c++) {
      if (Math.abs(back.colors[k * 3 + c] - colorData[i * 4 + c]) > 1e-6) {
        colorDetail = `colors[${k * 3 + c}]: ${back.colors[k * 3 + c]} vs ${colorData[i * 4 + c]}`;
      }
    }
  }
  check('RAW colours reconstructed', colorDetail === '', colorDetail);
}

// ── pool form: seeded bake supply, white base colour ─────────
{
  const config = { ...L.DEFAULT_CONFIG, gpgpuSplatEnabled: false, gpgpuCount: 16 };
  const supply = L.buildSplatExportSupply(config, null);
  check('pool form resolves', supply.form === 'pool', supply.form);
  check('pool texSize ladder', L.poolSplatTexSize(16) === 4 && supply.sourceTexels === 16,
    `texels=${supply.sourceTexels}`);
  check('pool supply non-empty', supply.count > 0, `count=${supply.count}`);
  const out = L.exportGaussianSplattingGlb(config, null);
  check('pool splatCount matches supply', out.splatCount === supply.count,
    `${out.splatCount} vs ${supply.count}`);
  const { json, bin } = L.parseGlb(new Uint8Array(out.bytes));
  const back = L.readSplats(json, bin);
  check('pool positions match the supply bake',
    exact(back.positions, supply.splats.positions, 'positions') === '',
    exact(back.positions, supply.splats.positions, 'positions'));
  let whiteDetail = '';
  for (let i = 0; i < back.colors.length; i++) {
    if (Math.abs(back.colors[i] - 1) > 1e-6) { whiteDetail = `colors[${i}]=${back.colors[i]}`; break; }
  }
  check('pool colours are the untinted base white', whiteDetail === '', whiteDetail);
}

// ── empty supply refuses ─────────────────────────────────────
{
  const texSize = 1;
  const columns = {
    count: 1, texSize,
    centerData: new Float32Array([0, 0, 0, 1]),
    paramData: new Float32Array([0.1, 0.1, 0.1, 0]),
    rotData: new Float32Array([0, 0, 0, 1]),
    colorData: new Float32Array([1, 1, 1, 1]),
    hasColor: true, hasShY: false, hasSh1: false, sh1Data: null,
  };
  const config = { ...L.DEFAULT_CONFIG, gpgpuSplatEnabled: true };
  throws('all-pad supply refuses', () => L.exportGaussianSplattingGlb(config, columns),
    /書き出せるスプラットがありません/);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
