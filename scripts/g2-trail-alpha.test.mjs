// G2 (equivalent-digestion group 2, ink trails) — direct unit
// test of lib/trailAlpha.ts: the alpha-decay half of the
// "trails + alpha decay" equivalent composition for ink bleed
// (GS-01). Until now the normalisation formula itself had no
// dedicated test pin; the trail tests covered flow accounting
// (stage4-trail-aux-s6) and geometry (stage3-trail-geometry-s7).
//
// Properties pinned (from the module's own rule b2 contract):
// - trailFadeLayerSum is the geometric sum Σ fade^(i+1)
// - tubeLayerAlpha layers sum to the opacity exactly (rule b2),
//   at any fade / layer count / opacity
// - the fade profile is preserved: alpha(i) / alpha(0) = fade^i,
//   strictly decreasing for 0 < fade < 1
// - out-of-range layers contribute 0; fade = 0 yields 0, never NaN
// - the b1 fallback sums to opacity * S / layers
// - trailDrawCount clamps the fraction to [0, 1] and floors
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'g2ta-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const close = (a, b, tol = 1e-12) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

await build({
  stdin: {
    contents: `
      export { trailFadeLayerSum, tubeLayerAlpha, tubeLayerAlphaB1, trailDrawCount } from './lib/trailAlpha.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { trailFadeLayerSum, tubeLayerAlpha, tubeLayerAlphaB1, trailDrawCount } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// ---- trailFadeLayerSum: geometric sum
check('sum fade=0.5 layers=3 = 0.875', close(trailFadeLayerSum(0.5, 3), 0.875), String(trailFadeLayerSum(0.5, 3)));
check('sum fade=1 layers=6 = 6', close(trailFadeLayerSum(1, 6), 6));
check('sum fade=0 layers=6 = 0', trailFadeLayerSum(0, 6) === 0);
check('sum layers=0 = 0', trailFadeLayerSum(0.7, 0) === 0);
check('sum fade=0.71 layers=6 matches manual series', close(trailFadeLayerSum(0.71, 6), 0.71 + 0.71 ** 2 + 0.71 ** 3 + 0.71 ** 4 + 0.71 ** 5 + 0.71 ** 6));

// ---- tubeLayerAlpha: rule b2, stack total equals opacity exactly
for (const [fade, layers, opacity] of [[0.71, 6, 0.6], [0.5, 16, 1], [0.9, 3, 0.35], [1, 8, 0.8], [0.25, 12, 1]]) {
  let total = 0;
  for (let i = 0; i < layers; i++) total += tubeLayerAlpha(fade, i, layers, opacity);
  check(`b2 total fade=${fade} layers=${layers} opacity=${opacity} sums to opacity`, close(total, opacity, 1e-9), String(total));
}

// ---- fade profile preserved: alpha(i)/alpha(0) = fade^i, decreasing
{
  const fade = 0.6, layers = 8, opacity = 0.9;
  const a0 = tubeLayerAlpha(fade, 0, layers, opacity);
  let okRatio = true, okDecreasing = true;
  for (let i = 1; i < layers; i++) {
    const ai = tubeLayerAlpha(fade, i, layers, opacity);
    if (!close(ai / a0, fade ** i, 1e-9)) okRatio = false;
    if (!(ai < tubeLayerAlpha(fade, i - 1, layers, opacity))) okDecreasing = false;
  }
  check('profile ratio alpha(i)/alpha(0) = fade^i', okRatio);
  check('profile strictly decreasing for 0<fade<1', okDecreasing);
  check('fade=1 gives uniform layers', close(tubeLayerAlpha(1, 3, 8, 0.8), 0.8 / 8, 1e-9));
}

// ---- edges: out-of-range and fade=0
check('layerIndex >= layers contributes 0', tubeLayerAlpha(0.7, 6, 6, 0.6) === 0 && tubeLayerAlpha(0.7, 9, 6, 0.6) === 0);
check('fade=0 yields 0 (no NaN)', tubeLayerAlpha(0, 0, 6, 0.6) === 0 && Number.isFinite(tubeLayerAlpha(0, 3, 6, 0.6)));

// ---- b1 fallback: total = opacity * S / layers
{
  const fade = 0.71, layers = 6, opacity = 0.6;
  let total = 0;
  for (let i = 0; i < layers; i++) total += tubeLayerAlphaB1(fade, i, layers, opacity);
  check('b1 total = opacity * S / layers', close(total, (opacity * trailFadeLayerSum(fade, layers)) / layers, 1e-9), String(total));
  check('b1 layers<=0 yields 0', tubeLayerAlphaB1(fade, 0, 0, opacity) === 0);
}

// ---- trailDrawCount: clamp + floor
check('drawCount fraction 1 = all', trailDrawCount(100, 1) === 100);
check('drawCount fraction 0 = none', trailDrawCount(100, 0) === 0);
check('drawCount floors', trailDrawCount(101, 0.5) === 50);
check('drawCount clamps fraction >1', trailDrawCount(100, 1.7) === 100);
check('drawCount clamps fraction <0', trailDrawCount(100, -0.2) === 0);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
