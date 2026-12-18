// FIX-R2-PBR-DOUBLELIGHT dedicated test.
//
// The defect: on the points draw's PBR variant, the direct
// light was applied twice. The PBR core (lib/gpgpuPbrMaterial
// .ts, kaloPbrShadeM) computes the direct light itself from
// the product light's own uniforms (uPbrLightPos /
// uPbrLightIntensity / uPbrLightRadius, fed from the
// gpgpuLight* keys), and the PBR apply chunk assigns its
// result to col. The stock fragment tail then multiplied col
// by vLightMul — the same light's multiplier, computed per
// particle in the vertex shader — a second application of
// the same direct light. (The geometry draw is unaffected:
// gpgpuShaderVolumes.ts carries no such multiplier.)
//
// The fix: the stock tail is split into the leading light
// block (DRAW_FRAG_TAIL_LIGHT) and the rest
// (DRAW_FRAG_TAIL_REST); DRAW_FRAG_TAIL is their
// concatenation, byte-identical to the stock tail. The PBR
// variant assembles with DRAW_FRAG_TAIL_PBR instead — an
// explanatory comment plus the rest, with the light block
// removed — so the direct light is applied exactly once,
// by the PBR core. Every other tail element (shadow,
// attribute brightness / colour drives, age fade, the stock
// output line) stays in place after the PBR application.
//
// Provenance: originally submitted 2026-12-04 (manifest
// 2026-12-04-FIX-R2-PBR-DOUBLELIGHT.md). The submitted test
// pinned buildDrawFrag({}) against the 2026-12-04 base tree;
// the shader has evolved since, so at landing (2026-12-17)
// the pin below was re-measured on the then-current pre-fix
// tree (mini, esbuild bundle of the real builder), and the
// apply-chunk marker follows the current chunk, which
// assigns col = kaloPbrShade(...) (the 2026-12-04 chunk
// called a kaloPbrApply( marker that no longer exists).
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'fix-r2-pbr-doublelight-entry.ts');
fs.writeFileSync(entry, `
export { buildDrawFrag } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderPoints.ts'))};
`);
const out = join(tmpdir(), 'fix-r2-pbr-doublelight-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const count = (hay, needle) => hay.split(needle).length - 1;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// buildDrawFrag({}) on the pre-fix tree at landing time
// (measured 2026-12-17 on mini; see the header note).
const STOCK_FRAG_SHA256 = '3675efb509019cda1c4993066cc552f7478637cbcd077f7f327e289bdb1b5fb6';

const plain = M.buildDrawFrag({});
const pbr = M.buildDrawFrag({ pbr: true });
const pbrLayerMat = M.buildDrawFrag({ pbr: true, layerMat: true });

// ── The legacy path is untouched ───────────────────────
ok('non-PBR fragment keeps the light multiply exactly once',
  count(plain, 'col *= vLightMul;') === 1);
ok('non-PBR fragment is byte-identical to the pre-fix assembly (sha256 pin)',
  sha256(plain) === STOCK_FRAG_SHA256);

// ── The PBR path applies the direct light once ─────────
ok('PBR fragment carries no vLightMul multiply (no second application)',
  count(pbr, 'col *= vLightMul;') === 0);
ok('PBR fragment carries the PBR apply chunk (kaloPbrShade)',
  pbr.includes('kaloPbrShade('));
ok('the PBR application precedes the remaining tail multiplies',
  pbr.indexOf('kaloPbrShade(') >= 0 && pbr.indexOf('kaloPbrShade(') < pbr.indexOf('col *= vShadowMul;'));

// ── The rest of the tail survives on the PBR path ──────
ok('PBR fragment keeps the shadow multiply', pbr.includes('col *= vShadowMul;'));
ok('PBR fragment keeps the attribute brightness multiply', pbr.includes('col *= vAttrBright;'));
ok('PBR fragment keeps the attribute colour multiply', pbr.includes('col *= vAttrColor;'));
ok('PBR fragment keeps the age fade', pbr.includes('ageFade'));
ok('PBR fragment keeps the stock output line', pbr.includes('gl_FragColor'));

// ── The layer-material PBR form is fixed the same way ──
ok('PBR + layerMat fragment carries no vLightMul multiply',
  count(pbrLayerMat, 'col *= vLightMul;') === 0);

// ── The geometry draw never had the multiplier ─────────
const volumes = fs.readFileSync(join(ROOT, 'components/gpgpuShaderVolumes.ts'), 'utf8');
ok('geometry shader source carries no vLightMul', !volumes.includes('vLightMul'));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
