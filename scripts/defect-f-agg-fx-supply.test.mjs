// Defect F regression pin (2026-12-01): the WP28 stage 3
// aggregate supply reached only the REP evaluation. An fx
// rule (vel-scale / vel-cap / vel-align / pose) whose
// condition reads an aggregate variable classified live —
// the REP classification sees the supply — but the fx
// fragment builder was never handed the bindings, so the
// rule dropped out of the fx fragment in silence and its
// effect never acted (column-11 item 12: the condition
// agg_aggcount > 100 with a count of ~2048 never fired,
// while the same action with an empty condition fired).
// The builder and the fragment already resolved aggregate
// variables and declared the supply uniform; the fix hands
// the bindings through buildRuleVelEffectsFragments,
// binds the held values in the fx pass, and hands the
// scene's supply vectors to the fx run. This test pins the
// fragment behaviour and the three wiring points.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'defect-f-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { buildRuleVelEffectsFragments } from './lib/gpgpuRuleVelEffects.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const GROUPS = JSON.stringify([{ id: 'ga', name: 'A', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } } }]);
const GRAPH = JSON.stringify({
  format: 'pipeline-graph-v1',
  nodes: [
    { id: 'gdef', kind: 'group-def', label: 'GA', enabled: true, params: { id: 'ga' } },
    { id: 'aggCount', kind: 'group-aggregate', label: 'Count', enabled: true, params: { kind: 'count' } },
  ],
  edges: [{ id: 'e1', from: 'gdef', to: 'aggCount', kind: 'data', fromPort: 'group', toPort: 'group' }],
});
const RULES = (cond) => JSON.stringify([
  { id: 'rep', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'set-state', state: 1 } },
  { id: 'aggfx', enabled: true, target: { type: 'all' }, condition: cond, action: { type: 'vel-scale', factor: 0.05 } },
]);
const base = {
  gpgpuGroupsData: GROUPS,
  gpgpuAttrNames: ['a', 'b', 'c', 'd'],
  gpgpuAttrNames2: ['', '', '', ''],
};

// -- the defect case: graph present, condition reads the aggregate ----------------
const withGraph = M.buildRuleVelEffectsFragments({
  ...base, gpgpuPipelineGraph: GRAPH, gpgpuParticleRulesLive: RULES('agg_aggcount > 100'),
});
check('fx fragments build with an aggregate-conditioned fx rule', withGraph !== null);
check('fragment A declares the supply uniform',
  withGraph !== null && withGraph.fragmentA.includes('uniform vec4 uAggData[16];'));
check('fragment A reads the binding slot for the condition',
  withGraph !== null && withGraph.fragmentA.includes('uAggData[0].x'));
check('fragment A carries the vel-scale effect',
  withGraph !== null && withGraph.fragmentA.includes('0.05'));

// -- no graph: the rule falls back, exactly as before the fix ----------------------
const noGraph = M.buildRuleVelEffectsFragments({
  ...base, gpgpuParticleRulesLive: RULES('agg_aggcount > 100'),
});
check('without the graph the aggregate rule still falls back (fragments null)',
  noGraph === null);

// -- graph present but no aggregate condition: no declaration (byte discipline) ----
const plain = M.buildRuleVelEffectsFragments({
  ...base, gpgpuPipelineGraph: GRAPH, gpgpuParticleRulesLive: RULES(''),
});
check('plain fx fragments build', plain !== null);
check('no aggregate condition, no supply declaration',
  plain !== null && !plain.fragmentA.includes('uAggData'));

// -- wiring pins ---------------------------------------------------------------------
const pass = readFileSync(join(ROOT, 'components', 'gpgpuRuleVelEffectsPass.ts'), 'utf8');
check('the fx pass declares the uAggData uniform',
  pass.includes('uAggData: {') && pass.includes('new THREE.Vector4()'));
check('the fx pass binds aggData', pass.includes('bindings.aggData') && pass.includes('target[i].copy(src)'));
const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
check('the scene hands the held supply vectors to the fx run',
  scene.includes('aggData: aggregateBindings.length > 0 ? aggregateSupplyRef.current.vectors : null'));
check('the fx pass signature carries the aggregate bindings signature',
  scene.includes('|agg:${aggregateBindingsSignature}`'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
