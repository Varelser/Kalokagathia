// Layer-1 test: WP27 opacity channel — the geometry
// scalar multiplies the shared opacity (identity at the
// default), the map luma twin samples bilinear luminance,
// the fragment's map variant stands only with the option
// (the stock string stays untouched), and the custom
// splice follows the variant's tail anchor.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'wp27-opacity-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.wp27-opacity-entry.ts'), `
export {
  resolveGeomOpacityScalar, opacityMapActive, sampleOpacityMapLuma,
} from '${ROOT}/lib/opacityMap';
export { buildGeomFragShader, buildGeomFrag, GEOM_FRAG } from '${ROOT}/components/gpgpuShaderVolumes';
export { opacityMapVariantOn } from '${ROOT}/components/useGpgpuDrawAssets';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.wp27-opacity-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ── Scalar ─────────────────────────────────────────────
{
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuGeomOpacity === 1 && d.gpgpuOpacityMapSource === '', 'the defaults are the identity (scalar 1, no map)');
  ok(near(M.resolveGeomOpacityScalar(d), d.gpgpuOpacity), 'at the default the supplied opacity is the shared opacity exactly');
  ok(near(M.resolveGeomOpacityScalar({ gpgpuOpacity: 0.7, gpgpuGeomOpacity: 0.5 }), 0.35), 'the per-system scalar multiplies the shared opacity');
  ok(M.resolveGeomOpacityScalar({ gpgpuOpacity: 2, gpgpuGeomOpacity: 1 }) === 1, 'the factors clamp to [0, 1]');
}

// ── Map: active + the luma twin ────────────────────────
{
  ok(!M.opacityMapActive({ gpgpuOpacityMapSource: '' }) && M.opacityMapActive({ gpgpuOpacityMapSource: 'data:image/png;base64,x' }),
    'the map is active exactly while a source is set');
  ok(M.opacityMapVariantOn({ gpgpuOpacityMapSource: 'data:x' }) === true && M.opacityMapVariantOn({ gpgpuOpacityMapSource: '' }) === false,
    'the variant predicate follows the source');
  // 2x2 RGBA: black, white / red, green.
  const data = new Uint8Array([
    0, 0, 0, 255, 255, 255, 255, 255,
    255, 0, 0, 255, 0, 255, 0, 255,
  ]);
  ok(near(M.sampleOpacityMapLuma(data, 2, 2, 0, 0), 0), 'black samples to 0');
  ok(near(M.sampleOpacityMapLuma(data, 2, 2, 1, 0), 1), 'white samples to 1');
  ok(near(M.sampleOpacityMapLuma(data, 2, 2, 0, 1), 0.2126), 'red samples to its luminance weight');
  const center = M.sampleOpacityMapLuma(data, 2, 2, 0.5, 0.5);
  ok(near(center, (0 + 1 + 0.2126 + 0.7152) / 4, 1e-6), 'the centre is the bilinear blend of the four luminances');
  ok(M.sampleOpacityMapLuma(new Uint8Array(0), 0, 0, 0.5, 0.5) === 1, 'an empty map reads as the identity');
}

// ── Shader variant ─────────────────────────────────────
{
  const stock = M.buildGeomFragShader();
  ok(stock === M.GEOM_FRAG && !stock.includes('uOpacityMap'), 'the stock fragment is unchanged and declares no map sampler');
  const variant = M.buildGeomFragShader({ opacityMap: true });
  ok(variant.includes('uniform sampler2D uOpacityMap;'), 'the variant declares the map sampler');
  ok(variant.includes('kaloOpacityMapFactor') && variant.includes('uOpacity * vDensityMul * kaloOpacityMapFactor'),
    'the variant multiplies the final alpha by the map factor');
  ok(variant.includes('vWorldPos.xy * 0.5 + 0.5'), 'the map is sampled at the world XY projection');
  const spliced = M.buildGeomFrag('    col *= 0.5;', { opacityMap: true });
  ok(spliced.includes('col *= 0.5;') && spliced.indexOf('col *= 0.5;') < spliced.indexOf('kaloOpacityMapFactor);'),
    'the custom splice lands before the variant tail');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
