// #297 FIX-PBR-GL-DISPOSE-LEAKS dedicated test (2026-12-14):
// the GL fallback renderer's two residual textures — the fog
// density texture (fogTexGl, the GL counterpart of #288's
// fogTexObj) and the lights data texture (lightsTexGl, the GL
// counterpart of one of #296's three) — must be destroyed when
// the renderer is disposed. Their replacement paths were
// already clean before #297 (installFogFieldGl and
// installFogStandInGl delete before re-creating, and
// lightsTexGl is created exactly once and only rewritten in
// place), so dispose() was the only leak for both: the dispose
// enumeration listed the other thirteen textures only.
// Pins (1) the behaviour against a recording mock GL whose
// textures count their deleteTexture calls: the fog lifecycle
// (stand-in -> field -> stand-in) deletes each replaced
// texture exactly once, the standing fog and lights textures
// are deleted exactly once by dispose, a second dispose adds
// no further delete for either (the dispose form nulls both
// holders), and a context without texImage3D (fog stays null)
// disposes safely; and (2) the source form: the two guarded
// delete+null lines stand in dispose after the texture
// enumeration loop and before the framebuffer loop, the
// thirteen-name enumeration is unchanged, and the creation
// sites are unchanged (fog assigned from mkTex3d at three
// sites, lights from mkLightsTexGl at one, three
// gl.createTexture factory sites, eight gl.deleteTexture
// occurrences in the module).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-gl-dispose-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { createPbrRendererGl } from './lib/gpgpuPbrRenderGl.ts';
      export { PBR_RENDER_EXTENSIONS_OFF } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ── Recording mock GL ───────────────────────────────────────
// Based on the MockGl of scripts/layer1-pbr-render-gl.test.mjs,
// extended with per-texture identity: every created texture is
// an object that counts its own deleteTexture calls, and the
// texImage entry points tag the bound texture (3D -> fog;
// RGBA32F 512x1 -> lights). texImage3D can be omitted to model
// the recording-mock shape in which the fog path stays null.
class MockGl {
  constructor(withTex3d = true) {
    this.textures = [];
    this.bound = {};
    this.calls = { deleteTextureArgs: [], texSubImage2D: 0, createFramebuffer: 0, deleteProgram: 0 };
    const consts = {
      TEXTURE_2D: 0x0de1, TEXTURE_3D: 0x806f, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, TEXTURE_WRAP_R: 0x8072, NEAREST: 0x2600,
      LINEAR: 0x2601, CLAMP_TO_EDGE: 0x812f, RGBA32F: 0x8814, RGBA16F: 0x881a, R32F: 0x822e,
      R16F: 0x822d, RG32UI: 0x823c, R32UI: 0x8236, RGBA: 0x1908, RED: 0x1903,
      FLOAT: 0x1406, HALF_FLOAT: 0x140b, RG_INTEGER: 0x8228, RED_INTEGER: 0x8d94,
      UNSIGNED_INT: 0x1405, FRAMEBUFFER: 0x8d40, COLOR_ATTACHMENT0: 0x8ce0,
      COLOR_ATTACHMENT1: 0x8ce1, COLOR_ATTACHMENT2: 0x8ce2, COLOR_ATTACHMENT3: 0x8ce3,
      COLOR_ATTACHMENT4: 0x8ce4, UNIFORM_BUFFER: 0x8a11, DYNAMIC_DRAW: 0x88e8,
      VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82, INVALID_INDEX: 0xffffffff, TEXTURE0: 0x84c0,
      POINTS: 0x0000, TRIANGLES: 0x0004, BLEND: 0x0be2, FUNC_ADD: 0x8006,
      ONE: 1, ZERO: 0, COLOR: 0x1800,
    };
    Object.assign(this, consts);
    if (withTex3d) {
      this.texImage3D = (target, _level, _internal, w, _h, _d, _border, _format, _type, _data) => {
        const t = this.bound[target];
        if (t) { t.kind = 'fog'; t.w = w; }
      };
    }
  }
  getExtension() { return null; }
  createTexture() {
    const t = { id: this.textures.length, kind: null, w: 0, h: 0, internal: 0, del: 0 };
    this.textures.push(t);
    return t;
  }
  deleteTexture(tex) { this.calls.deleteTextureArgs.push(tex); if (tex) tex.del += 1; }
  bindTexture(target, tex) { this.bound[target] = tex; }
  texParameteri() {}
  texImage2D(target, _level, internal, w, h, _border, _format, _type, _data) {
    const t = this.bound[target];
    if (t) {
      t.internal = internal; t.w = w; t.h = h;
      t.kind = (internal === this.RGBA32F && w === 512 && h === 1) ? 'lights' : (t.kind ?? '2d');
    }
  }
  texSubImage2D() { this.calls.texSubImage2D += 1; }
  createFramebuffer() { this.calls.createFramebuffer += 1; return {}; }
  deleteFramebuffer() {}
  bindFramebuffer() {}
  framebufferTexture2D() {}
  drawBuffers() {}
  createBuffer() { return {}; }
  deleteBuffer() {}
  bindBuffer() {}
  bufferData() {}
  bufferSubData() {}
  createVertexArray() { return {}; }
  deleteVertexArray() {}
  bindVertexArray() {}
  createShader() { return {}; }
  shaderSource() {}
  compileShader() {}
  getShaderParameter() { return true; }
  getShaderInfoLog() { return ''; }
  deleteShader() {}
  createProgram() { return {}; }
  attachShader() {}
  linkProgram() {}
  getProgramParameter() { return true; }
  getProgramInfoLog() { return ''; }
  deleteProgram() { this.calls.deleteProgram += 1; }
  getUniformBlockIndex() { return 0; }
  uniformBlockBinding() {}
  useProgram() {}
  getUniformLocation() { return {}; }
  uniform1i() {}
  uniform4f() {}
  bindBufferBase() {}
  activeTexture() {}
  enable() {}
  disable() {}
  blendEquation() {}
  blendFunc() {}
  blendFunci() {}
  viewport() {}
  drawArrays() {}
  clearBufferfv() {}
  readPixels() {}
}

const baseScene = {
  material: { baseColor: [0.7, 0.7, 0.72], metallic: 0.1, roughness: 0.35, envIntensity: 1 },
  transmission: 0, ior: 1.5,
  light: { pos: [10, 18, 6], intensity: 900, radius: 2 },
  envRot: 0,
  camera: { pos: [0, 8, 26], target: [0, 6, 0], focal: 3.1152, focusDist: 26 },
  mesh: { center: [0, 6.35, 0], radius: 6.2 },
  particles: null, aov: 0, rot: 0, rotCenter: [0, 6.35, 0],
};
const params = { full: true, quality: 3, samples: 16, bounces: 4, aperture: 0 };
const mkGrid = () => ({
  gridDim: 4, gridCell: 1, gridMin: [0, 0, 0],
  particleData: new Float32Array([0.5, 0.5, 0.5, 1, 1.5, 1.5, 1.5, 1]),
  cells: new Uint32Array(128),
  entries: new Uint32Array(2),
});
const OFF = M.PBR_RENDER_EXTENSIONS_OFF;

// ── Behaviour: fog / lights lifecycle and dispose ──────────
{
  const gl = new MockGl(true);
  const fogs = () => gl.textures.filter((t) => t.kind === 'fog');
  const lights = () => gl.textures.filter((t) => t.kind === 'lights');
  let threw = null;
  let r = null;
  try { r = M.createPbrRendererGl({ gl, format: 'float32' }, 64, 32); } catch (e) { threw = e; }
  check('construction does not throw', threw === null, String(threw));
  check('construction creates sixteen textures (fog stand-in + lights + thirteen standing + the ReSTIR dummy)',
    gl.textures.length === 16, `got ${gl.textures.length}`); // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): unit F's standing 1x1 record dummy texture adds one construction texture
  check('construction installs exactly one fog texture (the 1x1 stand-in), alive',
    fogs().length === 1 && fogs()[0].w === 1 && fogs()[0].del === 0,
    `got ${fogs().length} w=${fogs()[0]?.w} del=${fogs()[0]?.del}`);
  check('construction installs exactly one lights texture, alive',
    lights().length === 1 && lights()[0].del === 0, `got ${lights().length}`);
  const fogStandIn = fogs()[0];
  const lightsTex = lights()[0];

  // Fog field install (extension on, first grid): the replaced
  // stand-in is deleted exactly once (pre-existing clean path).
  r.setScene({ ...baseScene, particles: mkGrid(), extensions: { ...OFF, fogGrid: true } }, params, 0);
  check('fog field install creates a second fog texture (the 32^3 field)',
    fogs().length === 2 && fogs()[1].w === 32, `got ${fogs().length} w=${fogs()[1]?.w}`);
  check('fog field install deletes the replaced stand-in exactly once',
    fogStandIn.del === 1, `got ${fogStandIn.del}`);
  const fogField = fogs()[1];
  check('the installed fog field is alive', fogField.del === 0, `got ${fogField.del}`);

  // Back to the stand-in (new grid, extension off): the field
  // is deleted exactly once (pre-existing clean path).
  r.setScene({ ...baseScene, particles: mkGrid(), extensions: { ...OFF } }, params, 0);
  check('stand-in reinstall creates a third fog texture',
    fogs().length === 3 && fogs()[2].w === 1, `got ${fogs().length} w=${fogs()[2]?.w}`);
  check('stand-in reinstall deletes the replaced field exactly once',
    fogField.del === 1, `got ${fogField.del}`);
  const fogStandIn2 = fogs()[2];
  check('the re-installed stand-in is alive', fogStandIn2.del === 0, `got ${fogStandIn2.del}`);

  // Many-lights refresh rewrites the lights texture in place:
  // no re-creation, no delete.
  const createdBefore = gl.textures.length;
  r.setScene({ ...baseScene, extensions: { ...OFF, manyLights: true } }, params, 0);
  check('many-lights refresh writes the lights texture in place (texSubImage2D, no re-create, no delete)',
    gl.calls.texSubImage2D >= 1 && gl.textures.length === createdBefore && lightsTex.del === 0,
    `sub=${gl.calls.texSubImage2D} created ${createdBefore}->${gl.textures.length} del=${lightsTex.del}`);

  // dispose: the standing fog and the lights texture are
  // deleted exactly once. (The defect: both were missing from
  // the dispose enumeration.)
  threw = null;
  try { r.dispose(); } catch (e) { threw = e; }
  check('dispose does not throw', threw === null, String(threw));
  check('dispose deletes the standing fog texture exactly once',
    fogStandIn2.del === 1, `got ${fogStandIn2.del}`);
  check('dispose deletes the lights texture exactly once',
    lightsTex.del === 1, `got ${lightsTex.del}`);
  check('every fog texture ends deleted exactly once',
    fogs().every((t) => t.del === 1), `counts ${fogs().map((t) => t.del).join(',')}`);

  // A second dispose adds no delete for either holder (the
  // dispose form nulls both after deleting).
  threw = null;
  try { r.dispose(); } catch (e) { threw = e; }
  check('a second dispose does not throw', threw === null, String(threw));
  check('a second dispose leaves fog and lights at exactly one delete each',
    fogStandIn2.del === 1 && lightsTex.del === 1,
    `fog=${fogStandIn2.del} lights=${lightsTex.del}`);
}

// ── Behaviour: no texImage3D (fog stays null) ──────────────
{
  const gl = new MockGl(false);
  const lights = () => gl.textures.filter((t) => t.kind === 'lights');
  let threw = null;
  try {
    const r = M.createPbrRendererGl({ gl, format: 'float32' }, 16, 16);
    check('no-texImage3D construction creates no fog texture',
      gl.textures.filter((t) => t.kind === 'fog').length === 0);
    r.dispose();
    r.dispose();
  } catch (e) { threw = e; }
  check('no-texImage3D: construction and double dispose do not throw', threw === null, String(threw));
  check('no-texImage3D: dispose still deletes the lights texture exactly once',
    lights().length === 1 && lights()[0].del === 1, `got ${lights()[0]?.del}`);
}

// ── Source form ─────────────────────────────────────────────
{
  const src = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRenderGl.ts'), 'utf8');
  const dStart = src.indexOf('    dispose() {');
  const dEnd = src.indexOf('\n    },', dStart);
  const disposeBody = src.slice(dStart, dEnd);
  check('dispose deletes and nulls the fog texture (guarded, the module idiom for this holder)',
    disposeBody.includes('if (fogTexGl) { gl.deleteTexture(fogTexGl); fogTexGl = null; }'),
    'guarded fog delete+null missing in dispose');
  check('dispose deletes and nulls the lights texture (guarded)',
    disposeBody.includes('if (lightsTexGl) { gl.deleteTexture(lightsTexGl); lightsTexGl = null; }'),
    'guarded lights delete+null missing in dispose');
  check('the two guarded lines stand after the texture enumeration loop and before the framebuffer loop',
    disposeBody.indexOf(']) gl.deleteTexture(tex);') >= 0
    && disposeBody.indexOf(']) gl.deleteTexture(tex);') < disposeBody.indexOf('if (fogTexGl) { gl.deleteTexture(fogTexGl); fogTexGl = null; }')
    && disposeBody.indexOf('if (lightsTexGl) { gl.deleteTexture(lightsTexGl); lightsTexGl = null; }')
      < disposeBody.indexOf('for (const fbo of'),
    'placement differs');
  check('the thirteen-name texture enumeration is unchanged',
    disposeBody.includes('accumTex, aovTex, guideTex, sqTex, cryptoTexA, cryptoTexB,')
    && disposeBody.includes('denTexA, denTexB, causticTex, targetsTex, partsTex, cellsTex, entriesTex,'),
    'enumeration differs');
  check('fog texture is created by mkTex3d at exactly three sites (construction + two reinstall paths)',
    (src.match(/(?:=|\?) mkTex3d\(/g) || []).length === 3,
    `got ${(src.match(/(?:=|\?) mkTex3d\(/g) || []).length}`);
  check('lights texture is created by mkLightsTexGl at exactly one site',
    (src.match(/mkLightsTexGl\(/g) || []).length === 1,
    `got ${(src.match(/mkLightsTexGl\(/g) || []).length}`);
  check('texture creation stays inside the three factories (gl.createTexture sites)',
    (src.match(/gl\.createTexture\(\)/g) || []).length === 3,
    `got ${(src.match(/gl\.createTexture\(\)/g) || []).length}`);
  check('gl.deleteTexture occurs at eight sites (six pre-existing + the two dispose additions)',
    (src.match(/gl\.deleteTexture/g) || []).length === 8,
    `got ${(src.match(/gl\.deleteTexture/g) || []).length}`);
  check('module: no key-registry surface (this unit adds no keys)',
    !src.includes('keyRegistry') && !src.includes('registerKey'));
}

// ── Registry untouched ──────────────────────────────────────
{
  const registry = JSON.parse(readFileSync(join(ROOT, 'lib', 'keyRegistry', 'key_registry.json'), 'utf8'));
  const names = registry.keys.map((k) => (typeof k === 'string' ? k : k.key)).sort();
  const fp = createHash('sha256').update(`${names.join('\n')}\n`).digest('hex');
  check('registry untouched by this unit (2020 keys, base fingerprint as measured at implementation)',
    registry.keyCount === 2074 && registry.keys.length === 2074 // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
    && fp === 'bad6c4e54d02d923da729d7965a9bfaf0916494794147a72ee8fa8e45eb85bcf', // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys, fingerprint 275c17f3… -> 2b57cb2c… // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): fingerprint 2b57cb2c… -> c11ce0f6… // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): fingerprint c11ce0f6… -> abf5a1de… // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): fingerprint abf5a1de… -> 3de82e3a… // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): fingerprint 3de82e3a… -> e023dca5… // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): fingerprint 5379a084… -> ed919c1e… // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): fingerprint ed919c1e… -> bad6c4e5…
    `count ${registry.keyCount}/${registry.keys.length} fp ${fp}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
