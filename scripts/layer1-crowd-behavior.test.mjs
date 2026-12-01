// Layer-1 test: crowd unit 2 (behaviour generalisation)
// — the pinned target selection picks the nearest visible
// candidate of the role's species class and respects the
// vision cone; the default state definition reproduces
// the legacy fixed set; transitions evaluate
// deterministically in authoring order; the group
// reference and the variation factor behave as placed.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'crowd-behavior-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.crowd-behavior-entry.ts'), `
export {
  selectBehaviorTarget, parseCrowdBehavior, serializeCrowdBehavior,
  resolveCrowdState, evaluateCrowdTransition, crowdStateForGroup,
  crowdVariationFactor, DEFAULT_CROWD_BEHAVIOR,
} from '${ROOT}/lib/gpgpuCrowdBehavior';
export { parseGpgpuGroups } from '${ROOT}/lib/gpgpuGroups';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.crowd-behavior-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};

const OPTS = { pursue: 1, evade: 1, visionRange: 0, visionAngleDeg: 360, meanderAmount: 0, meanderScale: 1 };

// ── Target selection (the pinned semantics) ────────────
{
  const self = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 1, y: 0, z: 0 }, species: 0 };
  // Species chain with n = 3: species 0 preys on 1, flees 2.
  const others = [
    { pos: { x: 30, y: 0, z: 0 }, species: 1 },
    { pos: { x: 10, y: 0, z: 0 }, species: 1 },
    { pos: { x: 5, y: 0, z: 0 }, species: 2 },
    { pos: { x: 3, y: 0, z: 0 }, species: 0 },
  ];
  ok(M.selectBehaviorTarget(self, others, 3, 50, OPTS, 'pursue') === 1,
    'pursue selects the NEAREST visible prey (index 1 at distance 10, not 30)');
  ok(M.selectBehaviorTarget(self, others, 3, 50, OPTS, 'evade') === 2,
    'evade selects the nearest visible predator');
  const narrow = { ...OPTS, visionAngleDeg: 60 };
  const behind = [
    { pos: { x: -10, y: 0, z: 0 }, species: 1 },
    { pos: { x: 20, y: 0, z: 0 }, species: 1 },
  ];
  ok(M.selectBehaviorTarget(self, behind, 3, 50, narrow, 'pursue') === 1,
    'the vision cone excludes the prey behind; the one ahead is selected');
  ok(M.selectBehaviorTarget(self, behind, 3, 50, OPTS, 'pursue') === 0,
    'with a full-circle angle the nearer prey behind is selected');
  ok(M.selectBehaviorTarget(self, others, 3, 8, OPTS, 'pursue') === -1,
    'outside the interaction radius there is no target');
  const still = { ...self, vel: { x: 0, y: 0, z: 0 } };
  ok(M.selectBehaviorTarget(still, behind, 3, 50, narrow, 'pursue') === 0,
    'a stationary particle has no cone gate (the nearer prey is selected)');
}

// ── State definitions ──────────────────────────────────
{
  const d = M.parseCrowdBehavior('');
  ok(JSON.stringify(d) === JSON.stringify(M.DEFAULT_CROWD_BEHAVIOR),
    'an empty key resolves to the default definition (the legacy fixed set)');
  ok(d.states.map((s) => s.name).join(',') === 'wander,pursue,evade'
    && M.resolveCrowdState(d, 'pursue').pursue === 1
    && M.resolveCrowdState(d, 'wander').meander === 1,
    'the default definition carries the three legacy modes');
  ok(M.parseCrowdBehavior('{bad').states.length === 3, 'a malformed payload falls back to the default definition');
  const custom = M.parseCrowdBehavior(JSON.stringify({
    states: [
      { name: 'calm', pursue: 0, evade: 0, meander: 0.5 },
      { name: 'hunt', pursue: 2, evade: 0, meander: 0 },
    ],
    transitions: [
      { from: 'calm', to: 'hunt', metric: 'preyNear', op: '<', value: 5 },
      { from: 'hunt', to: 'calm', metric: 'preyNear', op: '>', value: 20 },
      { from: '*', to: 'calm', metric: 'reset', op: '==', value: 1 },
    ],
  }));
  ok(custom.states.length === 2 && custom.transitions.length === 3, 'a custom definition parses');
  ok(M.evaluateCrowdTransition(custom, 'calm', { preyNear: 3 }) === 'hunt', 'a firing transition moves the state');
  ok(M.evaluateCrowdTransition(custom, 'calm', { preyNear: 10 }) === 'calm', 'no firing transition keeps the state');
  ok(M.evaluateCrowdTransition(custom, 'hunt', { preyNear: 25 }) === 'calm', 'the reverse transition fires on its own condition');
  ok(M.evaluateCrowdTransition(custom, 'hunt', {}) === 'hunt', 'an unsupplied metric never fires');
  ok(M.evaluateCrowdTransition(custom, 'hunt', { reset: 1 }) === 'calm', 'a wildcard transition fires from any state');
  const round = M.parseCrowdBehavior(M.serializeCrowdBehavior(custom));
  ok(JSON.stringify(round) === JSON.stringify(custom), 'the definition round-trips');
}

// ── Group reference + variation ────────────────────────
{
  const pred = { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } };
  const groups = M.parseGpgpuGroups(JSON.stringify([
    { id: 'g1', name: 'Flock', source: pred, behaviorState: 'hunt' },
    { id: 'g2', name: 'Plain', source: pred },
  ]));
  ok(M.crowdStateForGroup(groups, 'g1') === 'hunt', 'a group assigns its behaviour state by reference');
  ok(M.crowdStateForGroup(groups, 'g2') === null && M.crowdStateForGroup(groups, 'nope') === null,
    'groups without the reference (and unknown groups) assign nothing');
  ok(M.crowdVariationFactor(5, 0) === 1, 'variation 0 is exactly 1 for every particle');
  const f1 = M.crowdVariationFactor(5, 0.5);
  const f2 = M.crowdVariationFactor(6, 0.5);
  ok(f1 >= 0.5 && f1 <= 1.5 && f1 !== f2, 'the variation factor is per-particle, bounded by the spread, and deterministic');
  ok(M.crowdVariationFactor(5, 0.5) === f1, 'the same index always yields the same factor');
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuCrowdStates === '' && d.gpgpuCrowdVariation === 0, 'the defaults are the legacy set / no variation');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
