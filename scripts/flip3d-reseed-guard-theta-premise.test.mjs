// FIX-R2-GS-GUARD (review 2, GS-4, confirmed part only) —
// the conversion premise of FLIP3D_RESEED_GUARD_THETA_D
// (the live mask denominator 32768 under the w = 1 P2G
// base, and the readback bridge) is made explicit as
// named, test-pinned constants. The threshold VALUE does
// not change: the suppression comparison keeps reading
// the same literal, bit-for-bit. The computation itself
// (dNow = sums[0] / sums[1]) was never fixed to 32768 —
// only the constant's conversion premise depends on the
// single-scene form, and that is all this unit touches.
//
// Pins: (i) THETA_D bit-identical to the pre-fix value;
// (ii) the premise constants exist with the recorded
// values (these FAIL on the pre-fix tree, where the
// premise lived only in prose); (iii) the two recorded
// computations reproduce the placed value — the
// record-form band midpoint exactly, the execution-form
// conversion within the stage C4 record's 1.1e-19;
// (iv) the suppression comparison still reads THETA_D.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const SRC = readFileSync(join(root, 'components/gpgpuFlip3dReseedPasses.ts'), 'utf8');

const out = await build({
  entryPoints: [join(root, 'components/gpgpuFlip3dReseedPasses.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
const {
  FLIP3D_RESEED_GUARD_THETA_D,
  FLIP3D_RESEED_GUARD_THETA_D_EXEC,
  FLIP3D_RESEED_GUARD_MASK_CELLS,
  FLIP3D_RESEED_GUARD_READBACK_DIVISOR,
} = mod;

// (i) the value the comparison reads is unchanged, bit-for-bit
assert.equal(FLIP3D_RESEED_GUARD_THETA_D, 0.0009301668844273081, 'THETA_D value unchanged');

// (ii) the premise constants carry the recorded values
assert.equal(FLIP3D_RESEED_GUARD_THETA_D_EXEC, 0.003968715140779463, 'execution-form derivation (stage C4, cells/s)');
assert.equal(FLIP3D_RESEED_GUARD_MASK_CELLS, 32768, 'premise denominator: live mask cells under the w = 1 base');
assert.equal(FLIP3D_RESEED_GUARD_READBACK_DIVISOR, 4.26667, 'premise bridge divisor (records: 60 / 14.0625)');

// (iii) the recorded computations reproduce the placed value
{
  // Record-form band (stage C4 section 4): the midpoint
  // IS the placed value, bit-for-bit.
  const midpoint = (0.00017751750638126396 + 0.0016828162624733523) / 2;
  assert.equal(midpoint, FLIP3D_RESEED_GUARD_THETA_D, 'record-form band midpoint === THETA_D exactly');
  // Execution-form conversion: agreement to the C4
  // record's 1.1e-19 (measured here: 1.084e-19, one ulp) —
  // close, deliberately NOT bit-equal, which is why the
  // placed constant stays a literal.
  const converted = FLIP3D_RESEED_GUARD_THETA_D_EXEC / FLIP3D_RESEED_GUARD_READBACK_DIVISOR;
  const diff = Math.abs(converted - FLIP3D_RESEED_GUARD_THETA_D);
  assert.ok(diff <= 1.1e-19, `execution-form conversion agrees within 1.1e-19 (measured ${diff})`);
  assert.notEqual(converted, FLIP3D_RESEED_GUARD_THETA_D, 'conversion is not bit-equal — the literal is the placed form');
}

// (iv) the suppression comparison still reads THETA_D,
// and dNow still divides by the readback's own mask count
assert.ok(SRC.includes('dBar < FLIP3D_RESEED_GUARD_THETA_D'), 'suppression comparison reads THETA_D');
assert.ok(SRC.includes('sums[0] / sums[1]'), 'dNow divides by the readback mask count (not a fixed 32768)');

console.log('flip3d-reseed-guard-theta-premise.test: ALL PASS');
