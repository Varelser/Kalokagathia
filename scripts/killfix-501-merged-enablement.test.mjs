// Dedicated tests for unit #501 (the killfix): the
// kill-family enablement reads the lifecycle-merged rule
// list — the same list the REP evaluates — instead of the
// user list alone, and the split reservation's kill side
// confirms exactly the granted parents.
//
// PROVISIONAL NUMERIC LINES (brief swap points): the brief
// for this unit (brief-killfix-u21-lifecycle-20261224.md)
// fixes the completion forms (CC 246's harness shapes and
// the existing dedicated suites) and no numeric threshold
// of its own; the only numbers below are the junction
// capacities of the confirmation checks, which exercise
// the junction's own all-or-nothing arithmetic
// (count 3 per parent). If a later brief fixes different
// lines, they change here and in the harness only.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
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
const SPLIT = await loadFile('lib/auxSplitSpawn.ts');

const docDaemonKill = JSON.stringify({ daemons: [{ kind: 'age', mode: 'above', threshold: 3 }] });
const docDaemonTrue = JSON.stringify({ daemons: [{ kind: 'speed', mode: 'below', threshold: 2, kill: 'true' }] });
const docSplit = JSON.stringify({ splits: [{ condition: 'age > 0.5' }] });
const docSplitReserved = JSON.stringify({ splits: [{ condition: 'age > 0.5', count: 3 }] });
const userKill = JSON.stringify([{ id: 'u-kill', enabled: true, target: { type: 'all' }, condition: 'age > 1', action: { type: 'kill' } }]);

// --- the merged predicates: lifecycle-only documents ---
check('lifecycle daemon kill: user-list predicate is blind',
  LIVE.liveRulesHaveAction('', 'kill') === false);
check('lifecycle daemon kill: merged predicate sees kill',
  LC.liveRulesWithLifecycleHaveAction({ gpgpuLifecycle: docDaemonKill }, 'kill') === true);
check('lifecycle daemon kill: merged list stands',
  LC.hasEffectiveLiveRulesWithLifecycle({ gpgpuLifecycle: docDaemonKill }) === true);
check('lifecycle true daemon: merged predicate sees true-kill',
  LC.liveRulesWithLifecycleHaveAction({ gpgpuLifecycle: docDaemonTrue }, 'true-kill') === true);
check('lifecycle split: merged predicate sees the pair (true-kill + spawn)',
  LC.liveRulesWithLifecycleHaveAction({ gpgpuLifecycle: docSplit }, 'true-kill') === true
  && LC.liveRulesWithLifecycleHaveAction({ gpgpuLifecycle: docSplit }, 'spawn') === true);
check('lifecycle reserved split: merged predicate sees the pair',
  LC.liveRulesWithLifecycleHaveAction({ gpgpuLifecycle: docSplitReserved }, 'true-kill') === true
  && LC.liveRulesWithLifecycleHaveAction({ gpgpuLifecycle: docSplitReserved }, 'spawn') === true);

// --- no-config and user-only configs are unchanged ---
check('empty config: no merged action, no merged list',
  LC.liveRulesWithLifecycleHaveAction({}, 'kill') === false
  && LC.liveRulesWithLifecycleHaveAction({}, 'true-kill') === false
  && LC.liveRulesWithLifecycleHaveAction({}, 'spawn') === false
  && LC.hasEffectiveLiveRulesWithLifecycle({}) === false);
check('user-only kill: merged predicate still sees kill',
  LC.liveRulesWithLifecycleHaveAction({ gpgpuParticleRulesLive: userKill }, 'kill') === true);
check('user-only kill: merged list equals user resolution',
  LC.resolveLiveRulesWithLifecycle({ gpgpuParticleRulesLive: userKill }).length === 1);
check('predation-only (kill outcome): merged predicate sees true-kill',
  LC.liveRulesWithLifecycleHaveAction(
    { gpgpuPredationEnabled: true, gpgpuPredationOutcome: 'kill' }, 'true-kill') === true);

// --- the confirmation builder: exactly the granted parents ---
const PAIR = 64 + 8192; // true-kill latch (bit 6) + spawn pulse (bit 13)
function repBuffer(masks) {
  const buf = new Float32Array(masks.length * 4);
  masks.forEach((m, i) => { buf[i * 4] = m; buf[i * 4 + 1] = 0; });
  return buf;
}
const eightPairs = repBuffer([PAIR, PAIR, PAIR, PAIR, PAIR, PAIR, PAIR, PAIR, 0, 0, 0, 0, 0, 0, 0, 0]);
const binding = { ruleId: 'lifecycle-split-1', count: 3 };

const full = SPLIT.buildSplitKillConfirmation(binding, eightPairs, 16, 16384);
check('confirmation: full capacity confirms all 8 pair parents',
  [...full].filter((v) => v === 1).length === 8
  && [0, 1, 2, 3, 4, 5, 6, 7].every((i) => full[i] === 1));

const tight = SPLIT.buildSplitKillConfirmation(binding, eightPairs, 16, 9);
check('confirmation: capacity 9 confirms exactly the first 3 parents (3 x 3)',
  [...tight].filter((v) => v === 1).length === 3
  && tight[0] === 1 && tight[1] === 1 && tight[2] === 1 && tight[3] === 0);

const tighter = SPLIT.buildSplitKillConfirmation(binding, eightPairs, 16, 8);
check('confirmation: capacity 8 confirms exactly 2 parents (all-or-nothing)',
  [...tighter].filter((v) => v === 1).length === 2);

const noPair = SPLIT.buildSplitKillConfirmation(
  binding, repBuffer([64, 8192, 0, 64 + 32]), 4, 16384);
check('confirmation: bit-6-only / bit-13-only / other masks confirm nobody',
  [...noPair].every((v) => v === 0));

const none = SPLIT.buildSplitKillConfirmation(binding, repBuffer([0, 0, 0]), 3, 16384);
check('confirmation: no candidates -> all zero', [...none].every((v) => v === 0));

// --- source pins: the enablement reads the merged list ---
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const passes = read('components/gpgpuSimulationPasses.ts');
const assets = read('components/useGpgpuSimulationAssets.ts');
const foundation = read('lib/webgpuComputeFoundation.ts');
const posShader = read('components/gpgpuShaderSimulationPosition.ts');
const scene = read('components/sceneGpgpuSystem.tsx');

check('pin: WebGL kill enable reads the merged list',
  passes.includes("liveRulesWithLifecycleHaveAction(config, 'kill')"));
check('pin: WebGL true-kill enable reads the merged list',
  passes.includes("liveRulesWithLifecycleHaveAction(config, 'true-kill')"));
check('pin: WebGL spawn-gate enable reads the merged list',
  passes.includes("liveRulesWithLifecycleHaveAction(config, 'spawn')"));
check('pin: WebGPU kill/true-kill enables read the merged list',
  passes.includes("liveRulesWithLifecycleHaveAction(config, 'kill') && !args.suppressGroupKill")
  && passes.includes("liveRulesWithLifecycleHaveAction(config, 'true-kill')"));
const repwLine = passes.split('\n').find((l) => l.includes('repw|')) ?? '';
check('pin: WebGPU REP resolves the merged list and its signature carries the lifecycle document',
  passes.includes('resolveLiveRulesWithLifecycle(config)')
  && repwLine.includes('gpgpuLifecycle'));
check('pin: shader variant standing reads the merged list',
  assets.includes('hasEffectiveLiveRulesWithLifecycle(c) || predationActive(c)')
  && assets.includes('hasEffectiveLiveRulesWithLifecycle(c) || predationBirthActive(c)'));
check('pin: WebGPU routing resolves the merged list',
  foundation.includes('hasEffectiveLiveRulesWithLifecycle(config)')
  && foundation.includes('resolveLiveRulesWithLifecycle(config)'));

// --- source pins: the split gate ---
check('pin: true-kill segment carries the split gate',
  posShader.includes('uSplitKillGateEnabled') && posShader.includes('uSplitKillTex')
  && posShader.includes('texture2D(uSplitKillTex, vUv).r > 0.5'));
check('pin: passes hand the confirmation texture to the gate uniforms',
  passes.includes('uSplitKillGateEnabled.value = !!args.splitKillTex'));
check('pin: scene builds the confirmation and hands the texture over',
  scene.includes('buildSplitKillConfirmation') && scene.includes('splitKillTex,'));

// --- source pins: out-of-scope neighbours are untouched (N-3) ---
check('pin: pin hold (switch) still reads the user list alone (N-3)',
  passes.includes("liveRulesHaveAction(config.gpgpuParticleRulesLive ?? '', 'switch')"));
check('pin: display checks still read the user list alone (N-3)',
  read('components/gpgpuVisualUpdates.ts').includes("liveRulesHaveAction(config.gpgpuParticleRulesLive ?? '', 'display')")
  && read('components/useGpgpuDrawAssets.ts').includes("liveRulesHaveAction(config.gpgpuParticleRulesLive ?? '', 'display')"));

console.log(`killfix-501: ${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
