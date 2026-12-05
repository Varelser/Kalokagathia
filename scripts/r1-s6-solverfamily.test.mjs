// FIX-R1-S6-SOLVERFAMILY dedicated test — profile
// validation gaps (REVIEW S6 #9, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-s6-solverfamily-entry.ts');
const BUNDLE = join(here, '.r1-s6-solverfamily-bundle.mjs');
writeFileSync(ENTRY, [
  `export { validateSolverProfile, solverProfile } from ${JSON.stringify(join(root, 'lib', 'solverFamilyRegistry.ts'))};`,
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
const profile = (entries) => ({ name: 't', entries });

// ── duplicates ────────────────────────────────────────
{
  const v = M.validateSolverProfile(profile([{ familyId: 'vellum-mesh' }, { familyId: 'vellum-mesh' }]));
  ok('dup: unscoped repeat is a problem', v.ok === false && v.problems.some((p) => p.includes('without a group scope')));
}
{
  const v = M.validateSolverProfile(profile([{ familyId: 'vellum-mesh', groupId: 'g1' }, { familyId: 'vellum-mesh', groupId: 'g1' }]));
  ok('dup: same-group repeat is a problem', v.ok === false && v.problems.some((p) => p.includes('same group scope')), JSON.stringify(v.problems));
}
{
  const v = M.validateSolverProfile(profile([{ familyId: 'vellum-mesh', groupId: 'g1' }, { familyId: 'vellum-mesh', groupId: 'g2' }]));
  ok('dup: different groups are legitimate', v.ok === true, JSON.stringify(v.problems));
}

// ── overlaps ──────────────────────────────────────────
{
  const v = M.validateSolverProfile(M.solverProfile('unified-cloth-tet'));
  ok('overlap: built-in profile stays ok with the volume overlap surfaced',
    v.ok === true && v.overlaps.some((o) => o.includes('volume')));
}
{
  const v = M.validateSolverProfile(profile([{ familyId: 'vellum-mesh' }, { familyId: 'vellum-tet', groupId: 'g1' }]));
  ok('overlap: wildcard vs group claim collides', v.overlaps.some((o) => o.includes('volume') && o.includes('g1')), JSON.stringify(v.overlaps));
  ok('overlap: cross-scope overlap is a warning, not a problem', v.ok === true);
}
{
  const v = M.validateSolverProfile(profile([{ familyId: 'vellum-tet', groupId: 'g1' }, { familyId: 'vellum-mesh' }]));
  ok('overlap: group first, wildcard second also collides', v.overlaps.some((o) => o.includes('volume') && o.includes('g1')), JSON.stringify(v.overlaps));
}
{
  const v = M.validateSolverProfile(profile([{ familyId: 'vellum-mesh', groupId: 'g1' }, { familyId: 'vellum-tet', groupId: 'g2' }]));
  ok('overlap: different groups do not collide', v.overlaps.length === 0, JSON.stringify(v.overlaps));
}
{
  const v = M.validateSolverProfile(profile([{ familyId: 'vellum-mesh' }, { familyId: 'vellum-mesh', groupId: 'g1' }]));
  ok('overlap: same family across scopes is not an overlap', v.overlaps.length === 0 && v.ok === true, JSON.stringify(v.overlaps));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
