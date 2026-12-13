// med26-color-master.test.mjs — MED-26 dedicated tests (S8 #7).
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync, unlinkSync } from 'node:fs';

const root = process.cwd();
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
void build;
const entry = join(root, 'scripts', '.med26-entry.ts');
writeFileSync(entry, [
  `export { COLOR_MASTER_FEATURE_KEYS, resolveColorMaster } from ${JSON.stringify(join(root, 'lib/appStateConfigNormalization.ts'))};`,
  `export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib/appStateConfigDefaults.ts'))};`,
  `export { buildLoader } from ${JSON.stringify(join(root, 'lib/keyRegistry/loader.ts'))};`,
  `export { KEY_REGISTRY } from ${JSON.stringify(join(root, 'lib/keyRegistry/index.ts'))};`,
].join('\n'));
const out = join(root, 'scripts', '.med26-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);
unlinkSync(entry);
unlinkSync(out);

let failures = 0;
const check = (name, cond) => {
  if (cond) console.log(`ok - ${name}`);
  else { failures += 1; console.log(`FAIL - ${name}`); }
};

const EXPECTED = [
  'gpgpuVelColorEnabled', 'gpgpuAgeColorEnabled', 'gpgpuGradEnabled', 'gpgpuNodeColorEnabled',
  'gpgpuAttrColorEnabled', 'gpgpuGroupColorEnabled', 'gpgpuRigidClusterColorEnabled',
  'gpgpuSplatSh1Enabled', 'gpgpuAuxInheritColor',
];
check('the published list names exactly the nine gated keys',
  M.COLOR_MASTER_FEATURE_KEYS.length === 9 && EXPECTED.every((k) => M.COLOR_MASTER_FEATURE_KEYS.includes(k)));

// every listed key, alone on with the master off, is forced off
for (const k of EXPECTED) {
  const patch = { [k]: k === 'gpgpuAuxInheritColor' ? 0.7 : true };
  const resolved = M.resolveColorMaster({ ...M.DEFAULT_CONFIG, ...patch });
  check(`master off forces ${k} off`, k === 'gpgpuAuxInheritColor' ? resolved[k] === 0 : resolved[k] === false);
}
check('master on returns the config untouched (same reference)',
  (() => { const c = { ...M.DEFAULT_CONFIG, gpgpuColorMasterEnabled: true, gpgpuNodeColorEnabled: true }; return M.resolveColorMaster(c) === c; })());
check('all features off returns the config untouched (same reference)',
  M.resolveColorMaster(M.DEFAULT_CONFIG) === M.DEFAULT_CONFIG);

// the registry loader now gates the same set (it previously missed two)
{
  const loader = M.buildLoader(M.KEY_REGISTRY);
  const loaded = loader.load({ gpgpuColorMasterEnabled: false, gpgpuNodeColorEnabled: true, gpgpuSplatSh1Enabled: true });
  check('registry loader forces node colour and splat SH1 off with the master off',
    loaded.gpgpuNodeColorEnabled === false && loaded.gpgpuSplatSh1Enabled === false);
  const loadedOn = loader.load({ gpgpuColorMasterEnabled: true, gpgpuNodeColorEnabled: true });
  check('registry loader leaves features alone with the master on', loadedOn.gpgpuNodeColorEnabled === true);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
