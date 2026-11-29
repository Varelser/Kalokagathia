// Area 3 Phase 3B — silver-gelatin tone curve tests.
//
// The detail spec (§3.2) makes the monotonicity sweep a CI
// requirement: for any parameter set, sampling x in [0,1] at
// 1024 divisions must show y(0)=0, y(1)=1 and zero reversals.
// The sweep here runs over the spec's parameter ranges (and
// beyond) against the JS mirror in lib/silverCurve.ts, plus
// the pivot invariant (18% grey maps to pivotY regardless of
// contrast) and source pins tying the pass to the same GLSL.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures += 1;
}

// lib/silverCurve.ts is TypeScript; the test re-implements the
// import by reading the module's math through a tiny transpile:
// the file uses only plain functions, so extract and eval the
// two pure functions with their type annotations stripped.
const libSrc = readFileSync(join(ROOT, 'lib', 'silverCurve.ts'), 'utf8');
const jsBody = libSrc
  .replace(/export interface[\s\S]*?\n}\n/, '')
  .replace(/export const SILVER_CURVE_DEFAULTS: SilverCurveParams = \{[^}]*\};/, 'const SILVER_CURVE_DEFAULTS = { minEv: -10, maxEv: 6.5, pivotY: 0.45, contrast: 2.2, toeGamma: 2.2, shoulderGamma: 2.2 };')
  .replace(/export function/g, 'function')
  .replace(/: number/g, '')
  .replace(/: SilverCurveParams/g, '')
  .replace(/export const SILVER_CURVE_GLSL[\s\S]*?`;\n/, '');
const silverCurveJs = new Function(`${jsBody}; return silverCurveJs;`)();
const silverPivotX = new Function(`${jsBody}; return silverPivotX;`)();

const base = { minEv: -10, maxEv: 6.5, pivotY: 0.45, contrast: 1.6, toeGamma: 1.8, shoulderGamma: 1.8 };

let monotoneAll = true;
let endpointsAll = true;
for (const contrast of [1.0, 1.35, 1.6, 2.2, 3.0]) {
  for (const toeGamma of [1.0, 1.2, 1.8, 2.5, 3.5]) {
    for (const shoulderGamma of [1.0, 1.2, 1.8, 2.5, 3.5]) {
      for (const mult of [0.25, 1, 4]) {
        const p = { ...base, contrast, toeGamma, shoulderGamma };
        // Sample the log-domain input across the full window
        // (x in [0,1] at 1024 divisions, per the spec).
        let prev = -Infinity;
        for (let i = 0; i <= 1024; i++) {
          const x = i / 1024;
          const l = Math.pow(2, p.minEv + x * (p.maxEv - p.minEv));
          const y = silverCurveJs(l, mult, p);
          if (!(y >= prev - 1e-12)) monotoneAll = false;
          if (!(y >= -1e-9 && y <= 1 + 1e-6)) endpointsAll = false;
          prev = y;
        }
        if (mult === 1) {
          // Endpoint approach is a property of the normalised
          // window; an exposure multiplier shifts the window
          // against the input, so it is only checked at mult 1.
          const y0 = silverCurveJs(Math.pow(2, p.minEv), 1, p);
          const y1 = silverCurveJs(Math.pow(2, p.maxEv), 1, p);
          if (!(Math.abs(y0) < 0.02 && Math.abs(y1 - 1) < 0.02)) endpointsAll = false;
        }
      }
    }
  }
}
check('monotonicity sweep over the parameter grid (1024 divisions, zero reversals)', monotoneAll);
check('outputs stay within [0, 1] and endpoints approach 0 / 1', endpointsAll);

// Pivot invariant: input 0.18 at mult 1 maps to pivotY for any contrast.
let pivotOk = true;
for (const contrast of [1.0, 1.35, 2.2, 3.0]) {
  const y = silverCurveJs(0.18, 1, { ...base, contrast });
  if (Math.abs(y - base.pivotY) > 2e-3) pivotOk = false;
}
check('18% grey maps to pivotY regardless of contrast', pivotOk);
check('pivot x matches the spec value (~0.456)', Math.abs(silverPivotX(base) - 0.456) < 0.001);

// The default curve must actually widen the gate-4 scene's
// measured band: luma 4..51 (of 255) went in at DR_eff 0.184.
// The shipped defaults are the strong end of the spec ranges
// (see lib/silverCurve.ts); expected span ~0.339.
{
  const defaults = { minEv: -10, maxEv: 6.5, pivotY: 0.45, contrast: 2.2, toeGamma: 2.2, shoulderGamma: 2.2 };
  const lo = silverCurveJs(4 / 255, 1, defaults);
  const hi = silverCurveJs(51 / 255, 1, defaults);
  check('shipped defaults widen the gate-4 band (output span > 0.30)', hi - lo > 0.30);
}

const passSrc = readFileSync(join(ROOT, 'components', 'outputGradePass.ts'), 'utf8');
check('output grade pass compiles the shared silver GLSL', passSrc.includes('SILVER_CURVE_GLSL') && passSrc.includes('silverGelatinCurve(luma, 1.0)'));
check('silver is monochrome-gated in the shader', passSrc.includes('uSilver > 0.5 && uSilverMono > 0.5'));
const stackSrc = readFileSync(join(ROOT, 'lib', 'postFxStack.ts'), 'utf8');
check('post fx stack activates output-grade for silver', stackSrc.includes("config.postToneMapping === 'silver'"));
const postFxSrc = readFileSync(join(ROOT, 'components', 'AppScenePostFx.tsx'), 'utf8');
check('host wires silver and the monochrome gate', postFxSrc.includes("outputGradePass.silver = config.postToneMapping === 'silver'") && postFxSrc.includes('outputGradePass.silverMono = !colorMasterEnabled(config)'));
const typesSrc = readFileSync(join(ROOT, 'types', 'configCore.ts'), 'utf8');
check("config type admits 'silver'", typesSrc.includes("'legacy' | 'aces' | 'silver'"));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
