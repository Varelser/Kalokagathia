// FIX-COLUMNSUPPLY-CURVEASSETS-SIGNATURE: the column
// supply's cache signature and the merged supply's plan
// signature both omitted gpgpuCurveAssets, the path asset's
// fourth source. A curve-only edit (the curve editor window
// commits that key alone) therefore left getColumnSupply
// returning the pre-edit supply object — stale packed path
// sections, stale path count / offsets, stale layout —
// while resolvePathAsset (whose own cache keys on the
// document) and every consumer built on it resolved fresh,
// and resolveMergedSupplyPlan kept returning the pre-edit
// plan geometry. This test pins the turnover: a curve-only
// change must rebuild the supply and the plan; an unchanged
// config must keep hitting the cache.
// Run: node scripts/fix-columnsupply-curveassets-signature.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fixcscs-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { getColumnSupply, resolvePathAsset } from './lib/gpgpuPathAssets.ts';
      export { resolveMergedSupplyPlan } from './lib/gpgpuMergedSupply.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { getColumnSupply, resolvePathAsset, resolveMergedSupplyPlan, APP_STATE_DEFAULT_GPGPU } = lib;

const base = { ...APP_STATE_DEFAULT_GPGPU };
const cfg = (patch) => ({ ...base, ...patch });
const LIVE = JSON.stringify([{ id: 'k1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } }]);
const INSTANCES = JSON.stringify([
  { kind: 'vortex', pos: [10, 0, 0], radius: 100, strength: 2, tilt: 0 },
  { kind: 'well', pos: [-20, 5, 0], radius: 60, strength: 1 },
]);
const JSON_PATH = '[{"name":"long","points":[[0,0,0],[10,0,0],[20,0,0],[30,0,0],[40,0,0],[50,0,0],[60,0,0],[70,0,0],[80,0,0],[90,0,0],[100,0,0],[110,0,0]]}]';
const curveDoc = (curves) => JSON.stringify({ v: 1, curves });
const STRAIGHT = (y) => ({
  name: 'line', closed: false,
  anchors: [
    { p: [0, y, 0], in: [0, 0, 0], out: [10, 0, 0] },
    { p: [30, y, 0], in: [-10, 0, 0], out: [0, 0, 0] },
  ],
});
const CURVE_A = curveDoc([STRAIGHT(0)]);
const CURVE_B = curveDoc([STRAIGHT(50)]);
const CURVE_A_RENAMED = curveDoc([{ ...STRAIGHT(0), name: 'renamed' }]);

const pointAt = (supply, pathIndex, pointIndex = 0) => {
  const data = supply.texture.image.data;
  const a = (supply.pointsBase + supply.pathPointOffsets[pathIndex] + pointIndex) * 4;
  return { x: data[a], y: data[a + 1], z: data[a + 2], w: data[a + 3] };
};

// ── 0. Fixture sanity ───────────────────────────────────────
{
  const r = resolvePathAsset(cfg({ gpgpuCurveAssets: CURVE_A }));
  check('0 fixture: one curve resolves to one 17-point path',
    r.paths.length === 1 && r.paths[0].points.length === 17 && r.extended === true);
}

// ── 1. Cache behaviour is preserved ─────────────────────────
{
  const c = cfg({ gpgpuFieldInstances: INSTANCES, gpgpuCurveAssets: CURVE_A });
  const s1 = getColumnSupply(c);
  const s2 = getColumnSupply(c);
  check('1 unchanged config keeps hitting the supply cache', s1 !== null && s1 === s2);
  const p1 = resolveMergedSupplyPlan(cfg({ gpgpuParticleRulesLive: LIVE, gpgpuFieldInstances: INSTANCES, gpgpuCurveAssets: CURVE_A }), 128);
  const p2 = resolveMergedSupplyPlan(cfg({ gpgpuParticleRulesLive: LIVE, gpgpuFieldInstances: INSTANCES, gpgpuCurveAssets: CURVE_A }), 128);
  check('1 unchanged config keeps hitting the plan cache', p1 !== null && p1 === p2);
}

// ── 2. Content turnover (paths already stand) ───────────────
{
  const cA = cfg({ gpgpuSteerSeekPaths: JSON_PATH, gpgpuCurveAssets: CURVE_A });
  const sA = getColumnSupply(cA);
  check('2 setup: JSON path + curve pack as two paths',
    sA !== null && sA.pathCount === 2 && pointAt(sA, 1).y === 0);
  const cB = cfg({ gpgpuSteerSeekPaths: JSON_PATH, gpgpuCurveAssets: CURVE_B });
  const sB = getColumnSupply(cB);
  check('2 curve-only edit rebuilds the supply object', sB !== null && sB !== sA);
  check('2 rebuilt supply packs the edited curve (path 1 starts at y=50)',
    sB !== null && sB.pathCount === 2 && pointAt(sB, 1).y === 50,
    sB ? `y=${pointAt(sB, 1).y}` : 'no supply');
  check('2 the untouched JSON path keeps its packed points',
    sB !== null && pointAt(sB, 0).x === 0 && pointAt(sB, 0, 11).x === 110);
}

// ── 3. Layout-class turnover (curves the only path source) ──
{
  const cF = cfg({ gpgpuFieldInstances: INSTANCES });
  const sF = getColumnSupply(cF);
  check('3 setup: fields only — B1 layout, no path sections',
    sF !== null && sF.pathCount === 0 && sF.headersBase === 0);
  const cFC = cfg({ gpgpuFieldInstances: INSTANCES, gpgpuCurveAssets: CURVE_A });
  const sFC = getColumnSupply(cFC);
  check('3 adding the first curve rebuilds the supply object', sFC !== null && sFC !== sF);
  check('3 rebuilt supply stands in the path layout (pathCount 1, taller, headers at 512)',
    sFC !== null && sFC.pathCount === 1 && sFC.height > sF.height && sFC.headersBase === 512,
    sFC ? `pathCount=${sFC.pathCount} height=${sFC.height} headers=${sFC.headersBase}` : 'no supply');
  check('3 the packed curve starts at the origin', sFC !== null && pointAt(sFC, 0).x === 0 && pointAt(sFC, 0).y === 0);
  const sBack = getColumnSupply(cF);
  check('3 removing the curve returns the B1-layout values',
    sBack !== null && sBack.pathCount === 0 && sBack.height === sF.height && sBack.headersBase === 0);
}

// ── 4. Merged plan geometry turnover ────────────────────────
{
  // A texSize distinct from check 1's: the plan cache is a
  // single entry keyed by signature + texSize, and check 1's
  // curve config must not share this section's entry.
  const T = 256;
  const cP = cfg({ gpgpuParticleRulesLive: LIVE, gpgpuFieldInstances: INSTANCES });
  const plan1 = resolveMergedSupplyPlan(cP, T);
  const supply1 = getColumnSupply(cP);
  check('4 setup: plan stands on the B1 supply geometry',
    plan1 !== null && supply1 !== null && plan1.texelCount === supply1.width * supply1.height);
  const cPC = cfg({ gpgpuParticleRulesLive: LIVE, gpgpuFieldInstances: INSTANCES, gpgpuCurveAssets: CURVE_A });
  const plan2 = resolveMergedSupplyPlan(cPC, T);
  const supply2 = getColumnSupply(cPC);
  check('4 curve-only edit rebuilds the plan object', plan2 !== null && plan2 !== plan1);
  check('4 rebuilt plan follows the taller supply geometry',
    plan2 !== null && supply2 !== null && plan2.texelCount === supply2.width * supply2.height
    && plan2.texelCount > plan1.texelCount,
    plan2 ? `texelCount=${plan2.texelCount}` : 'no plan');
}

// ── 5. Document-string ingredient (design consistency) ──────
{
  const cA = cfg({ gpgpuSteerSeekPaths: JSON_PATH, gpgpuCurveAssets: CURVE_A });
  const sA = getColumnSupply(cA);
  const cR = cfg({ gpgpuSteerSeekPaths: JSON_PATH, gpgpuCurveAssets: CURVE_A_RENAMED });
  const sR = getColumnSupply(cR);
  check('5 a name-only document change turns the cache over (document-string ingredient)',
    sR !== null && sR !== sA);
  check('5 but packs byte-identical path sections',
    sR !== null && sA !== null
    && pointAt(sR, 1).y === pointAt(sA, 1).y && sR.pathCount === sA.pathCount
    && sR.pathPointOffsets.join(',') === sA.pathPointOffsets.join(','));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
