// U2-4 (86-row plan phase 2) — V4 heat conduction: the scalar
// update's temperature channel (g) diffuses with its own
// coefficient instead of the all-channel shared one.
// Pins:
//  (a) the lib side: PYRO_GRID_TEMP_DIFFUSE exists, sits inside
//      the explicit-diffusion stability bound, and equals the
//      shared coefficient at the shipped default (so the shipped
//      diffusion is unchanged until the temperature coefficient
//      is calibrated on its own); the coefficient twin
//      pyroGridScalarDiffuseCoefficients routes only the
//      temperature entry to it;
//  (b) the arithmetic: on a deterministic field, the per-channel
//      form with equal coefficients reproduces the shipped
//      uniform-coefficient step bit-for-bit, and with a distinct
//      temperature coefficient only the g channel moves;
//  (c) the wiring's source form: the scalar-update fragment
//      declares uTempDiffuse and applies the per-channel vector,
//      the species update keeps the shared coefficient (species
//      are not temperature), and the scalar-update material
//      supplies uTempDiffuse with the lib constant's value.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u24-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        PYRO_GRID_SCALAR_DIFFUSE, PYRO_GRID_TEMP_DIFFUSE,
        pyroGridScalarDiffuseCoefficients,
      } from './lib/pyroGrid.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const { PYRO_GRID_SCALAR_DIFFUSE, PYRO_GRID_TEMP_DIFFUSE, pyroGridScalarDiffuseCoefficients } = lib;

// --- (a) lib constants and the coefficient twin -------------------
check('PYRO_GRID_TEMP_DIFFUSE is a finite number', Number.isFinite(PYRO_GRID_TEMP_DIFFUSE), String(PYRO_GRID_TEMP_DIFFUSE));
check('temperature coefficient inside the explicit stability bound (0 < c <= 1/6)',
  PYRO_GRID_TEMP_DIFFUSE > 0 && PYRO_GRID_TEMP_DIFFUSE <= 1 / 6, String(PYRO_GRID_TEMP_DIFFUSE));
check('shipped default: temperature coefficient equals the shared coefficient',
  PYRO_GRID_TEMP_DIFFUSE === PYRO_GRID_SCALAR_DIFFUSE,
  `${PYRO_GRID_TEMP_DIFFUSE} vs ${PYRO_GRID_SCALAR_DIFFUSE}`);
{
  const c = pyroGridScalarDiffuseCoefficients();
  check('coefficient twin: density uses the shared coefficient', c.density === PYRO_GRID_SCALAR_DIFFUSE);
  check('coefficient twin: temperature uses the temperature coefficient', c.temperature === PYRO_GRID_TEMP_DIFFUSE);
  check('coefficient twin: fuel uses the shared coefficient', c.fuel === PYRO_GRID_SCALAR_DIFFUSE);
  check('coefficient twin: spare uses the shared coefficient', c.spare === PYRO_GRID_SCALAR_DIFFUSE);
}

// --- (b) arithmetic: per-channel form vs shipped uniform form -----
// One explicit diffusion step on a deterministic 3x3x3 field, the
// compact 7-point Laplacian of the shader, applied per channel.
const N = 3;
const idx = (x, y, z) => (z * N + y) * N + x;
const field = new Float64Array(N * N * N * 4);
for (let i = 0; i < N * N * N; i++) {
  field[i * 4 + 0] = ((i * 7) % 13) / 7;   // density
  field[i * 4 + 1] = ((i * 5) % 11) / 5;   // temperature
  field[i * 4 + 2] = ((i * 3) % 7) / 9;    // fuel
  field[i * 4 + 3] = 0;                    // spare
}
const step = (coef) => {
  const out = new Float64Array(field.length);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const c = idx(x, y, z);
    const nb = [
      idx(Math.min(x + 1, N - 1), y, z), idx(Math.max(x - 1, 0), y, z),
      idx(x, Math.min(y + 1, N - 1), z), idx(x, Math.max(y - 1, 0), z),
      idx(x, y, Math.min(z + 1, N - 1)), idx(x, y, Math.max(z - 1, 0)),
    ];
    for (let ch = 0; ch < 4; ch++) {
      let lap = -6 * field[c * 4 + ch];
      for (const n of nb) lap += field[n * 4 + ch];
      out[c * 4 + ch] = field[c * 4 + ch] + coef[ch] * lap;
    }
  }
  return out;
};
const S = PYRO_GRID_SCALAR_DIFFUSE, T = PYRO_GRID_TEMP_DIFFUSE;
const shipped = step([S, S, S, S]);
const perChannel = step([S, T, S, S]);
check('per-channel form at the shipped default is bit-identical to the uniform form',
  shipped.every((v, i) => v === perChannel[i]));
{
  const hot = step([S, S * 3, S, S]);
  let onlyG = true, gMoved = false;
  for (let i = 0; i < field.length; i++) {
    if (i % 4 === 1) { if (hot[i] !== shipped[i]) gMoved = true; }
    else if (hot[i] !== shipped[i]) onlyG = false;
  }
  check('a distinct temperature coefficient moves only the temperature channel', onlyG && gMoved);
}

// --- (c) wiring source form ---------------------------------------
const shaderSrc = readFileSync(join(ROOT, 'components/gpgpuShaderPyroGrid.ts'), 'utf8');
const scalarFrag = shaderSrc.slice(
  shaderSrc.indexOf('PYRO_GRID_SCALAR_UPDATE_FRAG'),
  shaderSrc.indexOf('PYRO_GRID_SPECIES_UPDATE_FRAG'));
const speciesFrag = shaderSrc.slice(
  shaderSrc.indexOf('PYRO_GRID_SPECIES_UPDATE_FRAG'),
  shaderSrc.indexOf('PYRO_GRID_DIVERGENCE_FRAG'));
check('scalar update declares uTempDiffuse', scalarFrag.includes('uniform float uTempDiffuse;'));
check('scalar update applies the per-channel coefficient vector',
  scalarFrag.includes('s += vec4(uDiffuse, uTempDiffuse, uDiffuse, uDiffuse) * lap;'));
check('scalar update no longer applies the uniform coefficient to all channels',
  !scalarFrag.includes('s += uDiffuse * lap;'));
check('species update does not take the temperature coefficient',
  !speciesFrag.includes('uTempDiffuse') && speciesFrag.includes('sp += uDiffuse * lap;'));

const assetsSrc = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
const scalarMat = assetsSrc.slice(
  assetsSrc.indexOf('pyroScalarUpdateMat'),
  assetsSrc.indexOf('pyroAdvectSpeciesMat'));
const m = scalarMat.match(/uTempDiffuse:\s*\{\s*value:\s*([0-9.]+)\s*\}/);
check('scalar-update material supplies uTempDiffuse', !!m);
check('supplied uTempDiffuse equals PYRO_GRID_TEMP_DIFFUSE',
  !!m && Number(m[1]) === PYRO_GRID_TEMP_DIFFUSE, m ? m[1] : 'missing');

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
