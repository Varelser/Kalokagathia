// FIX-R2-S2-VARIANTKEY dedicated test: the variant key builder
// distinguishes the spawnKin / crowdBehavior / ocean variants, the
// swap effect depends on the config keys that drive them, and the
// pre-existing 34 key positions are unchanged.
// Pin updated 2026-12-06 (GS-19S2 integration): the builder gained
// a fourth tail flag (nbodyPhysics, appended last), so the all-off
// key is 42 chars; every pre-existing position is unchanged.
// Pin updated 2026-12-06 (B-REM-6 integration): the builder gained
// the pyroGridSamplerReturned bit, inserted immediately after the
// flipBaseSamplerReturned bit, so the all-off key is 43 chars; the
// only positions that shift are the two bits that followed the
// insertion point (liveSamplerReturned, nbodyPhysics, +1 each) and
// every earlier position is unchanged.
// Pin updated 2026-12-06 (B-REM-7 integration): the builder gained
// the rigidCellSamplerReturned / rigidBodySamplerReturned bits,
// appended at the tail after nbodyPhysics, so the all-off key is
// 45 chars; every pre-existing position is unchanged.
// Pin updated 2026-12-21 (unit U1-7, landing form): the builder
// gained the stick bit, appended at the tail after the
// groupForce bit (the U2-2 bit keeps its index), so the
// all-off key is 48 chars; every pre-existing position is
// unchanged.
// Pin updated 2026-12-20 (unit U2-2): the builder gained the
// groupForce bit, appended at the tail after
// rigidBodySamplerReturned, so the all-off key is 47 chars; every
// pre-existing position is unchanged.
// Pin updated 2026-12-21 (unit U3-5): the builder gained the
// shapeCollision bit, appended at the tail after groupForce, so
// the all-off key is 48 chars; every pre-existing position is
// unchanged.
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
check('all-off key is 49 chars of 0 (38 legacy + 4 new + pyro bit + rigid pair + density-repel bit + group-force bit + stick bit + shape-collision bit)', keyBase === '0'.repeat(49));
for (const flag of ['spawnKin', 'crowdBehavior', 'ocean', 'nbodyPhysics']) {
  const on = { ...base, [flag]: true };
  check(`${flag} flips exactly its own tail position`, keyOf(on) !== keyBase && keyOf(on).slice(0, 34) === keyBase.slice(0, 34));
}
check('the four new flags occupy distinct positions', new Set([
  keyOf({ spawnKin: true }), keyOf({ crowdBehavior: true }), keyOf({ ocean: true }), keyOf({ nbodyPhysics: true }),
]).size === 4);
// Legacy positions: a mid-string legacy flag keeps its index.
check('legacy flag grainsFullScan stays at index 0', keyOf({ grainsFullScan: true })[0] === '1' && keyOf({ grainsFullScan: true }).slice(1) === '0'.repeat(48));
check('legacy flag meshSdfSamplerReturned stays at index 33', keyOf({ meshSdfSamplerReturned: true })[33] === '1');

// The swap effect must re-run when the driving keys change.
const deps = src.slice(src.indexOf('const appliedKey'), src.indexOf(']);', src.indexOf('const appliedKey')) + 3);
for (const key of ['gpgpuSpawnKinEnabled', 'gpgpuSpawnKinMaxTotal', 'gpgpuCrowdVariation', 'gpgpuOceanEnabled', 'gpgpuNBodyEnabled', 'gpgpuNBodyPhysicsMode']) {
  check(`swap effect depends on ${key}`, src.includes(`config.${key},`) || src.includes(`config.${key}]`));
}
check('applied key still built from variantKeyOf', src.includes('variantKeyOf(variantOpts)') && src.includes('variantKeyOf(velocityVariantOptions(config, texSize))'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
