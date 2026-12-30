#!/usr/bin/env node
// P-2. Run the P-3 CPU shader interpreter with entry-time and pulse inputs.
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
      export * as B from './lib/gpgpuCheckpointBridge.ts';
      export * as I from './lib/gpgpuInitialState.ts';
      export * as LC from './lib/gpgpuLifecycleRules.ts';
      export * as A from './lib/auxRep.ts';
      export * as H from './lib/auxInherit.ts';
      export * as R from './components/gpgpuRespawn.ts';
      export * as Seed from './components/gpgpuShaderAux.ts';
      export * as Pos from './components/gpgpuShaderSimulationPosition.ts';
      export { initWebGPUCompute, stepWebGPUCompute, destroyWebGPUCompute, positionRespawnWgsl, lifecycleRespawnWgsl } from './lib/webgpuCompute.ts';
      export * as L from './lib/gpgpuParticleRulesLive.ts';
      export * as FX from './lib/gpgpuRuleVelEffects.ts';
      export * as X from './lib/pipelineCross.ts';
      export { GpgpuRuleEvalPass } from './components/gpgpuRuleEvalPass.ts';
      export * as THREE from 'three';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
});
const { B, I, LC, A, H, R, Seed, Pos, initWebGPUCompute, stepWebGPUCompute, destroyWebGPUCompute, positionRespawnWgsl, lifecycleRespawnWgsl, L, FX, X, GpgpuRuleEvalPass, THREE } = await import(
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
  return compileJs(`const fxOut = repOut; ${code}; main();`, ['ru', 'posIn', 'velIn', 'attrTex', 'repPrev', 'repOut', 'textureLoad', 'gid', 'respawnKind']);
}

const INIT = () => new V(L.LIVE_RULE_MASK_FULL_PERMIT, 0, 0, 0);
const decode = (rep, member) => ({ mask: rep.r, state: Math.round(rep.g * 255), group: Math.round(member.g * 255), bits: rep.b, enteredAt: member.b, valid: member.a });

/** Each route as a stepper over one particle: input -> result. */
function makeRoutes(rules, options) {
  const { groupSplit } = options;
  const common = (p) => ({ uAttrTex: new V(...p.slots.slice(0, 4)), uExtTex: new V(...p.slots.slice(4)), uPosTex: new V(0, 0, 0, p.age), uVelTex: new V(p.vel, 0, 0, 0), uAgeDenom: 1, uRadiusDenom: 1, uTime: p.t, uRespawnTex: new V(p.pulse ?? 0,0,0,0), uRespawnEnabled: 1, uPrevYScale: 1 });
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
      new V(...p.slots.slice(0, 4)), prev, next, (tex) => tex, { x: 0 }, [p.word ?? (p.pulse ? 4 : 0)]);
    prev = next;
    return decode(next[0], groupSplit ? next[1] : next[0]);
  };
  const classified = L.classifyLiveRules(rules, options);
  let carry = { state: 0, group: 0, mask: undefined };
  const cpu = (p) => {
    const out = L.evaluateLiveRuleStep(classified, {
      slots: p.slots, prevEnteredAt: carry.enteredAt, prevGroup: carry.group,
      vars: {
        ...Object.fromEntries([...BASE.names, ...BASE.names2].map((name, i) => [name, p.slots[i]])),
        state: carry.state, wasrespawned: p.pulse ?? 0, vel: p.vel, age: p.age, rad: 0, t: p.t,
      },
      attrData: Float32Array.from(p.slots.slice(0, 4)), index: 0, count: 1,
      ...(carry.mask === undefined ? {} : { prevMask: carry.mask }),
    }, []);
    carry = out;
    return out;
  };
  const auxText = L.buildAuxRuleEvalFragment(rules, options);
  return {
    cpu,
    main: glslRoute(L.buildRuleEvalFragment(rules, options), groupSplit ? L.buildRuleEvalMemberFragment(rules, options) : null),
    ...(auxText ? { aux: glslRoute(auxText, groupSplit ? L.buildAuxRuleEvalMemberFragment(rules, options) : null) } : {}),
    wgsl: wgslRoute,
  };
}
const P0 = { slots: [0.9, 0.1, 0.2, 0.3, 0, 0, 0, 0], vel: 0.5, age: 0.2, t: 1 };
check('C2-3 shared digest', corpusDigest({}).digest === '1204032ee1a4e7971066fe31b2d136234c31886e563f387823918b02a28018fe');
check('C2-3 split digest', corpusDigest(SPLIT).digest === '6fe632021b48921b38e056e1bed90a053bf3f5adc5db20d52849a82299cf0b31');
const memberHash = createHash('sha256');
for (const raw of CORPUS) {
  const rules = L.resolveLiveParticleRules(J(raw));
  for (const text of [L.buildRuleEvalMemberFragment(rules,SPLIT), L.buildAuxRuleEvalMemberFragment(rules,SPLIT)]) memberHash.update(J(text));
}
check('C2-3 both membership writers',memberHash.digest('hex') === '9509ff42ca4ce5b14b741cc9850b90a2df48e84d4c150d70de1e7cfb23b5ab79');
const enter = rule('enter', setState(4), 't == 1');
const same = rule('same', setState(4), 't == 1.25');
const leave = rule('leave', setState(0), 'stateage >= 0.75');
const group = rule('group', setGroup('g1'), 't == 1.5');
const reset = rule('reset', setState(0), 'wasrespawned');
const watch = rule('watch', setState(9), 'stateage > 9');
function sequence(label, rules, steps, opts = SPLIT) {
  const routes = makeRoutes(parse(rules), opts);
  for (const [name, run] of Object.entries(routes)) {
    for (const [t, pulse, state, age, g = 0, word] of steps) {
      const v = run({ ...P0, t, pulse, word });
      if (name === 'aux' && rules.includes(reset)) {
        check('Aux ignores main respawn', v.state === 4 && (!opts.groupSplit || v.enteredAt === 1));
        continue;
      }
      const actual = name === 'cpu' ? v.stateage : Math.max(0, t - v.enteredAt);
      check(label + ' ' + name + ' ' + t, v.state === state && (!opts.groupSplit ||
        (actual === age && v.group === g && (name === 'cpu' || v.valid === 1))), J(v));
    }
  }
}
sequence('D2-1/2/3/5 C2-7', [enter, same, group, leave], [
  [1,0,4,0], [1.25,1,4,.25], [1.5,0,4,.5,1], [1.75,0,0,0,1], [1.5,0,0,0,1], [1,0,4,0,1],
]);
sequence('D2-3 rule-visible clamp', [enter, rule('negwatch', setState(9), 'stateage < 0')], [
  [1,0,4,0], [0.75,0,4,0],
]);
sequence('D2-4 fresh', [watch], [[1.75,0,0,0]]);
for (const word of [2, 4, 5]) {
  sequence('D2-6/7/8', [enter, watch, reset], [
    [1,0,4,0], [1.25,0,4,.25,0,1], [1.5,1,0,0,0,word], [1.75,0,0,.25], [2,1,0,0,0,word],
  ], SPLIT);
}
sequence('shared pulse', [enter, reset], [[1,0,4,0], [1.25,1,0,0]], BASE);
sequence('final state equals snapshot', [watch, rule('temp',setState(2)),rule('back',setState(0))], [[0,0,0,0],[.25,0,0,.25]]);
sequence('same state restarts on pulse alone', [reset], [[0,0,0,0],[.25,1,0,0],[.5,0,0,.25]]);
const classify = (rules, opts = SPLIT) => L.classifyLiveRules(parse(rules), opts);
check('WGSL dynamic attributes do not hide built-ins',L.liveRulesWgslCoverable(parse([watch,reset]),{...SPLIT,attrDynamicActive:true}));
const invalid = classify([watch], BASE)[0];
check('C2-12', invalid.route === 'never' && invalid.reason === 'stateage-requires-split');
check('Aux excludes pulse', L.buildAuxRuleEvalFragment(parse([reset]), SPLIT) === null);
for (const v of ['stateage','wasrespawned']) {
  const c = classify([rule(v, setState(1), v)]);
  check('C2-5 ' + v, !L.classifyLiveRuleSetHold(c, { ...BASE, attrSlotStatic: [true,true,true,true] }).holdSafe);
}
const two = X.evaluatePipelineCrossStep(classify([reset,watch]), { slots: P0.slots, prevEnteredAt: 0, vars: {state: 0, t: 1.25, wasrespawned: 1} }, [], ['reset']);
check('C2-4', two.phases === 2 && !two.matched.includes('reset') && two.enteredAt === 1.25);

// Exercise the production restore callback against CPU targets. The fake
// renderer executes the actual REP materials, including lazy initialisation.
const src = path => readFileSync(join(ROOT, path), 'utf8');
const scene = src('components/sceneGpgpuSystem.tsx');
const body = scene.split('resetCheckpointLiveState.current = (time) => {')[1].split('\n  };')[0];
const refs = Object.fromEntries([...new Set(body.match(/\w+Ref\b/g))].map(k => [k, { current: null }]));
refs.aggregateSupplyRef.current = { vectors: [new THREE.Vector4()] };
const data = new Map();
let target = null;
const gl = {
  getRenderTarget: () => target, setRenderTarget: v => { target = v; },
  getClearColor: c => c, getClearAlpha: () => 0, setClearColor() {},
  clear() { data.set(target.texture, new V(0,0,0,0)); },
  render(s) {
    const mat = s.children[0].material;
    const u = Object.fromEntries(Object.entries(mat.uniforms).map(([k,v]) => [k,v.value]));
    data.set(target.texture, glslProgram(mat.fragmentShader)(u, tex => data.get(tex) ?? new V(0,0,0,0), new V(.5,.5)));
  },
};
const env = { ...refs, gl, clearLiveTargets: R.clearLiveTargets, runtime: { resetLiveFracture() {} }, resetSpeculationState() {} };
const restoreRefs = new Function(...Object.keys(env), 'time', body).bind(null, ...Object.values(env));
let config = cfg([]);
let time = 5;
let applies = 0;
const ctx = () => ({
  route: 'webgl', seed: 7, ageMax: 4, sphRadius: .3, recipeHash: 'recipe-test', envFingerprint: 'env-test',
  liveRules: LC.hasEffectiveLiveRulesWithLifecycle(config), unextractableAttributes: config.aux ? ['Aux'] : [],
});
const unhook = B.registerCheckpointLiveHooks({
  captureFrame: () => ({ texSize: 1, positions: new Float32Array(4), velocities: new Float32Array(4) }),
  getTexSize: () => 1, getSaveContext: ctx, getSimTimeSec: () => time,
  setSimTimeSec(value) { time = value; restoreRefs(value); },
  hasLiquidPass: () => false, readLiquidQ: () => null,
});
const unregister = I.registerStateCacheInitialStateApplier(() => { applies++; return {ok: true}; });
B.noteCheckpointFrame(.25);
const saved = B.saveLiveCheckpoint();
check('D2-9 inactive saves', saved.ok, saved.error);
const lifecycle = cfg([], { gpgpuLifecycle: J({
  birth: {condition: '(t < 2) * (stateage < 2)', action: setState(4)}, life: {condition: 't < 2', action: setGroup('g1')},
}) });
for (config of [cfg([enter]), lifecycle]) {
  const save = B.saveLiveCheckpoint(), restore = B.restoreLiveCheckpoint(saved.bytes);
  check('D2-9..11 refuse before apply', !save.ok && !restore.ok && applies === 0 &&
    save.error.includes('ライブルール') && restore.error.includes('ライブルール'), J([save.error,restore.error]));
}
const rules = LC.resolveLiveRulesWithLifecycle(lifecycle);
const step = (t, pulse = null) => {
  const pass = refs.ruleEvalPassRef.current ??= new GpgpuRuleEvalPass(1,
    L.buildRuleEvalFragment(rules, SPLIT), 0, L.buildRuleEvalMemberFragment(rules, SPLIT));
  const tex = pass.run(gl, { time:t, attrTex: new THREE.Texture(), respawnTex:pulse });
  return decode(data.get(tex), data.get(pass.memberTexture));
};
const before = step(1);
const retained = step(5);
const line = refs.auxLineageRtRef.current = new THREE.WebGLRenderTarget(1,1);
data.set(line.texture, new V(...H.auxLineageFromMain(0, before.state/255)));
const child = () => A.auxRepSeedFromParentLineage(data.get(line.texture).v)[1] * 255;
check('D2-12/13 retained controls', retained.state === 4 && retained.group === 1 && Math.round(child()) === 4, J(retained));
refs.predationSignatureRef.current = 'same';
refs.predationActivationRef.current = 1;
config = cfg([], { aux:true });
const restored = B.restoreLiveCheckpoint(saved.bytes);
check('successful restore', restored.ok && time === 5 && applies === 1 && !refs.ruleEvalPassRef.current, restored.error);
config = lifecycle;
const after = step(time);
check('D2-12 first REP', after.state === 0 && after.group === 0 && after.enteredAt === 5 && after.valid === 1, J(after));
const aux = L.evaluateAuxRuleStep(classify([watch]), {slots:P0.slots,vars:{state:child(), t:time}}, SPLIT);
check('D2-13 lineage', aux.state === 0 && aux.group === 0 && aux.stateage === 0, J(aux));
check('capture reapply refuses', !B.reapplyLastRestoredCheckpoint().ok && applies === 1);
config = cfg([], {gpgpuPredationEnabled:true, gpgpuPredationOutcome:'convert', gpgpuPredationStrike:1,
  gpgpuPredationStrikeFrames:1, gpgpuPredationGraceSeconds:2.5, gpgpuPredationBirth:false});
check('predation alone blocks reapply', !B.reapplyLastRestoredCheckpoint().ok && applies === 1);
const pred = classify(LC.resolveLiveRulesWithLifecycle(config));
const convert = start => L.evaluateLiveRuleStep(pred,{slots:P0.slots,vars:{state:0,pred:1,t:time,predage:time-start}}).state;
check('D2-14 grace', refs.predationSignatureRef.current === '' && refs.predationActivationRef.current === 5 &&
  convert(1) === 255 && convert(refs.predationActivationRef.current) === 0 && convert(5) === 0);
const activate = scene.match(/if \(predationSignatureRef.current !== predationSignature\) \{[\s\S]*?\n      \}/)[0];
new Function('predationSignatureRef','predationActivationRef','predationSignature','timeRef',activate)(
  refs.predationSignatureRef,refs.predationActivationRef,'same',{current:time});
check('D2-14 actual reactivation',refs.predationSignatureRef.current === 'same' && time - refs.predationActivationRef.current === 0);
console.log('D2-12..14', J({before,after,child:child(),convert:[convert(1),convert(refs.predationActivationRef.current)]}));
unregister(); unhook();

const mixed = parse([reset,watch,enter,rule('fx',{type:'vel-scale',factor:.25},'(stateage >= 0.25) * wasrespawned')]);
const pass = new GpgpuRuleEvalPass(1, L.buildRuleEvalFragment(mixed,SPLIT), 0, L.buildRuleEvalMemberFragment(mixed,SPLIT));
for (const frag of [Seed.AUX_REP_SEED_FRAG, Seed.AUX_CHAIN_REP_SEED_FRAG]) {
  const mat = pass.memberSeedMaterial(new THREE.ShaderMaterial({fragmentShader:frag}));
  const expr = mat.fragmentShader.match(/gl_FragColor = (vec4\(24351\.0, .*?\));/)[1];
  const seed = compileJs('return '+expr,['parentRepG','parentLineage','uTime'])(1/255,{g:1/255},1.25);
  check('Aux birth group/time', seed.g === Math.fround(1/255) && seed.b === 1.25 && seed.a === 1);
  const out = L.evaluateAuxRuleStep(classify([watch]),{slots:P0.slots,vars:{state:4,t:1.5},prevEnteredAt:seed.b,prevGroup:1},SPLIT);
  check('Aux skipped evaluation counts from birth', out.state === 4 && out.stateage === .25 && out.group === 1);
}
const tex = new THREE.Texture();
data.set(tex,new V(1,0,0,0));
for (const [t,pulse] of [[1,null],[1.25,tex],[1.25,null]]) {
  const result = pass.run(gl,{time:t,attrTex:new THREE.Texture(),respawnTex:pulse});
  const v = decode(data.get(result),data.get(pass.memberTexture));
  check('C2-4 actual pass', v.enteredAt === t && v.state === (t === 1 ? 4 : 0) && (v.bits & 1) === Number(!!pulse),J(v));
}
pass.dispose();
for (const v of ['stateage','wasrespawned']) {
  for (const expr of [true,false]) {
    const c = classify([rule('attr',{type:'set-attr',slot:'a',expr:expr?v:'1'},expr?'':v)]);
    check('no set-attr '+v,c[0].route === 'never');
  }
}
const fxG = L.buildRuleVelEffectsFragment(mixed,{...SPLIT,part:0});
const fxW = L.buildRuleVelEffectsWgsl(mixed,SPLIT);
for (const [age,pulse,expect] of [[0,1,1],[.25,0,1],[.25,1,.25]]) {
  const mem = new V(0,0,1,1);
  const val = glslProgram(fxG)({uAttrTex:INIT(),uPrevTex:INIT(),uMemberPrevTex:mem,uPrevYScale:1,
    uRespawnTex:new V(pulse,0,0,0),uRespawnEnabled:1,uTime:1+age},t=>t,new V(.5,.5));
  const out = [];
  wgslProgram(fxW)({texSize:1,time:1+age},[],[],INIT(),[INIT(),mem],out,t=>t,{x:0},[pulse*2]);
  check('fx GL/WGSL',val.r === expect && out[0].r === expect);
}

// Run the generated position decision block. Stub geometric queries and
// hashes at deterministic values, leaving the actual gates intact.
const opts = {particleRules:true,particleRulesLive:true,spawnRuleGate:true,spawnKin:true};
const position = Pos.buildPositionFragment(opts);
const fragment = R.respawnFragment(position);
const gates = fragment.slice(fragment.indexOf('bool doRespawn'),fragment.lastIndexOf('}'))
  .replace(/\/\/.*$/gm,'').replace(/\b(?:bool|float|vec[234]) (\w+) =/g,'let $1 =')
  .replace('vec3 snC;', 'let snC;').replace('gl_FragColor = vec4(1.0); return;', 'return 1;').replace('discard;', 'return 0;');
const baseGates = {
  spawnActivating:false,age:1,uAgeMax:1,uDelta:.25,uTime:1,uAgeEnabled:false,uEmissionCurveEnabled:false,
  uSpawnEventEnabled:false,uSpawnTime:1,uSpawnEventTime:1,uSpawnEventCount:1,spawnEventHash:()=>0,
  uKillBoundary:false,pos:new V(2,0,0),uBounceRadius:1,collisionContact:false,uCollisionKill:false,
  uSpawnCollideKill:false,vel:2,dot:(a)=>a,uSdfEnabled:false,uKillMask:false,uKillMaskTex:{rgb:0},
  uKillMaskThreshold:.5,uKillMaskInvert:false,uGroupKillEnabled:false,uGroupSlot:0,uGroupMode:0,
  uGroupHigh:0,uGroupLow:0,uGroupInvert:false,kaloGroupMembership:()=>0,kaloAttrChannel:()=>0,
  uParticleRuleKillEnabled:false,uParticleRuleLiveKillEnabled:false,uSpawnRuleGateEnabled:false,
  uSpawnKinBirthEnabled:false,uSpawnKinBirthTex:{a:1},uRuleLiveTex:{r:8224},uAttrTex:{a:32},vUv:0,texture2D:t=>t,
};
const decide = compileJs(gates,Object.keys(baseGates));
const cases = {
  age:{uAgeEnabled:true},event:{uSpawnEventEnabled:true},boundary:{uKillBoundary:true},
  collision:{collisionContact:true,uCollisionKill:true},impact:{collisionContact:true,uSpawnCollideKill:true},
  mask:{uKillMask:true},group:{uGroupKillEnabled:true},baked:{uParticleRuleKillEnabled:true},
  live:{uParticleRuleLiveKillEnabled:true},spawn:{uSpawnRuleGateEnabled:true},kin:{uSpawnKinBirthEnabled:true},
  idle:{},first:{spawnActivating:true},below:{uAgeEnabled:true,age:0},miss:{uSpawnEventEnabled:true,uSpawnEventCount:0},
};
const pulses = {};
for (const [name,values] of Object.entries(cases)) {
  pulses[name] = decide(...Object.values({...baseGates,...values}));
  check('C2-8 '+name,pulses[name] === Number(!['idle','first','below','miss'].includes(name)));
}
console.log('position',J(pulses));
const posW = positionRespawnWgsl(), demW = lifecycleRespawnWgsl();
const storage = s => (s.match(/@binding\(\d+\) var<storage/g) ?? []).length;
const samplers = s => (s.match(/^uniform sampler2D /gm) ?? []).length;
const heavy = parse([rule('g',setGroup('g1'),EVERYTHING),rule('v',{type:'vel-scale',factor:.25},
  EVERYTHING+' + grp_g1 + stateage + wasrespawned'),reset,watch]);
const counts = [L.buildRuleEvalFragment(heavy,SPLIT), L.buildRuleEvalMemberFragment(heavy,SPLIT),
  L.buildRuleVelEffectsFragment(heavy,{...SPLIT,part:0}),L.buildAuxRuleEvalFragment(parse([watch,rule('s',setState(1),'vel + sdf + age')]),SPLIT)].map(samplers);
const buffers = [posW,demW,L.buildRuleEvalWgsl(mixed,SPLIT),fxW].map(storage);
console.log('samplers main/member/fx/aux',counts,'storage pos/lifecycle/rep/fx',buffers);
check('budget',Math.max(...counts)<=16 && buffers.join() === '5,10,5,5');
check('DEM packed binding',demW.includes('var<storage, read_write> dKind') && demW.includes('(dKind[idx] & 1u) == 0u'));
const plain = src('lib/webgpuCompute.ts');
const js = code => code.replace(/(\d+)u\b/g,'$1');
const standard = [...posW.matchAll(/if \((age > u.ageMax|\((?:rule|live)Mask & 32u\) != 0u)\) \{[\s\S]*?(packedKind\[idx\] \|= 4u;)/g)];
check('WGSL all three position decisions',standard.length === 3);
const runPos = compileJs(js(standard.map(([,cond,write])=>'if ('+cond+') '+write).join('\n')),['idx','packedKind','age','u','ruleMask','liveMask']);
const pack = compileJs(js(plain.match(/packedKind\[i\] = .*?;/)[0]),['i','packedKind','kind']);
const dem = compileJs(js(demW.match(/dKind\[idx\] &= 3u;/)[0]+' if (age > du.ageMax) '+demW.match(/dKind\[idx\] \|= 2u;/)[0]),['idx','dKind','age','du']);
for (const args of [[2,0,0],[0,32,0],[0,0,32],[0,0,0]]) {
  const word = [0];
  runPos(0,word,args[0],{ageMax:1},args[1],args[2]);
  pack(0,word,[1]);
  runPos(0,word,0,{ageMax:1},0,0);
  check('WGSL skip '+args,word[0] === (args.some(Boolean)?3:1));
}
const w = [5];
dem(0,w,0,{ageMax:1});
check('mixed grain cancels provisional',w[0] === 1);
dem(0,w,2,{ageMax:1});
check('DEM wrap',w[0] === 3);
const sha = s=>createHash('sha256').update(s).digest('hex');
const digest = sha([Pos.buildPositionFragment(),position,Pos.buildPositionFragment({...opts,ageJitter:true,localTime:true,particleRulesLiveMerged:true})].join('\0'));
check('C2-9 GLSL SHA-256',digest === '44ded8a71b5999acde47f253f84287ae20fa3093d71f6b3cda5f0d504355b63c');
check('C2-9 WGSL SHA-256',sha(plain.slice(plain.indexOf('const POS_WGSL'),plain.indexOf('export type WebGPUComputeState'))) === '32c14ae4a41fe122934630f0c43d859ce5f50ee8ad066978092b77876326c7bc');
// Mock device adapted from wavec-ki10-dem-sleep, with a ten-buffer limit.
class FakeBuffer {
  constructor(device, desc) {
    this.device = device;
    this.size = desc.size;
    this.usage = desc.usage;
    this._data = new ArrayBuffer(desc.size);
    this.mapState = 'unmapped';
    this.destroyCount = 0;
    this._mapResolve = null;
  }
  mapAsync() {
    if (this.device.holdMaps) return new Promise((resolve) => { this._mapResolve = resolve; });
    this.mapState = 'mapped';
    return Promise.resolve();
  }
  settleMap() {
    this.mapState = 'mapped';
    if (this._mapResolve) { const r = this._mapResolve; this._mapResolve = null; r(); }
  }
  getMappedRange() { return this._data; }
  unmap() { this.mapState = 'unmapped'; }
  destroy() { this.destroyCount += 1; }
}
class FakeTexture {
  createView() { return { fakeView: true }; }
  destroy() { this.destroyCount = (this.destroyCount ?? 0) + 1; }
}
const makeFakeDevice = () => {
  const device = {
    buffers: [],
    bindGroupLog: [],
    holdMaps: false,
    limits: { maxStorageBuffersPerShaderStage: 10, maxStorageBufferBindingSize: 2 ** 31 - 1 },
    queue: {
      writeBuffer(buf, offset, data, dataOffset = 0, size) {
        const view = data instanceof ArrayBuffer
          ? new Uint8Array(data, dataOffset, size)
          : new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? data.byteLength);
        new Uint8Array(buf._data, offset, view.byteLength).set(view);
      },
      writeTexture() {},
      submit() {},
      onSubmittedWorkDone: () => Promise.resolve(),
    },
    createBuffer(desc) { const b = new FakeBuffer(device, desc); device.buffers.push(b); return b; },
    createTexture() { return new FakeTexture(); },
    createSampler() { return {}; },
    createShaderModule({ code }) { return { code }; },
    createBindGroupLayout(desc) { return { desc }; },
    createPipelineLayout(desc) { return { desc }; },
    createComputePipeline(desc) {
      return { getBindGroupLayout: () => desc.layout?.desc?.bindGroupLayouts[0] ?? ({ autoLayoutFor: desc.compute?.module?.code?.slice(0, 24) ?? '' }) };
    },
    createBindGroup(desc) {
      const layout = desc.layout?.desc?.entries;
      if (layout) {
        const ids = entries => entries.map(e=>e.binding).sort((a,b)=>a-b).join();
        check('layout matches bindings',ids(layout) === ids(desc.entries),ids(desc.entries));
        check('storage budget',layout.filter(e=>e.buffer?.type?.includes('storage')).length <= 10);
      }
      device.bindGroupLog.push(desc.entries.map((e) => e.resource.buffer));
      return { desc };
    },
    // WEBGPU-LAZY-INIT follow-up: destroyWebGPUCompute now
    // destroys the device itself; the fake device carries
    // the spec-guaranteed method (no assertion changes).
    destroy() {},
    createCommandEncoder() {
      return {
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        copyBufferToBuffer(s, so, d, doff, size) {
          new Uint8Array(d._data, doff, size).set(new Uint8Array(s._data, so, size));
        },
        copyBufferToTexture() {},
        copyTextureToBuffer() {},
        clearBuffer(buf) { new Uint8Array(buf._data).fill(0); },
        finish: () => ({}),
      };
    },
  };
  return device;
};
const device = makeFakeDevice();
const LIMIT_NAMES = [
  'maxTextureDimension1D', 'maxTextureDimension2D', 'maxTextureDimension3D',
  'maxTextureArrayLayers', 'maxBindGroups', 'maxBindingsPerBindGroup',
  'maxDynamicUniformBuffersPerPipelineLayout', 'maxDynamicStorageBuffersPerPipelineLayout',
  'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage',
  'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage',
  'maxUniformBuffersPerShaderStage', 'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize', 'minUniformBufferOffsetAlignment',
  'minStorageBufferOffsetAlignment', 'maxVertexBuffers', 'maxBufferSize',
  'maxVertexAttributes', 'maxVertexBufferArrayStride', 'maxInterStageShaderVariables',
  'maxColorAttachments', 'maxColorAttachmentBytesPerSample',
  'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupsPerDimension',
];
const adapterLimits = Object.fromEntries(LIMIT_NAMES.map((n) => [n, 2 ** 30]));
adapterLimits.maxStorageBuffersPerShaderStage = 10;
const fakeAdapter = {
  limits: adapterLimits,
  features: new Set(),
  info: { vendor: 'fake', architecture: 'fake', isFallbackAdapter: false },
  requestDevice: async () => device,
};
globalThis.GPUBufferUsage = { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
globalThis.GPUMapMode = { READ: 1, WRITE: 2 };
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
Object.defineProperty(globalThis, 'navigator', {
  value: { gpu: { requestAdapter: async () => fakeAdapter } },
  configurable: true,
});

const TEX = 8;
const N = TEX * TEX;
const state = await initWebGPUCompute(TEX, new Float32Array(N * 4), new Float32Array(N * 4));
check('B1 init returns a compute state on the fake device', state !== null);
const demParams = {
  active: true, radius: 4, mass: 512, inertia: 3276.8,
  clumpOffset: 0, clumpShape: 0, subCount: 1,
  subTable: [{ x: 0, y: 0, z: 0, r: 4 }],
  inertiaPar: 3276.8, inertiaPerp: 3276.8, inertiaZ: 3276.8, circumRadius: 4,
  kn: 1e6, kt: 5e5, cn: 100, ct: 50, muS: 0.6, muFloor: 0.6,
  rollingFriction: 0.46, localDamping: 0, historySlots: 12,
  maxSubsteps: 64, autoQuality: false, cellSize: 8, gridDim: 8,
  floorEnabled: false, floorY: -50, sdfEnabled: false, sdfShape: 0,
  sdfX: 0, sdfY: 0, sdfZ: 0, sdfSize: 1,
  mouseEnabled: false, mousePos: { x: 0, y: 0, z: 0 }, mouseRadius: 0, mouseMode: 0, mousePaintRate: 0,
  ageEnabled: false, ageMax: 1, ageReplicaCount: 0, ageReplicaStep: 0, replicaAgeBase: 0,
  emitLightEnabled: false, emitLightPos: { x: 0, y: 0, z: 0 },
};

const force = {
  mousePos:demParams.mousePos, emitLightPos:demParams.emitLightPos,
  liveRuleEval: {signature:'p2',wgsl:L.buildRuleEvalWgsl(mixed,SPLIT),interval:2,groupSplit:true},
  liveRuleFxEval: {signature:'p2fx',wgsl:fxW,interval:2},
};
const advance = (f,d) => stepWebGPUCompute(state,true,1/60,0,1,0,1,0,1,null,f,null,null,d,null);
advance(force,demParams);
const packed = state.liveRep.pulse.kind;
const bindings = () => device.bindGroupLog.filter(b=>b.includes(packed)).map(b=>b.length);
check('REP/FX/pack/DEM packed',bindings().join() === '7,7,2,11',J(bindings()));
device.bindGroupLog.length = 0;
advance(force,null);
check('skip REP/FX, still pack/position',bindings().join() === '2,9',J(bindings()));
advance(null,null);
check('disabled releases pulse',state.liveRep === null && packed.destroyCount === 1);
destroyWebGPUCompute(state);

console.log(checks+' checks, '+failures+' failures');
if (failures) process.exitCode = 1;
