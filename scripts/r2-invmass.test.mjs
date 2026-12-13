// FIX-R2-S2-INVMASS dedicated test: the goals pass supply takes
// its invMassTex from the gated pass supplies only, the mesh pass
// supply is declared before the goals one, and the selection
// semantics exclude a family the profile disallows.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

const src = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');

check('raw ref chain is gone from the goals supply', !src.includes('vellumTetRef.current?.invMassTex ?? vellumMeshRef.current?.invMassTex'));
check('goals supply selects via the gated pass supplies', src.includes('invMassTex: vellumTetPassSupply?.invMassTex ?? vellumMeshPassSupply?.invMassTex ?? xpbdGoalsRef.current.invMassTex'));
const iMesh = src.indexOf('const vellumMeshPassSupply =');
const iGoals = src.indexOf('const xpbdGoalsPassSupply =');
const iTet = src.indexOf('const vellumTetPassSupply =');
check('declaration order: tet, mesh, goals', iTet > -1 && iTet < iMesh && iMesh < iGoals);
check('tet supply still gated', src.includes("vellumTetRef.current && familyAllowed('vellum-tet')"));
check('mesh supply still gated', src.includes("vellumMeshRef.current && familyAllowed('vellum-mesh')"));
check('goals supply still gated', src.includes("xpbdGoalsRef.current && familyAllowed('xpbd-goals')"));

// Semantics of the new selection, replicated over fake supplies:
// a disallowed family contributes null and is never selected.
const select = (tet, mesh, goals) => tet?.invMassTex ?? mesh?.invMassTex ?? goals.invMassTex;
const T = { invMassTex: 'tet' }, M = { invMassTex: 'mesh' }, G = { invMassTex: 'goals' };
check('all allowed: tet wins (legacy priority)', select(T, M, G) === 'tet');
check('tet disallowed: mesh wins', select(null, M, G) === 'mesh');
check('tet and mesh disallowed: goals own texture', select(null, null, G) === 'goals');
check('mesh disallowed, tet allowed: tet wins', select(T, null, G) === 'tet');

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
