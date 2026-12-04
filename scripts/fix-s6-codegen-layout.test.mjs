/**
 * FIX-S6-CODEGEN — uniformCodegen の3欠陥の修正を検証する。
 * #2 layoutBlock の vec3 ギャップ埋めが 'declaration' 指定時も宣言順を
 *    壊していた (layoutDeclarationOrder と食い違う)。
 * #3 emitPackerTs に mat4x4f 分岐が無く TODO に落ちて行列がゼロのまま。
 *    layoutDeclarationOrder は未知型で TypeError を起こしていた。
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.fix-s6-codegen-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.fix-s6-codegen-bundle.mjs');

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}
function eq(name, got, want) {
  check(name, Object.is(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

writeFileSync(ENTRY, `
import { layoutBlock, emitWgsl, emitPackerTs, layoutDeclarationOrder } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/uniformCodegen.ts'))};
export { layoutBlock, emitWgsl, emitPackerTs, layoutDeclarationOrder };
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true }); rmSync(BUNDLE, { force: true });

// --- #2: declaration order is preserved even when a scalar sits later ---
{
  const fields = [
    { name: 'v', wgslType: 'vec3f' },
    { name: 'b', wgslType: 'vec4f' },
    { name: 's', wgslType: 'f32' },
  ];
  const decl = M.layoutBlock('DeclKeep', fields, { order: 'declaration' });
  eq('decl: member order preserved', decl.members.map((m) => m.name).join(','), 'v,b,s');
  const naive = M.layoutDeclarationOrder(fields);
  check('decl: offsets match naive declaration layout',
    decl.members.every((m, i) => m.offset === naive.members[i].offset) && decl.totalSize === naive.totalSize,
    `decl=${JSON.stringify(decl.members.map((m) => m.offset))} naive=${JSON.stringify(naive.members.map((m) => m.offset))}`);
  eq('decl: totalSize', decl.totalSize, 48);
}
// --- #2 regression: scalar immediately after vec3 still lands in the gap ---
{
  const fields = [
    { name: 'x', wgslType: 'f32' },
    { name: 'v', wgslType: 'vec3f' },
    { name: 'n', wgslType: 'u32' },
  ];
  const decl = M.layoutBlock('DeclGap', fields, { order: 'declaration' });
  const naive = M.layoutDeclarationOrder(fields);
  check('decl gap: offsets match naive',
    decl.members.every((m, i) => m.offset === naive.members[i].offset) && decl.totalSize === naive.totalSize);
}
// --- #2 regression: sorted greedy fill is unchanged (pinned case) ---
{
  const v = M.layoutBlock('VecTest', [
    { name: 'a', wgslType: 'vec3f' },
    { name: 's', wgslType: 'f32' },
    { name: 'b', wgslType: 'vec4f' },
  ]);
  const va = v.members.find((m) => m.name === 'a');
  const vs = v.members.find((m) => m.name === 's');
  check('sorted: vec3 greedy fill unchanged', va.offset === 16 && vs.offset === 28 && v.totalSize === 32,
    `a=${va.offset} s=${vs.offset} total=${v.totalSize}`);
}
// --- #3: mat4x4f packer writes all 16 floats ---
{
  const layout = M.layoutBlock('MatTest', [
    { name: 'mvp', wgslType: 'mat4x4f' },
    { name: 't', wgslType: 'f32' },
  ]);
  const mvp = layout.members.find((m) => m.name === 'mvp');
  eq('mat: size 64', mvp.size, 64);
  eq('mat: align 16', mvp.align, 16);
  const src = M.emitPackerTs(layout);
  check('mat: packer has no TODO', !src.includes('TODO'));
  const pack = new Function(`${src.replace('export function', 'function')}; return packMatTest;`)();
  const mat = Array.from({ length: 16 }, (_, i) => i + 0.5);
  const dv = pack({ mvp: mat, t: 7.25 });
  let ok = true;
  for (let i = 0; i < 16; i++) if (dv.getFloat32(mvp.offset + i * 4, true) !== Math.fround(mat[i])) ok = false;
  check('mat: all 16 floats roundtrip at member offset', ok);
  const t = layout.members.find((m) => m.name === 't');
  eq('mat: scalar after matrix reads back', dv.getFloat32(t.offset, true), Math.fround(7.25));
  check('mat: WGSL emission names mat4x4f', M.emitWgsl(layout).includes('mvp : mat4x4f'));
  const naive = M.layoutDeclarationOrder([{ name: 'mvp', wgslType: 'mat4x4f' }]);
  eq('mat: declaration-order size', naive.members[0].size, 64);
}
// --- #3: layoutDeclarationOrder rejects unknown types deliberately ---
{
  let caught = null;
  try { M.layoutDeclarationOrder([{ name: 'z', wgslType: 'mat3x3f' }]); } catch (e) { caught = e; }
  check('decl-order: unknown type throws', caught instanceof Error);
  check('decl-order: error names the type', !!caught && /unknown wgslType mat3x3f/.test(caught.message),
    caught ? caught.message : 'no throw');
  check('decl-order: not an accidental undefined dereference',
    !!caught && !/Cannot read properties of undefined/.test(caught.message));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('ALL PASS');
