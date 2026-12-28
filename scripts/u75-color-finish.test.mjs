// u75-color-finish.test.mjs — U7-5 stage 1 (#486) dedicated
// tests: the colour finish (determination C-1..C-9).
//
// Pins, at the code / string level (the determination's
// verification basis: change / direction / origin / path —
// no live-GPU judgement):
//   C-1/C-2  the splat reachability table after the supply
//            work (A-1..A-4): velocity + blackbody reach
//            the pool form only, prism + noise reach both
//            forms, life stays pool-only, position drivers
//            reach both forms; the shader segment carries
//            the matching driver branches.
//   N-4      the attribute colour drive is no longer
//            forced off for column instances (supply text).
//   C-3      the volume gradient reaches by the gradient
//            key alone (driver fixed to temperature).
//   C-4      with the colour master off, the resolution
//            forces every gated feature off, so nothing
//            reaches any path (the monochrome identity).
//   C-6      the volume gradient drive includes the
//            burned-amount component (s.a); the stock
//            string is byte-identical and carries no s.a.
//   C-7      the sprite colour variant exists, defaults to
//            the byte-identical stock fragment, and takes
//            the image colour into col; the decode bakes
//            the colour version (supply text).
//   UI       the Color Master panel control exists (no new
//            config key), and the fog note no longer calls
//            flame colour out of scope.
// Run: node scripts/u75-color-finish.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u75-color-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export {
        splatColorRampVariantOn, splatGradReachesSplats, splatAgeColorReachesSplats,
        pyroVolumeGradReaches, spriteImageColorReaches,
      } from './lib/gpgpuColorRamp.ts';
      export { resolveColorMaster } from './lib/appStateConfigNormalization.ts';
      export { buildSplatVert, SPLAT_VERT } from './components/gpgpuShaderSplats.ts';
      export { buildPyroVolumeFrag, PYRO_VOLUME_FRAG } from './components/gpgpuShaderPyroVolume.ts';
      export { buildDrawFrag, DRAW_FRAG } from './components/gpgpuShaderPoints.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const cfg = (over = {}) => ({
  gpgpuGradEnabled: false, gpgpuGradDriver: 'life', gpgpuAgeColorEnabled: false,
  gpgpuColorMasterEnabled: false, ...over,
});
const grad = (driver) => cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: driver });

// -- C-1 / C-2: the splat reachability table --------------------------------
const EXPECTED_REACH = {
  // driver: [pool form, columns form]
  life: [true, false],
  velocity: [true, false],
  spatial: [true, true],
  prism: [true, true],
  image: [true, true],
  blackbody: [true, false],
  height: [true, true],
  noise: [true, true],
};
for (const [driver, [pool, columns]] of Object.entries(EXPECTED_REACH)) {
  check(`driver ${driver} reaches pool=${pool} columns=${columns}`,
    M.splatGradReachesSplats(grad(driver), false) === pool
    && M.splatGradReachesSplats(grad(driver), true) === columns);
}
check('no driver reaches splats while the gradient is off',
  Object.keys(EXPECTED_REACH).every((d) => !M.splatGradReachesSplats(cfg({ gpgpuGradDriver: d }), false)));
check('age colour still reaches the pool form only',
  M.splatAgeColorReachesSplats(cfg({ gpgpuAgeColorEnabled: true }), false) === true
  && M.splatAgeColorReachesSplats(cfg({ gpgpuAgeColorEnabled: true }), true) === false);
check('the ramp variant stands with gradient or age colour',
  M.splatColorRampVariantOn(cfg({ gpgpuGradEnabled: true })) === true
  && M.splatColorRampVariantOn(cfg({ gpgpuAgeColorEnabled: true })) === true
  && M.splatColorRampVariantOn(cfg()) === false);

// -- C-2: the splat shader segment -------------------------------------------
check('the stock splat vertex is byte-identical', M.buildSplatVert() === M.SPLAT_VERT);
const ramp = M.buildSplatVert({ colorRamp: true });
check('the ramp variant declares the velocity texture and gradient clock',
  ramp.includes('uniform sampler2D uVelTex;') && ramp.includes('uniform float     uGradTime;'));
check('the ramp variant samples velocity for the velocity / blackbody drivers',
  ramp.includes('splatSpeed = clamp(length(texture2D(uVelTex, particleUv).xyz) / 80.0, 0.0, 1.0);'));
check('the ramp variant drives velocity through the LUT as 1 - speed',
  ramp.includes('gt = 1.0 - splatSpeed;'));
check('the ramp variant carries the prism procedural colour (points semantics)',
  ramp.includes('splatColor = hsl2rgb(fract(splatNormAge * 0.65 + splatSeed * 0.35 + uGradTime * 0.06), 0.85, 0.6);')
  && ramp.includes('splatSeed = dmHash11(dot(particleUv, vec2(127.1, 311.7)));'));
check('the ramp variant carries the blackbody procedural colour',
  ramp.includes('splatColor = blackbodyColor(splatNormAge, splatSpeed);'));
check('the ramp variant carries the noise driver through the shared field',
  ramp.includes('gt = kaloNoiseMap01(center, uNoiseMapScale, uNoiseMapEvolve, uNoiseMapTime, uNoiseMapKind, uNoiseMapOctaves);'));
check('the ramp variant never combines with the Fast Path',
  !M.buildSplatVert({ colorRamp: true, monochromeFastPath: true }).includes('uVelTex'));

// -- C-3: the volume reach -----------------------------------------------------
check('the volume gradient follows the gradient key alone',
  M.pyroVolumeGradReaches(grad('velocity')) === true
  && M.pyroVolumeGradReaches(grad('life')) === true
  && M.pyroVolumeGradReaches(cfg()) === false);

// -- C-6: the volume drive includes the burned amount ---------------------------
check('the stock volume fragment is byte-identical', M.buildPyroVolumeFrag() === M.PYRO_VOLUME_FRAG);
const vol = M.buildPyroVolumeFrag({ gradTemp: true });
check('the volume gradient drive adds the burned-amount component on the temperature scale',
  vol.includes('clamp((s.g + s.a) * fade / 3.0, 0.0, 1.0)'));
check('the volume gradient drive no longer reads temperature alone',
  !vol.includes('clamp(s.g * fade / 3.0, 0.0, 1.0)'));
check('the stock volume fragment carries no burned-amount read',
  !M.PYRO_VOLUME_FRAG.includes('(s.g + s.a)'));
check('the volume temperature-brightness term keeps its temperature-only form',
  vol.includes('+ uColor * min(s.g * fade, 3.0) * uPyroTempAmount;'));

// -- C-4: the master-off identity ------------------------------------------------
{
  const on = {
    gpgpuColorMasterEnabled: false,
    gpgpuVelColorEnabled: true, gpgpuAgeColorEnabled: true, gpgpuGradEnabled: true,
    gpgpuNodeColorEnabled: true, gpgpuAttrColorEnabled: true, gpgpuGroupColorEnabled: true,
    gpgpuRigidClusterColorEnabled: true, gpgpuSplatSh1Enabled: true, gpgpuAuxInheritColor: 0.7,
    gpgpuGradDriver: 'velocity',
  };
  const resolved = M.resolveColorMaster(on);
  check('master off forces all nine gated features off',
    resolved.gpgpuVelColorEnabled === false && resolved.gpgpuAgeColorEnabled === false
    && resolved.gpgpuGradEnabled === false && resolved.gpgpuNodeColorEnabled === false
    && resolved.gpgpuAttrColorEnabled === false && resolved.gpgpuGroupColorEnabled === false
    && resolved.gpgpuRigidClusterColorEnabled === false && resolved.gpgpuSplatSh1Enabled === false
    && resolved.gpgpuAuxInheritColor === 0);
  check('with the master off nothing reaches splats, the volume, or the sprite colour',
    M.splatGradReachesSplats(resolved, false) === false
    && M.splatAgeColorReachesSplats(resolved, false) === false
    && M.pyroVolumeGradReaches(resolved) === false
    && M.spriteImageColorReaches(resolved) === false);
  check('the sprite colour reaches exactly while the master is on',
    M.spriteImageColorReaches(cfg({ gpgpuColorMasterEnabled: true })) === true
    && M.spriteImageColorReaches(cfg({ gpgpuColorMasterEnabled: false })) === false);
}

// -- C-7: the sprite colour variant ----------------------------------------------
check('the stock points fragment is byte-identical', M.buildDrawFrag() === M.DRAW_FRAG);
check('the stock points fragment declares no sprite colour uniform',
  !M.DRAW_FRAG.includes('uSpriteImageColorTex'));
const spriteColor = M.buildDrawFrag({ spriteColor: true });
check('the sprite colour variant declares the colour bake uniforms',
  spriteColor.includes('uniform sampler2D uSpriteImageColorTex;')
  && spriteColor.includes('uniform bool      uSpriteImageColorReady;'));
check('the sprite colour variant takes the image colour into col',
  spriteColor.includes('if (uSpriteImageColorReady) col = spriteColorTexel.rgb;'));
check('the sprite colour variant takes the shape alpha from the colour bake alpha (= luminance)',
  spriteColor.includes('shapeAlpha = uSpriteImageColorReady ? spriteColorTexel.a : texture2D(uSpriteImageTex, spriteUv).r;'));
const spriteShadeColor = M.buildDrawFrag({ spriteColor: true, spriteShading: true });
check('the sprite colour composes with sprite shading (colour in, shading multiply after)',
  spriteShadeColor.includes('if (uSpriteImageColorReady) col = spriteColorTexel.rgb;')
  && spriteShadeColor.indexOf('col = spriteColorTexel.rgb') < spriteShadeColor.indexOf('col *= spriteShadeMul;'));

// -- supply / decode / UI text pins ------------------------------------------------
const visualUpdates = readFileSync(join(ROOT, 'components/gpgpuVisualUpdates.ts'), 'utf8');
check('the supply writes the velocity texture, clock and noise set to the splat material',
  visualUpdates.includes('splatMat.uniforms.uVelTex.value = velTexture;')
  && visualUpdates.includes('splatMat.uniforms.uGradTime.value = time;')
  && visualUpdates.includes('splatMat.uniforms.uNoiseMapTime.value = time;'));
check('N-4: the columns branch no longer forces the attribute colour drive off',
  !visualUpdates.includes('no meaning for column instances and stays off here')
  && visualUpdates.includes('splatColumnsColorSlots'));
check('the supply binds the sprite colour bake behind the reachability',
  visualUpdates.includes('drawMat.uniforms.uSpriteImageColorReady.value = spriteImageColorReaches(config) && spriteState.colorReady;'));
const spriteTex = readFileSync(join(ROOT, 'lib/spriteImageTexture.ts'), 'utf8');
check('the sprite decode bakes the colour version (rgb = image colour, a = luminance)',
  spriteTex.includes('colorData[dstRow + i] = src[i];')
  && spriteTex.includes('colorData[dstRow + i + 3] = luma;')
  && spriteTex.includes('colorReady: boolean'));
const panel = readFileSync(join(ROOT, 'components/controlPanelGlobalDisplayGpgpuForcesAuxColor.tsx'), 'utf8');
check('the panel carries the Color Master control on the existing key',
  panel.includes("updateConfig('gpgpuColorMasterEnabled', v)"));
const strings = readFileSync(join(ROOT, 'lib/uiStrings.ts'), 'utf8');
check('the colour master note string exists',
  strings.includes("'global.gpgpuForcesAuxColor.colorMasterNote'"));
check('the fog note no longer calls flame colour out of scope under the monochrome policy',
  !strings.includes('モノクロ方針のため対象外')
  && strings.includes('炎の色は色マスターに従います'));
check('the gradient scope note states the new splat reach',
  strings.includes('Life／Velocity／Blackbody がプール形式に'));
const toggleIndex = readFileSync(join(ROOT, 'lib/panelToggleEntries.ts'), 'utf8');
check('the settings toggle index lists the colour master',
  toggleIndex.includes("{ key: 'gpgpuColorMasterEnabled', label: 'Color Master'"));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
