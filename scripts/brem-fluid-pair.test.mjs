// B-REM fluid pair dedicated test — uFluidTex / uFlipBaseTex
// conditional give-backs (defect B remainder, 2026-12-03).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.brem-fluid-entry.ts');
const BUNDLE = join(here, '.brem-fluid-bundle.mjs');
writeFileSync(ENTRY, [
  `export { buildVelocityFragment, SIM_VEL_FRAG } from ${JSON.stringify(join(root, 'components', 'gpgpuShaderSimulationVelocity.ts'))};`,
  `export { velocityFluidSamplerReturned, velocityFlipBaseSamplerReturned, VEL_FRAG_FLUID_DECL_RETURNED, VEL_FRAG_FLIP_BASE_DECL_RETURNED } from ${JSON.stringify(join(root, 'components', 'gpgpuShaderSimulationVelocityPreamble.ts'))};`,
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

const FLUID_DECL = 'uniform sampler2D uFluidTex;';
const BASE_DECL = 'uniform sampler2D uFlipBaseTex;';

// ── stock ─────────────────────────────────────────────────────
{
  const frag = M.buildVelocityFragment('', undefined, undefined);
  ok('stock: both declarations stand', frag.includes(FLUID_DECL) && frag.includes(BASE_DECL));
  ok('stock: fluid block reads both samplers', frag.includes('texture2D(uFluidTex') && frag.includes('texture2D(uFlipBaseTex'));
  ok('stock: census is 16', census(frag) === 16, `got ${census(frag)}`);
  ok('stock: identical to SIM_VEL_FRAG', frag === M.SIM_VEL_FRAG);
}

// ── fluid returned only ───────────────────────────────────────
{
  const frag = M.buildVelocityFragment('', undefined, { fluidSamplerReturned: true });
  ok('fluid returned: uFluidTex declaration dropped', !frag.includes(FLUID_DECL) && frag.includes(M.VEL_FRAG_FLUID_DECL_RETURNED));
  ok('fluid returned: no uFluidTex read remains', !frag.includes('texture2D(uFluidTex'));
  ok('fluid returned: tail block stubbed (no uFlipBaseTex read either)', !frag.includes('texture2D(uFlipBaseTex'));
  ok('fluid returned: uFlipBaseTex declaration still stands', frag.includes(BASE_DECL));
  ok('fluid returned: census is 15', census(frag) === 15, `got ${census(frag)}`);
}

// ── both returned ─────────────────────────────────────────────
{
  const frag = M.buildVelocityFragment('', undefined, { fluidSamplerReturned: true, flipBaseSamplerReturned: true });
  ok('both returned: both declarations dropped', !frag.includes(FLUID_DECL) && !frag.includes(BASE_DECL)
    && frag.includes(M.VEL_FRAG_FLUID_DECL_RETURNED) && frag.includes(M.VEL_FRAG_FLIP_BASE_DECL_RETURNED));
  ok('both returned: census is 14', census(frag) === 14, `got ${census(frag)}`);
}

// ── all give-backs together (mesh SDF + fluid pair) ──────────
{
  const frag = M.buildVelocityFragment('', undefined, { meshSdfSamplerReturned: true, fluidSamplerReturned: true, flipBaseSamplerReturned: true });
  ok('all returned: census is 13', census(frag) === 13, `got ${census(frag)}`);
}

// ── flip3d couple stands: base declaration must stand ────────
{
  const frag = M.buildVelocityFragment('', undefined, { flip3dCouple: true, fluidSamplerReturned: true });
  ok('flip3d couple: uFlipBaseTex declaration stands for the atlas reads', frag.includes(BASE_DECL));
  ok('flip3d couple: atlas reads present', frag.includes('flip3dSample(uFlipBaseTex'));
}

// ── predicates ────────────────────────────────────────────────
ok('predicate fluid: unset is false', M.velocityFluidSamplerReturned({}) === false && M.velocityFluidSamplerReturned(undefined) === false);
ok('predicate fluid: set is true', M.velocityFluidSamplerReturned({ fluidSamplerReturned: true }) === true);
ok('predicate flipBase: unset is false', M.velocityFlipBaseSamplerReturned({}) === false);
ok('predicate flipBase: set is true', M.velocityFlipBaseSamplerReturned({ flipBaseSamplerReturned: true }) === true);

// ── resolution pins (source) ──────────────────────────────────
{
  const src = readFileSync(join(root, 'components', 'useGpgpuSimulationAssets.ts'), 'utf8');
  ok('resolution: fluid from the key', src.includes('fluidSamplerReturned: !config.gpgpuFluidEnabled,'));
  ok('resolution: flipBase from key + flip3dActive', src.includes('flipBaseSamplerReturned: !config.gpgpuFluidEnabled && !flip3dActive(config),'));
  ok('resolution: variant key carries both bits', src.includes('${opts.fluidSamplerReturned ? 1 : 0}${opts.flipBaseSamplerReturned ? 1 : 0}'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
