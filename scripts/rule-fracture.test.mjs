// Dedicated tests for RULE-FRACTURE (unit A1): the baked
// grammar gains the fracture action; the bake evaluation
// collects the matched set; the set joins the existing
// fracture composition. No fracture rule = byte-identical.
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

const R = await loadFile('lib/gpgpuParticleRules.ts');
const F = await loadFile('lib/gpgpuLiveFracture.ts');

const ATTR = new Float32Array([
  0.9, 0.1, 0.0, 0.7,
  0.2, 0.9, 0.0, 0.3,
  0.6, 0.6, 0.0, 0.5,
  0.1, 0.2, 0.0, 0.9,
]);
const POS = new Float32Array([
  0, 0, 0, 0,
  3, 0, 0, 5,
  0, 4, 0, 10,
  0, 0, 1, 2.5,
]);
const VEL = new Float32Array([
  3, 0, 0, 0,
  0, 0, 0, 0,
  1, 0, 0, 0,
  0, 2, 0, 0,
]);
const NAMES = ['a', 'b', 'c', 'd'];
const NAMES2 = ['i', 'j', 'k', 'l'];
const apply = (rules, extra = {}) => R.applyParticleRulesToBake({
  rules, groupDefs: [], attrData: ATTR, count: 4,
  names: NAMES, names2: NAMES2, posData: POS, velData: VEL,
  ageMax: 10, bounceRadius: 5, colorSlots: null, ...extra,
});
const rule = (over) => ({
  id: 'r1', enabled: true, target: { type: 'all' }, condition: '',
  action: { type: 'fracture' }, ...over,
});
const setOf = (s) => [...s].sort((x, y) => x - y).join(',');

// --- vocabulary: parse / validate / serialize ---
const doc = JSON.stringify([rule({})]);
const parsed = R.parseParticleRules(doc);
check('fracture rule parses', parsed.length === 1 && parsed[0].action.type === 'fracture');
check('serialize round-trips', R.parseParticleRules(R.serializeParticleRules(parsed))[0]?.action.type === 'fracture');
check('validate accepts fracture', R.validateParticleRule({ id: 'x', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'fracture' } }) !== null);
check('haveAction sees fracture', R.particleRulesHaveAction(doc, 'fracture') === true
  && R.particleRulesHaveAction(JSON.stringify([rule({ action: { type: 'kill' } })]), 'fracture') === false);

// --- the bake evaluation collects the matched set ---
{
  const sink = new Set();
  const out = apply([rule({})], { fractureSet: sink });
  check('unconditional fracture matches all', setOf(sink) === '0,1,2,3');
  check('bake still produced', out !== null);
}
{
  const sink = new Set();
  apply([rule({ condition: 'a > 0.5' })], { fractureSet: sink });
  check('condition restricts the set', setOf(sink) === '0,2');
}
{
  const sink = new Set();
  apply([rule({ enabled: false })], { fractureSet: sink });
  check('disabled rule contributes nothing (and no bake)', sink.size === 0);
}
{
  const sink = new Set();
  apply([rule({ condition: 'a > 0.5' }), rule({ id: 'r2', condition: 'a < 0.3' })], { fractureSet: sink });
  check('two fracture rules union', setOf(sink) === '0,1,2,3');
}

// --- fracture does not touch the slot-3 mask ---
{
  const withFracture = apply([rule({})], { fractureSet: new Set() });
  const withColor = apply([rule({ action: { type: 'color', color: [1, 0, 0] } })]);
  let same = withFracture.length === withColor.length;
  for (let i = 0; i < withFracture.length; i++) if (withFracture[i] !== withColor[i]) same = false;
  check('fracture bake == color-only bake (mask untouched)', same);
  const noSink = apply([rule({})]);
  check('apply without a sink still works', noSink !== null);
}

// --- the set joins the existing composition ---
{
  const config = { gpgpuMorphFractureEnabled: false, gpgpuMorphFractureCells: 4, gpgpuMorphFractureSeed: 7, gpgpuMorphFractureGap: 0.2 };
  const resolved = F.resolveLiveFractureBake(config, new Set([0, 2]));
  check('union resolves to the live source', resolved.source === 'live' && resolved.options?.cells === 4 && resolved.options?.seed === 7);
  const cloud = new Float32Array([
    0, 0, 0, 1, 3, 0, 0, 1, 0, 4, 0, 1, 0, 0, 1, 1,
  ]);
  const before = new Float32Array(cloud);
  const moved = F.applyLiveFractureComposite(cloud, 4, new Set([0, 2]), resolved.options);
  check('composite moves only the set', moved?.moved === 2
    && cloud[4] === before[4] && cloud[5] === before[5] && cloud[6] === before[6]
    && cloud[12] === before[12] && cloud[13] === before[13] && cloud[14] === before[14]);
}

console.log(`\nrule-fracture: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
