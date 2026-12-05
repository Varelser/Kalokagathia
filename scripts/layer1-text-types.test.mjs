// Layer-1 test: typesetting rules (text grammar stage 2) —
// with the stage-1 fake font (0.6em boxes, advance 1em, no
// kerning; the fake font ignores the glyph scale, so the
// tate-chu-yoko checks pin the placement formula itself),
// the rules change vertical writing only: tate-chu-yoko
// cells, punctuation rotation and kinsoku. Rules off — and
// horizontal writing regardless — reproduce stage 1 byte
// for byte.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'text-types-'));
const out = join(dir, 'bundle.mjs');
writeFileSync(join(dir, 'entry.ts'), `
export {
  layoutTextExtrudeContours, resolveTextLayoutOptions, applyTextKinsoku,
  TEXT_TATECHUYOKO_CELL_EM, TEXT_VERTICAL_ROTATED_PUNCTUATION,
} from '${ROOT}/lib/textExtrude';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(dir, 'entry.ts')],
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

// Fake font: every glyph is a 0.6em-wide, 0.8em-tall box
// sitting on the baseline; advance 1em; no kerning. The
// third getPath argument (the scale) is ignored, exactly
// like the stage-1 fake font.
const fakeFont = {
  unitsPerEm: 1000,
  ascender: 800,
  charToGlyph: () => ({
    advanceWidth: 1000,
    getPath: (x, y) => ({
      commands: [
        { type: 'M', x, y: y - 0.8 },
        { type: 'L', x: x + 0.6, y: y - 0.8 },
        { type: 'L', x: x + 0.6, y },
        { type: 'L', x, y },
        { type: 'Z' },
      ],
    }),
  }),
  getKerningValue: () => 0,
};
const corners = (layout) => Array.from(layout.svgText.matchAll(/M(-?[\d.]+) (-?[\d.]+)/g))
  .map((m) => [Number(m[1]), Number(m[2])]);
const allPoints = (layout) => Array.from(layout.svgText.matchAll(/(-?[\d.]+) (-?[\d.]+)/g))
  .map((m) => [Number(m[1]), Number(m[2])]);

// ── Resolution and defaults ────────────────────────────
{
  ok(M.resolveTextLayoutOptions({}).typesettingRules === false
    && M.resolveTextLayoutOptions({ typesettingRules: true }).typesettingRules === true,
  'the typesetting rules resolve off by default and on when authored');
  ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuTextTypesettingRules === false,
    'the config default keeps the rules off (stage-1 layout)');
  ok(M.TEXT_TATECHUYOKO_CELL_EM === 1
    && M.TEXT_VERTICAL_ROTATED_PUNCTUATION.has('ー')
    && M.TEXT_VERTICAL_ROTATED_PUNCTUATION.has('「')
    && !M.TEXT_VERTICAL_ROTATED_PUNCTUATION.has('あ'),
  'the cell advance is 1em and the rotation set holds the long-vowel mark and brackets only');
}

// ── Identity while the rules do not apply ──────────────
{
  const on = M.layoutTextExtrudeContours(fakeFont, 'AB「\n、C', undefined, { typesettingRules: true });
  const off = M.layoutTextExtrudeContours(fakeFont, 'AB「\n、C');
  ok(on.ok && off.ok && on.layout.svgText === off.layout.svgText,
    'horizontal writing is byte-identical with the rules on (no kinsoku, no cells)');
  const v = M.layoutTextExtrudeContours(fakeFont, 'AB', undefined, { writingMode: 'vertical' });
  const c = corners(v.layout);
  ok(c.length === 2 && near(c[0][0], 0) && near(c[0][1], 0) && near(c[1][0], 0) && near(c[1][1], 1),
    'vertical writing with the rules off keeps the stage-1 stacking');
  const p = M.layoutTextExtrudeContours(fakeFont, 'A、B', undefined, { writingMode: 'vertical', typesettingRules: false });
  ok(near(corners(p.layout)[2][1], 1.5),
    'vertical punctuation still lands at its stage-1 advance (1 + 0.5 compressed) with the rules off');
}

// ── Tate-chu-yoko ──────────────────────────────────────
{
  const cell = M.layoutTextExtrudeContours(fakeFont, 'AB', undefined, { writingMode: 'vertical', typesettingRules: true });
  const c = corners(cell.layout);
  ok(c.length === 2 && near(c[0][0], 0) && near(c[0][1], -0.15) && near(c[1][0], 0.5) && near(c[1][1], -0.15),
    'a 2-character run is set sideways in one cell (scale 1/2, em-box centre on the cell centre)');
  const after = M.layoutTextExtrudeContours(fakeFont, 'ABあ', undefined, { writingMode: 'vertical', typesettingRules: true });
  ok(near(corners(after.layout)[2][1], 1),
    'the glyph after a cell starts exactly one cell advance (1em) down the column');
  const four = M.layoutTextExtrudeContours(fakeFont, 'ABCD', undefined, { writingMode: 'vertical', typesettingRules: true });
  const fc = corners(four.layout);
  ok(near(fc[3][0], 0.75) && near(fc[3][1], -0.225),
    'a 4-character run still fits the cell (scale 1/4, fourth glyph at 3/4 across)');
  const single = M.layoutTextExtrudeContours(fakeFont, 'あAい', undefined, { writingMode: 'vertical', typesettingRules: true });
  const sc = corners(single.layout);
  ok(near(sc[1][0], 0) && near(sc[1][1], 1) && near(sc[2][1], 2),
    'a single alphanumeric between kana stays vertically stacked');
  const long = M.layoutTextExtrudeContours(fakeFont, 'ABCDE', undefined, { writingMode: 'vertical', typesettingRules: true });
  const lc = corners(long.layout);
  ok(lc.length === 5 && lc.every((p, i) => near(p[0], 0) && near(p[1], i)),
    'a run longer than the cap is stacked as a whole (its tail is not re-judged)');
}

// ── Punctuation rotation ───────────────────────────────
{
  const rot = M.layoutTextExtrudeContours(fakeFont, 'ー', undefined, { writingMode: 'vertical', typesettingRules: true });
  const pts = allPoints(rot.layout);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  ok(near(Math.max(...xs) - Math.min(...xs), 0.8) && near(Math.max(...ys) - Math.min(...ys), 0.6),
    'a rotated glyph swaps its box ranges (0.6 x 0.8 becomes 0.8 x 0.6)');
  const plain = M.layoutTextExtrudeContours(fakeFont, 'あ', undefined, { writingMode: 'vertical', typesettingRules: true });
  const plainOff = M.layoutTextExtrudeContours(fakeFont, 'あ', undefined, { writingMode: 'vertical' });
  ok(plain.ok && plainOff.ok && plain.layout.svgText === plainOff.layout.svgText,
    'a glyph outside the rotation set is untouched by the rules');
}

// ── Kinsoku ────────────────────────────────────────────
{
  ok(JSON.stringify(M.applyTextKinsoku(['あ「', 'い'])) === JSON.stringify(['あ', '「い']),
    'kinsoku pushes a line-end opening bracket to the next column head');
  ok(JSON.stringify(M.applyTextKinsoku(['あ', '、い'])) === JSON.stringify(['あ、', 'い']),
    'kinsoku pulls a line-start punctuation onto the previous column tail');
  ok(JSON.stringify(M.applyTextKinsoku(['あ「', '、い'])) === JSON.stringify(['あ「、', 'い']),
    'kinsoku applies both moves at one boundary in order');
  const kept = M.applyTextKinsoku(['「', 'あ']);
  const kept2 = M.applyTextKinsoku(['あ', '、', 'い']);
  ok(JSON.stringify(kept) === JSON.stringify(['「', 'あ'])
    && JSON.stringify(kept2) === JSON.stringify(['あ', '、', 'い']),
  'kinsoku never empties a column and never changes the column count');
  const placed = M.layoutTextExtrudeContours(fakeFont, 'あ「\nい', undefined, { writingMode: 'vertical', typesettingRules: true });
  const pc = corners(placed.layout);
  ok(pc.length === 3 && near(pc[1][0], -0.2) && near(pc[1][1], 0) && near(pc[2][0], -1.2) && near(pc[2][1], 0.5),
    'a bracket pushed to the next column is placed there (and rotated, as a bracket)');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
