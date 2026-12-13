// A10 dedicated test — brush-accum family catalog registration.
// The family (6 keys) must be present in types/defaults (pre-existing)
// and, after A10, in the descriptions / AI catalog for all 6 keys and
// in the parameter catalog / JA labels for the 3 numeric keys, with
// ranges matching the panel sliders.
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.a10-entry.ts');
const BUNDLE = join(here, '.a10-bundle.mjs');
writeFileSync(ENTRY, [
  `export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib', 'appStateConfigDefaults.ts'))};`,
  `export { getParameterDescription } from ${JSON.stringify(join(root, 'lib', 'parameterDescriptions.ts'))};`,
  `export { AI_SPEC_BY_KEY } from ${JSON.stringify(join(root, 'lib', 'aiControlCatalog.ts'))};`,
  `export { PARAMETER_CATALOG } from ${JSON.stringify(join(root, 'lib', 'parameterCatalog.ts'))};`,
  `export { PARAMETER_LABELS_JA } from ${JSON.stringify(join(root, 'lib', 'parameterLabelsJa.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}

const ALL_KEYS = [
  'layer1BrushAccumEnabled',
  'layer1BrushAccumDecay',
  'layer1BrushAccumStrength',
  'layer1BrushAccumBlend',
  'layer1BrushAccumProfile',
  'layer1BrushAccumFieldFollow',
];
const NUM_RANGES = {
  layer1BrushAccumDecay: { min: 0, max: 0.99, step: 0.01, def: 0.92 },
  layer1BrushAccumStrength: { min: 0, max: 2, step: 0.05, def: 1 },
  layer1BrushAccumFieldFollow: { min: 0, max: 1, step: 0.01, def: 0 },
};

for (const k of ALL_KEYS) {
  ok(`defaults present: ${k}`, k in M.DEFAULT_CONFIG, `=${M.DEFAULT_CONFIG[k]}`);
  ok(`description registered: ${k}`, !!M.getParameterDescription(k));
  ok(`AI catalog registered: ${k}`, !!M.AI_SPEC_BY_KEY.get(k));
}
ok('AI kind: Enabled is boolean', M.AI_SPEC_BY_KEY.get('layer1BrushAccumEnabled')?.kind === 'boolean');
ok('AI kind: Blend is enum with the type values',
  M.AI_SPEC_BY_KEY.get('layer1BrushAccumBlend')?.kind === 'enum'
  && JSON.stringify(M.AI_SPEC_BY_KEY.get('layer1BrushAccumBlend')?.values) === JSON.stringify(['max', 'add', 'screen']));
ok('AI kind: Profile is enum with the type values',
  M.AI_SPEC_BY_KEY.get('layer1BrushAccumProfile')?.kind === 'enum'
  && JSON.stringify(M.AI_SPEC_BY_KEY.get('layer1BrushAccumProfile')?.values) === JSON.stringify(['flat', 'round', 'sharp']));
for (const k of Object.keys(NUM_RANGES)) {
  ok(`AI kind: ${k} is number`, M.AI_SPEC_BY_KEY.get(k)?.kind === 'number');
}
for (const [k, r] of Object.entries(NUM_RANGES)) {
  const e = M.PARAMETER_CATALOG.find((c) => c.key === k);
  ok(`parameter catalog range matches panel: ${k}`,
    // FIX-R2-G3-CATALOG: the tab pin follows the real placement —
    // the sliders live in the Global Display PostFx panel, whose
    // catalog tab is 'global' (was pinned to 'layer1').
    !!e && e.min === r.min && e.max === r.max && e.step === r.step && e.tab === 'global',
    e ? `min=${e.min} max=${e.max} step=${e.step} tab=${e.tab}` : 'missing');
  ok(`JA label registered: ${k}`, !!M.PARAMETER_LABELS_JA[k]);
  ok(`default inside range: ${k}`, M.DEFAULT_CONFIG[k] >= r.min && M.DEFAULT_CONFIG[k] <= r.max);
}
// Enum / bool keys must NOT be in the numeric catalog (product convention).
ok('bool/enum keys stay out of the numeric catalog',
  !M.PARAMETER_CATALOG.some((c) => ['layer1BrushAccumEnabled', 'layer1BrushAccumBlend', 'layer1BrushAccumProfile'].includes(c.key)));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
