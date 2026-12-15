// Gap H regression pin (2026-12-02): the sprite frame
// 'attr' channel read the final attribute texture
// through TWO dark gates — the attribute bake's standing
// condition had no term for it (a sprite-frame-only
// configuration never stood the bake) and the draw-side
// enable in the visual updates had no term either (the
// vertex shader's attr frame branch stayed dark even
// when another consumer stood the bake), so every
// particle silently stayed on frame 0 (attr-consumer
// enumeration crosscheck 2026-12-01, gap H). The fix
// adds the consumption side's own predicate (channel
// variant stands AND channel resolves to 'attr' AND
// slot non-negative) to both doors. This test pins the
// predicate's truth table and both wiring points.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gap-h-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { spriteFrameChannelActive, resolveSpriteFrameDrive } from './lib/spriteSheet.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// -- the standing predicate's truth table ---------------------------------------
// (the exact expression both doors now use)
const stands = (cfg) => M.spriteFrameChannelActive(cfg)
  && M.resolveSpriteFrameDrive(cfg).channel === 'attr'
  && M.resolveSpriteFrameDrive(cfg).slot >= 0;
check('stands: channel mode + attr channel + slot 0', stands({ gpgpuSpriteFrameMode: 'channel', gpgpuSpriteFrameChannel: 'attr', gpgpuSpriteFrameSlot: 0 }) === true);
check('stands: channel mode + attr channel + slot 3', stands({ gpgpuSpriteFrameMode: 'channel', gpgpuSpriteFrameChannel: 'attr', gpgpuSpriteFrameSlot: 3 }) === true);
check('dark: mode age + attr channel + slot 0', stands({ gpgpuSpriteFrameMode: 'age', gpgpuSpriteFrameChannel: 'attr', gpgpuSpriteFrameSlot: 0 }) === false);
check('dark: channel mode + speed channel + slot 0', stands({ gpgpuSpriteFrameMode: 'channel', gpgpuSpriteFrameChannel: 'speed', gpgpuSpriteFrameSlot: 0 }) === false);
check('dark: channel mode + attr channel + slot -1', stands({ gpgpuSpriteFrameMode: 'channel', gpgpuSpriteFrameChannel: 'attr', gpgpuSpriteFrameSlot: -1 }) === false);
check('dark: channel mode + attr channel + slot out of range (normalises to -1)', stands({ gpgpuSpriteFrameMode: 'channel', gpgpuSpriteFrameChannel: 'attr', gpgpuSpriteFrameSlot: 9 }) === false);
check('dark: defaults (mode age, channel ageRatio, slot -1)', stands({}) === false);

// -- wiring point 1: the bake's standing condition -------------------------------
const runtime = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
check('standing: the runtime resolves the sprite frame predicate',
  runtime.includes('const spriteFrameAttrStands = spriteFrameChannelActive(config)'));
// PIN RE-RECORDED 2026-12-02 (gap I): a further term
// (fieldGroupGateAttrStands) was appended after the
// sprite frame term, so it is no longer the last one.
// The pin now requires the term's presence, not its
// position. (Same re-record as gaps G/H; whichever
// lands first carries it.)
check('standing: the signature carries the sprite frame term',
  /const attrSignature = \([^)]*\|\| spriteFrameAttrStands(\s*\|\||\))/.test(runtime));

// -- wiring point 2: the draw-side enable -----------------------------------------
const visual = readFileSync(join(ROOT, 'components', 'gpgpuVisualUpdates.ts'), 'utf8');
check('draw gate: the visual updates resolve the same predicate',
  visual.includes('const spriteFrameAttrStands = spriteFrameChannelActive(config)'));
check('draw gate: the enable carries the sprite frame term',
  visual.includes('attrConsumers.colorActive || spriteFrameAttrStands)'));

// The consumption side is unchanged (its branch keeps
// requiring the enable and a non-negative slot).
const points = readFileSync(join(ROOT, 'components', 'gpgpuShaderPoints.ts'), 'utf8');
check('the shader attr frame branch still requires the enable and slot',
  points.includes('sfRaw = (uAttrEnabled && uSpriteFrameSlot >= 0)'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
