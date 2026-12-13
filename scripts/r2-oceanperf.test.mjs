// FIX-R2-S2-OCEANPERF dedicated test: the grid-native pack
// agrees with the sampler-path pack, the cell slope agrees
// with the world sampler at cell centres, and the registry
// version advances per registration.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-oceanperf-entry.ts');
fs.writeFileSync(entry, `
export { buildOceanSpectrum, oceanHeightFieldAt, oceanSurfaceFlow, packOceanTextureData, sampleOceanSlopeAtCell, sampleOceanSlope } from ${JSON.stringify(join(process.cwd(), 'lib/gpgpuOcean.ts'))};
export { registerOceanSupply, getOceanDisplayField, clearOceanSupply } from ${JSON.stringify(join(process.cwd(), 'lib/gpgpuOceanSupply.ts'))};
`);
const out = join(tmpdir(), 'r2-oceanperf-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const params = { size: 64, extent: 20, windSpeed: 3, windDirectionDeg: 40, waveHeight: 1.5, seed: 7 };
const spectrum = M.buildOceanSpectrum(params);
const field = M.oceanHeightFieldAt(spectrum, 1.25);

// Old pack, recomputed through the world sampler path.
function oldPack() {
  const { size, extent } = params;
  const data = new Float32Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const cell = j * size + i;
      const x = ((i + 0.5) / size) * extent - extent / 2;
      const z = ((j + 0.5) / size) * extent - extent / 2;
      const flow = M.oceanSurfaceFlow(field, size, extent, params, x, z);
      data[cell * 4] = field[cell];
      data[cell * 4 + 1] = flow.x;
      data[cell * 4 + 2] = flow.z;
      data[cell * 4 + 3] = 1;
    }
  }
  return data;
}
const packed = M.packOceanTextureData(spectrum, field);
const legacy = oldPack();
let maxDiff = 0;
for (let i = 0; i < legacy.length; i++) maxDiff = Math.max(maxDiff, Math.abs(legacy[i] - packed.data[i]));
ok('grid-native pack agrees with the sampler pack (<1e-5)', maxDiff < 1e-5);

// Cell slope vs world slope at centres.
let slopeDiff = 0;
for (let j = 0; j < params.size; j += 5) {
  for (let i = 0; i < params.size; i += 3) {
    const x = ((i + 0.5) / params.size) * params.extent - params.extent / 2;
    const z = ((j + 0.5) / params.size) * params.extent - params.extent / 2;
    const a = M.sampleOceanSlopeAtCell(field, params.size, params.extent, i, j);
    const b = M.sampleOceanSlope(field, params.size, params.extent, x, z);
    slopeDiff = Math.max(slopeDiff, Math.abs(a.dx - b.dx), Math.abs(a.dz - b.dz));
  }
}
ok('cell slope agrees with the world sampler at centres (<1e-5)', slopeDiff < 1e-5);

// Registry versioning.
{
  const cfg = { gpgpuOceanEnabled: true, gpgpuOceanWindSpeed: 3, gpgpuOceanWindDirection: 40, gpgpuOceanWaveHeight: 1.5, gpgpuOceanGridSize: 64, gpgpuOceanExtent: 20, gpgpuSeed: 7 };
  const size = 4;
  const data = new Float32Array(size * size * 4);
  const heights = new Float32Array(size * size);
  M.registerOceanSupply(data, heights, size);
  const v1 = M.getOceanDisplayField(cfg)?.version;
  M.registerOceanSupply(data, heights, size);
  const v2 = M.getOceanDisplayField(cfg)?.version;
  ok('version advances per registration', typeof v1 === 'number' && typeof v2 === 'number' && v2 === v1 + 1);
  M.clearOceanSupply();
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
