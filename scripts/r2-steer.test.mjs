// FIX-R2-G3-STEER (G3-14) dedicated test: the new
// standing predicate fires exactly for the two asset
// steering variants with a slot assigned, and the two
// consumer lists (bake signature, uAttrEnabled) carry
// the term.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-steer-entry.ts');
fs.writeFileSync(entry, `
export { steerPathAssetSlotAttrStands, steeringPathAssetActive, steeringCrowdPathAssetActive } from ${JSON.stringify(join(process.cwd(), 'lib/gpgpuPathAssets.ts'))};
export { DEFAULT_CONFIG } from ${JSON.stringify(join(process.cwd(), 'lib/appStateConfigDefaults.ts'))};
`);
const out = join(tmpdir(), 'r2-steer-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const pathsJson = JSON.stringify([
  { name: 'a', points: [[0, 0, 0], [10, 0, 0]] },
  { name: 'b', points: [[0, 5, 0], [10, 5, 0]] },
]);
const base = {
  ...M.DEFAULT_CONFIG,
  gpgpuSteerSeekEnabled: true,
  gpgpuSteerSeekMode: 'path',
  gpgpuSteerSeekPaths: pathsJson,
  gpgpuSteerSeekPathSlot: 1,
};
ok('steer asset variant stands in the fixture', M.steeringPathAssetActive(base));
ok('path-only configuration now stands as a consumer', M.steerPathAssetSlotAttrStands(base));
ok('no slot assigned: no consumer', !M.steerPathAssetSlotAttrStands({ ...base, gpgpuSteerSeekPathSlot: -1 }));
ok('seek mode: no consumer', !M.steerPathAssetSlotAttrStands({ ...base, gpgpuSteerSeekMode: 'seek' }));
ok('steering off: no consumer', !M.steerPathAssetSlotAttrStands({ ...base, gpgpuSteerSeekEnabled: false }));
const crowd = { ...base, gpgpuCrowdEnabled: true };
ok('crowd variant stands in the crowd fixture', M.steeringCrowdPathAssetActive(crowd) && !M.steeringPathAssetActive(crowd));
ok('crowd lane alone now stands as a consumer', M.steerPathAssetSlotAttrStands(crowd));
ok('legacy (non-extended) path: no consumer', !M.steerPathAssetSlotAttrStands({
  ...M.DEFAULT_CONFIG,
  gpgpuSteerSeekEnabled: true,
  gpgpuSteerSeekMode: 'path',
  gpgpuSteerSeekPath: '0,0,0;10,0,0',
  gpgpuSteerSeekPathSlot: 1,
}));

const runtime = fs.readFileSync(join(process.cwd(), 'components/useGpgpuRuntime.ts'), 'utf8');
ok('bake signature gate carries the term', runtime.includes('|| steerPathAssetAttrStands)'));
const passes = fs.readFileSync(join(process.cwd(), 'components/gpgpuSimulationPasses.ts'), 'utf8');
ok('uAttrEnabled list carries the term', passes.includes('pathFollowAttachAttrActive || steerPathAssetAttrActive)'));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
