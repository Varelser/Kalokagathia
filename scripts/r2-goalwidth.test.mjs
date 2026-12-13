// FIX-R2-S2-GOALWIDTH dedicated test: the adjacency width
// helper's boundary behaviour and the builder's refusal,
// mirroring the vellum-tet unit (FIX-R2-S2-TETWIDTH).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-goalwidth-entry.ts');
fs.writeFileSync(entry, `
export { buildXpbdGoalsGpuSupply, xpbdGoalsAdjTexWidth, XPBD_GOALS_ADJ_TEX_MAX_WIDTH } from ${JSON.stringify(join(process.cwd(), 'lib/xpbdGoalsGpuSupply.ts'))};
`);
const out = join(tmpdir(), 'r2-goalwidth-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

ok('cap is 16384', M.XPBD_GOALS_ADJ_TEX_MAX_WIDTH === 16384);
ok('width at the boundary stands', M.xpbdGoalsAdjTexWidth(1024, 16) === 16384);
ok('width past the boundary is null', M.xpbdGoalsAdjTexWidth(1024, 17) === null);
ok('degree floors at 1', M.xpbdGoalsAdjTexWidth(128, 0) === 128);

function configWithDegree(degree) {
  const goals = [];
  for (let i = 0; i < degree; i++) {
    goals.push({ id: `g${i}`, kind: 'distance', indices: [0, 1], target: 1, compliance: 0 });
  }
  return {
    gpgpuVellumEnabled: true,
    gpgpuVellumSolverMode: 'xpbd',
    gpgpuXpbdGoals: JSON.stringify(goals),
  };
}
const standing = M.buildXpbdGoalsGpuSupply(configWithDegree(128), 128);
ok('supply stands at width 16384', standing !== null && standing.adjTexWidth === 16384);
ok('supply refuses past the cap', M.buildXpbdGoalsGpuSupply(configWithDegree(129), 128) === null);
const small = M.buildXpbdGoalsGpuSupply(configWithDegree(3), 128);
ok('ordinary supply width matches the helper', small !== null && small.adjTexWidth === M.xpbdGoalsAdjTexWidth(128, 3));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
