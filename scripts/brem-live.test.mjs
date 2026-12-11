// B-REM-4 (plan 4') dedicated test — the live sampler
// give-back: while the live variant stands but the rule
// evaluation pass does not, uRuleLiveTex is returned and
// the live segment assembles in its gates-at-1.0 form.
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.brem-live-entry.ts');
const BUNDLE = join(here, '.brem-live-bundle.mjs');
writeFileSync(ENTRY, [
  `export { buildVelocityFragment, SIM_VEL_FRAG } from ${JSON.stringify(join(root, 'components', 'gpgpuShaderSimulationVelocity.ts'))};`,
  `export { velocityLiveSamplerReturned } from ${JSON.stringify(join(root, 'components', 'gpgpuShaderSimulationVelocityPreamble.ts'))};`,
  `export { liveRepFragmentStands } from ${JSON.stringify(join(root, 'lib', 'gpgpuMergedSupply.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}
const census = (frag) => (frag.match(/uniform sampler(2D|3D)/g) || []).length;
const LIVE_DECL = 'uniform sampler2D uRuleLiveTex;';

// ── stock + live variant stands (REP stands) ──────────
{
  const frag = M.buildVelocityFragment('', undefined, { particleRulesLive: true });
  ok('live stock: declaration stands', frag.includes(LIVE_DECL));
  ok('live stock: segment reads the mask', frag.includes('float liveMask = texture2D(uRuleLiveTex, globalUv).r;'));
  ok('live stock: census is 16 (live +1, spawn-order give-back -1)', census(frag) === 16, `got ${census(frag)}`);
}

// ── returned form ─────────────────────────────────────
{
  const frag = M.buildVelocityFragment('', undefined, { particleRulesLive: true, liveSamplerReturned: true });
  ok('returned: declaration dropped', !frag.includes(LIVE_DECL));
  ok('returned: no live sampler read remains', !frag.includes('texture2D(uRuleLiveTex'));
  ok('returned: no uRuleLiveEnabled branch remains', !frag.includes('if (uRuleLiveEnabled)'));
  ok('returned: gate locals still declared at 1.0', frag.includes('float grpDrag = 1.0;') && frag.includes('float grpMeander = 1.0;'));
  ok('returned: enabled flag stays declared', frag.includes('uniform bool  uRuleLiveEnabled;'));
  ok('returned: census is 15', census(frag) === 15, `got ${census(frag)}`);
}

// ── returned form is inert without the live variant ───
{
  const frag = M.buildVelocityFragment('', undefined, { liveSamplerReturned: true });
  ok('inert: identical to SIM_VEL_FRAG', frag === M.SIM_VEL_FRAG);
}

// ── merged supply unaffected ──────────────────────────
{
  const frag = M.buildVelocityFragment('', undefined, { particleRulesLive: true, mergedSupply: true });
  ok('merged: segment reads the merged texture', frag.includes('texture2D(uMergedTex, vec2(globalUv.x'));
  ok('merged: live declaration absent (merged chunk instead)', !frag.includes(LIVE_DECL));
}

// ── predicate ─────────────────────────────────────────
ok('predicate: unset is false', M.velocityLiveSamplerReturned({}) === false && M.velocityLiveSamplerReturned(undefined) === false);
ok('predicate: set is true', M.velocityLiveSamplerReturned({ liveSamplerReturned: true }) === true);

// ── the stands test (scene replication) ──────────────
const rule = (id, action) => ({ id, enabled: true, target: { type: 'all' }, condition: '', action });
const J = (v) => JSON.stringify(v);
ok('stands: no live rules is false', M.liveRepFragmentStands({ gpgpuParticleRulesLive: '' }) === false);
ok('stands: a kill rule stands the REP', M.liveRepFragmentStands({ gpgpuParticleRulesLive: J([rule('k1', { type: 'kill' })]) }) === true);
ok('stands: a force-gate rule stands the REP', M.liveRepFragmentStands({ gpgpuParticleRulesLive: J([rule('g1', { type: 'force-gate', force: 'wind' })]) }) === true);
ok('stands: a color-only rule does not stand the REP', M.liveRepFragmentStands({ gpgpuParticleRulesLive: J([rule('c1', { type: 'color' })]) }) === false);

// ── resolution pins (source) ──────────────────────────
{
  const assets = readFileSync(join(root, 'components', 'useGpgpuSimulationAssets.ts'), 'utf8');
  ok('resolution: live present AND REP not standing', assets.includes('liveSamplerReturned: liveRulesPresent(config) && !liveRepFragmentStands(config)'));
  ok('variant key carries the live bit', assets.includes('${opts.liveSamplerReturned ? 1 : 0}'));
  const vel = readFileSync(join(root, 'components', 'gpgpuShaderSimulationVelocity.ts'), 'utf8');
  ok('hasVariant carries the live bit', vel.includes('|| !!effectiveOptions?.liveSamplerReturned'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
