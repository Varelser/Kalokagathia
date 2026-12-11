// B-REM-6 pyro pair dedicated test — uPyroGridVelTex /
// uPyroGridBaseTex conditional give-back (defect B
// remainder, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.brem-pyro-entry.ts');
const BUNDLE = join(here, '.brem-pyro-bundle.mjs');
writeFileSync(ENTRY, [
  `export { buildVelocityFragment, SIM_VEL_FRAG } from ${JSON.stringify(join(root, 'components', 'gpgpuShaderSimulationVelocity.ts'))};`,
  `export { velocityPyroGridSamplerReturned, VEL_FRAG_PYRO_DECL_STOCK, VEL_FRAG_PYRO_DECL_RETURNED } from ${JSON.stringify(join(root, 'components', 'gpgpuShaderSimulationVelocityPreamble.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}
const census = (frag) => (frag.match(/uniform sampler(2D|3D)/g) || []).length;

const VEL_DECL = 'uniform sampler2D uPyroGridVelTex;';
const BASE_DECL = 'uniform sampler2D uPyroGridBaseTex;';

// ── stock ─────────────────────────────────────────────
{
  const frag = M.buildVelocityFragment('', undefined, undefined);
  ok('stock: both declarations stand', frag.includes(VEL_DECL) && frag.includes(BASE_DECL));
  ok('stock: couple block reads both samplers', frag.includes('pyroSample(uPyroGridVelTex') && frag.includes('pyroSample(uPyroGridBaseTex'));
  ok('stock: census is 16', census(frag) === 16, `got ${census(frag)}`);
  ok('stock: identical to SIM_VEL_FRAG', frag === M.SIM_VEL_FRAG);
}

// ── pyro returned ─────────────────────────────────────
{
  const frag = M.buildVelocityFragment('', undefined, { pyroGridSamplerReturned: true });
  ok('returned: both declarations dropped', !frag.includes(VEL_DECL) && !frag.includes(BASE_DECL) && frag.includes(M.VEL_FRAG_PYRO_DECL_RETURNED));
  ok('returned: couple block stubbed', !frag.includes('pyroSample(uPyroGridVelTex') && !frag.includes('if (uPyroGridCouple)'));
  ok('returned: pyroSample definition itself stays (shared chunk)', frag.includes('pyroSample('));
  ok('returned: census is 14', census(frag) === 14, `got ${census(frag)}`);
}

// ── stacked with the fluid pair + mesh SDF ────────────
{
  const frag = M.buildVelocityFragment('', undefined, { pyroGridSamplerReturned: true, fluidSamplerReturned: true, flipBaseSamplerReturned: true });
  ok('stacked fluid+pyro: census is 12', census(frag) === 12, `got ${census(frag)}`);
  const frag2 = M.buildVelocityFragment('', undefined, { pyroGridSamplerReturned: true, fluidSamplerReturned: true, flipBaseSamplerReturned: true, meshSdfSamplerReturned: true });
  ok('stacked all: census is 11', census(frag2) === 11, `got ${census(frag2)}`);
}

// ── predicate ─────────────────────────────────────────
ok('predicate: unset is false', M.velocityPyroGridSamplerReturned({}) === false && M.velocityPyroGridSamplerReturned(undefined) === false);
ok('predicate: set is true', M.velocityPyroGridSamplerReturned({ pyroGridSamplerReturned: true }) === true);
ok('decl stock constant is the two declaration lines', M.VEL_FRAG_PYRO_DECL_STOCK === '  uniform sampler2D uPyroGridVelTex;\n  uniform sampler2D uPyroGridBaseTex;');

// ── resolution pins (source) ──────────────────────────
{
  const assets = readFileSync(join(root, 'components', 'useGpgpuSimulationAssets.ts'), 'utf8');
  ok('resolution: requested grain (enabled && blend > 0)', assets.includes('pyroGridSamplerReturned: !(config.gpgpuPyroGridEnabled && config.gpgpuPyroGridBlend > 0)'));
  ok('variant key carries the pyro bit', assets.includes('${opts.pyroGridSamplerReturned ? 1 : 0}'));
  const vel = readFileSync(join(root, 'components', 'gpgpuShaderSimulationVelocity.ts'), 'utf8');
  ok('hasVariant carries the pyro bit', vel.includes('|| !!effectiveOptions?.pyroGridSamplerReturned'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
