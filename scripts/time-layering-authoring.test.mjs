// Dedicated tests for TIME-LAYERING (authoring stage):
// the layer section of the curve assets window, the panel
// host fix, and the settings index row.
//
// The authoring surface renders the grammar's diagnosis
// verbatim, so most of this file pins the diagnosis
// contract the surface relies on: layer/clip problems are
// diagnosable from the document alone, carry RAW document
// indices (so a dropped clip can be greyed in place), muted
// layers are still diagnosed (mute is a state, not a
// problem), and multiply-base-zero is resolution-time only
// (the document alone cannot produce it). The rest pins
// the dictionary coverage for every reason and the source
// form of the surface itself (window / host / index).
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const PC = await loadFile('lib/gpgpuParamCurves.ts');
const US = await loadFile('lib/uiStrings.ts');

const PARAM = 'gpgpuBoidsAlignment';
const PARAM2 = 'gpgpuBoidsCohesion';
const track = { param: PARAM, curve: 'swell', timeStart: 0, timeEnd: 10 };
const track2 = { param: PARAM2, curve: 'swell', timeStart: 0, timeEnd: 10 };
const doc = (layers, tracks = [track]) => JSON.stringify({ tracks, layers });
const layerProblems = (data) =>
  PC.parseParamCurveDocument(data).problems.filter((p) => p.layerIndex !== undefined);
const find = (data, reason) => layerProblems(data).find((p) => p.reason === reason);

// --- caps are the grammar's constants ---
check('layer cap constant is 16', PC.PARAM_LAYERS_MAX === 16);
check('per-layer clip cap constant is 32', PC.PARAM_LAYER_CLIPS_MAX === 32);

// --- a fully valid layered document diagnoses clean ---
{
  const data = doc([
    { name: 'A', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 4 }] },
    { name: 'B', mode: 'add', weight: 0.5, muted: true, clips: [{ param: PARAM, start: 2, end: 6 }] },
  ]);
  const parsed = PC.parseParamCurveDocument(data);
  check('valid document: no layer problems', layerProblems(data).length === 0);
  check('valid document: both layers effective (muted included)', parsed.layers.length === 2);
  check('valid document: muted flag survives parse', parsed.layers[1].muted === true);
}

// --- clip-track-not-found carries the raw indices ---
{
  const data = doc([
    { name: 'A', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM2, start: 0, end: 4 }] },
  ]);
  const p = find(data, 'clip-track-not-found');
  check('clip referencing a param with no base track is reported', !!p);
  check('clip-track-not-found carries layerIndex 0 / clipIndex 0', p?.layerIndex === 0 && p?.clipIndex === 0);
  check('clip-track-not-found names the clip param', p?.param === PARAM2);
  check('the dropped clip is absent from the effective layer',
    PC.parseParamCurveDocument(data).layers[0].clips.length === 0);
}

// --- clip-window-invalid ---
{
  const data = doc([
    { name: 'A', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 5, end: 5 }] },
  ]);
  const p = find(data, 'clip-window-invalid');
  check('end <= start is clip-window-invalid', !!p && p.clipIndex === 0);
}

// --- overlap: the later clip loses, the earlier one stays ---
{
  const data = doc([
    {
      name: 'A', mode: 'replace', weight: 1, muted: false,
      clips: [
        { param: PARAM, start: 0, end: 6 },
        { param: PARAM, start: 3, end: 9 },
        { param: PARAM, start: 6, end: 9 },
      ],
    },
  ], [track, track2]);
  const p = find(data, 'clip-overlap-in-layer');
  check('overlapping later clip is reported', !!p && p.clipIndex === 1);
  check('touching (end == start) is not an overlap',
    !layerProblems(data).some((x) => x.clipIndex === 2));
  check('the earlier clip stays effective',
    PC.parseParamCurveDocument(data).layers[0].clips.length === 2);
}

// --- layer-mode-invalid is a layer-level problem ---
{
  const data = doc([
    { name: 'A', mode: 'sideways', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 4 }] },
  ]);
  const p = find(data, 'layer-mode-invalid');
  check('unknown mode is layer-mode-invalid', !!p);
  check('layer-mode-invalid has no clipIndex', p && p.clipIndex === undefined);
  check('a mode-invalid layer is dropped whole', PC.parseParamCurveDocument(data).layers.length === 0);
}

// --- layer cap: the 17th layer is reported at its raw index ---
{
  const layers = Array.from({ length: 17 }, (_, i) => ({
    name: `L${i}`, mode: 'replace', weight: 1, muted: false, clips: [],
  }));
  const p = find(doc(layers), 'layer-cap-exceeded');
  check('17th layer is layer-cap-exceeded', !!p);
  check('layer-cap-exceeded carries raw layerIndex 16', p?.layerIndex === 16);
  check('effective layers stop at the cap', PC.parseParamCurveDocument(doc(layers)).layers.length === 16);
}

// --- clip cap: the 33rd accepted clip is reported ---
{
  const clips = Array.from({ length: 33 }, (_, i) => ({ param: PARAM, start: i, end: i + 1 }));
  const data = doc([{ name: 'A', mode: 'replace', weight: 1, muted: false, clips }]);
  const p = find(data, 'clip-cap-exceeded');
  check('33rd clip is clip-cap-exceeded', !!p);
  check('clip-cap-exceeded carries clipIndex 32', p?.clipIndex === 32);
  check('effective clips stop at the cap', PC.parseParamCurveDocument(data).layers[0].clips.length === 32);
}

// --- indices are RAW: a non-object entry still occupies its slot ---
{
  const data = doc([
    42,
    { name: 'B', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM2, start: 0, end: 4 }] },
  ]);
  const p = find(data, 'clip-track-not-found');
  check('problem after a non-object entry keeps raw layerIndex 1', p?.layerIndex === 1);
}

// --- muted layers are diagnosed too (mute is state, not a problem) ---
{
  const data = doc([
    { name: 'A', mode: 'replace', weight: 1, muted: true, clips: [{ param: PARAM2, start: 0, end: 4 }] },
  ]);
  check('a bad clip inside a muted layer is still reported', !!find(data, 'clip-track-not-found'));
}

// --- multiply-base-zero is NOT a document-alone diagnosis ---
{
  const data = doc([
    { name: 'A', mode: 'multiply', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 4 }] },
  ]);
  check('parse never emits multiply-base-zero',
    !PC.parseParamCurveDocument(data).problems.some((p) => p.reason === 'multiply-base-zero'));
}

// --- dictionary coverage: every reason + the section strings, JA and EN ---
{
  const reasons = [
    'clip-track-not-found', 'clip-window-invalid', 'clip-overlap-in-layer',
    'layer-mode-invalid', 'multiply-base-zero', 'layer-cap-exceeded', 'clip-cap-exceeded',
  ];
  for (const reason of reasons) {
    const entry = US.UI_STRINGS[`track.layers.reason.${reason}`];
    check(`dictionary has JA+EN for reason ${reason}`,
      !!entry && typeof entry.ja === 'string' && entry.ja.length > 0 &&
      typeof entry.en === 'string' && entry.en.length > 0);
  }
  const ids = [
    'track.layers.heading', 'track.layers.intro', 'track.layers.addLayer',
    'track.layers.addClip', 'track.layers.problemsHeading', 'track.layers.problemItem',
    'track.layers.problemItemLayer', 'track.layers.summaryCount', 'track.layers.summaryNone',
    'settings.paramLayersSectionTitle',
  ];
  for (const id of ids) {
    const entry = US.UI_STRINGS[id];
    check(`dictionary has JA+EN for ${id}`,
      !!entry && entry.ja.length > 0 && entry.en.length > 0);
  }
}

// --- source form: the window surface ---
{
  const win = read('components/CurveAssetsWindow.tsx');
  check('window renders the layer section heading from the dictionary',
    win.includes("tt('track.layers.heading')"));
  check('window diagnosis comes from parseParamCurveDocument',
    win.includes('parseParamCurveDocument'));
  check('window has the dopesheet lanes', win.includes('data-lane'));
  check('window enforces the grammar caps',
    win.includes('PARAM_LAYERS_MAX') && win.includes('PARAM_LAYER_CLIPS_MAX'));
  check('window commits tracks+layers as one document (no layers-wiping commit)',
    win.includes('commitDocument') && !win.includes('serializeParamCurves('));
  check('window keeps raw layers for in-place grey-out',
    win.includes('parseRawLayers') && win.includes('clipProblemByKey'));
}

// --- source form: the host applies param-curves patches ---
{
  const host = read('components/controlPanelCurveAssetsRow.tsx');
  check('host applies gpgpuParamCurves patches from the window',
    host.includes("updateConfig('gpgpuParamCurves', patch.gpgpuParamCurves)"));
  check('host echo guard covers the param-curves slice',
    host.includes('lastEchoedCurvesRef'));
  check('panel summary row shows the layer count line',
    host.includes("tt('track.layers.summaryCount'"));
  const bridge = read('lib/curveAssetWindow.ts');
  check('bridge patch picker passes gpgpuParamCurves through',
    bridge.includes('out.gpgpuParamCurves = patch.gpgpuParamCurves'));
}

// --- source form: the settings index row ---
{
  const index = read('lib/settingsIndex.ts');
  check('settings index has the param-layers section entry',
    index.includes("i18nT('settings.paramLayersSectionTitle')"));
  check('settings entry reveals to the Curves heading on the global tab',
    index.includes("label: 'Curves', tab: 'global'"));
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail > 0 ? 1 : 0);
