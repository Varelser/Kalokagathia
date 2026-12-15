// Key registry C machinery (palette search) + G (uniform
// codegen). Ports the Phase 1B palette cases and the Phase 1C
// codegen cases (layout rules, self-consistency, pack/readback
// roundtrip, vec3 greedy fill, array vec4 packing, declaration
// order). The palette UI connection and codegen adoption for
// new blocks are separate later steps.
// Run: node scripts/key-registry-palette-codegen.test.mjs
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'key-registry-palette-codegen-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { KEY_REGISTRY } from './lib/keyRegistry/index.ts';
      export { buildSearchIndex, searchPalette } from './lib/keyRegistry/palette.ts';
      export { layoutBlock, emitWgsl, emitPackerTs, layoutDeclarationOrder } from './lib/keyRegistry/uniformCodegen.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ---- palette (Phase 1B cases + current-registry checks) ----
const idx = M.buildSearchIndex(M.KEY_REGISTRY);
check('index covers every key', idx.length === M.KEY_REGISTRY.length);
check('palette finds gpgpuCount', M.searchPalette(idx, 'gpgpuCount').some((x) => x.key === 'gpgpuCount'));
check('palette empty query returns nothing', M.searchPalette(idx, '').length === 0);
check('palette finds the liquid keys', M.searchPalette(idx, 'liquid').some((x) => x.key === 'gpgpuLiquidEnabled'));
{
  const hits = M.searchPalette(idx, 'gpgpu');
  check('key-prefix hits outrank substring hits', hits.length > 1 && hits[0].score >= hits[hits.length - 1].score);
  check('results are capped by the limit', M.searchPalette(idx, 'gpgpu', 5).length === 5);
}

// ---- uniform codegen (Phase 1C cases) ----
const BLOCKS = {
  FluidUniforms: [['dt', 'f32'], ['gravity', 'vec3f'], ['radius', 'f32'], ['iterations', 'u32'], ['boundsMin', 'vec3f'], ['boundsMax', 'vec3f'], ['restDensity', 'f32']],
  DemUniforms: [['dt', 'f32'], ['gravity', 'vec3f'], ['stiffness', 'f32'], ['damping', 'f32'], ['friction', 'f32'], ['cellSize', 'f32'], ['gridOrigin', 'vec3f'], ['steps', 'i32']],
};
for (const [block, pairs] of Object.entries(BLOCKS)) {
  const fields = pairs.map(([name, wgslType]) => ({ name, wgslType }));
  const gen = M.layoutBlock(block, fields);
  let ok = gen.totalSize % 16 === 0;
  const sortedByOff = [...gen.members].sort((a, b) => a.offset - b.offset);
  for (let i = 0; i < sortedByOff.length; i++) {
    const m = sortedByOff[i];
    if (m.offset % m.align !== 0) ok = false;
    if (i && sortedByOff[i - 1].offset + sortedByOff[i - 1].size > m.offset) ok = false;
  }
  check(`${block} layout rules`, ok);
  const recheck = M.layoutDeclarationOrder(gen.members.map((m) => ({ name: m.name, wgslType: m.wgslType })));
  check(`${block} offset map self-consistent`,
    recheck.members.every((m, i) => m.offset === gen.members[i].offset) && recheck.totalSize === gen.totalSize);
  const packerSrc = M.emitPackerTs(gen).replace('export function', 'function');
  const pack = new Function(`${packerSrc}; return pack${block};`)();
  const values = {};
  gen.members.forEach((m, i) => { values[m.name] = m.wgslType === 'f32' ? i + 0.25 : m.wgslType.startsWith('vec') ? [i + 0.5, i + 1.5, i + 2.5].slice(0, Number(m.wgslType[3])) : i + 1; });
  const dv = pack(values);
  let rt = true;
  for (const m of gen.members) {
    if (m.wgslType === 'f32' && dv.getFloat32(m.offset, true) !== Math.fround(values[m.name])) rt = false;
    if (m.wgslType === 'u32' && dv.getUint32(m.offset, true) !== values[m.name]) rt = false;
    if (m.wgslType === 'i32' && dv.getInt32(m.offset, true) !== values[m.name]) rt = false;
    if (m.wgslType.startsWith('vec')) {
      const n = Number(m.wgslType[3]);
      for (let i = 0; i < n; i++) if (dv.getFloat32(m.offset + i * 4, true) !== Math.fround(values[m.name][i])) rt = false;
    }
  }
  check(`${block} pack/readback roundtrip`, rt);
  check(`${block} WGSL emission names the struct`, M.emitWgsl(gen).startsWith(`struct ${block} {`));
}
{
  const v = M.layoutBlock('VecTest', [{ name: 'a', wgslType: 'vec3f' }, { name: 's', wgslType: 'f32' }, { name: 'b', wgslType: 'vec4f' }]);
  const va = v.members.find((m) => m.name === 'a');
  const vs = v.members.find((m) => m.name === 's');
  check('vec3 greedy fill (pinned case)', va.offset === 16 && vs.offset === 28 && v.totalSize === 32,
    `a=${va.offset} s=${vs.offset} total=${v.totalSize}`);
}
{
  const arr = M.layoutBlock('ArrTest', [{ name: 'curve', arrayOf: 'f32', count: 36 }]);
  check('array vec4 pack (pinned case)', arr.members[0].wgslType === 'array<vec4<f32>, 9>' && arr.members[0].size === 144);
}
{
  const fields = [{ name: 'x', wgslType: 'f32' }, { name: 'v', wgslType: 'vec3f' }, { name: 'n', wgslType: 'u32' }];
  const decl = M.layoutBlock('DeclTest', fields, { order: 'declaration' });
  const naive = M.layoutDeclarationOrder(fields);
  check('declaration order matches the naive layout (plan A)',
    decl.members.every((m, i) => m.offset === naive.members[i].offset) && decl.totalSize === naive.totalSize);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
