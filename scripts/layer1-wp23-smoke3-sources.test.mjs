// WP23 smoke rows: the Pyro grid source list — model behaviour
// (parse / sanitize / serialize / cell conversion), the editor
// window bridge's pure functions, and the wiring (registration,
// shader loop, passes supply, panel row, window route).
// The legacy identity is pinned at the supply level: with the
// list inactive the passes runner fills exactly one source with
// the legacy centre, radius and amounts.
// Run: node scripts/layer1-wp23-smoke3-sources.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wp23-smoke3-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-9;
await build({
  stdin: {
    contents: `
      export {
        PYRO_SOURCE_LIST_MAX, PYRO_SOURCE_DEFAULT,
        parsePyroSources, pyroSourcesActive, serializePyroSources,
        pyroSourceCenterCells, pyroSourceRadiusCells, sanitizePyroSource,
      } from './lib/pyroSources.ts';
      export { PYRO_GRID_EMIT_DENSITY, PYRO_GRID_SOURCE_Y, pyroGridSourceRadius } from './lib/pyroGrid.ts';
      export {
        buildPyroSourceWindowSlice, pickPyroSourceWindowPatch,
        isPyroSourceWindowHostMessage, isPyroSourceWindowClientMessage,
        buildPyroSourceWindowUrl,
      } from './lib/pyroSourceWindow.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- model -------------------------------------------------------------------
check('empty / invalid input resolves to no sources',
  M.parsePyroSources('').length === 0
  && M.parsePyroSources('not json').length === 0
  && M.parsePyroSources('{"a":1}').length === 0
  && M.parsePyroSources(null).length === 0);
check('active flag follows the parsed list',
  M.pyroSourcesActive('') === false
  && M.pyroSourcesActive('garbage') === false
  && M.pyroSourcesActive('[{"x":0.5}]') === true);
const clamped = M.sanitizePyroSource({ x: 2, y: -1, radius: 0, densityRate: -5, emitTemp: 9, fuelFactor: 3 });
check('sanitize clamps every field into range',
  clamped.x === 1 && clamped.y === 0 && clamped.radius === 0.01
  && clamped.densityRate === 0 && clamped.emitTemp === 4 && clamped.fuelFactor === 2);
check('the list is capped at PYRO_SOURCE_LIST_MAX',
  M.parsePyroSources(JSON.stringify(Array.from({ length: 12 }, () => ({})))).length === M.PYRO_SOURCE_LIST_MAX
  && M.PYRO_SOURCE_LIST_MAX === 8);
check('serialize of an empty list is the empty string',
  M.serializePyroSources([]) === '');
const roundTrip = M.parsePyroSources(M.serializePyroSources([{ x: 0.25, y: 0.1, z: 0.75, radius: 0.2, densityRate: 120, emitTemp: 2, fuelFactor: 0.5 }]));
check('serialize / parse round-trips a source',
  roundTrip.length === 1 && roundTrip[0].x === 0.25 && roundTrip[0].densityRate === 120 && roundTrip[0].fuelFactor === 0.5);
check('the default source density is the legacy emit density',
  M.PYRO_SOURCE_DEFAULT.densityRate === M.PYRO_GRID_EMIT_DENSITY);
const cells = M.pyroSourceCenterCells({ x: 0.5, y: 0.25, z: 0.5, radius: 0.1 }, 32);
check('normalised positions convert to cell coordinates',
  near(cells[0], 15.5) && near(cells[1], 7.75) && near(cells[2], 15.5)
  && near(M.pyroSourceRadiusCells({ radius: 0.1 }, 32), 3.2));

// -- window bridge (pure functions) -------------------------------------------
const slice = M.buildPyroSourceWindowSlice({ gpgpuPyroSources: '[1]', gpgpuPyroCooling: 0.5, other: 1 });
check('the window slice carries only gpgpuPyroSources',
  slice.gpgpuPyroSources === '[1]' && Object.keys(slice).length === 1);
const picked = M.pickPyroSourceWindowPatch({ gpgpuPyroSources: '[]', gpgpuPyroCooling: 2 });
check('an incoming patch is cut down to the slice key',
  picked.gpgpuPyroSources === '[]' && !('gpgpuPyroCooling' in picked));
check('a non-string patch value is dropped',
  Object.keys(M.pickPyroSourceWindowPatch({ gpgpuPyroSources: 42 })).length === 0);
check('message guards separate host and client traffic',
  M.isPyroSourceWindowHostMessage({ type: 'pyro-source-window-slice', sessionId: 's' }) === true
  && M.isPyroSourceWindowHostMessage({ type: 'pyro-source-window-patch', sessionId: 's' }) === false
  && M.isPyroSourceWindowClientMessage({ type: 'pyro-source-window-patch', sessionId: 's' }) === true
  && M.isPyroSourceWindowClientMessage({ type: 'pyro-source-window-slice', sessionId: 's' }) === false
  && M.isPyroSourceWindowClientMessage({ type: 'pyro-source-window-ready' }) === false);
const url = new URL(M.buildPyroSourceWindowUrl('http://localhost:5173/', 'sess-1'));
check('the window URL routes by appMode with the session',
  url.searchParams.get('appMode') === 'pyro-sources'
  && url.searchParams.get('pyroSourceBridgeSession') === 'sess-1');

// -- wiring --------------------------------------------------------------------
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
check('the key is registered in types and defaults',
  read('types/configGpgpu.ts').includes('gpgpuPyroSources: string;')
  && read('lib/appStateDefaultGpgpu.ts').includes("gpgpuPyroSources: '',"));
const shader = read('components/gpgpuShaderPyroGrid.ts');
check('the shader loops over the source arrays',
  shader.includes('uniform vec4 uSources[8];')
  && shader.includes('uniform int uSourceCount;')
  && shader.includes('if (i >= uSourceCount) break;')
  && !shader.includes('uSourceCenter')
  && !shader.includes('uEmitDensity'));
const passes = read('components/gpgpuPyroGridPasses.ts');
check('the passes supply the list, or the legacy single source',
  passes.includes('parsePyroSources(config.gpgpuPyroSources)')
  && passes.includes('mat.uniforms.uSourceCount.value = 1;')
  && passes.includes('sourceRates[0].set(PYRO_GRID_EMIT_DENSITY, config.gpgpuPyroTemperature, 1)'));
const assets = read('components/useGpgpuSimulationAssets.ts');
check('the material initialises the source arrays',
  assets.includes('uSources: {')
  && assets.includes('length: 8'));
check('the panel row and the window route are wired',
  read('components/controlPanelGlobalDisplayGpgpuForcesCore.tsx').includes('<PyroSourcesRow')
  && read('components/AppModeGate.tsx').includes('PYRO_SOURCE_WINDOW_MODE_VALUE')
  && read('components/PyroSourcesWindow.tsx').includes('pyro-source-window-patch'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
