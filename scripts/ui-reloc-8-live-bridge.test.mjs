// UI-RELOC-8 (2026-12-21) dedicated test: the Play (Home) tab's
// Live Bridge section is SPLIT — its setting values (the bridge
// WebSocket address and the channel assignment editor) moved to
// the settings page's env B15 pane, while the operation surface
// (connection state, per-channel status, grid results, bridge
// events, mesh sending) stays on the Play tab. This is a partial
// relocation: the section itself is NOT removed from the Play tab.
//
// Pins:
//  - the Play tab still renders Ki11BridgeSection inside the
//    DeferredMount boundary, and the Io file's Ki11 span keeps the
//    connection / status / grid-result / events / send surface
//    byte-identical outside the split points;
//  - the Ki11 span no longer carries the editor: no address input,
//    no assignment add form, no load/save/validate calls, no
//    dropped-rows note, no public-build assignments note, no
//    per-row delete button — the address and the table now come
//    from the single stores in lib/ki11Bridge
//    (getKi11BridgeUrl / getKi11AssignmentsState), and store
//    changes are pushed into the live client (setAssignments
//    effect);
//  - the new settings component
//    (controlPanelSettingsLiveBridge.tsx) carries the editor with
//    the section's own blocks: address input writing the URL
//    store, add form with the same validation and error strings,
//    assignment list with the settings.delete removal button,
//    dropped-rows note, public-build note — and no connection
//    operations;
//  - the stores keep one owner per value: the URL defaults to
//    DEFAULT_KI11_BRIDGE_URL, a set is visible to every reader and
//    notifies subscribers; the assignment table starts from the
//    persisted load, a set validates (unknown targets drop) and is
//    visible to every reader; load/saveKi11Assignments round-trip
//    through the one storage key as before;
//  - the settings page carries the pane as env group 'b15' with
//    the declared anchor env-liveBridge;
//  - PLAY_SECTION_ENTRIES still declares Live Bridge (the section
//    heading stays on the Play tab) and the single index reaches
//    BOTH the env-liveBridge page row and the panel reveal entry
//    in both languages; the non-config page row hides under
//    changed-only like any other.
//
// Run: node scripts/ui-reloc-8-live-bridge.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ui-reloc-8-bundle-${process.pid}.mjs`);
const BUNDLE_KI11 = join(ROOT, 'scripts', `.ui-reloc-8-ki11-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const playTab = read('components/controlPanelPlayTab.tsx');
const io = read('components/controlPanelPlayTabIo.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const editor = read('components/controlPanelSettingsLiveBridge.tsx');
const ki11 = read('lib/ki11Bridge.ts');
const ki11Span = io.slice(io.indexOf('export const Ki11BridgeSection'), io.indexOf('export const OscSection'));

// ================= Play side: operation surface stays =================
check('play tab still renders Ki11BridgeSection', playTab.includes('<Ki11BridgeSection'));
check('Ki11BridgeSection stays inside the DeferredMount boundary',
  playTab.indexOf('<DeferredMount>') >= 0
  && playTab.indexOf('<Ki11BridgeSection') > playTab.indexOf('<DeferredMount>'));
check('io file still defines Ki11BridgeSection', ki11Span.length > 0);
check('Ki11 span keeps the connection surface',
  ki11Span.includes("t('play.io.connectToBridge')") && ki11Span.includes("t('play.io.ki11Connected'")
  && ki11Span.includes("t('play.io.disconnect')") && ki11Span.includes('new Ki11BridgeClient()'));
check('Ki11 span keeps the status / grid / events / send surface',
  ki11Span.includes("t('play.io.ki11Generation'") && ki11Span.includes("t('play.io.ki11GridResult'")
  && ki11Span.includes("t('play.io.ki11GridFailed'") && ki11Span.includes("t('play.io.ki11EventsTitle')")
  && ki11Span.includes("t('play.io.ki11SendMesh')") && ki11Span.includes('snapshot?.events'));
check('Ki11 span keeps the section heading and intro',
  ki11Span.includes("t('play.io.ki11Title')") && ki11Span.includes("t('play.io.ki11Intro')"));
check('Ki11 span shows the current address read-only next to Connect',
  ki11Span.includes('<p className="font-mono text-xs text-white/60 px-2 py-2">{bridgeUrl}</p>'));

// ================= Play side: editor is gone, stores are read =================
check('Ki11 span no longer carries the assignment editor state',
  !ki11Span.includes('channelInput') && !ki11Span.includes('sinkKind') && !ki11Span.includes('setSinkTarget'));
check('Ki11 span no longer loads / saves / validates assignments directly',
  !ki11Span.includes('loadKi11Assignments') && !ki11Span.includes('saveKi11Assignments')
  && !ki11Span.includes('validateKi11Assignments') && !ki11Span.includes('isValidBridgeChannel'));
check('Ki11 span no longer renders the dropped-rows or public-build notes',
  !ki11Span.includes('ki11DroppedRows') && !ki11Span.includes('publicBuildNoAssignments'));
check('Ki11 span no longer renders the address input or a delete button',
  !ki11Span.includes('ki11BridgeUrlLabel') && !ki11Span.includes('setBridgeUrl')
  && !ki11Span.includes('removeAssignment') && !ki11Span.includes("t('settings.delete')"));
check('Ki11 span reads the single URL store',
  ki11Span.includes('getKi11BridgeUrl') && ki11Span.includes('subscribeKi11BridgeUrl'));
check('Ki11 span reads the single assignments store and pushes changes into the client',
  ki11Span.includes('getKi11AssignmentsState') && ki11Span.includes('subscribeKi11Assignments')
  && ki11Span.includes('client.setAssignments(getKi11AssignmentsState().table)')
  && ki11Span.includes('clientRef.current?.setAssignments(assignments)'));
check('io file drops the editor-only target constants (moved to the settings component)',
  !io.includes('KI11_MESH_TARGETS') && !io.includes('KI11_GRID_TARGET_OPTIONS')
  && editor.includes('KI11_MESH_TARGETS') && editor.includes('KI11_GRID_TARGET_OPTIONS'));

// ================= Settings component: the editor, with the section's own blocks =================
check('settings component exports LiveBridgeSettingsSection',
  editor.includes('export const LiveBridgeSettingsSection'));
check('editor keeps the address input writing the URL store',
  editor.includes("t('play.io.ki11BridgeUrlLabel')") && editor.includes('setKi11BridgeUrl(event.target.value)')
  && editor.includes('getKi11BridgeUrl') && editor.includes('subscribeKi11BridgeUrl'));
check('editor keeps the add form with the same validation and error strings',
  editor.includes("t('play.io.ki11AddAssignment')") && editor.includes('isValidBridgeChannel')
  && editor.includes("t('play.io.ki11InvalidChannel')") && editor.includes("t('play.io.ki11DuplicateChannel')")
  && editor.includes('placeholder="/csg/operand-a"'));
check('editor keeps the sink selects (grid-package kind, bg-neutral-900 options)',
  editor.includes('<option value="grid-package" className="bg-neutral-900">')
  && editor.includes("setSinkTarget(kind === 'csg-mesh' ? 'operand-a' : 'density')"));
check('editor writes assignments only through the single store',
  editor.includes('setKi11Assignments([...assignments, { channel: channelInput, sink: { kind: sinkKind, target: sinkTarget } }])')
  && editor.includes('setKi11Assignments(assignments.filter(')
  && !editor.includes('saveKi11Assignments') && !editor.includes('loadKi11Assignments'));
check('editor keeps the assignment list with the settings.delete removal button',
  editor.includes("t('settings.delete')") && editor.includes('removeAssignment(index)'));
check('editor keeps the dropped-rows and public-build notes',
  editor.includes("t('play.io.ki11DroppedRows', {") && editor.includes('rows: assignmentsState.dropped.map((d) => d.reason)')
  && editor.includes("t('play.io.publicBuildNoAssignments')"));
check('editor keeps the isPublicLibrary disabling (add / remove)',
  (editor.match(/disabled=\{isPublicLibrary\}/g) ?? []).length >= 2);
check('editor carries no connection operations',
  !editor.includes('Ki11BridgeClient') && !editor.includes('connectToBridge')
  && !editor.includes('ki11SendMesh') && !editor.includes('ki11Generation'));

// ================= lib stores: one owner per value =================
check('lib defines the URL store over the existing default',
  ki11.includes('export function getKi11BridgeUrl') && ki11.includes('export function setKi11BridgeUrl')
  && ki11.includes('export function subscribeKi11BridgeUrl')
  && ki11.includes('let bridgeUrlState: string = DEFAULT_KI11_BRIDGE_URL'));
check('lib defines the assignments store over load/saveKi11Assignments',
  ki11.includes('export function getKi11AssignmentsState') && ki11.includes('export function setKi11Assignments')
  && ki11.includes('export function subscribeKi11Assignments')
  && ki11.includes('saveKi11Assignments(window.localStorage, validated.table)'));

await build({
  stdin: {
    contents: `
      export {
        DEFAULT_KI11_BRIDGE_URL, getKi11BridgeUrl, setKi11BridgeUrl, subscribeKi11BridgeUrl,
        getKi11AssignmentsState, setKi11Assignments, subscribeKi11Assignments,
        loadKi11Assignments, saveKi11Assignments,
      } from './lib/ki11Bridge.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE_KI11, logLevel: 'silent',
});
const K = await import(pathToFileURL(BUNDLE_KI11).href);
try { unlinkSync(BUNDLE_KI11); } catch {}

check('URL store starts at the existing default', K.getKi11BridgeUrl() === K.DEFAULT_KI11_BRIDGE_URL,
  K.getKi11BridgeUrl());
let urlNotifications = 0;
const unsubUrl = K.subscribeKi11BridgeUrl(() => { urlNotifications += 1; });
K.setKi11BridgeUrl('ws://127.0.0.1:9999');
check('a URL set is the value every reader sees (single store)',
  K.getKi11BridgeUrl() === 'ws://127.0.0.1:9999' && urlNotifications === 1,
  `${K.getKi11BridgeUrl()} / ${urlNotifications}`);
K.setKi11BridgeUrl('ws://127.0.0.1:9999');
check('re-setting the same URL does not notify', urlNotifications === 1);
unsubUrl();

check('assignments store starts empty without storage (as the section did)',
  Array.isArray(K.getKi11AssignmentsState().table) && K.getKi11AssignmentsState().table.length === 0
  && K.getKi11AssignmentsState().dropped.length === 0);
let tableNotifications = 0;
const unsubTable = K.subscribeKi11Assignments(() => { tableNotifications += 1; });
K.setKi11Assignments([{ channel: '/csg/operand-a', sink: { kind: 'csg-mesh', target: 'operand-a' } }]);
const afterSet = K.getKi11AssignmentsState().table;
check('an assignment set is the table every reader sees (single store)',
  afterSet.length === 1 && afterSet[0].channel === '/csg/operand-a'
  && afterSet[0].sink.kind === 'csg-mesh' && afterSet[0].sink.target === 'operand-a'
  && tableNotifications === 1, JSON.stringify(afterSet));
K.setKi11Assignments([{ channel: '/csg/operand-c', sink: { kind: 'csg-mesh', target: 'operand-c' } }]);
check('the store validates on write (unknown mesh target drops, as applyAssignments did)',
  K.getKi11AssignmentsState().table.length === 0, JSON.stringify(K.getKi11AssignmentsState().table));
unsubTable();

const fakeStorage = {
  data: new Map(),
  getItem(k) { return this.data.has(k) ? this.data.get(k) : null; },
  setItem(k, v) { this.data.set(k, String(v)); },
};
const roundTripTable = [{ channel: '/pyro/density', sink: { kind: 'grid-package', target: 'density' } }];
K.saveKi11Assignments(fakeStorage, roundTripTable);
const loaded = K.loadKi11Assignments(fakeStorage);
check('load/saveKi11Assignments still round-trip through the one storage key',
  loaded.table.length === 1 && loaded.table[0].channel === '/pyro/density' && loaded.dropped.length === 0,
  JSON.stringify(loaded));

// ================= Settings page: B15 pane =================
check('settings page imports LiveBridgeSettingsSection from the new file',
  settingsPage.includes("import { LiveBridgeSettingsSection } from './controlPanelSettingsLiveBridge';"));
const renderStart = settingsPage.indexOf('const renderEnvGroup');
const b14CaseAt = settingsPage.indexOf("case 'b14':", renderStart);
const b15CaseAt = settingsPage.indexOf("case 'b15':", renderStart);
const b16CaseAt = settingsPage.indexOf("case 'b16':", renderStart);
const b5CaseAt = settingsPage.indexOf("case 'b5':", renderStart);
check("settings page has a 'b15' env case between 'b14' and 'b16'",
  b14CaseAt >= 0 && b15CaseAt > b14CaseAt && b15CaseAt < b16CaseAt && b16CaseAt < b5CaseAt);
const b15Block = b15CaseAt >= 0 ? settingsPage.slice(b15CaseAt, b16CaseAt) : '';
check('b15 case renders the liveBridge anchor', b15Block.includes('data-settings-anchor="env-liveBridge"'));
check('b15 case renders LiveBridgeSettingsSection', b15Block.includes('<LiveBridgeSettingsSection'));
check('b15 case passes isPublicLibrary through (no config writes in this pane)',
  b15Block.includes('isPublicLibrary={isPublicLibrary}') && !b15Block.includes('updateConfig'));
check("nav lists 'b15' between 'b14' and 'b16'",
  /ENV_GROUP_IDS[^;]*'b13', 'b14', 'b15', 'b16', 'b17', 'b5'/.test(settingsPage));
check('settings page summary and title wire b15 strings',
  settingsPage.includes("t('settings.b15Summary')") && settingsPage.includes("b15: 'settings.b15Title'"));

// ================= Index: declarations + dual reachability =================
await build({
  stdin: {
    contents: `
      export { searchSettingsIndex } from './lib/settingsIndex.ts';
      export { ENV_ROWS, PLAY_SECTION_ENTRIES } from './lib/settingsDeclarations.ts';
      export { setUiLanguageNow } from './lib/i18n.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const row = M.ENV_ROWS.find((r) => r.anchor === 'env-liveBridge');
check('ENV_ROWS declares env-liveBridge as a non-config b15 row',
  !!row && row.group === 'b15' && row.configKey === null && row.labelId === 'play.io.ki11Title',
  row ? JSON.stringify(row) : 'missing');
check('PLAY_SECTION_ENTRIES still declares Live Bridge (the heading stays on Play)',
  M.PLAY_SECTION_ENTRIES.some((e) => e.label === 'Live Bridge' && e.titleId === 'play.io.ki11Title'));

for (const lang of ['ja', 'en']) {
  M.setUiLanguageNow(lang);
  for (const q of ['ライブ橋', 'Live Bridge']) {
    const pageHit = M.searchSettingsIndex(q).find((r) => r.kind === 'page-row' && r.anchor === 'env-liveBridge');
    check(`[${lang}] "${q}" -> env-liveBridge page row`, !!pageHit && pageHit.pageTab === 'env');
    const panelHit = M.searchSettingsIndex(q).find((r) => r.kind === 'reveal-section' && r.label === 'Live Bridge');
    check(`[${lang}] "${q}" -> Live Bridge panel reveal entry (kept)`, !!panelHit && panelHit.tab === 'play');
  }
}
M.setUiLanguageNow('ja');
check('changed-only hides the non-config live bridge row',
  !M.searchSettingsIndex('ライブ橋', 40, new Set(['exportScale'])).some((r) => r.anchor === 'env-liveBridge'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
