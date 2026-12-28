// U7-2 stage 2 (Unity §4 + UE5 #30): material outputs
// on the node colour graph base — the output node gains
// metallic / roughness scalar inputs, the compiler emits
// kaloNodeMetallic() / kaloNodeRoughness() while they
// are wired — and the PBR composition fix: while the
// graph stands, the points PBR apply takes the graph's
// colour as its base colour instead of silently
// replacing it (CC 110 point 4), and the wired material
// outputs drive the metallic / roughness channels.
// Run: node scripts/u72-stage2-node-material.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u72s2-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export { parseNodeColorGraph, serializeNodeColorGraph, nodeColorNodePorts } from './lib/gpgpuNodeColorGraph.ts';
      export { compileNodeColorGraph, nodeColorInjection } from './lib/gpgpuNodeColorCompile.ts';
      export { pbrPointsApplyNodeGlsl } from './lib/gpgpuPbrMaterial.ts';
      export { buildDrawFrag } from './components/gpgpuShaderPoints.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const graphOf = (nodes, edges) => M.parseNodeColorGraph(JSON.stringify({ v: 1, nodes, edges }));

// -- ports -----------------------------------------------------------------------------------------------
check('the output node declares color + metallic + roughness inputs', (() => {
  const ports = M.nodeColorNodePorts({ id: 'o', kind: 'output', params: {} });
  return ports.inputs.length === 3
    && ports.inputs[0].name === 'color' && ports.inputs[0].type === 'Color'
    && ports.inputs[1].name === 'metallic' && ports.inputs[1].type === 'Scalar'
    && ports.inputs[2].name === 'roughness' && ports.inputs[2].type === 'Scalar'
    && ports.outputs.length === 0;
})());

const baseGraph = (extraNodes, extraEdges) => graphOf(
  [
    { id: 'n1', kind: 'input', params: { source: 'speed' } },
    { id: 'n2', kind: 'const-scalar', params: { value: 2 } },
    { id: 'n3', kind: 'math', params: { op: 'mul' } },
    { id: 'n4', kind: 'output', params: {} },
    ...extraNodes,
  ],
  [
    { from: 'n1', fromPort: 'value', to: 'n3', toPort: 'a' },
    { from: 'n2', fromPort: 'value', to: 'n3', toPort: 'b' },
    { from: 'n3', fromPort: 'value', to: 'n4', toPort: 'color' },
    ...extraEdges,
  ],
);

check('edges into the material ports survive parse and serialize', (() => {
  const g = baseGraph(
    [{ id: 'n5', kind: 'const-scalar', params: { value: 0.8 } }],
    [{ from: 'n5', fromPort: 'value', to: 'n4', toPort: 'metallic' }],
  );
  const data = M.serializeNodeColorGraph(g);
  return g.edges.some((e) => e.toPort === 'metallic') && data.includes('"toPort":"metallic"');
})());

// -- compiler --------------------------------------------------------------------------------------------
check('a colour-only graph compiles to exactly the stage-1 string with both flags off', (() => {
  const r = M.compileNodeColorGraph(baseGraph([], []));
  return r.ok && r.hasMetallic === false && r.hasRoughness === false
    && r.glsl === 'vec3 kaloNodeColor() {\n  return vec3((vSpeed * 2.0));\n}';
})());

check('a wired metallic emits kaloNodeMetallic and sets the flag', (() => {
  const r = M.compileNodeColorGraph(baseGraph(
    [{ id: 'n5', kind: 'const-scalar', params: { value: 0.8 } }],
    [{ from: 'n5', fromPort: 'value', to: 'n4', toPort: 'metallic' }],
  ));
  return r.ok && r.hasMetallic === true && r.hasRoughness === false
    && r.glsl.endsWith('\nfloat kaloNodeMetallic() {\n  return 0.8;\n}');
})());

check('a wired roughness emits through the value graph', (() => {
  const r = M.compileNodeColorGraph(baseGraph(
    [{ id: 'n5', kind: 'const-scalar', params: { value: 0.5 } }, { id: 'n6', kind: 'math', params: { op: 'mul' } }],
    [
      { from: 'n1', fromPort: 'value', to: 'n6', toPort: 'a' },
      { from: 'n5', fromPort: 'value', to: 'n6', toPort: 'b' },
      { from: 'n6', fromPort: 'value', to: 'n4', toPort: 'roughness' },
    ],
  ));
  return r.ok && r.hasRoughness === true && r.hasMetallic === false
    && r.glsl.includes('float kaloNodeRoughness() {\n  return (vSpeed * 0.5);\n}');
})());

check('both material outputs emit in metallic-then-roughness order', (() => {
  const r = M.compileNodeColorGraph(baseGraph(
    [{ id: 'n5', kind: 'const-scalar', params: { value: 0.8 } }, { id: 'n6', kind: 'const-scalar', params: { value: 0.25 } }],
    [
      { from: 'n5', fromPort: 'value', to: 'n4', toPort: 'metallic' },
      { from: 'n6', fromPort: 'value', to: 'n4', toPort: 'roughness' },
    ],
  ));
  return r.ok && r.hasMetallic === true && r.hasRoughness === true
    && r.glsl.indexOf('kaloNodeMetallic') < r.glsl.indexOf('kaloNodeRoughness')
    && r.glsl.includes('return 0.8;') && r.glsl.includes('return 0.25;');
})());

check('a colour source wired into a material port is a type error', (() => {
  const r = M.compileNodeColorGraph(baseGraph(
    [{ id: 'n5', kind: 'const-color', params: { r: 1, g: 0, b: 0 } }],
    [{ from: 'n5', fromPort: 'color', to: 'n4', toPort: 'metallic' }],
  ));
  return !r.ok && r.errors.some((e) => e.includes('型が一致しません'));
})());

check('a cycle through a material port is an error', (() => {
  const g = graphOf(
    [
      { id: 'c1', kind: 'const-color', params: { r: 1, g: 1, b: 1 } },
      { id: 'm1', kind: 'math', params: { op: 'add' } },
      { id: 'm2', kind: 'math', params: { op: 'add' } },
      { id: 'o', kind: 'output', params: {} },
    ],
    [
      { from: 'c1', fromPort: 'color', to: 'o', toPort: 'color' },
      { from: 'm2', fromPort: 'value', to: 'm1', toPort: 'a' },
      { from: 'm1', fromPort: 'value', to: 'm2', toPort: 'a' },
      { from: 'm1', fromPort: 'value', to: 'o', toPort: 'metallic' },
    ],
  );
  const r = M.compileNodeColorGraph(g);
  return !r.ok && r.errors.some((e) => e.includes('循環'));
})());

check('a material wire without the colour wire is still an error (colour stays required)', (() => {
  const g = graphOf(
    [
      { id: 'n5', kind: 'const-scalar', params: { value: 0.8 } },
      { id: 'o', kind: 'output', params: {} },
    ],
    [{ from: 'n5', fromPort: 'value', to: 'o', toPort: 'metallic' }],
  );
  const r = M.compileNodeColorGraph(g);
  return !r.ok && r.errors.some((e) => e.includes('出力ノードに何も繋がっていません'));
})());

check('the injection carries the material flags and stays off while disabled', (() => {
  const data = M.serializeNodeColorGraph(baseGraph(
    [{ id: 'n5', kind: 'const-scalar', params: { value: 0.8 } }],
    [{ from: 'n5', fromPort: 'value', to: 'n4', toPort: 'metallic' }],
  ));
  const inj = M.nodeColorInjection({ gpgpuNodeColorEnabled: true, gpgpuNodeColorGraph: data });
  return inj !== null && inj.hasMetallic === true && inj.hasRoughness === false
    && M.nodeColorInjection({ gpgpuNodeColorEnabled: false, gpgpuNodeColorGraph: data }) === null;
})());

// -- apply chunk builder -----------------------------------------------------------------------------------
check('the node apply chunk takes col as the base colour with the stock fallbacks', (() => {
  const s = M.pbrPointsApplyNodeGlsl({ layerMat: false, metallic: false, roughness: false });
  return s.includes('col = kaloPbrShadeM(pbrN, vWorldPos, col, uPbrMetallic, uPbrRoughness, uPbrEnvIntensity);');
})());

check('wired channels call the graph material functions', (() => {
  const s = M.pbrPointsApplyNodeGlsl({ layerMat: false, metallic: true, roughness: true });
  return s.includes('col = kaloPbrShadeM(pbrN, vWorldPos, col, kaloNodeMetallic(), kaloNodeRoughness(), uPbrEnvIntensity);');
})());

check('the layer form falls back to the layer varyings per channel', (() => {
  const s = M.pbrPointsApplyNodeGlsl({ layerMat: true, metallic: false, roughness: false });
  return s.includes('(vLayerMatOn > 0.5 ? vLayerScalars.x : uPbrMetallic)')
    && s.includes('(vLayerMatOn > 0.5 ? vLayerScalars.y : uPbrRoughness)')
    && s.includes('(vLayerMatOn > 0.5 ? vLayerScalars.z : uPbrEnvIntensity)');
})());

check('a wired channel wins over the layer fallback in the layer form', (() => {
  const s = M.pbrPointsApplyNodeGlsl({ layerMat: true, metallic: true, roughness: false });
  return s.includes('col, kaloNodeMetallic(), (vLayerMatOn > 0.5 ? vLayerScalars.y : uPbrRoughness),');
})());

// -- fragment assembly -------------------------------------------------------------------------------------
const injOf = (extraNodes, extraEdges) => M.nodeColorInjection({
  gpgpuNodeColorEnabled: true,
  gpgpuNodeColorGraph: M.serializeNodeColorGraph(baseGraph(extraNodes, extraEdges)),
});
const metalInj = injOf(
  [{ id: 'n5', kind: 'const-scalar', params: { value: 0.8 } }],
  [{ from: 'n5', fromPort: 'value', to: 'n4', toPort: 'metallic' }],
);
const plainInj = injOf([], []);

check('the stock PBR fragment keeps the replacing apply while no graph stands', (() => {
  const frag = M.buildDrawFrag({ pbr: true });
  return frag.includes('col = kaloPbrShade(pbrN, vWorldPos);') && !frag.includes('kaloNodeMetallic');
})());

check('graph + PBR: the apply shades the graph colour and reads the wired metallic', (() => {
  const frag = M.buildDrawFrag({
    pbr: true,
    nodeColorGlsl: metalInj.glsl,
    nodeMetallic: metalInj.hasMetallic,
    nodeRoughness: metalInj.hasRoughness,
  });
  return frag.includes('float kaloNodeMetallic()')
    && frag.includes('col = kaloPbrShadeM(pbrN, vWorldPos, col, kaloNodeMetallic(), uPbrRoughness, uPbrEnvIntensity);')
    && !frag.includes('col = kaloPbrShade(pbrN, vWorldPos);');
})());

check('graph + PBR without material wires: the apply still composes on the graph colour', (() => {
  const frag = M.buildDrawFrag({ pbr: true, nodeColorGlsl: plainInj.glsl });
  return frag.includes('col = kaloPbrShadeM(pbrN, vWorldPos, col, uPbrMetallic, uPbrRoughness, uPbrEnvIntensity);')
    && frag.includes('col = kaloNodeColor();');
})());

check('graph without PBR keeps the stage-1 behaviour (no PBR apply at all)', (() => {
  const frag = M.buildDrawFrag({ nodeColorGlsl: metalInj.glsl, nodeMetallic: true });
  return frag.includes('col = kaloNodeColor();') && !frag.includes('kaloPbrShadeM');
})());

check('graph + PBR + layer materials: unwired channels keep the layer selection', (() => {
  const frag = M.buildDrawFrag({
    pbr: true, layerMat: true,
    nodeColorGlsl: plainInj.glsl,
  });
  return frag.includes('(vLayerMatOn > 0.5 ? vLayerScalars.x : uPbrMetallic)')
    && frag.includes('col = kaloPbrShadeM(pbrN, vWorldPos, col,');
})());

check('graph + PBR + layer + group materials: the gm rewrite reaches the fallbacks', (() => {
  const frag = M.buildDrawFrag({
    pbr: true, layerMat: true, groupMaterials: true,
    nodeColorGlsl: plainInj.glsl,
  });
  return frag.includes('(vLayerMatOn > 0.5 ? vLayerScalars.x : kaloGmMetallic)')
    && frag.includes('(vLayerMatOn > 0.5 ? vLayerScalars.y : kaloGmRoughness)');
})());

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
