// FIX-SPEC-SHADOW-MOUNT-ACCOUNTING dedicated test.
//
// The GPU state registry keys entries by id and replaces /
// deletes by id alone. The two speculative passes registered
// ids that are identical across mounts (the feedback pairs
// are fixed literals, the dyn ids derive from the role), so
// with two scenes mounted the second mount's registrations
// replaced the first's, the scene gate's shadow sum saw only
// one mount, and either mount's dispose() unregistered the
// other's live entries. The fix claims one per-instance
// suffix from the registry module and appends it to every id
// the two passes register (plan A, all registrations).
//
// Pins, in the CAND43 premise / spec-core test pattern
// (esbuild bundle + real run, plus source pins):
//   1. the claim function hands out distinct suffixes;
//   2. resetGpuStateAccounting does NOT rewind the claim
//      counter (a live pass keeps its suffix, so re-issuing
//      a number would resurrect the collisions);
//   3. two mounts' registrations under the same base ids
//      coexist, and the gate's prefix-filter sum covers both
//      mounts' shadow bytes;
//   4. unregistering one mount's ids leaves the other's
//      entries — and only the other's shadow bytes — intact;
//   5. a single suffixed mount reads exactly like the
//      unsuffixed form (entry count and gate sum unchanged);
//   6. source pins: both passes compose every registration
//      and unregistration with the suffix (with negative pins
//      for bare fixed-literal / role-only forms), the
//      registry exports the claim function, and the scene's
//      gate prefix filter is untouched;
//   7. pass-level real run of the confirmed registrations
//      (constructing a pass needs no GL): two instances of
//      each pass hold distinct entries, and disposing one
//      leaves the other's intact. The shadow registrations
//      sit behind runSpeculative (a GL run), so they stay
//      covered by items 3-4 plus the source pins.
//
// Run from the project root:
//   node scripts/fix-spec-shadow-mount-accounting.test.mjs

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

const outDir = mkdtempSync(join(tmpdir(), 'fix-spec-shadow-mount-accounting-test-'));
const outfile = join(outDir, 'gpuStateAccounting.mjs');
buildSync({
  entryPoints: ['lib/gpuStateAccounting.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
});
const acct = await import(pathToFileURL(outfile).href);
const {
  claimGpuStateInstanceSuffix,
  registerGpuState,
  unregisterGpuState,
  listGpuStateEntries,
  resetGpuStateAccounting,
} = acct;

// The scene issuance gate's prefix filter, mirrored.
const shadowSum = () => listGpuStateEntries()
  .filter((e) => e.id.startsWith('spec:') || e.id.startsWith('attr:feedbackSpec'))
  .reduce((a, e) => a + e.bytes, 0);

// --- 1. Claim uniqueness -------------------------------------
{
  const a = claimGpuStateInstanceSuffix();
  const b = claimGpuStateInstanceSuffix();
  const c = claimGpuStateInstanceSuffix();
  check('claims are pairwise distinct', a !== b && b !== c && a !== c);
  check('claims carry the #<n> form', /^#\d+$/.test(a) && /^#\d+$/.test(b) && /^#\d+$/.test(c));
}

// --- 2. Reset does not rewind the claim counter --------------
{
  const before = claimGpuStateInstanceSuffix();
  resetGpuStateAccounting();
  const after = claimGpuStateInstanceSuffix();
  check('reset does not re-issue a claimed suffix', before !== after);
}

// --- 3. Two mounts coexist; the gate sum covers both ---------
let s1;
let s2;
{
  resetGpuStateAccounting();
  s1 = claimGpuStateInstanceSuffix();
  s2 = claimGpuStateInstanceSuffix();
  // Mount 1: feedback confirmed pair, feedback shadow pair,
  // dyn confirmed, dyn shadow (bytes 100 / 50).
  registerGpuState('attr:feedbackA' + s1, 'attribute', 100);
  registerGpuState('attr:feedbackB' + s1, 'attribute', 100);
  registerGpuState('attr:feedbackSpecA' + s1, 'attribute', 100);
  registerGpuState('attr:feedbackSpecB' + s1, 'attribute', 100);
  registerGpuState(`attr:dyn${s1}`, 'attribute', 50);
  registerGpuState(`spec:attr-dyn${s1}`, 'attribute', 50);
  // Mount 2: the same base ids under its own suffix (200 / 70).
  registerGpuState('attr:feedbackA' + s2, 'attribute', 200);
  registerGpuState('attr:feedbackB' + s2, 'attribute', 200);
  registerGpuState('attr:feedbackSpecA' + s2, 'attribute', 200);
  registerGpuState('attr:feedbackSpecB' + s2, 'attribute', 200);
  registerGpuState(`attr:dyn${s2}`, 'attribute', 70);
  registerGpuState(`spec:attr-dyn${s2}`, 'attribute', 70);
  eq('both mounts entries coexist', listGpuStateEntries().length, 12);
  eq('gate sum covers both mounts shadows', shadowSum(), (100 + 100 + 50) + (200 + 200 + 70));
}

// --- 4. Disposing one mount leaves the other intact ----------
{
  unregisterGpuState('attr:feedbackA' + s1);
  unregisterGpuState('attr:feedbackB' + s1);
  unregisterGpuState('attr:feedbackSpecA' + s1);
  unregisterGpuState('attr:feedbackSpecB' + s1);
  unregisterGpuState(`attr:dyn${s1}`);
  unregisterGpuState(`spec:attr-dyn${s1}`);
  eq('surviving mount entries remain', listGpuStateEntries().length, 6);
  eq('gate sum is the surviving mount only', shadowSum(), 200 + 200 + 70);
  check('surviving ids all carry the second suffix',
    listGpuStateEntries().every((e) => e.id.endsWith(s2)));
}

// --- 5. Single-mount invariance -------------------------------
{
  resetGpuStateAccounting();
  registerGpuState('attr:feedbackA', 'attribute', 100);
  registerGpuState('attr:feedbackB', 'attribute', 100);
  registerGpuState('attr:feedbackSpecA', 'attribute', 100);
  registerGpuState('attr:feedbackSpecB', 'attribute', 100);
  const plainCount = listGpuStateEntries().length;
  const plainSum = shadowSum();
  resetGpuStateAccounting();
  const s = claimGpuStateInstanceSuffix();
  registerGpuState('attr:feedbackA' + s, 'attribute', 100);
  registerGpuState('attr:feedbackB' + s, 'attribute', 100);
  registerGpuState('attr:feedbackSpecA' + s, 'attribute', 100);
  registerGpuState('attr:feedbackSpecB' + s, 'attribute', 100);
  eq('suffixed single mount entry count matches unsuffixed', listGpuStateEntries().length, plainCount);
  eq('suffixed single mount gate sum matches unsuffixed', shadowSum(), plainSum);
}

// --- 6. Source pins -------------------------------------------
const read = (p) => readFileSync(p, 'utf8');
const acctSrc = read('lib/gpuStateAccounting.ts');
check('registry exports the claim function', acctSrc.includes('export function claimGpuStateInstanceSuffix'));
const fbSrc = read('components/gpgpuAttrFeedbackPass.ts');
check('feedback claims a suffix', fbSrc.includes('this.accountSuffix = claimGpuStateInstanceSuffix()'));
check('feedback confirmed pair registers suffixed',
  fbSrc.includes("registerGpuState('attr:feedbackA' + this.accountSuffix")
  && fbSrc.includes("registerGpuState('attr:feedbackB' + this.accountSuffix"));
check('feedback shadow pair registers suffixed',
  fbSrc.includes("registerGpuState('attr:feedbackSpecA' + this.accountSuffix")
  && fbSrc.includes("registerGpuState('attr:feedbackSpecB' + this.accountSuffix"));
check('feedback unregisters suffixed',
  fbSrc.includes("unregisterGpuState('attr:feedbackA' + this.accountSuffix)")
  && fbSrc.includes("unregisterGpuState('attr:feedbackB' + this.accountSuffix)")
  && fbSrc.includes("unregisterGpuState('attr:feedbackSpecA' + this.accountSuffix)")
  && fbSrc.includes("unregisterGpuState('attr:feedbackSpecB' + this.accountSuffix)"));
check('feedback has no bare fixed-literal registration',
  !/(?:register|unregister)GpuState\('attr:feedback[A-Za-z]+'(?=[,)])/.test(fbSrc));
const dynSrc = read('components/gpgpuAttrDynPass.ts');
check('dyn claims a suffix', dynSrc.includes('this.accountSuffix = claimGpuStateInstanceSuffix()'));
check('dyn confirmed registration is suffixed', dynSrc.includes('registerGpuState(`attr:${id}${this.accountSuffix}`'));
check('dyn shadow id is suffixed', dynSrc.includes("spec:attr-${this.accountId ?? 'dyn'}${this.accountSuffix}"));
check('dyn confirmed unregistration is suffixed', dynSrc.includes('unregisterGpuState(`attr:${this.accountId}${this.accountSuffix}`)'));
check('dyn has no bare role-only registration',
  !/registerGpuState\(`attr:\$\{id\}`/.test(dynSrc)
  && !/unregisterGpuState\(`attr:\$\{this\.accountId\}`\)/.test(dynSrc));
const sceneSrc = read('components/sceneGpgpuSystem.tsx');
check('scene gate prefix filter unchanged',
  sceneSrc.includes("entry.id.startsWith('spec:')") && sceneSrc.includes("entry.id.startsWith('attr:feedbackSpec')"));

// --- 7. Pass-level real run (confirmed registrations) --------
{
  const passOut = join(outDir, 'passes.mjs');
  buildSync({
    stdin: {
      contents: [
        "export * from './lib/gpuStateAccounting.ts';",
        "export { GpgpuAttrFeedbackPass } from './components/gpgpuAttrFeedbackPass.ts';",
        "export { GpgpuAttrDynPass } from './components/gpgpuAttrDynPass.ts';",
      ].join('\n'),
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: passOut,
    logLevel: 'silent',
  });
  const pm = await import(pathToFileURL(passOut).href);
  const pids = () => pm.listGpuStateEntries().map((e) => e.id);
  pm.resetGpuStateAccounting();
  const fb1 = new pm.GpgpuAttrFeedbackPass(4, 'void main() {}');
  const fb2 = new pm.GpgpuAttrFeedbackPass(4, 'void main() {}');
  const fbIds = pids().filter((id) => id.startsWith('attr:feedback'));
  eq('two feedback instances hold four confirmed entries', fbIds.length, 4);
  check('feedback confirmed ids are pairwise distinct', new Set(fbIds).size === 4);
  fb1.dispose();
  const fbLeft = pids().filter((id) => id.startsWith('attr:feedback'));
  eq('disposing one feedback instance leaves the other pair', fbLeft.length, 2);
  fb2.dispose();
  eq('disposing both feedback instances empties the registry', pids().length, 0);
  const d1 = new pm.GpgpuAttrDynPass(4, 'void main() {}');
  d1.registerAccounting('dyn');
  const d2 = new pm.GpgpuAttrDynPass(4, 'void main() {}');
  d2.registerAccounting('dyn');
  const dynIds = pids().filter((id) => id.startsWith('attr:dyn'));
  eq('two dyn instances with the same role hold two entries', dynIds.length, 2);
  check('dyn confirmed ids are distinct', new Set(dynIds).size === 2);
  d1.dispose();
  eq('disposing one dyn instance leaves the other entry', pids().filter((id) => id.startsWith('attr:dyn')).length, 1);
  d2.dispose();
  eq('disposing both dyn instances empties the registry', pids().length, 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
