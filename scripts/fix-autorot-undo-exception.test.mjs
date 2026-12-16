// #292 FIX-AUTOROT-UNDO-EXCEPTION — undo / redo restores are the
// exception to the GS-14 auto-rotation reset: they keep the
// accumulated rotation instead of restarting it.
//
// Design: showcase-stage1/design-292-autorot-undo-exception-20261214.md
// (+ appendix correction design-292-appendix-correction-20261214.md,
// read as part of this unit's basis). The reset request moved OUT
// of the preset transition's apply paths (applyConfigInstant /
// applyConfigMorph in lib/usePresetTransition.ts) and INTO the
// apply call sites that load a new config document (preset /
// recipe applies, share-link and initial applies, snapshot slots,
// sequence items, the onApplyConfig bridge, kiosk rotation). The
// undo / redo restore wiring (App.tsx's applyConfig closure into
// useConfigUndoRedo) deliberately does NOT request a reset, so a
// restore keeps the accumulated auto-rotation. The receiver
// (lib/sceneAutoRotationReset.ts) and SceneGroup are unchanged.
//
// Pins (design section 5):
//   (1) an undo restore does not advance the reset epoch, and the
//       accumulated rotation survives the restore;
//   (2) a redo restore does not advance it either (same wiring);
//   (3) a preset instant / morph application still requests the
//       reset exactly once (now from the call site);
//   (4) the wiring of every issuing call site of design section 4
//       (as corrected by the appendix enumeration), and the
//       non-issuance of the transition and the undo/redo path;
//   (5) the corner case of design section 3: a request already
//       issued by a recipe apply, followed by an undo before the
//       next frame, is still consumed exactly once;
//   (6) with no request pending, frame progression is untouched
//       (the receiver's bit-identity stays pinned by
//       gs14-autorot-reset.test.mjs pin (6); here: applies alone
//       never leave a request pending).
import { build } from 'esbuild';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, `.fix-autorot-undo-exception-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;

const entry = join(ROOT, `.fix-autorot-undo-exception-entry-${process.pid}.ts`);
writeFileSync(entry, `
export { createPresetMorphDriver } from './lib/usePresetTransition';
export {
  advanceSceneAutoRotation,
  createSceneAutoRotationResetCursor,
  getSceneAutoRotationResetEpoch,
  requestSceneAutoRotationReset,
} from './lib/sceneAutoRotationReset';
`);
await build({
  entryPoints: [entry], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent', external: ['react', 'react-dom'],
  define: { __LIBRARY_SCOPE__: '"private"' },
});
unlinkSync(entry);
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  createPresetMorphDriver,
  advanceSceneAutoRotation,
  createSceneAutoRotationResetCursor,
  getSceneAutoRotationResetEpoch,
  requestSceneAutoRotationReset,
} = M;

/* ---------------- corpus configs ---------------- */
const presetFiles = readdirSync(ROOT).filter((f) => /^(generated-presets|frontier-presets).*\.json$/.test(f)).sort();
const corpus = [];
for (const f of presetFiles) {
  const doc = JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
  for (const p of doc.presets ?? []) corpus.push(p.config);
}
check('corpus loads (shipped presets)', corpus.length > 100, `only ${corpus.length}`);
const rotating = corpus.filter((c) => c.rotationSpeedX !== 0 && c.rotationSpeedY !== 0);
check('corpus has configs with non-zero rotation speeds', rotating.length >= 2, `only ${rotating.length}`);
const cfgA = rotating[0];
const cfgB = rotating[1] ?? rotating[0];

/* ---------------- fake driver environment ---------------- */
function makeEnv(seedConfig) {
  let latest = seedConfig;
  let nowValue = 1000;
  const rafQueue = new Map();
  let nextRafId = 1;
  const driver = createPresetMorphDriver({
    commitConfig: (c) => { latest = c; },
    setActivePresetId: () => {},
    setTransitioning: () => {},
    requestFrame: (cb) => { const id = nextRafId++; rafQueue.set(id, cb); return id; },
    cancelFrame: (id) => { rafQueue.delete(id); },
    now: () => nowValue,
    getLatestConfig: () => latest,
    setLatestConfig: (c) => { latest = c; },
  });
  const runFrames = (steps, stepMs = 100) => {
    for (let i = 0; i < steps; i++) {
      nowValue += stepMs;
      const pending = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of pending) cb(nowValue);
    }
  };
  return { driver, runFrames };
}

const live = (acc, cursor, sx, sy, isPlaying = true) =>
  advanceSceneAutoRotation(acc, cursor, { rotationSpeedX: sx, rotationSpeedY: sy, isPlaying, detFrame: null });

/* (1) undo restore: the apply path alone issues nothing, and the
 * accumulated rotation survives the restore. */
{
  const { driver } = makeEnv(cfgA);
  const acc = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  for (let i = 0; i < 40; i++) live(acc, cursor, 0.002, 0.003);
  const epochBefore = getSceneAutoRotationResetEpoch();
  // The undo wiring in App.tsx calls applyConfigInstant with NO
  // reset request (the exception). Simulate exactly that call.
  driver.applyInstant(cfgB, null);
  check('(1) undo restore (applyInstant alone) does not advance the reset epoch',
    getSceneAutoRotationResetEpoch() === epochBefore,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
  live(acc, cursor, cfgB.rotationSpeedX, cfgB.rotationSpeedY);
  check('(1) the accumulated rotation survives the restore (no zeroing, restored speeds accumulate on top)',
    near(acc.x, 40 * 0.002 + cfgB.rotationSpeedX) && near(acc.y, 40 * 0.003 + cfgB.rotationSpeedY),
    `${acc.x},${acc.y}`);
}

/* (2) redo restore: same wiring, same non-issuance. */
{
  const { driver } = makeEnv(cfgA);
  const epochBefore = getSceneAutoRotationResetEpoch();
  driver.applyInstant(cfgA, null); // redo restores through the same applyConfig closure
  check('(2) redo restore (applyInstant alone) does not advance the reset epoch',
    getSceneAutoRotationResetEpoch() === epochBefore,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
}

/* (3) preset applies still request exactly once — from the call
 * site now: request + apply advances the epoch by exactly one,
 * for the instant and the morph path alike, and morph ticks add
 * nothing further. */
{
  const { driver, runFrames } = makeEnv(cfgA);
  let epochBefore = getSceneAutoRotationResetEpoch();
  driver.applyInstant(cfgB, null);
  check('(3) applyInstant alone advances the epoch by zero (issuing left the transition)',
    getSceneAutoRotationResetEpoch() === epochBefore);
  requestSceneAutoRotationReset(); // the preset call site issues, then applies
  driver.applyInstant(cfgB, null);
  check('(3) preset instant pattern (request + applyInstant) advances the epoch by exactly one',
    getSceneAutoRotationResetEpoch() === epochBefore + 1,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);

  epochBefore = getSceneAutoRotationResetEpoch();
  driver.applyMorph(cfgA, 0.5, null);
  runFrames(10);
  check('(3) applyMorph alone (start + ticks + completion) advances the epoch by zero',
    getSceneAutoRotationResetEpoch() === epochBefore,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
  requestSceneAutoRotationReset(); // the morph call site issues at morph start
  driver.applyMorph(cfgB, 0.5, null);
  runFrames(10);
  check('(3) preset morph pattern (request + applyMorph) advances the epoch by exactly one',
    getSceneAutoRotationResetEpoch() === epochBefore + 1,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
}

/* (5) corner case (design section 3): a recipe apply issues a
 * request; an undo lands before the next frame. The issued
 * request is still consumed exactly once — the accumulation
 * restarts once and then follows the restored config; the undo
 * itself issued nothing. */
{
  const { driver } = makeEnv(cfgA);
  const acc = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  for (let i = 0; i < 30; i++) live(acc, cursor, cfgA.rotationSpeedX, cfgA.rotationSpeedY);
  const epochBefore = getSceneAutoRotationResetEpoch();
  requestSceneAutoRotationReset();      // recipe apply issues
  driver.applyInstant(cfgB, null);       // recipe apply lands
  driver.applyInstant(cfgA, null);       // undo restore: no request (the exception)
  check('(5) recipe apply + undo before the frame advances the epoch by exactly one (the recipe\u2019s)',
    getSceneAutoRotationResetEpoch() === epochBefore + 1,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
  live(acc, cursor, cfgA.rotationSpeedX, cfgA.rotationSpeedY);
  check('(5) the already-issued request is consumed once: first frame after holds only the restored config\u2019s first accumulation',
    acc.x === cfgA.rotationSpeedX && acc.y === cfgA.rotationSpeedY, `${acc.x},${acc.y}`);
  live(acc, cursor, cfgA.rotationSpeedX, cfgA.rotationSpeedY);
  check('(5) no second consumption: accumulation continues normally from there',
    near(acc.x, 2 * cfgA.rotationSpeedX) && near(acc.y, 2 * cfgA.rotationSpeedY), `${acc.x},${acc.y}`);
}

/* (6) applies alone never leave a request pending for a frame
 * step: a cursor created before a series of bare applies never
 * takes a reset. */
{
  const { driver, runFrames } = makeEnv(cfgA);
  const acc = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  for (let i = 0; i < 10; i++) live(acc, cursor, 0.001, 0.002);
  driver.applyInstant(cfgB, null);
  driver.applyMorph(cfgA, 0.5, null);
  runFrames(10);
  live(acc, cursor, 0.001, 0.002);
  check('(6) bare applies (instant + morph) leave nothing pending: the frame step accumulates without zeroing',
    near(acc.x, 11 * 0.001) && near(acc.y, 11 * 0.002), `${acc.x},${acc.y}`);
}

/* (4) wiring pins: issuing call sites (design section 4, read
 * with the appendix's complete enumeration) and non-issuance of
 * the transition and the undo / redo path. */
{
  const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
  const countCalls = (src) => [...src.matchAll(/requestSceneAutoRotationReset\(\)/g)].length;

  const transition = read('lib/usePresetTransition.ts');
  check('(4) the transition no longer references the reset request at all (issuing moved out)',
    !transition.includes('requestSceneAutoRotationReset'));
  check('(4) the transition keeps both DEM epoch bumps',
    [...transition.matchAll(/bumpGrainsDemConfigEpoch\(\);/g)].length === 2);

  const undoRedo = read('lib/useConfigUndoRedo.ts');
  check('(4) useConfigUndoRedo never references the reset request',
    !undoRedo.includes('requestSceneAutoRotationReset'));

  const app = read('App.tsx');
  const undoWiring = app.slice(app.indexOf('useConfigUndoRedo({'), app.indexOf('useConfigUndoRedo({') + 400);
  check('(4) App\u2019s undo/redo applyConfig closure applies instantly without requesting a reset',
    undoWiring.includes('applyConfigInstant(nextConfig, null)') && !undoWiring.includes('requestSceneAutoRotationReset'),
    undoWiring.slice(0, 120));

  const expectations = [
    ['lib/useAppPresetActions.ts', 2, 'preset load (instant) + transition (morph)'],
    ['lib/useAppSnapshots.ts', 2, 'snapshot slot load (instant) + morph'],
    ['lib/useUserPresets.ts', 3, 'user preset duplicate + load (instant) + transition (morph)'],
    ['lib/sequencePlaybackHelpers.ts', 4, 'sequence item load + playback start + advance (2 morphs)'],
    ['lib/useKioskMode.ts', 1, 'kiosk rotation advance (sequence-item apply)'],
    ['App.tsx', 8, 'share link (#c= + #p= x3) + catalog load + onApplyConfig bridge + bred preset + embed applyPresetById'],
  ];
  for (const [rel, expected, label] of expectations) {
    const src = read(rel);
    check(`(4) ${rel} requests the reset at its issuing call sites (${label})`,
      countCalls(src) === expected, `found ${countCalls(src)}, expected ${expected}`);
    check(`(4) ${rel} imports the reset request`,
      src.includes('requestSceneAutoRotationReset') && src.includes('sceneAutoRotationReset'));
  }

  // Every issuing apply call is immediately preceded by the
  // request (within the same statement block): scan each file's
  // apply call sites and require a request shortly before.
  const proximity = (rel, applyPattern) => {
    const src = read(rel);
    const requests = [...src.matchAll(/requestSceneAutoRotationReset\(\)/g)].map((m) => m.index);
    const applies = [...src.matchAll(applyPattern)].map((m) => m.index);
    return applies.every((pos) => requests.some((r) => r < pos && pos - r < 500));
  };
  check('(4) AppPresetActions: each apply is preceded by its request',
    proximity('lib/useAppPresetActions.ts', /applyConfig(?:Instant|Morph)\(preset\.config/g));
  check('(4) AppSnapshots: each apply is preceded by its request',
    proximity('lib/useAppSnapshots.ts', /applyConfig(?:Instant|Morph)\(snapshot/g));
  check('(4) sequencePlaybackHelpers: each apply is preceded by its request',
    proximity('lib/sequencePlaybackHelpers.ts', /applyConfig(?:Instant|Morph)\(/g));
}

console.log(`\n${checks} checks, ${failures} failures`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
