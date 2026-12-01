// Layer-1 test: brush stroke style grammar (rendering
// family, brush unit) — the defaults resolve to the
// legacy accumulation (max / flat / no follow); the
// profile and combine twins follow the photographic
// forms; the field offset is zero at follow 0 and follows
// the unit curl direction scaled by follow x radius
// otherwise; the pass's GLSL carries the same branches.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'post-brush-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.post-brush-entry.ts'), `
export {
  resolveBrushAccumStyle, brushProfileValue, brushCombineValue,
  brushFieldDirection, brushFieldOffset, BRUSH_FIELD_FOLLOW_RADIUS_TEXELS,
} from '${ROOT}/lib/brushAccumStyle';
export { APP_STATE_DEFAULT_POST_AMBIENT } from '${ROOT}/lib/appStateDefaultPostAmbient';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.post-brush-entry.ts')],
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

// ── Defaults = legacy ──────────────────────────────────
{
  const d = M.APP_STATE_DEFAULT_POST_AMBIENT;
  ok(d.layer1BrushAccumBlend === 'max' && d.layer1BrushAccumProfile === 'flat' && d.layer1BrushAccumFieldFollow === 0,
    'the defaults are max / flat / follow 0');
  const s = M.resolveBrushAccumStyle(d);
  ok(s.blendIndex === 0 && s.profileIndex === 0 && s.fieldFollow === 0, 'the defaults resolve to the legacy indices');
  ok(M.brushProfileValue(0.37, 0) === 0.37 && M.brushCombineValue(0.3, 0.8, 0) === 0.8,
    'flat profile and max combine are the legacy math');
}

// ── Profile + combine forms ────────────────────────────
{
  ok(near(M.brushProfileValue(0.25, 1), 0.5) && near(M.brushProfileValue(0.25, 2), 0.0625),
    'round takes the root (fuller body), sharp squares (thinner body)');
  ok(near(M.brushCombineValue(0.3, 0.4, 1), 0.7), 'add accumulates');
  ok(near(M.brushCombineValue(0.5, 0.5, 2), 0.75), 'screen combines as 1-(1-a)(1-b)');
  const s = M.resolveBrushAccumStyle({ layer1BrushAccumBlend: 'screen', layer1BrushAccumProfile: 'sharp', layer1BrushAccumFieldFollow: 2 });
  ok(s.blendIndex === 2 && s.profileIndex === 2 && s.fieldFollow === 1, 'the resolution maps the values and clamps the follow');
}

// ── Field follow ───────────────────────────────────────
{
  ok(M.brushFieldOffset(0.3, 0.7, 0, 1 / 1920, 1 / 1080).join(',') === '0,0', 'follow 0 gives exactly no offset');
  const [dx, dy] = M.brushFieldDirection(0.3, 0.7);
  ok(near(Math.hypot(dx, dy), 1, 1e-9), 'the field direction is a unit vector');
  const [ox, oy] = M.brushFieldOffset(0.3, 0.7, 1, 1 / 1920, 1 / 1080);
  ok(near(Math.abs(ox) / (1 / 1920), Math.abs(dx) * M.BRUSH_FIELD_FOLLOW_RADIUS_TEXELS, 1e-6)
    && near(Math.abs(oy) / (1 / 1080), Math.abs(dy) * M.BRUSH_FIELD_FOLLOW_RADIUS_TEXELS, 1e-6),
    'at follow 1 the offset is the direction times the radius in texels');
  const [hx, hy] = M.brushFieldOffset(0.3, 0.7, 0.5, 1 / 1920, 1 / 1080);
  ok(near(hx, ox / 2, 1e-12) && near(hy, oy / 2, 1e-12), 'the offset scales linearly with the follow');
}

// ── Pass + wiring pins ─────────────────────────────────
{
  const passSrc = readFileSync(join(ROOT, 'components', 'brushAccumPass.ts'), 'utf8');
  ok(passSrc.includes('uBlendMode == 1') && passSrc.includes('uProfileMode == 1') && passSrc.includes('brushCurl'),
    'the accum shader carries the blend / profile branches and the curl field');
  ok(passSrc.includes('combined = max(lines, prev)'), 'the default branch is the legacy combine verbatim');
  const post = readFileSync(join(ROOT, 'components', 'AppScenePostFx.tsx'), 'utf8');
  ok(post.includes('brushAccumPass.blendMode = brushStyle.blendIndex')
    && post.includes('brushAccumPass.fieldFollow = brushStyle.fieldFollow'),
    'the post fx host supplies the resolved style each frame');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
