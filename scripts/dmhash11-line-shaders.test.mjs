/**
 * dmHash11 dedup regression (2026-12-01): standalone node test.
 *
 * The two line vertex shaders (Brush / Classic) assemble
 * PHYSICS_LOGIC, whose PHYSICS_MOTION_BRANCH_C head carries the
 * canonical DM_HASH11_GLSL definition (applyMotionBranchC calls
 * dmHash11 itself). Until 2026-12-01 both line shaders ALSO
 * interpolated DM_HASH11_GLSL_INDENTED in front of
 * lineJitterOffset, so the assembled vertex shaders defined
 * dmHash11 twice and failed to compile on the real GPU
 * ('dmHash11' : function already has a body, THREE.WebGLProgram
 * Shader Error) whenever a layer with connections rendered
 * through the line system — measured on 7 presets in the
 * 2026-12-01 real-GPU preset check (ITEM13_REOBS_RECORD §5-4).
 *
 * Pins:
 *  1 the assembled BRUSH / LINE vertex shaders define
 *    `float dmHash11(float n)` exactly once, and the single
 *    definition precedes every call.
 *  2 the consumers stay: lineJitterOffset and the dash phase
 *    still call dmHash11 in both shaders (they are served by
 *    the PHYSICS_LOGIC definition now).
 *  3 the points vertex shader (the other PHYSICS_LOGIC
 *    consumer that renders by default) also defines it exactly
 *    once, and the line fragments define it zero times.
 *  4 source accounting: neither line shader module mentions
 *    DM_HASH11_GLSL_INDENTED any more (no interpolation, no
 *    import), so the duplicate cannot creep back via this path.
 */
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'dmhash11-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const count = (s, sub) => s.split(sub).length - 1;

await build({
  stdin: {
    contents: `
      export { BRUSH_LINE_VERTEX_SHADER, BRUSH_LINE_FRAGMENT_SHADER } from './components/sceneShaderParticleLineBrush.ts';
      export { LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER } from './components/sceneShaderParticleLineClassic.ts';
      export { PARTICLE_VERTEX_SHADER } from './components/sceneShaderParticlePointVertex.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { BRUSH_LINE_VERTEX_SHADER, BRUSH_LINE_FRAGMENT_SHADER, LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER, PARTICLE_VERTEX_SHADER } = lib;

const DEF = 'float dmHash11(float n)';

// ── 1. Exactly one definition, before every call ─────────
for (const [name, s] of [['BRUSH_LINE_VERTEX_SHADER', BRUSH_LINE_VERTEX_SHADER], ['LINE_VERTEX_SHADER', LINE_VERTEX_SHADER]]) {
  check(`1 ${name} defines dmHash11 exactly once`, count(s, DEF) === 1, `count=${count(s, DEF)}`);
  const defAt = s.indexOf(DEF);
  // 'dmHash11(' inside the definition header sits at defAt + 6
  // (after 'float '); the first occurrence overall must be that
  // one, i.e. no call precedes the definition.
  check(`1 ${name} first dmHash11 occurrence is the definition`, s.indexOf('dmHash11(') === defAt + 6);
}

// ── 2. The consumers stay ────────────────────────────────
for (const [name, s] of [['BRUSH_LINE_VERTEX_SHADER', BRUSH_LINE_VERTEX_SHADER], ['LINE_VERTEX_SHADER', LINE_VERTEX_SHADER]]) {
  check(`2 ${name} lineJitterOffset still calls dmHash11`,
    s.includes('vec3 lineJitterOffset(float phase, float random)') && count(s, 'dmHash11(phase *') === 3);
  check(`2 ${name} dash phase still calls dmHash11`, s.includes('dmHash11(dashMid.x * 12.9898'));
}

// ── 3. Neighbouring shaders unchanged in this respect ────
check('3 PARTICLE_VERTEX_SHADER defines dmHash11 exactly once', count(PARTICLE_VERTEX_SHADER, DEF) === 1);
check('3 line fragments define dmHash11 zero times',
  count(BRUSH_LINE_FRAGMENT_SHADER, DEF) === 0 && count(LINE_FRAGMENT_SHADER, DEF) === 0);

// ── 4. Source accounting ─────────────────────────────────
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
for (const f of ['components/sceneShaderParticleLineBrush.ts', 'components/sceneShaderParticleLineClassic.ts']) {
  check(`4 ${f.split('/').pop()} carries no DM_HASH11_GLSL_INDENTED reference`,
    !read(f).includes('DM_HASH11_GLSL_INDENTED'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
