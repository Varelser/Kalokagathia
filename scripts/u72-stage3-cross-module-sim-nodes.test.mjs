#!/usr/bin/env node
// u72-stage3-cross-module-sim-nodes.test.mjs — U7-2 stage 3
// (#503): UE5 #29 (a multi-stage GLSL module form + the
// spawn stage) and V10 (sim-composition node kinds in the
// pipeline graph). Determination: determination-u72-20261223.md
// H-1/H-6/H-9/H-11/H-12; brief: brief-u72-stage3-20261224.md §3.
//
// Pins:
// (#29-a) the stage vocabulary gains 'spawn-fragment'; the
//   seven legacy stages and their registered contracts are
//   unchanged;
// (#29-b) the spawn point contract is registered with the
//   birth seam's interface (pos / vel readwrite, uTime /
//   uDelta read), its validation refuses the declaration /
//   preprocessor / framebuffer tokens, and its harness
//   carries the snippet in the documented block scope;
// (#29-c) one module definition holds entries into several
//   points across spawn / update / drawing stages;
//   structural defects refuse the definition wholesale,
//   unknown points are reported by collation (never
//   dropped), the document grammar round-trips losslessly
//   and refuses broken documents wholesale, and per-entry
//   resolution delegates to the consuming point's own
//   forbidden-token list;
// (V10-a) the sim-composition kinds sim-pyro / sim-smoke /
//   sim-solver are registered at the registry tail with
//   the action flow's port shape, all legacy kinds and
//   value types unchanged, and the palette offers them;
// (V10-b) a graph carrying sim nodes validates, serialises
//   and parses losslessly; the composition collector
//   surfaces the declared blocks in document order with
//   wired targets and solver families, reports an unknown
//   family, and the compiler result carries the collection
//   while its rules stay identical to the same graph
//   without sim nodes.
//
// Run: node scripts/u72-stage3-cross-module-sim-nodes.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One bundle for every module under test: the injection
// registry is module state, so the point contracts must be
// registered into the SAME instance the module layer reads
// (the stdin re-export shape of the older cross-module
// tests, e.g. 5brem0-mirror-predicate).
async function loadAll() {
  const lib = (rel) => JSON.stringify(join(ROOT, rel));
  const out = await build({
    stdin: {
      contents: [
        `export * as INJ from ${lib('lib/glslInjection.ts')};`,
        `export * as FORCE from ${lib('lib/gpgpuCustomForce.ts')};`,
        `export * as SPAWN from ${lib('lib/gpgpuSpawnGlsl.ts')};`,
        `export * as MOD from ${lib('lib/glslModules.ts')};`,
        `export * as P from ${lib('lib/pipelineGraph.ts')};`,
        `export * as COMP from ${lib('lib/pipelineCompiler.ts')};`,
        `export * as SIMC from ${lib('lib/pipelineSimComposition.ts')};`,
        `export * as CANVAS from ${lib('lib/pipelineCanvas.ts')};`,
        `export * as SOLVER from ${lib('lib/solverFamilyRegistry.ts')};`,
      ].join('\n'),
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const { INJ, FORCE, SPAWN, MOD, P, COMP, SIMC, CANVAS, SOLVER } = await loadAll();

// ---- (#29-a) stage vocabulary -------------------------------------------------
{
  check('s1 stage list has 8 stages', INJ.GLSL_INJECTION_STAGES.length === 8);
  check('s2 spawn stage is present', INJ.GLSL_INJECTION_STAGES.includes('spawn-fragment'));
  const legacy = [
    'simulation-fragment', 'post-fragment', 'particle-vertex', 'particle-fragment',
    'volume-fragment', 'geom-vertex', 'geom-fragment',
  ];
  check('s3 all seven legacy stages remain', legacy.every((s) => INJ.GLSL_INJECTION_STAGES.includes(s)));
  check('s4 spawn stage comes first (birth first)', INJ.GLSL_INJECTION_STAGES[0] === 'spawn-fragment');
}

// ---- (#29-b) the spawn point ----------------------------------------------------
{
  const contract = INJ.getGlslInjection('gpgpu-spawn-glsl');
  check('p1 spawn contract is registered', Boolean(contract));
  check('p2 spawn contract stage', contract && contract.stage === 'spawn-fragment');
  check('p3 spawn interface is pos/vel readwrite + uTime/uDelta read',
    contract
    && contract.variables.length === 4
    && contract.variables[0].name === 'pos' && contract.variables[0].access === 'readwrite'
    && contract.variables[1].name === 'vel' && contract.variables[1].access === 'readwrite'
    && contract.variables[2].name === 'uTime' && contract.variables[2].access === 'read'
    && contract.variables[3].name === 'uDelta' && contract.variables[3].access === 'read');
  check('p4 spawn backends declare webgl only',
    contract && contract.backends.webgl === 'supported'
    && contract.backends.webgpu === 'unsupported'
    && contract.backends.cpu === 'unsupported');
  check('p5 legacy custom-force contract is unchanged',
    INJ.getGlslInjection('gpgpu-custom-force')?.stage === 'simulation-fragment'
    && INJ.getGlslInjection('gpgpu-custom-force')?.maxLength === FORCE.CUSTOM_FORCE_MAX_LENGTH
    && INJ.getGlslInjection('gpgpu-custom-force')?.variables.length === 4);
  check('p6 a plain spawn snippet validates', SPAWN.validateSpawnGlslCode('vel += vec3(0.0, 3.0, 0.0);').ok);
  check('p7 preprocessor refused', !SPAWN.validateSpawnGlslCode('#define X 1\nvel = vec3(0.0);').ok);
  check('p8 main definition refused', !SPAWN.validateSpawnGlslCode('void main() { }').ok);
  check('p9 gl_FragColor write refused', !SPAWN.validateSpawnGlslCode('gl_FragColor = vec4(1.0);').ok);
  check('p10 texture sampling refused', !SPAWN.validateSpawnGlslCode('vel = texture2D(uTex, vec2(0.0)).xyz;').ok);
  const harness = SPAWN.buildSpawnGlslHarness('vel += vec3(1.0);');
  check('p11 harness carries the snippet in the documented scope',
    harness.includes('vec3 pos = vec3(0.0);')
    && harness.includes('vec3 vel = vec3(0.0);')
    && harness.includes('vel += vec3(1.0);')
    && harness.includes('uniform float uTime;'));
  const resolved = SPAWN.resolveSpawnGlslSnippet('vel = vec3(0.0);', []);
  check('p12 snippet without directives resolves identically',
    resolved.ok && resolved.code === 'vel = vec3(0.0);');
}

// The spawn point's own forbidden-token list, mirrored here
// for the delegation checks (the list itself stays with the
// point module; the module layer invents none).
const SPAWN_FORBIDDEN_FOR_TEST = [
  { token: 'gl_FragColor', reason: 'no framebuffer write' },
];

// ---- (#29-c) the multi-stage module form -----------------------------------------
{
  // A drawing-stage point registered by the test itself, so
  // the module can span spawn / update / drawing.
  INJ.registerGlslInjection({
    id: 'test-particle-fragment',
    stage: 'particle-fragment',
    variables: [{ name: 'color', type: 'vec4', access: 'readwrite' }],
    backends: { webgl: 'supported', webgpu: 'unsupported', cpu: 'unsupported' },
    maxLength: 4000,
    buildHarness: (code) => code,
  });
  const moduleDef = {
    id: 'burst-module',
    entries: [
      { pointId: 'gpgpu-spawn-glsl', code: 'vel += vec3(0.0, 4.0, 0.0);' },
      { pointId: 'gpgpu-custom-force', code: 'vel += vec3(sin(uTime), 0.0, 0.0) * uDelta;' },
      { pointId: 'test-particle-fragment', code: 'color.a *= 0.9;' },
    ],
  };
  check('m1 a cross-stage module validates', MOD.validateGlslModuleDef(moduleDef).ok);
  const collation = MOD.collateGlslModule(moduleDef);
  check('m2 collation covers spawn + update + drawing in stage order',
    sameJson(collation.stages, ['spawn-fragment', 'simulation-fragment', 'particle-fragment']));
  check('m3 collation has no unknown points', collation.unknownPointIds.length === 0);
  check('m4 entry lookup by point', MOD.glslModuleEntryForPoint(moduleDef, 'gpgpu-spawn-glsl')?.code.includes('4.0'));
  check('m5 entry lookup misses cleanly', MOD.glslModuleEntryForPoint(moduleDef, 'nope') === null);

  check('m6 duplicate point entry refused',
    !MOD.validateGlslModuleDef({ id: 'x', entries: [
      { pointId: 'gpgpu-spawn-glsl', code: 'a' }, { pointId: 'gpgpu-spawn-glsl', code: 'b' },
    ] }).ok);
  check('m7 empty entries refused', !MOD.validateGlslModuleDef({ id: 'x', entries: [] }).ok);
  check('m8 bad module id refused', !MOD.validateGlslModuleDef({ id: '9bad', entries: [{ pointId: 'a', code: 'b' }] }).ok);
  check('m9 code over the point cap refused',
    !MOD.validateGlslModuleDef({ id: 'x', entries: [{ pointId: 'gpgpu-spawn-glsl', code: 'x'.repeat(4001) }] }).ok);

  const withGhost = {
    id: 'ghost-module',
    entries: [
      { pointId: 'gpgpu-spawn-glsl', code: 'vel = vec3(0.0);' },
      { pointId: 'no-such-point', code: 'whatever' },
    ],
  };
  check('m10 a module with an unknown point still validates structurally',
    MOD.validateGlslModuleDef(withGhost).ok);
  const ghostCollation = MOD.collateGlslModule(withGhost);
  check('m11 unknown point is reported, not dropped',
    sameJson(ghostCollation.unknownPointIds, ['no-such-point'])
    && ghostCollation.entries[1].stage === null
    && sameJson(ghostCollation.stages, ['spawn-fragment']));

  check('m12 module registry round trip',
    MOD.registerGlslModule(moduleDef) && MOD.getGlslModule('burst-module')?.entries.length === 3
    && MOD.listGlslModules().some((m) => m.id === 'burst-module'));
  check('m13 invalid module is refused by the registry',
    MOD.registerGlslModule({ id: 'bad', entries: [] }) === false && MOD.getGlslModule('bad') === undefined);

  const text = MOD.serializeGlslModulesDocument([moduleDef, withGhost]);
  const parsed = MOD.parseGlslModulesDocument(text);
  check('m14 document grammar round-trips losslessly',
    parsed.ok && sameJson(parsed.modules, [moduleDef, withGhost]));
  check('m15 broken JSON refused wholesale', !MOD.parseGlslModulesDocument('{nope').ok);
  check('m16 wrong format refused wholesale',
    !MOD.parseGlslModulesDocument(JSON.stringify({ format: 'other', modules: [] })).ok);
  check('m17 duplicate module ids refused wholesale',
    !MOD.parseGlslModulesDocument(JSON.stringify({
      format: 'glsl-modules-v1', modules: [moduleDef, moduleDef],
    })).ok);
  check('m18 serialise of an invalid definition throws', (() => {
    try { MOD.serializeGlslModulesDocument([{ id: 'x', entries: [] }]); return false; } catch { return true; }
  })());

  // Per-entry resolution delegates to the consuming point's
  // own forbidden-token list.
  const defs = [{ name: 'lift', code: 'vel.y += 2.0;' }];
  const expanded = MOD.resolveGlslModuleEntry(
    { pointId: 'gpgpu-spawn-glsl', code: '// @use lift' }, defs, SPAWN_FORBIDDEN_FOR_TEST,
  );
  check('m19 entry resolution expands shared definitions',
    expanded.ok && expanded.code.includes('vel.y += 2.0;'));
  const refused = MOD.resolveGlslModuleEntry(
    { pointId: 'gpgpu-spawn-glsl', code: 'gl_FragColor = vec4(1.0);' }, [], SPAWN_FORBIDDEN_FOR_TEST,
  );
  check('m20 entry resolution applies the point token list', !refused.ok);
}

// ---- (V10-a) the sim-composition kinds -------------------------------------------
{
  const kinds = Object.keys(P.PIPELINE_NODE_DEFINITIONS);
  // Base registry measured at 97 kinds on the #499 landed
  // base (runtime count); +3 sim kinds = 100.
  check('v1 registry grew by exactly the three sim kinds', kinds.length === 100);
  for (const kind of ['sim-pyro', 'sim-smoke', 'sim-solver']) {
    const def = P.pipelineNodeDefinition(kind);
    check(`v2 ${kind} is registered as a pipeline node`,
      def !== null && def.category === 'pipeline');
    check(`v3 ${kind} has the action port shape`,
      P.pipelinePortType(kind, 'input', 'condition') === 'Bool'
      && P.pipelinePortType(kind, 'input', 'target') === 'Group'
      && P.pipelinePortType(kind, 'output', 'mask') === 'Mask');
  }
  check('v4 legacy kinds are all still registered',
    ['rule-box', 'force-gate', 'custom-force', 'force-chunk', 'sim-zone', 'shape-output', 'cluster', 'spawn']
      .every((k) => P.pipelineNodeDefinition(k) !== null));
  check('v5 value types are unchanged (no new type)',
    sameJson([...P.PIPELINE_VALUE_TYPES],
      ['Scalar', 'Vec3', 'Bool', 'StateId', 'Mask', 'Group', 'Display', 'List', 'Tree', 'Shape']));
  check('v6 the palette offers the sim kinds',
    ['sim-pyro', 'sim-smoke', 'sim-solver'].every((k) => CANVAS.pipelinePaletteKinds().includes(k)));
  check('v7 solver families resolve against the real registry',
    SOLVER.solverFamily('vellum-mesh') !== null && SOLVER.solverFamily('nope') === null);
}

// ---- (V10-b) graphs, collection, compilation --------------------------------------
{
  const graph = {
    format: 'pipeline-graph-v1',
    nodes: [
      { id: 'pool', kind: 'pool-source', label: 'Pool', enabled: true },
      { id: 'grp', kind: 'group-def', label: 'Main group', enabled: true, params: { id: 'main' } },
      { id: 'pyro1', kind: 'sim-pyro', label: 'Pyro block', enabled: true, params: { resolution: 64 } },
      { id: 'smoke1', kind: 'sim-smoke', label: 'Smoke block', enabled: false },
      { id: 'solver1', kind: 'sim-solver', label: 'Solver block', enabled: true, params: { family: 'vellum-mesh' } },
      {
        id: 'rule:kill-old', kind: 'rule-box', label: 'Kill old', enabled: true,
        params: { condition: 'age > 0.9', actionKind: 'kill' },
      },
    ],
    edges: [
      { id: 'e1', from: 'grp', to: 'pyro1', kind: 'data', fromPort: 'group', toPort: 'target' },
      { id: 'e2', from: 'grp', to: 'solver1', kind: 'data', fromPort: 'group', toPort: 'target' },
    ],
  };
  const v = P.validatePipelineGraph(graph);
  check('w1 a graph with sim nodes validates', v.ok);
  const back = P.parsePipelineGraph(P.serializePipelineGraph(v.graph));
  check('w2 serialise/parse round trip is lossless', sameJson(back, v.graph));

  const collected = SIMC.collectPipelineSimComposition(v.graph);
  check('w3 collector surfaces all three blocks in document order',
    collected.entries.length === 3
    && collected.entries[0].nodeId === 'pyro1'
    && collected.entries[1].nodeId === 'smoke1'
    && collected.entries[2].nodeId === 'solver1');
  check('w4 families resolve (pyro / smoke / solver family id)',
    collected.entries[0].family === 'pyro'
    && collected.entries[1].family === 'smoke'
    && collected.entries[2].family === 'vellum-mesh');
  check('w5 wired targets resolve to the group id',
    collected.entries[0].targetGroupId === 'main'
    && collected.entries[2].targetGroupId === 'main'
    && collected.entries[1].targetGroupId === null);
  check('w6 disabled blocks are collected as disabled',
    collected.entries[1].enabled === false && collected.issues.length === 0);

  const badFamily = JSON.parse(JSON.stringify(graph));
  badFamily.nodes.find((n) => n.id === 'solver1').params.family = 'no-such-family';
  const badCollected = SIMC.collectPipelineSimComposition(badFamily);
  check('w7 an unknown solver family is reported as an issue',
    badCollected.issues.length === 1
    && badCollected.issues[0].nodeId === 'solver1'
    && badCollected.issues[0].reason === 'sim-solver-unknown-family');

  const compiled = COMP.compilePipelineGraph(v.graph);
  check('w8 compiler result carries the sim composition',
    compiled.simComposition.entries.length === 3
    && compiled.simComposition.entries[2].family === 'vellum-mesh');
  const withoutSim = JSON.parse(JSON.stringify(graph));
  withoutSim.nodes = withoutSim.nodes.filter((n) => !SIMC.PIPELINE_SIM_NODE_KINDS.includes(n.kind));
  withoutSim.edges = withoutSim.edges.filter((e) => ['pyro1', 'smoke1', 'solver1'].every((id) => e.to !== id));
  const compiledPlain = COMP.compilePipelineGraph(withoutSim);
  check('w9 sim nodes do not change the compiled rules',
    sameJson(compiled.rules, compiledPlain.rules)
    && compiled.forceOrderKey === compiledPlain.forceOrderKey);
  const compiledBad = COMP.compilePipelineGraph(P.validatePipelineGraph(badFamily).graph);
  check('w10 the unknown-family issue reaches the compiler issues',
    compiledBad.issues.some((i) => i.nodeId === 'solver1' && i.reason === 'sim-solver-unknown-family'));
}

console.log(`u72-stage3: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
