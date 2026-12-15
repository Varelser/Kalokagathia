// Wave C, foundation item 9 premise 2 — previous-frame camera
// matrix retention (lib/prevCameraMatrix.ts).
// (a) promotion: a sample becomes the published "previous"
//     only on the next frame, with values intact
// (b) copy independence: later mutation of a fed sample's
//     arrays never reaches the stored snapshot
// (c) chain breaks: camera identity change, scene generation
//     change, projection change (resize / fov / viewMode) all
//     publish null for one frame, then the chain rebuilds
// (d) deterministic jobs: held null while active, still null
//     on the first live frame after, then the chain rebuilds
// (e) non-finite samples are rejected; reset clears everything
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki9p2-prevcamera-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export * from './lib/prevCameraMatrix.ts';`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const { notePrevCameraFrame, getPrevCameraMatrix, resetPrevCameraMatrix } = m;

  const camA = { name: 'camA' };
  const camB = { name: 'camB' };
  // A sample whose view / view-projection matrices carry a
  // frame tag (element 0 / 5 / 10) so any mix-up between frames
  // or between matrices is visible. The projection is FIXED
  // across frames, as a real camera's is unless the size, fov
  // or view mode changes — the projection-change case below
  // overrides it explicitly.
  const FIXED_PROJECTION = (() => {
    const a = new Float64Array(16);
    a[0] = 3001;
    a[5] = 3002;
    a[10] = 3003;
    a[15] = 1;
    return a;
  })();
  const sample = (tag, overrides = {}) => {
    const mat = (base) => {
      const a = new Float64Array(16);
      a[0] = base + tag;
      a[5] = base + tag * 2;
      a[10] = base + tag * 3;
      a[15] = 1;
      return a;
    };
    return {
      viewProjection: mat(1000),
      view: mat(2000),
      projection: FIXED_PROJECTION,
      position: [tag, tag + 0.5, -tag],
      frameIndex: 100 + tag,
      width: 1920,
      height: 1080,
      ...overrides,
    };
  };
  const ctx = (overrides = {}) => ({ camera: camA, generation: 7, deterministicActive: false, ...overrides });
  const eq16 = (arr, expected) => {
    if (!arr || arr.length !== 16) return false;
    for (let i = 0; i < 16; i += 1) if (arr[i] !== expected[i]) return false;
    return true;
  };
  const matches = (snap, s) =>
    snap !== null &&
    eq16(snap.viewProjection, s.viewProjection) &&
    eq16(snap.view, s.view) &&
    eq16(snap.projection, s.projection) &&
    snap.position[0] === s.position[0] &&
    snap.position[1] === s.position[1] &&
    snap.position[2] === s.position[2] &&
    snap.frameIndex === s.frameIndex &&
    snap.width === s.width &&
    snap.height === s.height;

  // --- (a) promotion -------------------------------------------------
  resetPrevCameraMatrix();
  check('(a) store starts null', getPrevCameraMatrix() === null);
  const s1 = sample(1);
  check('(a) first frame publishes null', notePrevCameraFrame(ctx(), s1) === null);
  check('(a) store still null after first frame', getPrevCameraMatrix() === null);
  const s2 = sample(2);
  const prevAt2 = notePrevCameraFrame(ctx(), s2);
  check('(a) second frame publishes frame 1 verbatim', matches(prevAt2, s1), JSON.stringify(prevAt2));
  check('(a) store read agrees with the return', getPrevCameraMatrix() === prevAt2);
  const s3 = sample(3);
  check('(a) third frame publishes frame 2 verbatim', matches(notePrevCameraFrame(ctx(), s3), s2));

  // --- (b) copy independence ------------------------------------------
  const s4 = sample(4);
  notePrevCameraFrame(ctx(), s4); // publishes s3, retains s4 as pending
  s4.viewProjection[0] = -999;
  s4.view[5] = -999;
  s4.projection = Float64Array.from(s4.projection);
  s4.projection[10] = -999;
  const prevAt5 = notePrevCameraFrame(ctx(), sample(5));
  check(
    '(b) mutating a fed sample afterwards does not reach the snapshot',
    prevAt5 !== null && prevAt5.viewProjection[0] === 1004 && prevAt5.view[5] === 2008 && prevAt5.projection[10] === 3003,
    JSON.stringify(prevAt5 && Array.from(prevAt5.viewProjection)),
  );

  // --- (c) chain breaks -------------------------------------------------
  resetPrevCameraMatrix();
  notePrevCameraFrame(ctx(), sample(1));
  check('(c) camera change publishes null', notePrevCameraFrame(ctx({ camera: camB }), sample(2)) === null);
  check('(c) chain rebuilds on the new camera', matches(notePrevCameraFrame(ctx({ camera: camB }), sample(3)), sample(2)));

  resetPrevCameraMatrix();
  notePrevCameraFrame(ctx(), sample(1));
  check('(c) generation change publishes null', notePrevCameraFrame(ctx({ generation: 8 }), sample(2)) === null);
  check('(c) chain rebuilds on the new generation', matches(notePrevCameraFrame(ctx({ generation: 8 }), sample(3)), sample(2)));

  resetPrevCameraMatrix();
  notePrevCameraFrame(ctx(), sample(1));
  const resized = sample(2);
  resized.projection = Float64Array.from(resized.projection);
  resized.projection[0] += 0.25; // aspect change rewrote the projection
  check('(c) projection change publishes null', notePrevCameraFrame(ctx(), resized) === null);
  check('(c) chain rebuilds at the new projection', matches(notePrevCameraFrame(ctx(), sample(3, { projection: resized.projection })), resized));

  // --- (d) deterministic jobs -------------------------------------------
  resetPrevCameraMatrix();
  notePrevCameraFrame(ctx(), sample(1));
  notePrevCameraFrame(ctx(), sample(2)); // chain live: prev = frame 1
  check('(d) chain is live before the job', getPrevCameraMatrix() !== null);
  check('(d) job frame publishes null', notePrevCameraFrame(ctx({ deterministicActive: true }), sample(3)) === null);
  check('(d) store held null during the job', getPrevCameraMatrix() === null);
  check('(d) first live frame after the job still null', notePrevCameraFrame(ctx(), sample(4)) === null);
  check('(d) chain rebuilds after the job', matches(notePrevCameraFrame(ctx(), sample(5)), sample(4)));

  // --- (e) rejection + reset ----------------------------------------------
  resetPrevCameraMatrix();
  notePrevCameraFrame(ctx(), sample(1));
  const bad = sample(2);
  bad.view = Float64Array.from(bad.view);
  bad.view[0] = Number.NaN;
  check('(e) non-finite sample publishes null', notePrevCameraFrame(ctx(), bad) === null);
  check('(e) non-finite sample is not retained as pending', notePrevCameraFrame(ctx(), sample(3)) === null);
  check('(e) chain rebuilds after the rejected sample', matches(notePrevCameraFrame(ctx(), sample(4)), sample(3)));

  resetPrevCameraMatrix();
  notePrevCameraFrame(ctx(), sample(1));
  resetPrevCameraMatrix();
  check('(e) reset clears the published snapshot', getPrevCameraMatrix() === null);
  check('(e) reset clears the pending sample', notePrevCameraFrame(ctx(), sample(2)) === null);

  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
} finally {
  try {
    unlinkSync(BUNDLE);
  } catch {
    /* bundle already gone */
  }
}
