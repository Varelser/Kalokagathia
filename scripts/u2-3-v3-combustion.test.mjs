// U2-3 (86-row plan phase 2) — V3 combustion wiring: the second
// scalar atlas (species atlas) and the GLSL reaction-path wiring.
// Pins:
//  (a) the species atlas design — channels, initial fill, and the
//      layout table's values (the layout section is shared with
//      FLIP and must not move);
//  (b) the species bookkeeping twin pyroGridSpeciesApplyBurn
//      against pyroCombustionStep's own species outputs — the
//      species-update pass applies exactly the burn the scalar
//      update computed;
//  (c) the pass count's species term (existing counts unchanged);
//  (d) the wiring's source form: the oxidizer cap sits inside the
//      uSpeciesEnabled guard (off = shipped arithmetic), the
//      species passes exist in the runner behind the config key,
//      and the key defaults to false.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u23-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export {
        PYRO_GRID_LAYOUTS, PYRO_GRID_RESOLUTIONS,
        PYRO_GRID_OXIDIZER_AMBIENT, PYRO_GRID_COMBUSTION_STOICH,
        PYRO_GRID_COMBUSTION_PRODUCT_YIELD, PYRO_GRID_COMBUSTION_DEFAULTS,
        PYRO_GRID_SPECIES_OXIDIZER_CHANNEL, PYRO_GRID_SPECIES_PRODUCT_CHANNEL,
        pyroGridAtlasSize, pyroGridPassCount,
        pyroGridSpeciesInitialValue, pyroGridSpeciesApplyBurn,
        pyroCombustionInitialSpecies, pyroCombustionStep,
      } from './lib/pyroGrid.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const {
  PYRO_GRID_LAYOUTS, PYRO_GRID_RESOLUTIONS,
  PYRO_GRID_OXIDIZER_AMBIENT, PYRO_GRID_COMBUSTION_STOICH,
  PYRO_GRID_COMBUSTION_PRODUCT_YIELD, PYRO_GRID_COMBUSTION_DEFAULTS,
  PYRO_GRID_SPECIES_OXIDIZER_CHANNEL, PYRO_GRID_SPECIES_PRODUCT_CHANNEL,
  pyroGridAtlasSize, pyroGridPassCount,
  pyroGridSpeciesInitialValue, pyroGridSpeciesApplyBurn,
  pyroCombustionInitialSpecies, pyroCombustionStep,
} = lib;

// --- (a) species atlas design -------------------------------------
check('oxidizer channel is atlas r (0)', PYRO_GRID_SPECIES_OXIDIZER_CHANNEL === 0);
check('product channel is atlas g (1)', PYRO_GRID_SPECIES_PRODUCT_CHANNEL === 1);
check('channels are distinct', PYRO_GRID_SPECIES_OXIDIZER_CHANNEL !== PYRO_GRID_SPECIES_PRODUCT_CHANNEL);
const init = pyroGridSpeciesInitialValue();
check('initial oxidizer is the ambient level', init.oxidizer === PYRO_GRID_OXIDIZER_AMBIENT && init.oxidizer === 1);
check('initial product is 0', init.product === 0);
check('initial fill matches the lib model initial species',
  init.oxidizer === pyroCombustionInitialSpecies().oxidizer
  && init.product === pyroCombustionInitialSpecies().product);
// The layout table is the FLIP-shared foundation: pin its values
// so the species atlas (which reuses it verbatim) cannot drift
// by editing the layout section.
const expectedLayouts = { 32: [8, 4], 48: [8, 6], 64: [8, 8], 96: [10, 10] };
check('layout table values unchanged (FLIP-shared foundation)',
  PYRO_GRID_RESOLUTIONS.every((n) => {
    const l = PYRO_GRID_LAYOUTS[n];
    return l && l.cols === expectedLayouts[n][0] && l.rows === expectedLayouts[n][1];
  }));
check('species atlas size = scalar atlas size (same tiling, cell-aligned)',
  PYRO_GRID_RESOLUTIONS.every((n) => {
    const s = pyroGridAtlasSize(n);
    return s && s.width === n * PYRO_GRID_LAYOUTS[n].cols && s.height === n * PYRO_GRID_LAYOUTS[n].rows;
  }));

// --- (b) the species bookkeeping twin ------------------------------
// For a spread of states, derive the step's actual burn from
// pyroCombustionStep (fuel before - fuel after) and require the
// twin to reproduce the step's species outputs exactly.
const dt = 1 / 60;
const cases = [
  { fuel: 0.8, oxidizer: 1.0, product: 0.0, temperature: 1.2 },   // abundant oxidizer
  { fuel: 0.8, oxidizer: 0.05, product: 0.3, temperature: 1.2 },  // oxidizer-capped burn
  { fuel: 0.8, oxidizer: 0.0, product: 0.3, temperature: 1.2 },   // starved: burn 0
  { fuel: 0.0, oxidizer: 0.4, product: 0.1, temperature: 1.2 },   // no fuel: burn 0
  { fuel: 0.8, oxidizer: 1.0, product: 0.0, temperature: 0.1 },   // below ignition: burn 0
  { fuel: 2.0, oxidizer: 0.2, product: 1.0, temperature: 3.0 },   // hot, capped
];
let twinOk = true;
for (const c of cases) {
  const stepped = pyroCombustionStep(c, dt);
  const burn = c.fuel - stepped.fuel;
  const applied = pyroGridSpeciesApplyBurn(c.oxidizer, c.product, burn, dt);
  if (!near(applied.oxidizer, stepped.oxidizer) || !near(applied.product, stepped.product)) {
    twinOk = false;
  }
}
check('apply-burn twin reproduces pyroCombustionStep species outputs (6 cases)', twinOk);
// Replenishment: with a positive rate the twin relaxes toward
// ambient exactly like the model step.
{
  const params = { ...PYRO_GRID_COMBUSTION_DEFAULTS, oxidizerReplenish: 0.5 };
  const c = { fuel: 0.8, oxidizer: 0.3, product: 0.2, temperature: 1.2 };
  const stepped = pyroCombustionStep(c, dt, params);
  const burn = c.fuel - stepped.fuel;
  const applied = pyroGridSpeciesApplyBurn(c.oxidizer, c.product, burn, dt, params);
  check('apply-burn twin matches with replenish > 0',
    near(applied.oxidizer, stepped.oxidizer) && near(applied.product, stepped.product),
    `${applied.oxidizer}/${applied.product} vs ${stepped.oxidizer}/${stepped.product}`);
}
// Floors and identity edges.
check('apply-burn floors the oxidizer at 0',
  pyroGridSpeciesApplyBurn(0.01, 0, 5, dt).oxidizer === 0);
check('apply-burn product grows by burn * productYield',
  near(pyroGridSpeciesApplyBurn(1, 0.25, 0.1, dt).product, 0.25 + 0.1 * PYRO_GRID_COMBUSTION_PRODUCT_YIELD));
check('apply-burn with burn 0 and replenish 0 is the identity',
  (() => { const r = pyroGridSpeciesApplyBurn(0.4, 0.7, 0, dt); return r.oxidizer === 0.4 && r.product === 0.7; })());
check('stoich constant is 1 (cap = oxidizer itself)', PYRO_GRID_COMBUSTION_STOICH === 1);

// --- (c) pass count --------------------------------------------------
check('pass count unchanged at species off: 16 Jacobi -> 22', pyroGridPassCount(16) === 22);
check('pass count unchanged at species off: 20 Jacobi -> 26', pyroGridPassCount(20) === 26);
check('pass count with vorticity only: +2', pyroGridPassCount(16, true) === 24);
check('pass count with species only: +2', pyroGridPassCount(16, false, true) === 24);
check('pass count with vorticity + species: +4', pyroGridPassCount(20, true, true) === 30);

// --- (d) wiring source form ------------------------------------------
const shaderSrc = readFileSync(join(ROOT, 'components/gpgpuShaderPyroGrid.ts'), 'utf8');
const passesSrc = readFileSync(join(ROOT, 'components/gpgpuPyroGridPasses.ts'), 'utf8');
const runtimeSrc = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
const defaultsSrc = readFileSync(join(ROOT, 'lib/appStateDefaultGpgpu.ts'), 'utf8');

check('species update shader exists', shaderSrc.includes('PYRO_GRID_SPECIES_UPDATE_FRAG'));
const guardIdx = shaderSrc.indexOf('uSpeciesEnabled > 0.0');
const capIdx = shaderSrc.indexOf('burn = min(burn, oxidizer / uCombustionStoich)');
const publishIdx = shaderSrc.indexOf('s.a = burn');
check('oxidizer cap and burn publication sit behind the species guard',
  guardIdx >= 0 && capIdx > guardIdx && publishIdx > capIdx);
check('species update reads the published burn from the scalar a channel',
  shaderSrc.includes('pyroFetch(uScalarIn, cell).a'));
check('species update consumes stoich * burn and yields productYield * burn',
  shaderSrc.includes('sp.r - burn * uCombustionStoich') && shaderSrc.includes('sp.g + burn * uProductYield'));
check('runner gates the species passes on the config key',
  passesSrc.includes('config.gpgpuPyroSpeciesEnabled'));
// Pin updated 2026-12-20 (U2-5): the counted call gains the
// optional shaping term after the species term.
// Pin updated 2026-12-28 (#532 U7-4 V9): the counted call gains
// the optional uprez term after the shaping term.
check('runner counts the species passes',
  passesSrc.includes('pyroGridPassCount(jacobiIterations, vorticityActive, speciesActive, shapesActive, uprezRan)'));
check('runner advects species into the scratch and updates into the current field',
  passesSrc.includes('drawInto(mat, speciesScratch)') && passesSrc.includes('drawInto(mat, speciesCur)'));
check('targets carry the species pair', passesSrc.includes('speciesA: THREE.WebGLRenderTarget'));
check('runtime registers the species targets for GPU accounting',
  runtimeSrc.includes("registerGpuState('pyro:speciesA'") && runtimeSrc.includes("registerGpuState('pyro:speciesB'"));
check('runtime initialises the species targets with the ambient fill',
  runtimeSrc.includes('pyroGridSpeciesInitialValue()'));
check('config key defaults to false (shipped behaviour)',
  defaultsSrc.includes('gpgpuPyroSpeciesEnabled: false'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
