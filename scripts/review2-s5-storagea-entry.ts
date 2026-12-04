// REVIEW2 S5 storage hardening (isolated unit REVIEW2-S5-STORAGE-A):
// behavioral checks for E-5, B-8 and C-2 in lib/projectStateStorage.ts
// and lib/projectStateShared.ts. Bundled and run by
// scripts/review2-s5-storagea.test.mjs.
//
//   E-5 — parseProjectData's presetSequence filter claimed
//     `id: string` in its type predicate but only verified presetId,
//     so items with a missing / null / numeric id passed through.
//     Pinned here: only items whose id AND presetId are strings
//     survive the parse (the shape loadPersistedPresetSequence has
//     always enforced).
//   B-8 — numeric fields were guarded by `typeof x === 'number'`
//     alone, so NaN / Infinity flowed through Math.max / clamps, and
//     buildProjectData's ui spread let explicit `undefined` values
//     erase defaults. Pinned here: non-finite numbers fall back to
//     the same defaults as missing values, finite values keep their
//     exact previous clamping, and `undefined` ui keys no longer
//     overwrite defaults while defined keys still do.
//   C-2 — saveProjectData called JSON.stringify(project) unguarded
//     on the IndexedDB path, so an unserializable project (circular
//     reference, BigInt) crashed the save with an uncaught exception.
//     Pinned here: saveProjectData never throws for such projects,
//     and when the offending value lives in a section the reduced
//     payload drops, the fallback tiers still persist the project.
//
// A minimal window/localStorage stub is installed so saveProjectData
// runs its real code paths in node; IndexedDB is absent from the
// stub, which is exactly the "hydration not settled" branch the
// unguarded stringify lived on.
import { buildProjectData, parseProjectData, saveProjectData } from '../lib/projectState';
import { DEFAULT_PROJECT_UI, normalizeSequenceItem } from '../lib/projectStateShared';
import { normalizeConfig } from '../lib/appStateConfig';
import type { ProjectData } from '../types';

const storage = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (key: string) => (storage.has(key) ? (storage.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      storage.set(key, String(value));
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  },
};

let failures = 0;
function check(name: string, condition: boolean, detail = ''): void {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : ` — ${detail}`}`);
  if (!condition) failures += 1;
}

const basePayload = () => ({
  name: 'Storage A',
  currentConfig: {},
  activePresetId: 'p1',
  presets: [{ id: 'p1', name: 'One', config: {} }],
  presetSequence: [] as unknown[],
  ui: {} as Record<string, unknown>,
});

// ---- E-5: parseProjectData verifies sequence item ids ----------------
{
  const payload = basePayload();
  payload.presetSequence = [
    { id: 's1', presetId: 'p1', holdSeconds: 3 },
    { presetId: 'p1' },
    { id: 42, presetId: 'p1' },
    { id: null, presetId: 'p1' },
    { id: 's2', presetId: 7 },
    'not-an-object',
  ];
  const parsed = parseProjectData(payload);
  check('E-5 parse returns a project', parsed !== null);
  check(
    'E-5 only the item with string id + presetId survives',
    parsed !== null && parsed.presetSequence.length === 1 && parsed.presetSequence[0].id === 's1',
    `sequence=${JSON.stringify(parsed?.presetSequence.map((item) => item.id))}`,
  );
  check(
    'E-5 surviving item keeps its values',
    parsed !== null && parsed.presetSequence[0].holdSeconds === 3,
    `holdSeconds=${parsed?.presetSequence[0]?.holdSeconds}`,
  );
}

// ---- B-8: normalizeSequenceItem rejects non-finite numbers -----------
{
  const bad = normalizeSequenceItem({ id: 'x', presetId: 'p', holdSeconds: NaN, transitionSeconds: Infinity });
  check('B-8 NaN holdSeconds falls back to 2', bad.holdSeconds === 2, `holdSeconds=${bad.holdSeconds}`);
  check('B-8 Infinity transitionSeconds falls back to 1.5', bad.transitionSeconds === 1.5, `transitionSeconds=${bad.transitionSeconds}`);
  const clamped = normalizeSequenceItem({ id: 'x', presetId: 'p', holdSeconds: 0.1, transitionSeconds: 0.01 });
  check('B-8 finite values keep the lower clamps', clamped.holdSeconds === 0.2 && clamped.transitionSeconds === 0.05);
  const kept = normalizeSequenceItem({ id: 'x', presetId: 'p', holdSeconds: 5, transitionSeconds: 2.5 });
  check('B-8 ordinary finite values are preserved', kept.holdSeconds === 5 && kept.transitionSeconds === 2.5);
}

// ---- B-8: parseProjectData rejects non-finite numbers ----------------
{
  const payload = basePayload();
  payload.presetSequence = [{ id: 's1', presetId: 'p1', holdSeconds: NaN, transitionSeconds: -Infinity }];
  payload.ui = { videoDurationSeconds: NaN, videoFps: Infinity };
  (payload as { presetBlendDuration?: unknown }).presetBlendDuration = NaN;
  const parsed = parseProjectData(payload);
  check('B-8 parse returns a project', parsed !== null);
  check(
    'B-8 sequence NaN / -Infinity fall back',
    parsed !== null && parsed.presetSequence[0].holdSeconds === 2 && parsed.presetSequence[0].transitionSeconds === 1.5,
    `hold=${parsed?.presetSequence[0]?.holdSeconds} transition=${parsed?.presetSequence[0]?.transitionSeconds}`,
  );
  check(
    'B-8 ui NaN / Infinity fall back to defaults',
    parsed !== null &&
      parsed.ui.videoDurationSeconds === DEFAULT_PROJECT_UI.videoDurationSeconds &&
      parsed.ui.videoFps === DEFAULT_PROJECT_UI.videoFps,
    `duration=${parsed?.ui.videoDurationSeconds} fps=${parsed?.ui.videoFps}`,
  );
  check('B-8 NaN presetBlendDuration falls back to 1.5', parsed !== null && parsed.presetBlendDuration === 1.5, `blend=${parsed?.presetBlendDuration}`);

  const finite = basePayload();
  finite.ui = { videoDurationSeconds: 20, videoFps: 24 };
  (finite as { presetBlendDuration?: unknown }).presetBlendDuration = 0.1;
  const parsedFinite = parseProjectData(finite);
  check(
    'B-8 finite ui / blend values keep previous behavior',
    parsedFinite !== null &&
      parsedFinite.ui.videoDurationSeconds === 20 &&
      parsedFinite.ui.videoFps === 24 &&
      parsedFinite.presetBlendDuration === 0.2,
    `duration=${parsedFinite?.ui.videoDurationSeconds} fps=${parsedFinite?.ui.videoFps} blend=${parsedFinite?.presetBlendDuration}`,
  );
}

// ---- B-8: buildProjectData finite guard + undefined ui keys ----------
{
  const built = buildProjectData({
    name: 'Storage A',
    config: normalizeConfig({}),
    activePresetId: null,
    presetBlendDuration: NaN,
    sequenceLoopEnabled: true,
    presets: [],
    presetSequence: [],
    ui: { videoFps: undefined, videoDurationSeconds: undefined, isPlaying: false },
  });
  check('B-8 build NaN presetBlendDuration falls back to 1.5', built.presetBlendDuration === 1.5, `blend=${built.presetBlendDuration}`);
  check(
    'B-8 build undefined ui keys keep defaults',
    built.ui.videoFps === DEFAULT_PROJECT_UI.videoFps && built.ui.videoDurationSeconds === DEFAULT_PROJECT_UI.videoDurationSeconds,
    `fps=${String(built.ui.videoFps)} duration=${String(built.ui.videoDurationSeconds)}`,
  );
  check('B-8 build defined ui keys still override', built.ui.isPlaying === false);

  const clamped = buildProjectData({
    config: normalizeConfig({}),
    activePresetId: null,
    presetBlendDuration: 0,
    sequenceLoopEnabled: true,
    presets: [],
    presetSequence: [],
  });
  check('B-8 build finite blend keeps the 0.2 clamp', clamped.presetBlendDuration === 0.2, `blend=${clamped.presetBlendDuration}`);
}

// ---- C-2: saveProjectData survives unserializable projects -----------
function makeProject(): ProjectData {
  return buildProjectData({
    name: 'Storage A',
    config: normalizeConfig({}),
    activePresetId: null,
    presetBlendDuration: 1.5,
    sequenceLoopEnabled: true,
    presets: [],
    presetSequence: [],
  });
}

{
  let threw = false;
  try {
    saveProjectData(makeProject());
  } catch {
    threw = true;
  }
  check('C-2 ordinary project saves without throwing', !threw);
}

{
  const circular = makeProject();
  const serialization = circular.serialization as unknown as Record<string, unknown>;
  serialization.self = serialization;
  storage.clear();
  let threw = false;
  try {
    saveProjectData(circular);
  } catch {
    threw = true;
  }
  check('C-2 circular project does not throw', !threw);
  const savedRaw = storage.get('monosphere-project-v3');
  check('C-2 fallback tier still persists the project', typeof savedRaw === 'string');
  let savedParsed: Record<string, unknown> | null = null;
  try {
    savedParsed = savedRaw ? (JSON.parse(savedRaw) as Record<string, unknown>) : null;
  } catch {
    savedParsed = null;
  }
  check(
    'C-2 persisted fallback dropped the unserializable section',
    savedParsed !== null && !('serialization' in savedParsed) && savedParsed.name === 'Storage A',
    `keys=${savedParsed ? Object.keys(savedParsed).join(',') : 'none'}`,
  );
}

{
  const bigintProject = makeProject();
  (bigintProject as unknown as Record<string, unknown>).presetBlendDuration = 10n;
  let threw = false;
  try {
    saveProjectData(bigintProject);
  } catch {
    threw = true;
  }
  check('C-2 BigInt-bearing project does not throw', !threw);
}

if (failures > 0) {
  console.error(`review2-s5-storagea: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('review2-s5-storagea: all checks passed');
