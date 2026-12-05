/**
 * WP28-S3-S2 — 属性書き込み（set-attr）パスへの集約供給の検証。
 * WP28-S3 は供給を REP へ、欠陥F は fx 経路へ届けたが、set-attr
 * ルールが条件・値式で集計変数を読む形は書き込みパスに供給が
 * 無く fallback のままだった。本単位で書き込みパスも同じ保持
 * ベクトルから uAggData を引く。
 * 対象: fix-work ツリーの lib/gpgpuParticleRulesLive.ts、
 * components/gpgpuAttrDynPass.ts、components/sceneGpgpuSystem.tsx
 */
import { createRequire } from 'node:module';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

const ROOT = process.cwd();
const { build } = createRequire(join(ROOT, 'package.json'))('esbuild');
const entryFile = join(ROOT, 'scripts', `.wp28s3s2-entry-${process.pid}.mts`);
writeFileSync(entryFile, `
export { collectPipelineAggregateBindings, computeAggregateSupply, aggregateSupplyVars } from '${join(ROOT, 'lib/pipelineAggregateSupply.ts')}';
export { classifyLiveRules, buildRuleAttrWriteFragment, evaluateLiveRuleStep } from '${join(ROOT, 'lib/gpgpuParticleRulesLive.ts')}';
`);
const bundlePath = join(ROOT, 'scripts', `.wp28s3s2-bundle-${process.pid}.mjs`);
await build({ entryPoints: [entryFile], bundle: true, platform: 'node', format: 'esm', outfile: bundlePath, logLevel: 'silent' });
const M = await import(bundlePath);
rmSync(entryFile, { force: true });
rmSync(bundlePath, { force: true });

// Fixtures: the stage-3 shape. Group ga = slot0 above 0.5;
// members are particles 0 and 2 (count 2, mean 0.85,
// centroid (2, 0, 0)).
const defs = [{
  id: 'ga', name: 'A',
  source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } },
}];
const attr = new Float32Array([0.9, 0, 0, 0, 0.2, 0, 0, 0, 0.8, 0, 0, 0, 0.1, 0, 0, 0]);
const positions = new Float32Array([1, 0, 0, 0, 1, 0, 3, 0, 0, 0, 0, 9]);
const graphOf = (nodes, edges) => ({ version: 1, nodes, edges });
const aggGraph = graphOf([
  { id: 'gdef', kind: 'group-def', label: 'GA', enabled: true, params: { id: 'ga' } },
  { id: 'aggCount', kind: 'group-aggregate', label: 'Count', enabled: true, params: { kind: 'count' } },
  { id: 'aggMean', kind: 'group-aggregate', label: 'Mean', enabled: true, params: { kind: 'mean-slot', slot: 0 } },
  { id: 'aggCen', kind: 'group-aggregate', label: 'Cen', enabled: true, params: { kind: 'centroid' } },
], [
  { id: 'e1', from: 'gdef', to: 'aggCount', kind: 'data', fromPort: 'group', toPort: 'group' },
  { id: 'e2', from: 'gdef', to: 'aggMean', kind: 'data', fromPort: 'group', toPort: 'group' },
  { id: 'e3', from: 'gdef', to: 'aggCen', kind: 'data', fromPort: 'group', toPort: 'group' },
]);
const { bindings } = M.collectPipelineAggregateBindings(aggGraph, ['a']);
const supply = M.computeAggregateSupply(bindings, { groupDefs: defs, attrData: attr, count: 4, positions });
check('fixture: supply carries count / mean / centroid',
  supply[0] === 2 && near(supply[4], 0.85) && near(supply[9], 2));

const NAMES = ['a'];
const condAgg = {
  id: 'cond-agg', enabled: true, target: { type: 'all' },
  condition: 'agg_aggcount > 1', action: { type: 'set-attr', slot: 'a', expr: '0.5' },
};
const valAgg = {
  id: 'val-agg', enabled: true, target: { type: 'all' },
  condition: '', action: { type: 'set-attr', slot: 'a', expr: 'agg_aggmean' },
};
const cenAgg = {
  id: 'cen-agg', enabled: true, target: { type: 'all' },
  condition: '', action: { type: 'set-attr', slot: 'a', expr: 'aggx_aggcen * 0.1' },
};
const plain = {
  id: 'plain', enabled: true, target: { type: 'all' },
  condition: 'age > 0.5', action: { type: 'set-attr', slot: 'a', expr: '0.25' },
};
const ALL = [condAgg, valAgg, cenAgg, plain];
const withSupply = { names: NAMES, names2: [], groupDefs: defs, aggregateBindings: bindings, aggregatesAvailable: true };
const noSupply = { names: NAMES, names2: [], groupDefs: defs, aggregateBindings: bindings, aggregatesAvailable: false };
const noBindings = { names: NAMES, names2: [], groupDefs: defs };

// --- classification ---
{
  const c = M.classifyLiveRules(ALL, withSupply);
  check('classify: agg in a set-attr condition classifies live while the supply runs',
    c[0].route === 'live' && c[0].setAttrSlot === 0, `got ${c[0].route}/${c[0].reason}`);
  check('classify: agg in a set-attr value classifies live while the supply runs',
    c[1].route === 'live' && c[1].setAttrSlot === 0, `got ${c[1].route}/${c[1].reason}`);
  check('classify: centroid var in a set-attr value classifies live',
    c[2].route === 'live', `got ${c[2].route}/${c[2].reason}`);
  check('classify: plain set-attr stays live', c[3].route === 'live');
  const off = M.classifyLiveRules(ALL, noSupply);
  check('classify: without the supply the agg condition rule falls back with its reason',
    off[0].route === 'never' && off[0].reason === 'set-attr-live-only-agg-without-supply',
    `got ${off[0].route}/${off[0].reason}`);
  check('classify: without the supply the agg value rule falls back with its reason',
    off[1].route === 'never' && off[1].reason === 'set-attr-live-only-agg-without-supply',
    `got ${off[1].route}/${off[1].reason}`);
  check('classify: without the supply the plain rule stays live', off[3].route === 'live');
  const none = M.classifyLiveRules(ALL, noBindings);
  check('classify: without bindings the agg rules cannot go live',
    none[0].route !== 'live' && none[1].route !== 'live' && none[2].route !== 'live');
  check('classify: without bindings the plain rule stays live', none[3].route === 'live');
}
// --- write fragment ---
{
  const frag = M.buildRuleAttrWriteFragment([condAgg, valAgg, cenAgg], withSupply);
  check('fragment: the write fragment stands for agg writers', typeof frag === 'string');
  check('fragment: declares the supply uniform', frag.includes('uniform vec4 uAggData[16];'));
  check('fragment: the condition reads the scalar channel', frag.includes('uAggData[0].x'));
  check('fragment: the value reads the mean channel', frag.includes('uAggData[1].x'));
  check('fragment: the value reads the centroid channel', frag.includes('uAggData[2].y'));
  const plainFrag = M.buildRuleAttrWriteFragment([plain], withSupply);
  check('fragment: a writer reading no aggregate carries no supply uniform (byte discipline)',
    typeof plainFrag === 'string' && !plainFrag.includes('uAggData'));
  check('fragment: no live writer while the supply is off -> no pass',
    M.buildRuleAttrWriteFragment([condAgg, valAgg], noSupply) === null);
  check('fragment: no bindings -> no pass for agg writers',
    M.buildRuleAttrWriteFragment([valAgg], noBindings) === null);
}
// --- twin agreement ---
{
  const vars = M.aggregateSupplyVars(bindings, supply);
  const classified = M.classifyLiveRules([valAgg], withSupply);
  const step = M.evaluateLiveRuleStep(classified, { slots: [0.2, 0, 0, 0], vars }, defs);
  check('twin: the value-agg write lands the supplied mean',
    step.attrWrites[0] !== null && near(step.attrWrites[0], 0.85), `got ${step.attrWrites[0]}`);
  const classifiedCond = M.classifyLiveRules([condAgg], withSupply);
  const hit = M.evaluateLiveRuleStep(classifiedCond, { slots: [0.2, 0, 0, 0], vars }, defs);
  check('twin: the condition-agg write lands while the count matches',
    hit.attrWrites[0] === 0.5, `got ${hit.attrWrites[0]}`);
  const miss = M.evaluateLiveRuleStep(classifiedCond,
    { slots: [0.2, 0, 0, 0], vars: { ...vars, agg_aggcount: 1 } }, defs);
  check('twin: the condition-agg write stays off when the count does not match',
    miss.attrWrites[0] === null, `got ${miss.attrWrites[0]}`);
}
// --- scene / pass wiring pins ---
{
  const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  check('wiring: the scene builds the write fragment with the aggregate bindings',
    (scene.match(/aggregatesAvailable: aggregateBindings\.length > 0/g) ?? []).length >= 2);
  check('wiring: the write signature covers the bindings',
    (scene.match(/\|agg:\$\{aggregateBindingsSignature\}`/g) ?? []).length >= 3);
  check('wiring: the write run passes the held supply vectors',
    scene.includes('aggData: aggregateBindings.length > 0 ? aggregateSupplyRef.current.vectors : null'));
  const pass = readFileSync(join(ROOT, 'components', 'gpgpuAttrDynPass.ts'), 'utf8');
  check('wiring: the dyn pass carries the uAggData uniform and copies aggData in',
    pass.includes('uAggData') && pass.includes('extra.aggData'));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('ALL PASS');
