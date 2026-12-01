// Layer-1 test: vertical writing + typesetting stage 1
// (text grammar) — with a fake font whose glyphs are 0.6em
// boxes on the baseline, the horizontal default reproduces
// the legacy layout exactly (same SVG), vertical stacks
// glyphs downward with columns progressing right to left,
// punctuation advances compress, letter spacing and
// alignment land where the model says.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'text-vertical-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.text-vertical-entry.ts'), `
export {
  layoutTextExtrudeContours, resolveTextLayoutOptions, isVerticalPunctuation,
  TEXT_VERTICAL_PUNCT_ADVANCE_SCALE,
} from '${ROOT}/lib/textExtrude';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.text-vertical-entry.ts')],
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
// sitting on the baseline; advance 1em; no kerning.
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
// The first corner (top-left) of each glyph box, in order.
const corners = (layout) => Array.from(layout.svgText.matchAll(/M(-?[\d.]+) (-?[\d.]+)/g))
  .map((m) => [Number(m[1]), Number(m[2])]);

// ── Horizontal: legacy + explicit defaults agree ───────
{
  const a = M.layoutTextExtrudeContours(fakeFont, 'AB');
  const b = M.layoutTextExtrudeContours(fakeFont, 'AB', undefined, {
    writingMode: 'horizontal', letterSpacingEm: 0, linePitchEm: 0, align: 'start',
  });
  ok(a.ok && b.ok && a.layout.svgText === b.layout.svgText, 'the explicit defaults reproduce the legacy layout byte for byte');
  const c = corners(a.layout);
  ok(c.length === 2 && near(c[0][0], 0) && near(c[1][0], 1) && near(c[0][1], -0.8),
    'horizontal glyphs advance along x on the baseline');
  const two = M.layoutTextExtrudeContours(fakeFont, 'A\nB');
  ok(near(corners(two.layout)[1][1], 0.4), 'the second line sits one line height (1.2em) below');
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuTextWritingMode === 'horizontal' && d.gpgpuTextLetterSpacing === 0 && d.gpgpuTextLinePitch === 0 && d.gpgpuTextAlign === 'start',
    'the config defaults are the legacy layout');
}

// ── Vertical: stacking, columns, punctuation ───────────
{
  const v = M.layoutTextExtrudeContours(fakeFont, 'AB', undefined, { writingMode: 'vertical' });
  const c = corners(v.layout);
  ok(c.length === 2 && near(c[0][0], 0) && near(c[0][1], 0) && near(c[1][0], 0) && near(c[1][1], 1),
    'vertical glyphs stack downward from the column top');
  const cols = M.layoutTextExtrudeContours(fakeFont, 'A\nB', undefined, { writingMode: 'vertical' });
  const cc = corners(cols.layout);
  ok(near(cc[1][0], -1.2) && near(cc[1][1], 0), 'the second column steps left (columns progress right to left)');
  ok(M.isVerticalPunctuation('、') && !M.isVerticalPunctuation('A') && M.TEXT_VERTICAL_PUNCT_ADVANCE_SCALE === 0.5,
    'the punctuation set and the half advance are fixed');
  const p = M.layoutTextExtrudeContours(fakeFont, 'A、B', undefined, { writingMode: 'vertical' });
  const pc = corners(p.layout);
  ok(near(pc[2][1], 1.5), 'after a punctuation glyph the next glyph comes half an advance sooner (1 + 0.5)');
  const ph = M.layoutTextExtrudeContours(fakeFont, 'A、B');
  ok(near(corners(ph.layout)[2][0], 2), 'horizontal writing does not compress punctuation');
}

// ── Typesetting: spacing, pitch, alignment ─────────────
{
  const s = M.layoutTextExtrudeContours(fakeFont, 'AB', undefined, { letterSpacingEm: 0.2 });
  ok(near(corners(s.layout)[1][0], 1.2), 'letter spacing is added between glyphs');
  const centered = M.layoutTextExtrudeContours(fakeFont, 'AB\nA', undefined, { align: 'center' });
  ok(near(corners(centered.layout)[2][0], 0.5), 'center alignment offsets the shorter line by half the difference');
  const end = M.layoutTextExtrudeContours(fakeFont, 'AB\nA', undefined, { align: 'end' });
  ok(near(corners(end.layout)[2][0], 1), 'end alignment offsets by the full difference');
  const pitch = M.layoutTextExtrudeContours(fakeFont, 'A\nB', undefined, { writingMode: 'vertical', linePitchEm: 2 });
  ok(near(corners(pitch.layout)[1][0], -2), 'the column pitch override steps columns by the authored pitch');
  const r = M.resolveTextLayoutOptions({ letterSpacingEm: 9, linePitchEm: -3, align: 'end' });
  ok(r.letterSpacingEm === 0.5 && r.linePitchEm === 1.2 && r.alignFactor === 1, 'the option resolution clamps to the authored ranges');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
