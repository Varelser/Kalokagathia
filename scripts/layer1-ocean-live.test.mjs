// OCEAN stage 2 — the live supply: packed texture data,
// the registry, the velocity variant's shader form and
// sampler census, and the field generation cost.
import { build } from 'esbuild';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.ol-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'ol-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { buildOceanSpectrum, oceanHeightFieldAt, buildOceanTextureData, packOceanTextureData, oceanSurfaceFlow, oceanSupplySignature, resolveOceanParams, OCEAN_SUPPLY_BUOYANCY } from ${JSON.stringify(join(ROOT, 'lib/gpgpuOcean.ts'))};
export { registerOceanSupply, clearOceanSupply, getOceanTexture, getOceanDisplayField } from ${JSON.stringify(join(ROOT, 'lib/gpgpuOceanSupply.ts'))};
export { buildVelocityFragment } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocity.ts'))};
export { APP_STATE_DEFAULT_GPGPU } from ${JSON.stringify(join(ROOT, 'lib/appStateDefaultGpgpu.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };
const census = (src) => (src.match(/uniform\s+sampler(2D|3D)\s/g) || []).length;

const params = { size: 64, extent: 20, windSpeed: 10, windDirectionDeg: 0, waveHeight: 0.5, seed: 7 };
const spectrum = M.buildOceanSpectrum(params);

// Packed texture data.
{
  const { data, size } = M.buildOceanTextureData(spectrum, 1.25);
  const field = M.oceanHeightFieldAt(spectrum, 1.25);
  ok(size === 64 && data.length === 64 * 64 * 4, 'texture data has the grid shape');
  let heightOk = true;
  for (let c = 0; c < 64 * 64; c++) if (data[c * 4] !== field[c]) { heightOk = false; break; }
  ok(heightOk, 'R channel is the height field exactly');
  const cellFlow = M.oceanSurfaceFlow(field, 64, 20, params, ((5 + 0.5) / 64) * 20 - 10, ((3 + 0.5) / 64) * 20 - 10);
  const packed = data[(3 * 64 + 5) * 4];
  ok(Math.abs(data[(3 * 64 + 5) * 4 + 1] - cellFlow.x) < 1e-6 && Math.abs(data[(3 * 64 + 5) * 4 + 2] - cellFlow.z) < 1e-6, 'G/B channels are the surface flow at the cell centre', `packed=${packed}`);
  ok(data[3] === 1, 'A channel is 1');
  const again = M.buildOceanTextureData(spectrum, 1.25);
  ok(again.data.every((v, i) => v === data[i]), 'the supply is deterministic in (spectrum, time)');
  const packed2 = M.packOceanTextureData(spectrum, field);
  ok(packed2.data.every((v, i) => v === data[i]), 'packOceanTextureData agrees with buildOceanTextureData');
  ok(M.oceanSupplySignature(params) !== M.oceanSupplySignature({ ...params, windSpeed: 12 }), 'the supply signature moves with the parameters');
}

// Registry.
{
  const cfg = { ...M.APP_STATE_DEFAULT_GPGPU, gpgpuOceanEnabled: true };
  ok(M.getOceanTexture(cfg) === null, 'no texture before registration');
  const { data } = M.buildOceanTextureData(spectrum, 0);
  const field = M.oceanHeightFieldAt(spectrum, 0);
  M.registerOceanSupply(data, field, 64);
  const tex = M.getOceanTexture(cfg);
  ok(!!tex && tex.image.width === 64, 'the registered texture is served while the ocean stands');
  ok(M.getOceanTexture({ ...cfg, gpgpuOceanEnabled: false }) === null, 'no texture while the ocean is off');
  const disp = M.getOceanDisplayField(cfg);
  ok(!!disp && disp.heights === field && disp.extent === 20, 'the display field is the registered heights');
  M.clearOceanSupply();
  ok(M.getOceanTexture(cfg) === null && M.getOceanDisplayField(cfg) === null, 'clearing drops the supply');
}

// Shader variant + census.
{
  const stock = M.buildVelocityFragment('', undefined, {});
  const ocean = M.buildVelocityFragment('', undefined, { ocean: true });
  ok(ocean.includes('uniform sampler2D uOceanTex;') && ocean.includes('uOceanBuoyancy'), 'ocean variant declares its uniforms');
  ok(ocean.includes('oceanDepth') && ocean.includes('oceanFlow'), 'the tail carries the buoyancy / flow block');
  ok(census(ocean) === 16, 'ocean alone stays at the 16-unit floor (spawn-order give-back)', `got ${census(ocean)}`);
  const oceanFlow = M.buildVelocityFragment('', undefined, { ocean: true, flowForce: true });
  ok(census(oceanFlow) === 16, 'ocean + flow stays at 16 (slope give-back)', `got ${census(oceanFlow)}`);
  ok(!stock.includes('uOceanTex'), 'the stock shader has no ocean sampler');
  ok(M.buildVelocityFragment('', undefined, {}) === stock, 'no-variant build is stable');
}

// Cost measurement (recorded, not gated): field
// generation + packing at the largest default grid.
{
  const big = M.buildOceanSpectrum({ ...params, size: 128 });
  const t0 = performance.now();
  const { data } = M.buildOceanTextureData(big, 2.5);
  const ms = performance.now() - t0;
  ok(data.length === 128 * 128 * 4, 'the 128-grid supply packs');
  console.log(`ocean supply cost at 128 grid: ${ms.toFixed(1)}ms per regeneration (cadence ${2} frames)`);
}

console.log(`layer1-ocean-live: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
