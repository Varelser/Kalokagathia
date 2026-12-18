// FIX-R2-GS-PARKED (review 2, GS-2) — structural pins for
// the parked-hold / spawn-gate overlap in the position pass.
//
// The defect (verified finding GS-2): POS_FRAG_PARKED_HOLD_
// SEGMENT tested only the loaded position against the parked
// sentinel and returned unconditionally. On the single frame
// the spawn gate's release threshold crosses a parked
// particle's hash (thrPrev <= sHash < thrNow, so the gate
// itself sets spawnActivating = true and does NOT return),
// the particle's loaded position is still the sentinel the
// gate wrote on the previous frame — so the hold captured
// it, the shared respawn block (doRespawn = spawnActivating)
// was never reached, and on every later frame the gate no
// longer parks it (sHash < thrNow) while the hold keeps
// returning the sentinel: the particle could never activate.
// The fix gates the hold on !spawnActivating, so the release
// frame falls through to exactly the stock release-frame
// trajectory (advection / projection / tail clamps on the
// sentinel, then the respawn block's wholesale placement).
//
// What is pinned here (structure + a decision mirror; the
// test never executes GLSL):
//   (i)   the default (no-option) position build is the
//         shipped string and carries no hold segment;
//   (ii)  the parkedHold variant carries the segment exactly
//         once, spliced immediately after the spawn-gate
//         anchor, writes the sentinel back verbatim with the
//         age frozen, and removing the segment reproduces
//         the default build byte-for-byte;
//   (iii) spawnActivating is declared before the segment in
//         the built variant (the gate variable is in scope
//         at the splice point);
//   (iv)  the hold condition in the built variant is the
//         gated form (!spawnActivating && sentinel) — the
//         discrimination pin: on the unfixed tree this is
//         the unconditional form and the pin FAILs;
//   (v)   a JS mirror of the gate/hold decision over the
//         threshold cases: with the gated condition the
//         release frame falls through (activates), the
//         unreleased and burst-1 cases stay held exactly as
//         before, and the mirror of the OLD unconditional
//         condition shows the release frame captured (the
//         defect), including the follow-up frame where the
//         gate has stopped parking but the old hold has not.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const count = (s, sub) => s.split(sub).length - 1;
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// ── builder-level pins (real builder, bundled) ────────────
const BUNDLE = join(ROOT, 'scripts', `.pph-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `export { SIM_POS_FRAG, buildPositionFragment } from './components/gpgpuShaderSimulationPosition.ts';`,
    resolveDir: ROOT,
  },
  bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const ANCHOR = `      spawnActivating = sHash >= thrPrev;
    }
`;
const SEGMENT_OLD = `
    // Parked hold (GS-06 plan A, item 2): the sentinel
    // position is written back verbatim, age frozen.
    if (pos == vec3(0.0, -99999.0, 0.0)) {
      gl_FragColor = vec4(0.0, -99999.0, 0.0, age);
      return;
    }
`;
const CONDITION_NEW = 'if (!spawnActivating && pos == vec3(0.0, -99999.0, 0.0)) {';

const posDef = lib.buildPositionFragment();
check('(i) default build === SIM_POS_FRAG export', posDef === lib.SIM_POS_FRAG);
check('(i) default build carries no parked-hold segment',
  count(posDef, 'Parked hold (GS-06 plan A, item 2)') === 0 && count(posDef, '-99999.0') >= 1);

const posVar = lib.buildPositionFragment({ parkedHold: true });
check('(ii) parkedHold variant differs from stock', posVar !== lib.SIM_POS_FRAG);
check('(ii) variant carries the hold segment exactly once',
  count(posVar, 'Parked hold (GS-06 plan A, item 2)') === 1);
check('(ii) segment is spliced immediately after the spawn-gate anchor',
  posVar.indexOf('Parked hold (GS-06 plan A, item 2)') > posVar.indexOf(ANCHOR)
    && posVar.slice(posVar.indexOf(ANCHOR) + ANCHOR.length).startsWith('\n    // Parked hold'),
  `anchor at ${posVar.indexOf(ANCHOR)}`);
check('(ii) segment writes the sentinel back verbatim with age frozen',
  count(posVar, 'gl_FragColor = vec4(0.0, -99999.0, 0.0, age);') >= 2);
check('(iii) spawnActivating is declared before the segment (in scope at the splice)',
  posVar.indexOf('bool spawnActivating = false;') >= 0
    && posVar.indexOf('bool spawnActivating = false;') < posVar.indexOf('Parked hold (GS-06 plan A, item 2)'));

// (iv) the discrimination pin: the hold condition in the
// built variant must be the gated form. On the unfixed tree
// the segment is SEGMENT_OLD and this fails.
check('(iv) hold condition is gated on !spawnActivating',
  count(posVar, CONDITION_NEW) === 1 && count(posVar, SEGMENT_OLD) === 0,
  'built variant does not carry the gated hold condition');

// Splice reversibility against whichever segment form the
// tree carries, so the byte-identity of the default path is
// pinned on both sides of the fix. The segment spans from
// its leading newline through the closing brace line of
// the hold's if block.
const segStart = posVar.indexOf('\n    // Parked hold');
const segEnd = segStart >= 0 ? posVar.indexOf('    }\n', segStart) + '    }\n'.length : -1;
const segInVar = segStart >= 0 && segEnd > segStart ? posVar.slice(segStart, segEnd) : '';
check('(ii) variant minus the hold segment === default build (byte)',
  segInVar.length > 0 && posVar.replace(segInVar, '') === posDef,
  'segment extraction or byte identity failed');

// ── source-level pin ──────────────────────────────────────
const src = read('components/gpgpuShaderSimulationPosition.ts');
check('(iv) source carries the gated hold condition exactly once',
  count(src, CONDITION_NEW) === 1,
  `occurrences: ${count(src, CONDITION_NEW)}`);

// ── (v) decision mirror ───────────────────────────────────
// The gate/hold decision for one particle on one frame, in
// the position pass's own order: rigid (not modelled) →
// spawn gate (only while burst < 1) → parked hold (only in
// the parkedHold variant) → fall through to advection and
// the respawn block (doRespawn = spawnActivating).
// Returns 'gate-parked' | 'held' | 'falls-through'.
const decide = (holdGated, { burst, sHash, thrPrev, thrNow, sentinel }) => {
  let spawnActivating = false;
  if (burst < 1.0) {
    if (sHash >= thrNow) return 'gate-parked';
    spawnActivating = sHash >= thrPrev;
  }
  if (sentinel && (!holdGated || !spawnActivating)) return 'held';
  return 'falls-through';
};
const RELEASE = { burst: 0.5, sHash: 0.6, thrPrev: 0.55, thrNow: 0.65, sentinel: true };
const RELEASE_NEXT = { burst: 0.5, sHash: 0.6, thrPrev: 0.65, thrNow: 0.75, sentinel: true };
const UNRELEASED = { burst: 0.5, sHash: 0.9, thrPrev: 0.55, thrNow: 0.65, sentinel: true };
const PARKED_NO_GATE = { burst: 0.5, sHash: 0.3, thrPrev: 0.55, thrNow: 0.65, sentinel: true };
const BURST1 = { burst: 1.0, sHash: 0.6, thrPrev: 1.0, thrNow: 1.0, sentinel: true };
const LIVE = { burst: 0.5, sHash: 0.6, thrPrev: 0.55, thrNow: 0.65, sentinel: false };

check('(v) OLD form: release frame is captured by the hold (the defect)',
  decide(false, RELEASE) === 'held');
check('(v) OLD form: the frame after release is still held (permanent trap)',
  decide(false, RELEASE_NEXT) === 'held');
check('(v) NEW form: release frame falls through to the respawn block',
  decide(true, RELEASE) === 'falls-through');
check('(v) NEW form: unreleased particle is parked by the gate itself (hold unreached)',
  decide(true, UNRELEASED) === 'gate-parked');
check('(v) NEW form: state-cache parked texel below the gate thresholds stays held',
  decide(true, PARKED_NO_GATE) === 'held');
check('(v) NEW form: burst 1 (gate skipped) sentinel stays held, as before',
  decide(true, BURST1) === 'held' && decide(false, BURST1) === 'held');
check('(v) NEW form: a live (non-sentinel) particle is never held',
  decide(true, LIVE) === 'falls-through');

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
