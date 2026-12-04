// RULE-BIND stage 1 dedicated tests: bind definitions,
// deterministic generation, and the XPBD goals supply
// merge. Mirrors the established test build pattern.
// Run: node scripts/rule-bind.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.rule-bind-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export { parseBindConstraints, serializeBindConstraints, generateBindGoals } from './lib/gpgpuBindConstraints.ts';
      export { buildXpbdGoalsGpuSupply, xpbdGoalsLive, xpbdGoalsSupplySignature } from './lib/xpbdGoalsGpuSupply.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- parse / serialize -------------------------------------------------------------
{
  const payload = JSON.stringify([
    { id: 'b1', name: 'web', groupId: 'g1', maxRadius: 5, maxPerParticle: 2, compliance: 0.01 },
    { id: 'b1', groupId: 'g2', maxRadius: 5 },
    { id: 'bad', groupId: 'g1', maxRadius: -1 },
    { id: 'b2', groupId: 'g9', maxRadius: 3 },
  ]);
  const { defs, issues } = M.parseBindConstraints(payload);
  check('valid definitions parse, duplicates and invalid ones drop with issues',
    defs.length === 2 && defs[0].id === 'b1' && defs[1].id === 'b2' && issues.length === 2, JSON.stringify({ defs, issues }));
  const round = M.parseBindConstraints(M.serializeBindConstraints(defs));
  check('serialize/parse round trip is stable',
    M.serializeBindConstraints(round.defs) === M.serializeBindConstraints(defs));
  check('an empty payload parses to nothing', M.parseBindConstraints('').defs.length === 0);
  check('broken JSON drops everything with an issue',
    M.parseBindConstraints('{nope').defs.length === 0 && M.parseBindConstraints('{nope').issues.length === 1);
}

// -- generation ----------------------------------------------------------------------
// Four particles on a line at x = 0, 1, 2, 10 (RGBA stride 4).
const positions = new Float32Array(16 * 4);
[[0, 0, 0], [1, 0, 0], [2, 0, 0], [10, 0, 0]].forEach((p, i) => {
  positions[i * 4] = p[0]; positions[i * 4 + 1] = p[1]; positions[i * 4 + 2] = p[2];
});
const members = new Map([['g1', [0, 1, 2, 3]]]);
{
  const def = { id: 'b1', name: '', groupId: 'g1', maxRadius: 1.5, maxPerParticle: 8, compliance: 0 };
  const { goals, capped } = M.generateBindGoals([def], members, positions, 16);
  check('nearest pairing emits each unordered pair once',
    goals.length === 2 && goals[0].indices.join(',') === '0,1' && goals[1].indices.join(',') === '1,2',
    JSON.stringify(goals));
  check('goal targets are the initial distances', goals.every((g) => g.target === 1 && g.kind === 'distance'));
  check('the far particle is out of radius and nothing was capped', capped === 0);
  const again = M.generateBindGoals([def], members, positions, 16);
  check('generation is deterministic', JSON.stringify(again.goals) === JSON.stringify(goals));
}
{
  const def = { id: 'b1', name: '', groupId: 'g1', maxRadius: 1.5, maxPerParticle: 1, compliance: 0 };
  const { goals, capped } = M.generateBindGoals([def], members, positions, 16);
  check('the per-particle cap counts what it turns away',
    goals.length === 1 && capped === 1, JSON.stringify({ goals: goals.length, capped }));
}

// -- the supply merge ------------------------------------------------------------------
const bindPayload = JSON.stringify([{ id: 'b1', groupId: 'g1', maxRadius: 1.5, maxPerParticle: 8, compliance: 0 }]);
const cfg = (over = {}) => ({
  gpgpuVellumEnabled: true,
  gpgpuVellumSolverMode: 'xpbd',
  gpgpuXpbdGoals: '',
  gpgpuBindConstraints: bindPayload,
  ...over,
});
{
  check('the supply stands on binds alone', M.xpbdGoalsLive(cfg()) === true);
  const supply = M.buildXpbdGoalsGpuSupply(cfg(), 4, { positions, membersByGroup: members });
  check('the supply carries the generated goals',
    !!supply && supply.goalCount === 2 && supply.goals.every((g) => g.id.startsWith('bind:')));
  const noInput = M.buildXpbdGoalsGpuSupply(cfg(), 4);
  check('without the generation input no supply stands (wiring is the next stage)',
    noInput === null);
  check('the signature moves with the bind payload',
    M.xpbdGoalsSupplySignature(cfg(), 4) !== M.xpbdGoalsSupplySignature(cfg({ gpgpuBindConstraints: '' }), 4));
  check('binds do not stand while the solver mode is not xpbd',
    M.xpbdGoalsLive(cfg({ gpgpuVellumSolverMode: 'verlet' })) === false);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
