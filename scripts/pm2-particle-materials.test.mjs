// pm2-particle-materials.test.mjs — PM-2 dedicated tests.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync, unlinkSync } from 'node:fs';

const root = process.cwd();
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
const entry = join(root, 'scripts', '.pm2-entry.ts');
writeFileSync(entry, [
  `export { parseParticleMaterials, parseParticleMaterialsScene, serializeParticleMaterials, serializeParticleMaterialsScene, resolveSceneParticleMaterial, resolveGroupParticleMaterial } from ${JSON.stringify(join(root, 'lib/gpgpuParticleMaterials.ts'))};`,
  `export { parseGpgpuGroups, serializeGpgpuGroups } from ${JSON.stringify(join(root, 'lib/gpgpuGroups.ts'))};`,
  `export { normalizeConfig } from ${JSON.stringify(join(root, 'lib/appStateConfigNormalization.ts'))};`,
  `export { buildLoader } from ${JSON.stringify(join(root, 'lib/keyRegistry/loader.ts'))};`,
  `export { KEY_REGISTRY } from ${JSON.stringify(join(root, 'lib/keyRegistry/index.ts'))};`,
  `export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib/appStateConfigDefaults.ts'))};`,
].join('\n'));
const out = join(root, 'scripts', '.pm2-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);
unlinkSync(entry);
unlinkSync(out);

let failures = 0;
const check = (name, cond) => {
  if (cond) console.log(`ok - ${name}`);
  else { failures += 1; console.log(`FAIL - ${name}`); }
};

const DEFS = [{ id: 'mat-a', name: 'A', channels: { gpgpuPbrMetallic: 0.9, gpgpuGeomOpacity: 0.5 } }];

// --- group assignment rides the group definition
{
  const json = JSON.stringify([{ id: 'g1', name: 'G1', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.1, high: 0.9, invert: false } }, materialId: 'mat-a' }]);
  const defs = M.parseGpgpuGroups(json);
  check('a group definition keeps its materialId', defs.length === 1 && defs[0].materialId === 'mat-a');
  const back = M.parseGpgpuGroups(M.serializeGpgpuGroups(defs));
  check('materialId survives the group round-trip', back[0].materialId === 'mat-a');
  const bad = M.parseGpgpuGroups(JSON.stringify([{ id: 'g2', name: 'G2', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.1, high: 0.9, invert: false } }, materialId: 'bad id!' }]));
  check('a malformed materialId is dropped at parse', bad.length === 1 && bad[0].materialId === undefined);
}

// --- the scene payload form
{
  const arrayForm = M.serializeParticleMaterials(DEFS);
  const sceneForm = M.serializeParticleMaterialsScene(DEFS, 'mat-a');
  check('no scene selection keeps the PM-1 array form byte-identically',
    M.serializeParticleMaterialsScene(DEFS, null) === arrayForm);
  const parsed = M.parseParticleMaterialsScene(sceneForm);
  check('the scene form parses back with its selection', parsed.sceneMaterialId === 'mat-a' && parsed.defs.length === 1);
  const parsedArray = M.parseParticleMaterialsScene(arrayForm);
  check('the array form parses with no scene selection', parsedArray.sceneMaterialId === null && parsedArray.defs.length === 1);
  const roundTrip = M.serializeParticleMaterialsScene(parsed.defs, parsed.sceneMaterialId);
  check('the scene form round-trips byte-stably', roundTrip === sceneForm);
}

// --- resolution: scene-wide and per-group
{
  const base = M.DEFAULT_CONFIG;
  check('no payload returns the config itself', M.resolveSceneParticleMaterial(base) === base);
  const withScene = { ...base, gpgpuParticleMaterials: M.serializeParticleMaterialsScene(DEFS, 'mat-a') };
  const resolved = M.resolveSceneParticleMaterial(withScene);
  check('the scene selection layers its channels', resolved.gpgpuPbrMetallic === 0.9 && resolved.gpgpuGeomOpacity === 0.5);
  const unknown = { ...base, gpgpuParticleMaterials: M.serializeParticleMaterialsScene(DEFS, 'nope') };
  check('an unknown scene id returns the config itself', M.resolveSceneParticleMaterial(unknown) === unknown);
  const { defs } = M.parseParticleMaterials(M.serializeParticleMaterials(DEFS));
  check('the group resolution applies the assigned material',
    M.resolveGroupParticleMaterial(base, defs, { materialId: 'mat-a' }).gpgpuPbrMetallic === 0.9);
  check('the group resolution is a no-op without an assignment',
    M.resolveGroupParticleMaterial(base, defs, {}) === base && M.resolveGroupParticleMaterial(base, defs, null) === base);
}

// --- the wiring: normalizeConfig and the registry loader agree
{
  const candidate = { gpgpuParticleMaterials: M.serializeParticleMaterialsScene(DEFS, 'mat-a') };
  const viaNormalize = M.normalizeConfig(JSON.parse(JSON.stringify(candidate)));
  check('normalizeConfig applies the scene material', viaNormalize.gpgpuPbrMetallic === 0.9 && viaNormalize.gpgpuGeomOpacity === 0.5);
  const plain = M.normalizeConfig({});
  check('normalizeConfig without a payload is the default resolution',
    plain.gpgpuParticleMaterials === '' && plain.gpgpuPbrMetallic === M.DEFAULT_CONFIG.gpgpuPbrMetallic);
  const loader = M.buildLoader(M.KEY_REGISTRY);
  const viaLoader = loader.load(JSON.parse(JSON.stringify(candidate)));
  check('the registry loader mirrors the scene step',
    viaLoader.gpgpuPbrMetallic === 0.9 && viaLoader.gpgpuGeomOpacity === 0.5);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
