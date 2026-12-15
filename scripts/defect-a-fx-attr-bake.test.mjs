// Defect A regression pin (2026-12-01): the rule velocity
// effects (fx) stage is an attribute consumer — the scene
// runs it against the final attribute texture and suppresses
// it while that texture is null. The attribute bake's
// standing condition in the runtime must therefore include
// the fx predicate, resolved through the scene's own
// predicate (ruleVelEffectsActive: fragments exist AND the
// R4 downgrade does not apply), exactly like the sibling
// consumers (live REP / inheritance / field layers / B3
// slots). Column 11 item 1 found the omission on the real
// GPU: an fx-only config left attrTexRef null, the fx stage
// never ran, and the effects silently never applied (the
// same config with a REP rule mixed in worked, because the
// REP stood the bake).
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'defect-a-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { buildRuleVelEffectsFragments, ruleVelEffectsActive } from './lib/gpgpuRuleVelEffects.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const fxRule = JSON.stringify([{
  id: 's', enabled: true, target: { type: 'all' }, condition: '',
  action: { type: 'vel-scale', factor: 0.5 },
}]);
const killRule = JSON.stringify([{
  id: 'k', enabled: true, target: { type: 'all' }, condition: '',
  action: { type: 'kill' },
}]);
const slice = (live) => ({ gpgpuParticleRulesLive: live, gpgpuFlowForceEnabled: false });

// -- the predicate the runtime now resolves -----------------------------------
check('an fx-only config stands the fx predicate',
  M.ruleVelEffectsActive(slice(fxRule)) === true);
check('a non-fx live rule does not stand the fx predicate',
  M.ruleVelEffectsActive(slice(killRule)) === false);
check('an empty live rule text does not stand the fx predicate',
  M.ruleVelEffectsActive(slice('')) === false);
check('the fx fragments exist exactly for the fx config',
  M.buildRuleVelEffectsFragments(slice(fxRule)) !== null
  && M.buildRuleVelEffectsFragments(slice(killRule)) === null);

// -- the wiring pin ------------------------------------------------------------
const runtime = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
check('the runtime imports ruleVelEffectsActive',
  runtime.includes("import { ruleVelEffectsActive } from '../lib/gpgpuRuleVelEffects';"));
check('the runtime resolves the fx standing switch through the shared predicate',
  runtime.includes('const ruleVelFxAttrStands = ruleVelEffectsActive(config);'));
check('the attrSignature condition includes the fx standing switch',
  /const attrSignature = \([^)]*\|\| ruleVelFxAttrStands(\s*\|\||\))/.test(runtime));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
