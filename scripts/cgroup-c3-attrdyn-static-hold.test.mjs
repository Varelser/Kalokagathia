// CGROUP-C3-ATTRDYN-STATIC-HOLD — static attribute sets:
// integrated dependency classification (incl. the `t` read
// that existed nowhere), the mapping stage's t predicate,
// the hold gate, and a logic-level twin of the wiring fold.
//
// The classifier checks are a fixed example matrix: every
// row's expected class is hand-derived from the variable
// nature table (dyn/chain generators resolve t -> uTime,
// vel/age/rad -> sim textures, den -> density supply,
// p -> previous output; slot / ext / x reads are reads of
// the input textures themselves).
//
// The twin drives the REAL gate + classifier functions
// through the same fold the scene wiring performs (identity
// for bake textures, a run sequence for upstream stages)
// and checks, for fully static pipelines, that the held
// output equals the every-frame reference at every frame,
// plus the run counts the savings claim rests on.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.cgroup-c3-bundle-${process.pid}.mjs`);
let failures = 0;
let total = 0;
const check = (name, cond, detail = '') => {
  total += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { classifyAttrExprDeps, attrPassShouldRun } from './lib/gpgpuAttributes.ts';
      export { attrMappingsReadTime, parseAttrMappings } from './lib/gpgpuAttrMappings.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { classifyAttrExprDeps, attrPassShouldRun, attrMappingsReadTime, parseAttrMappings } = lib;

const NAMES = ['a', 'b', 'c', 'd'];
const NAMES2 = ['i', 'j', 'k', 'l'];

// ----------------------------------------------------------------
// (a) Classifier example matrix.
// ----------------------------------------------------------------
const cls = (exprs, names = NAMES, names2 = NAMES2) => classifyAttrExprDeps(exprs, names, names2);

let c = cls(['', '', '', '']);
check('(a) empty set: not compilable, not static', !c.anyCompilable && !c.isStatic);

c = cls(['1 + 2', '', '', '']);
check('(a) constant only: static', c.isStatic && !c.readsTime && !c.readsSim && !c.readsDensity && !c.readsFeedback);

c = cls(['a * 2', 'b + a', '', '']);
check('(a) slot reads: static', c.isStatic);

c = cls(['x * 0.5', '', '', '']);
check('(a) x read (own channel = input texture): static', c.isStatic);

c = cls(['i + 1', '', '', '']);
check('(a) ext slot read (ext bake): static', c.isStatic);

c = cls(['t', '', '', '']);
check('(a) t read: readsTime, not static', c.readsTime && !c.isStatic);

c = cls(['sin(t) * a', '', '', '']);
check('(a) t inside a call: readsTime, not static', c.readsTime && !c.isStatic);

c = cls(['age', '', '', '']);
check('(a) age read: readsSim, not static', c.readsSim && !c.isStatic);

c = cls(['vel * a', '', '', '']);
check('(a) vel read: readsSim, not static', c.readsSim && !c.isStatic);

c = cls(['rad', '', '', '']);
check('(a) rad read: readsSim, not static', c.readsSim && !c.isStatic);

c = cls(['den * 2', '', '', '']);
check('(a) den read: readsDensity, not static', c.readsDensity && !c.isStatic);

c = cls(['p', '', '', '']);
check('(a) p read: readsFeedback, not static', c.readsFeedback && !c.isStatic);

c = cls(['a', 't * 0', '', '']);
check('(a) one dynamic slot poisons the set (t * 0 still reads t)', c.readsTime && !c.isStatic);

c = cls(['zzz', '', '', '']);
check('(a) uncompilable only: not compilable, not static', !c.anyCompilable && !c.isStatic);

c = cls(['a * 2', 'zzz', '', '']);
check('(a) compilable static + broken slot: static (broken slot keeps its bake value)', c.anyCompilable && c.isStatic);

c = cls(['t'], ['t', 'b', 'c', 'd']);
check('(a) a slot NAMED t is inert: the read is still the clock', c.readsTime && !c.isStatic);

c = cls(['atan(a)', 'sqrt(b)', '', '']);
check('(a) function names containing t are not t reads: static', c.isStatic && !c.readsTime);

c = cls(['a', '', '', ''], NAMES, []);
check('(a) no ext names supplied: slot reads still static', c.isStatic);

// ----------------------------------------------------------------
// (b) Mapping t predicate.
// ----------------------------------------------------------------
const mt = (entries) => attrMappingsReadTime(entries, NAMES, NAMES2);
check('(b) identity entries read no t', mt([{ from: 'a', to: 'b' }]) === false);
check('(b) expr without t', mt([{ from: 'a', to: 'b', expr: 'x * 2' }]) === false);
check('(b) expr with t', mt([{ from: 'a', to: 'b', expr: 'x + t' }]) === true);
check('(b) t in a rejected entry (unknown source) does not count', mt([{ from: 'zzz', to: 'b', expr: 't' }]) === false);
check('(b) t in a duplicate-target (rejected) entry does not count',
  mt([{ from: 'a', to: 'b' }, { from: 'c', to: 'b', expr: 't' }]) === false);
check('(b) uncompilable expr contributes no read', mt([{ from: 'a', to: 'b', expr: 'x +' }]) === false);
check('(b) serialised config round trip', (() => {
  const parsed = parseAttrMappings('[{"from":"a","to":"b","expr":"x - t"}]');
  return attrMappingsReadTime(parsed, NAMES, NAMES2) === true;
})());

// ----------------------------------------------------------------
// (c) Gate: dynamic sets keep the legacy cadence EXACTLY;
// static sets run only on first frame / input change.
// ----------------------------------------------------------------
const dynRuns = [];
for (let f = 0; f < 7; f++) {
  dynRuns.push(attrPassShouldRun({ frame: f, interval: 3, staticHold: false, hasOutput: f > 0, inputChanged: f === 1 }));
}
check('(c) dynamic cadence unchanged (interval 3, input change at f1 ignored)',
  JSON.stringify(dynRuns) === JSON.stringify([true, false, false, true, false, false, true]),
  JSON.stringify(dynRuns));

check('(c) static, no output yet: run', attrPassShouldRun({ frame: 0, interval: 1, staticHold: true, hasOutput: false, inputChanged: false }) === true);
let staticHeld = true;
for (let f = 0; f < 10; f++) {
  if (attrPassShouldRun({ frame: f, interval: 5, staticHold: true, hasOutput: true, inputChanged: false })) staticHeld = false;
}
check('(c) static with output and unchanged inputs: never runs (any frame, any interval)', staticHeld);
check('(c) static with an input change: run', attrPassShouldRun({ frame: 7, interval: 5, staticHold: true, hasOutput: true, inputChanged: true }) === true);

// ----------------------------------------------------------------
// (d) Twin: the wiring fold over scripted scenarios.
// ----------------------------------------------------------------
function runScenario({ frames = 12, interval = 1, dynExprs, chainExprs = null, mappingEntries = null, rebakeAt = new Set() }) {
  const dynStatic = classifyAttrExprDeps(dynExprs, NAMES, NAMES2).isStatic;
  const stage1Static = dynStatic; // scenarios stand no feedback pass
  const chainStatic = chainExprs
    ? classifyAttrExprDeps(chainExprs, NAMES, NAMES2).isStatic && stage1Static
    : false;
  const chainOutputStatic = chainExprs ? chainStatic : stage1Static;
  const mappingStatic = mappingEntries
    ? !attrMappingsReadTime(mappingEntries, NAMES, NAMES2) && chainOutputStatic
    : false;
  let bake = { id: 0 };
  const src2 = { id: 'ext' };
  let bakeVal = 0;
  let seq1 = 0;
  let seqC = 0;
  const dyn = { frame: 0, has: false, holdBake: null, holdSrc2: null, out: null, runs: 0 };
  const chain = { frame: 0, has: false, seq: -1, input: null, src2: null, out: null, runs: 0 };
  const map = { frame: 0, has: false, seq: -1, input: null, src2: null, out: null, runs: 0 };
  const dynTex = { id: 'dynRT' };
  const chainTex = { id: 'chainRT' };
  const log = [];
  for (let f = 0; f < frames; f++) {
    if (rebakeAt.has(f)) { bake = { id: f + 1 }; bakeVal += 1; }
    const refDyn = `D${bakeVal}`;
    const refChain = chainExprs ? `C(${refDyn})` : refDyn;
    const refMap = mappingEntries ? `M(${refChain})` : refChain;
    const dynChanged = dyn.holdBake !== bake || dyn.holdSrc2 !== src2;
    if (attrPassShouldRun({ frame: dyn.frame, interval, staticHold: dynStatic, hasOutput: dyn.has, inputChanged: dynChanged })) {
      dyn.out = refDyn; dyn.has = true; dyn.holdBake = bake; dyn.holdSrc2 = src2; dyn.runs += 1; seq1 += 1;
    }
    dyn.frame += 1;
    let stageOut = dyn.out;
    let stageTex = dynTex;
    if (chainExprs) {
      const chChanged = chain.seq !== seq1 || chain.input !== stageTex || chain.src2 !== src2;
      if (attrPassShouldRun({ frame: chain.frame, interval, staticHold: chainStatic, hasOutput: chain.has, inputChanged: chChanged })) {
        chain.out = refChain; chain.has = true; chain.seq = seq1; chain.input = stageTex; chain.src2 = src2; chain.runs += 1; seqC += 1;
      }
      chain.frame += 1;
      stageOut = chain.out;
      stageTex = chainTex;
    }
    let finalOut = stageOut;
    if (mappingEntries) {
      const upSeq = chainExprs ? seqC : seq1;
      const mChanged = map.seq !== upSeq || map.input !== stageTex || map.src2 !== src2;
      if (attrPassShouldRun({ frame: map.frame, interval, staticHold: mappingStatic, hasOutput: map.has, inputChanged: mChanged })) {
        map.out = refMap; map.has = true; map.seq = upSeq; map.input = stageTex; map.src2 = src2; map.runs += 1;
      }
      map.frame += 1;
      finalOut = map.out;
    }
    log.push({ f, ref: refMap, held: finalOut, dynRuns: dyn.runs, chainRuns: chain.runs, mapRuns: map.runs });
  }
  return log;
}

const STATIC_DYN = ['a * 0.5 + 0.25', 'b * 0.5', 'a + b', '1 - a'];
const STATIC_CHAIN = ['x * 0.25', 'a', '', ''];
const STATIC_MAP = [{ from: 'a', to: 'b' }, { from: 'c', to: 'd', expr: 'x * 2' }];

// T1: fully static pipeline, rebake mid-run — held output
// equals the every-frame reference at EVERY frame, and each
// stage runs exactly twice (first frame + the rebake).
{
  const log = runScenario({ dynExprs: STATIC_DYN, chainExprs: STATIC_CHAIN, mappingEntries: STATIC_MAP, rebakeAt: new Set([5]) });
  check('(d) T1 static pipeline: held == reference every frame', log.every((r) => r.held === r.ref),
    JSON.stringify(log.filter((r) => r.held !== r.ref)));
  const last = log[log.length - 1];
  check('(d) T1 run counts: dyn 2 / chain 2 / mapping 2 (signature + rebake)',
    last.dynRuns === 2 && last.chainRuns === 2 && last.mapRuns === 2, JSON.stringify(last));
}

// T2: same pipeline, user interval 5, rebake at frame 3 —
// the hold answers the rebake immediately (identity), it
// does not wait for the cadence.
{
  const log = runScenario({ interval: 5, dynExprs: STATIC_DYN, chainExprs: STATIC_CHAIN, mappingEntries: STATIC_MAP, rebakeAt: new Set([3]) });
  check('(d) T2 static pipeline at interval 5: held == reference every frame', log.every((r) => r.held === r.ref));
  const last = log[log.length - 1];
  check('(d) T2 run counts: 2 per stage despite interval 5', last.dynRuns === 2 && last.chainRuns === 2 && last.mapRuns === 2, JSON.stringify(last));
}

// T3: stage-1 dynamic (t), chain expressions static — the
// composition refuses the hold, the chain keeps the cadence.
{
  const log = runScenario({ interval: 2, dynExprs: ['t * 0.1', '', '', ''], chainExprs: STATIC_CHAIN });
  const last = log[log.length - 1];
  check('(d) T3 dynamic stage-1: chain NOT held, cadence runs (6 of 12)',
    last.chainRuns === 6 && last.dynRuns === 6, JSON.stringify(last));
}

// T4: stage-1 static, mapping reads t — mapping keeps the
// cadence while stage-1 holds after one run.
{
  const log = runScenario({ interval: 3, dynExprs: STATIC_DYN, mappingEntries: [{ from: 'a', to: 'b', expr: 'x + t' }] });
  const last = log[log.length - 1];
  check('(d) T4 t-reading mapping: mapping cadence (4 of 12), dyn held (1)',
    last.mapRuns === 4 && last.dynRuns === 1, JSON.stringify(last));
}

// T5: the savings shape — a fully static pipeline over 12
// frames runs each stage once (vs 12 each uncadenced).
{
  const log = runScenario({ dynExprs: STATIC_DYN, chainExprs: STATIC_CHAIN, mappingEntries: STATIC_MAP });
  const last = log[log.length - 1];
  check('(d) T5 static pipeline, no rebake: 1 run per stage over 12 frames',
    last.dynRuns === 1 && last.chainRuns === 1 && last.mapRuns === 1, JSON.stringify(last));
  check('(d) T5 held == reference every frame', log.every((r) => r.held === r.ref));
}

// ----------------------------------------------------------------
// (e) Wiring source pins.
// ----------------------------------------------------------------
const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
const attrs = readFileSync(join(ROOT, 'lib', 'gpgpuAttributes.ts'), 'utf8');
const maps = readFileSync(join(ROOT, 'lib', 'gpgpuAttrMappings.ts'), 'utf8');
check('(e) classifier exported from gpgpuAttributes', attrs.includes('export function classifyAttrExprDeps('));
check('(e) gate exported from gpgpuAttributes', attrs.includes('export function attrPassShouldRun('));
check('(e) mapping t predicate exported', maps.includes('export function attrMappingsReadTime('));
check('(e) wiring classifies the dyn set', scene.includes('classifyAttrExprDeps(config.gpgpuAttrExprs'));
check('(e) wiring classifies the chain set', scene.includes('classifyAttrExprDeps(config.gpgpuAttrChainExprs'));
check('(e) wiring asks the mapping t predicate', scene.includes('attrMappingsReadTime('));
check('(e) wiring gates all three stages through attrPassShouldRun',
  (scene.match(/attrPassShouldRun\(\{/g) || []).length === 3);
check('(e) static markers in all three signatures',
  scene.includes("attrDynStatic ? 'static' : 'dyn'")
  && scene.includes("attrChainStatic ? 'static' : 'dyn'")
  && scene.includes("attrMappingStatic ? 'static' : 'dyn'"));
check('(e) per-stage run sequences exist', scene.includes('attrStage1SeqRef') && scene.includes('attrChainSeqRef'));
check('(e) feedback keeps the raw cadence (never held)', scene.includes('attrFeedbackFrameRef.current % attrDynInterval === 0'));
check('(e) no new config key for the hold', !scene.includes('gpgpuAttrStaticHold') && !attrs.includes('gpgpuAttrStaticHold'));
check('(e) density supply cadence untouched', scene.includes('attrDensityFrameRef.current % attrDynInterval === 0'));

console.log(`\n${total - failures}/${total} PASS, ${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
