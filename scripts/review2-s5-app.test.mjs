// REVIEW2 S5/B-6 + S5/B-7 (isolated unit REVIEW2-S5-APP):
//   B-6 — App.tsx's starter fill-in effect listed validPresetIds as
//     a dependency, so adding/removing a preset re-ran it, and its
//     "untouched" test compared sequence ids only, so edits to label /
//     holdSeconds / transitionSeconds / easing / drive fields /
//     keyframeConfig could be overwritten by the starter sequence.
//     Pinned here: the effect's dependency list no longer contains
//     validPresetIds (the latest ids are read through
//     validPresetIdsRef), the id-only comparison is gone, and the
//     judgment delegates to presetSequenceEquals — whose behaviour is
//     pinned by the bundled entry (scripts/review2-s5-app-entry.ts).
//   B-7 — App.tsx's share-link effect set shareHandledRef at its top,
//     consuming the link before its async work finished (fragile
//     under StrictMode remounts), had no cancellation, and never
//     watched hashchange. Pinned here: the boolean marker is gone, a
//     hashchange subscription exists, the handled marker records the
//     handled hash (shareHandledHashRef), and both async paths return
//     a cleanup that sets the cancellation flag. The runtime
//     behaviour (initial apply, hashchange follow, stale-async
//     cancellation) is pinned by the unit's browser probe on the
//     mini; this file pins the structure the probe relies on.
// On the pre-change tree every structural check below fails (the
// patterns are the defects themselves) and the bundled entry cannot
// build (presetSequenceEquals does not exist yet).
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const app = read('App.tsx');

// ---- B-6: fill-in effect structure -----------------------------------
check(
  'B-6 fill-in effect no longer depends on validPresetIds',
  /\}, \[isPublicLibraryMode, starterLibrary, setConfig, setPresetSequence\]\);/.test(app),
);
check(
  'B-6 latest valid ids are read through validPresetIdsRef',
  /const validPresetIdsRef = useRef\(validPresetIds\);/.test(app)
    && /\? validPresetIdsRef\.current/.test(app),
);
check(
  'B-6 id-only untouched comparison is gone',
  !app.includes('item.id === initial[index]?.id'),
);
check(
  'B-6 untouched judgment uses presetSequenceEquals',
  app.includes('presetSequenceEquals(prev, initial)'),
);

// ---- B-7: share-link effect structure --------------------------------
check('B-7 boolean shareHandledRef is gone', !app.includes('shareHandledRef'));
check(
  'B-7 hashchange subscription exists',
  app.includes("window.addEventListener('hashchange', onHashChange)"),
);
check(
  'B-7 handled marker records the handled hash',
  /const shareHandledHashRef = useRef<string \| null>\(null\);/.test(app)
    && app.includes('shareHandledHashRef.current === shareHash'),
);
check(
  'B-7 both async paths install a cancellation cleanup',
  (app.match(/return \(\) => \{ cancelled = true; \};/g) ?? []).length >= 2,
);

// ---- B-6: judgment behaviour (bundled real code) ----------------------
const tempDir = mkdtempSync(path.join(tmpdir(), 'monosphere-review2-s5-app-'));
const outfile = path.join(tempDir, 'review2-s5-app.bundle.mjs');
try {
  await build({
    entryPoints: [path.resolve(ROOT, 'scripts/review2-s5-app-entry.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    logLevel: 'silent',
    define: { __LIBRARY_SCOPE__: '"private"' },
  });
  await import(pathToFileURL(outfile).href);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`review2-s5-app: ${failures} structural check(s) failed`);
  process.exit(1);
}
console.log('review2-s5-app: all structural checks passed');
