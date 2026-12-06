// Dedicated tests for MODULE-STACK (unit B3): the module
// stack document, its resolution, and the gating predicate.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const MS = await loadFile('lib/gpgpuModuleStack.ts');

// --- document discipline ---
check('empty is no stack', MS.parseModuleStack('').length === 0 && MS.resolveModuleStack('') === null);
check('garbage is no stack', MS.parseModuleStack('{oops').length === 0 && MS.parseModuleStack('[]').length === 0);
const doc = JSON.stringify({
  modules: [
    { id: 'deform', enabled: true },
    { id: 'source', enabled: false },
    { id: 'deform', enabled: false },
    { id: 'bogus', enabled: true },
    { id: 'crowd' },
  ],
});
const entries = MS.parseModuleStack(doc);
check('unknown and duplicate modules drop, order preserved', entries.length === 3
  && entries[0].id === 'deform' && entries[1].id === 'source' && entries[2].id === 'crowd');
check('enabled defaults to true when absent', entries[2].enabled === true);
check('serialize round-trips', MS.serializeModuleStack(entries) === JSON.stringify({ modules: entries }));
check('empty stack serializes to empty', MS.serializeModuleStack([]) === '');

// --- resolution + gating ---
const resolved = MS.resolveModuleStack(doc);
check('resolution holds the enabled set', resolved !== null && resolved.enabled.has('deform')
  && resolved.enabled.has('crowd') && !resolved.enabled.has('source'));
check('no stack leaves every stage on', MS.MODULE_STACK_IDS.every((id) => MS.moduleStageEnabled(null, id)));
check('a listed enabled stage is on', MS.moduleStageEnabled(resolved, 'deform') === true);
check('a listed disabled stage is off', MS.moduleStageEnabled(resolved, 'source') === false);
check('an unlisted stage is off while a stack stands', MS.moduleStageEnabled(resolved, 'distribution') === false
  && MS.moduleStageEnabled(resolved, 'transform') === false && MS.moduleStageEnabled(resolved, 'emitter-list') === false);
const full = MS.resolveModuleStack(JSON.stringify({
  modules: MS.MODULE_STACK_IDS.map((id) => ({ id, enabled: true })),
}));
check('a full stack leaves every stage on', MS.MODULE_STACK_IDS.every((id) => MS.moduleStageEnabled(full, id)));

console.log(`\nmodule-stack: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
