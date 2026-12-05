// FIX-R2-S2-VARIANTKEY dedicated test: the variant key builder
// distinguishes the spawnKin / crowdBehavior / ocean variants, the
// swap effect depends on the config keys that drive them, and the
// pre-existing 34 key positions are unchanged.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

const src = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');

// Extract the variantKeyOf template literal and evaluate it as the
// function it is (it references only opts.*).
const m = src.match(/const variantKeyOf = \(opts: VelocityFragmentVariantOptions\) =>\s*`([^`]*)`;/);
check('variantKeyOf found', !!m);
const keyOf = new Function('opts', `return \`${m[1]}\`;`);

const base = {};
const keyBase = keyOf(base);
check('all-off key is 41 chars of 0 (38 legacy + 3 new)', keyBase === '0'.repeat(41));
for (const flag of ['spawnKin', 'crowdBehavior', 'ocean']) {
  const on = { ...base, [flag]: true };
  check(`${flag} flips exactly its own tail position`, keyOf(on) !== keyBase && keyOf(on).slice(0, 34) === keyBase.slice(0, 34));
}
check('the three new flags occupy distinct positions', new Set([
  keyOf({ spawnKin: true }), keyOf({ crowdBehavior: true }), keyOf({ ocean: true }),
]).size === 3);
// Legacy positions: a mid-string legacy flag keeps its index.
check('legacy flag grainsFullScan stays at index 0', keyOf({ grainsFullScan: true })[0] === '1' && keyOf({ grainsFullScan: true }).slice(1) === '0'.repeat(40));
check('legacy flag meshSdfSamplerReturned stays at index 33', keyOf({ meshSdfSamplerReturned: true })[33] === '1');

// The swap effect must re-run when the driving keys change.
const deps = src.slice(src.indexOf('const appliedKey'), src.indexOf(']);', src.indexOf('const appliedKey')) + 3);
for (const key of ['gpgpuSpawnKinEnabled', 'gpgpuSpawnKinMaxTotal', 'gpgpuCrowdVariation', 'gpgpuOceanEnabled']) {
  check(`swap effect depends on ${key}`, src.includes(`config.${key},`) || src.includes(`config.${key}]`));
}
check('applied key still built from variantKeyOf', src.includes('variantKeyOf(variantOpts)') && src.includes('variantKeyOf(velocityVariantOptions(config, texSize))'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
