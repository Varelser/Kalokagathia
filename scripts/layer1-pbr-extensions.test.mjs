// PBR-3 dedicated test (2026-12-02): the Phase B extensions
// (B1-B9) of the WebGPU export path tracer, ported from the
// isolated prototype (~/workspace/kalokagathia-pbr-prototype/,
// webgpu.html Phase B form) into lib/gpgpuPbrRender.ts on top
// of the PBR-2 body. Pins (1) the extension resolution —
// defaults are exactly the PBR-2 behaviour, clamps follow the
// panel catalog ranges, unknown enums fall back to the
// conventional value, (2) the fog colour judgement (a NEW key:
// its hex resolves through the sRGB EOTF to the prototype's
// linear medium colour), (3) the B1 light presets, (4) the
// Phase B uniform block packing (bytes 256..479; the Phase C
// block is pinned by layer1-pbr-render.test.mjs), (5) the CPU
// twins (adaptive targets / spectral tint / HG phase / texture
// factor / cryptomatte key + present), (6) the WGSL contents
// of all four modules plus the no-let-reassignment rule, and
// (7) the wiring points (defaults / types / catalogs /
// descriptions / panel) for the 19 new keys.
import { build } from 'esbuild';
import {mkdtempSync,  readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'layer1-pbr-extensions-')), 'bundle.mjs');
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
        PBR_RENDER_EXTENSIONS_OFF, PBR_RENDER_FOG_COLOR_HEX,
        PBR_RENDER_SSS_PROBABILITY, PBR_RENDER_UNIFORM_SIZE,
        PBR_RENDER_PHOTON_TOTAL_OFFSET,
        PBR_RENDER_COMPUTE_WGSL, PBR_RENDER_PRESENT_WGSL,
        PBR_RENDER_PRESENT_MODULE_WGSL, PBR_RENDER_PHOTON_WGSL,
        PBR_RENDER_DENOISE_WGSL,
        resolvePbrRenderExtensions, normalizePbrTexMode,
        normalizePbrCausticMode, normalizePbrLightPreset,
        pbrRenderTexModeValue, pbrRenderCausticModeValue,
        pbrRenderLightsForPreset, pbrRenderSceneFromConfig,
        buildPbrRenderUniformData, buildPbrParticleGrid,
        pbrPrototypeCloudCenters, pbrRenderFogVolume,
        computePbrAdaptiveTargets, pbrRenderSpecTint,
        pbrRenderPhaseHG, pbrRenderTexFactor,
        pbrRenderCryptoKeyForHit, presentPbrCrypto,
        resolvePbrRenderParams,
      } from './lib/gpgpuPbrRender.ts';
      export { hexToLinearRgb } from './lib/gpgpuPbrMaterial.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ── Extension resolution ────────────────────────────────────
{
  const off = M.resolvePbrRenderExtensions({});
  check('defaults: every extension off / conventional', off.sss === 0 && off.texMode === 'none'
    && off.adaptive === false && off.denoise === false && off.spectral === false
    && off.cryptomatte === false && off.restir === false && off.causticMode === 'approx'
    && off.lightPreset === 'single' && off.fogEnabled === false, JSON.stringify(off));
  check('OFF constant equals the empty-config resolution',
    JSON.stringify(M.PBR_RENDER_EXTENSIONS_OFF) === JSON.stringify(off));
  check('SSS probability is the prototype toggle value 0.85', M.PBR_RENDER_SSS_PROBABILITY === 0.85
    && M.resolvePbrRenderExtensions({ gpgpuPbrSssEnabled: true }).sss === 0.85);
  const cl = M.resolvePbrRenderExtensions({
    gpgpuPbrSssRadius: 99, gpgpuPbrTexScale: 0, gpgpuPbrTexStrength: 2,
    gpgpuPbrRenderAdaptiveTau: 1, gpgpuPbrRenderDispersion: -1,
    gpgpuPbrRenderCausticScale: 1e9, gpgpuPbrFogDensity: 3, gpgpuPbrFogAnisotropy: -4,
  });
  check('numeric clamps follow the catalog ranges', cl.sssRadius === 10 && cl.texScale === 0.1
    && cl.texStrength === 1 && cl.adaptiveTau === 0.2 && cl.dispersion === 0
    && cl.causticScale === 10000 && cl.fogDensity === 0.5 && cl.fogAnisotropy === -0.95,
    JSON.stringify(cl));
  check('unknown enums fall back to the conventional value',
    M.normalizePbrTexMode('weird') === 'none' && M.normalizePbrCausticMode('weird') === 'approx'
    && M.normalizePbrLightPreset('weird') === 'single'
    && M.normalizePbrTexMode('bands') === 'bands' && M.normalizePbrCausticMode('off') === 'off'
    && M.normalizePbrLightPreset('studio') === 'studio');
  check('WGSL enum values (tex 0/1/2, caustic 0/1/2)', M.pbrRenderTexModeValue('none') === 0
    && M.pbrRenderTexModeValue('checker') === 1 && M.pbrRenderTexModeValue('bands') === 2
    && M.pbrRenderCausticModeValue('approx') === 0 && M.pbrRenderCausticModeValue('physical') === 1
    && M.pbrRenderCausticModeValue('off') === 2);
}

// ── Fog colour judgement ────────────────────────────────────
{
  check('fog colour hex is the dedicated default', M.PBR_RENDER_FOG_COLOR_HEX === '#f4f6f9');
  const lin = M.hexToLinearRgb(M.PBR_RENDER_FOG_COLOR_HEX);
  check('fog hex resolves to the prototype linear medium colour [0.9, 0.92, 0.95]',
    near(lin[0], 0.9, 0.005) && near(lin[1], 0.92, 0.005) && near(lin[2], 0.95, 0.005),
    JSON.stringify(lin));
  const ext = M.resolvePbrRenderExtensions({ gpgpuPbrFogEnabled: true, gpgpuPbrFogColor: '#000000' });
  check('a caller fog colour resolves through the same EOTF', ext.fogColor[0] === 0 && ext.fogColor[1] === 0 && ext.fogColor[2] === 0);
}

// ── B1 light presets + scene wiring ─────────────────────────
{
  const key = { pos: [3, 14, 3], col: [1, 1, 1], intensity: 2.2, radius: 1.6 };
  const single = M.pbrRenderLightsForPreset('single', key);
  check('single preset is the key light alone', single.length === 1 && single[0] === key);
  const studio = M.pbrRenderLightsForPreset('studio', key);
  check('studio preset is key + fill + rim', studio.length === 3 && studio[0] === key
    && studio[1].pos[0] === -13 && near(studio[1].pos[1], 9.35) && near(studio[1].intensity, 0.85)
    && near(studio[1].radius, 2.6) && near(studio[1].col[2], 1.0)
    && studio[2].pos[2] === -14 && near(studio[2].intensity, 1.25) && near(studio[2].col[1], 0.82),
    JSON.stringify(studio));
  const cam = { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 };
  const scene = M.pbrRenderSceneFromConfig(
    { gpgpuLightEnabled: true, gpgpuLightIntensity: 2, gpgpuPbrLightPreset: 'studio', gpgpuPbrFogEnabled: true },
    { camera: cam });
  check('scene seeds lights from the preset and extensions from the keys',
    scene.lights.length === 3 && scene.light === scene.lights[0] && scene.extensions.fogEnabled === true
    && scene.extensions.lightPreset === 'studio');
  const custom = [{ pos: [1, 2, 3], col: [1, 0, 0], intensity: 5, radius: 0.5 }];
  const scene2 = M.pbrRenderSceneFromConfig({}, { camera: cam, lights: custom });
  check('a caller lights array re-seats the key light', scene2.light === custom[0] && scene2.lights === custom);
}

// ── Phase B uniform packing ─────────────────────────────────
{
  const cam = { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 };
  const scene = M.pbrRenderSceneFromConfig(
    {
      gpgpuLightEnabled: true, gpgpuLightPosX: 3, gpgpuLightPosY: 14, gpgpuLightPosZ: 3, gpgpuLightIntensity: 2.2,
      gpgpuPbrLightPreset: 'studio', gpgpuPbrSssEnabled: true, gpgpuPbrTexMode: 'checker',
      gpgpuPbrRenderCausticMode: 'physical', gpgpuPbrFogEnabled: true, gpgpuPbrFogDensity: 0.2,
      gpgpuPbrRenderAdaptive: true, gpgpuPbrRenderSpectral: true, gpgpuPbrRenderRestir: true,
    },
    { camera: cam });
  const params = M.resolvePbrRenderParams({});
  const buf = M.buildPbrRenderUniformData(scene, params, 0, 64, 64);
  const f = new Float32Array(buf);
  const u = new Uint32Array(buf);
  // PIN RE-RECORDED by PBR-W2-BUNDLE-A (2026-12-07): the block
  // grew 480 → 512 bytes (the wave-2 material block appends at
  // byte 480; the photonTotal offset is unchanged).
  check('uniform size / photon offset constants', M.PBR_RENDER_UNIFORM_SIZE === 640 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by PBR-FOGGRID-G: 592 -> 624 (fog grid block appended) // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
    && M.PBR_RENDER_PHOTON_TOTAL_OFFSET === 444 && buf.byteLength === 640); // re-pinned by MASK-EVAL-1: 544 -> 560 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
  check('lights array packs at float 64 with stride 8', f[64] === 3 && f[65] === 14 && near(f[67], 2.2)
    && f[72] === -13 && near(f[73], 9.35) && near(f[75], 0.85) && near(f[76], 0.62) && near(f[79], 2.6)
    && f[80] === 2 && near(f[83], 1.25), `${f[64]},${f[72]},${f[75]},${f[80]}`);
  check('light count + adapt / spectral flags', u[96] === 3 && u[97] === 1 && u[98] === 1 && u[105] === 1);
  check('caustic / tex mode values', u[106] === 1 && u[107] === 1);
  check('fog density stands only while fog is enabled', near(f[103], 0.2)
    && near(new Float32Array(M.buildPbrRenderUniformData(
      M.pbrRenderSceneFromConfig({ gpgpuPbrFogDensity: 0.2 }, { camera: cam }), params, 0, 64, 64))[103], 0));
  check('fog colour packs as linear rgb', near(f[100], 0.9047, 0.001) && near(f[102], 0.9473, 0.001),
    `${f[100]},${f[102]}`);
  check('sss probability + radius pack', near(f[112], 0.85) && near(f[113], 1.2));
  check('photon total starts at 0', f[111] === 0);
  const cloud = M.buildPbrParticleGrid(M.pbrPrototypeCloudCenters(100), 0.2);
  const vol = M.pbrRenderFogVolume(cloud);
  const span = cloud.gridCell * cloud.gridDim;
  check('fog volume is the grid bounding sphere', near(vol.radius, (span * Math.sqrt(3)) / 2, 1e-6)
    && near(vol.center[0], cloud.gridMin[0] + span / 2, 1e-6));
  check('fog volume of no grid is degenerate', M.pbrRenderFogVolume(null).radius === 0);
}

// ── CPU twins ───────────────────────────────────────────────
{
  // B2: zero variance converges at cur; high variance asks more.
  const sum = new Float32Array([16, 16, 16, 0, 160, 160, 160, 0]);
  // Pixel 1's samples alternate dark / bright (luminance mean
  // 10, squared-luminance mean 200), so its variance is real.
  const sq = new Float32Array([16, 16, 16, 16, 1600, 1600, 1600, 3200]);
  const t = M.computePbrAdaptiveTargets(sum, sq, 16, { tau: 0.03, max: 256 });
  check('adaptive targets: converged pixel keeps cur', t[0] === 16, String(t[0]));
  check('adaptive targets: noisy pixel asks more, capped by max', t[1] > 16 && t[1] <= 256, String(t[1]));
  // B6: the tint is green-normalised and wavelength-varying.
  const t555 = M.pbrRenderSpecTint(555);
  check('spec tint is normalised at the green peak', near(t555[1], 1, 1e-9) && t555[0] > 0 && t555[2] > 0,
    JSON.stringify(t555));
  const t450 = M.pbrRenderSpecTint(450);
  check('spec tint shifts blue at 450nm', t450[2] > t450[0], JSON.stringify(t450));
  // B5: HG phase — isotropic value and forward bias.
  check('phase HG at g=0 is 1/(4*pi)', near(M.pbrRenderPhaseHG(0.3, 0), 1 / (4 * Math.PI), 1e-9));
  check('phase HG is forward-biased for g>0', M.pbrRenderPhaseHG(1, 0.5) > M.pbrRenderPhaseHG(-1, 0.5));
  // B7: texture factors.
  check('tex factor: none is 1 everywhere', M.pbrRenderTexFactor([3, 4, 5], 'none', 2, 0.35) === 1);
  check('tex factor: checker parity cells', M.pbrRenderTexFactor([0.1, 0.1, 0.1], 'checker', 1, 0.35) === 1
    && M.pbrRenderTexFactor([1.1, 0.1, 0.1], 'checker', 1, 0.35) === 0.35
    && M.pbrRenderTexFactor([-0.1, 0.1, 0.1], 'checker', 1, 0.35) === 0.35);
  check('tex factor: bands follow the sine sign', M.pbrRenderTexFactor([0, 0.25, 0], 'bands', 2, 0.35) === 1
    && M.pbrRenderTexFactor([0, 0.75, 0], 'bands', 2, 0.35) === 0.35);
  // B7: cryptomatte keys.
  check('crypto keys: ground 2 / sphere 1 / miss 0',
    M.pbrRenderCryptoKeyForHit({ kind: 'ground' }) === 2
    && M.pbrRenderCryptoKeyForHit({ kind: 'sphere' }) === 1
    && M.pbrRenderCryptoKeyForHit({ kind: 'miss' }) === 0);
  const pk = M.pbrRenderCryptoKeyForHit({ kind: 'particle', center: [1.5, 6.35, -2.25] });
  check('crypto key: particle keys are hashed into [100, 100099]', pk >= 100 && pk <= 100099
    && pk === M.pbrRenderCryptoKeyForHit({ kind: 'particle', center: [1.5, 6.35, -2.25] }), String(pk));
  check('crypto key: distinct centres hash distinctly (sampled pair)',
    pk !== M.pbrRenderCryptoKeyForHit({ kind: 'particle', center: [-4.5, 0.5, 3.75] }));
  // B7: crypto present — full coverage of one key.
  const crypto = new Float32Array([2, 10, 0, 0]);
  const img = M.presentPbrCrypto(crypto, 1, 1, 6);
  check('crypto present: full coverage + opaque', img[3] === 255 && img[0] > 20 && img[0] <= 255,
    `${img[0]},${img[1]},${img[2]},${img[3]}`);
  const img2 = M.presentPbrCrypto(new Float32Array([2, 5, 7, 5]), 1, 1, 7);
  check('crypto present: channel 7 reads the second key', img2[3] === 255 && (img2[0] !== img[0] || img2[1] !== img[1] || img2[2] !== img[2]));
}

// ── WGSL contents + the let rule ────────────────────────────
{
  const w = M.PBR_RENDER_COMPUTE_WGSL;
  for (const frag of ['array<KaloPtLight, 4>', 'kaloPtLightPointAt', 'kaloPtSpecTint', 'kaloPtPhaseHG',
    'kaloPtHgDir', 'kaloPtTexFactor', 'kaloPtCryptoKey', 'kaloPtCryptoMerge', 'kaloPtWalkSss',
    'kaloPtSampleFog', 'kaloPtVolOccl', '@binding(6) var<storage, read_write> sqAcc',
    '@binding(7) var<storage, read> targets', '@binding(8) var<storage, read_write> guideAcc',
    '@binding(9) var<storage, read_write> cryptoAcc', '@binding(10) var<storage, read> causticGrid',
    'u.causticMode == 1u', 'u.spectral == 0u']) {
    check(`compute WGSL contains ${frag.slice(0, 44)}`, w.includes(frag));
  }
  const ph = M.PBR_RENDER_PHOTON_WGSL;
  check('photon WGSL: kernel + atomic grid + refract pair', ph.includes('kaloPhMain')
    && ph.includes('atomicAdd') && ph.includes('causticGridW') && ph.includes('@workgroup_size(64)'));
  const dn = M.PBR_RENDER_DENOISE_WGSL;
  check('denoise WGSL: kernel + guides + variance switch', dn.includes('kaloDnMain')
    && dn.includes('denGuide') && dn.includes('useVar'));
  const p = M.PBR_RENDER_PRESENT_MODULE_WGSL;
  check('present WGSL: crypto branch + denoise branch stand', p.includes('cryptoAcc')
    && p.includes('aov > 5.5') && p.includes('denIn') && p.includes('pb2'));
  // The S3 #1 rule, applied to every WGSL string of the module
  // (same string-operation scan as the PBR-2 test).
  const stripComments = (s) => s.replace(/\/\/[^\n]*/g, '');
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
  for (const [label, wgsl] of [['compute', w], ['photon', ph], ['denoise', dn], ['present', p]]) {
    check(`no let variable is reassigned in the ${label} WGSL`, letReassignments(wgsl).length === 0,
      letReassignments(wgsl).join(','));
  }
}

// ── Wiring pins for the 19 keys ─────────────────────────────
{
  const read = (p) => readFileSync(join(ROOT, p), 'utf8');
  const keys19 = ['gpgpuPbrSssEnabled', 'gpgpuPbrSssRadius', 'gpgpuPbrTexMode', 'gpgpuPbrTexScale',
    'gpgpuPbrTexStrength', 'gpgpuPbrRenderAdaptive', 'gpgpuPbrRenderAdaptiveTau', 'gpgpuPbrRenderDenoise',
    'gpgpuPbrRenderSpectral', 'gpgpuPbrRenderDispersion', 'gpgpuPbrRenderCryptomatte', 'gpgpuPbrRenderRestir',
    'gpgpuPbrRenderCausticMode', 'gpgpuPbrRenderCausticScale', 'gpgpuPbrLightPreset', 'gpgpuPbrFogEnabled',
    'gpgpuPbrFogColor', 'gpgpuPbrFogDensity', 'gpgpuPbrFogAnisotropy'];
  const defaults = read('lib/appStateDefaultGpgpu.ts');
  check('defaults carry all 19 keys', keys19.every((k) => defaults.includes(`${k}:`)));
  check('defaults are the conventional values', defaults.includes('gpgpuPbrSssEnabled: false')
    && defaults.includes('gpgpuPbrTexMode: \'none\' as const')
    && defaults.includes('gpgpuPbrRenderCausticMode: \'approx\' as const')
    && defaults.includes('gpgpuPbrLightPreset: \'single\' as const')
    && defaults.includes('gpgpuPbrFogColor: \'#f4f6f9\'')
    && defaults.includes('gpgpuPbrRenderCausticScale: 1450'));
  const types = read('types/configGpgpu.ts');
  check('types declare all 19 keys', keys19.every((k) => types.includes(`${k}:`)));
  check('types carry the sheet unions', types.includes("gpgpuPbrTexMode: 'none' | 'checker' | 'bands'")
    && types.includes("gpgpuPbrRenderCausticMode: 'approx' | 'physical' | 'off'")
    && types.includes("gpgpuPbrLightPreset: 'single' | 'studio'")
    && types.includes('gpgpuPbrFogColor: string'));
  const catalog = read('lib/parameterCatalog.ts');
  check('parameter catalog ranges for the 8 numeric keys',
    catalog.includes("key: 'gpgpuPbrSssRadius', label: \"PBR SSS Radius\", tab: 'global', min: 0.05, max: 10, step: 0.05")
    && catalog.includes("key: 'gpgpuPbrRenderAdaptiveTau', label: \"PBR Adaptive Tau\", tab: 'global', min: 0.005, max: 0.2, step: 0.005")
    && catalog.includes("key: 'gpgpuPbrFogAnisotropy', label: \"PBR Fog Anisotropy\", tab: 'global', min: -0.95, max: 0.95, step: 0.01"));
  const ai = read('lib/aiControlCatalog.ts');
  // The colour key follows the PBR-1 baseColor precedent: hex
  // colour keys are not AI-catalog entries (8 numeric + 7
  // boolean + 3 enum = 18 of the 19 keys are listed).
  check('ai control catalog lists the 18 non-colour keys',
    keys19.filter((k) => k !== 'gpgpuPbrFogColor').every((k) => ai.includes(`'${k}'`)));
  const desc = read('lib/parameterDescriptions.ts');
  check('descriptions cover all 19 keys', keys19.every((k) => desc.includes(`${k}:`)));
  const panel = read('components/controlPanelGlobalDisplayGpgpu.tsx');
  // F1-U1-GLOBAL follow-up (2026-12-07): the three group
  // headings moved into the deep dictionary; the pin follows
  // the references (the exact strings must still exist
  // verbatim, in their new home).
  const uiStrings = read('lib/uiStrings.ts');
  check('panel has the PBR Extensions section with the sheet groups', panel.includes('PBR Extensions (PBR-3)')
    && panel.includes("t('global.gpgpu.textureHeading')") && panel.includes("t('global.gpgpu.qualityHeading')")
    && panel.includes("t('global.gpgpu.envLightHeading')")
    && uiStrings.includes("'global.gpgpu.textureHeading': { ja: '表面下・表面模様（質感）'")
    && uiStrings.includes("'global.gpgpu.qualityHeading': { ja: '品質・AOV（書き出し）'")
    && uiStrings.includes("'global.gpgpu.envLightHeading': { ja: '環境／ライト'"));
  check('panel wires the extension controls', keys19.every((k) => panel.includes(`updateConfig('${k}', v)`) || panel.includes(`updateConfig('${k}', e.target.value)`)));
  const lib = read('lib/gpgpuPbrRender.ts');
  check('lib header records the fog colour judgement + the separate-window light editor',
    lib.includes('PBR_3_INTEGRATION_RECORD') && lib.includes('separate-window'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
