// Gap J regression pin (2026-12-02): the local time
// table read the final attribute texture through a
// dark gate — both sim passes zero their table count
// while the texture is null, but the attribute bake's
// standing condition had no term for the table, so a
// table-only configuration never stood the bake and
// the whole table silently did nothing (attr-consumer
// enumeration crosscheck 2026-12-01, gap J). The fix
// adds the local-time module's own variant resolution
// to the standing condition. This test pins the
// predicate's truth table and the wiring point.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gap-j-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { localTimeVariantActive, resolveLocalTime } from './lib/gpgpuLocalTime.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const GROUPS_JSON = JSON.stringify([
  { id: 'gpred', name: 'P', source: { kind: 'predicate', predicate: { slot: 0, mode: 'band', low: 0.2, high: 0.8, invert: false } } },
  { id: 'gsnap', name: 'S', source: { kind: 'snapshot', indicesB64: 'AAAA' } },
]);
const table = (entries) => JSON.stringify(entries);

// -- the standing predicate's truth table ---------------------------------------
check('stands: authored entry on a predicate group, factor 3',
  M.localTimeVariantActive({ gpgpuLocalTimeGroups: table([{ group: 'gpred', factor: 3 }]), gpgpuGroupsData: GROUPS_JSON }) === true);
check('stands: authored entry on a predicate group, factor 0 (freeze)',
  M.localTimeVariantActive({ gpgpuLocalTimeGroups: table([{ group: 'gpred', factor: 0 }]), gpgpuGroupsData: GROUPS_JSON }) === true);
check('dark: identity factor 1 is dropped',
  M.localTimeVariantActive({ gpgpuLocalTimeGroups: table([{ group: 'gpred', factor: 1 }]), gpgpuGroupsData: GROUPS_JSON }) === false);
check('dark: entry on an unknown group is dropped',
  M.localTimeVariantActive({ gpgpuLocalTimeGroups: table([{ group: 'nope', factor: 3 }]), gpgpuGroupsData: GROUPS_JSON }) === false);
check('dark: entry on a baked group that is not resident is dropped',
  M.localTimeVariantActive({ gpgpuLocalTimeGroups: table([{ group: 'gsnap', factor: 3 }]), gpgpuGroupsData: GROUPS_JSON }) === false);
check('dark: empty table', M.localTimeVariantActive({ gpgpuLocalTimeGroups: '[]', gpgpuGroupsData: GROUPS_JSON }) === false);
check('dark: defaults', M.localTimeVariantActive({}) === false);

// -- wiring point: the bake's standing condition --------------------------------
const runtime = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
check('standing: the runtime resolves the local time predicate',
  runtime.includes('const localTimeAttrStands = localTimeVariantActive(config);'));
check('standing: the signature carries the local time term',
  // PIN RE-RECORDED 2026-12-02 (CROWD-BEHAVIOR-S2): a further
  // term (crowdBehaviorAttrStands) was appended after the
  // local time term, so it is no longer the last one. The
  // pin now requires the term's presence, not its position.
  // (Same re-record as gaps G/H/I/J.)
  /const attrSignature = \([^)]*\|\| localTimeAttrStands(\s*\|\||\))/.test(runtime));

// The consumption side is unchanged (both passes keep
// zeroing the count while the texture is null).
const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
check('the velocity pass still zeroes the count without the texture',
  passes.includes('velSimMat.uniforms.uLocalTimeCount.value = attrTex ? localTime.entries.length : 0;'));
check('the position pass still zeroes the count without the texture',
  passes.includes('posSimMat.uniforms.uLocalTimeCount.value = !!args.attrTex && !args.suppressGroupKill ? localTime.entries.length : 0;'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
