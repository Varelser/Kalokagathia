/**
 * U2-2 group force house (86-line plan phase 2): standalone
 * node test.
 *
 * Pins:
 *  1 the declaration grammar extension: 'attract' / 'repel' /
 *    'collide' parse alongside the existing kinds, the
 *    optional weight is kept clamped to [-1, 1] and round-trips
 *    through serialize; unknown kinds still drop.
 *  2 the resolution mouth: the new kinds resolve toward the
 *    'force' house, every relation reports its species pair,
 *    a group without a species assignment reports null, and
 *    unknown groups / self-relations / duplicates still drop.
 *  3 the species correspondence field on group definitions:
 *    an integer in [0, 6) is kept, anything else drops, and
 *    the field round-trips through serialize.
 *  4 the pair tables: attract adds, repel subtracts, ordered
 *    sums clamp to [-1, 1], collide stands as a flag, pairs
 *    that cancel reach exactly 0, species-less relations are
 *    skipped and counted, other houses' relations are ignored.
 *  5 the force law (CPU twin): undeclared pairs are exactly 0
 *    at every r; the mid band peaks at r = (1 + beta) / 2 with
 *    the pair weight; the beta edge is continuous; collide
 *    deepens the short-range exclusion; the vector twin pulls
 *    toward an attracting candidate and pushes off a
 *    colliding one.
 *  6 the config resolution: the four keys resolve at their
 *    defaults (off / 1 / 60 / 1) with clamps, and the activity
 *    predicate needs the enable key AND a declared pair.
 *  7 the shader wiring: the stock velocity fragment keeps its
 *    identity and contains no group-force text; the variant
 *    declares the uniform set exactly once, spends no extra
 *    sampler, and the chunk lands exactly once; 'group-force'
 *    is the last force-order name and a user order can place
 *    it.
 *  8 key registration: the four keys sit at their defaults in
 *    the product defaults (the derived key set / fingerprint
 *    chain itself is pinned by validate-keys).
 */
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u22-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const occurrences = (s, sub) => s.split(sub).length - 1;
const samplerCount = (s) => (s.match(/uniform sampler[23]D /g) || []).length;

await build({
  stdin: {
    contents: `
      export { parseGroupRelations, serializeGroupRelations, resolveGroupRelations, GROUP_RELATION_HOUSES } from './lib/gpgpuGroupRelations.ts';
      export { parseGpgpuGroups, serializeGpgpuGroups } from './lib/gpgpuGroups.ts';
      export { buildGroupForceTables, resolveGroupForceTables, flattenGroupForceCollide, groupForcePairScalar, groupForceOnParticle, resolveGroupForce, groupForceActive, GROUP_FORCE_BETA } from './lib/gpgpuGroupForce.ts';
      export { GPGPU_FORCE_CHUNK_NAMES, normalizeGpgpuForceOrder } from './lib/gpgpuForceOrder.ts';
      export { SIM_VEL_FRAG, buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { buildVelocityPreamble } from './components/gpgpuShaderSimulationVelocityPreamble.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT,
    sourcefile: 'u2-2-group-force-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  outfile: BUNDLE,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
});
const {
  parseGroupRelations, serializeGroupRelations, resolveGroupRelations, GROUP_RELATION_HOUSES,
  parseGpgpuGroups, serializeGpgpuGroups,
  buildGroupForceTables, resolveGroupForceTables, flattenGroupForceCollide,
  groupForcePairScalar, groupForceOnParticle, resolveGroupForce, groupForceActive, GROUP_FORCE_BETA,
  GPGPU_FORCE_CHUNK_NAMES, normalizeGpgpuForceOrder,
  SIM_VEL_FRAG, buildVelocityFragment, buildVelocityPreamble,
  APP_STATE_DEFAULT_GPGPU,
} = await import(pathToFileURL(BUNDLE).href);

// --- fixtures -------------------------------------------------------------
const GROUPS = JSON.stringify([
  { id: 'wolves', name: 'Wolves', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } }, particleLifeSpecies: 0 },
  { id: 'sheep', name: 'Sheep', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } }, particleLifeSpecies: 1 },
  { id: 'rocks', name: 'Rocks', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } } },
]);
const defs = parseGpgpuGroups(GROUPS);

// --- 3 (species field first: the resolution pins build on it) -------------
check('species field: integer in range is kept', defs[0].particleLifeSpecies === 0 && defs[1].particleLifeSpecies === 1);
check('species field: absent stays absent', defs[2].particleLifeSpecies === undefined);
const badDefs = parseGpgpuGroups(JSON.stringify([
  { id: 'a', name: 'A', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } }, particleLifeSpecies: 6 },
  { id: 'b', name: 'B', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } }, particleLifeSpecies: -1 },
  { id: 'c', name: 'C', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } }, particleLifeSpecies: 1.5 },
  { id: 'd', name: 'D', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } }, particleLifeSpecies: '2' },
]));
check('species field: out-of-range / fractional / non-number drop',
  badDefs.every((d) => d.particleLifeSpecies === undefined), JSON.stringify(badDefs));
check('species field: serialize round-trips',
  parseGpgpuGroups(serializeGpgpuGroups(defs))[0].particleLifeSpecies === 0);

// --- 1 declaration grammar -------------------------------------------------
const decls = parseGroupRelations(JSON.stringify([
  { from: 'wolves', to: 'sheep', kind: 'attract', weight: 0.5 },
  { from: 'sheep', to: 'wolves', kind: 'repel' },
  { from: 'wolves', to: 'rocks', kind: 'collide' },
  { from: 'wolves', to: 'sheep', kind: 'predation' },
  { from: 'wolves', to: 'sheep', kind: 'explode' },
  { from: 'wolves', to: 'sheep', kind: 'attract', weight: 7 },
]));
check('grammar: force kinds parse, unknown kind drops', decls.length === 5, `${decls.length}`);
check('grammar: weight kept and clamped', decls[0].weight === 0.5 && decls[4].weight === 1);
check('grammar: absent weight stays absent', decls[1].weight === undefined && decls[2].weight === undefined);
check('grammar: serialize round-trips with weight',
  JSON.stringify(parseGroupRelations(serializeGroupRelations(decls))) === JSON.stringify(decls));

// --- 2 resolution mouth ----------------------------------------------------
const RELS = JSON.stringify([
  { from: 'wolves', to: 'sheep', kind: 'attract', weight: 0.5 },
  { from: 'sheep', to: 'wolves', kind: 'repel', weight: 0.25 },
  { from: 'wolves', to: 'rocks', kind: 'collide' },
  { from: 'wolves', to: 'sheep', kind: 'predation' },
  { from: 'wolves', to: 'ghost', kind: 'attract' },
  { from: 'wolves', to: 'wolves', kind: 'attract' },
  { from: 'wolves', to: 'sheep', kind: 'attract', weight: 0.9 },
]);
const resolved = resolveGroupRelations(RELS, defs);
check('resolution: unknown / self / duplicate drop', resolved.length === 4, `${resolved.length}`);
check('resolution: force kinds resolve to the force house',
  resolved.slice(0, 3).every((r) => r.house === 'force') && GROUP_RELATION_HOUSES.attract === 'force'
  && GROUP_RELATION_HOUSES.repel === 'force' && GROUP_RELATION_HOUSES.collide === 'force');
check('resolution: species pair reported', resolved[0].fromSpecies === 0 && resolved[0].toSpecies === 1);
check('resolution: species-less side reports null', resolved[2].fromSpecies === 0 && resolved[2].toSpecies === null);
check('resolution: existing houses unchanged', resolved[3].house === 'predation');

// --- 4 pair tables -----------------------------------------------------------
const tables = buildGroupForceTables(resolved);
check('tables: attract adds its weight', tables.weights[1] === 0.5);
check('tables: repel subtracts its weight', tables.weights[1 * 6 + 0] === -0.25);
check('tables: species-less collide is skipped and counted', tables.skipped === 1 && tables.pairs === 2);
check('tables: collide flatten is float flags', (() => {
  const t2 = resolveGroupForceTables(GROUPS, JSON.stringify([{ from: 'wolves', to: 'sheep', kind: 'collide' }]));
  const flat = flattenGroupForceCollide(t2);
  return t2.collide[1] === 1 && flat[1] === 1 && t2.pairs === 1;
})());
check('tables: ordered sums clamp to [-1, 1]', (() => {
  const t3 = resolveGroupForceTables(GROUPS, JSON.stringify([
    { from: 'wolves', to: 'sheep', kind: 'attract', weight: 0.8 },
    { from: 'wolves', to: 'sheep', kind: 'attract', weight: 0.8 },
  ]));
  // duplicate (from,to,kind) drops at resolution, so use two kinds:
  const t4 = resolveGroupForceTables(GROUPS, JSON.stringify([
    { from: 'wolves', to: 'sheep', kind: 'attract', weight: 0.8 },
    { from: 'wolves', to: 'sheep', kind: 'repel', weight: -0.8 },
  ]));
  return approx(t3.weights[1], 0.8) && t4.weights[1] === 1;
})());
check('tables: cancelling declarations reach exactly 0 and no pair', (() => {
  const t5 = resolveGroupForceTables(GROUPS, JSON.stringify([
    { from: 'wolves', to: 'sheep', kind: 'attract', weight: 0.5 },
    { from: 'wolves', to: 'sheep', kind: 'repel', weight: 0.5 },
  ]));
  return t5.weights[1] === 0 && t5.pairs === 0;
})());

// --- 5 force law -------------------------------------------------------------
check('law: undeclared pair is exactly 0 at every r',
  [0, 0.1, 0.29, 0.3, 0.65, 0.99].every((r) => groupForcePairScalar(0, false, r, 1) === 0));
check('law: mid band peaks at r = (1 + beta) / 2 with the weight',
  approx(groupForcePairScalar(0.8, false, (1 + GROUP_FORCE_BETA) / 2, 1), 0.8));
check('law: beta edge is continuous (band opens at 0)',
  approx(groupForcePairScalar(0.8, false, GROUP_FORCE_BETA, 1), 0));
check('law: contact repulsion is -1 without collide, deeper with collide',
  groupForcePairScalar(0.5, false, 0, 1) === -1 && approx(groupForcePairScalar(0, true, 0, 1), -2));
check('law: collide adds nothing in the mid band',
  approx(groupForcePairScalar(0.5, true, 0.65, 1), groupForcePairScalar(0.5, false, 0.65, 1)));
check('law: out-of-range r is 0', groupForcePairScalar(1, true, 1, 1) === 0 && groupForcePairScalar(1, true, -0.5, 1) === 0);
check('law: vector twin attracts toward the candidate', (() => {
  const t = resolveGroupForceTables(GROUPS, JSON.stringify([{ from: 'wolves', to: 'sheep', kind: 'attract' }]));
  const f = groupForceOnParticle({ x: 0, y: 0, z: 0 }, 0, [{ x: 39, y: 0, z: 0, species: 1 }], t, 60, 1);
  return f[0] > 0 && f[1] === 0 && f[2] === 0;
})());
check('law: vector twin ignores undeclared species and out-of-radius candidates', (() => {
  const t = resolveGroupForceTables(GROUPS, JSON.stringify([{ from: 'wolves', to: 'sheep', kind: 'attract' }]));
  const f = groupForceOnParticle({ x: 0, y: 0, z: 0 }, 0, [
    { x: 39, y: 0, z: 0, species: 2 },
    { x: 600, y: 0, z: 0, species: 1 },
  ], t, 60, 1);
  return f[0] === 0 && f[1] === 0 && f[2] === 0;
})());

// --- 6 config resolution -------------------------------------------------------
const res0 = resolveGroupForce({});
check('config: defaults resolve (1 / 60 / 1)', res0.strength === 1 && res0.radius === 60 && res0.collideStrength === 1);
const resClamp = resolveGroupForce({ gpgpuGroupForceStrength: 99, gpgpuGroupForceRadius: 0, gpgpuGroupForceCollideStrength: -2 });
check('config: clamps hold', resClamp.strength === 3 && resClamp.radius === 1 && resClamp.collideStrength === 0);
const baseCfg = { gpgpuGroupsData: GROUPS, gpgpuGroupRelations: JSON.stringify([{ from: 'wolves', to: 'sheep', kind: 'attract' }]) };
check('config: active needs enable + a declared pair',
  groupForceActive({ ...baseCfg, gpgpuGroupForceEnabled: true }) === true
  && groupForceActive({ ...baseCfg, gpgpuGroupForceEnabled: false }) === false
  && groupForceActive({ gpgpuGroupForceEnabled: true, gpgpuGroupsData: GROUPS, gpgpuGroupRelations: '' }) === false
  && groupForceActive({ gpgpuGroupForceEnabled: true, gpgpuGroupsData: GROUPS, gpgpuGroupRelations: JSON.stringify([{ from: 'wolves', to: 'rocks', kind: 'attract' }]) }) === false);

// --- 7 shader wiring -------------------------------------------------------------
const stock = buildVelocityFragment('');
check('shader: stock velocity fragment keeps its identity', stock === SIM_VEL_FRAG);
check('shader: stock contains no group-force text', !stock.includes('uGroupForce') && !stock.includes('Group force house'));
const variant = buildVelocityFragment('', undefined, { groupForce: true });
check('shader: variant declares the uniform set exactly once',
  occurrences(variant, 'uniform float uGroupForceMatrix[36];') === 1
  && occurrences(variant, 'uniform float uGroupForceCollide[36];') === 1
  && occurrences(variant, 'uGroupForceEnabled') >= 2);
check('shader: variant chunk lands exactly once', occurrences(variant, 'gfForce * uGroupForceStrength') === 1);
check('shader: variant spends no extra sampler', samplerCount(variant) === samplerCount(stock),
  `${samplerCount(variant)} vs ${samplerCount(stock)}`);
check('shader: preamble without the option has no group-force uniforms',
  !buildVelocityPreamble().includes('uGroupForce'));
check('order: group-force is the last chunk name',
  GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 1] === 'group-force');
check('order: default order ends with group-force, user order can place it',
  normalizeGpgpuForceOrder('').at(-1) === 'group-force'
  && normalizeGpgpuForceOrder('group-force,particle-life')[0] === 'group-force');

// --- 8 key registration -----------------------------------------------------------
check('keys: defaults in the product defaults',
  APP_STATE_DEFAULT_GPGPU.gpgpuGroupForceEnabled === false
  && APP_STATE_DEFAULT_GPGPU.gpgpuGroupForceStrength === 1
  && APP_STATE_DEFAULT_GPGPU.gpgpuGroupForceRadius === 60
  && APP_STATE_DEFAULT_GPGPU.gpgpuGroupForceCollideStrength === 1);

unlinkSync(BUNDLE);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
