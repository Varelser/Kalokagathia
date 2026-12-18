#!/usr/bin/env node
// node-graph-window-u3.test.mjs — unit U3: the Play tab's
// node graph (GraphSection) in its own window. The pure
// logic lives in lib/nodeGraphWindow.ts; the React
// host (components/useNodeGraphWindowHost.ts, mounted in
// ControlPanel) and window (components/NodeGraphWindow.tsx)
// are a thin shell over it.
//
// Pins:
// (a) slice coverage: every config key GraphSection reads or
//     writes (string-literal keys and `config.x` reads in its
//     source) is a slice key — a key missing here would
//     render stale / default in the window;
// (b) the slice builder picks exactly the slice keys, and the
//     patch picker drops anything outside them;
// (c) slice merge returns the same object when nothing
//     changed and a new one carrying only the changes;
// (d) the local motion-array mirror pads with 'flow' like
//     the host's updateMotionArray;
// (e) bridge message guards accept the six message types and
//     refuse foreign / malformed shapes (incl. out-of-range
//     motion-array index);
// (f) the window URL carries the mode + session params and
//     keeps the base URL's other params;
// (g) geometry storage round-trips; corrupt data reads back
//     as absent; features fall back to the centred default;
// (h) wiring: AppModeGate routes the mode to NodeGraphWindow,
//     ControlPanel provides the host context, GraphSection
//     reads it and hides the pop-out controls when embedded.
//
// Run: node scripts/node-graph-window-u3.test.mjs

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const W = await load('lib/nodeGraphWindow.ts');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// (a) slice coverage ---------------------------------------------------------
const graphSrc = read('components/controlPanelPlayTabGraph.tsx');
const start = graphSrc.indexOf('export const GraphSection');
const end = graphSrc.indexOf('export const ExportSection');
check('(a) GraphSection located', start > 0 && end > start);
const body = graphSrc.slice(start, end);
const used = new Set();
for (const m of body.matchAll(/'((?:layer[123]|gpgpu)[A-Z][A-Za-z0-9]*)'/g)) used.add(m[1]);
for (const m of body.matchAll(/config\.([A-Za-z0-9_]+)/g)) used.add(m[1]);
const sliceKeys = new Set(W.NODE_GRAPH_WINDOW_SLICE_KEYS);
check('(a) scan found keys', used.size >= 40);
for (const key of used) {
  check(`(a) GraphSection key '${key}' is a slice key`, sliceKeys.has(key));
}
check('(a) slice keys unique', sliceKeys.size === W.NODE_GRAPH_WINDOW_SLICE_KEYS.length);

// (b) slice + patch ----------------------------------------------------------
const config = {};
for (const key of W.NODE_GRAPH_WINDOW_SLICE_KEYS) config[key] = `v-${key}`;
config.particleColor = '#fff';
config.gpgpuPipelineGraph = 'x';
const slice = W.buildNodeGraphWindowSlice(config);
check('(b) slice has exactly the slice keys', sameJson(Object.keys(slice).sort(), [...W.NODE_GRAPH_WINDOW_SLICE_KEYS].sort()));
check('(b) slice values copied', slice.layer2Type === 'v-layer2Type');
const picked = W.pickNodeGraphWindowPatch({ layer2Type: 'flow', particleColor: '#000', gpgpuPipelineGraph: 'evil', layer3Count: 10 });
check('(b) patch keeps slice keys', sameJson(picked, { layer2Type: 'flow', layer3Count: 10 }));
check('(b) patch drops outside keys', !('particleColor' in picked) && !('gpgpuPipelineGraph' in picked));
check('(b) empty patch stays empty', Object.keys(W.pickNodeGraphWindowPatch({ foo: 1 })).length === 0);

// (c) merge ------------------------------------------------------------------
const prev = { layer2Type: 'flow', layer2Motions: ['flow', 'curl'], particleColor: '#fff' };
check('(c) unchanged merge returns same object', W.mergeNodeGraphWindowSlice(prev, { layer2Type: 'flow', layer2Motions: ['flow', 'curl'] }) === prev);
const merged = W.mergeNodeGraphWindowSlice(prev, { layer2Type: 'orbit', particleColor: '#000' });
check('(c) changed merge returns new object', merged !== prev && merged.layer2Type === 'orbit');
check('(c) merge ignores non-slice keys', merged.particleColor === '#fff');
check('(c) merge keeps untouched keys', sameJson(merged.layer2Motions, ['flow', 'curl']));

// (d) motion-array mirror ----------------------------------------------------
check('(d) pads with flow', sameJson(W.applyNodeGraphMotionArray(['curl'], 3, 'orbit'), ['curl', 'flow', 'flow', 'orbit']));
check('(d) replaces in place', sameJson(W.applyNodeGraphMotionArray(['curl', 'flow'], 0, 'orbit'), ['orbit', 'flow']));
check('(d) undefined input', sameJson(W.applyNodeGraphMotionArray(undefined, 0, 'orbit'), ['orbit']));
const src = ['a'];
W.applyNodeGraphMotionArray(src, 0, 'b');
check('(d) does not mutate input', sameJson(src, ['a']));

// (e) guards -----------------------------------------------------------------
const H = W.isNodeGraphWindowHostMessage;
const C = W.isNodeGraphWindowClientMessage;
check('(e) host connect', H({ type: 'node-graph-window-connect', sessionId: 's', slice: {}, isPublicLibrary: false }));
check('(e) host slice', H({ type: 'node-graph-window-slice', sessionId: 's', slice: {}, isPublicLibrary: true }));
check('(e) host refuses missing slice', !H({ type: 'node-graph-window-slice', sessionId: 's', isPublicLibrary: true }));
check('(e) host refuses missing flag', !H({ type: 'node-graph-window-slice', sessionId: 's', slice: {} }));
check('(e) host refuses pipeline messages', !H({ type: 'pipeline-window-slice', sessionId: 's', slice: {}, isPublicLibrary: false }));
check('(e) host refuses client message', !H({ type: 'node-graph-window-ready', sessionId: 's' }));
check('(e) client ready', C({ type: 'node-graph-window-ready', sessionId: 's' }));
check('(e) client closed', C({ type: 'node-graph-window-closed', sessionId: 's' }));
check('(e) client patch', C({ type: 'node-graph-window-patch', sessionId: 's', patch: {} }));
check('(e) client patch refuses missing patch', !C({ type: 'node-graph-window-patch', sessionId: 's' }));
check('(e) client motion-array', C({ type: 'node-graph-window-motion-array', sessionId: 's', key: 'layer2Motions', index: 2, value: 'flow' }));
check('(e) client motion-array refuses foreign key', !C({ type: 'node-graph-window-motion-array', sessionId: 's', key: 'layer2Type', index: 0, value: 'flow' }));
check('(e) client motion-array refuses index 8', !C({ type: 'node-graph-window-motion-array', sessionId: 's', key: 'layer3Motions', index: 8, value: 'flow' }));
check('(e) client motion-array refuses negative index', !C({ type: 'node-graph-window-motion-array', sessionId: 's', key: 'layer3Motions', index: -1, value: 'flow' }));
check('(e) client motion-array refuses fractional index', !C({ type: 'node-graph-window-motion-array', sessionId: 's', key: 'layer3Motions', index: 1.5, value: 'flow' }));
check('(e) client refuses missing session', !C({ type: 'node-graph-window-ready' }));
check('(e) client refuses host message', !C({ type: 'node-graph-window-slice', sessionId: 's', slice: {}, isPublicLibrary: false }));
check('(e) refuses null / string', !C(null) && !H(null) && !C('x') && !H('x'));

// (f) URL --------------------------------------------------------------------
const url = new URL(W.buildNodeGraphWindowUrl('https://example.test/app/?lang=en&appMode=other', 'sess-1'));
check('(f) mode param', url.searchParams.get('appMode') === 'node-graph');
check('(f) session param', url.searchParams.get(W.NODE_GRAPH_WINDOW_SESSION_PARAM) === 'sess-1');
check('(f) keeps other params', url.searchParams.get('lang') === 'en');
check('(f) mode differs from pipeline window', W.NODE_GRAPH_WINDOW_MODE_VALUE !== 'pipeline-graph');
check('(f) session ids are distinct', W.createNodeGraphWindowSessionId() !== W.createNodeGraphWindowSessionId());

// (g) geometry ---------------------------------------------------------------
const storageOf = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, map };
};
const st = storageOf();
check('(g) nothing stored → null', W.loadNodeGraphWindowGeometry(st) === null);
W.saveNodeGraphWindowGeometry(st, { left: 10, top: 20, width: 900, height: 700 });
check('(g) round-trip', sameJson(W.loadNodeGraphWindowGeometry(st), { left: 10, top: 20, width: 900, height: 700 }));
check('(g) own storage key', st.map.has(W.NODE_GRAPH_WINDOW_GEOMETRY_STORAGE_KEY)
  && W.NODE_GRAPH_WINDOW_GEOMETRY_STORAGE_KEY !== 'kalokagathia.pipelineGraphWindow.geometry.v1');
check('(g) corrupt → null', W.loadNodeGraphWindowGeometry(storageOf({ [W.NODE_GRAPH_WINDOW_GEOMETRY_STORAGE_KEY]: '{bad' })) === null);
check('(g) partial → null', W.loadNodeGraphWindowGeometry(storageOf({ [W.NODE_GRAPH_WINDOW_GEOMETRY_STORAGE_KEY]: '{"left":1}' })) === null);
check('(g) undefined storage', W.loadNodeGraphWindowGeometry(undefined) === null);
const avail = { left: 0, top: 0, width: 2000, height: 1000 };
const def = W.nodeGraphWindowFeatures(avail, null);
check('(g) default is centred 85%', def.includes('width=1700') && def.includes('height=850') && def.includes('left=150') && def.includes('top=75'));
const last = W.nodeGraphWindowFeatures(avail, { left: 100, top: 50, width: 900, height: 700 });
check('(g) stored geometry replayed', last.includes('width=900') && last.includes('left=100'));
check('(g) popup feature', last.startsWith('popup=yes'));

// (h) wiring -----------------------------------------------------------------
const gate = read('components/AppModeGate.tsx');
check('(h) gate imports mode value', gate.includes("NODE_GRAPH_WINDOW_MODE_VALUE } from '../lib/nodeGraphWindow'"));
check('(h) gate routes to NodeGraphWindow', /appMode === NODE_GRAPH_WINDOW_MODE_VALUE\)[\s\S]{0,120}<NodeGraphWindow \/>/.test(gate));
const panel = read('components/ControlPanel.tsx');
check('(h) ControlPanel mounts host hook', panel.includes('useNodeGraphWindowHost({'));
check('(h) ControlPanel provides context', panel.includes('<NodeGraphWindowHostContext.Provider value={nodeGraphWindowHost}>')
  && panel.includes('</NodeGraphWindowHostContext.Provider>'));
check('(h) GraphSection reads context', body.includes('useNodeGraphWindowHostContext()'));
check('(h) embedded hides pop-out', body.includes('embeddedInGraphWindow ? null : windowHostFromContext'));
const win = read('components/NodeGraphWindow.tsx');
check('(h) window renders GraphSection embedded', /<GraphSection[\s\S]*embeddedInGraphWindow/.test(win));
check('(h) window reports close to host', win.includes("type: 'node-graph-window-closed'"));
const host = read('components/useNodeGraphWindowHost.ts');
check('(h) host routes motion array through updateMotionArray', host.includes('updateMotionArrayRef.current(event.data.key, event.data.index, event.data.value)'));
check('(h) host filters patches', host.includes('pickNodeGraphWindowPatch(event.data.patch)'));
check('(h) host checks origin', host.includes('event.origin !== window.location.origin'));
check('(h) window checks origin', win.includes('event.origin !== window.location.origin'));

// strings: both languages present for every key used
const strings = read('lib/uiStrings.ts');
const usedIds = new Set([...(win + body).matchAll(/t\('(graph\.nodeWindow\.[A-Za-z]+)'/g)].map((m) => m[1]));
check('(h) string ids found', usedIds.size >= 10);
for (const id of usedIds) {
  const re = new RegExp(`'${id.replace(/\./g, '\\.')}': \\{\\s*ja: '[^']+',\\s*en: '[^']+'`);
  check(`(h) string ${id} has ja + en`, re.test(strings));
}

if (failures > 0) {
  console.error(`node-graph-window-u3: ${failures} / ${checks} checks FAILED`);
  process.exit(1);
}
console.log(`node-graph-window-u3: all ${checks} checks passed`);
