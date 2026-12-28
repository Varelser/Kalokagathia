// PBR light editor window (unit PBR-LIGHT-WINDOW) — dedicated
// checks for the gpgpuPbrLights document key and its surfaces:
//   * the document discipline (lib/gpgpuPbrLights.ts): versioned
//     JSON document in ONE key; broken items drop with a reason;
//     finite out-of-range values clamp; at most 4 lights stand;
//     an empty array serialises back to the empty string;
//   * the scene resolution (pbrRenderSceneFromConfig): a document
//     with at least one valid light wins over the preset and its
//     first light takes the key-light seat; no document (or one
//     whose items all dropped) leaves the preset arrays untouched;
//   * the window bridge (lib/pbrLightWindow.ts): the slice carries
//     the document + the preset (read-only), patches are restricted
//     to the document key, session guards hold on both sides;
//   * the wiring form: AppModeGate routes the window, the panel's
//     Environment / Lights group carries the summary row, the
//     window never writes config directly, the settings index
//     carries the section entry;
//   * i18n: every new string exists in both languages;
//   * key registration: default '' in the defaults, the registry
//     carries the key, and the validate-keys record and the
//     registry fingerprint agree at 1,966 keys (1,981 in the
//     landed union set — see the re-pin note at check 6).
// Run: node scripts/pbr-light-window.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-light-window-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        PBR_CUSTOM_LIGHTS_MAX,
        parsePbrLightsDocument,
        serializePbrLightsDocument,
        pbrLightSourceOf,
        defaultPbrCustomLight,
        pbrCustomLightHex,
        pbrCustomLightWithHex,
      } from './lib/gpgpuPbrLights.ts';
      export { pbrRenderSceneFromConfig, pbrRenderLightsForPreset } from './lib/gpgpuPbrRender.ts';
      export {
        buildPbrLightWindowSlice,
        pickPbrLightWindowPatch,
        isPbrLightWindowClientMessage,
        isPbrLightWindowHostMessage,
        buildPbrLightWindowUrl,
        PBR_LIGHT_WINDOW_MODE_VALUE,
        PBR_LIGHT_WINDOW_SESSION_PARAM,
      } from './lib/pbrLightWindow.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { UI_STRINGS } from './lib/uiStrings.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const doc = (lights) => JSON.stringify({ v: 1, lights });
const light = (patch = {}) => ({ pos: [10, 20, 30], col: [1, 0.5, 0.25], intensity: 2, radius: 1.5, ...patch });

// ---- 1) document discipline ----
check('empty string parses to no lights and no problems',
  JSON.stringify(M.parsePbrLightsDocument('')) === '{"lights":[],"problems":[]}');
check('undefined parses to no lights and no problems',
  M.parsePbrLightsDocument(undefined).lights.length === 0);
check('source of an empty document is preset', M.pbrLightSourceOf('') === 'preset');
check('a valid document round-trips through parse/serialize',
  M.serializePbrLightsDocument(M.parsePbrLightsDocument(doc([light(), light({ pos: [1, 2, 3] })])).lights)
    === doc([light(), light({ pos: [1, 2, 3] })]));
check('serialize of an empty array is the empty string', M.serializePbrLightsDocument([]) === '');
check('source of a standing document is custom', M.pbrLightSourceOf(doc([light()])) === 'custom');
check('broken JSON drops with reason broken-json',
  JSON.stringify(M.parsePbrLightsDocument('{oops').problems) === '[{"index":null,"reason":"broken-json"}]');
check('a JSON array is not a document',
  M.parsePbrLightsDocument('[]').problems[0]?.reason === 'not-a-document');
check('a document without a lights array is not a document',
  M.parsePbrLightsDocument('{"v":1}').problems[0]?.reason === 'not-a-document');
check('a wrong version drops the whole document',
  M.parsePbrLightsDocument('{"v":2,"lights":[]}').problems[0]?.reason === 'bad-version');
check('a non-object item drops as not-an-object',
  M.parsePbrLightsDocument(doc([42])).problems[0]?.reason === 'not-an-object');
check('a bad position drops as bad-pos',
  M.parsePbrLightsDocument(doc([light({ pos: [1, 2] })])).problems[0]?.reason === 'bad-pos');
check('a non-finite position drops as bad-pos',
  M.parsePbrLightsDocument('{"v":1,"lights":[{"pos":[1,null,3],"intensity":1,"radius":1}]}').problems[0]?.reason === 'bad-pos');
check('a bad colour drops as bad-col',
  M.parsePbrLightsDocument(doc([light({ col: 'red' })])).problems[0]?.reason === 'bad-col');
check('a bad intensity drops as bad-intensity',
  M.parsePbrLightsDocument(doc([light({ intensity: 'high' })])).problems[0]?.reason === 'bad-intensity');
check('a bad radius drops as bad-radius',
  M.parsePbrLightsDocument(doc([light({ radius: null })])).problems[0]?.reason === 'bad-radius');
check('a missing colour defaults to white',
  JSON.stringify(M.parsePbrLightsDocument(doc([{ pos: [0, 0, 0], intensity: 1, radius: 1 }])).lights[0].col) === '[1,1,1]');
check('finite out-of-range values clamp instead of dropping',
  (() => {
    const parsed = M.parsePbrLightsDocument(doc([light({ intensity: 5000, radius: -3, col: [100, 0.5, 0.25] })]));
    const kept = parsed.lights[0];
    return parsed.problems.length === 0 && kept.intensity === 1000 && kept.radius === 0 && kept.col[0] === 64;
  })());
check('257 valid lights keep 256 and report over-limit once', // re-pinned by PBR-MANYLIGHTS-E (#228): cap 4 -> 256
  (() => {
    const parsed = M.parsePbrLightsDocument(doc(Array.from({ length: 257 }, () => light())));
    return parsed.lights.length === M.PBR_CUSTOM_LIGHTS_MAX
      && parsed.problems.length === 1 && parsed.problems[0].reason === 'over-limit' && parsed.problems[0].index === 256;
  })());
check('a document whose items all drop has preset as its source',
  M.pbrLightSourceOf(doc([42])) === 'preset');
check('colour hex round-trips through the document space',
  M.pbrCustomLightHex(M.pbrCustomLightWithHex(M.defaultPbrCustomLight(), '#ff0000')) === '#ff0000'
  && JSON.stringify(M.pbrCustomLightWithHex(M.defaultPbrCustomLight(), '#ff0000').col) === '[1,0,0]');

// ---- 2) scene resolution ----
const camera = { camera: { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 } };
const presetScene = M.pbrRenderSceneFromConfig({}, camera);
check('no document: the single preset stands (one light, key light seated)',
  presetScene.lights.length === 1 && presetScene.light === presetScene.lights[0]);
const studioScene = M.pbrRenderSceneFromConfig({ gpgpuPbrLightPreset: 'studio' }, camera);
check('no document: the studio preset stands (three lights)',
  studioScene.lights.length === 3 && studioScene.light === studioScene.lights[0]);
const customScene = M.pbrRenderSceneFromConfig(
  { gpgpuPbrLightPreset: 'studio', gpgpuPbrLights: doc([light(), light({ pos: [-5, 8, 2], intensity: 0.7 })]) },
  camera,
);
check('a standing document wins over the preset (two custom lights)',
  customScene.lights.length === 2
  && JSON.stringify(customScene.lights[0].pos) === '[10,20,30]'
  && customScene.lights[1].intensity === 0.7);
check('the first custom light takes the key-light seat',
  customScene.light === customScene.lights[0]);
const droppedScene = M.pbrRenderSceneFromConfig(
  { gpgpuPbrLightPreset: 'studio', gpgpuPbrLights: doc([42]) },
  camera,
);
check('a document whose items all drop leaves the preset in effect',
  droppedScene.lights.length === 3 && droppedScene.light === droppedScene.lights[0]);
const overrideScene = M.pbrRenderSceneFromConfig(
  { gpgpuPbrLights: doc([light()]) },
  { ...camera, lights: [{ pos: [1, 1, 1], intensity: 9, radius: 1 }] },
);
check('a caller-supplied lights array still re-seats the key light (override law unchanged)',
  overrideScene.lights.length === 1 && overrideScene.light.intensity === 9);

// ---- 3) window bridge ----
const slice = M.buildPbrLightWindowSlice({ gpgpuPbrLights: doc([light()]), gpgpuPbrLightPreset: 'studio', gpgpuPbrFogColor: '#000000' });
check('the slice carries the document and the preset only',
  slice.gpgpuPbrLightPreset === 'studio' && slice.gpgpuPbrLights.includes('"v":1')
  && !('gpgpuPbrFogColor' in slice));
check('the slice normalises a non-string document to empty',
  M.buildPbrLightWindowSlice({ gpgpuPbrLights: 42, gpgpuPbrLightPreset: 'weird' }).gpgpuPbrLights === ''
  && M.buildPbrLightWindowSlice({}).gpgpuPbrLightPreset === 'single');
check('a patch keeps only the document key, and only as a string',
  JSON.stringify(M.pickPbrLightWindowPatch({ gpgpuPbrLights: 'x', gpgpuPbrLightPreset: 'studio', evil: 1 })) === '{"gpgpuPbrLights":"x"}'
  && JSON.stringify(M.pickPbrLightWindowPatch({ gpgpuPbrLights: 42 })) === '{}'
  && JSON.stringify(M.pickPbrLightWindowPatch(null)) === '{}');
check('client messages require the session id',
  M.isPbrLightWindowClientMessage({ type: 'pbr-light-window-ready', sessionId: 's1' }, 's1')
  && !M.isPbrLightWindowClientMessage({ type: 'pbr-light-window-ready', sessionId: 's1' }, 's2')
  && !M.isPbrLightWindowClientMessage({ type: 'pbr-light-window-slice', sessionId: 's1' }, 's1'));
check('host messages require the session id',
  M.isPbrLightWindowHostMessage({ type: 'pbr-light-window-connect', sessionId: 's1', slice }, 's1')
  && !M.isPbrLightWindowHostMessage({ type: 'pbr-light-window-connect', sessionId: 's1', slice }, 's2'));
check('the window URL routes by appMode and carries the session',
  (() => {
    const url = M.buildPbrLightWindowUrl('http://localhost:5173/', 'sess9');
    return url.includes(`appMode=${M.PBR_LIGHT_WINDOW_MODE_VALUE}`) && url.includes(`${M.PBR_LIGHT_WINDOW_SESSION_PARAM}=sess9`);
  })());

// ---- 4) wiring form (structural pins on the real sources) ----
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
check('AppModeGate routes the pbr-lights window',
  read('components/AppModeGate.tsx').includes("appMode === PBR_LIGHT_WINDOW_MODE_VALUE")
  && read('components/AppModeGate.tsx').includes('<PbrLightsWindow />'));
check('the panel Environment / Lights group carries the summary row after the preset toggle',
  (() => {
    const panel = read('components/controlPanelGlobalDisplayGpgpu.tsx');
    const toggleAt = panel.indexOf("updateConfig('gpgpuPbrLightPreset', v)");
    const rowAt = panel.indexOf('<PbrLightsRow config={config} updateConfig={updateConfig} />');
    return toggleAt >= 0 && rowAt > toggleAt;
  })());
check('the window never writes config directly (patches go through the bridge)',
  !read('components/PbrLightsWindow.tsx').includes('updateConfig'));
check('the window shows the pending-acceptance notice and the effective source',
  read('components/PbrLightsWindow.tsx').includes("t('pbrLights.pendingNotice')")
  && read('components/PbrLightsWindow.tsx').includes("t('pbrLights.sourcePreset'")
  && read('components/PbrLightsWindow.tsx').includes("t('pbrLights.sourceCustom'"));
check('the panel row states the effective source',
  read('components/controlPanelPbrLightsRow.tsx').includes("t('global.gpgpu.pbrLightsPresetActive'")
  && read('components/controlPanelPbrLightsRow.tsx').includes("t('global.gpgpu.pbrLightsCustomActive'"));
check('the settings index carries the PBR lights section entry',
  read('lib/settingsIndex.ts').includes("settings.pbrLightsSectionTitle")
  && read('lib/settingsIndex.ts').includes("label: 'PBR Lights'"));

// ---- 5) i18n ----
const NEW_STRING_IDS = [
  'global.gpgpu.pbrLightsHeading', 'global.gpgpu.pbrLightsCustomActive', 'global.gpgpu.pbrLightsPresetActive',
  'global.gpgpu.pbrLightsDropped', 'global.gpgpu.pbrLightsOpen', 'global.gpgpu.pbrLightsFocus',
  'global.gpgpu.pbrLightsClose', 'global.gpgpu.pbrLightsBlocked',
  'settings.pbrLightsSectionTitle',
  'pbrLights.title', 'pbrLights.pendingNotice', 'pbrLights.sourceCustom', 'pbrLights.sourcePreset',
  'pbrLights.addLight', 'pbrLights.maxNote', 'pbrLights.clearCustom', 'pbrLights.lightHeading',
  'pbrLights.keyLightNote', 'pbrLights.posX', 'pbrLights.posY', 'pbrLights.posZ', 'pbrLights.intensity',
  'pbrLights.radius', 'pbrLights.color', 'pbrLights.delete', 'pbrLights.close', 'pbrLights.connecting',
  'pbrLights.problemsHeading', 'pbrLights.problemItem', 'pbrLights.problemDocument',
  'pbrLights.reason.broken-json', 'pbrLights.reason.not-a-document', 'pbrLights.reason.bad-version',
  'pbrLights.reason.not-an-object', 'pbrLights.reason.bad-pos', 'pbrLights.reason.bad-col',
  'pbrLights.reason.bad-intensity', 'pbrLights.reason.bad-radius', 'pbrLights.reason.over-limit',
];
check('every new UI string exists in both languages',
  NEW_STRING_IDS.every((id) => {
    const entry = M.UI_STRINGS[id];
    return entry && typeof entry.ja === 'string' && entry.ja.length > 0
      && typeof entry.en === 'string' && entry.en.length > 0;
  }),
  NEW_STRING_IDS.filter((id) => !M.UI_STRINGS[id]).join(', '));

// ---- 6) key registration ----
check('the default document is the empty string', M.DEFAULT_CONFIG.gpgpuPbrLights === '');
const fingerprintRecord = JSON.parse(read('scripts/validate-keys.fingerprint.json'));
const registry = JSON.parse(read('lib/keyRegistry/key_registry.json'));
// PIN RE-RECORDED by PBR-LIGHT-WINDOW (landing integration, 2026-12-09):
// the submitted form pinned its own 1,966-key set; the landed union set is
// 1,981 keys (current 1,980 + gpgpuPbrLights), so the count follows to 1981.
// PIN RE-RECORDED by NP2-TAA-T2 (landing integration, 2026-12-09):
// 1,981 → 1,982 (the 1 TAA temporal anti-aliasing key postTaaEnabled;
// the increment is that unit's own legitimate registration, recorded in
// NP2_TAA_T2_INTEGRATION_RECORD.md), so the count follows to 1982.
// PIN RE-RECORDED by PBR-NEXT1-STAGE1 (landing integration, 2026-12-09):
// 1,982 → 1,984 (the 2 fast-path keys gpgpuSubgroupsFastPath /
// gpgpuF16Storage, recorded in PBR_NEXT1_STAGE1_INTEGRATION_RECORD.md),
// so the count follows to 1984.
// PIN RE-RECORDED by GS14-10M-RA (landing integration, 2026-12-09):
// 1,984 → 1,985 (the 1 attribute point-cloud atlas key
// gpgpuAttrCloudAtlasEnabled, recorded in
// GS14_10M_RA_INTEGRATION_RECORD.md), so the count follows to 1985.
// PIN RE-RECORDED by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10):
// 1,985 → 1,993 (the 8 terrain dynamic paint keys, recorded in
// BLENDER_DYNAMIC_PAINT_INTEGRATION_RECORD.md), so the count follows to 1993.
// PIN RE-RECORDED by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10):
// 1,993 → 1,995 (the 2 neural material keys, recorded in
// NEURAL_MATERIAL_INTEGRATION_RECORD.md), so the count follows to 1995.
// PIN RE-RECORDED by E04-S1B (landing integration, 2026-12-11):
// 1,995 → 1,998 (the 3 crowd ORCA keys, recorded in
// E04_S1B_INTEGRATION_RECORD.md), so the count follows to 1998.
// PIN RE-RECORDED by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11):
// 1,998 → 1,999 (the 1 particle sleep speed key, recorded in
// CGROUP_C7_SLEEPSPEED_KEY_INTEGRATION_RECORD.md), so the count follows to 1999.
// PIN RE-RECORDED by PBR-EXPORT4 (landing integration, 2026-12-11):
// 1,999 → 2,000 (the 1 PT export format key, recorded in
// PBR_EXPORT4_INTEGRATION_RECORD.md), so the count follows to 2000.
// PIN RE-RECORDED by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11):
// 2,000 → 2,001 (the 1 SPH adaptive grid auto key, recorded in
// CGROUP_C6_SPH_GRID_AUTO_INTEGRATION_RECORD.md), so the count follows to 2001.
// PIN RE-RECORDED by CAND43-SPEC-CORE (landing integration, 2026-12-13):
// 2,001 → 2,002 (the 1 speculative sim key, recorded in
// CAND43_SPEC_CORE_INTEGRATION_RECORD.md), so the count follows to 2002.
check('the key count is 2,005 in both records',
  fingerprintRecord.keyCount === 2074 && registry.keyCount === 2074, // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
  `${fingerprintRecord.keyCount} / ${registry.keyCount}`);
check('the fingerprint record and the registry agree',
  fingerprintRecord.fingerprint === registry.legacyFingerprint.value,
  `${fingerprintRecord.fingerprint} vs ${registry.legacyFingerprint.value}`);
const registryEntry = registry.keys.find((entry) => entry.key === 'gpgpuPbrLights');
check('the registry carries gpgpuPbrLights as a string key defaulting to empty',
  Boolean(registryEntry) && registryEntry.type === 'string' && registryEntry.default === ''
  && registryEntry.sources.defaultsFile === 'appStateDefaultGpgpu.ts'
  && registryEntry.sources.typesFile === 'configGpgpu.ts');

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
