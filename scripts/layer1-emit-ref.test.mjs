// Layer-1 test: emitter source references (EMIT-REF) —
// element reference fields (parse / round-trip / defaults),
// the per-kind sampling (surface / line / text / texture)
// and its determinism, the failure surfacing (issues, never
// a silent drop), and the bake wiring (per-element clouds
// supersede the pool cloud; all-null sources reproduce the
// legacy bake).
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'emit-ref-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.emit-ref-entry.ts'), `
export { parseEmitterList, serializeEmitterList, resolveEmitterList } from '${process.cwd()}/lib/gpgpuEmitterList';
export { buildEmitterSourceClouds } from '${process.cwd()}/lib/gpgpuEmitterSource';
export { buildGpgpuInitialData } from '${process.cwd()}/lib/gpgpuInitialData';
export { serializeCurveAsset } from '${process.cwd()}/lib/gpgpuCurveAssets';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.emit-ref-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};

const EL = (over) => ({
  shape: 'sphere', respawnShape: 'auto', pos: [0, 0, 0], rot: [0, 0, 0], scale: 1,
  velMode: 'cube', velDir: [0, 1, 0], velSpeed: 2, velSpread: 0.5,
  weight: 1, lightUnit: 1, weightFromLight: false, ...over,
});
const cfg = (elements, over = {}) => ({ ...M.APP_STATE_DEFAULT_GPGPU, ...over, gpgpuEmitters: M.serializeEmitterList(elements) });
const OPTS = { count: 256, seed: 7, bounceRadius: 10, bitmap: { threshold: 0.45, depth: 0.65, invert: false }, bitmapWorldScale: 4.8 };

const curveData = M.serializeCurveAsset({
  v: 1,
  curves: [
    { name: 'spine', closed: false, anchors: [{ p: [-2, 0, 0], in: [0, 0, 0], out: [0, 0, 0] }, { p: [2, 0, 0], in: [0, 0, 0], out: [0, 0, 0] }] },
    { name: 'glyph', closed: false, anchors: [{ p: [0, -1, 0], in: [0, 0, 0], out: [0, 0, 0] }, { p: [0, 1, 0], in: [0, 0, 0], out: [0, 0, 0] }] },
  ],
});
const OBJ = ['v -1 -1 -1', 'v 1 -1 -1', 'v 0 1 -1', 'v 0 0 1', 'f 1 2 3', 'f 1 2 4', 'f 2 3 4', 'f 1 3 4'].join('\n');

// ── Parse / round-trip ─────────────────────────────────
{
  const [el] = M.parseEmitterList(JSON.stringify([EL({ srcKind: 'line', srcRef: 'spine' })]));
  ok(el.srcKind === 'line' && el.srcRef === 'spine', 'the reference fields parse');
  const [bad] = M.parseEmitterList(JSON.stringify([EL({ srcKind: 'bogus', srcRef: 42 })]));
  ok(bad.srcKind === 'shape' && bad.srcRef === '', 'unknown kinds and non-string refs fall back to shape / empty');
  const [plain] = M.parseEmitterList(JSON.stringify([EL({})]));
  ok(plain.srcKind === 'shape' && plain.srcRef === '', 'unauthored references default to shape');
  const round = M.parseEmitterList(M.serializeEmitterList([EL({ srcKind: 'text', srcRef: 'glyph' })]));
  ok(round[0].srcKind === 'text' && round[0].srcRef === 'glyph', 'the reference round-trips');
}

// ── Sampling ───────────────────────────────────────────
{
  const c1 = cfg([EL({ srcKind: 'line', srcRef: 'spine' })]);
  const r1 = M.buildEmitterSourceClouds(c1, M.resolveEmitterList(c1), { curveData }, OPTS);
  ok(r1.clouds[0] !== null && r1.issues.length === 0, 'the line source samples');
  let onSegment = true;
  for (let j = 0; j < OPTS.count; j++) {
    const x = r1.clouds[0][j * 4];
    const y = r1.clouds[0][j * 4 + 1];
    const z = r1.clouds[0][j * 4 + 2];
    if (!(Math.abs(y) < 1e-6 && Math.abs(z) < 1e-6 && x >= -2 && x <= 2)) onSegment = false;
  }
  ok(onSegment, 'line samples lie on the referenced segment');
  const r2 = M.buildEmitterSourceClouds(c1, M.resolveEmitterList(c1), { curveData }, OPTS);
  ok(Buffer.from(r1.clouds[0].buffer).equals(Buffer.from(r2.clouds[0].buffer)), 'sampling is deterministic (byte-identical)');

  const cText = cfg([EL({ srcKind: 'text', srcRef: 'glyph' })]);
  const rText = M.buildEmitterSourceClouds(cText, M.resolveEmitterList(cText), { curveData }, OPTS);
  ok(rText.clouds[0] !== null && Math.abs(rText.clouds[0][0]) < 1e-6 && Math.abs(rText.clouds[0][2]) < 1e-6, 'the text source rides the outline asset (the glyph curve)');

  const cSurf = cfg([EL({ srcKind: 'surface' })]);
  const rSurf = M.buildEmitterSourceClouds(cSurf, M.resolveEmitterList(cSurf), { objText: OBJ }, OPTS);
  let inSphere = rSurf.clouds[0] !== null;
  if (inSphere) {
    for (let j = 0; j < OPTS.count; j++) {
      const d = Math.hypot(rSurf.clouds[0][j * 4], rSurf.clouds[0][j * 4 + 1], rSurf.clouds[0][j * 4 + 2]);
      if (!(d <= 10 + 1e-4)) inSphere = false;
    }
  }
  ok(inSphere, 'the surface source samples inside the bounce-radius frame');

  const grid = new Float32Array(16 * 16).fill(0.9);
  const cTex = cfg([EL({ srcKind: 'texture' })]);
  const rTex = M.buildEmitterSourceClouds(cTex, M.resolveEmitterList(cTex), { lumaMap: { data: grid, width: 16, height: 16 } }, OPTS);
  ok(rTex.clouds[0] !== null && rTex.issues.length === 0, 'the texture source samples from the density grid');
}

// ── Failure surfacing ──────────────────────────────────
{
  const cMissing = cfg([EL({ srcKind: 'line', srcRef: 'nope' })]);
  const rMissing = M.buildEmitterSourceClouds(cMissing, M.resolveEmitterList(cMissing), { curveData }, OPTS);
  ok(rMissing.clouds[0] === null && rMissing.issues.length === 1 && rMissing.issues[0].reason.includes('nope'),
    'an unknown curve name yields no cloud and a named issue (never a silent drop)');
  const cNoObj = cfg([EL({ srcKind: 'surface' })]);
  const rNoObj = M.buildEmitterSourceClouds(cNoObj, M.resolveEmitterList(cNoObj), { objText: '' }, OPTS);
  ok(rNoObj.clouds[0] === null && rNoObj.issues.length === 1, 'a missing mesh asset yields an issue');
  const cNoMap = cfg([EL({ srcKind: 'texture' })]);
  const rNoMap = M.buildEmitterSourceClouds(cNoMap, M.resolveEmitterList(cNoMap), { lumaMap: null }, OPTS);
  ok(rNoMap.clouds[0] === null && rNoMap.issues.length === 1, 'a missing density map yields an issue');
  const cAmb = cfg([EL({ srcKind: 'line', srcRef: '' })]);
  const rAmb = M.buildEmitterSourceClouds(cAmb, M.resolveEmitterList(cAmb), { curveData }, OPTS);
  ok(rAmb.clouds[0] === null && rAmb.issues.length === 1, 'an empty reference among several curves is reported ambiguous');
  const cShape = cfg([EL({})]);
  const rShape = M.buildEmitterSourceClouds(cShape, M.resolveEmitterList(cShape), {}, OPTS);
  ok(rShape.clouds[0] === null && rShape.issues.length === 0, 'shape elements need no cloud and raise no issue');
}

// ── Bake wiring ────────────────────────────────────────
{
  const c = cfg([EL({ srcKind: 'line', srcRef: 'spine' })]);
  const res = M.resolveEmitterList(c);
  const { clouds } = M.buildEmitterSourceClouds(c, res, { curveData }, { ...OPTS, count: 32 * 32 });
  const baked = M.buildGpgpuInitialData(32, 10, 'sphere', 7, 10, null, { emitterList: res.emitters, emitterSources: clouds });
  let onLine = true;
  for (let i = 0; i < 32 * 32; i++) {
    const y = baked.posData[i * 4 + 1];
    const z = baked.posData[i * 4 + 2];
    if (!(Math.abs(y) < 1e-5 && Math.abs(z) < 1e-5)) onLine = false;
  }
  ok(onLine, 'the bake places the element particles from its source cloud');
  const legacy = M.buildGpgpuInitialData(32, 10, 'sphere', 7, 10, null, { emitterList: res.emitters });
  const nullSources = M.buildGpgpuInitialData(32, 10, 'sphere', 7, 10, null, { emitterList: res.emitters, emitterSources: [null] });
  ok(Buffer.from(legacy.posData.buffer).equals(Buffer.from(nullSources.posData.buffer))
    && Buffer.from(legacy.velData.buffer).equals(Buffer.from(nullSources.velData.buffer)),
    'all-null sources reproduce the list bake bit for bit');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
