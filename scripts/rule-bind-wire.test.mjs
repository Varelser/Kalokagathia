// RULE-BIND-WIRE dedicated tests: grid equivalence against
// an independent naive reference, supply equality without
// definitions, merge order, and the signature identity.
// Run: node scripts/rule-bind-wire.test.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
const load = async (entry) => {
  const out = await esbuild.build({
    entryPoints: [join(root, entry)], bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const B = await load('lib/gpgpuBindConstraints.ts');
const S = await load('lib/xpbdGoalsGpuSupply.ts');

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
};

// Independent naive reference (the stage-1 spec, written
// from the documented rules, no grid).
function naiveGenerate(defs, membersByGroup, positions, poolCount) {
  const goals = [];
  let capped = 0;
  const emitted = new Set();
  for (const def of defs) {
    const degree = new Map();
    const members = [...(membersByGroup.get(def.groupId) ?? [])]
      .filter((i) => Number.isInteger(i) && i >= 0 && i < poolCount)
      .sort((a, b) => a - b);
    for (const a of members) {
      let best = -1;
      let bestD2 = Number.POSITIVE_INFINITY;
      const ax = positions[a * 4], ay = positions[a * 4 + 1], az = positions[a * 4 + 2];
      for (const b of members) {
        if (b === a) continue;
        const dx = positions[b * 4] - ax, dy = positions[b * 4 + 1] - ay, dz = positions[b * 4 + 2] - az;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2 || (d2 === bestD2 && b < best)) { bestD2 = d2; best = b; }
      }
      if (best < 0) continue;
      const dist = Math.sqrt(bestD2);
      if (dist > def.maxRadius || dist <= 0) continue;
      const lo = Math.min(a, best), hi = Math.max(a, best);
      const key = `${lo}:${hi}`;
      if (emitted.has(key)) continue;
      if ((degree.get(a) ?? 0) >= def.maxPerParticle || (degree.get(best) ?? 0) >= def.maxPerParticle) { capped += 1; continue; }
      if (goals.length >= B.BIND_GOAL_MAX) { capped += 1; continue; }
      emitted.add(key);
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(best, (degree.get(best) ?? 0) + 1);
      goals.push({ id: `bind:${def.id}:${lo}:${hi}`, kind: 'distance', indices: [lo, hi], target: dist, compliance: def.compliance, groupId: def.groupId });
    }
  }
  return { goals, capped };
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const sameGoals = (x, y) => JSON.stringify(x.goals) === JSON.stringify(y.goals) && x.capped === y.capped;

// Random clouds at several seeds and radii.
for (const [seed, radius, cap] of [[1, 1.2, 8], [7, 0.7, 1], [42, 2.5, 3], [99, 0.35, 8]]) {
  const rnd = mulberry32(seed);
  const n = 300;
  const positions = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    positions[i * 4] = rnd() * 6; positions[i * 4 + 1] = rnd() * 6; positions[i * 4 + 2] = rnd() * 6;
  }
  const members = new Map([['g1', Array.from({ length: n }, (_, i) => i)]]);
  const def = { id: 'b1', name: '', groupId: 'g1', maxRadius: radius, maxPerParticle: cap, compliance: 0.01 };
  const got = B.generateBindGoals([def], members, positions, n);
  const want = naiveGenerate([def], members, positions, n);
  check(`grid == naive (seed ${seed}, r ${radius}, cap ${cap})`, sameGoals(got, want),
    `got ${got.goals.length}/${got.capped} want ${want.goals.length}/${want.capped}`);
}
// A lattice: exact distance ties everywhere.
{
  const pts = [];
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) for (let z = 0; z < 4; z++) pts.push([x, y, z]);
  const positions = new Float32Array(pts.length * 4);
  pts.forEach((p, i) => { positions[i * 4] = p[0]; positions[i * 4 + 1] = p[1]; positions[i * 4 + 2] = p[2]; });
  const members = new Map([['g1', pts.map((_, i) => i)]]);
  const def = { id: 'b1', name: '', groupId: 'g1', maxRadius: 1.5, maxPerParticle: 8, compliance: 0 };
  check('grid == naive (lattice ties)',
    sameGoals(B.generateBindGoals([def], members, positions, pts.length), naiveGenerate([def], members, positions, pts.length)));
}

// Supply equality and merge order.
const authored = JSON.stringify([{ id: 'g1', kind: 'distance', indices: [0, 1], target: 2, compliance: 0 }]);
const bindPayload = JSON.stringify([{ id: 'b1', groupId: 'g1', maxRadius: 1.5, maxPerParticle: 8, compliance: 0 }]);
const cfg = (over = {}) => ({
  gpgpuVellumEnabled: true, gpgpuVellumSolverMode: 'xpbd',
  gpgpuXpbdGoals: authored, gpgpuBindConstraints: '', ...over,
});
{
  const plain = S.buildXpbdGoalsGpuSupply(cfg(), 4);
  const withEmptyInput = S.buildXpbdGoalsGpuSupply(cfg(), 4, { positions: new Float32Array(64), membersByGroup: new Map() });
  check('no definitions: the supply is identical with and without an input',
    !!plain && !!withEmptyInput
    && JSON.stringify([...withEmptyInput.goalData]) === JSON.stringify([...plain.goalData])
    && JSON.stringify([...withEmptyInput.paramData]) === JSON.stringify([...plain.paramData])
    && withEmptyInput.goalCount === plain.goalCount);
}
{
  const positions = new Float32Array(16 * 4);
  [[0, 0, 0], [1, 0, 0], [2, 0, 0], [10, 0, 0]].forEach((p, i) => {
    positions[i * 4] = p[0]; positions[i * 4 + 1] = p[1]; positions[i * 4 + 2] = p[2];
  });
  const members = new Map([['g1', [0, 1, 2, 3]]]);
  const supply = S.buildXpbdGoalsGpuSupply(cfg({ gpgpuBindConstraints: bindPayload }), 4, { positions, membersByGroup: members });
  check('generated goals merge after the authored ones',
    !!supply && supply.goals.length === 3 && supply.goals[0].id === 'g1' && supply.goals[1].id.startsWith('bind:'));
}

// Signature behaviour.
{
  const stage1 = (c) => {
    const text = `${c.gpgpuXpbdGoals ?? ''}\n${c.gpgpuBindConstraints ?? ''}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return [4, text.length, (h >>> 0).toString(36)].join('|');
  };
  const withDefs = cfg({ gpgpuBindConstraints: bindPayload });
  check('no identity: the signature is the stage-1 string', S.xpbdGoalsSupplySignature(withDefs, 4) === stage1(withDefs));
  check('no definitions: an identity changes nothing',
    S.xpbdGoalsSupplySignature(cfg(), 4, 'x.y.z') === S.xpbdGoalsSupplySignature(cfg(), 4));
  check('definitions + identity: the signature moves with the identity',
    S.xpbdGoalsSupplySignature(withDefs, 4, 'a.b.c') !== S.xpbdGoalsSupplySignature(withDefs, 4, 'a.b.d')
    && S.xpbdGoalsSupplySignature(withDefs, 4, 'a.b.c') !== S.xpbdGoalsSupplySignature(withDefs, 4));
  check('the identity helper hashes the groups text',
    S.xpbdBindGenerationIdentity('i', 'b', '[]') !== S.xpbdBindGenerationIdentity('i', 'b', '[1]'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
