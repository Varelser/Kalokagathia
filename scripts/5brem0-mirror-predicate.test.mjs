// 5B-REM-0 dedicated test (2026-12-02): the velocity
// helpers' spawn-order consumers must resolve through
// the preamble's single exported predicate. Contract:
// the uSpawnOrderTex declaration stands exactly while
// no fragment text samples it (spawn-gate read or the
// emitter list's baked-assignment form), for every
// variant alone and for the emitter list combined with
// each give-back variant.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const BUNDLE = join(mkdtempSync(join(tmpdir(), '5brem0-')), 'bundle.mjs');
await build({
  stdin: {
    contents: [
      `export { buildVelocityFragment, SIM_VEL_FRAG } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocity.ts'))};`,
      `export { velocitySpawnOrderSamplerReturned } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocityPreamble.ts'))};`,
    ].join('\n'),
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch { /* best effort */ }

let pass = 0; let fail = 0;
function check(name, cond) { if (cond) { pass += 1; } else { fail += 1; console.log(`FAIL: ${name}`); } }
const frag = (o) => M.buildVelocityFragment('', undefined, o);
const DECL = 'uniform sampler2D uSpawnOrderTex;';
const READS = (f) => (f.match(/texture2D\(uSpawnOrderTex/g) ?? []).length;
const RETURN_SET = ['particleRulesLive', 'fieldInstances', 'pathAssets', 'crowdPathAssets', 'flowForce', 'ruleVelEffects', 'pathFollow', 'spawnKin', 'crowdBehavior', 'ocean'];

// 0) The predicate itself.
check('predicate: empty -> false', M.velocitySpawnOrderSamplerReturned({}) === false);
check('predicate: undefined -> false', M.velocitySpawnOrderSamplerReturned(undefined) === false);
for (const v of RETURN_SET) check(`predicate: ${v} -> true`, M.velocitySpawnOrderSamplerReturned({ [v]: true }) === true);
check('predicate: emitterList is NOT in the return set', M.velocitySpawnOrderSamplerReturned({ emitterList: true }) === false);

// 1) Stock fragment untouched.
check('stock fragment unchanged', frag({}) === M.SIM_VEL_FRAG);
check('stock: declaration stands', frag({}).includes(DECL));

// 2) Each give-back variant alone: declaration dropped
//    AND no read of the sampler anywhere (the gate read
//    included — the pre-fix compile failure).
for (const v of RETURN_SET) {
  const f = frag({ [v]: true });
  check(`${v} alone: declaration dropped`, !f.includes(DECL));
  check(`${v} alone: zero uSpawnOrderTex reads`, READS(f) === 0);
}

// 3) Emitter list alone: declaration stands, baked form.
{
  const f = frag({ emitterList: true });
  check('list alone: declaration stands', f.includes(DECL));
  check('list alone: baked assignment read present', READS(f) >= 2);
}

// 4) List + each give-back variant: declaration dropped,
//    hash-walk form (no baked read), zero sampler reads.
for (const v of RETURN_SET) {
  const f = frag({ emitterList: true, [v]: true });
  check(`list+${v}: declaration dropped`, !f.includes(DECL));
  check(`list+${v}: zero uSpawnOrderTex reads`, READS(f) === 0);
}

// 5) The three second-stage variants that were broken,
//    explicitly: fragment must not reference the sampler
//    in any texture2D call (compile-failure regression).
for (const v of ['spawnKin', 'crowdBehavior', 'ocean']) {
  const f = frag({ [v]: true });
  check(`${v}: gate read derived (no stock read)`, !f.includes('texture2D(uSpawnOrderTex, uv).r'));
  check(`${v}: init-pos derived gate read present`, f.includes('texture2D(uInitPosTex, uv).xyz) / max(uSpawnOrderMaxDist'));
}

console.log(`5brem0-mirror-predicate: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
