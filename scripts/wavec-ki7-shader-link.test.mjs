// Wave C, foundation item 7 stage 2 — shader link for the
// phase and multi-scatter terms (K7-2 decision, plan §6).
//
// Stage 1 built the CPU twins (scripts/wavec-ki7-twins.test.mjs);
// stage 2 adds the matching terms to the two product shaders
// and flows the wave-B keys into their uniforms:
//
//   - PYRO_VOLUME_FRAG (components/gpgpuShaderPyroVolume.ts):
//     kaloPhaseHG on the light-dependent 0.65 * shade part of
//     the sample colour only, the light transmittance kept as
//     a variable, the K7-6 branch extension (multiScatter > 0
//     runs the secondary march at a fixed 4 steps even with
//     shadowSteps = 0, without applying the shade mix), and
//     the (b2) multi-scatter gain on colorAcc before the
//     alpha divide. Values flow in scenePyroVolumeSystem.tsx.
//   - VOLUMETRIC_FRAG (components/gpgpuShaderVolumes.ts):
//     kaloPhaseHG on each sample's w AFTER the Phase Z shadow
//     factor, and the (a) multi-scatter WRITE gain on the
//     colour in both WRITE parts (plain and Phase 30
//     shadowMap). Values flow in gpgpuVisualUpdates.ts with
//     entries in useGpgpuMeshAssets.ts.
//
// This suite pins
//   - the GLSL kaloPhaseHG expression against the CPU twins
//     (bit-exact in JS doubles),
//   - whole-march JS transliterations of the NEW GLSL against
//     pyroVolumeShadeMarch / fogVolumeMarch (bit-exact),
//   - the shader strings' structure (uniform declarations,
//     term placement and ordering, variant separation), and
//   - the wiring (uniform entries + value flow + the shared
//     provisional coefficients).
// Rendered byte-identity at the keys' defaults (old fixture
// vs new shader) is covered by the browser harness in
// kalokagathia-pro/wavec-ki7-stage2-work/.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki7-link-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { pyroPhaseHG, pyroVolumeShadeMarch, PYRO_VOLUME_MULTI_SCATTER_COEF } from './lib/pyroVolumeMath.ts';
      export { fogPhaseHG, fogVolumeMarch, fogSelfShadowFactor, FOG_VOLUME_MULTI_SCATTER_COEF } from './lib/shadowOcclusion.ts';
      export { PYRO_VOLUME_FRAG } from './components/gpgpuShaderPyroVolume.ts';
      export { VOLUMETRIC_FRAG, VOLUMETRIC_FRAG_PHASE30, buildVolumetricFrag } from './components/gpgpuShaderVolumes.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  pyroPhaseHG, pyroVolumeShadeMarch, PYRO_VOLUME_MULTI_SCATTER_COEF,
  fogPhaseHG, fogVolumeMarch, fogSelfShadowFactor, FOG_VOLUME_MULTI_SCATTER_COEF,
  PYRO_VOLUME_FRAG, VOLUMETRIC_FRAG, VOLUMETRIC_FRAG_PHASE30, buildVolumetricFrag,
} = lib;

// JS transliteration of the GLSL kaloPhaseHG text, character
// for character in evaluation order.
function jsPhaseHG(cosTheta, g) {
  const g2 = g * g;
  return (1.0 - g2) / Math.pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5);
}

// ── HG expression: GLSL text ↔ CPU twins ─────────────────────
{
  let exact = true;
  for (const c of [-1, -0.5, 0, 0.5, 1]) {
    for (const g of [-0.9, -0.4, 0, 0.3, 0.85]) {
      if (jsPhaseHG(c, g) !== pyroPhaseHG(c, g)) exact = false;
      if (jsPhaseHG(c, g) !== fogPhaseHG(c, g)) exact = false;
    }
  }
  check('GLSL kaloPhaseHG transliteration === pyroPhaseHG / fogPhaseHG on the grid', exact);
  const expr = 'return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5);';
  const count = (s) => s.split('float kaloPhaseHG(float cosTheta, float g)').length - 1;
  check('kaloPhaseHG defined exactly once in each assembled shader',
    count(PYRO_VOLUME_FRAG) === 1 && count(VOLUMETRIC_FRAG) === 1 && count(VOLUMETRIC_FRAG_PHASE30) === 1);
  check('kaloPhaseHG body text matches the twin expression in all three shaders',
    PYRO_VOLUME_FRAG.includes(expr) && VOLUMETRIC_FRAG.includes(expr) && VOLUMETRIC_FRAG_PHASE30.includes(expr));
}

// ── Pyro shader structure ────────────────────────────────────
{
  const f = PYRO_VOLUME_FRAG;
  check('pyro declares the three item-7 uniforms',
    f.includes('uniform float uPyroVolumePhaseG;')
    && f.includes('uniform float uPyroVolumeMultiScatter;')
    && f.includes('uniform float uPyroVolumeMultiScatterCoef;'));
  check('pyro phase is evaluated once per fragment from the light direction',
    f.includes('float phaseHG = kaloPhaseHG(dot(rd, uPyroVolumeLightDir), uPyroVolumePhaseG);'));
  check('pyro phase multiplies only the 0.65 * shade part (lift and temperature untouched)',
    f.includes('vec3 sampleColor = uColor * (0.35 + 0.65 * shade * phaseHG)')
    && f.includes('+ uColor * min(s.g * fade, 3.0) * uPyroTempAmount;'));
  check('pyro K7-6 branch extension: fixed 4-step march when shadowSteps = 0 and multiScatter > 0',
    f.includes('if (lightSteps <= 0 && uPyroVolumeMultiScatter > 0.0) lightSteps = 4;'));
  check('pyro shade mix still applies only in the self-shadow case',
    f.includes('if (shadowSteps > 0) shade = mix(1.0, lTrans, 0.65);'));
  const iAcc = f.indexOf('multiAcc += transmittance * dens * lTrans * segLen;');
  const iExt = f.indexOf('transmittance *= 1.0 - a;');
  check('pyro multiAcc accumulates before the extinction update',
    iAcc >= 0 && iExt >= 0 && iAcc < iExt, `iAcc=${iAcc} iExt=${iExt}`);
  const iGain = f.indexOf('colorAcc *= vec3(1.0) + uPyroVolumeMultiScatter * uPyroVolumeMultiScatterCoef * uColor * uColor * multiAcc;');
  const iAlpha = f.indexOf('float alpha = 1.0 - transmittance;');
  check('pyro multi-scatter gain sits after the march and before the alpha divide',
    iGain > iExt && iAlpha > iGain, `iGain=${iGain} iAlpha=${iAlpha}`);
  check('pyro temporal jitter (item 9 premise 1) is preserved',
    f.includes('pyroVolumeJitter(gl_FragCoord.xy)') && f.includes('uniform sampler2D uBlueNoise;') && f.includes('uniform float uPyroFrame;'));
}

// ── Pyro march: GLSL transliteration ↔ twin ──────────────────
// The transliteration follows the NEW PYRO_VOLUME_FRAG loop;
// the light-transmittance column stands in for the shader's
// field march (the same convention as the stage-1 suite).
function shaderPyroMarch(densities, temperatures, o) {
  const hg = jsPhaseHG(o.phaseCos, o.phaseG);
  let transmittance = 1;
  let multiAcc = 0;
  const colorAcc = [0, 0, 0];
  const n = Math.min(densities.length, temperatures.length);
  for (let i = 0; i < n; i += 1) {
    const dens = densities[i];
    if (dens > 0.001) {
      let shade = 1.0;
      let lTrans = 1.0;
      let lightSteps = o.shadowSteps;
      if (lightSteps <= 0 && o.multiScatter > 0.0) lightSteps = 4;
      if (lightSteps > 0) {
        lTrans = o.lightTransmittance != null && i < o.lightTransmittance.length ? o.lightTransmittance[i] : 1;
        if (o.shadowSteps > 0) shade = 1.0 * (1.0 - 0.65) + lTrans * 0.65;
      }
      const a = 1 - Math.exp(-dens * o.norm * o.segLen);
      const base = 0.35 + 0.65 * shade * hg;
      const temp = Math.min(temperatures[i], 3.0);
      const w = transmittance * a;
      colorAcc[0] += w * (o.color[0] * base + o.color[0] * temp * o.tempAmount);
      colorAcc[1] += w * (o.color[1] * base + o.color[1] * temp * o.tempAmount);
      colorAcc[2] += w * (o.color[2] * base + o.color[2] * temp * o.tempAmount);
      if (o.multiScatter > 0.0) {
        multiAcc += transmittance * dens * lTrans * o.segLen;
      }
      transmittance *= 1 - a;
      if (transmittance < 0.02) break;
    }
  }
  if (o.multiScatter > 0.0) {
    colorAcc[0] *= 1 + o.multiScatter * o.coef * o.color[0] * o.color[0] * multiAcc;
    colorAcc[1] *= 1 + o.multiScatter * o.coef * o.color[1] * o.color[1] * multiAcc;
    colorAcc[2] *= 1 + o.multiScatter * o.coef * o.color[2] * o.color[2] * multiAcc;
  }
  const alpha = 1 - transmittance;
  const denom = Math.max(alpha, 1e-4);
  return {
    colorAcc,
    color: [colorAcc[0] / denom, colorAcc[1] / denom, colorAcc[2] / denom],
    alpha, transmittance, multiAcc,
  };
}

{
  const dens = [0, 2.5, 6, 12, 3, 0.5, 8, 1];
  const temps = [0, 0.4, 1.8, 3.7, 0.9, 0.1, 2.2, 0];
  const ts = [1, 0.9, 0.62, 0.3, 0.55, 0.8, 0.41, 0.95];
  const base = {
    segLen: 0.35, norm: 0.22, color: [0.91, 0.88, 0.85], tempAmount: 0.5,
    phaseCos: 0.35, coef: PYRO_VOLUME_MULTI_SCATTER_COEF, lightTransmittance: ts,
  };
  const cases = [
    ['legacy with self-shadow', { shadowSteps: 3, phaseG: 0, multiScatter: 0 }],
    ['legacy plain', { shadowSteps: 0, phaseG: 0, multiScatter: 0 }],
    ['phase only', { shadowSteps: 3, phaseG: 0.55, multiScatter: 0 }],
    ['multi-scatter only, K7-6 branch (shadowSteps = 0)', { shadowSteps: 0, phaseG: 0, multiScatter: 1.3 }],
    ['all on, back-scatter g < 0', { shadowSteps: 2, phaseG: -0.45, multiScatter: 2 }],
  ];
  for (const [name, c] of cases) {
    const twin = pyroVolumeShadeMarch(dens, temps, {
      segLen: base.segLen, norm: base.norm, color: base.color, tempAmount: base.tempAmount,
      phaseG: c.phaseG, phaseCos: base.phaseCos, multiScatter: c.multiScatter,
      lightTransmittance: ts, selfShadow: c.shadowSteps > 0,
    });
    const mine = shaderPyroMarch(dens, temps, { ...base, ...c });
    check(`pyro march transliteration === twin (${name})`,
      mine.colorAcc[0] === twin.colorAcc[0] && mine.colorAcc[1] === twin.colorAcc[1] && mine.colorAcc[2] === twin.colorAcc[2]
      && mine.color[0] === twin.color[0] && mine.color[1] === twin.color[1] && mine.color[2] === twin.color[2]
      && mine.alpha === twin.alpha && mine.transmittance === twin.transmittance && mine.multiAcc === twin.multiAcc,
      `twin=${JSON.stringify(twin)} mine=${JSON.stringify(mine)}`);
  }
  // Early termination: dense samples drive transmittance under
  // the 0.02 break in both.
  const hot = [20, 20, 20, 20, 20, 20];
  const hotT = [1, 1, 1, 1, 1, 1];
  const twinHot = pyroVolumeShadeMarch(hot, hotT, {
    segLen: 0.5, norm: 0.3, color: base.color, tempAmount: 0.5,
    phaseG: 0.2, phaseCos: 0.1, multiScatter: 0.7, lightTransmittance: ts, selfShadow: true,
  });
  const mineHot = shaderPyroMarch(hot, hotT, { ...base, segLen: 0.5, norm: 0.3, shadowSteps: 1, phaseG: 0.2, phaseCos: 0.1, multiScatter: 0.7 });
  check('pyro march transliteration === twin (early termination)',
    mineHot.colorAcc[0] === twinHot.colorAcc[0] && mineHot.transmittance === twinHot.transmittance && mineHot.multiAcc === twinHot.multiAcc,
    `twin=${JSON.stringify(twinHot)} mine=${JSON.stringify(mineHot)}`);
}

// ── Fog shader structure ─────────────────────────────────────
{
  const f = VOLUMETRIC_FRAG;
  const f30 = VOLUMETRIC_FRAG_PHASE30;
  check('fog declares the three item-7 uniforms in both variants',
    f.includes('uniform float uFogPhaseG;') && f.includes('uniform float uFogMultiScatter;') && f.includes('uniform float uFogMultiScatterCoef;')
    && f30.includes('uniform float uFogPhaseG;') && f30.includes('uniform float uFogMultiScatter;'));
  const iFactor = f.indexOf('w *= factor;');
  const iPhase = f.indexOf('w *= kaloPhaseHG(dot(rayDir, toLight), uFogPhaseG);');
  const iAccum = f.indexOf('accumulated += w * segLen;');
  check('fog order per sample: shadow factor, then phase, then accumulate',
    iFactor >= 0 && iPhase > iFactor && iAccum > iPhase, `factor=${iFactor} phase=${iPhase} accum=${iAccum}`);
  check('fog body and WRITE gain are the twin form',
    f.includes('float fogBody = 1.0 - exp(-accumulated * uDensity);')
    && f.includes('float fogMsGain = 1.0 + uFogMultiScatter * uFogMultiScatterCoef * fogBody;')
    && f.includes('gl_FragColor = vec4(uColor * fogMsGain, alpha);'));
  check('fog shadowMap WRITE composes the gain with the shadow factor',
    f30.includes('vec3 volCol = uColor * mix(1.0, vShadowMapMul, uShadowMapStrength);')
    && f30.includes('volCol *= fogMsGain;'));
  check('fog variant separation preserved (plain string has no shadowMap varying)',
    !f.includes('vShadowMapMul') && f30.includes('varying float vShadowMapMul;'));
  check('fog builder consistency (stock and Phase 30 assemblies)',
    buildVolumetricFrag() === VOLUMETRIC_FRAG && buildVolumetricFrag({ shadowMap: true }) === VOLUMETRIC_FRAG_PHASE30);
}

// ── Fog march: GLSL transliteration ↔ twin ───────────────────
function shaderFogMarch(samples, o) {
  let accumulated = 0;
  for (const s of samples) {
    const d2 = s.offset.x * s.offset.x + s.offset.y * s.offset.y + s.offset.z * s.offset.z;
    let w = Math.exp(-d2 * 4);
    if (o.selfShadow > 0) {
      w *= fogSelfShadowFactor(s.offset, s.toLight, o.density, o.selfShadow, o.shadowSteps);
    }
    w *= jsPhaseHG(s.lightCos, o.phaseG);
    accumulated += w * o.segLen;
  }
  const body = 1 - Math.exp(-accumulated * o.density);
  const msGain = 1 + o.multiScatter * o.coef * body;
  return {
    accumulated,
    alpha: body * o.opacity,
    msGain,
    color: [o.color[0] * msGain, o.color[1] * msGain, o.color[2] * msGain],
  };
}

{
  const samples = [];
  for (let i = 0; i < 8; i += 1) {
    const z = -0.75 + i * (1.5 / 7);
    samples.push({
      offset: { x: 0.1, y: 0.05, z },
      toLight: { x: 0, y: 1, z: 0 },
      lightCos: -0.8 + i * 0.24,
    });
  }
  const base = {
    segLen: 0.25, density: 1.4, color: [0.7, 0.65, 0.6], opacity: 0.9,
    shadowSteps: 4, coef: FOG_VOLUME_MULTI_SCATTER_COEF,
  };
  const cases = [
    ['legacy defaults', { selfShadow: 0, phaseG: 0, multiScatter: 0 }],
    ['self-shadow only (legacy Phase Z)', { selfShadow: 1.2, phaseG: 0, multiScatter: 0 }],
    ['phase only', { selfShadow: 0, phaseG: 0.6, multiScatter: 0 }],
    ['phase over self-shadow', { selfShadow: 1.2, phaseG: -0.3, multiScatter: 0 }],
    ['multi-scatter only', { selfShadow: 0, phaseG: 0, multiScatter: 1.5 }],
    ['all on', { selfShadow: 2, phaseG: 0.45, multiScatter: 2 }],
  ];
  for (const [name, c] of cases) {
    const twin = fogVolumeMarch(samples, { ...base, ...c });
    const mine = shaderFogMarch(samples, { ...base, ...c });
    check(`fog march transliteration === twin (${name})`,
      mine.accumulated === twin.accumulated && mine.alpha === twin.alpha && mine.msGain === twin.msGain
      && mine.color[0] === twin.color[0] && mine.color[1] === twin.color[1] && mine.color[2] === twin.color[2],
      `twin=${JSON.stringify(twin)} mine=${JSON.stringify(mine)}`);
  }
}

// ── Wiring ───────────────────────────────────────────────────
{
  check('coefficients are the shared stage-3 calibrated values (K7-4)',
    PYRO_VOLUME_MULTI_SCATTER_COEF === 4.13 && FOG_VOLUME_MULTI_SCATTER_COEF === 0.6);
  const sys = readFileSync(join(ROOT, 'components/scenePyroVolumeSystem.tsx'), 'utf8');
  check('pyro system declares and flows the item-7 uniforms from the wave-B keys',
    sys.includes('uPyroVolumePhaseG: { value: config.gpgpuPyroVolumePhaseG }')
    && sys.includes('uPyroVolumeMultiScatter: { value: config.gpgpuPyroVolumeMultiScatter }')
    && sys.includes('u.uPyroVolumePhaseG.value = config.gpgpuPyroVolumePhaseG;')
    && sys.includes('u.uPyroVolumeMultiScatter.value = config.gpgpuPyroVolumeMultiScatter;')
    && sys.includes('PYRO_VOLUME_MULTI_SCATTER_COEF'));
  const assets = readFileSync(join(ROOT, 'components/useGpgpuMeshAssets.ts'), 'utf8');
  check('fog material carries the item-7 uniform entries',
    assets.includes('uFogPhaseG:') && assets.includes('uFogMultiScatter:') && assets.includes('uFogMultiScatterCoef:')
    && assets.includes('FOG_VOLUME_MULTI_SCATTER_COEF'));
  const updates = readFileSync(join(ROOT, 'components/gpgpuVisualUpdates.ts'), 'utf8');
  check('fog values flow with guarded writes from the wave-B keys',
    updates.includes('if (volumetricMat.uniforms.uFogPhaseG) volumetricMat.uniforms.uFogPhaseG.value = config.gpgpuFogPhaseG;')
    && updates.includes('if (volumetricMat.uniforms.uFogMultiScatter) volumetricMat.uniforms.uFogMultiScatter.value = config.gpgpuFogMultiScatter;')
    && updates.includes('if (volumetricMat.uniforms.uFogMultiScatterCoef) volumetricMat.uniforms.uFogMultiScatterCoef.value = FOG_VOLUME_MULTI_SCATTER_COEF;'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
