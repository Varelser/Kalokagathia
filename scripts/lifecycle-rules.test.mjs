// Dedicated tests for LIFECYCLE-DEMON (unit A2): the
// lifecycle document, its translation into live rules, the
// merge discipline, and the REP standing predicate.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const LC = await loadFile('lib/gpgpuLifecycleRules.ts');
const LIVE = await loadFile('lib/gpgpuParticleRulesLive.ts');

const DEF = {
  birth: { condition: 'age < 0.05', action: { type: 'set-state', state: 1 } },
  life: null,
  death: { condition: '', action: { type: 'kill' } },
  daemons: [
    { kind: 'age', mode: 'above', threshold: 0.9 },
    { kind: 'density', mode: 'below', threshold: 0.05 },
    { kind: 'speed', mode: 'above', threshold: 30 },
  ],
};
const DOC = JSON.stringify(DEF);

// --- document discipline ---
check('empty is no definition', LC.parseLifecycle('') === null && LC.parseLifecycle(undefined) === null);
check('garbage is no definition', LC.parseLifecycle('{oops') === null && LC.parseLifecycle('[]') === null);
const parsed = LC.parseLifecycle(DOC);
check('document parses', parsed !== null && parsed.birth?.action.type === 'set-state' && parsed.daemons.length === 3);
check('serialize round-trips', JSON.stringify(LC.parseLifecycle(LC.serializeLifecycle(parsed))) === JSON.stringify(parsed));
check('serialize of nothing is empty', LC.serializeLifecycle(null) === '' && LC.serializeLifecycle({ birth: null, life: null, death: null, daemons: [] }) === '');
const broken = LC.parseLifecycle(JSON.stringify({
  birth: { condition: '', action: { type: 'nonsense' } },
  death: { condition: '', action: { type: 'kill' } },
  daemons: [{ kind: 'age', mode: 'above', threshold: 1 }, { kind: 'bogus', mode: 'above', threshold: 1 }, { kind: 'age', mode: 'sideways', threshold: 1 }],
}));
check('broken stage and daemon rows drop individually', broken !== null && broken.birth === null && broken.death !== null && broken.daemons.length === 1);

// --- translation into live rules ---
const rules = LC.buildLifecycleRules(parsed);
check('stages and daemons become rules', rules.length === 5);
check('stage ids are the reserved ones', rules[0].id === 'lifecycle-birth' && rules[1].id === 'lifecycle-death');
check('daemon ids are indexed', rules[2].id === 'lifecycle-daemon-0' && rules[4].id === 'lifecycle-daemon-2');
check('daemon conditions are synthesized', rules[2].condition === 'age > 0.9' && rules[3].condition === 'den < 0.05' && rules[4].condition === 'vel > 30');
check('daemon action is kill', rules.every((r, i) => i < 2 || r.action.type === 'kill'));
check('every built rule validates in the live grammar', rules.every((r) => LIVE.validateLiveParticleRule(r) !== null));
check('daemon rules classify live', (() => {
  const cls = LIVE.classifyLiveRules([rules[2]], { names: [], names2: [], groupDefs: [], densityAvailable: true });
  return cls[0]?.route === 'live';
})());
check('no definition builds no rules', LC.buildLifecycleRules(null).length === 0 && LC.buildLifecycleRules(LC.parseLifecycle('')).length === 0);

// --- merge discipline (predation precedent) ---
const userRules = LIVE.parseLiveParticleRules(JSON.stringify([
  { id: 'mine', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } },
]));
const merged = LC.mergeLifecycleRules(userRules, { gpgpuLifecycle: DOC });
check('user rules first, lifecycle appended', merged.length === 6 && merged[0].id === 'mine' && merged[1].id === 'lifecycle-birth');
const owned = LC.mergeLifecycleRules(
  LIVE.parseLiveParticleRules(JSON.stringify([
    { id: 'lifecycle-birth', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } },
  ])),
  { gpgpuLifecycle: DOC },
);
check('a user-owned lifecycle id is not duplicated', owned.filter((r) => r.id === 'lifecycle-birth').length === 1 && owned.length === 5);
const untouched = LC.mergeLifecycleRules(userRules, { gpgpuLifecycle: '' });
check('no definition leaves the list unchanged', untouched.length === 1 && untouched[0].id === 'mine');

// --- the composed resolver + standing predicate ---
const resolved = LC.resolveLiveRulesWithLifecycle({
  gpgpuParticleRulesLive: JSON.stringify([{ id: 'mine', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } }]),
  gpgpuLifecycle: DOC,
});
check('resolver composes user + lifecycle', resolved.length === 6 && resolved.some((r) => r.id === 'lifecycle-daemon-1'));
const OPTS = { names: [], names2: [], groupDefs: [], densityAvailable: true };
check('standing: false without a definition', LC.lifecycleRepStands({ gpgpuLifecycle: '' }, OPTS) === false);
check('standing: true with a definition', LC.lifecycleRepStands({ gpgpuLifecycle: DOC }, OPTS) === true);

console.log(`\nlifecycle-rules: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
