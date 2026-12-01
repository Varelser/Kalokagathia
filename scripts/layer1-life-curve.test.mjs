// Layer-1 test: lifetime curve editor unit — the 5-point
// age curve re-read into the common free form evaluates
// identically (the compatibility claim); the effective
// curve resolution follows the free-mode switch; the
// window protocol builds the slice from exactly the age
// keys and picks patches down to the ten writable
// free-curve keys with normalised assets.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'life-curve-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.life-curve-entry.ts'), `
export { evaluateAgeCurve } from '${ROOT}/lib/ageCurve';
export { evaluateFreeCurve, normalizeFreeCurvePoints } from '${ROOT}/lib/freeCurve';
export {
  ageCurveToFreeCurvePoints, effectiveAgeCurveFreePoints, AGE_CURVE_TARGETS,
} from '${ROOT}/lib/gpgpuAgeFreeCurves';
export {
  buildAgeCurveWindowSlice, pickAgeCurveWindowPatch, AGE_CURVE_WINDOW_MODE_VALUE,
} from '${ROOT}/lib/ageCurveWindow';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.life-curve-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};

// ── Conversion: evaluation identical ───────────────────
{
  const cases = [
    [1, 1, 1, 1, 1],
    [0, 0.5, 1, 0.25, 2],
    [2, 0, 3.5, 0.75, 0],
    [0.1, 0.2, 0.3, 0.4, 0.5],
  ];
  let worst = 0;
  for (const p of cases) {
    const free = M.normalizeFreeCurvePoints(M.ageCurveToFreeCurvePoints(p));
    for (let i = 0; i <= 100; i++) {
      const t = i / 100;
      worst = Math.max(worst, Math.abs(M.evaluateAgeCurve(p, t) - M.evaluateFreeCurve(free, t)));
    }
  }
  ok(worst < 1e-9, `the re-read curve evaluates identically to the 5-point curve (worst diff ${worst})`);
  const flat = M.ageCurveToFreeCurvePoints([0, 0.5, 1, 0.25, 2]);
  ok(flat.join(',') === '0,0,0.25,0.5,0.5,1,0.75,0.25,1,2', 'the conversion places the five values at their fixed positions');
}

// ── Effective resolution ───────────────────────────────
{
  const d = M.APP_STATE_DEFAULT_GPGPU;
  const eff = M.effectiveAgeCurveFreePoints(d, 'size');
  ok(eff.length === 5 && eff.every((p, i) => Math.abs(p.t - i / 4) < 1e-12),
    'with free mode off, the effective curve is the 5-point curve in the common form');
  const on = { ...d, gpgpuAgeCurveSizeFreeEnabled: true, gpgpuAgeCurveSizeFreePoints: [0, 0, 1, 2] };
  const effOn = M.effectiveAgeCurveFreePoints(on, 'size');
  ok(effOn.length === 2 && effOn[1].v === 2, 'with free mode on, the effective curve is the free asset');
  ok(M.AGE_CURVE_TARGETS.length === 5, 'there are five age targets');
}

// ── Window protocol ────────────────────────────────────
{
  const d = M.APP_STATE_DEFAULT_GPGPU;
  const slice = M.buildAgeCurveWindowSlice(d);
  ok(slice.size.freeEnabled === d.gpgpuAgeCurveSizeFreeEnabled
    && Array.isArray(slice.rotation.freePoints)
    && slice.opacity.points5.length === 5,
    'the slice carries every target with its free keys and its 5-point context');
  ok(M.AGE_CURVE_WINDOW_MODE_VALUE === 'age-curves', 'the window mode value is fixed');
  const patch = M.pickAgeCurveWindowPatch({
    size: { freeEnabled: true, freePoints: [0, 0, 0.5, 3, 1, 1], points5: [9, 9, 9, 9, 9] },
    bogus: { freeEnabled: true },
    opacity: { freePoints: 'not-an-array' },
  });
  ok(patch.size?.freeEnabled === true && Array.isArray(patch.size?.freePoints) && !('points5' in (patch.size ?? {})),
    'the patch picker keeps the writable fields and drops the 5-point write attempt');
  ok(!('bogus' in patch) && !('opacity' in patch), 'unknown targets and malformed entries are dropped');
  const roundTrip = M.pickAgeCurveWindowPatch({ force: { freePoints: [0, 2, 1, 0] } });
  ok(roundTrip.force?.freePoints?.join(',') === '0,2,1,0', 'a well-formed asset passes the picker unchanged');
}

// ── Wiring pins ────────────────────────────────────────
{
  const gate = readFileSync(join(ROOT, 'components', 'AppModeGate.tsx'), 'utf8');
  ok(gate.includes('AGE_CURVE_WINDOW_MODE_VALUE') && gate.includes('<AgeCurveWindow />'), 'the app mode gate routes the window');
  const maps = readFileSync(join(ROOT, 'components', 'controlPanelGlobalDisplayGpgpuForcesMaps.tsx'), 'utf8');
  ok(maps.includes('AgeCurveWindowHost') && maps.includes('AgeCurveSparkline'), 'the panel hosts the window entry and the summaries');
  ok(!maps.includes('<FreeCurveEditor'), 'the inline editor no longer stands in the panel');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
