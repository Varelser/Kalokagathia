#!/usr/bin/env node
// u77p-group-split.test.mjs — U7-7 P-3: the separated state /
// group storage (gpgpuRuleGroupSplitEnabled).
//
// The generated GLSL / WGSL programs are not matched as text:
// a small translator below turns them into JavaScript and the
// test RUNS them, so the comparison with the CPU twin is value
// against value. (That is an execution of the generated
// program on the CPU, not a GPU measurement.)
//
//   C3-1 set-state 7 + set-group on one particle: CPU, main
//        GLSL, Aux GLSL and WGSL all give state 7 / group 1.
//   C3-2 the shared form's generated text is unchanged: the
//        digest of every text over a rule corpus is pinned to
//        the value measured on the tree before this unit.
//   C3-3 the shared form still gives the shared value 1.
//   C3-4 group-is reads the group in the separated form and
//        stays 'condition-not-representable' in the shared one.
//   C3-5 the reverse order.
//   C3-6 sampler counts, both forms.
// plus the pass's parity, the merged supply's strip, the hold
// classification, the velocity-effects reads and the recompile
// on switching.
//
// Run: node scripts/u77p-group-split.test.mjs
//      --digest <tree>  print the C3-2 digest of another tree

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const digestAt = process.argv.indexOf('--digest');
const ROOT = digestAt > 0 ? resolve(process.argv[digestAt + 1]) : HERE;

let failures = 0;
let checks = 0;
const check = (name, cond, extra = '') => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name} ${extra}`); }
};
const J = (v) => JSON.stringify(v);

const bundle = await build({
  stdin: {
    contents: `
      export * as L from './lib/gpgpuParticleRulesLive.ts';
      export * as FX from './lib/gpgpuRuleVelEffects.ts';
      export * as MS from './lib/gpgpuMergedSupply.ts';
      export * as C from './lib/pipelineCompiler.ts';
      export * as X from './lib/pipelineCross.ts';
      export * as PS from './lib/pipelinePersist.ts';
      export * as G from './lib/pipelineGraph.ts';
      export { GpgpuRuleEvalPass } from './components/gpgpuRuleEvalPass.ts';
      export * as THREE from 'three';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
});
const { L, FX, MS, C, X, PS, G, GpgpuRuleEvalPass, THREE } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

// ---------------------------------------------------------------------------
// Rule corpus
// ---------------------------------------------------------------------------
const ALL = { type: 'all' };
const HIGH = { type: 'predicate', slot: 0, mode: 'above', low: 0.5, high: 1, invert: false };
const rule = (id, action, condition = '', target = ALL) => ({ id, enabled: true, target, condition, action });
const setState = (state) => ({ type: 'set-state', state });
const setGroup = (id) => ({ type: 'set-group', id });
const BASE = { names: ['a', 'b', 'c', 'd'], names2: ['i', 'j', 'k', 'l'], groupDefs: [], densityAvailable: true };
const SPLIT = { ...BASE, groupSplit: true };
const parse = (rules) => {
  const out = L.resolveLiveParticleRules(J(rules));
  if (out.length !== rules.length) throw new Error(`corpus rule rejected: ${J(rules)}`);
  return out;
};
const EVERYTHING = 'vel + age + rad + den + sdf + hit + hits + prey + pred + predhold + predage + a + j + state > 1';
const CORPUS = [
  [rule('s', setState(7)), rule('g', setGroup('g1'))],
  [rule('g', setGroup('g1')), rule('s', setState(7))],
  [rule('g', setGroup('g1'), 'state == 0'), rule('h', setGroup('g2'), 'vel > 1', HIGH), rule('s', setState(3), 'age > 0.5')],
  [rule('w', { type: 'force-gate', forces: ['wind'], permit: false }, 'state == 1'), rule('k', { type: 'kill' }, 'a > 0.5'), rule('g', setGroup('g1'))],
  [rule('a', setState(2), EVERYTHING), rule('b', { type: 'vel-scale', factor: 0.5 }, EVERYTHING), rule('g', setGroup('g1'), EVERYTHING)],
  [rule('v', { type: 'vel-scale', factor: 0.5 }, 'state == 1'), rule('c', { type: 'vel-cap', max: 2 }), rule('g', setGroup('g1'), 'state == 1')],
  [rule('t', { type: 'set-attr', attr: 'a', expr: '0.5' }, 'b > 0.2'), rule('g', setGroup('g1'))],
  [rule('x', { type: 'true-kill' }, 'state == 1'), rule('p', { type: 'switch' }, 'c > 0.2'), rule('g', setGroup('g1'), 'c > 0.9')],
  [rule('n', setState(1), 'grp_g1 > 0.5'), rule('g', setGroup('g1'))],
];
function textsOf(rules, options) {
  const parts = [0, 1, 2].map((part) => L.buildRuleVelEffectsFragment(rules, { ...options, part }));
  return [
    L.buildRuleEvalFragment(rules, options), L.buildAuxRuleEvalFragment(rules, options),
    L.buildRuleEvalWgsl(rules, options), ...parts, L.buildRuleVelEffectsWgsl(rules, options),
    L.buildRuleAttrWriteFragment(rules, options),
  ];
}
const cfg = (rules, extra = {}) => ({
  gpgpuParticleRulesLive: J(rules), gpgpuAttrNames: BASE.names, gpgpuAttrNames2: BASE.names2, ...extra,
});
function corpusDigest(extraOptions) {
  const hash = createHash('sha256');
  let texts = 0;
  for (const rules of CORPUS) {
    const live = L.resolveLiveParticleRules(J(rules));
    const all = [...textsOf(live, { ...BASE, ...extraOptions }), J(FX.buildRuleVelEffectsFragments(cfg(rules)))];
    for (const text of all) { if (text) texts += 1; hash.update(`${text === null ? '<null>' : text}\u0000`); }
  }
  return { digest: hash.digest('hex'), texts };
}
if (digestAt > 0) {
  console.log(J(corpusDigest({})));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Program runner: generated GLSL / WGSL -> JavaScript
// ---------------------------------------------------------------------------
class V {
  constructor(...v) { this.v = v.map(Math.fround); }
  get r() { return this.v[0]; } get g() { return this.v[1]; } get b() { return this.v[2]; } get a() { return this.v[3]; }
  get x() { return this.v[0]; } get y() { return this.v[1]; } get z() { return this.v[2]; } get w() { return this.v[3]; }
  get xyz() { return new V(...this.v.slice(0, 3)); }
  get rgb() { return this.xyz; }
}
const LIB = {
  vec3: (...v) => new V(...v), vec3f: (...v) => new V(...v), vec4: (...v) => new V(...v), vec2: (...v) => new V(...v), vec4f: (...v) => new V(...v), vec2i: (...v) => new V(...v),
  clamp: (x, lo, hi) => Math.min(Math.max(x, lo), hi),
  floor: Math.floor, abs: Math.abs, max: Math.max, min: Math.min, sin: Math.sin, cos: Math.cos,
  mod: (a, b) => a - b * Math.floor(a / b), step: (e, x) => (x < e ? 0 : 1),
  length: (v) => Math.hypot(...v.v), select: (f, t, c) => (c ? t : f),
  u32: (x) => x >>> 0, i32: (x) => x | 0, f32: (x) => x,
};
function compileJs(body, args) {
  const names = Object.keys(LIB);
  // eslint-disable-next-line no-new-func
  const factory = new Function(...names, `return (${args.join(', ')}) => { ${body} };`);
  return factory(...names.map((n) => LIB[n]));
}
const fnHead = (_m, name, params, pick) => `function ${name}(${params.split(',').map((p) => pick(p.trim())).join(', ')}) {`;
/** GLSL fragment -> (uniforms, texture2D, vUv) => output */
function glslProgram(source) {
  const uniforms = [...source.matchAll(/uniform \w+ (\w+)(?:\[\d+\])?;/g)].map((m) => m[1]);
  const code = source
    .replace(/^(precision|varying|uniform) .*$/gm, '')
    .replace(/void main\(\) \{/, 'function main() {')
    .replace(/^(?:float|vec\d|bool|int) (\w+)\(([^)]*)\) \{/gm, (m, n, p) => fnHead(m, n, p, (s) => s.split(' ').pop()))
    .replace(/\b(?:float|vec2|vec3|vec4|int|bool) (\w+)( =|;)/g, 'let $1$2');
  return compileJs(
    `let gl_FragColor = null; const { ${uniforms.join(', ')} } = u; ${code}; main(); return gl_FragColor;`,
    ['u', 'texture2D', 'vUv']);
}
/** WGSL compute program -> (ru, buffers, gid) => void */
function wgslProgram(source) {
  const code = source.slice(source.indexOf('fn '))
    .replace(/@compute @workgroup_size\(\d+\)/, '')
    .replace(/^fn main\([\s\S]*?\{/m, 'function main() {')
    .replace(/^fn (\w+)\(([^)]*)\)[^{]*\{/gm, (m, n, p) => fnHead(m, n, p, (s) => s.split(':')[0]))
    .replace(/\bvar (\w+)/g, 'let $1')
    .replace(/\b(\d+)u\b/g, '$1');
  return compileJs(`const fxOut = repOut; ${code}; main();`, ['ru', 'posIn', 'velIn', 'attrTex', 'repPrev', 'repOut', 'textureLoad', 'gid']);
}

const INIT = () => new V(L.LIVE_RULE_MASK_FULL_PERMIT, 0, 0, 0);
const decode = (rep, member) => ({ mask: rep.r, state: Math.round(rep.g * 255), group: Math.round(member.g * 255), bits: rep.b });

/** Each route as a stepper over one particle: input -> result. */
function makeRoutes(rules, options) {
  const { groupSplit } = options;
  const common = (p) => ({ uAttrTex: new V(...p.slots.slice(0, 4)), uExtTex: new V(...p.slots.slice(4)), uPosTex: new V(0, 0, 0, p.age), uVelTex: new V(p.vel, 0, 0, 0), uAgeDenom: 1, uRadiusDenom: 1, uTime: p.t, uPrevYScale: 1 });
  const glslRoute = (repText, memberText) => {
    const repProgram = glslProgram(repText);
    const memberProgram = memberText ? glslProgram(memberText) : null;
    let rep = INIT(); let member = INIT();
    return (p) => {
      const u = { ...common(p), uPrevTex: rep, uMemberPrevTex: member };
      const run = (program) => program(u, (tex) => tex, new V(0.5, 0.5));
      const next = run(repProgram);
      if (memberProgram) member = run(memberProgram);
      rep = next;
      return decode(rep, memberProgram ? member : rep);
    };
  };
  const wgsl = wgslProgram(L.buildRuleEvalWgsl(rules, options));
  let prev = [INIT(), INIT()];
  const wgslRoute = (p) => {
    const next = [];
    wgsl({ texSize: 1, time: p.t, ageDenom: 1, radiusDenom: 1 }, [new V(0, 0, 0, p.age)], [new V(p.vel, 0, 0, 0)],
      new V(...p.slots.slice(0, 4)), prev, next, (tex) => tex, { x: 0 });
    prev = next;
    return decode(next[0], groupSplit ? next[1] : next[0]);
  };
  const classified = L.classifyLiveRules(rules, options);
  let carry = { state: 0, group: 0, mask: undefined };
  const cpu = (p) => {
    const out = L.evaluateLiveRuleStep(classified, {
      slots: p.slots, prevGroup: carry.group,
      vars: {
        ...Object.fromEntries([...BASE.names, ...BASE.names2].map((name, i) => [name, p.slots[i]])),
        state: carry.state, vel: p.vel, age: p.age, rad: 0, t: p.t,
      },
      attrData: Float32Array.from(p.slots.slice(0, 4)), index: 0, count: 1,
      ...(carry.mask === undefined ? {} : { prevMask: carry.mask }),
    }, []);
    carry = out;
    return { mask: out.mask, state: out.state, group: out.group };
  };
  const auxText = L.buildAuxRuleEvalFragment(rules, options);
  return {
    cpu,
    main: glslRoute(L.buildRuleEvalFragment(rules, options), groupSplit ? L.buildRuleEvalMemberFragment(rules, options) : null),
    aux: glslRoute(auxText, groupSplit ? L.buildAuxRuleEvalMemberFragment(rules, options) : null),
    wgsl: wgslRoute,
  };
}
const P0 = { slots: [0.9, 0.1, 0.2, 0.3, 0, 0, 0, 0], vel: 0.5, age: 0.2, t: 1 };
const pair = (r) => `${r.state}/${r.group}`;
const onceEach = (rules, options) => Object.fromEntries(Object.entries(makeRoutes(rules, options)).map(([k, f]) => [k, pair(f(P0))]));

// -- C3-1 / C3-5 / C3-3 -------------------------------------------------------
{
  const forward = parse(CORPUS[0]);
  const reverse = parse(CORPUS[1]);
  const all = (r) => Object.values(r);
  const split = onceEach(forward, SPLIT);
  check('C3-1 split: every route gives state 7 / group 1', all(split).length === 4 && all(split).every((v) => v === '7/1'), J(split));
  const back = onceEach(reverse, SPLIT);
  check('C3-5 split, reverse order: every route gives state 7 / group 1', all(back).every((v) => v === '7/1'), J(back));
  const shared = onceEach(forward, BASE);
  check('C3-3 shared: the GPU routes keep the shared value 1', shared.main === '1/1' && shared.aux === '1/1' && shared.wgsl === '1/1', J(shared));
  check('C3-3 shared: the CPU twin is 7/1 as before', shared.cpu === '7/1', shared.cpu);
  const sharedBack = onceEach(reverse, BASE);
  check('C3-5 shared, reverse order: the GPU routes hold 7', sharedBack.main === '7/7' && sharedBack.aux === '7/7' && sharedBack.wgsl === '7/7', J(sharedBack));
  console.log(`C3-1 split ${J(split)}\nC3-5 split reverse ${J(back)}\nC3-3 shared ${J(shared)}\nC3-5 shared reverse ${J(sharedBack)}`);
}

// -- randomized sequences: all routes agree with the CPU twin -----------------
{
  let seed = 77;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const CONDS = ['', 'state == 0', 'state == 2', 'grp_g1 > 0.5', '(grp_g2 > 0.5) * (state == 2)', '1 - grp_g1', 'vel > 0.5', '(a > 0.5) * (grp_g3 < 0.5)', 'grp_nobody > 0.5'];
  let compared = 0; let both = 0;
  for (let run = 0; run < 300; run += 1) {
    const rules = parse(Array.from({ length: 2 + Math.floor(rnd() * 4) }, (_, i) => rule(`r${i}`,
      rnd() < 0.5 ? setState(pick([1, 2, 7, 255])) : setGroup(pick(['g1', 'g2', 'g3'])), pick(CONDS), pick([ALL, HIGH]))));
    const routes = makeRoutes(rules, SPLIT);
    for (let s = 0; s < 5; s += 1) {
      const p = { slots: Array.from({ length: 8 }, rnd), vel: rnd(), age: rnd(), t: s };
      const want = routes.cpu(p);
      const got = { main: routes.main(p), aux: routes.aux(p), wgsl: routes.wgsl(p) };
      if (want.state > 0 && want.group > 0) both += 1;
      for (const [name, r] of Object.entries(got)) {
        compared += 1;
        const same = pair(r) === pair(want) && (name === 'aux' || r.mask === want.mask);
        if (!same && failures < 8) check(`random run ${run} step ${s}: ${name} matches the CPU twin`, false, `${pair(r)} vs ${pair(want)} ${J(rules)}`);
      }
    }
  }
  check('randomized comparison ran and exercised both channels', compared === 4500 && both > 200, `${compared} / ${both}`);
  console.log(`random sequences: ${compared} comparisons, ${both} steps with state and group both set`);
}

// -- C3-2 ----------------------------------------------------------------------
{
  const PINNED = '1204032ee1a4e7971066fe31b2d136234c31886e563f387823918b02a28018fe'; // measured on the tree before this unit (#515 landing form)
  const absent = corpusDigest({});
  const off = corpusDigest({ groupSplit: false });
  check('C3-2 the shared form text is the text before this unit', absent.digest === PINNED, `${absent.digest} (${absent.texts} texts)`);
  check('C3-2 false and absent are the same form', off.digest === PINNED);
  check('C3-2 the corpus is not empty', absent.texts >= 40, String(absent.texts));
  check('the member builders stand down in the shared form', L.buildRuleEvalMemberFragment(parse(CORPUS[0]), BASE) === null
    && L.buildAuxRuleEvalMemberFragment(parse(CORPUS[0]), BASE) === null);
}

// -- C3-4 ----------------------------------------------------------------------
{
  const node = (id, kind, params = {}, extra = {}) => ({ id, kind, label: id, enabled: true, params, ...extra });
  const graph = (nodes, edges) => {
    const v = G.validatePipelineGraph({ format: G.PIPELINE_GRAPH_FORMAT, nodes, edges });
    if (!v.ok) throw new Error(v.reason);
    return v.graph;
  };
  const g = graph([
    node('join', 'set-group', { ruleId: 'join', groupId: 'g1', id: 'g1' }),
    node('is', 'group-is', { groupId: 'g1' }),
    node('mark', 'set-state', { ruleId: 'mark', state: 5 }),
  ], [{ id: 'e', from: 'is', to: 'mark', kind: 'data', toPort: 'condition' }]);
  const on = C.compilePipelineGraphToLiveRules(g, { groupSplit: true });
  const off = C.compilePipelineGraphToLiveRules(g);
  check('C3-4 split: group-is compiles to the group read', on.rules[1]?.condition === 'grp_g1' && on.issues.length === 0, J(on));
  check('C3-4 shared: group-is still reports condition-not-representable',
    off.issues.some((i) => i.nodeId === 'is' && i.reason === 'condition-not-representable'), J(off.issues));
  const routes = makeRoutes(on.rules, SPLIT);
  for (const [name, step] of Object.entries(routes)) {
    const first = pair(step(P0)); const second = pair(step(P0));
    check(`C3-4 split ${name}: the group is read one evaluation later`, first === '0/1' && second === '5/1', `${first} ${second}`);
  }
  // A wired group-def names the group, ahead of the param.
  const wired = graph([
    node('def', 'group-def', { id: 'g2' }), node('is', 'group-is', { groupId: 'g1' }), node('mark', 'set-state', { ruleId: 'mark', state: 5 }),
  ], [{ id: 'd', from: 'def', to: 'is', kind: 'data' }, { id: 'e', from: 'is', to: 'mark', kind: 'data', toPort: 'condition' }]);
  const wiredOut = C.compilePipelineGraphToLiveRules(wired, { groupSplit: true });
  check('C3-4 split: a wired group-def names the group', wiredOut.rules[0]?.condition === 'grp_g2', J(wiredOut.rules));
  // The shared form never evaluates a group read, and says why.
  const stale = L.classifyLiveRules(on.rules, BASE)[1];
  check('shared: a stored group read is inert with its reason', stale.route === 'never' && stale.reason === 'group-read-requires-split', J(stale.reason));
  // Switching the setting recompiles the stored text, both ways.
  const names = { gpgpuAttrNames: BASE.names, gpgpuAttrExprs: ['', '', '', ''] };
  const saved = PS.savePipelineGraphToConfig(g, { attrNames: BASE.names, groupSplit: false });
  const config = { ...names, ...saved.patch };
  const toOn = PS.pipelineLiveRulesForGroupSplit(config, true);
  check('switching on recompiles group-is', typeof toOn === 'string' && toOn.includes('grp_g1'), String(toOn));
  const configOn = { ...config, gpgpuParticleRulesLive: toOn, gpgpuRuleGroupSplitEnabled: true };
  check('the recompiled config is consistent with its graph', PS.checkPipelineConfigConsistency(configOn).consistent);
  check('switching off restores the shared text', PS.pipelineLiveRulesForGroupSplit(configOn, false) === config.gpgpuParticleRulesLive);
  check('a hand-edited row list is left alone', PS.pipelineLiveRulesForGroupSplit({ ...config, gpgpuParticleRulesLive: J([CORPUS[0][0]]) }, true) === null);
  const opts = { names: BASE.names, names2: BASE.names2 };
  check('WebGPU coverage accepts the group read in the split form', X.analyzePipelineWebGpuCoverage(g, { ...opts, groupSplit: true }).coverable);
}

// -- names ----------------------------------------------------------------------
{
  const ids = ['g1', 'a_b', 'a5fb', 'A', 'a', 'x-y', '群', '_', '5f', 'a_5f_b'];
  const vars = ids.map(L.liveGroupReadVarName);
  check('group read names are distinct and reversible', new Set(vars).size === ids.length
    && vars.every((v, i) => /^[a-z_][a-z0-9_]*$/.test(v) && L.liveGroupReadGroupId(v) === ids[i]), J(vars));
  const owned = L.classifyLiveRules(parse([rule('r', setState(1), 'grp_g1 > 0.5')]), { ...SPLIT, names: ['grp_g1', 'b', 'c', 'd'] })[0];
  check('an attribute channel of the same name keeps its meaning', owned.route === 'live' && !owned.groupReads, J(owned.reason));
}

// -- velocity effects: the fx pass reads the group, not the shared value --------
{
  const rules = parse([rule('g', setGroup('g1')), rule('v', { type: 'vel-scale', factor: 0.25 }, 'grp_g1 > 0.5')]);
  const text = L.buildRuleVelEffectsFragment(rules, { ...SPLIT, part: 0 });
  const run = (group) => glslProgram(text)({ uAttrTex: new V(0, 0, 0, 0), uTime: 0, uPrevYScale: 1, uPrevTex: new V(0, 9 / 255, 0, 0), uMemberPrevTex: new V(0, group / 255, 0, 0) }, (t) => t, new V(0.5, 0.5)).r;
  check('fx GLSL: scale applies inside the group only', run(1) === 0.25 && run(0) === 1, `${run(1)} ${run(0)}`);
  const w = wgslProgram(L.buildRuleVelEffectsWgsl(rules, SPLIT));
  const runW = (group) => { const out = []; w({ texSize: 1, time: 0, ageDenom: 1, radiusDenom: 1 }, [new V(0, 0, 0, 0)], [new V(0, 0, 0, 0)], new V(0, 0, 0, 0), [new V(0, 9 / 255, 0, 0), new V(0, group / 255, 0, 0)], out, (t) => t, { x: 0 }); return out; };
  check('fx WGSL: scale applies inside the group only', runW(1)[0].r === 0.25 && runW(0)[0].r === 1);
  const viaConfig = FX.buildRuleVelEffectsFragments(cfg(rules, { gpgpuRuleGroupSplitEnabled: true }));
  check('the config route hands the setting to the fx fragments', viaConfig?.fragmentA === text);
  check('the fx cache turns over with the setting', FX.buildRuleVelEffectsFragments(cfg(rules))?.fragmentA !== text);
  check('REP standing follows the setting', MS.liveRepFragmentStands(cfg([CORPUS[8][0]], { gpgpuRuleGroupSplitEnabled: true }))
    && !MS.liveRepFragmentStands(cfg([CORPUS[8][0]])));
}

// -- C3-6 ------------------------------------------------------------------------
{
  const count = (t) => (t ? (t.match(/^uniform sampler2D /gm) ?? []).length : 0);
  const heavy = (c) => parse([rule('a', setState(2), c), rule('b', { type: 'vel-scale', factor: 0.5 }, c), rule('g', setGroup('g1'), c)]);
  const shared = heavy(EVERYTHING); const split = heavy(`${EVERYTHING} + grp_g1`);
  // sdf stands in both pools; the Aux pool has no den / hit / prey supplies.
  const auxCond = 'vel + age + rad + sdf + a + state > 1';
  const row = {
    main: [count(L.buildRuleEvalFragment(shared, BASE)), count(L.buildRuleEvalFragment(split, SPLIT))],
    member: [0, count(L.buildRuleEvalMemberFragment(split, SPLIT))],
    fx: [count(L.buildRuleVelEffectsFragment(shared, { ...BASE, part: 0 })), count(L.buildRuleVelEffectsFragment(split, { ...SPLIT, part: 0 }))],
    aux: [count(L.buildAuxRuleEvalFragment(heavy(auxCond), BASE)), count(L.buildAuxRuleEvalFragment(heavy(`${auxCond} + grp_g1`), SPLIT))],
    auxMember: [0, count(L.buildAuxRuleEvalMemberFragment(heavy(`${auxCond} + grp_g1`), SPLIT))],
  };
  console.log(`C3-6 samplers [shared, split] ${J(row)}`);
  check('C3-6 every rule fragment stays within 16 samplers', Object.values(row).flat().every((n) => n <= 16), J(row));
  check('C3-6 the heaviest rule set really stands', row.main[0] >= 6 && row.main[1] === row.main[0] + 1, J(row));
  // The WGSL programs keep their six bindings.
  const wg = (o) => (L.buildRuleEvalWgsl(parse(CORPUS[0]), o).match(/@binding\(/g) ?? []).length;
  check('C3-6 the WGSL program adds no binding', wg(BASE) === 6 && wg(SPLIT) === 6);
}

// -- hold classification ------------------------------------------------------------
{
  const hold = (rules) => L.classifyLiveRuleSetHold(L.classifyLiveRules(parse(rules), SPLIT), {
    names: BASE.names, names2: BASE.names2, aggregateBindings: [], dynamicAggregateNames: [], attrSlotStatic: [true, true, true, true], twoPhase: false,
  }).holdSafe;
  check('a group reader beside a set-group is not hold-safe', hold([rule('g', setGroup('g1')), rule('s', setState(1), 'grp_g1 > 0.5')]) === false);
  check('writers without a reader stay hold-safe', hold(CORPUS[0]) === true);
}

// -- the pass: two pairs on one parity, under the merged supply's strip --------------
{
  const SIZE = 2;
  let bound = null;
  const store = new Map();
  const programs = new Map();
  const program = (s) => { if (!programs.has(s)) programs.set(s, glslProgram(s)); return programs.get(s); };
  const sample = (tex, uv) => {
    if (tex instanceof V) return tex;
    const t = store.get(tex);
    if (!t) return new V(0, 0, 0, 0);
    const at = (v, n) => Math.min(n - 1, Math.max(0, Math.floor(v * n)));
    return t.px[at(uv.y, t.h) * t.w + at(uv.x, t.w)];
  };
  const gl = {
    getRenderTarget: () => bound, setRenderTarget: (t) => { bound = t; },
    render: (scene) => {
      const mat = scene.children[0].material;
      const vp = bound.viewport;
      if (!store.has(bound.texture)) store.set(bound.texture, { w: bound.width, h: bound.height, px: Array.from({ length: bound.width * bound.height }, () => new V(-1, -1, -1, -1)) });
      const u = Object.fromEntries(Object.entries(mat.uniforms).map(([k, v]) => [k, v.value]));
      if (Object.values(u).includes(bound.texture)) throw new Error('feedback loop: the target is bound as an input');
      const out = [];
      for (let y = 0; y < vp.w; y += 1) for (let x = 0; x < vp.z; x += 1) out.push([x, y, program(mat.fragmentShader)(u, sample, new V((x + 0.5) / vp.z, (y + 0.5) / vp.w))]);
      for (const [x, y, v] of out) store.get(bound.texture).px[(vp.y + y) * bound.width + vp.x + x] = v;
    },
  };
  const rules = parse([rule('s', setState(7), 'grp_g1 > 0.5'), rule('g', setGroup('g1'), '', HIGH)]);
  for (const strip of [0, 3]) {
    const pass = new GpgpuRuleEvalPass(SIZE, L.buildRuleEvalFragment(rules, SPLIT), strip, L.buildRuleEvalMemberFragment(rules, SPLIT));
    const attr = new THREE.Texture();
    // Particle i is in the target iff its slot 0 is high: 1 and 2.
    store.set(attr, { w: SIZE, h: SIZE, px: [0.1, 0.9, 0.9, 0.1].map((v) => new V(v, 0, 0, 0)) });
    const read = () => {
      const rep = store.get(pass.currentTarget.texture).px; const mem = store.get(pass.memberTexture).px;
      return [0, 1, 2, 3].map((i) => pair(decode(rep[i], mem[i]))).join(' ');
    };
    pass.run(gl, { attrTex: attr, time: 0 });
    const one = read();
    pass.run(gl, { attrTex: attr, time: 1 });
    const two = read();
    pass.run(gl, { attrTex: attr, time: 2 });
    const three = read();
    check(`pass, strip ${strip}: both storages advance together per particle`,
      one === '0/0 0/1 0/1 0/0' && two === '0/0 7/1 7/1 0/0' && three === two, `${one} | ${two} | ${three}`);
    check(`pass, strip ${strip}: the seed target is the next read side`, pass.memberReadTarget.texture !== undefined
      && store.get(pass.memberReadTarget.texture) === store.get(pass.memberTexture));
    pass.dispose();
  }
  const plain = new GpgpuRuleEvalPass(SIZE, L.buildRuleEvalFragment(parse(CORPUS[0]), BASE));
  check('the shared pass owns no second pair', plain.memberReadTarget === null && plain.memberTexture === null);
  plain.dispose();
}

// -- the setting ----------------------------------------------------------------------
{
  const defaults = readFileSync(join(ROOT, 'lib/appStateDefaultGpgpu.ts'), 'utf8');
  check('the key defaults to off', /^ {2}gpgpuRuleGroupSplitEnabled: false,$/m.test(defaults));
}

console.log(`${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
