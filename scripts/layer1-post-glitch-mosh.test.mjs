// Layer-1 test: glitch data-mosh core (frame-to-frame
// transfer) — the transfer gate and the drag field are
// deterministic (same inputs, same outputs), the gate
// holds most blocks current while a gated fraction takes
// the previous frame, the drag offset is bounded by
// drag x 0.15 and mirrors the block grammar's raw field,
// the defaults keep the transfer exactly inert, and the
// pass's GLSL carries the mirrored grammar with the host
// supplying the clamped values.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'post-glitch-mosh-')), 'bundle.mjs');
const entry = join(ROOT, 'scripts/.post-glitch-mosh-entry.ts');
writeFileSync(entry, `
export {
  glitchMoshGate, glitchMoshDragOffset,
  clampGlitchMosh, clampGlitchMoshDrag, clampGlitchMoshDecay,
} from '${ROOT}/lib/glitchField';
export { dmHash11 } from '${ROOT}/lib/gpgpuRandom';
export { APP_STATE_DEFAULT_POST_AMBIENT } from '${ROOT}/lib/appStateDefaultPostAmbient';
`);
try {
  await build({
    entryPoints: [entry],
    bundle: true, platform: 'node', format: 'esm', outfile: out,
  });
} finally {
  rmSync(entry, { force: true });
}
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};

// ── Defaults inert ─────────────────────────────────────
{
  const d = M.APP_STATE_DEFAULT_POST_AMBIENT;
  ok(d.postGlitchMosh === 0, 'the transfer strength defaults to 0 (no transfer)');
  ok(d.postGlitchMoshDrag === 0.5 && d.postGlitchMoshDecay === 0.9,
    'the drag and decay defaults are the sheet values (0.5 / 0.9)');
  ok(M.clampGlitchMosh(0) === 0, 'strength 0 clamps to exactly 0 (the legacy path)');
}

// ── Clamps ─────────────────────────────────────────────
{
  ok(M.clampGlitchMosh(2) === 1 && M.clampGlitchMosh(-1) === 0 && M.clampGlitchMosh(Number.NaN) === 0,
    'the strength clamp bounds to 0..1 with NaN -> 0');
  ok(M.clampGlitchMoshDrag(2) === 1 && M.clampGlitchMoshDrag(-1) === 0 && M.clampGlitchMoshDrag(Number.NaN) === 0.5,
    'the drag clamp bounds to 0..1 with NaN -> 0.5');
  ok(M.clampGlitchMoshDecay(2) === 1 && M.clampGlitchMoshDecay(-1) === 0 && M.clampGlitchMoshDecay(Number.NaN) === 0.9,
    'the decay clamp bounds to 0..1 with NaN -> 0.9');
}

// ── Gate: deterministic, gated fraction ────────────────
{
  ok(M.glitchMoshGate(7, 11, 3) === M.glitchMoshGate(7, 11, 3), 'the transfer gate is deterministic');
  let gated = 0;
  const total = 24 * 24;
  for (let x = 0; x < 24; x++) {
    for (let y = 0; y < 24; y++) {
      if (M.glitchMoshGate(x, y, 5)) gated += 1;
    }
  }
  ok(gated > total * 0.15 && gated < total * 0.65,
    `the gate passes a minority-to-half fraction of blocks (${gated}/${total} at quantum 5)`);
  ok(total - gated > gated, 'most blocks stay purely current (no uniform ghost)');
  // The gate is the raw hash against 0.6, mirrored exactly.
  ok(M.glitchMoshGate(3, 5, 2) === (M.dmHash11(3 * 23.31 + 5 * 51.77 + 2 * 29.13 + 8.53) > 0.6),
    'the gate mirrors the dmHash11 input expression');
}

// ── Drag offset: inert at 0, bounded, linear, mirrored ──
{
  ok(M.glitchMoshDragOffset(3, 5, 2, 0).join(',') === '0,0', 'drag 0 samples the previous frame in place');
  const full = M.glitchMoshDragOffset(7, 11, 3, 1);
  const half = M.glitchMoshDragOffset(7, 11, 3, 0.5);
  ok(Math.abs(half[0] - full[0] / 2) < 1e-12 && Math.abs(half[1] - full[1] / 2) < 1e-12,
    'the drag offset scales linearly with the drag');
  let maxAbs = 0;
  for (let x = 0; x < 24; x++) {
    for (let y = 0; y < 24; y++) {
      const [ox, oy] = M.glitchMoshDragOffset(x, y, 5, 1);
      maxAbs = Math.max(maxAbs, Math.abs(ox), Math.abs(oy));
    }
  }
  ok(maxAbs <= 0.15 + 1e-12, 'the drag offset is bounded by drag x 0.15');
  const hx = M.dmHash11(7 * 41.13 + 11 * 13.73 + 3 * 91.17);
  const hy = M.dmHash11(7 * 7.93 + 11 * 53.31 + 3 * 47.53 + 3.19);
  ok(Math.abs(full[0] - (hx * 2 - 1) * 0.15) < 1e-12 && Math.abs(full[1] - (hy * 2 - 1) * 0.15) < 1e-12,
    'the drag field is the block grammar raw hx / hy field');
  const again = M.glitchMoshDragOffset(7, 11, 3, 1);
  ok(again[0] === full[0] && again[1] === full[1], 'the drag offset is deterministic');
}

// ── Pass + supply pins ─────────────────────────────────
{
  const passSrc = readFileSync(join(ROOT, 'components', 'glitchPass.ts'), 'utf8');
  ok(passSrc.includes('uMosh') && passSrc.includes('moshGate > 0.6') && passSrc.includes('uMoshDecay'),
    'the pass shader carries the transfer gate and the decay');
  ok(passSrc.includes('23.31') && passSrc.includes('51.77') && passSrc.includes('29.13') && passSrc.includes('8.53'),
    'the GLSL gate inputs mirror the twin constants');
  ok(passSrc.includes('tPrev') && passSrc.includes('prevValid'),
    'the pass holds the previous frame and folds off the term while it is invalid');
  ok(passSrc.includes('this.mosh <= 0'), 'the pass keeps the legacy direct path at strength 0');
  const post = readFileSync(join(ROOT, 'components', 'AppScenePostFx.tsx'), 'utf8');
  ok(post.includes('glitchPass.mosh = clampGlitchMosh(config.postGlitchMosh)'), 'the host supplies the clamped strength');
  ok(post.includes('glitchPass.moshDrag = clampGlitchMoshDrag(config.postGlitchMoshDrag)'), 'the host supplies the clamped drag');
  ok(post.includes('glitchPass.moshDecay = clampGlitchMoshDecay(config.postGlitchMoshDecay)'), 'the host supplies the clamped decay');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
