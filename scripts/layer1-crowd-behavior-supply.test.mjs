// CROWD-BEHAVIOR stage 2 — the live supply: per-particle
// behaviour multipliers (state strengths x variation)
// baked over the attribute data, and the velocity variant
// that consumes them (declaration, multiplied terms,
// sampler budget paid by the give-back ladder).
import { build } from 'esbuild';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.cb2-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'cb2-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { buildCrowdBehaviorMultipliers, crowdBehaviorSupplyStands, crowdVariationFactor } from ${JSON.stringify(join(ROOT, 'lib/gpgpuCrowdBehavior.ts'))};
export { buildVelocityFragment } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocity.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };
const near = (a, b) => Math.abs(a - b) < 1e-6;

const COUNT = 8;
const attrData = new Float32Array(COUNT * 4);
for (let i = 0; i < COUNT; i++) attrData[i * 4] = i % 2; // slot 0 alternates 0 / 1
const states = JSON.stringify({
  states: [
    { name: 'hunt', pursue: 2, evade: 0, meander: 0.5 },
    { name: 'calm', pursue: 0, evade: 0, meander: 1 },
  ],
  transitions: [],
});
const groups = JSON.stringify([
  { id: 'g1', name: 'G1', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } }, behaviorState: 'hunt' },
]);

// Stands / does not stand.
ok(!M.crowdBehaviorSupplyStands({ gpgpuCrowdStates: '', gpgpuCrowdVariation: 0, gpgpuGroupsData: '' }), 'no assignment and no variation: supply down');
ok(M.crowdBehaviorSupplyStands({ gpgpuCrowdStates: states, gpgpuCrowdVariation: 0, gpgpuGroupsData: groups }), 'a resolvable assignment stands the supply');
ok(M.crowdBehaviorSupplyStands({ gpgpuCrowdStates: '', gpgpuCrowdVariation: 0.5, gpgpuGroupsData: '' }), 'variation alone stands the supply');
ok(!M.crowdBehaviorSupplyStands({ gpgpuCrowdStates: states, gpgpuCrowdVariation: 0, gpgpuGroupsData: JSON.stringify([{ id: 'g9', name: 'G9', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } }, behaviorState: 'missing' }]) }), 'an assignment to an unknown state does not stand');

// Multipliers: assigned (odd) get the state strengths,
// unassigned (even) keep (1,1,1).
{
  const m = M.buildCrowdBehaviorMultipliers({ gpgpuCrowdStates: states, gpgpuCrowdVariation: 0, gpgpuGroupsData: groups }, attrData, COUNT);
  ok(!!m && m.length === COUNT * 4, 'multiplier bake exists at pool size');
  ok(near(m[0], 1) && near(m[1], 1) && near(m[2], 1), 'unassigned particle keeps (1,1,1)');
  ok(near(m[4], 2) && near(m[5], 0) && near(m[6], 0.5), 'assigned particle takes the state strengths (2,0,0.5)', `${m[4]},${m[5]},${m[6]}`);
  ok(near(m[7], 1), 'alpha lane is 1');
}

// Variation scales every multiplier by the per-particle
// factor.
{
  const v = 0.5;
  const m = M.buildCrowdBehaviorMultipliers({ gpgpuCrowdStates: states, gpgpuCrowdVariation: v, gpgpuGroupsData: groups }, attrData, COUNT);
  const f0 = M.crowdVariationFactor(0, v);
  const f1 = M.crowdVariationFactor(1, v);
  ok(near(m[0], f0) && near(m[2], f0), 'unassigned multipliers carry the variation factor');
  ok(near(m[4], 2 * f1) && near(m[6], 0.5 * f1), 'assigned multipliers carry state x variation');
}

// First assignment in authoring order wins.
{
  const two = JSON.stringify([
    { id: 'g1', name: 'G1', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } }, behaviorState: 'hunt' },
    { id: 'g2', name: 'G2', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } }, behaviorState: 'calm' },
  ]);
  const m = M.buildCrowdBehaviorMultipliers({ gpgpuCrowdStates: states, gpgpuCrowdVariation: 0, gpgpuGroupsData: two }, attrData, COUNT);
  ok(near(m[4], 2), 'first assignment wins over a later overlapping one');
}

// Shader variant: declaration + multiplied terms, and
// the sampler budget stays on the floor.
const count = (frag) => (frag.match(/uniform\s+sampler(?:2D|3D)\s+\w+\s*;/g) || []).length;
const frag = (opts) => M.buildVelocityFragment('', undefined, opts);
{
  const f = frag({ crowdBehavior: true });
  ok(f.includes('uniform sampler2D uCrowdBehaviorTex;'), 'variant declares the supply sampler');
  ok(f.includes('vec3 crowdMult = texture2D(uCrowdBehaviorTex, vUv).rgb;'), 'variant samples the multipliers once');
  ok(f.includes('uParticleLifePursue * crowdMult.r * pc - uParticleLifeEvade * crowdMult.g * ec'), 'pursue / evade terms are multiplied');
  ok(f.includes('uParticleLifeMeanderAmount * crowdMult.b * uDelta * 30.0'), 'meander term is multiplied');
  ok(count(f) === 16, 'crowd behaviour alone measures 16 units', String(count(f)));
  ok(count(frag({ crowdBehavior: true, particleRulesLive: true })) === 16, 'crowd behaviour + live measures 16 units');
  ok(count(frag({ crowdBehavior: true, flowForce: true })) === 16, 'crowd behaviour + flow measures 16 units');
  const base = frag({});
  ok(!base.includes('uCrowdBehaviorTex') && !base.includes('crowdMult'), 'no variant, no supply in the shader');
  ok(frag({ crowdBehavior: false }) === base, 'explicit false is the default build');
}

console.log(`layer1-crowd-behavior-supply: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
