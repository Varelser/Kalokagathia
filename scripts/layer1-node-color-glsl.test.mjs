// Node colour graph (node→GLSL stage 1): the dedicated
// graph's tolerant parse, the compiler's pinned output for
// known graphs (math / ramp / expression / inputs), the
// failure discipline (cycle, type mismatch, missing
// output, unconvertible expression — all named errors,
// never a partial injection), the injection rule (off /
// empty / error = no injection), the colour master
// resolution carrying the enable, and the fragment
// builder's identity while the option is absent.
// Run: node scripts/layer1-node-color-glsl.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'node-glsl-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export { parseNodeColorGraph, serializeNodeColorGraph } from './lib/gpgpuNodeColorGraph.ts';
      export { compileNodeColorGraph, nodeColorInjection } from './lib/gpgpuNodeColorCompile.ts';
      export { resolveColorMaster } from './lib/appStateConfigNormalization.ts';
      export { buildDrawFrag } from './components/gpgpuShaderPoints.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const graphOf = (nodes, edges) => M.parseNodeColorGraph(JSON.stringify({ v: 1, nodes, edges }));

// -- parse --------------------------------------------------------------------------------------------
check('empty and garbage documents resolve to the empty graph',
  M.parseNodeColorGraph('').nodes.length === 0 && M.parseNodeColorGraph('{broken').nodes.length === 0);
check('unknown kinds and dangling edges are dropped tolerantly',
  (() => {
    const g = graphOf(
      [{ id: 'n1', kind: 'nope', params: {} }, { id: 'n2', kind: 'output', params: {} }],
      [{ from: 'n1', fromPort: 'value', to: 'n2', toPort: 'color' }],
    );
    return g.nodes.length === 1 && g.edges.length === 0;
  })());

// -- compiler: pinned outputs ----------------------------------------------------------------------------
const rampGraph = graphOf(
  [
    { id: 'n1', kind: 'input', params: { source: 'age' } },
    { id: 'n2', kind: 'ramp', params: {} },
    { id: 'n3', kind: 'output', params: {} },
  ],
  [
    { from: 'n1', fromPort: 'value', to: 'n2', toPort: 't' },
    { from: 'n2', fromPort: 'color', to: 'n3', toPort: 'color' },
  ],
);
check('the ramp graph compiles to the pinned GLSL with the LUT uniform',
  (() => {
    const r = M.compileNodeColorGraph(rampGraph);
    return r.ok && r.usesLut === true
      && r.glsl === 'uniform sampler2D uNodeColorLut;\nvec3 kaloNodeColor() {\n  return texture2D(uNodeColorLut, vec2(clamp(vNormAge, 0.0, 1.0), 0.5)).rgb;\n}';
  })());

const mathGraph = graphOf(
  [
    { id: 'n1', kind: 'input', params: { source: 'speed' } },
    { id: 'n2', kind: 'const-scalar', params: { value: 2 } },
    { id: 'n3', kind: 'math', params: { op: 'mul' } },
    { id: 'n4', kind: 'output', params: {} },
  ],
  [
    { from: 'n1', fromPort: 'value', to: 'n3', toPort: 'a' },
    { from: 'n2', fromPort: 'value', to: 'n3', toPort: 'b' },
    { from: 'n3', fromPort: 'value', to: 'n4', toPort: 'color' },
  ],
);
check('a scalar output is wrapped to greyscale vec3',
  (() => {
    const r = M.compileNodeColorGraph(mathGraph);
    return r.ok && r.glsl.includes('return vec3((vSpeed * 2.0));') && r.usesLut === false;
  })());

const exprGraph = graphOf(
  [
    { id: 'n1', kind: 'input', params: { source: 'age' } },
    { id: 'n2', kind: 'expression', params: { expr: 'a * 2 + 1' } },
    { id: 'n3', kind: 'output', params: {} },
  ],
  [
    { from: 'n1', fromPort: 'value', to: 'n2', toPort: 'a' },
    { from: 'n2', fromPort: 'value', to: 'n3', toPort: 'color' },
  ],
);
check('the expression node emits through the expression engine',
  (() => {
    const r = M.compileNodeColorGraph(exprGraph);
    return r.ok && r.glsl.includes('vNormAge') && r.glsl.includes('2.0');
  })());

// -- compiler: failures are named, never partial ------------------------------------------------------------
check('a missing output is an error',
  (() => {
    const r = M.compileNodeColorGraph(graphOf([{ id: 'n1', kind: 'input', params: { source: 'age' } }], []));
    return !r.ok && r.errors.length === 1;
  })());
check('an unconnected output is an error',
  (() => {
    const r = M.compileNodeColorGraph(graphOf([{ id: 'n1', kind: 'output', params: {} }], []));
    return !r.ok;
  })());
check('a cycle is an error',
  (() => {
    const g = graphOf(
      [
        { id: 'n1', kind: 'math', params: { op: 'add' } },
        { id: 'n2', kind: 'math', params: { op: 'add' } },
        { id: 'n3', kind: 'output', params: {} },
      ],
      [
        { from: 'n2', fromPort: 'value', to: 'n1', toPort: 'a' },
        { from: 'n1', fromPort: 'value', to: 'n2', toPort: 'a' },
        { from: 'n1', fromPort: 'value', to: 'n3', toPort: 'color' },
      ],
    );
    const r = M.compileNodeColorGraph(g);
    return !r.ok && r.errors.some((e) => e.includes('循環'));
  })());
check('a type mismatch is an error',
  (() => {
    const g = graphOf(
      [
        { id: 'n1', kind: 'const-color', params: { r: 1, g: 0, b: 0 } },
        { id: 'n2', kind: 'math', params: { op: 'add' } },
        { id: 'n3', kind: 'output', params: {} },
      ],
      [
        { from: 'n1', fromPort: 'color', to: 'n2', toPort: 'a' },
        { from: 'n2', fromPort: 'value', to: 'n3', toPort: 'color' },
      ],
    );
    const r = M.compileNodeColorGraph(g);
    return !r.ok && r.errors.some((e) => e.includes('型が一致しません'));
  })());
check('a broken expression is an error with the engine reason',
  (() => {
    const g = graphOf(
      [
        { id: 'n1', kind: 'expression', params: { expr: 'a +' } },
        { id: 'n2', kind: 'output', params: {} },
      ],
      [{ from: 'n1', fromPort: 'value', to: 'n2', toPort: 'color' }],
    );
    const r = M.compileNodeColorGraph(g);
    return !r.ok && r.errors.some((e) => e.includes('式がコンパイルできません'));
  })());

// -- injection rule ------------------------------------------------------------------------------------------
const validData = M.serializeNodeColorGraph(rampGraph);
check('no injection while disabled, empty, or broken',
  M.nodeColorInjection({ gpgpuNodeColorEnabled: false, gpgpuNodeColorGraph: validData }) === null
  && M.nodeColorInjection({ gpgpuNodeColorEnabled: true, gpgpuNodeColorGraph: '' }) === null
  && M.nodeColorInjection({ gpgpuNodeColorEnabled: true, gpgpuNodeColorGraph: '{"v":1,"nodes":[{"id":"n1","kind":"output","params":{}}],"edges":[]}' }) === null);
check('injection stands while enabled and compiling',
  (() => {
    const inj = M.nodeColorInjection({ gpgpuNodeColorEnabled: true, gpgpuNodeColorGraph: validData });
    return inj !== null && inj.usesLut === true && inj.glsl.includes('kaloNodeColor');
  })());

// -- colour master ----------------------------------------------------------------------------------------------
check('the colour master resolution forces the node colour enable off',
  (() => {
    const resolved = M.resolveColorMaster({
      gpgpuColorMasterEnabled: false,
      gpgpuVelColorEnabled: false, gpgpuAgeColorEnabled: false, gpgpuGradEnabled: false,
      gpgpuNodeColorEnabled: true,
      gpgpuAttrColorEnabled: false, gpgpuGroupColorEnabled: false,
      gpgpuRigidClusterColorEnabled: false, gpgpuAuxInheritColor: 0,
    });
    return resolved.gpgpuNodeColorEnabled === false;
  })());

// -- fragment builder identity -------------------------------------------------------------------------------------
check('the stock fragment is byte-identical and carries no node colour code',
  M.buildDrawFrag() === M.buildDrawFrag({}) && !M.buildDrawFrag().includes('kaloNodeColor'));
check('the compiled chunk splices the function and the assignment',
  (() => {
    const inj = M.nodeColorInjection({ gpgpuNodeColorEnabled: true, gpgpuNodeColorGraph: validData });
    const frag = M.buildDrawFrag({ nodeColorGlsl: inj.glsl });
    return frag.includes('vec3 kaloNodeColor()') && frag.includes('col = kaloNodeColor();');
  })());

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
