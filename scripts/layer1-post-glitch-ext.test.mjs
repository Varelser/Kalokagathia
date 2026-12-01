// Layer-1 test: glitch parameter extension (rendering
// family) — the 2D block corruption and the per-channel
// corruption are deterministic (same inputs, same outputs,
// frame for frame), exactly inert at the default 0, gated
// (most blocks/bands hold still), and bounded; the pass's
// GLSL carries the mirrored grammar and the host supplies
// the clamped values.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'post-glitch-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.post-glitch-entry.ts'), `
export {
  glitchBlockShift, glitchChannelOffsets, glitchDroppedChannel,
  clampGlitchBlocks, clampGlitchChannelShift, clampGlitchChannelDrop,
} from '${ROOT}/lib/glitchField';
export { APP_STATE_DEFAULT_POST_AMBIENT } from '${ROOT}/lib/appStateDefaultPostAmbient';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.post-glitch-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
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
  ok(d.postGlitchBlocks === 0 && d.postGlitchChannelShift === 0 && d.postGlitchChannelDrop === 0,
    'the extension defaults are all 0 (no corruption)');
  ok(M.glitchBlockShift(3, 5, 2, 0).join(',') === '0,0', 'blocks 0 gives exactly no block shift');
  ok(M.glitchChannelOffsets(0).join(',') === '0,0,0', 'channel shift 0 gives zero offsets');
  ok(M.glitchDroppedChannel(4, 2, 0) === -1, 'drop 0 drops nothing');
}

// ── Determinism + gates + bounds ───────────────────────
{
  const a = M.glitchBlockShift(7, 11, 3, 1);
  const b = M.glitchBlockShift(7, 11, 3, 1);
  ok(a[0] === b[0] && a[1] === b[1], 'the block shift is deterministic for the same inputs');
  let still = 0;
  let moved = 0;
  let maxAbs = 0;
  for (let x = 0; x < 24; x++) {
    for (let y = 0; y < 24; y++) {
      const [sx, sy] = M.glitchBlockShift(x, y, 5, 1);
      if (sx === 0 && sy === 0) still += 1; else moved += 1;
      maxAbs = Math.max(maxAbs, Math.abs(sx), Math.abs(sy));
    }
  }
  ok(still > moved && moved > 40, `the gate holds most blocks still while some move (${still} still / ${moved} moved)`);
  ok(maxAbs <= 0.15 + 1e-12, 'the block shift is bounded by the strength x 0.15');
  const half = M.glitchBlockShift(7, 11, 3, 0.5);
  ok(Math.abs(half[0]) <= Math.abs(a[0]) + 1e-12 && Math.abs(half[0] - a[0] / 2) < 1e-9 || a[0] === 0,
    'the block shift scales with the strength');
}
{
  ok(M.glitchChannelOffsets(0.04).join(',') === '0.04,0,-0.04', 'the channel offsets lead R and trail B around G');
  let dropped = 0;
  const kinds = new Set();
  for (let band = 0; band < 128; band++) {
    const ch = M.glitchDroppedChannel(band, 3, 1);
    if (ch >= 0) { dropped += 1; kinds.add(ch); }
  }
  ok(dropped > 20 && dropped < 110, `drop 1 affects a gated fraction of bands (${dropped}/128)`);
  ok(kinds.size === 3, 'all three channels can drop');
  ok(M.glitchDroppedChannel(9, 4, 1) === M.glitchDroppedChannel(9, 4, 1), 'the dropped channel is deterministic');
  ok(M.clampGlitchBlocks(2) === 1 && M.clampGlitchChannelShift(-1) === 0 && M.clampGlitchChannelDrop(Number.NaN) === 0,
    'the clamps bound the extension parameters');
}

// ── Pass + supply pins ─────────────────────────────────
{
  const passSrc = readFileSync(join(ROOT, 'components', 'glitchPass.ts'), 'utf8');
  ok(passSrc.includes('uBlocks') && passSrc.includes('blockGate > 0.6') && passSrc.includes('uChannelDrop * 0.5'),
    'the pass shader carries the block gate and the drop gate');
  ok(passSrc.includes('17.17') && passSrc.includes('59.19'), 'the GLSL hash inputs mirror the twin constants');
  const post = readFileSync(join(ROOT, 'components', 'AppScenePostFx.tsx'), 'utf8');
  ok(post.includes('glitchPass.blocks = clampGlitchBlocks(config.postGlitchBlocks)'), 'the host supplies the clamped block strength');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
