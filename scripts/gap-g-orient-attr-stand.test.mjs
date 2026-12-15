// Gap G regression pin (2026-12-02): the orient pass's
// slot modulation read the final attribute texture
// through a dark gate — the attribute bake's standing
// condition had no term for it, so an orient + slot-only
// configuration never stood the bake, the pass's
// uAttrEnabled (!!attrTex && slot >= 0) stayed off, and
// the modulation coefficient silently stayed 1 while
// the orient channel itself worked (attr-consumer
// enumeration crosscheck 2026-12-01, gap G). The fix
// adds the consumption side's own predicate (channel
// stands AND resolved slot non-negative) to the bake's
// standing condition. This test pins the predicate's
// truth table and the wiring point.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gap-g-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { orientChannelActive, resolveOrient } from './lib/gpgpuOrient.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// -- the standing predicate's truth table ---------------------------------------
// (the exact expression the runtime now uses)
const stands = (cfg) => M.orientChannelActive(cfg) && M.resolveOrient(cfg).slot >= 0;
check('stands: channel on + slot 0', stands({ gpgpuOrientEnabled: true, gpgpuOrientSlot: 0 }) === true);
check('stands: channel on + slot 3', stands({ gpgpuOrientEnabled: true, gpgpuOrientSlot: 3 }) === true);
check('dark: channel off + slot 0', stands({ gpgpuOrientEnabled: false, gpgpuOrientSlot: 0 }) === false);
check('dark: channel on + slot -1 (no modulation)', stands({ gpgpuOrientEnabled: true, gpgpuOrientSlot: -1 }) === false);
check('dark: channel on + slot out of range (normalises to -1)', stands({ gpgpuOrientEnabled: true, gpgpuOrientSlot: 99 }) === false);
check('dark: defaults (channel off, slot -1)', stands({}) === false);

// -- wiring point: the bake's standing condition --------------------------------
const runtime = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
check('standing: the runtime resolves the orient predicate',
  runtime.includes('const orientAttrStands = orientChannelActive(config) && resolveOrient(config).slot >= 0;'));
check('standing: the signature carries the orient term',
  // PIN RE-RECORDED 2026-12-02 (gap H): the sprite frame
  // term (spriteFrameAttrStands) was appended after the
  // orient term, so the orient term is no longer the last
  // one. The pin now requires the term's presence, not
  // its position.
  /const attrSignature = \([^)]*\|\| orientAttrStands(\s*\|\||\))/.test(runtime));
check('standing: resolveOrient is imported by the runtime',
  runtime.includes("import { orientChannelActive, resolveOrient } from '../lib/gpgpuOrient';"));

// The consumption side is unchanged (its own gate keeps
// requiring the texture).
const pass = readFileSync(join(ROOT, 'components', 'gpgpuOrientPass.ts'), 'utf8');
check('the pass enable still requires the attribute texture',
  pass.includes('u.uAttrEnabled.value = !!args.attrTex && args.orient.slot >= 0;'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
