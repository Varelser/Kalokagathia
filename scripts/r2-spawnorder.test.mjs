// FIX-R2-G3-SPAWNORDER dedicated test: the position pass
// takes its baked-assignment form exactly while the
// velocity pass's shared predicate says the sampler
// stands (all ten variants swept), and the bake deps
// carry the light intensities (source pins).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-spawnorder-entry.ts');
fs.writeFileSync(entry, `
export { buildPositionFragment } from ${JSON.stringify(join(process.cwd(), 'components/gpgpuShaderSimulationPosition.ts'))};
export { velocitySpawnOrderSamplerReturned } from ${JSON.stringify(join(process.cwd(), 'components/gpgpuShaderSimulationVelocityPreamble.ts'))};
`);
const out = join(tmpdir(), 'r2-spawnorder-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const BAKED_READ = 'texture2D(uSpawnOrderTex, vUv).g';
const base = { emitterList: true };
ok('no co-standing variant: baked form', M.buildPositionFragment({ ...base }).includes(BAKED_READ));
const variants = ['particleRulesLive', 'fieldInstances', 'pathAssets', 'crowdPathAssets', 'flowForce', 'ruleVelEffects', 'pathFollow', 'spawnKin', 'crowdBehavior', 'ocean'];
for (const v of variants) {
  const frag = M.buildPositionFragment({ ...base, [v]: true });
  const returned = M.velocitySpawnOrderSamplerReturned({ [v]: true });
  ok(`variant ${v}: position form matches the velocity predicate`, frag.includes(BAKED_READ) === !returned);
}

const runtime = fs.readFileSync(join(process.cwd(), 'components/useGpgpuRuntime.ts'), 'utf8');
ok('G3-5 intensity dep computed from weightFromLight', runtime.includes("parseEmitterList(config.gpgpuEmitters ?? '').some((e) => e.weightFromLight)"));
ok('G3-5 intensity dep in the bake deps', runtime.includes('lightPosDepX, lightPosDepY, lightPosDepZ, lightIntensityDep,'));
const assets = fs.readFileSync(join(process.cwd(), 'components/useGpgpuSimulationAssets.ts'), 'utf8');
ok('assets pass the seven flags at both position build sites', (assets.match(/crowdBehavior: crowdBehaviorSupplyStands\(config\)/g) ?? []).length === 3); // velocity options + two position sites
ok('variant key carries the new flags', assets.includes('${crowdBehaviorSupplyStands(c)}:${oceanActive(c)}'));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
