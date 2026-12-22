// FIX-R2-E02-CATALOG dedicated test — postCompositeSource must be an
// enum catalog entry, not a number.
//
// Defect (found live in the current tree, 2026-12-12): the string key
// postCompositeSource sat in NUMS, so AI_PARAM_SPECS published it as
// kind 'number' with the fallback range { min: 0, max: 1, step: 0.01 }.
// validateAiPatch therefore rejected every legitimate string value
// ('text-raster:layer3' etc.) and accepted numbers. The key-registry
// catalog-drift test cannot see this: the registry type of the key is
// the named type 'string', which that test treats as unknown and
// skips. This test pins the fixed shape directly.
//
// Assertions (from the landing material memo, claim draft 1-5):
//   (1) postCompositeSource resolves to kind 'enum'.
//   (2) its values are exactly the 7 UI options, in UI order, and the
//       key appears exactly once in AI_PARAM_SPECS.
//   (3) the spec carries no min/max/step.
//   (4) general-form guards (no string keys in NUMS / no duplicate
//       keys across NUMS/BOOLS/ENUMS) are RATCHETED, not hard-failed:
//       the current catalog carries pre-existing debt of the same
//       shape (see INTEGRATION record E02_CATALOG), so the counts
//       below are frozen baselines that must never grow. Reducing
//       them is a dedicated fix; lowering a baseline is allowed only
//       together with that fix.
//   (5) validateAiPatch accepts 'text-raster:layer3' (with a config
//       whose current value differs from it) and rejects a number.
//
// Run: node scripts/ai-control-catalog.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ai-control-catalog-bundle-${process.pid}.mjs`);

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { KEY_REGISTRY } from './lib/keyRegistry/index.ts';
      export { AI_PARAM_SPECS, AI_SPEC_BY_KEY, validateAiPatch } from './lib/aiControlCatalog.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const UI_VALUES = ['text-raster', 'text-raster:layer3', 'path-raster', 'edge-output', 'noise-field', 'reaction-field', 'reaction-field:layer3'];

// (1) kind is 'enum'
const spec = M.AI_SPEC_BY_KEY.get('postCompositeSource');
check('(1) postCompositeSource kind is enum', spec?.kind === 'enum', `kind=${spec?.kind}`);

// (2) values are the 7 UI options in order; exactly one spec for the key
check('(2) values equal the 7 UI options in order',
  JSON.stringify(spec?.values) === JSON.stringify(UI_VALUES),
  `values=${JSON.stringify(spec?.values)}`);
const occurrences = M.AI_PARAM_SPECS.filter((s) => s.key === 'postCompositeSource');
check('(2) postCompositeSource appears exactly once in AI_PARAM_SPECS',
  occurrences.length === 1, `count=${occurrences.length}`);

// (3) no numeric range on the spec
check('(3) spec has no min/max/step',
  spec !== undefined && spec.min === undefined && spec.max === undefined && spec.step === undefined,
  `min=${spec?.min} max=${spec?.max} step=${spec?.step}`);

// (4) ratcheted general-form guards. Baselines measured on the landed
// tree at this unit's landing (2026-12-13); see E02_CATALOG
// integration record for the full debt list.
const DUPLICATE_KEY_BASELINE = ["gpgpuAttractor2SpaceMode", "gpgpuAttractor3SpaceMode", "gpgpuAttractor4SpaceMode", "gpgpuAttractorSpaceMode", "gpgpuGeomSpecies2Mode", "gpgpuGeomSpecies3Mode", "gpgpuGeomSpecies4Mode", "gpgpuNoiseMapKind", "gpgpuOrientMode"]; // sorted array of keys appearing more than once
const counts = new Map();
for (const s of M.AI_PARAM_SPECS) counts.set(s.key, (counts.get(s.key) ?? 0) + 1);
const dupKeys = [...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k).sort();
const newDups = dupKeys.filter((k) => !DUPLICATE_KEY_BASELINE.includes(k));
check(`(4a) no new duplicate keys across catalog sections (baseline ${DUPLICATE_KEY_BASELINE.length}, now ${dupKeys.length})`,
  newDups.length === 0, `new duplicates: ${newDups.join(', ')}`);

const byKey = new Map(M.KEY_REGISTRY.map((e) => [e.key, e]));
const stringTyped = (t) => t === 'string' || t === 'string[]';
const contaminated = M.AI_PARAM_SPECS
  .filter((s) => s.kind === 'number' && stringTyped(byKey.get(s.key)?.type))
  .map((s) => s.key);
const CONTAMINATION_BASELINE = 59; // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 59 -> 60 (commander re-disposition 2026-12-21: AiParamKind has no 'string' kind, so a string key without discrete values can only be catalogued as a number spec; the +1 is fully attributed to the bundle's new string key gpgpuPyroShapes, absorbed in the same form as the 59 pre-existing cases) // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-23): 60 -> 61 (commander disposition 2026-12-23: same form as the bundle precedent; the +1 is fully attributed to U3-5's new string key gpgpuShapeCollisionData, absorbed as a number spec in the same form as the pre-existing cases) // re-pinned by (4b) fix (2026-12-23): 61 -> 59 (commander re-disposition 2026-12-23, 案A: the earlier same-day re-pin is superseded — AiParamKind gained a 'string' kind and both gpgpuShapeCollisionData and gpgpuPyroShapes were re-typed from range-less number specs to 'string' specs in a new STRINGS section, so they no longer count as string-typed keys catalogued as numbers; the baseline is lowered together with the fix itself, per this test's ratchet rule, and returns to the pre-bundle 59)
check(`(4b) string-typed keys catalogued as numbers do not grow (baseline ${CONTAMINATION_BASELINE}, now ${contaminated.length})`,
  contaminated.length <= CONTAMINATION_BASELINE, `count is ${contaminated.length}`);
check('(4b) postCompositeSource is not among the string-contaminated number specs',
  !contaminated.includes('postCompositeSource'));

// (5) validateAiPatch behavior. The config's current value must
// differ from the value under test: validateAiPatch skips a patch
// whose value equals the current value.
const cfg = { postCompositeSource: 'text-raster' };
const accepted = M.validateAiPatch({ postCompositeSource: 'text-raster:layer3' }, cfg);
check('(5) validateAiPatch accepts text-raster:layer3',
  accepted.applied.some((c) => c.key === 'postCompositeSource' && c.to === 'text-raster:layer3') && accepted.rejected.length === 0,
  JSON.stringify(accepted));
const rejectedNum = M.validateAiPatch({ postCompositeSource: 0.5 }, cfg);
check('(5) validateAiPatch rejects a numeric value',
  rejectedNum.applied.length === 0 && rejectedNum.rejected.some((r) => r.startsWith('postCompositeSource:')),
  JSON.stringify(rejectedNum));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
