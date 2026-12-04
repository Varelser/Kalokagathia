// FIX-S4-ATTRDEF — definition names get the slot
// side's discipline.
//
// The verified finding: definition names were capped
// at 64 while slot names are sliced to 24; definitions
// had no reserved-name gate (the slot side rejects
// them), so a definition named like an engine variable
// overwrote the evaluation environment; and definition
// matching was case-sensitive while the expression
// tokenizer lowercases identifiers, silently dropping
// dependency edges for mixed-case names.
//
// Pinned here:
//  (a) sanitize lowercases, caps at 24, and drops
//      reserved names;
//  (b) parse drops duplicates created by lowercasing;
//  (c) evaluate never lets a directly-constructed
//      reserved definition overwrite the environment —
//      it is reported as 'reserved-name' and excluded,
//      and dependents read the base variable;
//  (d) ordinary staged evaluation is unchanged.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-attrdef-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { sanitizeAttrDefinition, parseAttrDefinitions, orderAttrDefinitions, evaluateAttrDefinitions, ATTR_DEFINITION_NAME_MAX } from './lib/gpgpuAttrDefs.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { sanitizeAttrDefinition, parseAttrDefinitions, orderAttrDefinitions, evaluateAttrDefinitions, ATTR_DEFINITION_NAME_MAX } = lib;

/* (a) sanitize */
check('(a0) the cap now matches the slot namespace', ATTR_DEFINITION_NAME_MAX === 24);
check('(a1) names are lowercased and trimmed',
  sanitizeAttrDefinition({ name: '  MyAttr ', expression: '', stage: 0 })?.name === 'myattr');
check('(a2) names are capped at 24',
  sanitizeAttrDefinition({ name: 'a'.repeat(30), expression: '', stage: 0 })?.name === 'a'.repeat(24));
for (const reserved of ['sin', 'x', 't', 'clamp', 'PI', 'lerp']) {
  check(`(a3) reserved name '${reserved}' drops the entry`,
    sanitizeAttrDefinition({ name: reserved, expression: '1', stage: 0 }) === null);
}
check("(a3b) bake-environment names stay valid definitions ('p' is an ordinary name here)",
  sanitizeAttrDefinition({ name: 'p', expression: '1', stage: 0 })?.name === 'p'
    && sanitizeAttrDefinition({ name: 'age', expression: '1', stage: 0 })?.name === 'age');
check('(a4) ordinary names survive', sanitizeAttrDefinition({ name: 'roughness2', expression: 'x', stage: 1 })?.name === 'roughness2');

/* (b) parse duplicates after lowercasing */
{
  const defs = parseAttrDefinitions(JSON.stringify([
    { name: 'Foo', expression: '1', stage: 0 },
    { name: 'foo', expression: '2', stage: 0 },
    { name: 'sin', expression: '3', stage: 0 },
  ]));
  check('(b) parse keeps the first of a case-folded duplicate and drops reserved',
    defs.length === 1 && defs[0].name === 'foo' && defs[0].expression === '1', JSON.stringify(defs));
}

/* (c) evaluate: reserved def cannot overwrite the environment */
{
  const defs = [
    { name: 'x', expression: '99', stage: 0 },
    { name: 'ok', expression: 'x + 1', stage: 0 },
  ];
  const { values, problems } = evaluateAttrDefinitions(defs, { x: 3, t: 0 });
  check('(c1) the reserved definition is reported',
    problems.some((p) => p.name === 'x' && p.reason === 'reserved-name'), JSON.stringify(problems));
  check('(c2) the environment variable is not overwritten',
    values.ok === 4 && values.x === 3, JSON.stringify(values));
  const { ordered } = orderAttrDefinitions(defs);
  check('(c3) the reserved definition is excluded from the order',
    ordered.every((d) => d.name !== 'x'), JSON.stringify(ordered.map((d) => d.name)));
}

/* (d) ordinary evaluation unchanged */
{
  const defs = [
    { name: 'b', expression: 'a + 1', stage: 0 },
    { name: 'a', expression: 'x * 2', stage: 0 },
  ];
  const { values, problems } = evaluateAttrDefinitions(defs, { x: 5, t: 0 });
  check('(d) staged evaluation with dependencies is unchanged',
    values.a === 10 && values.b === 11 && problems.length === 0, JSON.stringify({ values, problems }));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
