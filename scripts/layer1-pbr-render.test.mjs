// PBR-2 dedicated test (2026-12-02): the WebGPU export path
// tracer ported from the isolated prototype
// (~/workspace/kalokagathia-pbr-prototype/, webgpu.html Phase C
// form + bench/gate.mjs) into lib/gpgpuPbrRender.ts. Pins
// (1) the resolve clamps / defaults and the predicate,
// (2) the tier derivation (bounces / aperture),
// (3) the requiredLimits raise (min(10, adapter max)),
// (4) the particle grid against the prototype's own layout
// (the same cloud + the prototype's grid parameters reproduce
// the prototype's cells / entries exactly),
// (5) the uniform block layout (offsets of struct KaloPtU),
// (6) the WGSL contents — the Phase C vocabulary stands, and
// since PBR-3 the Phase B vocabulary stands too (the pins
// below were re-recorded by PBR-3; the Phase B behaviour
// itself is pinned by layer1-pbr-extensions.test.mjs),
// (7) the present tone-map twin numerics, (8) the video plan
// (quarter turn, motion-blur half-step pass), and (9) the
// wiring points (defaults / types / catalogs / panel) plus the
// stock invariance: with the switch off the module is never
// imported by the scene and no existing shader changes.
import { build } from 'esbuild';
import {mkdtempSync,  readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'layer1-pbr-render-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export {
        PBR_RENDER_DEFAULTS, PBR_RENDER_STORAGE_BUFFER_LIMIT,
        PBR_RENDER_UNIFORM_SIZE, PBR_RENDER_COMPUTE_WGSL,
        PBR_RENDER_PRESENT_WGSL, PBR_RENDER_PRESENT_MODULE_WGSL,
        PBR_RENDER_PHOTON_WGSL, PBR_RENDER_DENOISE_WGSL,
        PBR_RENDER_PROTOTYPE_MESH,
        resolvePbrRenderParams, pbrRenderTierDerived, pbrRenderFullActive,
        pbrRenderStorageBufferLimit, pbrRenderRequiredLimits,
        buildPbrParticleGrid, pbrParticlesFromDiagPositions,
        pbrPrototypeCloudCenters, buildPbrRenderUniformData,
        pbrRenderSceneFromConfig, pbrRenderAces, pbrRenderPresentChannel,
        planPbrVideoFrames, pbrRenderClampResolution,
      } from './lib/gpgpuPbrRender.ts';
      export { resolvePbrMaterial } from './lib/gpgpuPbrMaterial.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ── Resolve / predicate / tier ──────────────────────────────
{
  const d = M.resolvePbrRenderParams({});
  check('defaults: full off, quality 3, samples 256', d.full === false && d.quality === 3 && d.samples === 256, JSON.stringify(d));
  check('defaults: tier 3 derives 4 bounces, aperture 0', d.bounces === 4 && d.aperture === 0);
  const t4 = M.resolvePbrRenderParams({ gpgpuPbrRenderFull: true, gpgpuPbrRenderQuality: 4, gpgpuPbrRenderSamples: 64 });
  check('tier 4 derives 5 bounces, aperture 0.5', t4.full === true && t4.bounces === 5 && t4.aperture === 0.5);
  const t1 = M.pbrRenderTierDerived(1);
  const t2 = M.pbrRenderTierDerived(2);
  check('tiers 1-2 derive 3 bounces, aperture 0', t1.bounces === 3 && t2.bounces === 3 && t1.aperture === 0 && t2.aperture === 0);
  const cl = M.resolvePbrRenderParams({ gpgpuPbrRenderQuality: 99, gpgpuPbrRenderSamples: 100000 });
  check('quality clamps to 4, samples to 4096', cl.quality === 4 && cl.samples === 4096);
  const cl2 = M.resolvePbrRenderParams({ gpgpuPbrRenderQuality: 0, gpgpuPbrRenderSamples: 1 });
  check('quality clamps to 1, samples to 4', cl2.quality === 1 && cl2.samples === 4);
  check('predicate: only boolean true stands', M.pbrRenderFullActive({ gpgpuPbrRenderFull: true }) === true
    && M.pbrRenderFullActive({}) === false && M.pbrRenderFullActive({ gpgpuPbrRenderFull: false }) === false);
  check('exported defaults match the manifest values', M.PBR_RENDER_DEFAULTS.full === false
    && M.PBR_RENDER_DEFAULTS.quality === 3 && M.PBR_RENDER_DEFAULTS.samples === 256);
}

// ── requiredLimits ──────────────────────────────────────────
check('storage buffer ceiling is 10', M.PBR_RENDER_STORAGE_BUFFER_LIMIT === 10);
check('limit is min(10, adapter max)', M.pbrRenderStorageBufferLimit(16) === 10
  && M.pbrRenderStorageBufferLimit(10) === 10 && M.pbrRenderStorageBufferLimit(8) === 8);
check('requiredLimits object carries the raised limit',
  M.pbrRenderRequiredLimits(16).maxStorageBuffersPerShaderStage === 10
  && M.pbrRenderRequiredLimits(6).maxStorageBuffersPerShaderStage === 6);

// ── Particle grid (prototype layout reproduction) ───────────
{
  const centers = M.pbrPrototypeCloudCenters(6000);
  check('prototype cloud has 6000 centres on the shell', centers.length === 18000
    && near(Math.hypot(centers[0], centers[1] - 6.35, centers[2]), 6.2, 1e-4));
  const grid = M.buildPbrParticleGrid(centers, 0.2, { gridMin: [-7.2, -0.85, -7.2], gridCell: 0.45, gridDim: 32 });
  check('grid shape: 32^3 cells x2, particle data x4', grid.cells.length === 32 * 32 * 32 * 2
    && grid.particleData.length === 6000 * 4 && grid.count === 6000);
  // Independent re-derivation of the prototype's buildGrid for
  // the same inputs (counts, then prefix starts, then entries).
  const GD = 32, GC = 0.45, GM = [-7.2, -0.85, -7.2], R = 0.2;
  const cellOf = (v, a) => Math.max(0, Math.min(GD - 1, Math.floor((v - GM[a]) / GC)));
  const counts = new Uint32Array(GD * GD * GD);
  const ranges = [];
  for (let i = 0; i < 6000; i++) {
    const c = [centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2]];
    const lo = [cellOf(c[0] - R, 0), cellOf(c[1] - R, 1), cellOf(c[2] - R, 2)];
    const hi = [cellOf(c[0] + R, 0), cellOf(c[1] + R, 1), cellOf(c[2] + R, 2)];
    ranges.push([lo, hi]);
    for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) counts[(z * GD + y) * GD + x]++;
  }
  let same = true;
  let sum = 0;
  for (let i = 0; i < counts.length; i++) {
    if (grid.cells[i * 2 + 1] !== counts[i]) same = false;
    if (grid.cells[i * 2] !== sum) same = false;
    sum += counts[i];
  }
  check('cells reproduce the prototype layout (starts + counts)', same);
  check('entries length is the total registration count', grid.entries.length === sum, `${grid.entries.length}/${sum}`);
  let esum = 0;
  for (let i = 0; i < grid.entries.length; i++) esum += grid.entries[i];
  let esum2 = 0;
  for (let i = 0; i < 6000; i++) {
    const [lo, hi] = ranges[i];
    esum2 += i * (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1);
  }
  check('entries carry each particle once per overlapped cell', esum === esum2, `${esum}/${esum2}`);
  check('particle data packs (x, y, z, radius)', near(grid.particleData[0], centers[0])
    && near(grid.particleData[1], centers[1]) && near(grid.particleData[3], 0.2));
  const derived = M.buildPbrParticleGrid(centers, 0.2);
  check('derived grid: cell = diameter, dim covers the shell', near(derived.gridCell, 0.4)
    && derived.gridDim >= 31 && derived.gridDim <= 64, `${derived.gridCell}/${derived.gridDim}`);
  // S3 #8: a cloud wider than 64 cells at diameter pitch widens
  // its cells instead of clipping the outer particles away.
  const wide = new Float32Array(3 * 3);
  wide.set([0, 0, 0, 60, 0, 0, 120, 30, -40]);
  const wg = M.buildPbrParticleGrid(wide, 0.2);
  const covers = (g, p) => [0, 1, 2].every((a) => p[a] >= g.gridMin[a] - 1e-6 && p[a] <= g.gridMin[a] + g.gridDim * g.gridCell + 1e-6);
  check('wide cloud: dim stays <= 64 and every centre is inside the grid', wg.gridDim <= 64
    && covers(wg, [0, 0, 0]) && covers(wg, [60, 0, 0]) && covers(wg, [120, 30, -40]),
    `dim=${wg.gridDim} cell=${wg.gridCell}`);
  check('wide cloud: all particles registered', wg.entries.length >= 3);
  // S3 #8: an empty cloud yields a finite degenerate grid.
  const eg = M.buildPbrParticleGrid(new Float32Array(0), 0.2);
  check('empty cloud: finite grid, no entries', Number.isFinite(eg.gridMin[0]) && Number.isFinite(eg.gridMin[1])
    && Number.isFinite(eg.gridMin[2]) && eg.gridDim >= 1 && eg.entries.length === 0 && eg.count === 0);
  const diag = new Float32Array([1, 2, 3, 0.5, 4, 5, 6, 0.25]);
  const xyz = M.pbrParticlesFromDiagPositions(diag);
  check('diag positions extract xyz per particle', xyz.length === 6 && xyz[0] === 1 && xyz[3] === 4 && xyz[5] === 6);
}

// ── Uniform block layout ────────────────────────────────────
{
  // PIN RE-RECORDED by PBR-3 (2026-12-02): the uniform block
  // grew 256 → 480 bytes (the Phase B block appends at byte
  // 256; every Phase C offset below is unchanged).
  // PIN RE-RECORDED by PBR-W2-BUNDLE-A (2026-12-07): the block
  // grew 480 → 512 bytes (the wave-2 material block appends at
  // byte 480; every earlier offset is unchanged).
  check('uniform size is 640 bytes', M.PBR_RENDER_UNIFORM_SIZE === 640); // re-pinned by MASK-EVAL-1: 544 -> 560 (layerMask block appended) // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by PBR-FOGGRID-G: 592 -> 624 (fog grid block appended) // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
  const scene = M.pbrRenderSceneFromConfig(
    { gpgpuPbrBaseColor: '#ffffff', gpgpuLightEnabled: true, gpgpuLightPosX: 3, gpgpuLightPosY: 14, gpgpuLightPosZ: 3, gpgpuLightIntensity: 2.2 },
    { camera: { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 } },
  );
  const params = M.resolvePbrRenderParams({ gpgpuPbrRenderQuality: 3 });
  const buf = M.buildPbrRenderUniformData(scene, params, 40, 320, 200);
  const f = new Float32Array(buf);
  const u = new Uint32Array(buf);
  check('camera position at floats 0..2', f[0] === 14 && f[1] === 10 && f[2] === 20);
  check('camera basis is orthonormal', near(Math.hypot(f[4], f[5], f[6]), 1, 1e-6)
    && near(f[4] * f[8] + f[5] * f[9] + f[6] * f[10], 0, 1e-6));
  check('light position at floats 16..18', f[16] === 3 && f[17] === 14 && f[18] === 3);
  check('sun direction is the normalized light position', near(Math.hypot(f[20], f[21], f[22]), 1, 1e-6) && f[21] > 0.9);
  check('material block: baseColor linear + metallic', near(f[24], 1) && near(f[25], 1) && near(f[27], 0));
  check('light intensity / transmission / ior slots', near(f[30], 2.2, 1e-6) && f[31] === 0 && near(f[32], 1.5));
  check('quality / bounces slots', f[33] === 3 && f[35] === 4);
  check('mode is mesh (0) without particles, pRadius slot set', f[38] === 0 && near(f[39], 0.2));
  check('sample window slots are u32', u[40] === 40 && u[41] === 320 && u[42] === 200 && u[43] === 0);
  check('focal at float 46', near(f[46], 3.1152));
  check('mesh centre / radius slots', f[48] === 0 && near(f[49], 6.35) && near(f[51], 6.2));
  const cloudScene = { ...scene, particles: M.buildPbrParticleGrid(M.pbrPrototypeCloudCenters(100), 0.2), mesh: null };
  const buf2 = new Float32Array(M.buildPbrRenderUniformData(cloudScene, params, 0, 64, 64));
  check('mode is particles (1) with a cloud, grid slots filled', buf2[38] === 1 && near(buf2[55], 0.4));
  check('rotation centre slot carries the prototype centre by default',
    f[60] === 0 && near(f[61], 6.35) && f[62] === 0);
  // S3 #10: the legacy light follows lib/gpgpuLightUnits.ts —
  // unspecified enabled means intensity 0; enabled without an
  // intensity falls back to 1.
  const offScene = M.pbrRenderSceneFromConfig(
    { gpgpuLightPosX: 3, gpgpuLightPosY: 14, gpgpuLightPosZ: 3, gpgpuLightIntensity: 2.2 },
    { camera: { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 } });
  check('light unspecified-enabled resolves to intensity 0 (canonical)', offScene.light.intensity === 0);
  const fbScene = M.pbrRenderSceneFromConfig(
    { gpgpuLightEnabled: true },
    { camera: { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 } });
  check('light enabled without intensity falls back to 1 (canonical)', fbScene.light.intensity === 1);
  // S3 #7: camera basis at the poles stays finite + orthonormal.
  for (const [pos, tgt] of [[[0, 30, 0], [0, 6.35, 0]], [[0, -20, 0], [0, 6.35, 0]]]) {
    const ps = M.pbrRenderSceneFromConfig({}, { camera: { pos, target: tgt, focal: 3.1152, focusDist: 26 } });
    const pf = new Float32Array(M.buildPbrRenderUniformData(ps, params, 0, 64, 64));
    const finite = [4, 5, 6, 8, 9, 10, 12, 13, 14].every((i) => Number.isFinite(pf[i]));
    const ortho = near(Math.hypot(pf[8], pf[9], pf[10]), 1, 1e-5)
      && near(Math.hypot(pf[12], pf[13], pf[14]), 1, 1e-5)
      && near(pf[8] * pf[12] + pf[9] * pf[13] + pf[10] * pf[14], 0, 1e-5);
    check(`camera basis survives pole view ${JSON.stringify(pos)}`, finite && ortho);
  }
  // S3 #10 (host side): resolutions clamp to >= 1 per axis.
  const rc = M.pbrRenderClampResolution(0, -3);
  const rc2 = M.pbrRenderClampResolution(320.7, 200);
  check('resolution clamp: 0 / negative become 1, fractions floor', rc.resX === 1 && rc.resY === 1 && rc2.resX === 320 && rc2.resY === 200);
}

// ── WGSL contents ───────────────────────────────────────────
{
  const w = M.PBR_RENDER_COMPUTE_WGSL;
  for (const frag of ['struct KaloPtU', 'kaloPtTrace', 'kaloPtGridHit', 'kaloPtGridClip',
    'kaloPtEnvSharp', 'kaloPtEnvBlur', 'kaloPtDGgx', 'kaloPtLightPoint', 'kaloPtGgxDir',
    'kaloPtCosDir', '@compute @workgroup_size(8, 8)', 'kaloPtMain',
    '@binding(5) var<storage, read_write> aovAcc', 'refract(', 'absorb']) {
    check(`compute WGSL contains ${frag.slice(0, 40)}`, w.includes(frag));
  }
  // PIN RE-RECORDED by PBR-3 (2026-12-02): the compute stage
  // now binds 11 buffers (0..10; the Phase B set 6..10 added).
  check('compute WGSL binds 11 buffers (0..10)', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].every((b) => w.includes(`@binding(${b})`)));
  check('AOV selectors 0..5 handled', w.includes('u.aov == 1u') && w.includes('u.aov == 2u')
    && w.includes('u.aov == 3u') && w.includes('u.aov == 4u') && w.includes('u.aov == 5u'));
  // PIN RE-RECORDED by PBR-3 (2026-12-02): this block pinned
  // the ABSENCE of the Phase B vocabulary while PBR-3 was a
  // separate unit. PBR-3 has now landed in this module, so the
  // pins assert the vocabulary's presence instead (the
  // behaviour is pinned by layer1-pbr-extensions.test.mjs).
  for (const vocab of ['sqAcc', 'targets', 'guideAcc', 'cryptoAcc', 'causticGrid', 'photon',
    'kaloPtWalkSss', 'kaloPtSampleFog', 'heroLambda', 'restir']) {
    check(`Phase B vocabulary stands: ${vocab}`, w.includes(vocab));
  }
  check('Phase B vocabulary stands: denoise + a-trous modules',
    M.PBR_RENDER_PRESENT_MODULE_WGSL.includes('denIn')
    && typeof M.PBR_RENDER_DENOISE_WGSL === 'string' && M.PBR_RENDER_DENOISE_WGSL.includes('kaloDnMain'));
  const p = M.PBR_RENDER_PRESENT_MODULE_WGSL;
  check('present module has vertex + fragment stages', p.includes('@vertex') && p.includes('@fragment'));
  check('present applies ACES + gamma once', p.includes('kaloPtAces') && p.includes('0.4545'));
  check('present divides by the accumulated sample count', p.includes('/ total'));
  // S3 #1 (confirmed): WGSL `let` is immutable — no variable
  // declared with `let` may be reassigned anywhere in this
  // module's WGSL, or the whole shader fails to compile.
  check('noise smoothstep factor is var (reassigned)', w.includes('var f = fract(p);'));
  check('transmission refract is var (reassigned by dispersion)', w.includes('var refr = refract(rd, n, eta);'));
  const stripComments = (s) => s.replace(/\/\/[^\n]*/g, '');
  // String-operation scan (no dynamically built RegExp): cut
  // every `let <name> ... ;` declaration out of the body, then
  // look for whole-word `<name> <op>=` occurrences that remain.
  const letReassignments = (wgsl) => {
    const out = [];
    const funcs = stripComments(wgsl).split(/\n(?=fn |@compute|@fragment|@vertex)/);
    for (const fn of funcs) {
      const lets = new Set([...fn.matchAll(/\blet\s+([A-Za-z_][A-Za-z0-9_]*)\s*[:=]/g)].map((m) => m[1]));
      const vars = new Set([...fn.matchAll(/\bvar\s+([A-Za-z_][A-Za-z0-9_]*)\s*[:=]/g)].map((m) => m[1]));
      let body = fn;
      for (const name of lets) {
        let idx = 0;
        for (;;) {
          const at = body.indexOf(`let ${name}`, idx);
          if (at < 0) break;
          const after = body[at + 4 + name.length] ?? ' ';
          if (/[\w]/.test(after)) { idx = at + 4; continue; }
          const semi = body.indexOf(';', at);
          if (semi < 0) break;
          body = body.slice(0, at) + body.slice(semi + 1);
          idx = at;
        }
      }
      for (const name of lets) {
        if (vars.has(name)) continue;
        let i = 0;
        for (;;) {
          const at = body.indexOf(name, i);
          if (at < 0) break;
          const before = at > 0 ? body[at - 1] : ' ';
          const rest = body.slice(at + name.length);
          if (!/[\w]/.test(before) && before !== '.' && !/^[\w]/.test(rest)) {
            const m = rest.match(/^\s*(\+|-|\*|\/)?=(?![=])/);
            if (m) out.push(`${name}:${m[0].trim()}`);
          }
          i = at + name.length;
        }
      }
    }
    return out;
  };
  check('no let variable is reassigned in the compute WGSL', letReassignments(w).length === 0,
    letReassignments(w).join(','));
  check('no let variable is reassigned in the present WGSL', letReassignments(p).length === 0,
    letReassignments(p).join(','));
  // S3 #9: the rotation centre is a uniform, not a constant.
  check('WGSL rotates about u.rotCenter (no hardcoded centre)',
    (w.match(/u\.rotCenter/g) ?? []).length >= 3 && !w.includes('vec3f(0.0, 6.35, 0.0)'));
  // S3 #9: the ground caustic is not gated by direct visibility.
  // FIX-F2-ENV: the ground's visibility factor took the
  // prototype's form (0.10 + 0.90 * vis); the caustic stays an
  // ungated additive term inside it (at vis 1 the factor is
  // 1.0 + caust, exactly as before).
  check('ground caustic added ungated (0.10 + 0.90 * vis + caust)', w.includes('(0.10 + 0.90 * vis + caust)') && !w.includes('(1.0 + caust)'));
}

// ── Present twin numerics ───────────────────────────────────
check('ACES(0) = 0', near(M.pbrRenderAces(0), 0, 1e-12));
check('ACES(1) = 2.54/3.16', near(M.pbrRenderAces(1), 2.54 / 3.16, 1e-9), String(M.pbrRenderAces(1)));
check('ACES is monotonic and clamps', M.pbrRenderAces(0.5) > M.pbrRenderAces(0.2) && M.pbrRenderAces(1e6) === 1);
check('present channel applies gamma 1/2.2 after ACES',
  near(M.pbrRenderPresentChannel(1), Math.pow(2.54 / 3.16, 0.4545), 1e-9));

// ── Video plan ──────────────────────────────────────────────
{
  const plan = M.planPbrVideoFrames(12, 12, true);
  check('video plan has 12 frames', plan.length === 12);
  check('frame rotations step a quarter turn over the range',
    near(plan[1].rotation - plan[0].rotation, (Math.PI * 2 / 12) * 0.25, 1e-12)
    && near(plan[11].rotation, 11 * (Math.PI * 2 / 12) * 0.25, 1e-9));
  check('motion blur adds a 4-sample half-step-earlier pass', plan[0].passes.length === 2
    && plan[0].passes[1].samples === 4 && near(plan[0].passes[1].rotation, plan[0].rotation - (Math.PI * 2 / 12) * 0.25 / 2, 1e-12));
  check('the blur mix is 12:4 = 0.75/0.25', plan[0].passes[0].samples === 12);
  const still = M.planPbrVideoFrames(3, 16, false);
  check('without blur each frame is a single pass', still.every((fr) => fr.passes.length === 1 && fr.passes[0].samples === 16));
}

// ── Wiring pins + stock invariance ──────────────────────────
{
  const read = (p) => readFileSync(join(ROOT, p), 'utf8');
  const defaults = read('lib/appStateDefaultGpgpu.ts');
  check('defaults carry the three keys (off / 3 / 256)',
    defaults.includes('gpgpuPbrRenderFull: false') && defaults.includes('gpgpuPbrRenderQuality: 3')
    && defaults.includes('gpgpuPbrRenderSamples: 256'));
  const types = read('types/configGpgpu.ts');
  check('types declare the three keys', types.includes('gpgpuPbrRenderFull: boolean')
    && types.includes('gpgpuPbrRenderQuality: number') && types.includes('gpgpuPbrRenderSamples: number'));
  const panel = read('components/controlPanelGlobalDisplayGpgpu.tsx');
  check('panel has the PBR Render section', panel.includes('PBR Render (PBR-2)')
    && panel.includes("updateConfig('gpgpuPbrRenderFull', v)")
    && panel.includes("updateConfig('gpgpuPbrRenderQuality', v)")
    && panel.includes("updateConfig('gpgpuPbrRenderSamples', v)"));
  const catalog = read('lib/parameterCatalog.ts');
  check('parameter catalog ranges (1..4 step 1 / 4..4096 step 4)',
    catalog.includes("key: 'gpgpuPbrRenderQuality', label: \"PBR Render Quality\", tab: 'global', min: 1, max: 4, step: 1")
    && catalog.includes("key: 'gpgpuPbrRenderSamples', label: \"PBR Render Samples\", tab: 'global', min: 4, max: 4096, step: 4"));
  const ai = read('lib/aiControlCatalog.ts');
  check('ai control catalog lists the three keys', ai.includes("'gpgpuPbrRenderFull'") && ai.includes("'gpgpuPbrRenderQuality'") && ai.includes("'gpgpuPbrRenderSamples'"));
  const desc = read('lib/parameterDescriptions.ts');
  check('descriptions cover the three keys', desc.includes('gpgpuPbrRenderFull:') && desc.includes('gpgpuPbrRenderQuality:') && desc.includes('gpgpuPbrRenderSamples:'));
  // Stock invariance: the renderer module is imported nowhere
  // in the scene / draw path, so with the switch off (and even
  // on, until an export caller wires it) the stock render is
  // untouched.
  const scene = read('components/sceneGpgpuSystem.tsx');
  check('scene does not import the PT renderer (stock invariance)', !scene.includes('gpgpuPbrRender'));
  const lib = read('lib/gpgpuPbrRender.ts');
  check('lib header records the acceptance rule', lib.includes('gpgpuPbrRenderFull defaults OFF'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
