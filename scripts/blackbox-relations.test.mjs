// Dedicated tests for BLACKBOX-RELATIONS (unit A3):
// rule sets + set references, and group relations.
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

const RS = await loadFile('lib/gpgpuRuleSets.ts');
const RULES = await loadFile('lib/gpgpuParticleRules.ts');
const GR = await loadFile('lib/gpgpuGroupRelations.ts');

const mkRule = (id, actionType = 'kill', enabled = true) => ({
  id, enabled, target: { type: 'all' }, condition: '',
  action: actionType === 'kill' ? { type: 'kill' } : { type: 'vel-scale', factor: 0.5 },
});

// --- sets document ---
const SETS_DOC = JSON.stringify({
  sets: [
    { name: '基本', rules: [mkRule('s1'), mkRule('s2', 'vel-scale')] },
    { name: '空', rules: [] },
    { name: '基本', rules: [mkRule('dup')] },
    { name: '壊', rules: [{ id: 'x' }] },
  ],
});
const sets = RS.parseRuleSets(SETS_DOC);
check('sets parse: duplicate names drop, first wins', sets.length === 3 && sets[0].rules.length === 2);
check('sets parse: broken rules drop inside a set', sets[2].rules.length === 0);
check('sets serialize round-trips', JSON.stringify(RS.parseRuleSets(RS.serializeRuleSets(sets))) === JSON.stringify(sets));
check('empty sets serialize to empty', RS.serializeRuleSets([]) === '' && RS.parseRuleSets('') .length === 0);

// --- entries ---
const LIST_DOC = JSON.stringify([mkRule('a'), { set: '基本' }, mkRule('b', 'vel-scale', false)]);
const entries = RS.parseRuleListEntries(LIST_DOC);
check('entries keep order and refs', entries.length === 3 && RS.isRuleSetRef(entries[1]) && entries[1].set === '基本');
check('entries serialize round-trips', RS.serializeRuleListEntries(entries) === LIST_DOC);
check('plain list entries equal the plain parse', JSON.stringify(RS.parseRuleListEntries(JSON.stringify([mkRule('a')]))) === JSON.stringify(RULES.parseParticleRules(JSON.stringify([mkRule('a')]))));

// --- expansion + resolution ---
const resolved = RS.resolveParticleRulesWithSets(LIST_DOC, SETS_DOC);
check('refs expand in place', resolved.map((r) => r.id).join(',') === 'a,s1,s2');
check('disabled rules stay out after expansion', !resolved.some((r) => r.id === 'b'));
const unknown = RS.resolveParticleRulesWithSets(JSON.stringify([{ set: '無い' }, mkRule('a')]), SETS_DOC);
check('unknown set expands to nothing', unknown.length === 1 && unknown[0].id === 'a');
const dupAcross = RS.resolveParticleRulesWithSets(JSON.stringify([{ set: '基本' }, mkRule('s1', 'vel-scale')]), SETS_DOC);
check('ids dedupe first-wins across the expansion', dupAcross.filter((r) => r.id === 's1').length === 1 && dupAcross.find((r) => r.id === 's1').action.type === 'kill');
check('no sets anywhere = the plain resolution', JSON.stringify(RS.resolveParticleRulesWithSets(LIST_DOC, '')) === JSON.stringify(RULES.resolveParticleRules(JSON.stringify([mkRule('a'), mkRule('b', 'vel-scale', false)]))));
check('standing checks see through refs', RS.hasEffectiveRulesWithSets(JSON.stringify([{ set: '基本' }]), SETS_DOC) === true
  && RS.hasEffectiveRulesWithSets(JSON.stringify([{ set: '無い' }]), SETS_DOC) === false
  && RS.particleRulesHaveActionWithSets(JSON.stringify([{ set: '基本' }]), 'vel-scale', SETS_DOC) === true
  && RS.particleRulesHaveActionWithSets(JSON.stringify([{ set: '基本' }]), 'color', SETS_DOC) === false);

// --- group relations ---
const GROUPS = [
  { id: 'g1', name: '狼', source: { kind: 'all' }, behaviorState: 'hunt' },
  { id: 'g2', name: '羊', source: { kind: 'all' }, behaviorState: 'graze' },
  { id: 'g3', name: '鳥', source: { kind: 'all' } },
];
const REL_DOC = JSON.stringify([
  { from: 'g1', to: 'g2', kind: 'predation' },
  { from: 'g1', to: 'g2', kind: 'pursue' },
  { from: 'g1', to: 'g2', kind: 'pursue' },
  { from: 'g1', to: 'g1', kind: 'exclude' },
  { from: 'g1', to: 'ghost', kind: 'exclude' },
  { from: 'g2', to: 'g3', kind: 'evade' },
  { from: 'g2', to: 'g3', kind: 'bogus' },
]);
check('relations parse drops bad kinds', GR.parseGroupRelations(REL_DOC).length === 6);
const resolvedRel = GR.resolveGroupRelations(REL_DOC, GROUPS);
check('resolution drops self, unknown and duplicates', resolvedRel.length === 3);
check('predation resolves to the predation house', resolvedRel[0].house === 'predation' && resolvedRel[0].fromName === '狼');
check('pursue resolves to the crowd house with states', resolvedRel[1].house === 'crowd' && resolvedRel[1].fromState === 'hunt' && resolvedRel[1].toState === 'graze');
check('evade without a state keeps null states', resolvedRel[2].house === 'crowd' && resolvedRel[2].toState === null);
check('relations serialize round-trips', GR.serializeGroupRelations(GR.parseGroupRelations(REL_DOC)) === JSON.stringify(GR.parseGroupRelations(REL_DOC)));
check('empty relations are empty', GR.parseGroupRelations('').length === 0 && GR.serializeGroupRelations([]) === '');

console.log(`\nblackbox-relations: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
