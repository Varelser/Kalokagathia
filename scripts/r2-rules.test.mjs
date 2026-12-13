// FIX-R2-G3-RULES dedicated test: (G3-9) a live rule list that
// only references an aggregate variable stands the eval
// fragment when the aggregate options are passed, and not
// without them; (G3-10) the scene shares one supply refresh
// between the REP and fx blocks.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync, readFileSync } from 'node:fs';

const ROOT = process.cwd();
const esbuild = createRequire(join(ROOT, 'package.json'))('esbuild');
let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

const entry = join(tmpdir(), 'r2-rules-entry.ts');
writeFileSync(entry, [
  `export { liveRuleEvalStands, serializeLiveParticleRules } from ${JSON.stringify(join(ROOT, 'lib/gpgpuParticleRulesLive.ts'))};`,
  `export { collectPipelineAggregateBindings } from ${JSON.stringify(join(ROOT, 'lib/pipelineAggregateSupply.ts'))};`,
  '',
].join('\n'));
const outfile = join(tmpdir(), 'r2-rules-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const M = await import(outfile);

// A binding collected from a small pipeline graph (the shape
// layer1-wp28-stage3-supply.test.mjs proves), and a rule whose
// condition reads the aggregate variable.
const graphOf = (nodes, edges) => ({ version: 1, nodes, edges });
const aggGraph = graphOf([
  { id: 'gdef', kind: 'group-def', label: 'GA', enabled: true, params: { id: 'ga' } },
  { id: 'aggCount', kind: 'group-aggregate', label: 'Count', enabled: true, params: { kind: 'count' } },
], [
  { id: 'e1', from: 'gdef', to: 'aggCount', kind: 'data', fromPort: 'group', toPort: 'group' },
]);
const bindings = M.collectPipelineAggregateBindings(aggGraph, []).bindings;
check('one binding collects', bindings.length === 1);
const rules = M.serializeLiveParticleRules([{
  id: 'agg-rule', enabled: true, target: { type: 'all' },
  condition: 'agg_aggCount > 1', action: { type: 'kill' },
}]);
check('rule serialises', typeof rules === 'string' && rules.length > 0);
const baseOpts = { names: [], names2: [], groupDefs: [], densityAvailable: true };
check('without aggregate options the eval does not stand', M.liveRuleEvalStands(rules, baseOpts) === false);
check('with aggregate options the eval stands', M.liveRuleEvalStands(rules, { ...baseOpts, aggregateBindings: bindings, aggregatesAvailable: true }) === true);
check('bindings declared but unavailable: does not stand', M.liveRuleEvalStands(rules, { ...baseOpts, aggregateBindings: bindings, aggregatesAvailable: false }) === false);

const runtime = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
check('runtime passes the aggregate options', runtime.includes('aggregateBindings: liveAggregateBindings,') && runtime.includes('aggregatesAvailable: liveAggregateBindings.length > 0,'));
check('runtime resolves bindings like the scene', runtime.includes('collectPipelineAggregateBindings(liveAggregateGraph, normalizeAttrNames(config.gpgpuAttrNames)).bindings'));

const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
check('scene defines one shared refresh', scene.includes('const refreshAggregateSupply = (): void => {'));
check('REP block calls the shared refresh', scene.includes('refreshAggregateSupply();\n            if (aggregateSupplyRefreshed) {'));
check('fx block refreshes when the REP did not', scene.includes('if (!aggregateSupplyRefreshed && aggregateBindings.length > 0) refreshAggregateSupply();'));
check('the computation exists exactly once', (scene.match(/computeAggregateSupply\(aggregateBindings, \{/g) || []).length === 1);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
