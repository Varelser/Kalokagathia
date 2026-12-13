// FIX-R2-G3-MESHSDF dedicated test: the predicates behave for
// single / multi-only / off configurations, the assets
// resolution combines them, and the rebuild effect depends on
// every mesh SDF switching key.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync, readFileSync } from 'node:fs';

const ROOT = process.cwd();
const esbuild = createRequire(join(ROOT, 'package.json'))('esbuild');
let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

const entry = join(tmpdir(), 'r2-meshsdf-entry.ts');
writeFileSync(entry, `export { isMeshSdfRequested, isMeshSdfMultiRequested } from ${JSON.stringify(join(ROOT, 'lib/meshSdfCollider.ts'))};\n`);
const outfile = join(tmpdir(), 'r2-meshsdf-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const M = await import(outfile);

const base = { gpgpuMeshSdfEnabled: true, gpgpuMorphObjSource: '', gpgpuMeshSdfMultiEnabled: false, gpgpuMeshSdfBody2ObjSource: '', gpgpuMeshSdfBody3ObjSource: '', gpgpuMeshSdfBody4ObjSource: '' };
const returned = (c) => !(M.isMeshSdfRequested(c) || M.isMeshSdfMultiRequested(c));
check('nothing requested: sampler returned', returned(base) === true);
check('single body: sampler stands', returned({ ...base, gpgpuMorphObjSource: 'v 0 0 0' }) === false);
check('multi-only (body 2): sampler stands', returned({ ...base, gpgpuMeshSdfMultiEnabled: true, gpgpuMeshSdfBody2ObjSource: 'v 0 0 0' }) === false);
check('multi-only (body 4): sampler stands', returned({ ...base, gpgpuMeshSdfMultiEnabled: true, gpgpuMeshSdfBody4ObjSource: 'v 0 0 0' }) === false);
check('multi key off with body 2 set: returned', returned({ ...base, gpgpuMeshSdfBody2ObjSource: 'v 0 0 0' }) === true);
check('parent key off: returned even with sources', returned({ ...base, gpgpuMeshSdfEnabled: false, gpgpuMorphObjSource: 'v 0 0 0', gpgpuMeshSdfMultiEnabled: true, gpgpuMeshSdfBody2ObjSource: 'v 0 0 0' }) === true);

const assets = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
check('assets resolution combines both predicates', assets.includes('meshSdfSamplerReturned: !(isMeshSdfRequested(config) || isMeshSdfMultiRequested(config))'));
const depTail = assets.slice(assets.indexOf('config.glslSharedSnippets,'), assets.indexOf('gl, velSimMat]);'));
for (const key of ['gpgpuMeshSdfEnabled', 'gpgpuMorphObjSource', 'gpgpuMeshSdfMultiEnabled', 'gpgpuMeshSdfBody2ObjSource', 'gpgpuMeshSdfBody3ObjSource', 'gpgpuMeshSdfBody4ObjSource']) {
  check(`rebuild effect depends on ${key}`, depTail.includes(`config.${key}`));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
