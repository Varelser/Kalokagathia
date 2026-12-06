// Dedicated tests for SPECIES-PLACEMENT-WIRE (unit C2):
// (B) the species resolvers delegate to the authored species
// set while it parses, and agree with the legacy fixed keys
// when the set is built from them; (C) the 'placement'
// emission source kind and its cloud builder.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
async function loadStdin(contents) {
  const out = await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const MA = await loadStdin(`
  export { resolveSpeciesGeomMode, resolveSpeciesObjSource } from './components/useGpgpuMeshAssets.ts';
`);
const SG = await loadFile('lib/gpgpuSpeciesGrammar.ts');
const ES = await loadFile('lib/gpgpuEmissionSource.ts');

const { resolveSpeciesGeomMode, resolveSpeciesObjSource } = MA;
const { speciesSetFromConfig } = SG;
const { resolveEmissionSourceKind, emissionCloudActive, buildPlacementEmissionCloud } = ES;

const DOC_A = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3';
const DOC_B = 'v 0 0 0\nv 2 0 0\nv 0 2 0\nf 1 2 3';

const legacyCfg = {
  gpgpuGeomMode: 'cube',
  gpgpuMorphObjSource: DOC_A,
  gpgpuGeomSpecies2Mode: 'follow',
  gpgpuGeomSpecies3Mode: 'torus',
  gpgpuGeomSpecies4Mode: 'obj',
  gpgpuGeomSpecies2ObjSource: '',
  gpgpuGeomSpecies3ObjSource: '',
  gpgpuGeomSpecies4ObjSource: DOC_B,
  gpgpuSpeciesSet: '',
};

// --- (B) legacy behavior with no authored set ---
check('legacy zone0 = base mode', resolveSpeciesGeomMode(legacyCfg, 0) === 'cube');
check('legacy zone1 follow -> base', resolveSpeciesGeomMode(legacyCfg, 1) === 'cube');
check('legacy zone2 own mode', resolveSpeciesGeomMode(legacyCfg, 2) === 'torus');
check('legacy zone3 own mode', resolveSpeciesGeomMode(legacyCfg, 3) === 'obj');
check('legacy zone4 = base fallback', resolveSpeciesGeomMode(legacyCfg, 4) === 'cube');
check('legacy zone1 obj falls back to base source', resolveSpeciesObjSource(legacyCfg, 1) === DOC_A);
check('legacy zone3 obj = own source', resolveSpeciesObjSource(legacyCfg, 3) === DOC_B);

// --- (B) a set built from the keys agrees everywhere ---
const fromKeys = speciesSetFromConfig(legacyCfg);
const keyedCfg = {
  ...legacyCfg,
  gpgpuSpeciesSet: JSON.stringify({ baseMode: fromKeys.baseMode, baseObjSource: fromKeys.baseObjSource, species: fromKeys.entries }),
};
let agree = true;
for (let z = 0; z <= 5; z++) {
  if (resolveSpeciesGeomMode(keyedCfg, z) !== resolveSpeciesGeomMode(legacyCfg, z)) agree = false;
  if (resolveSpeciesObjSource(keyedCfg, z) !== resolveSpeciesObjSource(legacyCfg, z)) agree = false;
}
check('set built from keys agrees with legacy, zones 0..5', agree);

// --- (B) the authored set generalises past the fixed keys ---
const wideSet = JSON.stringify({
  baseMode: 'point',
  baseObjSource: DOC_A,
  species: [
    { mode: 'follow', objSource: '' },
    { mode: 'cone', objSource: '' },
    { mode: 'obj', objSource: DOC_B },
    { mode: 'icosa', objSource: '' },
    { mode: 'torus', objSource: '' },
  ],
});
const wideCfg = { ...legacyCfg, gpgpuGeomMode: 'cube', gpgpuSpeciesSet: wideSet };
check('authored base wins over config base', resolveSpeciesGeomMode(wideCfg, 0) === 'point');
check('authored zone4 resolves per entry', resolveSpeciesGeomMode(wideCfg, 4) === 'icosa');
check('authored zone5 resolves per entry (past legacy range)', resolveSpeciesGeomMode(wideCfg, 5) === 'torus');
check('authored zone9 = authored base fallback', resolveSpeciesGeomMode(wideCfg, 9) === 'point');
check('authored zone3 obj source per entry', resolveSpeciesObjSource(wideCfg, 3) === DOC_B);
check('authored zone2 obj falls back to authored base source', resolveSpeciesObjSource({ ...wideCfg, gpgpuSpeciesSet: JSON.stringify({ baseMode: 'obj', baseObjSource: DOC_A, species: [{ mode: 'obj', objSource: '  ' }] }) }, 1) === DOC_A);

// --- (B) an unparseable set keeps the legacy behavior ---
const garbageCfg = { ...legacyCfg, gpgpuSpeciesSet: 'not json' };
check('garbage set -> legacy mode', resolveSpeciesGeomMode(garbageCfg, 2) === 'torus');
check('garbage set -> legacy source', resolveSpeciesObjSource(garbageCfg, 3) === DOC_B);

// --- (C) placement kind + cloud builder ---
check('kind placement resolves', resolveEmissionSourceKind({ gpgpuEmitSource: 'placement' }) === 'placement');
check('cloud active for placement', emissionCloudActive({ gpgpuEmitSource: 'placement' }) === true);
check('kind legacy unchanged', resolveEmissionSourceKind({ gpgpuEmitSource: 'morph' }) === 'morph' && resolveEmissionSourceKind({ gpgpuEmitSource: 'bogus' }) === 'shape');

const pBase = { gpgpuSeed: 3 };
const pEmpty = buildPlacementEmissionCloud({ ...pBase, gpgpuPlacement: '' }, 64);
check('placement empty -> null + reason', pEmpty.cloud === null && typeof pEmpty.reason === 'string' && pEmpty.reason.includes('empty'));
const pGarbage = buildPlacementEmissionCloud({ ...pBase, gpgpuPlacement: '{bad' }, 64);
check('placement garbage -> null + parse reason', pGarbage.cloud === null && typeof pGarbage.reason === 'string' && pGarbage.reason.includes('parsed'));

const ringSpec = JSON.stringify({ kind: 'ring', radius: 2, y: 0.5, phase: 0, arc: 1 });
const ring = buildPlacementEmissionCloud({ ...pBase, gpgpuPlacement: ringSpec }, 64);
check('ring -> cloud built', ring.cloud instanceof Float32Array && ring.cloud.length === 64 * 4);
let ringOk = true;
for (let i = 0; i < 64; i++) {
  const x = ring.cloud[i * 4]; const y = ring.cloud[i * 4 + 1]; const z = ring.cloud[i * 4 + 2]; const a = ring.cloud[i * 4 + 3];
  if (Math.abs(x * x + z * z - 4) > 1e-4 || y !== 0.5 || a !== 1) ringOk = false;
}
check('ring points lie on the authored circle', ringOk);
const ring2 = buildPlacementEmissionCloud({ ...pBase, gpgpuPlacement: ringSpec }, 64);
let ringSame = true;
for (let i = 0; i < ring.cloud.length; i++) if (ring.cloud[i] !== ring2.cloud[i]) ringSame = false;
check('ring resolution is deterministic', ringSame);

const gridDerived = buildPlacementEmissionCloud({ ...pBase, gpgpuPlacement: JSON.stringify({ kind: 'grid', spacing: 0.5, nx: 0, ny: 0, nz: 0 }) }, 64);
check('grid with derived dims -> cloud built at pool count', gridDerived.cloud !== null && gridDerived.cloud.length === 64 * 4);
const gridMismatch = buildPlacementEmissionCloud({ ...pBase, gpgpuPlacement: JSON.stringify({ kind: 'grid', spacing: 0.5, nx: 2, ny: 2, nz: 2 }) }, 64);
check('fully-authored grid mismatch -> null + count reason', gridMismatch.cloud === null && typeof gridMismatch.reason === 'string' && gridMismatch.reason.includes('8') && gridMismatch.reason.includes('64'));
const gridExact = buildPlacementEmissionCloud({ ...pBase, gpgpuPlacement: JSON.stringify({ kind: 'grid', spacing: 0.5, nx: 4, ny: 4, nz: 4 }) }, 64);
check('fully-authored grid at pool count -> cloud built', gridExact.cloud !== null && gridExact.cloud.length === 64 * 4);
const pathNoSvg = buildPlacementEmissionCloud({ ...pBase, gpgpuPlacement: JSON.stringify({ kind: 'path', svg: '' }) }, 64);
check('path without svg -> null + parse reason', pathNoSvg.cloud === null && typeof pathNoSvg.reason === 'string' && pathNoSvg.reason.includes('parsed'));

console.log(`\nspecies-placement-wire: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
