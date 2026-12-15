#!/usr/bin/env node
// layer1-wp23-v5-radiative-wiring.test.mjs — WP23 V5: radiative
// cooling wiring for the Pyro grid (placement sheet:
// kalokagathia-pro/expanded-ruler/wp23-v5-placement-sheet-20261201.md).
//
// The grammar (Stefan-Boltzmann step + combined form) is pinned
// in lib/pyroGrid.ts and layer1-wp6-pyro-grammar.test.mjs. This
// suite pins the WIRING of the new key gpgpuPyroRadiativeCooling:
//   a registration: type / default 0 / catalog / description /
//     AI catalog (entry + range) / panel slider in the Pyro Grid
//     block, next to the grid-side solver keys;
//   b shader: the radiative term is present in the scalar-update
//     chunk, guarded by uRadiativeCooling > 0 (the combustion
//     block's discipline), and ordered BEFORE the shipped
//     exponential, as the combined grammar prescribes;
//   c supply: the passes runner feeds both new uniforms (the key
//     from config, the rate from PYRO_GRID_RADIATIVE_COOL_RATE)
//     and the material initialises them at 0 / 0.22;
//   d numerics: at radiative rate 0 the combined twin reduces
//     EXACTLY to the shipped exponential twin; with coolingKey 0
//     it reduces to the pure radiative step; and the GLSL closed
//     form mirrors the lib radiative twin.
import { build } from 'esbuild';
import {mkdtempSync,  readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'layer1-wp23-v5-radiative-wiring-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

await build({
  stdin: {
    contents: `
      export {
        PYRO_GRID_RADIATIVE_COOL_RATE, PYRO_GRID_TEMP_COOL_RATE,
        pyroGridCoolTemperature, pyroGridRadiativeCoolTemperature,
        pyroGridCoolTemperatureCombined,
      } from './lib/pyroGrid.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// ── a. registration ─────────────────────────────────────────────
check('a type: configGpgpu declares the key',
  read('types/configGpgpu.ts').includes('gpgpuPyroRadiativeCooling: number;'));
check('a default: the key defaults to 0 (off)',
  read('lib/appStateDefaultGpgpu.ts').includes('gpgpuPyroRadiativeCooling: 0,'));
check('a catalog: entry with the cooling family range',
  read('lib/parameterCatalog.ts').includes(
    "{ key: 'gpgpuPyroRadiativeCooling', label: \"Pyro Radiative Cooling\", tab: 'global', min: 0, max: 4, step: 0.05 }"));
check('a description: a Japanese description is registered',
  read('lib/parameterDescriptions.ts').includes('gpgpuPyroRadiativeCooling:'));
check('a ai catalog: entry and range are registered',
  read('lib/aiControlCatalog.ts').includes("['gpgpuPyroRadiativeCooling',")
  && read('lib/aiControlCatalog.ts').includes('gpgpuPyroRadiativeCooling: { min: 0, max: 4, step: 0.05 }'));
// F1-U1-GLOBAL follow-up (2026-12-07): the slider label
// moved into the deep dictionary; the pin follows the
// reference (the exact string must still exist verbatim,
// in its new home).
check('a panel: the Pyro Grid block carries the slider',
  read('components/controlPanelGlobalDisplayGpgpuForcesCore.tsx').includes(
    "label={t('global.gpgpuForcesCore.pyroRadiativeCooling')} value={config.gpgpuPyroRadiativeCooling}")
  && read('lib/uiStrings.ts').includes(
    "'global.gpgpuForcesCore.pyroRadiativeCooling': { ja: 'Radiative Cooling （放射冷却）'"));

// ── b. shader term, guard and order ─────────────────────────────
const shader = read('components/gpgpuShaderPyroGrid.ts');
const radiativeAt = shader.indexOf('s.g = s.g / pow(1.0 + 3.0 * radiativeRate');
const exponentialAt = shader.indexOf('s.g *= exp(-uCooling * uTempCoolRate * uDelta);');
check('b shader: both cooling uniforms are declared',
  shader.includes('uniform float uRadiativeCooling;') && shader.includes('uniform float uRadiativeCoolRate;'));
check('b shader: the radiative step is guarded by the key',
  shader.includes('if (uRadiativeCooling > 0.0 && s.g > 0.0)'));
check('b shader: the radiative step runs before the exponential',
  radiativeAt > 0 && exponentialAt > radiativeAt);

// ── c. supply ───────────────────────────────────────────────────
const passes = read('components/gpgpuPyroGridPasses.ts');
check('c passes: the key is supplied from config',
  passes.includes('mat.uniforms.uRadiativeCooling.value = config.gpgpuPyroRadiativeCooling;'));
check('c passes: the rate is supplied from the lib constant',
  passes.includes('mat.uniforms.uRadiativeCoolRate.value = PYRO_GRID_RADIATIVE_COOL_RATE;'));
const assets = read('components/useGpgpuSimulationAssets.ts');
check('c assets: the material initialises the uniforms at 0 / 0.22',
  assets.includes('uRadiativeCooling: { value: 0 }') && assets.includes('uRadiativeCoolRate: { value: 0.22 }'));

// ── d. numerics against the twins ───────────────────────────────
const {
  PYRO_GRID_RADIATIVE_COOL_RATE, pyroGridCoolTemperature,
  pyroGridRadiativeCoolTemperature, pyroGridCoolTemperatureCombined,
} = lib;
let identityOk = true;
let pureRadiativeOk = true;
let mirrorOk = true;
for (const T of [0, 0.2, 1, 2.5, 4]) {
  for (const dt of [1 / 60, 0.1]) {
    for (const coolingKey of [0, 1, 2.5]) {
      const combined = pyroGridCoolTemperatureCombined(T, dt, { coolingKey, radiativeRate: 0 });
      if (combined !== pyroGridCoolTemperature(T, dt, coolingKey)) identityOk = false;
      const pure = pyroGridCoolTemperatureCombined(T, dt, { coolingKey: 0, radiativeRate: 1.7 });
      if (pure !== pyroGridRadiativeCoolTemperature(T, dt, 1.7, 0)) pureRadiativeOk = false;
    }
    // The GLSL closed form (key 2 -> rate 2 * 0.22) vs the twin.
    const key = 2;
    const glsl = T / Math.pow(1 + 3 * (key * PYRO_GRID_RADIATIVE_COOL_RATE) * T ** 3 * dt, 1 / 3);
    if (!near(glsl, pyroGridRadiativeCoolTemperature(T, dt, key * PYRO_GRID_RADIATIVE_COOL_RATE, 0))) mirrorOk = false;
  }
}
check('d numerics: rate 0 reduces exactly to the shipped exponential', identityOk);
check('d numerics: coolingKey 0 reduces to the pure radiative step', pureRadiativeOk);
check('d numerics: the GLSL closed form mirrors the radiative twin', mirrorOk);
check('d numerics: the radiative rate constant is the calibrated 0.22',
  PYRO_GRID_RADIATIVE_COOL_RATE === 0.22);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
