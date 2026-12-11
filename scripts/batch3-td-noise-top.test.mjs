// Batch 3 unit 3 (td-noise-top): FieldGen multi-generator +
// combine operator chain (Candidate A).
// Verifies tolerant parse/caps/round-trip, deterministic seed
// offsets, all 8 combine ops (JS & GLSL twins), mixed unary +
// combine chains, unused-generator omission in GLSL, safe
// handling of out-of-range sources, shader mouth injection,
// and strict v1 backward compatibility.
// Run: node scripts/batch3-td-noise-top.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.batch3-td-noise-top-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-9;

await build({
  stdin: {
    contents: `
      export {
        parseFieldGenDefinition,
        serializeFieldGenDefinition,
        evaluateFieldGen,
        applyFieldGenTransform,
        applyFieldGenCombine,
        isFieldGenCombineTransform,
        fieldGenGlsl,
        fieldGenInjection,
        EMPTY_FIELD_GEN,
        FIELD_GEN_MAX_TRANSFORMS,
        FIELD_GEN_MAX_EXTRA_GENERATORS,
        FIELD_GEN_SEED_DIR,
        FIELD_GEN_COMBINE_TYPES,
      } from './lib/gpgpuFieldGen.ts';
      export { sampleNoiseField01 } from './lib/noiseFieldMap.ts';
      export { buildDrawVert, buildDrawFrag } from './components/gpgpuShaderPoints.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- backward compatibility & parse caps ----------------------------------------------------
check('v1 single-generator JSON omits extraGenerators and seed when 0', (() => {
  const s = M.serializeFieldGenDefinition(M.EMPTY_FIELD_GEN);
  const parsed = JSON.parse(s);
  return parsed.v === 1
    && parsed.extraGenerators === undefined
    && parsed.generator.seed === undefined
    && M.parseFieldGenDefinition('{"v":2,"generator":{},"transforms":[]}') === null;
})());

check('extraGenerators are capped at FIELD_GEN_MAX_EXTRA_GENERATORS and seed is clamped', (() => {
  const def = M.parseFieldGenDefinition(JSON.stringify({
    v: 1,
    generator: { kind: 'perlin', scale: 0.02, octaves: 3, evolve: 0, seed: 5000 },
    extraGenerators: [
      { kind: 'ridge', scale: 0.05, octaves: 4, evolve: 0.5, seed: -2000 },
      { kind: 'turbulence', scale: 0.03, octaves: 2, evolve: 1, seed: 7 },
      { kind: 'perlin', scale: 0.01, octaves: 5, evolve: 0, seed: 0 },
      { kind: 'ridge', scale: 0.1, octaves: 1, evolve: 0, seed: 99 },
    ],
    transforms: [
      { type: 'blend', a: 0.4, b: 0, source: 99 },
      { type: 'max', a: 1, b: 0, source: -5 },
    ],
  }));
  return def !== null
    && def.generator.seed === 1000
    && def.extraGenerators.length === M.FIELD_GEN_MAX_EXTRA_GENERATORS
    && def.extraGenerators[0].seed === -1000
    && def.extraGenerators[1].seed === 7
    && def.extraGenerators[2].seed === undefined
    && def.transforms.length === 2
    && def.transforms[0].source === 2
    && def.transforms[1].source === 0;
})());

check('combine transforms without extraGenerators are dropped on parse', (() => {
  const def = M.parseFieldGenDefinition(JSON.stringify({
    v: 1,
    generator: { kind: 'perlin', scale: 0.02, octaves: 3, evolve: 0 },
    transforms: [
      { type: 'blend', a: 0.5, b: 0, source: 0 },
      { type: 'gain', a: 1.2, b: 0 },
      { type: 'max', a: 1, b: 0, source: 0 },
    ],
  }));
  return def !== null
    && def.extraGenerators === undefined
    && def.transforms.length === 1
    && def.transforms[0].type === 'gain';
})());

check('multi-generator definition round-trips through serialize and parse', (() => {
  const orig = {
    generator: { kind: 'perlin', scale: 0.02, octaves: 3, evolve: 0.2, seed: 3 },
    extraGenerators: [
      { kind: 'ridge', scale: 0.05, octaves: 4, evolve: 0.5, seed: 11 },
      { kind: 'turbulence', scale: 0.08, octaves: 2, evolve: 0 },
    ],
    transforms: [
      { type: 'pow', a: 1.5, b: 0 },
      { type: 'blend', a: 0.35, b: 0, source: 0 },
      { type: 'max', a: 1, b: 0, source: 1 },
      { type: 'remap', a: 0.1, b: 0.9 },
    ],
  };
  const roundTripped = M.parseFieldGenDefinition(M.serializeFieldGenDefinition(orig));
  return JSON.stringify(roundTripped) === JSON.stringify(orig);
})());

// -- deterministic seed & combine math ------------------------------------------------------
check('non-zero seed shifts noise sample deterministically by FIELD_GEN_SEED_DIR * seed', (() => {
  const seed = 4.5;
  const def = {
    generator: { kind: 'perlin', scale: 0.03, octaves: 3, evolve: 0.4, seed },
    transforms: [],
  };
  const [dx, dy, dz] = M.FIELD_GEN_SEED_DIR;
  const expected = M.sampleNoiseField01(
    10 + dx * seed, -5 + dy * seed, 2 + dz * seed,
    0.03, 0.4, 1.25, 'perlin', 3,
  );
  const actual = M.evaluateFieldGen(def, 10, -5, 2, 1.25);
  const unseeded = M.sampleNoiseField01(10, -5, 2, 0.03, 0.4, 1.25, 'perlin', 3);
  return near(actual, expected) && !near(actual, unseeded);
})());

check('all 8 combine ops match their analytical formulas in applyFieldGenCombine', (() => {
  const v = 0.4;
  const g = 0.7;
  return near(M.applyFieldGenCombine(v, g, { type: 'blend', a: 0.25, b: 0, source: 0 }), 0.4 + (0.7 - 0.4) * 0.25)
    && near(M.applyFieldGenCombine(v, g, { type: 'add', a: 0.5, b: 0, source: 0 }), 0.4 + 0.7 * 0.5)
    && near(M.applyFieldGenCombine(v, g, { type: 'sub', a: 0.5, b: 0, source: 0 }), 0.4 - 0.7 * 0.5)
    && near(M.applyFieldGenCombine(v, g, { type: 'mul', a: 1, b: 0, source: 0 }), 0.28)
    && near(M.applyFieldGenCombine(v, g, { type: 'max', a: 1, b: 0, source: 0 }), 0.7)
    && near(M.applyFieldGenCombine(v, g, { type: 'min', a: 1, b: 0, source: 0 }), 0.4)
    && near(M.applyFieldGenCombine(v, g, { type: 'diff', a: 1, b: 0, source: 0 }), 0.3)
    && near(M.applyFieldGenCombine(v, g, { type: 'screen', a: 1, b: 0, source: 0 }), 1 - 0.6 * 0.3);
})());

check('evaluateFieldGen composes multi-generator chain deterministically in order', (() => {
  const gPrimary = { kind: 'perlin', scale: 0.02, octaves: 2, evolve: 0.2 };
  const gExtra0 = { kind: 'ridge', scale: 0.05, octaves: 3, evolve: 0.4, seed: 2 };
  const gExtra1 = { kind: 'turbulence', scale: 0.04, octaves: 2, evolve: 0, seed: 5 };
  const def = {
    generator: gPrimary,
    extraGenerators: [gExtra0, gExtra1],
    transforms: [
      { type: 'gain', a: 1.2, b: 0 },
      { type: 'blend', a: 0.5, b: 0, source: 0 },
      { type: 'max', a: 1, b: 0, source: 1 },
      { type: 'invert', a: 0, b: 0 },
    ],
  };
  const x = 14.2, y = -8.7, z = 3.1, t = 2.0;
  const v0 = M.sampleNoiseField01(x, y, z, 0.02, 0.2, t, 'perlin', 2);
  const [dx, dy, dz] = M.FIELD_GEN_SEED_DIR;
  const e0 = M.sampleNoiseField01(x + dx * 2, y + dy * 2, z + dz * 2, 0.05, 0.4, t, 'ridge', 3);
  const e1 = M.sampleNoiseField01(x + dx * 5, y + dy * 5, z + dz * 5, 0.04, 0, t, 'turbulence', 2);
  const step1 = v0 * 1.2;
  const step2 = step1 + (e0 - step1) * 0.5;
  const step3 = Math.max(step2, e1);
  const expected = Math.min(1, Math.max(0, 1 - step3));
  const a = M.evaluateFieldGen(def, x, y, z, t);
  const b = M.evaluateFieldGen(def, x, y, z, t);
  return a === b && near(a, expected) && a >= 0 && a <= 1;
})());

// -- GLSL twins & shader injection ----------------------------------------------------------
check('GLSL emits exact twin lines for all 8 combine ops and seeded generators', (() => {
  const def = {
    generator: { kind: 'perlin', scale: 0.02, octaves: 1, evolve: 0 },
    extraGenerators: [
      { kind: 'ridge', scale: 0.05, octaves: 2, evolve: 0.5, seed: 2 },
    ],
    transforms: [
      { type: 'blend', a: 0.5, b: 0, source: 0 },
      { type: 'add', a: 0.25, b: 0, source: 0 },
      { type: 'sub', a: 0.1, b: 0, source: 0 },
      { type: 'mul', a: 1, b: 0, source: 0 },
      { type: 'max', a: 1, b: 0, source: 0 },
      { type: 'min', a: 1, b: 0, source: 0 },
      { type: 'diff', a: 1, b: 0, source: 0 },
      { type: 'screen', a: 1, b: 0, source: 0 },
    ],
  };
  const glsl = M.fieldGenGlsl(def);
  const g0Count = glsl.split('float g0 = ').length - 1;
  return g0Count === 1
    && glsl.includes('float g0 = kaloNoiseMap01((p + vec3(17.31, 31.17, 47.23) * 2.0), 0.05, 0.5, uNoiseMapTime, 2.0, 2.0);')
    && glsl.includes('v = mix(v, g0, clamp(0.5, 0.0, 1.0));')
    && glsl.includes('v = (v + g0 * 0.25);')
    && glsl.includes('v = (v - g0 * 0.1);')
    && glsl.includes('v = (v * g0);')
    && glsl.includes('v = max(v, g0);')
    && glsl.includes('v = min(v, g0);')
    && glsl.includes('v = abs(v - g0);')
    && glsl.includes('v = (1.0 - (1.0 - clamp(v, 0.0, 1.0)) * (1.0 - clamp(g0, 0.0, 1.0)));');
})());

check('unused extraGenerators are not emitted in GLSL and invalid sources are safely skipped', (() => {
  const def = {
    generator: { kind: 'perlin', scale: 0.02, octaves: 1, evolve: 0 },
    extraGenerators: [
      { kind: 'ridge', scale: 0.05, octaves: 2, evolve: 0 },
      { kind: 'turbulence', scale: 0.03, octaves: 2, evolve: 0 },
    ],
    transforms: [
      { type: 'max', a: 1, b: 0, source: 1 },
      { type: 'min', a: 1, b: 0, source: 9 },
    ],
  };
  const glsl = M.fieldGenGlsl(def);
  return !glsl.includes('float g0 =')
    && glsl.includes('float g1 =')
    && !glsl.includes('g9')
    && glsl.includes('v = max(v, g1);')
    && !glsl.includes('v = min(v,');
})());

check('multi-generator fieldGenInjection splices cleanly into draw vertex and fragment shaders', (() => {
  const cfg = {
    gpgpuFieldGen: M.serializeFieldGenDefinition({
      generator: { kind: 'perlin', scale: 0.02, octaves: 3, evolve: 0 },
      extraGenerators: [{ kind: 'ridge', scale: 0.06, octaves: 2, evolve: 0.3, seed: 1 }],
      transforms: [{ type: 'blend', a: 0.4, b: 0, source: 0 }],
    }),
  };
  const glsl = M.fieldGenInjection(cfg);
  if (!glsl) return false;
  const vert = M.buildDrawVert({ fieldGenGlsl: glsl });
  const frag = M.buildDrawFrag({ fieldGenGlsl: glsl });
  return vert.includes('float g0 = kaloNoiseMap01(')
    && vert.includes('v = mix(v, g0, clamp(0.4, 0.0, 1.0));')
    && vert.split('kaloFieldGen01(worldPos)').length - 1 === 2
    && frag.includes('float g0 = kaloNoiseMap01(')
    && frag.includes('kaloFieldGen01(vWorldPos)');
})());

// -- UI authoring surface check -------------------------------------------------------------
check('controlPanelFieldGenRow exposes multi-generator authoring, seed, and combine ops', (() => {
  const src = readFileSync(join(ROOT, 'components', 'controlPanelFieldGenRow.tsx'), 'utf8');
  return src.includes('FIELD_GEN_MAX_EXTRA_GENERATORS')
    && src.includes('FIELD_GEN_COMBINE_TYPES')
    && src.includes('生成器を追加（合成用）')
    && src.includes('<span>Seed</span>')
    && src.includes("blend: 'Blend（混合）'");
})());

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
