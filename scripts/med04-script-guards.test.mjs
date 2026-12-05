// med04-script-guards.test.mjs — MED-04 (review S2 #14 + #17)
// dedicated test: import-scan completeness, the count-less
// output ceiling, and the window message guard's payloads.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med04-'));
async function load(rel) {
  const entry = join(outDir, rel.replaceAll('/', '_') + '.mjs');
  writeFileSync(join(outDir, 'entry.ts'), `export * from ${JSON.stringify(join(root, rel))};`);
  await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: entry, logLevel: 'silent' });
  return import(pathToFileURL(entry).href);
}
const S = await load('lib/gpgpuScriptBake.ts');
const W = await load('lib/scriptBakeWindow.ts');

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name}`); }
}

// ---- #14a import scan ------------------------------------------------
const sc = (src) => S.staticCheckScript(src);
check('a plain allowed import passes', sc('import numpy as np\n').ok === true);
check('a from-import of an allowed module passes', sc('from math import sqrt\n').ok === true);
check('a comma list: the second module is checked (ctypes refused)',
  sc('import math, ctypes\n').ok === false && sc('import math, ctypes\n').error.includes('ctypes'));
check('a comma list: os after an allowed module is refused',
  sc('import math, os\n').ok === false);
check('a semicolon-joined import is checked',
  sc('x = 1; import ctypes\n').ok === false && sc('x = 1; import ctypes\n').error.includes('ctypes'));
check('a from-import of a refused module is refused',
  sc('from ctypes import c_int\n').ok === false);
check('a relative import is refused',
  sc('from . import helpers\n').ok === false);
check('a dotted allowed import passes', sc('import numpy.random\n').ok === true);
check('a multi-line import block: every line checked',
  sc('import math\nimport numpy\nimport ctypes\n').ok === false);
check('a aliased allowed list passes', sc('import math as m, numpy as np\n').ok === true);

// ---- #14b output ceiling ---------------------------------------------
const big = { emitters: new Float32Array(S.SCRIPT_OUTPUT_MAX_TOTAL_ELEMENTS + 1).fill(65) };
check('b count-less validation refuses an over-ceiling total',
  S.validateScriptOutputs(big, {}).ok === false
  && S.validateScriptOutputs(big, {}).error.includes('総要素数'));
check('b count-less validation accepts a modest total',
  S.validateScriptOutputs({ a: new Float32Array(100).fill(1) }, {}).ok === true);
check('b the counted path still uses the per-particle cap',
  S.validateScriptOutputs({ a: new Float32Array(8 * 64 + 1).fill(1) }, { count: 8 }).ok === false
  && S.validateScriptOutputs({ a: new Float32Array(8 * 64).fill(1) }, { count: 8 }).ok === true);
check('b emitter-list adoption refuses the huge document at validation',
  S.scriptEmitterListFromOutputs(big).ok === false
  && S.scriptEmitterListFromOutputs(big).error.includes('総要素数'));
check('b field adoption still refuses a mis-sized lane by its own rule',
  S.scriptFieldOverridesFromOutputs({ 'field:gpgpuSize': new Float32Array([1, 2]) }).ok === false);

// ---- #17 window guard ---------------------------------------------------
const G = W.isScriptBakeWindowClientMessage;
check('c patch:null no longer passes the guard',
  G({ type: 'script-bake-window-patch', sessionId: 's', patch: null }) === false);
check('c a missing patch does not pass',
  G({ type: 'script-bake-window-patch', sessionId: 's' }) === false);
check('c an array patch does not pass',
  G({ type: 'script-bake-window-patch', sessionId: 's', patch: [] }) === false);
check('c a real patch passes',
  G({ type: 'script-bake-window-patch', sessionId: 's', patch: { gpgpuScriptSeed: 3 } }) === true);
check('c run-bake without a source does not pass',
  G({ type: 'script-bake-window-run-bake', sessionId: 's' }) === false);
check('c run-bake with a source passes',
  G({ type: 'script-bake-window-run-bake', sessionId: 's', source: 'import math\n' }) === true);
check('c ready and closed still pass without payloads',
  G({ type: 'script-bake-window-ready', sessionId: 's' }) === true
  && G({ type: 'script-bake-window-closed', sessionId: 's' }) === true);
check('c an unknown type still fails',
  G({ type: 'script-bake-window-nope', sessionId: 's' }) === false);
check('c pick still filters a normal patch (regression)',
  (() => { const p = W.pickScriptBakeWindowPatch({ gpgpuScriptSeed: 3.9, gpgpuScriptEnabled: true }); return p.gpgpuScriptSeed === 3 && p.gpgpuScriptEnabled === true; })());

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
