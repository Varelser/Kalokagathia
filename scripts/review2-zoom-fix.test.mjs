// REVIEW2-ZOOM-FIX (provisional unit id) dedicated checks for the
// six zoom findings fixed in this unit:
//  (1) orbit radius walked on every rotation — the rig adopted
//      its own write-back offset during the OrbitControls
//      damping tail (components/AppSceneCameraRig.tsx);
//  (2) touching the rail snapped the viewpoint to the front —
//      drei re-applied the PerspectiveCamera position prop on
//      every cameraDistance change (components/AppScene.tsx);
//  (3) rail-set zoom was not restored on reload — the autosave
//      payload was written but never read at boot (App.tsx);
//  (4) each zoom path kept its own range (wheel inside the
//      rail floor, slider 0..5000 vs rail 10..5200, ortho
//      display dropping after the real zoom saturated at 1);
//  (5) HUD pinned at 600% below radius 210 and the rail label
//      showed 0% for out-of-range values;
//  (6) no range clamp: -50 / 99999 passed straight through.
// The pure range/display math is checked behaviourally against
// the real modules; the wiring is pinned structurally; the
// end-to-end behaviour contrast (base vs fixed) is covered by
// zoom-fix2-probe/probe-zoom-fix2.mjs on the Mac mini.
// NOTE: globals are installed via Reflect.set on purpose (see
// fix-s5-store-cache.test.mjs).
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };
const approx = (a, b, eps = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= eps;

const bundleModule = async (entrySource, tag) => {
  const entry = `scripts/.zoomfix2-entry-${tag}.mjs`;
  writeFileSync(ROOT + '/' + entry, entrySource);
  try {
    const bundled = await build({
      entryPoints: [ROOT + '/' + entry], bundle: true, format: 'esm',
      platform: 'node', write: false, logLevel: 'silent',
    });
    return await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
  } finally {
    rmSync(ROOT + '/' + entry, { force: true });
  }
};

/* ---------- findings 4 + 6: the canonical range clamp ---------- */
const norm = await bundleModule(
  `export { normalizeConfig, clampCameraDistance, CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX } from ${JSON.stringify(ROOT + '/lib/appStateConfigNormalization.ts')};\n`,
  'norm',
);
check('canonical range constants are 10..5000', norm.CAMERA_DISTANCE_MIN === 10 && norm.CAMERA_DISTANCE_MAX === 5000);
check('clampCameraDistance floors at 10', norm.clampCameraDistance(-50) === 10 && norm.clampCameraDistance(0) === 10);
check('clampCameraDistance caps at 5000', norm.clampCameraDistance(99999) === 5000);
check('clampCameraDistance keeps in-range values', norm.clampCameraDistance(60) === 60 && norm.clampCameraDistance(10) === 10 && norm.clampCameraDistance(5000) === 5000);
check('normalizeConfig clamps -50 to 10', norm.normalizeConfig({ cameraDistance: -50 }).cameraDistance === 10);
check('normalizeConfig clamps 99999 to 5000', norm.normalizeConfig({ cameraDistance: 99999 }).cameraDistance === 5000);
check('normalizeConfig keeps 60 at 60', norm.normalizeConfig({ cameraDistance: 60 }).cameraDistance === 60);
check('normalizeConfig keeps the range edges', norm.normalizeConfig({ cameraDistance: 10 }).cameraDistance === 10 && norm.normalizeConfig({ cameraDistance: 5000 }).cameraDistance === 5000);
check('normalizeConfig still falls back to the default on non-numbers', norm.normalizeConfig({ cameraDistance: 'abc' }).cameraDistance === 60 && norm.normalizeConfig({ cameraDistance: NaN }).cameraDistance === 60);

/* ---------- findings 4 + 5: HUD / ortho display math ---------- */
const hud = await bundleModule(
  `export { hudZoomPercent, hudDistanceFromOrthoZoom, orthoZoomForDistance, clampHudDistance, HUD_MAX_DISTANCE } from ${JSON.stringify(ROOT + '/lib/hudState.ts')};\n`,
  'hud',
);
check('HUD range tops at the canonical 5000', hud.HUD_MAX_DISTANCE === 5000);
check('hudZoomPercent(60) is 100', hud.hudZoomPercent(60) === 100);
check('hudZoomPercent(10) is 600', hud.hudZoomPercent(10) === 600);
check('hudZoomPercent(5000) is 1', hud.hudZoomPercent(5000) === 1);
check('hudZoomPercent of an out-of-range value is never 0', hud.hudZoomPercent(99999) === 1 && hud.hudZoomPercent(1e9) === 1);
check('orthoZoomForDistance spans the full range', approx(hud.orthoZoomForDistance(10), 150) && approx(hud.orthoZoomForDistance(60), 25) && approx(hud.orthoZoomForDistance(1500), 1) && approx(hud.orthoZoomForDistance(5000), 0.3));
check('hudDistanceFromOrthoZoom inverts across the full range', approx(hud.hudDistanceFromOrthoZoom(150), 10) && approx(hud.hudDistanceFromOrthoZoom(25), 60) && approx(hud.hudDistanceFromOrthoZoom(0.3), 5000));
check('ortho zoom / distance round-trips', approx(hud.hudDistanceFromOrthoZoom(hud.orthoZoomForDistance(1234)), 1234, 1e-6));

/* ---------- finding 3: persisted-payload predicate ---------- */
// Fake browser environment (same shape as fix-s5-store-cache).
class FakeRequest {
  constructor() { this.result = undefined; this.onsuccess = null; this.onerror = null; }
  succeed(value) { this.result = value; queueMicrotask(() => this.onsuccess && this.onsuccess()); }
}
const makeEnv = () => {
  const idbData = new Map();
  const lsData = new Map();
  class FakeObjectStore {
    constructor(tx) { this.tx = tx; }
    put(record) { const req = new FakeRequest(); this.tx.ops.push(() => { idbData.set(record.key, { ...record }); req.succeed(undefined); }); return req; }
    get(key) { const req = new FakeRequest(); this.tx.ops.push(() => { const rec = idbData.get(key); req.succeed(rec ? { ...rec } : undefined); }); return req; }
  }
  class FakeTransaction {
    constructor() { this.ops = []; this.oncomplete = null; this.onerror = null; this.onabort = null; }
    objectStore() { return new FakeObjectStore(this); }
    run() { setTimeout(() => { for (const op of this.ops) op(); queueMicrotask(() => this.oncomplete && this.oncomplete()); }, 0); }
  }
  class FakeDb {
    constructor() { this.objectStoreNames = { contains: () => true }; }
    createObjectStore() {}
    transaction() { const tx = new FakeTransaction(); tx.run(); return tx; }
  }
  const fakeDb = new FakeDb();
  const fakeWindow = {
    indexedDB: {
      open() {
        const req = new FakeRequest();
        req.onupgradeneeded = null; req.onblocked = null;
        setTimeout(() => { req.result = fakeDb; if (req.onsuccess) req.onsuccess(); }, 0);
        return req;
      },
    },
    localStorage: {
      getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
      setItem: (k, v) => { lsData.set(k, String(v)); },
      removeItem: (k) => { lsData.delete(k); },
    },
  };
  Reflect.set(globalThis, 'window', fakeWindow);
  return { idbData, lsData };
};

// The case tag is exported as a string literal on purpose: a
// comment would be stripped by esbuild, making the three bundles
// byte-identical — and Node would then hand back the first
// case's cached module (with its hydration state) for the rest.
const payloadEntry = (tag) => `export const CASE_TAG = ${JSON.stringify(tag)};\nexport { ensureStorageHydration } from ${JSON.stringify(ROOT + '/lib/storageDb.ts')};\nexport { hasPersistedProjectPayload } from ${JSON.stringify(ROOT + '/lib/projectStateStorage.ts')};\n`;
const PROJECT_KEY = 'monosphere-project-v3';

{
  const env = makeEnv();
  const mod = await bundleModule(payloadEntry('idb'), 'payload-idb');
  env.idbData.set(PROJECT_KEY, { key: PROJECT_KEY, value: '{"name":"Autosave Project"}', updatedAt: '', sourceVersion: 1 });
  await mod.ensureStorageHydration();
  check('hasPersistedProjectPayload sees the IndexedDB payload', mod.hasPersistedProjectPayload() === true);
}
{
  const env = makeEnv();
  const mod = await bundleModule(payloadEntry('empty'), 'payload-empty');
  await mod.ensureStorageHydration();
  check('hasPersistedProjectPayload is false when nothing is stored', mod.hasPersistedProjectPayload() === false);
  void env;
}
{
  const env = makeEnv();
  const mod = await bundleModule(payloadEntry('ls'), 'payload-ls');
  env.lsData.set(PROJECT_KEY, '{"name":"Autosave Project"}');
  await mod.ensureStorageHydration();
  check('hasPersistedProjectPayload sees the localStorage mirror', mod.hasPersistedProjectPayload() === true);
}

/* ---------- structural pins: the wiring ---------- */
const read = (p) => readFileSync(ROOT + '/' + p, 'utf8');
const rig = read('components/AppSceneCameraRig.tsx');
check('rig records its own write-back offset', rig.includes('lastRigOffsetRef') && rig.includes('lastRigFovOffsetRef') && rig.includes('lastRigZoomOffsetRef'));
check('rig adoption subtracts the rig offset (rotation-corrected)', rig.includes('.sub(rotateRigOffset(') && rig.includes('setFromUnitVectors'));
check('rig distance change rescales the base around the target', rig.includes('addScaledVector(direction, config.cameraDistance + 200)'));
check('rig ortho canonical zoom uses the unified formula', rig.includes('orthoZoomForDistance(config.cameraDistance)'));
check('rig write-back terms are unchanged (impulse/drift look preserved)', rig.includes('strength * 28') && rig.includes('strength * 18') && rig.includes('drift * 60'));
check('rig keeps the FIX-R3 strength gating of the drift terms', rig.includes('strength * drift * 60') && rig.includes('strength * drift * 0.6'));

const scene = read('components/AppScene.tsx');
check('perspective camera position is mount-constant', scene.includes('position={cameraMountPosition}') && !scene.includes('position={[0, 0, effectiveConfig.cameraDistance + 200]}'));
check('controls ranges derive from the canonical range', scene.includes('minDistance={210}') && scene.includes('maxDistance={5200}') && scene.includes('minZoom={0.3}') && scene.includes('maxZoom={150}'));
check('ortho camera zoom uses the unified formula', scene.includes('zoom={orthoZoomForDistance(effectiveConfig.cameraDistance)}'));

const chrome = read('components/controlPanelChrome.tsx');
check('rail label uses hudZoomPercent (no private formula)', chrome.includes('{hudZoomPercent(config.cameraDistance)}%') && !chrome.includes('60 / Math.max(10, config.cameraDistance)'));
check('rail clamps use the canonical constants', chrome.includes('Math.max(CAMERA_DISTANCE_MIN,') && chrome.includes('Math.min(CAMERA_DISTANCE_MAX,'));

const display = read('components/controlPanelGlobalDisplay.tsx');
check('distance slider range is 10..5000', display.includes('value={config.cameraDistance} min={10} max={5000}'));

const tracks = read('lib/sequenceTracks.ts');
check('sequence track range matches the slider', tracks.includes("{ key: 'cameraDistance', label: 'Camera Distance (3D)', tab: 'global', min: 10, max: 5000, step: 10 }"));

const app = read('App.tsx');
check('App restores the autosaved config at boot (guarded, run-once)', app.includes('hasPersistedProjectPayload()') && app.includes('autosaveRestoreDoneRef') && app.includes('prev === starterConfigRef.current'));
check('App restore leaves share links in charge', app.includes('parseShareHash(window.location.hash)'));

console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
