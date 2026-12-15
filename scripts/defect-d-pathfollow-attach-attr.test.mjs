// Defect D regression pin (2026-12-01): the path-follow
// attachment hold read its two reserved attribute slots
// through two dark gates — (a) the attribute bake's standing
// condition had no term for the hold, so an attach-only
// configuration never stood the bake (and the hold's own
// enable, which requires the texture, stayed off), and
// (b) the velocity pass's uAttrEnabled enumeration had no
// term for the hold either, so attrData — which the hold's
// shader block reads its slots from — stayed zero even when
// the texture stood for another consumer. Column-11 item 5
// measured the consequence: authored, correctly baked
// attachment values with no holding effect at all. The fix
// adds the resolver's own attach predicate at both points.
// This test pins the predicate's truth table and both
// wiring points.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'defect-d-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolvePathFollow } from './lib/gpgpuPathFollow.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// -- the attach predicate's truth table -----------------------------------------
const PATHS = JSON.stringify([{ name: 'line', closed: false, points: [[-100, 0, 0], [100, 0, 0]] }]);
const NAMES = ['pathAttachArc', 'pathAttachPath', 'c', 'd'];
const full = {
  gpgpuSteerSeekPaths: PATHS,
  gpgpuAttrNames: NAMES,
  gpgpuPathFollowAttachEnabled: true,
  gpgpuPathFollowAttachStrength: 1,
};
const attach = (cfg) => M.resolvePathFollow(cfg).attach.active;
check('attach can act: asset + both reserved names + enabled', attach(full) === true);
check('attach dark: hold disabled', attach({ ...full, gpgpuPathFollowAttachEnabled: false }) === false);
check('attach dark: reserved names not authored',
  attach({ ...full, gpgpuAttrNames: ['a', 'b', 'c', 'd'] }) === false);
check('attach dark: only the arc name authored',
  attach({ ...full, gpgpuAttrNames: ['pathAttachArc', 'b', 'c', 'd'] }) === false);
check('attach dark: no path asset', attach({ ...full, gpgpuSteerSeekPaths: '' }) === false);
check('attach slots resolve to the authored positions',
  (() => { const a = M.resolvePathFollow(full).attach; return a.arcSlot === 0 && a.pathSlot === 1; })());

// -- wiring point (a): the bake's standing condition ------------------------------
const runtime = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
check('standing: the runtime resolves the attach predicate',
  runtime.includes('const pathFollowAttachAttrStands = resolvePathFollow(config).attach.active;'));
// PIN RE-RECORDED 2026-12-02 (gap G): the orient term
// (orientAttrStands) was appended after the attach term,
// so the attach term is no longer the last one. The pin
// now requires the term's presence, not its position.
check('standing: the signature carries the attach term',
  /const attrSignature = \([^)]*\|\| pathFollowAttachAttrStands(\s*\|\||\))/.test(runtime));

// -- wiring point (b): the velocity pass's uAttrEnabled ---------------------------
const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
check('uAttrEnabled: the passes resolve the attach predicate',
  passes.includes('const pathFollowAttachAttrActive = resolvePathFollow(config).attach.active;'));
// PIN RE-RECORDED 2026-12-13 (G3-14 STEER): the steer
// term (steerPathAssetAttrActive) was appended after the
// attach term, so the attach term is no longer the last
// one. The pin now requires both terms in order, with the
// attach term itself unchanged.
check('uAttrEnabled: the enumeration carries the attach term',
  /uAttrEnabled\.value = !!attrTex && \([^;]*\|\| pathFollowAttachAttrActive \|\| steerPathAssetAttrActive\)/.test(passes));
// The hold's own enable keeps requiring the texture (unchanged).
check('the hold enable still requires the attribute texture',
  passes.includes('fu.uPathFollowAttachEnabled.value = pathFollow.attach.active && !!args.attrTex'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
