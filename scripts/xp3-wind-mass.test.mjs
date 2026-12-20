/**
 * XP §3 wind mass/size link (unit xp3-wind-mass): standalone
 * node test.
 *
 * Pins:
 *  1 resolution (lib/gpgpuWindMass.ts): the slot key
 *    normalises through the attribute discipline (-1 = off
 *    at the default, 0..3 = the four named slots, anything
 *    else — out of range, non-finite — resolves to -1), and
 *    the activity predicate is false at the defaults, so
 *    nothing about this unit is ever required of a stock
 *    config.
 *  2 the CPU twin of the variant chunks' factor law
 *    (windMassFactor): fetch off or slot -1 leaves the
 *    factor exactly 1 (the legacy wind), the channel pick
 *    matches kaloAttrChannel (0/1/2/3 = r/g/b/a), and a
 *    negative slot value clamps to 0 (a particle can be
 *    fully shielded from the wind, never pushed backwards
 *    by a negative factor).
 *  3 the identity rule: the stock velocity fragment and the
 *    default main-forces assembly keep their pre-unit
 *    sha256 pins, and the two legacy wind chunks are
 *    untouched — the mass-linked forms are separate variant
 *    strings spliced in only while a slot is set.
 *  4 the variant assembly: with the windMass option, the
 *    built fragment declares uWindMassSlot exactly once,
 *    both chunk names assemble their mass forms (and the
 *    legacy wind chunk no longer appears), the sampler
 *    count stays at the stock 16 (one int uniform is
 *    spent, no sampler), and the variant composes with the
 *    relative-drag variant without duplicate declarations.
 *  5 key registration: the new key sits at its default (-1)
 *    in the product defaults (the derived key set /
 *    fingerprint chain itself is pinned by validate-keys:
 *    2,022 keys / abf5a1de… → 2,023 keys / 3de82e3a…).
 */
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'xp3wm-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const samplerCount = (s) => (s.match(/uniform sampler[23]D /g) || []).length;

await build({
  stdin: {
    contents: `
      export { resolveWindMass, windMassActive, windMassFactor } from './lib/gpgpuWindMass.ts';
      export { SIM_VEL_FRAG, buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { buildMainForcesFragment, VEL_FRAG_FORCE_WIND, VEL_FRAG_FORCE_WIND_VOLUME, VEL_FRAG_FORCE_WIND_MASS, VEL_FRAG_FORCE_WIND_VOLUME_MASS } from './components/gpgpuShaderSimulationVelocityMainForces.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  resolveWindMass, windMassActive, windMassFactor,
  SIM_VEL_FRAG, buildVelocityFragment,
  buildMainForcesFragment, VEL_FRAG_FORCE_WIND, VEL_FRAG_FORCE_WIND_VOLUME,
  VEL_FRAG_FORCE_WIND_MASS, VEL_FRAG_FORCE_WIND_VOLUME_MASS,
  APP_STATE_DEFAULT_GPGPU,
} = lib;

// 1 — resolution
check('default slot is -1', APP_STATE_DEFAULT_GPGPU.gpgpuWindMassSlot === -1);
check('inactive at the default', windMassActive({ gpgpuWindMassSlot: -1 }) === false);
check('inactive when the key is absent', windMassActive({}) === false);
check('active at slot 0', windMassActive({ gpgpuWindMassSlot: 0 }) === true);
check('active at slot 3', windMassActive({ gpgpuWindMassSlot: 3 }) === true);
check('slot 4 normalises to -1 (inactive)', resolveWindMass({ gpgpuWindMassSlot: 4 }).slot === -1 && windMassActive({ gpgpuWindMassSlot: 4 }) === false);
check('negative slot normalises to -1', resolveWindMass({ gpgpuWindMassSlot: -2 }).slot === -1);
check('non-finite slot normalises to -1', resolveWindMass({ gpgpuWindMassSlot: NaN }).slot === -1 && resolveWindMass({ gpgpuWindMassSlot: Infinity }).slot === -1);
check('fractional slot rounds (2.6 -> 3)', resolveWindMass({ gpgpuWindMassSlot: 2.6 }).slot === 3);

// 2 — factor twin
check('factor: attribute fetch off -> exactly 1', windMassFactor(null, 2) === 1);
check('factor: slot -1 -> exactly 1', windMassFactor([0.5, 2, 0, 1], -1) === 1);
check('factor: slot 0 picks r', windMassFactor([0.5, 2, 0, 1], 0) === 0.5);
check('factor: slot 1 picks g', windMassFactor([0.5, 2, 0, 1], 1) === 2);
check('factor: slot 2 picks b', windMassFactor([0.5, 2, 0, 1], 2) === 0);
check('factor: slot 3 picks a', windMassFactor([0.5, 2, 0, 1], 3) === 1);
check('factor: negative value clamps to 0', windMassFactor([0.5, -0.25, 0, 1], 1) === 0);
check('factor: value above 1 passes through', windMassFactor([3.5, 0, 0, 0], 0) === 3.5);

// 3 — identity of the stock strings
check('stock velocity fragment keeps its pre-unit pin', sha256(SIM_VEL_FRAG) === '153807f9e817d9b85b0ce90bb18feb3f37d6c960a5f9f94a4263ce4d55511df8', sha256(SIM_VEL_FRAG));
check('default build is the stock fragment', buildVelocityFragment('') === SIM_VEL_FRAG);
check('default main-forces assembly keeps its pre-unit pin', sha256(buildMainForcesFragment()) === 'a820fa8f9729b30d87877c55d779d192b9f6b4e96a0e360f78f167877f679f75', sha256(buildMainForcesFragment()));
check('legacy wind chunk unchanged', sha256(VEL_FRAG_FORCE_WIND) === '9f5456c60769257d822eaf5ffe496bc711d192db86617bc0f73885467a694841', sha256(VEL_FRAG_FORCE_WIND));
check('legacy wind-volume chunk unchanged', sha256(VEL_FRAG_FORCE_WIND_VOLUME) === '5cee48f86a371e4f312cf50a279323dd036f98e8bf850d32c1fbdcea9b4949e3', sha256(VEL_FRAG_FORCE_WIND_VOLUME));

// 4 — variant assembly
const variant = buildVelocityFragment('', undefined, { windMass: true });
check('variant differs from the stock fragment', variant !== SIM_VEL_FRAG);
check('variant declares uWindMassSlot exactly once', (variant.match(/uniform int   uWindMassSlot;/g) || []).length === 1);
check('variant carries the global-wind factor', variant.includes('windMassFactor'));
check('variant carries the volume factor', variant.includes('wvWindMassFactor'));
check('variant spends no sampler (16 = stock)', samplerCount(variant) === 16 && samplerCount(SIM_VEL_FRAG) === 16, `${samplerCount(variant)}`);
const mainVariant = buildMainForcesFragment(undefined, { windMass: true });
check('main variant assembles the mass wind chunk', mainVariant.includes(VEL_FRAG_FORCE_WIND_MASS));
check('main variant assembles the mass volume chunk', mainVariant.includes(VEL_FRAG_FORCE_WIND_VOLUME_MASS));
check('main variant no longer assembles the legacy wind chunk', !mainVariant.includes(VEL_FRAG_FORCE_WIND));
check('mass chunk reads the slot through kaloAttrChannel', VEL_FRAG_FORCE_WIND_MASS.includes('kaloAttrChannel(attrData, uWindMassSlot)'));
check('volume mass chunk reads the slot through kaloAttrChannel', VEL_FRAG_FORCE_WIND_VOLUME_MASS.includes('kaloAttrChannel(attrData, uWindMassSlot)'));
const combo = buildVelocityFragment('', undefined, { windMass: true, relDrag: true });
check('variant composes with rel-drag (both uniform sets, no duplicates)',
  combo.includes('uWindMassSlot') && combo.includes('uRelDragSlot')
  && (combo.match(/uniform int   uWindMassSlot;/g) || []).length === 1
  && (combo.match(/uniform int   uRelDragSlot;/g) || []).length === 1);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
