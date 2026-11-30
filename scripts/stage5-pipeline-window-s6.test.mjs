#!/usr/bin/env node
// stage5-pipeline-window-s6.test.mjs — Stage 5 follow-up:
// the wiring canvas in its own window (user request
// 2026-11-30). The pure logic lives in
// lib/pipelineGraphWindow.ts; the React host/window pair
// is a thin shell over it (covered by the build and the
// Playwright verification, per the earlier slices' custom).
//
// Pins:
// (a) the window URL carries the mode + session params and
//     keeps the base URL's other params;
// (b) geometry presets: full = the whole avail area;
//     right/left half split it; 'last' replays the stored
//     geometry and clamps it into the avail area; with
//     nothing stored, 'last' falls back to the large
//     centred default (85%);
// (c) geometry + preset storage round-trips; corrupt or
//     partial data reads back as absent / 'last';
// (d) the slice builder picks exactly the slice keys, and
//     the patch picker drops anything outside them (a
//     window can never write outside the graph surface);
// (e) bridge message guards accept the six message types
//     and refuse foreign shapes;
// (f) the window features string carries the geometry.
//
// Run: node scripts/stage5-pipeline-window-s6.test.mjs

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

const W = await load('lib/pipelineGraphWindow.ts');

const storageOf = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    map,
  };
};

// (a) URL builder
{
  const url = new URL(W.buildPipelineGraphWindowUrl('https://example.test/app/?foo=1', 'sess-1'));
  check('url keeps base params', url.searchParams.get('foo') === '1');
  check('url sets mode', url.searchParams.get(W.PIPELINE_WINDOW_MODE_PARAM) === W.PIPELINE_WINDOW_MODE_VALUE);
  check('url sets session', url.searchParams.get(W.PIPELINE_WINDOW_SESSION_PARAM) === 'sess-1');
  check('session ids are unique-ish', W.createPipelineWindowSessionId() !== W.createPipelineWindowSessionId());
}

// (b) geometry presets
{
  const avail = { left: 0, top: 0, width: 1600, height: 900 };
  check('full = avail', sameJson(W.resolvePipelineWindowGeometry('full', avail, null), avail));
  check('right half', sameJson(
    W.resolvePipelineWindowGeometry('right-half', avail, null),
    { left: 800, top: 0, width: 800, height: 900 },
  ));
  check('left half', sameJson(
    W.resolvePipelineWindowGeometry('left-half', avail, null),
    { left: 0, top: 0, width: 800, height: 900 },
  ));
  const stored = { left: 120, top: 60, width: 900, height: 600 };
  check('last replays stored', sameJson(W.resolvePipelineWindowGeometry('last', avail, stored), stored));
  const offscreen = { left: 5000, top: 4000, width: 900, height: 600 };
  const clamped = W.resolvePipelineWindowGeometry('last', avail, offscreen);
  check('last clamps into avail', clamped.left + clamped.width <= 1600 && clamped.top + clamped.height <= 900
    && clamped.left >= 0 && clamped.top >= 0);
  const tiny = W.resolvePipelineWindowGeometry('last', avail, { left: 0, top: 0, width: 10, height: 10 });
  check('min size enforced', tiny.width >= W.PIPELINE_WINDOW_MIN_WIDTH && tiny.height >= W.PIPELINE_WINDOW_MIN_HEIGHT);
  const fallback = W.resolvePipelineWindowGeometry('last', avail, null);
  check('default is large (85%)', fallback.width === 1360 && fallback.height === 765);
  check('default is centred', fallback.left === 120 && fallback.top === 68);
  const offsetAvail = { left: 100, top: 50, width: 1000, height: 800 };
  check('right half respects avail offset', sameJson(
    W.resolvePipelineWindowGeometry('right-half', offsetAvail, null),
    { left: 600, top: 50, width: 500, height: 800 },
  ));
}

// (c) storage round-trips
{
  const storage = storageOf();
  check('geometry absent -> null', W.loadPipelineWindowGeometry(storage) === null);
  const geometry = { left: 10, top: 20, width: 800, height: 600 };
  W.savePipelineWindowGeometry(storage, geometry);
  check('geometry round-trips', sameJson(W.loadPipelineWindowGeometry(storage), geometry));
  check('preset default is last', W.loadPipelineWindowPreset(storage) === 'last');
  W.savePipelineWindowPreset(storage, 'full');
  check('preset round-trips', W.loadPipelineWindowPreset(storage) === 'full');

  const corrupt = storageOf({
    [W.PIPELINE_WINDOW_GEOMETRY_STORAGE_KEY]: '{not json',
    [W.PIPELINE_WINDOW_PRESET_STORAGE_KEY]: 'bogus',
  });
  check('corrupt geometry -> null', W.loadPipelineWindowGeometry(corrupt) === null);
  check('corrupt preset -> last', W.loadPipelineWindowPreset(corrupt) === 'last');
  const partial = storageOf({ [W.PIPELINE_WINDOW_GEOMETRY_STORAGE_KEY]: '{"left":1,"top":2}' });
  check('partial geometry -> null', W.loadPipelineWindowGeometry(partial) === null);
  check('no storage -> null geometry', W.loadPipelineWindowGeometry(undefined) === null);
  check('no storage -> last preset', W.loadPipelineWindowPreset(undefined) === 'last');
}

// (d) slice + patch discipline
{
  const config = { gpgpuPipelineGraph: 'G', gpgpuForceOrder: 'F', unrelatedKey: 'X' };
  for (const key of W.PIPELINE_WINDOW_SLICE_KEYS) config[key] = config[key] ?? `v:${key}`;
  const slice = W.buildPipelineWindowSlice(config);
  check('slice has exactly the slice keys', sameJson(Object.keys(slice).sort(), [...W.PIPELINE_WINDOW_SLICE_KEYS].sort()));
  check('slice carries values', slice.gpgpuPipelineGraph === 'G' && slice.gpgpuForceOrder === 'F');

  const patch = W.pickPipelineWindowPatch({ gpgpuPipelineGraph: 'G2', particleCount: 5, gpgpuAttrNames: ['a'] });
  check('patch keeps slice keys', patch.gpgpuPipelineGraph === 'G2' && sameJson(patch.gpgpuAttrNames, ['a']));
  check('patch drops foreign keys', !('particleCount' in patch));
}

// (e) message guards
{
  check('host connect accepted', W.isPipelineWindowHostMessage({ type: 'pipeline-window-connect', sessionId: 's', slice: {}, isPublicLibrary: false }));
  check('host slice accepted', W.isPipelineWindowHostMessage({ type: 'pipeline-window-slice', sessionId: 's', slice: {} }));
  check('client ready accepted', W.isPipelineWindowClientMessage({ type: 'pipeline-window-ready', sessionId: 's' }));
  check('client patch accepted', W.isPipelineWindowClientMessage({ type: 'pipeline-window-patch', sessionId: 's', patch: {} }));
  check('client closed accepted', W.isPipelineWindowClientMessage({ type: 'pipeline-window-closed', sessionId: 's' }));
  check('host guard refuses client types', !W.isPipelineWindowHostMessage({ type: 'pipeline-window-ready', sessionId: 's' }));
  check('client guard refuses host types', !W.isPipelineWindowClientMessage({ type: 'pipeline-window-slice', sessionId: 's', slice: {} }));
  check('guard refuses missing session', !W.isPipelineWindowClientMessage({ type: 'pipeline-window-ready' }));
  check('guard refuses foreign prefix', !W.isPipelineWindowClientMessage({ type: 'audio-bridge-ready', sessionId: 's' }));
  check('guard refuses non-objects', !W.isPipelineWindowHostMessage('pipeline-window-slice') && !W.isPipelineWindowHostMessage(null));
}

// (f) features string
{
  const features = W.pipelineWindowFeatures({ left: 800, top: 0, width: 800, height: 900 });
  check('features carry geometry', features.includes('width=800') && features.includes('height=900')
    && features.includes('left=800') && features.includes('top=0'));
  check('features request a popup', features.includes('popup=yes'));
}

console.log(`stage5-pipeline-window-s6: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
