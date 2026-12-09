// FIX-S4-ATTRVIEW — attrView.ts findings S4 #1 and S4 #8.
//
// #1: tableFromLastBake receives a fixed 4-channel RGBA bake but
// never pinned the stride, so buildAttrTable derived it from
// slotNames.length and any name count other than 4 silently
// shifted every channel boundary (same for the ext array).
// Pinned here: the bake entry always reads with stride 4, for
// both the base and ext arrays, however many slots are named;
// the full 4-name form is byte-for-byte the old behaviour.
//
// #8 (confirmed scope only): (a) a negative texSize passed the
// count validation because (-4) * (-4) = 16 is a non-negative
// integer; (b) validity was judged on the JS double before
// Float32Array storage, so a finite double beyond float32 range
// (1e40) was stored as Infinity yet flagged valid.
// Pinned here: negative texSize throws; a value that is not
// finite as stored (float32) is missing, in base and ext alike.
// The two un-read sub-items of #8 (histogram NaN bin,
// matchesFilter neq) are out of scope for this unit.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-attrview-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const throws = (fn) => {
  try { fn(); return false; } catch { return true; }
};
const colEq = (col, expect) =>
  col.length === expect.length && expect.every((v, i) => col[i] === v);

await build({
  stdin: {
    contents: `export { buildAttrTable, tableFromLastBake, rowValues, columnStats } from './lib/attrView.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { buildAttrTable, tableFromLastBake, rowValues, columnStats } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// ---- #1: stride of the bake entry -------------------------------------
// 4 particles x 4 channels; data[i*4+s] = i*10 + s.
const bakeData = new Float32Array(16);
for (let i = 0; i < 4; i++) for (let s = 0; s < 4; s++) bakeData[i * 4 + s] = i * 10 + s;
const bake = { data: bakeData, texSize: 2 };

const t3 = tableFromLastBake(bake, ['a', 'b', 'c']);
check('#1 base: 3 named slots still read with stride 4',
  t3 !== null && t3.count === 4 && t3.slotNames.length === 3
    && colEq(t3.columns[0], [0, 10, 20, 30])
    && colEq(t3.columns[1], [1, 11, 21, 31])
    && colEq(t3.columns[2], [2, 12, 22, 32]),
  t3 ? `columns[0]=${[...t3.columns[0]]}` : 'null table');

const extData = new Float32Array(16);
for (let i = 0; i < 4; i++) for (let s = 0; s < 4; s++) extData[i * 4 + s] = 100 + i * 10 + s;
const tExt = tableFromLastBake(bake, ['a', 'b', 'c', 'd'], { data: extData, slotNames: ['e', 'f'] });
check('#1 ext: 2 named ext slots still read with stride 4',
  tExt !== null && tExt.slotNames.length === 6
    && colEq(tExt.columns[4], [100, 110, 120, 130])
    && colEq(tExt.columns[5], [101, 111, 121, 131]),
  tExt ? `columns[4]=${[...tExt.columns[4]]}` : 'null table');

const t4 = tableFromLastBake(bake, ['a', 'b', 'c', 'd']);
check('#1 regression: 4 named slots read exactly as before',
  t4 !== null && t4.count === 4
    && colEq(t4.columns[0], [0, 10, 20, 30])
    && colEq(t4.columns[3], [3, 13, 23, 33]));

let direct = null;
let directErr = '';
try {
  direct = buildAttrTable({ data: bakeData, texSize: 2, slotNames: ['a', 'b', 'c'], slotsPerParticle: 4 });
} catch (e) { directErr = e instanceof Error ? e.message : String(e); }
check('#1 direct: explicit stride 4 with 3 names reads strided columns',
  direct !== null && colEq(direct.columns[1], [1, 11, 21, 31]),
  directErr || 'no table');
check('#1 direct: stride smaller than the name count still throws',
  throws(() => buildAttrTable({ data: bakeData, texSize: 2, slotNames: ['a', 'b', 'c'], slotsPerParticle: 2 })));

// ---- #8a: negative texSize ---------------------------------------------
check('#8a: negative texSize is rejected',
  throws(() => buildAttrTable({ data: new Float32Array(64), texSize: -4, slotNames: ['a', 'b', 'c', 'd'] })));
check('#8a regression: texSize 0 and positive texSize still work',
  buildAttrTable({ data: new Float32Array(0), texSize: 0, slotNames: ['a'] }).count === 0
    && buildAttrTable({ data: bakeData, texSize: 2, slotNames: ['a', 'b', 'c', 'd'] }).count === 4);

// ---- #8b: validity judged on the stored float32 value -------------------
const over = buildAttrTable({ data: [1e40, 0.25, 0.5, 0.75], count: 1, slotNames: ['a', 'b', 'c', 'd'] });
check('#8b: 1e40 (finite double, stored as Infinity) is missing',
  over.valid[0][0] === 0 && rowValues(over, 0)[0] === null
    && columnStats(over, 0).valid === 0 && columnStats(over, 0).min === null,
  `valid=${over.valid[0][0]} col=${over.columns[0][0]}`);
check('#8b regression: ordinary finite values stay valid',
  over.valid[1][0] === 1 && rowValues(over, 0)[1] === 0.25);
const overExt = buildAttrTable({
  data: [0.5, 0.5, 0.5, 0.5], count: 1, slotNames: ['a', 'b', 'c', 'd'],
  extData: [1e40, 0.5, 0.5, 0.5], extSlotNames: ['e', 'f', 'g', 'h'],
});
check('#8b ext: 1e40 in ext data is missing too',
  overExt.valid[4][0] === 0 && overExt.valid[5][0] === 1,
  `valid=${overExt.valid[4][0]}`);
check('#8b regression: NaN / Infinity inputs stay missing',
  (() => {
    const t = buildAttrTable({ data: [NaN, Infinity, -Infinity, 0.5], count: 1, slotNames: ['a', 'b', 'c', 'd'] });
    return t.valid[0][0] === 0 && t.valid[1][0] === 0 && t.valid[2][0] === 0 && t.valid[3][0] === 1;
  })());

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
