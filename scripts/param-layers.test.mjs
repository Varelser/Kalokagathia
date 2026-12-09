// Dedicated tests for TIME-LAYERING (grammar stage): the
// layers array on the param-curves document — parsing and
// diagnosis from the document alone, composition inside
// resolveParamCurves (modes, weight, mute, clip mapping),
// and the identity guarantee with neither tracks nor
// layers authored.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}
const near = (a, b) => Math.abs(a - b) < 1e-9;

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const PC = await loadFile('lib/gpgpuParamCurves.ts');
const CA = await loadFile('lib/gpgpuCurveAssets.ts');

const PARAM = 'gpgpuBoidsAlignment'; // catalog range [0, 5]
const curve = {
  name: 'swell', closed: false,
  anchors: [
    { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [5, 2, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [10, 4, 0], in: [0, 0, 0], out: [0, 0, 0] },
  ],
};
const assets = CA.serializeCurveAsset({ v: 1, curves: [curve] });
const track = { param: PARAM, curve: 'swell', timeStart: 0, timeEnd: 10 };
const doc = (layers, tracks = [track]) => JSON.stringify({ tracks, layers });
const cfg = (layers, authored = 2, tracks) => ({
  [PARAM]: authored, gpgpuParamCurves: doc(layers, tracks), gpgpuCurveAssets: assets,
});
const valueAt = (config, t) => PC.resolveParamCurves(config, t).config[PARAM];
const reasons = (config, t) => PC.resolveParamCurves(config, t).problems.map((p) => p.reason);

// --- identity: neither tracks nor layers -> same object ---
{
  const c = { [PARAM]: 2, gpgpuParamCurves: '', gpgpuCurveAssets: assets };
  check('empty document returns the same config object', PC.resolveParamCurves(c, 3).config === c);
  const c2 = { [PARAM]: 2, gpgpuParamCurves: JSON.stringify({ tracks: [], layers: [] }), gpgpuCurveAssets: assets };
  check('explicit empty tracks+layers returns the same object', PC.resolveParamCurves(c2, 3).config === c2);
}

// --- the old reader is unaffected by the layers field ---
{
  const parsed = PC.parseParamCurves(doc([{ name: 'L', mode: 'replace', weight: 1, muted: false, clips: [] }]));
  check('parseParamCurves reads tracks from a layered document', parsed.length === 1 && parsed[0].param === PARAM);
}

// --- clip mapping: shift (clip [10,20) over window [0,10]) ---
{
  const c = cfg([{ name: 'L', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 10, end: 20 }] }]);
  check('shift: at T=12 the clip reads the track at its mapped time 2 (0.8)', near(valueAt(c, 12), 0.8));
  check('outside the clip the base value stands (T=5 -> 2)', near(valueAt(c, 5), 2));
  check('clip end is exclusive (T=20 -> base end value 4)', near(valueAt(c, 20), 4));
}

// --- stretch: clip [0,20) over window [0,10] reads at half speed ---
{
  const c = cfg([{ name: 'L', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 20 }] }]);
  check('stretch: at T=10 the clip reads the track midpoint (2)', near(valueAt(c, 10), 2));
}

// --- reuse: two clips in separate layers reference the same track ---
{
  const c = cfg([
    { name: 'A', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 5 }] },
    { name: 'B', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 10, end: 15 }] },
  ]);
  check('reuse: second placement active at T=12.5 (mapped 5 -> 2)', near(valueAt(c, 12.5), 2));
}

// --- weight on replace ---
{
  const c = cfg([{ name: 'L', mode: 'replace', weight: 0.5, muted: false, clips: [{ param: PARAM, start: 10, end: 20 }] }]);
  check('replace weight 0.5 blends halfway (4 -> 0.8 gives 2.4)', near(valueAt(c, 12), 2.4));
}

// --- add: deviation from the authored value ---
{
  const c = cfg([{ name: 'L', mode: 'add', weight: 1, muted: false, clips: [{ param: PARAM, start: 10, end: 20 }] }], 2);
  check('add: base 4 + (clip 0.8 - authored 2) = 2.8', near(valueAt(c, 12), 2.8));
}

// --- multiply: ratio to the authored value, weight toward 1 ---
{
  const c1 = cfg([{ name: 'L', mode: 'multiply', weight: 1, muted: false, clips: [{ param: PARAM, start: 10, end: 20 }] }], 2);
  check('multiply weight 1: base 4 * (0.8/2) = 1.6', near(valueAt(c1, 12), 1.6));
  const c2 = cfg([{ name: 'L', mode: 'multiply', weight: 0.5, muted: false, clips: [{ param: PARAM, start: 10, end: 20 }] }], 2);
  check('multiply weight 0.5: factor 0.7 -> 2.8', near(valueAt(c2, 12), 2.8));
  const c0 = cfg([{ name: 'L', mode: 'multiply', weight: 1, muted: false, clips: [{ param: PARAM, start: 10, end: 20 }] }], 0);
  check('multiply with authored 0 drops the clip with a reason', near(valueAt(c0, 12), 4) && reasons(c0, 12).includes('multiply-base-zero'));
}

// --- application order: later layer wins under replace ---
{
  const c = cfg([
    { name: 'A', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 20 }] },
    { name: 'B', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 20 }] },
  ]);
  // Both clips map T=10 to track time 5 (value 2); order is
  // observable through a following add layer instead.
  const c2 = cfg([
    { name: 'A', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 10, end: 20 }] },
    { name: 'B', mode: 'add', weight: 1, muted: false, clips: [{ param: PARAM, start: 10, end: 20 }] },
  ], 2);
  check('order: replace to 0.8 then add deviation -1.2 -> clamped 0', near(valueAt(c2, 12), 0));
}

// --- muted layer: no effect, no problem ---
{
  const c = cfg([{ name: 'L', mode: 'replace', weight: 1, muted: true, clips: [{ param: PARAM, start: 10, end: 20 }] }]);
  const r = PC.resolveParamCurves(c, 12);
  check('muted layer contributes nothing and reports no problem', near(r.config[PARAM], 4) && r.problems.length === 0);
}

// --- document-level reasons ---
{
  const noTrack = cfg([{ name: 'L', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 5 }] }], 2, []);
  check('clip without a base track: clip-track-not-found', reasons(noTrack, 2).includes('clip-track-not-found'));
  const badWindow = cfg([{ name: 'L', mode: 'replace', weight: 1, muted: false, clips: [{ param: PARAM, start: 5, end: 5 }] }]);
  check('clip with end <= start: clip-window-invalid', reasons(badWindow, 2).includes('clip-window-invalid'));
  const badMode = cfg([{ name: 'L', mode: 'bounce', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 5 }] }]);
  check('unknown mode drops the layer: layer-mode-invalid', reasons(badMode, 2).includes('layer-mode-invalid') && near(valueAt(badMode, 2), 0.8));
  const overlap = cfg([{
    name: 'L', mode: 'replace', weight: 1, muted: false,
    clips: [{ param: PARAM, start: 0, end: 10 }, { param: PARAM, start: 5, end: 15 }],
  }]);
  const d = PC.parseParamCurveDocument(overlap.gpgpuParamCurves);
  check('same-layer overlap: later clip dropped, first wins',
    d.problems.some((p) => p.reason === 'clip-overlap-in-layer') && d.layers[0].clips.length === 1);
}

// --- caps ---
{
  const manyLayers = Array.from({ length: 17 }, (_, i) => ({ name: `L${i}`, mode: 'replace', weight: 1, muted: true, clips: [] }));
  const d = PC.parseParamCurveDocument(doc(manyLayers));
  check('layer cap 16 with layer-cap-exceeded', d.layers.length === 16 && d.problems.some((p) => p.reason === 'layer-cap-exceeded'));
  const manyClips = Array.from({ length: 33 }, (_, i) => ({ param: PARAM, start: i, end: i + 0.5 }));
  const d2 = PC.parseParamCurveDocument(doc([{ name: 'L', mode: 'replace', weight: 1, muted: false, clips: manyClips }]));
  check('clip cap 32 with clip-cap-exceeded', d2.layers[0].clips.length === 32 && d2.problems.some((p) => p.reason === 'clip-cap-exceeded'));
}

// --- final clamp to the catalog range ---
{
  const c = cfg([{ name: 'L', mode: 'add', weight: 1, muted: false, clips: [{ param: PARAM, start: 0, end: 10 }] }], 2);
  check('composition clamps to the catalog max (3.96 + (3.96-2) -> 5)', near(valueAt(c, 9.9), 5));
}

// --- serialization ---
{
  const layers = [{ name: 'L', mode: 'add', weight: 0.5, muted: false, clips: [{ param: PARAM, start: 1, end: 3 }] }];
  const s = PC.serializeParamCurveDocument([track], layers);
  const back = PC.parseParamCurveDocument(s);
  check('document round trip keeps tracks and layers',
    back.tracks.length === 1 && back.layers.length === 1 && back.layers[0].clips.length === 1 && back.problems.length === 0);
  check('empty document serializes to empty', PC.serializeParamCurveDocument([], []) === '');
  const layersOnly = PC.serializeParamCurveDocument([], layers);
  check('layers-only document still serializes', layersOnly !== '' && PC.parseParamCurveDocument(layersOnly).layers.length === 1);
}

console.log(`param-layers: PASS ${pass} / FAIL ${fail}`);
if (fail > 0) process.exit(1);
