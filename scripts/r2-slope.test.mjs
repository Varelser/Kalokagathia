// FIX-R2-G3-SLOPE dedicated test: the give-back predicate over
// real variant options stands in configurations the old
// single-condition supply predicate missed (the disagreement
// set), and the passes source resolves the supply through the
// shared predicate.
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

const entry = join(tmpdir(), 'r2-slope-entry.ts');
writeFileSync(entry, `export { velocitySlopeSamplerReturned } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocityPreamble.ts'))};\n`);
const outfile = join(tmpdir(), 'r2-slope-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const M = await import(outfile);
const R = M.velocitySlopeSamplerReturned;

// The disagreement set: give-back stands without ruleVelEffects.
check('flowForce + one more addition stands the give-back', R({ flowForce: true, pathFollow: true }) === true);
check('emitterList alone (no co-standing spenders) stands it', R({ emitterList: true }) === true);
check('ruleVelEffects stands it (the old covered case)', R({ ruleVelEffects: true }) === true);
check('nothing stands it', R({}) === false);
check('flowForce alone does not stand it', R({ flowForce: true }) === false);

const passes = readFileSync(join(ROOT, 'components/gpgpuSimulationPasses.ts'), 'utf8');
check('passes resolves the supply through the shared predicate', passes.includes('velocitySlopeSamplerReturned(velocityVariantOptions(config, texSize))'));
check('the old single-condition supply line is gone', !passes.includes('ruleVelEffectsActive(config) && isSlopeForceActive(config)'));
check('the slope-force activity condition remains', passes.includes('&& isSlopeForceActive(config)'));
check('the collider-texture precedence remains', passes.includes('terrainColliderTex ?? slopeDerivationTex'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
