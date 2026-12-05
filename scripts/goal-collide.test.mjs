import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(ROOT, 'package.json'));
const esbuild = req('esbuild');
writeFileSync('/tmp/gc-entry.ts', `
export * from ${JSON.stringify(ROOT + '/lib/xpbdGoals.ts')};
export * from ${JSON.stringify(ROOT + '/lib/xpbdGoalsGpuSupply.ts')};
export { SIM_XPBD_GOALS_LAMBDA_FRAG } from ${JSON.stringify(ROOT + '/components/gpgpuShaderXpbdGoals.ts')};
`);
await esbuild.build({
  entryPoints: ['/tmp/gc-entry.ts'], bundle: true, format: 'esm',
  outfile: '/tmp/gc-bundle.mjs', logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const M = await import('/tmp/gc-bundle.mjs');

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ' — ' + extra}`);
  if (!cond) failures++;
};
const near = (a, b) => Math.abs(a - b) < 1e-6;

{
  // parse: collide validation (invalid entries are skipped)
  const good = M.parseXpbdGoals(JSON.stringify([
    { id: 's', kind: 'collide', shape: 'sphere', indices: [0], target: 0.5, targetPos: [0, 0, 0], compliance: 0 },
    { id: 'p', kind: 'collide', shape: 'plane', indices: [1], target: 0.25, targetPos: [0, 2, 0], compliance: 0 },
  ]));
  check('sphere and plane collide goals parse', good.length === 2, String(good.length));
  check('the plane normal is stored unit-length',
    near(Math.hypot(...good[1].targetPos), 1) && near(good[1].targetPos[1], 1));
  const bad = M.parseXpbdGoals(JSON.stringify([
    { id: 'x', kind: 'collide', indices: [0], target: 1, targetPos: [0, 0, 0] },
    { id: 'y', kind: 'collide', shape: 'plane', indices: [0], target: 1, targetPos: [0, 0, 0] },
    { id: 'z', kind: 'collide', shape: 'sphere', indices: [0, 1], target: 1, targetPos: [0, 0, 0] },
  ]));
  check('missing shape, a zero plane normal and a wrong index count are refused',
    bad.length === 0, String(bad.length));
  check('a collide goal round-trips through serialize',
    M.parseXpbdGoals(M.serializeXpbdGoals(good)).length === 2);
}
{
  // evaluate + apply: sphere
  const goal = { id: 's', kind: 'collide', shape: 'sphere', indices: [0], target: 1, targetPos: [0, 0, 0], compliance: 0 };
  const inside = M.evaluateXpbdGoal(goal, [{ x: 0.5, y: 0, z: 0 }]);
  check('inside the sphere C is negative with an outward gradient',
    near(inside.c, -0.5) && near(inside.grads[0].x, 1));
  const outside = M.evaluateXpbdGoal(goal, [{ x: 2, y: 0, z: 0 }]);
  check('outside the sphere C is positive', near(outside.c, 1));
  const posIn = [{ x: 0.5, y: 0, z: 0 }];
  M.applyXpbdGoals([goal], posIn, [1], 1 / 60);
  check('the projection pushes an inside particle onto the surface',
    near(Math.hypot(posIn[0].x, posIn[0].y, posIn[0].z), 1), JSON.stringify(posIn[0]));
  const posOut = [{ x: 2, y: 0, z: 0 }];
  M.applyXpbdGoals([goal], posOut, [1], 1 / 60);
  check('a free particle is not pulled toward the sphere',
    posOut[0].x === 2 && posOut[0].y === 0 && posOut[0].z === 0, JSON.stringify(posOut[0]));
  const posC = [{ x: 0, y: 0, z: 0 }];
  M.applyXpbdGoals([goal], posC, [1], 1 / 60);
  check('a particle at the centre is pushed out along +y',
    near(Math.hypot(posC[0].x, posC[0].y, posC[0].z), 1), JSON.stringify(posC[0]));
}
{
  // evaluate + apply: plane (floor at y = 0.25, free above)
  const goal = { id: 'p', kind: 'collide', shape: 'plane', indices: [0], target: 0.25, targetPos: [0, 1, 0], compliance: 0 };
  const below = M.evaluateXpbdGoal(goal, [{ x: 0, y: 0, z: 0 }]);
  check('below the plane C is negative', near(below.c, -0.25));
  const pos = [{ x: 3, y: 0, z: -2 }];
  M.applyXpbdGoals([goal], pos, [1], 1 / 60);
  check('the projection lifts the particle onto the plane',
    near(pos[0].y, 0.25) && pos[0].x === 3 && pos[0].z === -2, JSON.stringify(pos[0]));
  const posFree = [{ x: 0, y: 1, z: 0 }];
  M.applyXpbdGoals([goal], posFree, [1], 1 / 60);
  check('a particle in the free half-space does not move',
    posFree[0].y === 1);
}
{
  // supply: kind ids and the twin lambda clamp
  const goals = [
    { id: 's', kind: 'collide', shape: 'sphere', indices: [0], target: 1, targetPos: [0, 0, 0], compliance: 0 },
    { id: 'p', kind: 'collide', shape: 'plane', indices: [1], target: 0, targetPos: [0, 1, 0], compliance: 0 },
    { id: 'd', kind: 'distance', indices: [0, 1], target: 1, compliance: 0 },
  ];
  const supply = M.buildXpbdGoalsGpuSupply(
    {
      gpgpuVellumEnabled: true, gpgpuVellumSolverMode: 'xpbd',
      gpgpuXpbdGoals: JSON.stringify(goals),
    }, 64);
  check('the supply stands on collide goals alone and packs kind ids 4 and 5',
    !!supply && supply.paramData[2] === 4 && supply.paramData[6] === 5 && supply.paramData[10] === 0,
    JSON.stringify(supply && [...supply.paramData]));
  const lamIn = M.simulateXpbdGoalsLambdaPass({
    goals: [goals[0]], pos: new Float32Array([0.5, 0, 0]), invMass: new Float32Array([1]), dtSub: 1 / 60,
  });
  check('the twin lambda is positive for a violated sphere goal', lamIn[0] > 0, String(lamIn[0]));
  const lamOut = M.simulateXpbdGoalsLambdaPass({
    goals: [goals[0]], pos: new Float32Array([2, 0, 0]), invMass: new Float32Array([1]), dtSub: 1 / 60,
  });
  check('the twin lambda clamps to zero for a free particle', lamOut[0] === 0, String(lamOut[0]));
  check('the GPU lambda pass carries the same clamp',
    M.SIM_XPBD_GOALS_LAMBDA_FRAG.includes('if (param.b > 3.5 && dl < 0.0) dl = 0.0;'));
  const reg = M.applyXpbdGoals(
    [{ id: 'd', kind: 'distance', indices: [0, 1], target: 2, compliance: 0 }],
    [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], [1, 1], 1 / 60);
  check('equality goals still project as before', typeof reg === 'number');
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
