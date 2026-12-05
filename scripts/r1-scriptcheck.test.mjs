// FIX-R1-S2-SCRIPTCHECK dedicated test — script-bake
// static check + output validation hardening
// (REVIEW S2 #14, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-scriptcheck-entry.ts');
const BUNDLE = join(here, '.r1-scriptcheck-bundle.mjs');
writeFileSync(ENTRY, [
  `export { staticCheckScript, validateScriptOutputs, scriptFieldOverridesFromOutputs, SCRIPT_OUTPUT_MAX_ELEMENTS_DEFAULT } from ${JSON.stringify(join(root, 'lib', 'gpgpuScriptBake.ts'))};`,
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
const rejected = (src) => M.staticCheckScript(src).ok === false;
const accepted = (src) => M.staticCheckScript(src).ok === true;

// ── import scan ───────────────────────────────────────
ok('import: single allowed module passes', accepted('import math\n'));
ok('import: comma list of allowed modules passes', accepted('import math, statistics\n'));
ok('import: aliased list passes', accepted('import numpy as np, math as m\n'));
ok('import: second module in the list is checked (os)', rejected('import math, os\n'));
ok('import: second module in the list is checked (ctypes)', rejected('import math, ctypes\n'));
ok('import: semicolon-separated second import is checked', rejected('import math; import ctypes\n'));
ok('import: indented import is checked', rejected('if True:\n    import ctypes\n'));
ok('import: from-import allowed passes', accepted('from math import sin, cos\n'));
ok('import: from-import disallowed is checked', rejected('from os import path\n'));
ok('import: later-line from-import is checked', rejected('import math\nfrom ctypes import c_float\n'));
ok('import: dotted submodule of allowed top passes', accepted('import numpy.random\n'));

// ── output validation ─────────────────────────────────
ok('outputs: empty record passes', M.validateScriptOutputs({}, {}).ok === true);
ok('outputs: small record without count passes', M.validateScriptOutputs({ a: new Float32Array(100) }, {}).ok === true);
ok('outputs: array shape is refused (empty)', M.validateScriptOutputs([], {}).ok === false);
ok('outputs: array shape is refused (of arrays)', M.validateScriptOutputs([new Float32Array(3)], {}).ok === false);
{
  const big = { a: new Float32Array(M.SCRIPT_OUTPUT_MAX_ELEMENTS_DEFAULT + 1) };
  const v = M.validateScriptOutputs(big, {});
  ok('outputs: default cap fires without count', v.ok === false && v.error.includes('上限'), v.ok ? '' : v.error.slice(0, 40));
}
ok('outputs: per-particle cap still fires with count', M.validateScriptOutputs({ a: new Float32Array(641) }, { count: 10 }).ok === false);
ok('outputs: per-particle cap boundary passes', M.validateScriptOutputs({ a: new Float32Array(640) }, { count: 10 }).ok === true);
ok('outputs: NaN still refused', M.validateScriptOutputs({ a: new Float32Array([0, NaN]) }, {}).ok === false);
{
  // The field-override consumer validates with {}: an
  // oversized non-field lane is now refused by the cap
  // before any field processing.
  const v = M.scriptFieldOverridesFromOutputs({ bogus: new Float32Array(M.SCRIPT_OUTPUT_MAX_ELEMENTS_DEFAULT + 1) });
  ok('outputs: field consumer inherits the default cap', v.ok === false && v.error.includes('上限'), v.ok ? '' : v.error.slice(0, 40));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
