#!/usr/bin/env node
// batch3-u8-blender-sim-zone.test.mjs — Batch 3 unit 8:
// Blender Simulation Zone (explicit stateful zone grammar).
//
// Pins:
// (a) Grammar & validation: sim-zone / sim-zone-input /
//     sim-zone-output registry, lossless round-trip, dynamic
//     Scalar ports, strict type checking, refusal of nested
//     zones / unpaired ports / duplicate ports / bad types /
//     id collisions;
// (b) Compilation & Phase BV feedback: wired math inside
//     sim-zone synthesizes to p-referencing expressions on
//     writable dyn slots 0..3, builds a valid GLSL feedback
//     fragment, feeds downstream rule conditions, respects
//     slot discipline (reserved / ext-read-only / duplicate /
//     no-free-slot), and leaves non-zone graphs unchanged;
// (c) CPU twin & Phase BV reset semantics: p == x on frame 0,
//     state accumulation across frames, rule trigger on
//     threshold crossing, reset on bakeTag change (rebake /
//     reseed) and pass rebuild, J2 non-finite guard, and
//     determinism;
// (d) WGSL unsupported 4-point contract:
//     1. detection on the later of (document load, backend);
//     2. notification with backend name in existing diagnostic
//        surfaces (projectExecutionRouting, executionDiagnostics,
//        analyzePipelineWebGpuCoverage);
//     3. behavior: document loads/saves, sim-zone contribution
//        skipped (no partial application), rest of graph runs;
//     4. re-evaluation on WebGL <-> WebGPU switches, zero
//        notice on WebGL (GLSL).
//
// Run: node scripts/batch3-u8-blender-sim-zone.test.mjs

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
const approx = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const G = await load('lib/pipelineGraph.ts');
const SZ = await load('lib/pipelineSimZone.ts');
const C = await load('lib/pipelineCompiler.ts');
const PS = await load('lib/pipelinePersist.ts');
const X = await load('lib/pipelineCross.ts');
const FB = await load('lib/expressionGlslFeedback.ts');
const RL = await load('lib/gpgpuParticleRulesLive.ts');
const PR = await load('lib/projectExecutionRouting.ts');
const ED = await load('lib/executionDiagnostics.ts');
const AS_GPGPU = await load('lib/appStateDefaultGpgpu.ts');
const AS_L1 = await load('lib/appStateDefaultLayer1.ts');
const AS_L2 = await load('lib/appStateDefaultLayer2.ts');
const AS_L3 = await load('lib/appStateDefaultLayer3.ts');
const AS_VIEW = await load('lib/appStateDefaultViewDisplay.ts');
const AS_POST = await load('lib/appStateDefaultPostAmbient.ts');
const AS_ENV = await load('lib/appStateDefaultEnvironment.ts');
const AS_AUDIO = await load('lib/appStateDefaultAudioSynth.ts');

// ---- Fixture: Simulation Zone accumulating `energy = p * 0.8 + 0.2` ----------
function makeSimZoneGraph(extraOuterNodes = [], extraOuterEdges = []) {
  return {
    format: 'pipeline-graph-v1',
    nodes: [
      {
        id: 'zone1',
        kind: 'sim-zone',
        label: 'Energy Zone',
        enabled: true,
        params: {
          graph: {
            format: 'pipeline-graph-v1',
            nodes: [
              { id: 'in_e', kind: 'sim-zone-input', label: 'Energy In', enabled: true, params: { name: 'energy', type: 'Scalar' } },
              { id: 'mul', kind: 'math-mul', label: 'Decay', enabled: true, params: { b: 0.8 } },
              { id: 'add', kind: 'math-add', label: 'Charge', enabled: true, params: { b: 0.2 } },
              { id: 'out_e', kind: 'sim-zone-output', label: 'Energy Out', enabled: true, params: { name: 'energy', type: 'Scalar' } },
            ],
            edges: [
              { id: 'ze1', from: 'in_e', to: 'mul', kind: 'data', fromPort: 'value', toPort: 'a' },
              { id: 'ze2', from: 'mul', to: 'add', kind: 'data', fromPort: 'value', toPort: 'a' },
              { id: 'ze3', from: 'add', to: 'out_e', kind: 'data', fromPort: 'value', toPort: 'value' },
            ],
          },
        },
      },
      { id: 'cmp_e', kind: 'compare', label: 'Energy > 0.6', enabled: true, params: { op: '>', b: 0.6 } },
      { id: 'gate_e', kind: 'force-gate', label: 'Gate Wind', enabled: true, params: { force: 'wind', ruleId: 'zone-gate' } },
      ...extraOuterNodes,
    ],
    edges: [
      { id: 'e1', from: 'zone1', to: 'cmp_e', kind: 'data', fromPort: 'energy', toPort: 'a' },
      { id: 'e2', from: 'cmp_e', to: 'gate_e', kind: 'data', fromPort: 'result', toPort: 'condition' },
      ...extraOuterEdges,
    ],
  };
}

// ---- (a) Grammar & validation ------------------------------------------------
{
  check('a1 registry defines sim-zone family',
    Boolean(G.PIPELINE_NODE_DEFINITIONS['sim-zone'])
    && G.PIPELINE_NODE_DEFINITIONS['sim-zone'].category === 'container'
    && Boolean(G.PIPELINE_NODE_DEFINITIONS['sim-zone-input'])
    && Boolean(G.PIPELINE_NODE_DEFINITIONS['sim-zone-output']));

  const raw = makeSimZoneGraph();
  const v = G.validatePipelineGraph(raw);
  check('a2 valid sim-zone graph validates', v.ok);
  const serialized = G.serializePipelineGraph(v.graph);
  const parsed = G.parsePipelineGraph(serialized);
  check('a3 sim-zone serialise/parse round-trip is lossless', sameJson(parsed, v.graph));

  const zNode = v.graph.nodes[0];
  const inPorts = G.pipelineNodePorts(zNode, 'input');
  const outPorts = G.pipelineNodePorts(zNode, 'output');
  check('a4 dynamic ports expose Scalar input & output for energy',
    inPorts.length === 1 && inPorts[0].name === 'energy' && inPorts[0].type === 'Scalar' && inPorts[0].required === false
    && outPorts.length === 1 && outPorts[0].name === 'energy' && outPorts[0].type === 'Scalar');

  const tc = G.checkPipelineGraphTypes(v.graph);
  check('a5 type checker passes valid sim-zone wiring', tc.ok && tc.proposals.length === 0);

  // Type mismatch: Vec3 -> sim-zone Scalar input yields proposal, not silent conversion
  const badWire = makeSimZoneGraph(
    [{ id: 'velSrc', kind: 'sim-var', label: 'Vel', enabled: true, params: { name: 'vel' } }],
    [{ id: 'e_bad', from: 'velSrc', to: 'zone1', kind: 'data', fromPort: 'vec', toPort: 'energy' }],
  );
  const tcBad = G.checkPipelineGraphTypes(G.validatePipelineGraph(badWire).graph);
  check('a6 Vec3 -> sim-zone Scalar input produces Length conversion proposal',
    !tcBad.ok && tcBad.proposals.length === 1 && tcBad.proposals[0].insertNodeKinds[0] === 'vec-length');

  // Refusals
  const refuse = (name, mutate, expectedReason) => {
    const broken = JSON.parse(JSON.stringify(raw));
    mutate(broken);
    const r = G.validatePipelineGraph(broken);
    check(name, !r.ok && r.reason === expectedReason);
  };

  refuse('a7 unpaired sim-zone-output refused', (b) => {
    b.nodes[0].params.graph.nodes = b.nodes[0].params.graph.nodes.filter((n) => n.id !== 'in_e');
    b.nodes[0].params.graph.edges = b.nodes[0].params.graph.edges.filter((e) => e.from !== 'in_e');
  }, 'sim-zone-unpaired-output');

  refuse('a8 unpaired sim-zone-input refused', (b) => {
    b.nodes[0].params.graph.nodes = b.nodes[0].params.graph.nodes.filter((n) => n.id !== 'out_e');
    b.nodes[0].params.graph.edges = b.nodes[0].params.graph.edges.filter((e) => e.to !== 'out_e');
  }, 'sim-zone-unpaired-input');

  refuse('a9 duplicate sim-zone boundary name refused', (b) => {
    b.nodes[0].params.graph.nodes.push({
      id: 'in_e2', kind: 'sim-zone-input', label: 'Dup', enabled: true, params: { name: 'energy', type: 'Scalar' },
    });
  }, 'sim-zone-port-duplicate');

  refuse('a10 non-Scalar sim-zone boundary type refused', (b) => {
    b.nodes[0].params.graph.nodes[0].params.type = 'Vec3';
  }, 'invalid-sim-zone-graph:invalid-node');

  refuse('a11 nested sim-zone refused', (b) => {
    b.nodes[0].params.graph.nodes.push({
      id: 'nested', kind: 'sim-zone', label: 'Nested', enabled: true,
      params: { graph: { format: 'pipeline-graph-v1', nodes: [], edges: [] } },
    });
  }, 'invalid-sim-zone-graph:sim-zone-nested');

  refuse('a12 sim-zone id collision refused', (b) => {
    b.nodes.push({ id: 'zone1:in_e', kind: 'constant', label: 'Collide', enabled: true, params: { value: 1 } });
  }, 'sim-zone-id-collision');

  check('a13 graphHasSimZone true for enabled sim-zone', G.graphHasSimZone(v.graph) === true);
  const disabledGraph = JSON.parse(JSON.stringify(raw));
  disabledGraph.nodes[0].enabled = false;
  check('a14 graphHasSimZone false for disabled sim-zone', G.graphHasSimZone(G.validatePipelineGraph(disabledGraph).graph) === false);

  // sim-zone inside cluster is detected
  const clusterWithZone = G.validatePipelineGraph({
    format: 'pipeline-graph-v1',
    nodes: [{
      id: 'cl1', kind: 'cluster', label: 'Wrap', enabled: true,
      params: { graph: raw },
    }],
    edges: [],
  });
  check('a15 graphHasSimZone detects sim-zone inside cluster',
    clusterWithZone.ok && G.graphHasSimZone(clusterWithZone.graph) === true);
}

// ---- (b) Compilation & Phase BV feedback -------------------------------------
{
  const graph = G.validatePipelineGraph(makeSimZoneGraph()).graph;
  const compiled = C.compilePipelineGraph(graph);
  check('b1 simZones compiled with hasSimZone and hasFeedback',
    compiled.simZones.hasSimZone && compiled.simZones.hasFeedback && compiled.simZones.channels.length === 1);
  const ch = compiled.simZones.channels[0];
  check('b2 synthesized expression references p',
    ch.name === 'energy' && ch.slot === 0 && ch.usesFeedback && ch.expr === '((p * 0.8) + 0.2)');
  check('b3 downstream rule condition synthesized from sim-zone output',
    compiled.rules.length === 1 && compiled.rules[0].id === 'zone-gate' && compiled.rules[0].condition === 'energy > 0.6');

  const frag = FB.buildAttrFeedbackFragment(compiled.simZones.simZoneOnlyExprs, compiled.simZones.names);
  check('b4 Phase BV GLSL feedback fragment builds cleanly and samples prev.r',
    typeof frag === 'string' && frag.includes('uPrev') && frag.includes('prev.r'));

  // Slot discipline: reserved name, ext slot read-only, no free slot
  const reservedZone = G.validatePipelineGraph({
    format: 'pipeline-graph-v1',
    nodes: [{
      id: 'z_res', kind: 'sim-zone', label: 'Bad', enabled: true,
      params: {
        graph: {
          format: 'pipeline-graph-v1',
          nodes: [
            { id: 'i1', kind: 'sim-zone-input', label: 'In', enabled: true, params: { name: 'age', type: 'Scalar' } },
            { id: 'o1', kind: 'sim-zone-output', label: 'Out', enabled: true, params: { name: 'age', type: 'Scalar', expr: 'p' } },
          ],
          edges: [],
        },
      },
    }],
    edges: [],
  }).graph;
  const resCompile = SZ.compilePipelineSimZones(reservedZone);
  check('b5 reserved slot name rejected',
    resCompile.channels.length === 0 && resCompile.issues.some((i) => i.reason === 'reserved-name'));

  const extZone = G.validatePipelineGraph({
    format: 'pipeline-graph-v1',
    nodes: [{
      id: 'z_ext', kind: 'sim-zone', label: 'Ext', enabled: true,
      params: {
        graph: {
          format: 'pipeline-graph-v1',
          nodes: [
            { id: 'i1', kind: 'sim-zone-input', label: 'In', enabled: true, params: { name: 'ext0', type: 'Scalar' } },
            { id: 'o1', kind: 'sim-zone-output', label: 'Out', enabled: true, params: { name: 'ext0', type: 'Scalar', expr: 'p' } },
          ],
          edges: [],
        },
      },
    }],
    edges: [],
  }).graph;
  const extCompile = SZ.compilePipelineSimZones(extZone, { attrNames2: ['ext0', 'ext1', 'ext2', 'ext3'] });
  check('b6 ext slot (4..7) rejected as read-only',
    extCompile.channels.length === 0 && extCompile.issues.some((i) => i.reason === 'ext-slot-read-only'));

  // Non-zone graph is untouched
  const plain = G.validatePipelineGraph({
    format: 'pipeline-graph-v1',
    nodes: [
      { id: 'cmp', kind: 'compare', label: 'Age', enabled: true, params: { a: 'age', op: '>', b: 0.5 } },
      { id: 'act', kind: 'kill', label: 'Kill', enabled: true, params: { ruleId: 'r-kill' } },
    ],
    edges: [{ id: 'e1', from: 'cmp', to: 'act', kind: 'data', fromPort: 'result', toPort: 'condition' }],
  }).graph;
  const plainCompiled = C.compilePipelineGraph(plain);
  check('b7 non-zone graph has hasSimZone=false, hasFeedback=false, rules intact',
    !plainCompiled.simZones.hasSimZone && !plainCompiled.simZones.hasFeedback && plainCompiled.rules.length === 1);
}

// ---- (c) CPU twin & Phase BV reset semantics ---------------------------------
{
  const graph = G.validatePipelineGraph(makeSimZoneGraph()).graph;
  const compiled = C.compilePipelineGraph(graph);
  const classified = RL.classifyLiveRules(compiled.rules, {
    names: compiled.simZones.names,
    names2: compiled.simZones.names2,
    groupDefs: [],
    densityAvailable: true,
  });
  check('c1 downstream rule classifies as live', classified.length === 1 && classified[0].route === 'live');

  let state = SZ.createSimZoneTwinState(1);
  const bake = [0, 0, 0, 0];
  const expected = [0.2, 0.36, 0.488, 0.5904, 0.67232];
  let firstMatchFrame = -1;
  let allMatchExpected = true;
  for (let frame = 0; frame < expected.length; frame += 1) {
    const step = SZ.evaluateSimZoneStep(state, compiled.simZones, { bake, bakeTag: 1, time: frame * 0.016 });
    state = step.state;
    if (!approx(step.values[0], expected[frame], 1e-5)) allMatchExpected = false;
    const ruleStep = RL.evaluateLiveRuleStep(classified, {
      slots: step.values,
      vars: { ...step.vars, age: 0.1, vel: 0, rad: 0, state: 0, sdf: 0, hit: 0, hits: 0, den: 0 },
    });
    if (firstMatchFrame < 0 && ruleStep.matched.includes('zone-gate')) {
      firstMatchFrame = frame;
    }
  }
  check('c2 CPU twin accumulates state across frames (p==x on frame 0)', allMatchExpected);
  check('c3 downstream rule fires on exact frame threshold is crossed (frame 4)', firstMatchFrame === 4);

  // Rebake / reseed reset (bakeTag changes -> p == x)
  const afterRebake = SZ.evaluateSimZoneStep(state, compiled.simZones, { bake, bakeTag: 2, time: 0.1 });
  check('c4 rebake (bakeTag change) resets p == x (Phase BV)', approx(afterRebake.values[0], 0.2, 1e-5));

  // Pass rebuild / remount reset
  const afterRebuild = SZ.evaluateSimZoneStep(SZ.resetSimZoneTwinState(1), compiled.simZones, { bake, bakeTag: 1 });
  check('c5 rebuild/remount reset restores p == x', approx(afterRebuild.values[0], 0.2, 1e-5));

  // Determinism: second independent run agrees bit-for-bit
  let sA = SZ.createSimZoneTwinState(1);
  let sB = SZ.createSimZoneTwinState(1);
  for (let i = 0; i < 6; i += 1) {
    sA = SZ.evaluateSimZoneStep(sA, compiled.simZones, { bake: [0.1, 0, 0, 0], bakeTag: 1 }).state;
    sB = SZ.evaluateSimZoneStep(sB, compiled.simZones, { bake: [0.1, 0, 0, 0], bakeTag: 1 }).state;
  }
  check('c6 deterministic bit-identical across runs', sameJson(sA.prev, sB.prev));

  // Phase BV J2 non-finite guard: p / 0 preserves prev
  const nanGraph = G.validatePipelineGraph({
    format: 'pipeline-graph-v1',
    nodes: [{
      id: 'z_nan', kind: 'sim-zone', label: 'NaN Guard', enabled: true,
      params: {
        graph: {
          format: 'pipeline-graph-v1',
          nodes: [
            { id: 'i1', kind: 'sim-zone-input', label: 'In', enabled: true, params: { name: 'energy', type: 'Scalar' } },
            { id: 'o1', kind: 'sim-zone-output', label: 'Out', enabled: true, params: { name: 'energy', type: 'Scalar', expr: 'p / 0' } },
          ],
          edges: [],
        },
      },
    }],
    edges: [],
  }).graph;
  const nanPlan = SZ.compilePipelineSimZones(nanGraph);
  const nanStep = SZ.evaluateSimZoneStep(SZ.createSimZoneTwinState(1), nanPlan, { bake: [0.42, 0, 0, 0], bakeTag: 1 });
  check('c7 Phase BV J2 non-finite guard preserves prev', approx(nanStep.values[0], 0.42, 1e-6));
}

// ---- (d) WGSL unsupported 4-point contract -----------------------------------
{
  const rawWithRest = makeSimZoneGraph(
    [
      { id: 'cmp_age', kind: 'compare', label: 'Age > 0.5', enabled: true, params: { a: 'age', op: '>', b: 0.5 } },
      { id: 'act_kill', kind: 'kill', label: 'Kill Old', enabled: true, params: { ruleId: 'plain-kill' } },
    ],
    [{ id: 'e_plain', from: 'cmp_age', to: 'act_kill', kind: 'data', fromPort: 'result', toPort: 'condition' }],
  );
  // Also add an internal rule inside the zone to verify it is skipped when disabled
  rawWithRest.nodes[0].params.graph.nodes.push(
    { id: 'z_kill', kind: 'kill', label: 'Zone Kill', enabled: true, params: { condition: 'energy > 0.9', ruleId: 'inner-kill' } },
  );
  const graph = G.validatePipelineGraph(rawWithRest).graph;
  const graphJson = G.serializePipelineGraph(graph);

  // 1. Detection: later of (document loaded, backend known)
  const docOnly = SZ.evaluateSimZoneBackendSupport(graph, null);
  const backendOnly = SZ.evaluateSimZoneBackendSupport(null, 'webgpu-compute');
  const bothWebGpu = SZ.evaluateSimZoneBackendSupport(graph, 'webgpu-compute');
  check('d1a doc-only before backend known -> not yet unsupported', !docOnly.unsupported && docOnly.notice === null);
  check('d1b backend-only before doc loaded -> not yet unsupported', !backendOnly.unsupported && backendOnly.notice === null);
  check('d1c both known (sim-zone + webgpu-compute) -> unsupported',
    bothWebGpu.unsupported && !bothWebGpu.applySimZones && bothWebGpu.code === SZ.SIM_ZONE_WGSL_UNSUPPORTED_CODE);

  // 2. Notification: backend name included & surfaced in existing diagnostics
  check('d2a notice names WebGPU / webgpu-compute / WGSL',
    typeof bothWebGpu.notice === 'string'
    && bothWebGpu.notice.includes('WebGPU')
    && bothWebGpu.notice.includes('webgpu-compute')
    && bothWebGpu.notice.includes('WGSL'));

  const baseCfg = {
    ...AS_L1.APP_STATE_DEFAULT_LAYER1,
    ...AS_L2.APP_STATE_DEFAULT_LAYER2,
    ...AS_L3.APP_STATE_DEFAULT_LAYER3,
    ...AS_VIEW.APP_STATE_DEFAULT_VIEW_DISPLAY,
    ...AS_POST.APP_STATE_DEFAULT_POST_AMBIENT,
    ...AS_ENV.APP_STATE_DEFAULT_ENVIRONMENT,
    ...AS_AUDIO.APP_STATE_DEFAULT_AUDIO_SYNTH,
    ...AS_GPGPU.APP_STATE_DEFAULT_GPGPU,
    gpgpuEnabled: true,
    gpgpuWebGPUEnabled: true,
    gpgpuExecutionPreference: 'webgpu',
    gpgpuPipelineGraph: graphJson,
    // Only the WGSL-coverable rule in live rules so WebGPU stays active
    gpgpuParticleRulesLive: JSON.stringify([{
      id: 'plain-kill', enabled: true, target: { type: 'all' }, condition: 'age > 0.5', action: { type: 'kill' },
    }]),
  };
  const routingWebGpu = PR.buildProjectExecutionRouting(baseCfg, { gpgpuWebgpuAvailable: true });
  const gpgpuWebGpu = routingWebGpu.find((e) => e.key === 'gpgpu');
  check('d2b projectExecutionRouting surfaces notice in notes on WebGPU',
    gpgpuWebGpu?.resolvedEngine === 'webgpu-compute'
    && gpgpuWebGpu.notes.some((n) => n.includes('Simulation Zone (sim-zone)') && n.includes('webgpu-compute')));

  const diagWebGpu = ED.getExecutionDiagnostics(baseCfg);
  const diagGpgpu = diagWebGpu.find((e) => e.id === 'gpgpu');
  check('d2c getExecutionDiagnostics surfaces notice on WebGPU',
    Boolean(diagGpgpu?.notes.some((n) => n.includes('Simulation Zone (sim-zone)') && n.includes('WGSL'))));

  const cov = X.analyzePipelineWebGpuCoverage(graph);
  const zoneStatus = cov.nodes.find((n) => n.nodeId === 'zone1');
  check('d2d analyzePipelineWebGpuCoverage flags sim-zone node with structured code',
    !cov.coverable && Boolean(zoneStatus?.disabled)
    && zoneStatus.reasons.some((r) => r.code === SZ.SIM_ZONE_WGSL_UNSUPPORTED_CODE && r.message.includes('WebGPU')));

  // 3. Behavior: document is NOT rejected, sim-zone skipped, rest of graph runs
  const saved = PS.savePipelineGraphToConfig(graph);
  check('d3a document with sim-zone saves without rejection',
    saved.ok && saved.patch !== null && saved.patch.gpgpuPipelineGraph.length > 0);

  const webgpuCompiled = C.compilePipelineGraph(graph, { disableSimZones: true });
  const webglCompiled = C.compilePipelineGraph(graph, { disableSimZones: false });
  check('d3b disableSimZones skips feedback & inner zone rule while keeping non-zone rule',
    webgpuCompiled.simZones.hasSimZone
    && !webgpuCompiled.simZones.hasFeedback
    && webgpuCompiled.simZones.channels.length === 0
    && !webgpuCompiled.rules.some((r) => r.id === 'inner-kill')
    && webgpuCompiled.rules.some((r) => r.id === 'plain-kill')
    && webglCompiled.rules.some((r) => r.id === 'inner-kill'));

  // 4. Re-evaluation on WebGL <-> WebGPU backend switch
  const cfgWebGl = { ...baseCfg, gpgpuExecutionPreference: 'webgl', gpgpuWebGPUEnabled: false };
  const routingWebGl = PR.buildProjectExecutionRouting(cfgWebGl, { gpgpuWebgpuAvailable: true });
  const gpgpuWebGl = routingWebGl.find((e) => e.key === 'gpgpu');
  check('d4a switching to WebGL clears notice in projectExecutionRouting',
    gpgpuWebGl?.resolvedEngine === 'webgl-gpgpu'
    && !gpgpuWebGl.notes.some((n) => n.includes('Simulation Zone (sim-zone)')));

  const glStatus = SZ.evaluateSimZoneBackendSupport(graph, 'webgl-gpgpu');
  check('d4b GLSL backend -> unsupported=false, applySimZones=true, notice=null',
    !glStatus.unsupported && glStatus.applySimZones && glStatus.notice === null);

  // Switch back to WebGPU -> notice reappears
  const routingBackToWebGpu = PR.buildProjectExecutionRouting(baseCfg, { gpgpuWebgpuAvailable: true });
  const gpgpuBack = routingBackToWebGpu.find((e) => e.key === 'gpgpu');
  check('d4c switching back to WebGPU restores notice',
    gpgpuBack?.resolvedEngine === 'webgpu-compute'
    && gpgpuBack.notes.some((n) => n.includes('Simulation Zone (sim-zone)')));
}

if (failures > 0) {
  console.error(`batch3-u8-blender-sim-zone: ${checks - failures}/${checks} checks passed (${failures} failed)`);
  process.exit(1);
}
console.log(`batch3-u8-blender-sim-zone: ${checks}/${checks} checks passed`);
