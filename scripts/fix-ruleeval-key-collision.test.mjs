// FIX-RULEEVAL-KEY-COLLISION dedicated test.
//
// The GpgpuRuleEvalPass constructor used to register its
// ping-pong pair under the FIXED accounting ids 'ruleEval:a'
// / 'ruleEval:b'. The scene coexists up to four instances of
// the pass (the main REP plus the three Aux REP levels), so
// the fixed ids collided: a later construction replaced an
// earlier instance's registry entries (the M1 total
// undercounted), and disposing one instance unregistered the
// surviving instances' entries. The fix registers each
// instance under its own sequence-scoped ids
// (`ruleEval<seq>:a` / `ruleEval<seq>:b`) and unregisters
// exactly those on dispose.
//
// This test bundles components/gpgpuRuleEvalPass.ts with
// esbuild (the CAND43-PREMISE-ACCOUNTING test pattern) and
// pins the behaviour against the real registry:
//   1. one instance registers exactly its two targets, with
//      the byte sizes of its own targets;
//   2. four coexisting instances (main + three aux levels,
//      at differing sizes) hold eight DISTINCT entries — the
//      accounting does not mix or replace across instances;
//   3. disposing one instance removes exactly its own pair
//      and leaves the survivors' entries untouched;
//   4. disposing every instance empties the registry;
//   5. the source pins: no fixed-key registration remains,
//      and register/unregister go through the stored
//      per-instance ids.
//
// Constructing the pass in node is safe: the constructor
// only allocates THREE objects (render targets, materials);
// nothing touches a GL context until run()/reset() is called
// with a renderer, which this test never does.
//
// Run from the project root:
//   node scripts/fix-ruleeval-key-collision.test.mjs

import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; console.log(`FAIL ${name}`); }
}
function eq(name, actual, expected) {
  check(`${name} (got ${actual}, want ${expected})`, actual === expected);
}

const outDir = mkdtempSync(join(tmpdir(), 'fix-ruleeval-test-'));
buildSync({
  entryPoints: ['components/gpgpuRuleEvalPass.ts', 'lib/gpuStateAccounting.ts'],
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  outdir: outDir,
  outExtension: { '.js': '.mjs' },
  logLevel: 'silent',
});
const passMod = await import(pathToFileURL(join(outDir, 'components', 'gpgpuRuleEvalPass.mjs')).href);
const acct = await import(pathToFileURL(join(outDir, 'lib', 'gpuStateAccounting.mjs')).href);
const { GpgpuRuleEvalPass } = passMod;
const { getGpuStateAccountingSnapshot, listGpuStateEntries, resetGpuStateAccounting } = acct;

const FRAG = 'void main() { gl_FragColor = vec4(0.0); }';
// RGBA float targets: 16 bytes per texel.
const bytes = (w, h) => w * h * 16;
const byId = () => new Map(listGpuStateEntries().map((e) => [e.id, e]));

// ----------------------------------------------------------------
// 1. One instance registers its own pair
// ----------------------------------------------------------------
resetGpuStateAccounting();
const p1 = new GpgpuRuleEvalPass(128, FRAG);
let entries = byId();
eq('one instance -> two entries', entries.size, 2);
check('first instance takes seq-scoped ids', entries.has('ruleEval1:a') && entries.has('ruleEval1:b'));
eq('entry a bytes are the instance\u2019s own target', entries.get('ruleEval1:a')?.bytes, bytes(128, 128));
eq('entry b bytes are the instance\u2019s own target', entries.get('ruleEval1:b')?.bytes, bytes(128, 128));
eq('entry category', entries.get('ruleEval1:a')?.category, 'solver-state');
eq('snapshot total after one instance', getGpuStateAccountingSnapshot().totalBytes, 2 * bytes(128, 128));

// ----------------------------------------------------------------
// 2. Four coexisting instances: no mixing, no replacement
// ----------------------------------------------------------------
const p2 = new GpgpuRuleEvalPass(64, FRAG);
const p3 = new GpgpuRuleEvalPass(64, FRAG);
const p4 = new GpgpuRuleEvalPass(32, FRAG, 8); // merged-supply shape: height 32 + 8 strip rows
entries = byId();
eq('four instances -> eight entries', entries.size, 8);
eq('all ids distinct', new Set(entries.keys()).size, 8);
eq('p2 entry bytes are p2\u2019s own size', entries.get('ruleEval2:a')?.bytes, bytes(64, 64));
eq('p3 entry bytes are p3\u2019s own size', entries.get('ruleEval3:a')?.bytes, bytes(64, 64));
eq('p4 entry bytes include the strip rows', entries.get('ruleEval4:a')?.bytes, bytes(32, 40));
eq('p1 entries survive the later constructions', entries.get('ruleEval1:a')?.bytes, bytes(128, 128));
eq(
  'snapshot total is the full sum (no undercount)',
  getGpuStateAccountingSnapshot().totalBytes,
  2 * bytes(128, 128) + 2 * bytes(64, 64) + 2 * bytes(64, 64) + 2 * bytes(32, 40),
);

// ----------------------------------------------------------------
// 3. Disposing one instance leaves the survivors untouched
// ----------------------------------------------------------------
const totalBefore = getGpuStateAccountingSnapshot().totalBytes;
p2.dispose();
entries = byId();
eq('after one dispose -> six entries', entries.size, 6);
check('disposed instance\u2019s pair is gone', !entries.has('ruleEval2:a') && !entries.has('ruleEval2:b'));
check(
  'survivors\u2019 entries all remain',
  ['ruleEval1:a', 'ruleEval1:b', 'ruleEval3:a', 'ruleEval3:b', 'ruleEval4:a', 'ruleEval4:b'].every((id) => entries.has(id)),
);
eq('survivor bytes unchanged', entries.get('ruleEval3:a')?.bytes, bytes(64, 64));
eq('total drops by exactly the disposed pair', getGpuStateAccountingSnapshot().totalBytes, totalBefore - 2 * bytes(64, 64));

// ----------------------------------------------------------------
// 4. Disposing everything empties the registry; a rebuild
//    registers cleanly under fresh ids
// ----------------------------------------------------------------
p1.dispose();
p3.dispose();
p4.dispose();
eq('all disposed -> no entries', listGpuStateEntries().length, 0);
eq('all disposed -> zero total', getGpuStateAccountingSnapshot().totalBytes, 0);
const p5 = new GpgpuRuleEvalPass(128, FRAG);
entries = byId();
eq('rebuild -> two entries', entries.size, 2);
check('rebuild takes a fresh seq (no reuse of a live id)', entries.has('ruleEval5:a') && entries.has('ruleEval5:b'));
p5.dispose();
eq('final state -> no entries', listGpuStateEntries().length, 0);

// ----------------------------------------------------------------
// 5. Source pins
// ----------------------------------------------------------------
const src = readFileSync('components/gpgpuRuleEvalPass.ts', 'utf8');
check('no fixed-key registration remains', !src.includes("registerGpuState('ruleEval:a'") && !src.includes("registerGpuState('ruleEval:b'"));
check('no fixed-key unregistration remains', !src.includes("unregisterGpuState('ruleEval:a')") && !src.includes("unregisterGpuState('ruleEval:b')"));
check('registers through the stored instance ids', src.includes('registerGpuState(this.accountIdA') && src.includes('registerGpuState(this.accountIdB'));
check('unregisters through the stored instance ids', src.includes('unregisterGpuState(this.accountIdA)') && src.includes('unregisterGpuState(this.accountIdB)'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
