// B-REM-2 dedicated test (2026-12-02): the mesh SDF sampler
// give-back. While no mesh SDF collider is requested, the
// velocity fragment returns the resident sampler3D
// declaration (helpers' queries stubbed to their absent
// values), freeing one texture unit: every three-addition
// combination that does not itself request the mesh SDF
// now measures 16. Four additions still measure 17 (the
// recorded boundary). Stock strings are byte-identical.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'brem2-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { buildVelocityFragment, SIM_VEL_FRAG } from './components/gpgpuShaderSimulationVelocity.ts';
      export { buildVelocityPreamble, VEL_FRAG_PREAMBLE, velocityMeshSdfSamplerReturned } from './components/gpgpuShaderSimulationVelocityPreamble.ts';
      export { buildVelocityHelpers, VEL_FRAG_HELPERS, VEL_FRAG_MESH_SDF_FNS, VEL_FRAG_MESH_SDF_FNS_STUB } from './components/gpgpuShaderSimulationVelocityHelpers.ts';
      export { velocityVariantOptions } from './components/useGpgpuSimulationAssets.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const count = (frag) => (frag.match(/uniform\s+sampler(?:2D|3D)\s+\w+\s*;/g) || []).length;
const frag = (opts) => M.buildVelocityFragment('', undefined, opts);
const R = { meshSdfSamplerReturned: true };

// -- stock integrity -----------------------------------------------------------
check('stock fragment is the prebuilt constant', frag({}) === M.SIM_VEL_FRAG);
check('stock preamble unchanged', M.buildVelocityPreamble() === M.VEL_FRAG_PREAMBLE);
check('stock helpers unchanged', M.buildVelocityHelpers() === M.VEL_FRAG_HELPERS);
check('stock preamble declares the mesh SDF sampler',
  M.VEL_FRAG_PREAMBLE.includes('uniform sampler3D uMeshSdfTex;'));
check('extracted FNS block is inside the stock helpers',
  M.VEL_FRAG_HELPERS.includes(M.VEL_FRAG_MESH_SDF_FNS));

// -- the returned variant --------------------------------------------------------
const preambleR = M.buildVelocityPreamble(R);
check('returned preamble drops the declaration',
  !preambleR.includes('uniform sampler3D uMeshSdfTex;'));
check('returned preamble carries the note',
  preambleR.includes('(uMeshSdfTex returned'));
check('returned preamble is 15 units', count(preambleR) === 15,
  `got ${count(preambleR)}`);
const helpersR = M.buildVelocityHelpers(R);
check('returned helpers are exactly the block swap',
  helpersR === M.VEL_FRAG_HELPERS.replace(M.VEL_FRAG_MESH_SDF_FNS, M.VEL_FRAG_MESH_SDF_FNS_STUB));
check('returned helpers never sample the mesh SDF texture',
  !helpersR.includes('texture2D(uMeshSdfTex'));
check('returned helpers keep the four query signatures',
  ['float meshSdfDistance(vec3 p)', 'vec3 meshSdfNormal(vec3 p)',
   'float meshSdfBodyDistance(int i, vec3 p)', 'vec3 meshSdfBodyNormal(int i, vec3 p)']
    .every((s) => helpersR.includes(s)));
check('predicate reads the option',
  M.velocityMeshSdfSamplerReturned(R) === true && M.velocityMeshSdfSamplerReturned({}) === false
  && M.velocityMeshSdfSamplerReturned() === false);

// -- census arithmetic under the give-back ---------------------------------------
check('bare returned fragment is 15', count(frag(R)) === 15, `got ${count(frag(R))}`);
check('triple flow+live+column closes at 16',
  count(frag({ flowForce: true, particleRulesLive: true, fieldInstances: true, ...R })) === 16,
  `got ${count(frag({ flowForce: true, particleRulesLive: true, fieldInstances: true, ...R }))}`);
check('triple spawnKin+crowdBehavior+ocean closes at 16',
  count(frag({ spawnKin: true, crowdBehavior: true, ocean: true, ...R })) === 16,
  `got ${count(frag({ spawnKin: true, crowdBehavior: true, ocean: true, ...R }))}`);
check('fx + two additions closes at 16',
  count(frag({ ruleVelEffects: true, particleRulesLive: true, ocean: true, ...R })) === 16,
  `got ${count(frag({ ruleVelEffects: true, particleRulesLive: true, ocean: true, ...R }))}`);
check('merged pair stays within budget',
  count(frag({ particleRulesLive: true, fieldInstances: true, mergedSupply: true, ...R })) <= 16,
  `got ${count(frag({ particleRulesLive: true, fieldInstances: true, mergedSupply: true, ...R }))}`);
check('four additions still exceed (recorded boundary)',
  count(frag({ flowForce: true, particleRulesLive: true, fieldInstances: true, spawnKin: true, ...R })) === 17,
  `got ${count(frag({ flowForce: true, particleRulesLive: true, fieldInstances: true, spawnKin: true, ...R }))}`);
check('the same triple without the give-back still measures 17',
  count(frag({ flowForce: true, particleRulesLive: true, fieldInstances: true })) === 17);

// -- resolution -------------------------------------------------------------------
const cfg = (over) => ({ ...M.DEFAULT_CONFIG, ...over });
check('default config returns the sampler',
  M.velocityVariantOptions(cfg({})).meshSdfSamplerReturned === true);
check('enabled key without a source still returns it',
  M.velocityVariantOptions(cfg({ gpgpuMeshSdfEnabled: true })).meshSdfSamplerReturned === true);
check('requested collider keeps the sampler',
  M.velocityVariantOptions(cfg({ gpgpuMeshSdfEnabled: true, gpgpuMorphObjSource: 'v 0 0 0' })).meshSdfSamplerReturned === false);
check('source without the enable key returns it',
  M.velocityVariantOptions(cfg({ gpgpuMorphObjSource: 'v 0 0 0' })).meshSdfSamplerReturned === true);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
