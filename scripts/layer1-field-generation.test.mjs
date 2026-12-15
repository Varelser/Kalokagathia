// Field generation (field-generation unit): the
// definition's tolerant parse and caps, the TS evaluation's
// determinism and its agreement with the base field when
// the chain is empty, the transform twins (JS step vs the
// emitted GLSL line), the generated function's pinned
// shape, the injection rule, and the shader mouths: stock
// builders byte-identical without the option, and the
// three sampling mouths (vertex size + displacement,
// fragment gradient noise driver) reading through the
// generated function while it stands.
// Run: node scripts/layer1-field-generation.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'field-gen-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-9;
await build({
  stdin: {
    contents: `
      export { parseFieldGenDefinition, serializeFieldGenDefinition, evaluateFieldGen, applyFieldGenTransform, fieldGenGlsl, fieldGenInjection, EMPTY_FIELD_GEN } from './lib/gpgpuFieldGen.ts';
      export { sampleNoiseField01 } from './lib/noiseFieldMap.ts';
      export { buildDrawVert, buildDrawFrag } from './components/gpgpuShaderPoints.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- parse --------------------------------------------------------------------------------------------
check('empty, garbage, and wrong-version documents resolve to no definition',
  M.parseFieldGenDefinition('') === null
  && M.parseFieldGenDefinition('{broken') === null
  && M.parseFieldGenDefinition('{"v":2,"generator":{},"transforms":[]}') === null);
check('bad transforms are dropped and the chain is capped',
  (() => {
    const def = M.parseFieldGenDefinition(JSON.stringify({
      v: 1,
      generator: { kind: 'ridge', scale: 0.05, octaves: 4, evolve: 1 },
      transforms: [
        { type: 'nope', a: 1, b: 0 },
        ...Array.from({ length: 12 }, () => ({ type: 'gain', a: 2, b: 0 })),
      ],
    }));
    return def !== null && def.generator.kind === 'ridge' && def.transforms.length === 8;
  })());

// -- evaluation ------------------------------------------------------------------------------------------
const plainDef = { generator: { kind: 'perlin', scale: 0.02, octaves: 3, evolve: 0.5 }, transforms: [] };
check('with an empty chain the evaluation is the base field itself',
  near(
    M.evaluateFieldGen(plainDef, 12.3, -4.5, 7.8, 2.5),
    M.sampleNoiseField01(12.3, -4.5, 7.8, 0.02, 0.5, 2.5, 'perlin', 3),
  ));
check('the evaluation is deterministic and stays in [0, 1]',
  (() => {
    const def = { generator: { kind: 'turbulence', scale: 0.03, octaves: 5, evolve: 1 }, transforms: [{ type: 'gain', a: 3, b: 0 }, { type: 'pow', a: 1.5, b: 0 }] };
    const a = M.evaluateFieldGen(def, 1, 2, 3, 0.75);
    const b = M.evaluateFieldGen(def, 1, 2, 3, 0.75);
    return a === b && a >= 0 && a <= 1;
  })());
check('the chain composes in order (invert of the base field)',
  (() => {
    const def = { generator: { kind: 'perlin', scale: 0.02, octaves: 1, evolve: 0 }, transforms: [{ type: 'invert', a: 0, b: 0 }] };
    const base = M.sampleNoiseField01(5, 5, 5, 0.02, 0, 0, 'perlin', 1);
    return near(M.evaluateFieldGen(def, 5, 5, 5, 0), Math.min(1, Math.max(0, 1 - base)));
  })());

// -- transform twins ----------------------------------------------------------------------------------------
check('each transform step matches its emitted GLSL line',
  M.applyFieldGenTransform(0.4, { type: 'gain', a: 2, b: 0 }) === 0.8
  && near(M.applyFieldGenTransform(0.4, { type: 'bias', a: 0.1, b: 0 }), 0.5)
  && near(M.applyFieldGenTransform(0.4, { type: 'invert', a: 0, b: 0 }), 0.6)
  && near(M.applyFieldGenTransform(0.25, { type: 'pow', a: 2, b: 0 }), 0.0625)
  && near(M.applyFieldGenTransform(0.5, { type: 'smooth', a: 0, b: 1 }), 0.5)
  && near(M.applyFieldGenTransform(0.5, { type: 'remap', a: 0.2, b: 0.6 }), 0.4)
  && M.fieldGenGlsl({ generator: { kind: 'perlin', scale: 0.02, octaves: 1, evolve: 0 }, transforms: [{ type: 'gain', a: 2, b: 0 }] }).includes('v = (v * 2.0);')
  && M.fieldGenGlsl({ generator: { kind: 'perlin', scale: 0.02, octaves: 1, evolve: 0 }, transforms: [{ type: 'smooth', a: 0.2, b: 0.8 }] }).includes('v = smoothstep(0.2, 0.8, v);'));

// -- generated function --------------------------------------------------------------------------------------
check('the generated function is pinned for a known definition',
  M.fieldGenGlsl({
    generator: { kind: 'ridge', scale: 0.05, octaves: 4, evolve: 1 },
    transforms: [{ type: 'invert', a: 0, b: 0 }],
  }) === [
    'float kaloFieldGen01(vec3 p) {',
    '  float v = kaloNoiseMap01(p, 0.05, 1.0, uNoiseMapTime, 2.0, 4.0);',
    '  v = (1.0 - v);',
    '  return clamp(v, 0.0, 1.0);',
    '}',
  ].join('\n'));
check('no injection without a definition',
  M.fieldGenInjection({ gpgpuFieldGen: '' }) === null
  && typeof M.fieldGenInjection({ gpgpuFieldGen: M.serializeFieldGenDefinition(M.EMPTY_FIELD_GEN) }) === 'string');

// -- shader mouths ----------------------------------------------------------------------------------------------
const glsl = M.fieldGenGlsl(plainDef);
check('the stock shaders are byte-identical and carry no generated field',
  M.buildDrawVert() === M.buildDrawVert({}) && !M.buildDrawVert().includes('kaloFieldGen01')
  && M.buildDrawFrag() === M.buildDrawFrag({}) && !M.buildDrawFrag().includes('kaloFieldGen01'));
check('the vertex mouths (size + displacement) read through the generated field',
  (() => {
    const vert = M.buildDrawVert({ fieldGenGlsl: glsl });
    const swaps = vert.split('kaloFieldGen01(worldPos)').length - 1;
    return vert.includes('float kaloFieldGen01(vec3 p)') && swaps === 2
      && !vert.includes('kaloNoiseMap01(worldPos, uNoiseMapScale');
  })());
check('the fragment mouth (gradient noise driver) reads through the generated field',
  (() => {
    const frag = M.buildDrawFrag({ fieldGenGlsl: glsl });
    return frag.includes('float kaloFieldGen01(vec3 p)') && frag.includes('kaloFieldGen01(vWorldPos)')
      && !frag.includes('kaloNoiseMap01(vWorldPos, uNoiseMapScale');
  })());

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
