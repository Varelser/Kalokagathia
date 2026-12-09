// FIX-S4-DEFORDER — S4 finding #9 (all three items fully
// verified against the code), lib/gpgpuAttrDefs.ts:
//  (1) orderAttrDefinitions excluded self-references from the
//      dependency extraction (n !== def.name), so a definition
//      that references itself was never reported as a cycle;
//      and evaluateAttrDefinitions seeded `values` from the
//      base vars for every definition but never seeded `vars`
//      the same way (the two were asymmetric);
//  (2) duplicate names: parseAttrDefinitions keeps the first,
//      but orderAttrDefinitions' byName / deps maps are
//      last-wins while the visit keeps the first — so the
//      FIRST definition was ordered using the SECOND
//      definition's dependencies;
//  (3) 'unknown-reference' existed in the problem-reason union
//      (and in this module's own documentation) but no code
//      ever emitted it: every unresolvable identifier was
//      reported as 'expression-invalid'.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-deforder-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { orderAttrDefinitions, evaluateAttrDefinitions } from './lib/gpgpuAttrDefs.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const def = (name, expression, stage = 0) => ({ name, expression, stage });
const names = (ordered) => ordered.map((d) => d.name);
const reasons = (problems) => problems.map((p) => `${p.name}:${p.reason}`);

// ---- regressions ---------------------------------------------------------
{
  const { ordered, problems } = M.orderAttrDefinitions([def('a', ''), def('b', 'a * 2')]);
  check('regression: dependency orders first', JSON.stringify(names(ordered)) === '["a","b"]'
    && problems.length === 0, `got ${JSON.stringify(names(ordered))} ${JSON.stringify(reasons(problems))}`);
  const ev = M.evaluateAttrDefinitions([def('a', ''), def('b', 'a * 2 + 1')], { a: 0.25 });
  check('regression: chained evaluation computes from base + computed', ev.values.b === 1.5 && ev.problems.length === 0,
    `got ${JSON.stringify(ev.values)} ${JSON.stringify(reasons(ev.problems))}`);
  const mutual = M.orderAttrDefinitions([def('a', 'b + 1'), def('b', 'a + 1')]);
  check('regression: a mutual cycle is still reported as a cycle',
    mutual.problems.some((p) => p.reason === 'cycle') && mutual.ordered.length === 0,
    `got ${JSON.stringify(reasons(mutual.problems))} ordered=${JSON.stringify(names(mutual.ordered))}`);
  const conflict = M.orderAttrDefinitions([def('a', 'b + 1', 0), def('b', '', 1)]);
  check('regression: a later-stage reference is still a stage-conflict',
    conflict.problems.some((p) => p.name === 'a' && p.reason === 'stage-conflict'),
    `got ${JSON.stringify(reasons(conflict.problems))}`);
  const nf = M.evaluateAttrDefinitions([def('a', '1 / 0')], {});
  check('regression: a non-finite result is still reported and keeps the base value',
    nf.values.a === 0 && nf.problems.some((p) => p.reason === 'non-finite'),
    `got ${JSON.stringify(nf.values)} ${JSON.stringify(reasons(nf.problems))}`);
}

// ---- (1) self-reference is a cycle ----------------------------------------
{
  const self = M.orderAttrDefinitions([def('a', 'a + 1')]);
  check('#9-1: a self-referencing definition is reported as a cycle',
    self.problems.some((p) => p.name === 'a' && p.reason === 'cycle') && self.ordered.length === 0,
    `got problems=${JSON.stringify(reasons(self.problems))} ordered=${JSON.stringify(names(self.ordered))}`);
  const ev = M.evaluateAttrDefinitions([def('a', 'a + 1')], {});
  check('#9-1: evaluation of a self-reference reports the cycle and keeps the base value',
    ev.values.a === 0 && ev.problems.some((p) => p.reason === 'cycle'),
    `got ${JSON.stringify(ev.values)} ${JSON.stringify(reasons(ev.problems))}`);
  const dependent = M.orderAttrDefinitions([def('a', 'a + 1'), def('b', 'a * 2')]);
  check('#9-1: a definition depending on a self-cyclic one is not ordered either',
    dependent.ordered.length === 0, `got ordered=${JSON.stringify(names(dependent.ordered))}`);
}

// ---- (2) duplicate names: the first definition wins, with its own deps ----
{
  const dup = M.orderAttrDefinitions([
    def('a', 'c + 1'), // first 'a' depends on c
    def('a', ''),      // duplicate 'a' (parseAttrDefinitions would drop it)
    def('c', ''),
  ]);
  check('#9-2: the first duplicate is ordered by its OWN dependencies (c before a)',
    JSON.stringify(names(dup.ordered)) === '["c","a"]',
    `got ordered=${JSON.stringify(names(dup.ordered))}`);
  const ev = M.evaluateAttrDefinitions(
    [def('a', 'c + 1'), def('a', ''), def('c', 'x * 2')],
    { x: 0.25 },
  );
  check('#9-2: evaluation follows the first definition and its own deps (c = 0.5 computed first, a = 1.5)',
    ev.values.a === 1.5 && ev.values.c === 0.5,
    `got ${JSON.stringify(ev.values)} ${JSON.stringify(reasons(ev.problems))}`);
}

// ---- (3) unknown references are reported as unknown-reference -------------
{
  const unknownVar = M.orderAttrDefinitions([def('a', 'nope + 1')]);
  check('#9-3: an unresolvable variable is an unknown-reference, not expression-invalid',
    unknownVar.problems.some((p) => p.name === 'a' && p.reason === 'unknown-reference'),
    `got ${JSON.stringify(reasons(unknownVar.problems))}`);
  const unknownFn = M.orderAttrDefinitions([def('a', 'nosuchfn(1)')]);
  check('#9-3: an unresolvable function is an unknown-reference',
    unknownFn.problems.some((p) => p.name === 'a' && p.reason === 'unknown-reference'),
    `got ${JSON.stringify(reasons(unknownFn.problems))}`);
  const syntax = M.orderAttrDefinitions([def('a', '1 +')]);
  check('#9-3: a plain syntax error stays expression-invalid',
    syntax.problems.some((p) => p.name === 'a' && p.reason === 'expression-invalid')
      && !syntax.problems.some((p) => p.reason === 'unknown-reference'),
    `got ${JSON.stringify(reasons(syntax.problems))}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
