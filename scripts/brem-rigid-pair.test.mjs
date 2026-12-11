// B-REM-7 rigid pair dedicated test — uRigidCellTex /
// uRigidBodyTex conditional give-backs (defect B
// remainder, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.brem-rigid-entry.ts');
const BUNDLE = join(here, '.brem-rigid-bundle.mjs');
writeFileSync(ENTRY, [
  `export { buildVelocityFragment, SIM_VEL_FRAG } from ${JSON.stringify(join(root, 'components', 'gpgpuShaderSimulationVelocity.ts'))};`,
  `export { velocityRigidCellSamplerReturned, velocityRigidBodySamplerReturned, VEL_FRAG_RIGID_CELL_DECL_RETURNED, VEL_FRAG_RIGID_BODY_DECL_RETURNED } from ${JSON.stringify(join(root, 'components', 'gpgpuShaderSimulationVelocityPreamble.ts'))};`,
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

const CELL_DECL = 'uniform sampler2D uRigidCellTex;';
const BODY_DECL = 'uniform sampler2D uRigidBodyTex;';

// ── stock ─────────────────────────────────────────────
{
  const frag = M.buildVelocityFragment('', undefined, undefined);
  ok('stock: both declarations stand', frag.includes(CELL_DECL) && frag.includes(BODY_DECL));
  ok('stock: rigid block reads both samplers', frag.includes('texture2D(uRigidCellTex') && frag.includes('texture2D(uRigidBodyTex'));
  ok('stock: census is 16', census(frag) === 16, `got ${census(frag)}`);
  ok('stock: identical to SIM_VEL_FRAG', frag === M.SIM_VEL_FRAG);
}

// ── both returned (rigid off, free off) ───────────────
{
  const frag = M.buildVelocityFragment('', undefined, { rigidCellSamplerReturned: true, rigidBodySamplerReturned: true });
  ok('both returned: both declarations dropped', !frag.includes(CELL_DECL) && !frag.includes(BODY_DECL)
    && frag.includes(M.VEL_FRAG_RIGID_CELL_DECL_RETURNED) && frag.includes(M.VEL_FRAG_RIGID_BODY_DECL_RETURNED));
  ok('both returned: no rigid sampler read remains', !frag.includes('texture2D(uRigidCellTex') && !frag.includes('texture2D(uRigidBodyTex'));
  ok('both returned: no rigidFree flag declared (free variant off)', !frag.includes('bool rigidFree'));
  ok('both returned: census is 14', census(frag) === 14, `got ${census(frag)}`);
}

// ── cell returned only, free variant stands ───────────
// The free key alone stands the tail chunk, which reads
// the body sampler: the body declaration must stand, the
// block is stubbed, and the stub keeps the rigidFree
// flag the tail chunk reads.
{
  const frag = M.buildVelocityFragment('', undefined, { rigidCellSamplerReturned: true, rigidFree: true });
  ok('free stands: cell declaration dropped', !frag.includes(CELL_DECL) && frag.includes(M.VEL_FRAG_RIGID_CELL_DECL_RETURNED));
  ok('free stands: body declaration stands', frag.includes(BODY_DECL));
  ok('free stands: block stubbed (no cell read)', !frag.includes('texture2D(uRigidCellTex'));
  ok('free stands: rigidFree flag still declared by the stub', frag.includes('bool rigidFree = uRigidEnabled && uRigidFreeEnabled'));
  ok('free stands: tail chunk reads the body sampler', frag.includes('texture2D(uRigidBodyTex'));
  ok('free stands: census is 15', census(frag) === 15, `got ${census(frag)}`);
}

// ── free variant without the give-back (stock branch) ─
{
  const frag = M.buildVelocityFragment('', undefined, { rigidFree: true });
  ok('free stock: branch carries the free guard', frag.includes('if (uRigidEnabled && !rigidFree)'));
  ok('free stock: both declarations stand', frag.includes(CELL_DECL) && frag.includes(BODY_DECL));
}

// ── stacked with the fluid pair + mesh SDF ────────────
{
  const frag = M.buildVelocityFragment('', undefined, { rigidCellSamplerReturned: true, rigidBodySamplerReturned: true, fluidSamplerReturned: true, flipBaseSamplerReturned: true, meshSdfSamplerReturned: true });
  ok('stacked all: census is 11', census(frag) === 11, `got ${census(frag)}`);
}

// ── predicates ────────────────────────────────────────
ok('predicate cell: unset is false', M.velocityRigidCellSamplerReturned({}) === false && M.velocityRigidCellSamplerReturned(undefined) === false);
ok('predicate cell: set is true', M.velocityRigidCellSamplerReturned({ rigidCellSamplerReturned: true }) === true);
ok('predicate body: unset is false', M.velocityRigidBodySamplerReturned({}) === false);
ok('predicate body: set is true', M.velocityRigidBodySamplerReturned({ rigidBodySamplerReturned: true }) === true);

// ── resolution pins (source) ──────────────────────────
{
  const assets = readFileSync(join(root, 'components', 'useGpgpuSimulationAssets.ts'), 'utf8');
  ok('resolution: cell is !gpgpuRigidEnabled', assets.includes('rigidCellSamplerReturned: !config.gpgpuRigidEnabled'));
  ok('resolution: body additionally requires the free key off', assets.includes('rigidBodySamplerReturned: !config.gpgpuRigidEnabled && !config.gpgpuRigidFreeEnabled'));
  ok('variant key carries both rigid bits', assets.includes('${opts.rigidCellSamplerReturned ? 1 : 0}${opts.rigidBodySamplerReturned ? 1 : 0}'));
  const vel = readFileSync(join(root, 'components', 'gpgpuShaderSimulationVelocity.ts'), 'utf8');
  ok('hasVariant carries both rigid bits', vel.includes('|| !!effectiveOptions?.rigidCellSamplerReturned || !!effectiveOptions?.rigidBodySamplerReturned'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
