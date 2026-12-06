/**
 * GS-14 stage 2, candidate B (no-speed-fetch): standalone
 * node test.
 *
 * RE-CREATED 2026-12-05: the original file was lost with
 * its isolated tree (project-gs14-speedfetch) before
 * integration. This re-creation pins the same behaviour
 * over the reconstructed sources, which are byte-identical
 * to the manifest deliverables (sha256 5187071c… /
 * 9e301e9a…); the string pins below were measured on those
 * reconstructed sources. This file's own sha256 therefore
 * differs from the lost original's (0a13b4ff…) — it is a
 * re-creation, not the original.
 *
 * Pins:
 *  1 the string form: while no consumer of vSpeed can be
 *    live (velocity colour off, the gradient driver
 *    neither velocity nor blackbody, no node colour graph
 *    reading the speed input, the sprite frame channel
 *    off), buildDrawVert drops the velocity texture fetch
 *    and the vSpeed computation and writes vSpeed = 0.0
 *    instead — exactly the stock string with the fetch
 *    pair replaced. The varying stays declared in both
 *    stages, the sampler count is unchanged, and the
 *    variant never stands alongside the sprite frame
 *    channel (whose compute reads `vel` itself).
 *  2 the predicate truth table (noSpeedFetchVariantOn in
 *    useGpgpuDrawAssets.ts): one check per consumer, plus
 *    the inert cases (a driver named while the gradient
 *    is disabled, a node graph reading another input, an
 *    enabled-but-empty node graph).
 *  3 the wiring: both material constructions and the
 *    variant record read the predicate over the resolved
 *    config (never the raw config), the swap comparison
 *    carries the flag, and the swap effect depends on the
 *    keys the predicate reads.
 * The deterministic-capture bit-identity of the rendered
 * frames is a gate-side item (see the unit manifest), NOT
 * judged here — this file pins the string/predicate level.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs14sf-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const cnt = (s, sub) => s.split(sub).length - 1;
const samplerCount = (s) => (s.match(/uniform sampler[23]D /g) || []).length;

// The stock velocity fetch + vSpeed write inside the
// assembled vertex, verbatim, and the write that replaces
// them while the variant stands.
const FETCH_PAIR = '    vec3 vel      = texture2D(uVelTex, particleUv).xyz;\n    vSpeed   = clamp(length(vel) / 80.0, 0.0, 1.0);';
const SPEED_OFF = '    vSpeed   = 0.0;';
const STOCK_VERT_SHA256 = '24ad38d4b2840ab2a41d4b9ee7e40727b6ded006a3cd8ac525ad2367b780b529';
// re-pinned by FIX-AGE-FLICKER: stock draw fragment changed (age-fade windows doubled); pins follow the measured current values. Design-value follow-up, not an assertion weakening.
const STOCK_FRAG_SHA256 = '3675efb509019cda1c4993066cc552f7478637cbcd077f7f327e289bdb1b5fb6';
const VARIANT_VERT_SHA256 = '309e646e79d6f7f635e94997bc26dff5bb07c8f797033819b1fd9d4f430a41d3';

await build({
  stdin: {
    contents: `
      export { buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG } from './components/gpgpuShaderPoints.ts';
      export { noSpeedFetchVariantOn } from './components/useGpgpuDrawAssets.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG, noSpeedFetchVariantOn, APP_STATE_DEFAULT_GPGPU: D } = lib;
const cfg = (over) => ({ ...D, ...over });
const graphFor = (source) => JSON.stringify({ v: 1,
  nodes: [{ id: 'n1', kind: 'input', params: { source } }, { id: 'n2', kind: 'output', params: {} }],
  edges: [{ from: 'n1', fromPort: 'value', to: 'n2', toPort: 'color' }] });
const nodeCfg = (source) => ({ gpgpuNodeColorEnabled: true, gpgpuNodeColorGraph: graphFor(source) });

// --- 1. string form ----------------------------------------------------
{
  check('stock vertex assembles byte-identically (pin)',
    buildDrawVert() === DRAW_VERT && sha256(DRAW_VERT) === STOCK_VERT_SHA256, sha256(DRAW_VERT));
  check('stock fragment pin', buildDrawFrag() === DRAW_FRAG && sha256(DRAW_FRAG) === STOCK_FRAG_SHA256, sha256(DRAW_FRAG));
  check('the stock fetch pair occurs exactly once', cnt(DRAW_VERT, FETCH_PAIR) === 1, `${cnt(DRAW_VERT, FETCH_PAIR)}`);
  const v = buildDrawVert({ noSpeedFetch: true });
  check('variant writes the constant and drops the fetch',
    v.includes(SPEED_OFF) && !v.includes(FETCH_PAIR) && !v.includes('length(vel)'));
  check('variant keeps the vSpeed varying declared in both stages',
    v.includes('  varying float vSpeed;') && DRAW_FRAG.includes('  varying float vSpeed;'));
  check('variant is exactly the stock string with the fetch pair replaced',
    DRAW_VERT.replace(FETCH_PAIR, SPEED_OFF) === v);
  check('variant vertex pin', sha256(v) === VARIANT_VERT_SHA256, sha256(v));
  const channel = buildDrawVert({ noSpeedFetch: true, spriteFrameChannel: true });
  check('the variant never stands alongside the sprite frame channel',
    !channel.includes(SPEED_OFF) && channel.includes('length(vel)'));
  check('sampler count unchanged by the variant',
    samplerCount(v) === samplerCount(DRAW_VERT) && samplerCount(DRAW_VERT) === 8,
    `${samplerCount(DRAW_VERT)} -> ${samplerCount(v)}`);
}

// --- 2. predicate truth table -------------------------------------------
{
  check('predicate stands at the defaults', noSpeedFetchVariantOn(cfg({})) === true);
  check('velocity colour blocks it', noSpeedFetchVariantOn(cfg({ gpgpuVelColorEnabled: true })) === false);
  check('gradient velocity driver blocks it',
    noSpeedFetchVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'velocity' })) === false);
  check('gradient blackbody driver blocks it',
    noSpeedFetchVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'blackbody' })) === false);
  check('a non-consumer gradient driver leaves it standing',
    noSpeedFetchVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'spatial' })) === true);
  check('a driver named while the gradient is disabled is inert',
    noSpeedFetchVariantOn(cfg({ gpgpuGradDriver: 'velocity' })) === true);
  check('the sprite frame channel blocks it',
    noSpeedFetchVariantOn(cfg({ gpgpuSpriteFrameMode: 'channel' })) === false);
  check('a node graph reading the speed input blocks it',
    noSpeedFetchVariantOn(cfg(nodeCfg('speed'))) === false);
  check('a node graph reading another input leaves it standing',
    noSpeedFetchVariantOn(cfg(nodeCfg('age'))) === true);
  check('an enabled-but-empty node graph leaves it standing',
    noSpeedFetchVariantOn(cfg({ gpgpuNodeColorEnabled: true, gpgpuNodeColorGraph: '' })) === true);
}

// --- 3. wiring ------------------------------------------------------------
{
  const hookSource = readFileSync(join(ROOT, 'components', 'useGpgpuDrawAssets.ts'), 'utf8');
  check('both vertex constructions and the variant record read the predicate',
    cnt(hookSource, 'noSpeedFetch: noSpeedFetchVariantOn(drawConfig)') === 3,
    `${cnt(hookSource, 'noSpeedFetch: noSpeedFetchVariantOn(drawConfig)')}`);
  check('the predicate never reads the raw config',
    !hookSource.includes('noSpeedFetchVariantOn(config)'));
  check('the swap comparison carries the flag',
    hookSource.includes('.noSpeedFetch === noSpeedFetch'));
  check('the swap effect depends on the keys the predicate reads',
    hookSource.includes('config.gpgpuVelColorEnabled, config.gpgpuGradEnabled, config.gpgpuGradDriver, config.gpgpuLightEnabled'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
