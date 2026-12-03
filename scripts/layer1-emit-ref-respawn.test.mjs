// EMIT-REF stage 2 (respawn supply) — the combine
// function's bake alignment, the stands predicate, the
// shader precedence pins (element cloud over shape law,
// element cloud over pool cloud, path over element cloud,
// distribution never on a cloud point) and the wiring pins.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'emit-ref2-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.emit-ref2-entry.ts'), `
export { parseEmitterList, serializeEmitterList, resolveEmitterList, emitterIndexForIndex, emitterRefSourceStands } from '${ROOT}/lib/gpgpuEmitterList';
export { buildEmitterSourceClouds, combineEmitterSourceClouds } from '${ROOT}/lib/gpgpuEmitterSource';
export { buildPositionFragment } from '${ROOT}/components/gpgpuShaderSimulationPosition';
export { serializeCurveAsset } from '${ROOT}/lib/gpgpuCurveAssets';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({ entryPoints: [join(ROOT, 'scripts/.emit-ref2-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };

const EL = (over) => ({
  shape: 'sphere', respawnShape: 'auto', pos: [0, 0, 0], rot: [0, 0, 0], scale: 1,
  velMode: 'cube', velDir: [0, 1, 0], velSpeed: 2, velSpread: 0.5,
  weight: 1, lightUnit: 1, weightFromLight: false, ...over,
});
const cfg = (elements, over = {}) => ({ ...M.APP_STATE_DEFAULT_GPGPU, ...over, gpgpuEmitters: M.serializeEmitterList(elements) });
const TEX = 16; // 16x16 pool
const COUNT = TEX * TEX;
const OPTS = { count: COUNT, seed: 7, bounceRadius: 10, bitmap: { threshold: 0.45, depth: 0.65, invert: false }, bitmapWorldScale: 4.8 };
const curveData = M.serializeCurveAsset({
  v: 1,
  curves: [{ name: 'spine', closed: false, anchors: [{ p: [-2, 0, 0], in: [0, 0, 0], out: [0, 0, 0] }, { p: [2, 0, 0], in: [0, 0, 0], out: [0, 0, 0] }] }],
});

// ── The stands predicate ─────────────────────────────────
{
  ok(M.emitterRefSourceStands(cfg([EL({})])) === false, 'a shape-only list does not stand the supply');
  ok(M.emitterRefSourceStands(cfg([EL({}), EL({ srcKind: 'line', srcRef: 'spine' })])) === true, 'one referencing element stands it');
  ok(M.emitterRefSourceStands({ ...M.APP_STATE_DEFAULT_GPGPU, gpgpuEmitters: '' }) === false, 'no list, no supply');
}

// ── Combine: alignment with the bake's walk ──────────────
{
  const config = cfg([EL({}), EL({ srcKind: 'line', srcRef: 'spine' })], { gpgpuCurveAssets: curveData });
  const resolution = M.resolveEmitterList(config);
  const { clouds, issues } = M.buildEmitterSourceClouds(config, resolution, { curveData }, OPTS);
  ok(issues.length === 0 && clouds[0] === null && !!clouds[1], 'fixture: element 0 has no cloud, element 1 (line) does');
  const combined = M.combineEmitterSourceClouds(resolution, clouds, TEX);
  ok(!!combined && combined.length === COUNT * 4, 'combined is one pool-sized RGBA array');
  let aligned = true;
  let flagged = 0;
  for (let i = 0; i < COUNT; i++) {
    const el = M.emitterIndexForIndex(resolution.emitters, i, TEX);
    if (el === 1) {
      flagged++;
      if (combined[i * 4 + 3] !== 1) aligned = false;
      if (combined[i * 4] !== clouds[1][i * 4] || combined[i * 4 + 1] !== clouds[1][i * 4 + 1] || combined[i * 4 + 2] !== clouds[1][i * 4 + 2]) aligned = false;
    } else if (combined[i * 4 + 3] !== 0) {
      aligned = false;
    }
  }
  ok(aligned, 'each particle carries its own element cloud point + flag, others are flag 0');
  ok(flagged > 0 && flagged < COUNT, 'both elements own some particles');
  const again = M.combineEmitterSourceClouds(resolution, clouds, TEX);
  ok(again.every((v, i) => v === combined[i]), 'the combine is deterministic');
  ok(M.combineEmitterSourceClouds(resolution, [null, null], TEX) === null, 'no clouds at all returns null (the supply does not stand)');
}

// ── Shader pins ──────────────────────────────────────────
{
  const count = (frag) => (frag.match(/uniform\s+sampler(2D|3D)\s+/g) || []).length;
  const listOnly = M.buildPositionFragment({ emitterList: true });
  ok(!listOnly.includes('uEmitRefCloudTex'), 'list variant without references has no supply sampler');
  const listRef = M.buildPositionFragment({ emitterList: true, emitterRefCloud: true });
  ok(listRef.includes('uniform sampler2D uEmitRefCloudTex;'), 'reference variant declares the supply sampler');
  ok(listRef.includes('if (emRef.a > 0.5) {'), 'the cloud branch opens the placement');
  ok(listRef.includes('pos = emRef.xyz;'), 'the cloud point replaces the law');
  ok(listRef.indexOf('pos = emRef.xyz;') < listRef.indexOf('pos = emT0.xyz + mat3(emT1.xyz, emT2.xyz, emT3.xyz) * pos;'), 'the cloud point lands before the element transform');
  ok(count(listRef) <= 16, `reference list variant stays within the floor (got ${count(listRef)})`);
  const cloudRef = M.buildPositionFragment({ emitterList: true, emitterRefCloud: true, emitterCloud: true });
  ok(cloudRef.includes('if (emRefC.a > 0.5) pos = emRefC.xyz;'), 'the element cloud supersedes the pool cloud');
  const pathRef = M.buildPositionFragment({ emitterList: true, emitterRefCloud: true, emitterPath: true });
  ok(!pathRef.includes('emRefC'), 'the path source keeps its precedence (no override)');
  const distRef = M.buildPositionFragment({ emitterList: true, emitterRefCloud: true, emitDistribution: true });
  ok(distRef.includes('if (emRef.a <= 0.5) pos = kaloDistApply(pos, uBounceRadius);'), 'the distribution never applies to a cloud point');
  const distPlain = M.buildPositionFragment({ emitterList: true, emitDistribution: true });
  ok(distPlain.includes('pos = kaloDistApply(pos, uBounceRadius);') && !distPlain.includes('emRef.a <='), 'the plain list distribution is unchanged');
}

// ── Wiring pins ──────────────────────────────────────────
{
  const runtime = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
  ok(runtime.includes('combineEmitterSourceClouds(emitListResolution, emitSourceClouds, texSize)'), 'the runtime combines the clouds at the bake');
  ok(runtime.includes('emitRefCloudTexRef'), 'the runtime publishes the combined texture ref');
  const passes = readFileSync(join(ROOT, 'components/gpgpuSimulationPasses.ts'), 'utf8');
  ok(passes.includes('emitRefCloudTex?: THREE.Texture | null;'), 'the passes args carry the supply');
  ok(passes.includes('posSimMat.uniforms.uEmitRefCloudTex.value = args.emitRefCloudTex ?? null;'), 'the passes fill the uniform');
  const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  ok(scene.includes('emitRefCloudTex: emitRefCloudTexRef.current,'), 'the scene hands the texture to the passes');
  const assets = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
  ok(assets.includes('emitterRefCloud: emitterRefSourceStands(config)'), 'the assets stand the variant from the predicate');
}

console.log(`emit-ref-respawn: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
