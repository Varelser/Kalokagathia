// Curve assets (path bundle): the versioned asset
// document's tolerant parse / serialize round trip, the
// cubic Bézier sampling (endpoints exact, a straight
// segment's arc length exact, closed curves wrap without
// duplicating the first point), the path asset resolution
// gaining curves as its fourth source (empty document =
// the legacy resolution), and the designer composition
// carrying the asset.
// Run: node scripts/layer1-path-curve-assets.test.mjs
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'layer1-path-curve-assets-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
await build({
  stdin: {
    contents: `
      export {
        CURVE_ASSET_FORMAT_VERSION, parseCurveAsset, serializeCurveAsset, cubicBezierPoint,
        sampleCurveToPoints, curveAssetPaths,
      } from './lib/gpgpuCurveAssets.ts';
      export { resolvePathAsset } from './lib/gpgpuPathAssets.ts';
      export {
        buildDesignerBlockModelFromConfig, designerBlockModelCurveAssets,
        designerBlockModelHasCurveAssets, designerBlockModelToConfigUpdates,
      } from './lib/designerBlocks.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const straight = {
  name: 'line', closed: false,
  anchors: [
    { p: [0, 0, 0], in: [0, 0, 0], out: [10, 0, 0] },
    { p: [30, 0, 0], in: [-10, 0, 0], out: [0, 0, 0] },
  ],
};

// -- parse / serialize ---------------------------------------------------------------------------
check('empty and garbage documents resolve to the empty asset',
  M.parseCurveAsset('').curves.length === 0 && M.parseCurveAsset('{broken').curves.length === 0
  && M.parseCurveAsset('{"v":1}').curves.length === 0);
check('the empty asset serializes to the empty key', M.serializeCurveAsset({ v: 1, curves: [] }) === '');
const doc = JSON.stringify({ v: 1, curves: [straight, { name: 'bad', anchors: 'nope' }, { name: 'one', anchors: [{ p: [1, 2] }] }] });
const parsed = M.parseCurveAsset(doc);
check('tolerant parse keeps usable curves and defaults z / handles',
  parsed.curves.length === 2 && parsed.curves[1].anchors[0].p[2] === 0
  && parsed.curves[1].anchors[0].in[0] === 0);
check('serialize / parse round-trips',
  JSON.stringify(M.parseCurveAsset(M.serializeCurveAsset({ v: 1, curves: [straight] })).curves)
  === JSON.stringify([straight]));

// -- sampling --------------------------------------------------------------------------------------
check('a Bézier segment starts and ends on its anchors',
  (() => {
    const pts = M.sampleCurveToPoints(straight);
    const first = pts[0];
    const last = pts[pts.length - 1];
    return approx(first.x, 0) && approx(first.y, 0) && approx(last.x, 30) && approx(last.y, 0);
  })());
check('the straight segment keeps every sample on the line',
  M.sampleCurveToPoints(straight).every((p) => approx(p.y, 0) && approx(p.z, 0)));
check('the midpoint of a symmetric curve is exact',
  (() => {
    const mid = M.cubicBezierPoint([0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0], 0.5);
    return approx(mid[0], 15) && approx(mid[1], 0);
  })());
check('a closed curve wraps without duplicating its first point',
  (() => {
    const tri = {
      name: 'tri', closed: true,
      anchors: [
        { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
        { p: [30, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
        { p: [15, 25, 0], in: [0, 0, 0], out: [0, 0, 0] },
      ],
    };
    const pts = M.sampleCurveToPoints(tri);
    const last = pts[pts.length - 1];
    return pts.length === 48 && !(approx(last.x, 0) && approx(last.y, 0));
  })());
check('a curve asset path list carries name / closed / points',
  (() => {
    const paths = M.curveAssetPaths(M.serializeCurveAsset({ v: 1, curves: [straight] }));
    return paths.length === 1 && paths[0].name === 'line' && paths[0].closed === false && paths[0].points.length === 17;
  })());

// -- path asset resolution --------------------------------------------------------------------------
const baseSlice = {
  gpgpuSteerSeekPath: '0,0,0;10,0,0',
  gpgpuSteerSeekPaths: '',
  gpgpuSteerSeekPathSvg: '',
  gpgpuSteerSeekPathSvgScale: 100,
  gpgpuSteerSeekPathSlot: -1,
  gpgpuCurveAssets: '',
};
check('an empty curve document keeps the legacy resolution',
  (() => {
    const r = M.resolvePathAsset(baseSlice);
    return r.paths.length === 1 && r.extended === false && r.paths[0].name === 'steer';
  })());
check('curves join as the fourth source with arc-length tables',
  (() => {
    const r = M.resolvePathAsset({ ...baseSlice, gpgpuCurveAssets: M.serializeCurveAsset({ v: 1, curves: [straight] }) });
    const curve = r.paths[1];
    return r.paths.length === 2 && r.extended === true && curve.name === 'line'
      && approx(curve.total, 30, 0.75) && curve.cum.length === curve.points.length && approx(curve.cum[0], 0);
  })());

// -- designer composition ----------------------------------------------------------------------------
check('the designer composition carries the curves both ways',
  (() => {
    const data = M.serializeCurveAsset({ v: 1, curves: [straight] });
    const model = M.buildDesignerBlockModelFromConfig({
      gpgpuParticleRules: '', gpgpuGroupsData: '', gpgpuCurveAssets: data,
    });
    return M.designerBlockModelHasCurveAssets(model)
      && M.designerBlockModelCurveAssets(model).length === 1
      && M.designerBlockModelToConfigUpdates(model).gpgpuCurveAssets === data;
  })());
check('a composition without curves leaves the key untouched',
  M.designerBlockModelToConfigUpdates(M.buildDesignerBlockModelFromConfig({
    gpgpuParticleRules: '', gpgpuGroupsData: '',
  })).gpgpuCurveAssets === undefined);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
