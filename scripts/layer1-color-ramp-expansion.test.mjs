// Colour ramp expansion: the reachability resolution
// (which drivers / features reach the splat and volume
// paths, and which honestly do not), the splat vertex
// variant (LUT + age colour spliced in; stock string
// byte-identical; never combined with the Fast Path), and
// the Pyro volume variant (temperature + burned-amount
// driven LUT since #486 C-6; stock string byte-identical).
// Run: node scripts/layer1-color-ramp-expansion.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'color-ramp-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export {
        splatColorRampVariantOn, splatGradReachesSplats, splatAgeColorReachesSplats, pyroVolumeGradReaches,
      } from './lib/gpgpuColorRamp.ts';
      export { buildSplatVert, SPLAT_VERT } from './components/gpgpuShaderSplats.ts';
      export { buildPyroVolumeFrag, PYRO_VOLUME_FRAG } from './components/gpgpuShaderPyroVolume.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const cfg = (over = {}) => ({ gpgpuGradEnabled: false, gpgpuGradDriver: 'life', gpgpuAgeColorEnabled: false, ...over });

// -- reachability ----------------------------------------------------------------------------
check('variant off while both features are off', M.splatColorRampVariantOn(cfg()) === false);
check('variant on with gradient or age colour',
  M.splatColorRampVariantOn(cfg({ gpgpuGradEnabled: true })) === true
  && M.splatColorRampVariantOn(cfg({ gpgpuAgeColorEnabled: true })) === true);
check('position drivers reach both splat forms',
  ['spatial', 'height', 'image'].every((d) => M.splatGradReachesSplats(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: d }), true)));
check('life reaches the pool form only',
  M.splatGradReachesSplats(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'life' }), false) === true
  && M.splatGradReachesSplats(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'life' }), true) === false);
check('velocity / blackbody reach the pool form only (#486 A-1 / A-3)',
  ['velocity', 'blackbody'].every((d) => M.splatGradReachesSplats(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: d }), false) === true
    && M.splatGradReachesSplats(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: d }), true) === false));
check('prism / noise reach both splat forms (#486 A-2 / A-4)',
  ['prism', 'noise'].every((d) => M.splatGradReachesSplats(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: d }), false) === true
    && M.splatGradReachesSplats(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: d }), true) === true));
check('age colour reaches the pool form only',
  M.splatAgeColorReachesSplats(cfg({ gpgpuAgeColorEnabled: true }), false) === true
  && M.splatAgeColorReachesSplats(cfg({ gpgpuAgeColorEnabled: true }), true) === false);
check('the volume gradient follows the gradient key alone (driver fixed to temperature)',
  M.pyroVolumeGradReaches(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'velocity' })) === true
  && M.pyroVolumeGradReaches(cfg()) === false);

// -- splat vertex variant ----------------------------------------------------------------------
check('the stock splat vertex is byte-identical', M.buildSplatVert() === M.SPLAT_VERT);
const ramp = M.buildSplatVert({ colorRamp: true });
check('the ramp variant declares the LUT and age colour uniforms',
  ramp.includes('uniform sampler2D uGradLut;') && ramp.includes('uniform vec3      uAgeColorYoung;'));
check('the ramp variant reads the centre texel w for age',
  ramp.includes('float centerTexelW = centerTexel.w;') && ramp.includes('clamp(centerTexelW / max(uAgeMax, 0.001), 0.0, 1.0)'));
check('the ramp segment applies age colour then gradient (points order)',
  ramp.indexOf('splatColor = mix(uAgeColorYoung, uAgeColorOld, splatNormAge);')
  < ramp.indexOf('splatColor = texture2D(uGradLut, vec2(gt, 0.5)).rgb;'));
check('the ramp variant never combines with the Fast Path',
  !M.buildSplatVert({ colorRamp: true, monochromeFastPath: true }).includes('uGradLut'));

// -- pyro volume variant --------------------------------------------------------------------------
check('the stock volume fragment is byte-identical', M.buildPyroVolumeFrag() === M.PYRO_VOLUME_FRAG);
const vol = M.buildPyroVolumeFrag({ gradTemp: true });
check('the volume variant declares and samples the LUT by temperature',
  vol.includes('uniform sampler2D uGradLut;')
  && vol.includes('texture2D(uGradLut, vec2(clamp((s.g + s.a) * fade / 3.0, 0.0, 1.0), 0.5)).rgb'));
check('the volume variant keeps the temperature-brightness term in its flat form',
  vol.includes('+ uColor * min(s.g * fade, 3.0) * uPyroTempAmount;'));
check('the volume variant replaces the flat base colour',
  !vol.includes('vec3 sampleColor = uColor * (0.35 + 0.65 * shade * phaseHG)'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
