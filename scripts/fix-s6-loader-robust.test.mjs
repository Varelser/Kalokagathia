/**
 * FIX-S6-LOADER — keyRegistry loader の堅牢化を検証する。
 * #5a defaults.synthPattern を無条件に配列として扱い、欠けていれば
 *     load() が TypeError だった。
 * #5b arrayKeys の既定値フォールバックも非配列で同様に落ちた。
 * #5c synthPattern の NaN が typeof 判定を通りクランプされず伝播した。
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.fix-s6-loader-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.fix-s6-loader-bundle.mjs');

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

writeFileSync(ENTRY, `
import { buildLoader } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/loader.ts'))};
export { buildLoader };
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true }); rmSync(BUNDLE, { force: true });

const entry = (key, def, inArrayKeys = false) => ({
  key, type: 'unknown', default: def, sources: inArrayKeys ? { inArrayKeys: true } : {},
});

// --- #5a: no synthPattern entry at all -> load() must not throw ---
{
  const loader = M.buildLoader([entry('someKey', 1)]);
  let out = null, threw = null;
  try { out = loader.load({}); } catch (e) { threw = e; }
  check('missing synthPattern: load does not throw', threw === null, String(threw));
  check('missing synthPattern: pattern degrades to []',
    Array.isArray(out?.synthPattern) && out.synthPattern.length === 0);
  let out2 = null, threw2 = null;
  try { out2 = loader.load({ synthPattern: [3, 4] }); } catch (e) { threw2 = e; }
  check('missing synthPattern: candidate pattern does not throw either', threw2 === null, String(threw2));
}
// --- #5a': synthPattern entry with a non-array default ---
{
  const loader = M.buildLoader([entry('synthPattern', 'bogus')]);
  let threw = null;
  try { loader.load({}); } catch (e) { threw = e; }
  check('non-array synthPattern default: load does not throw', threw === null, String(threw));
}
// --- #5c: NaN / Infinity fall back to the default element; clamps hold ---
{
  const loader = M.buildLoader([entry('synthPattern', [1, 2, 3])]);
  const out = loader.load({ synthPattern: [NaN, 20, -4] });
  check('NaN element falls back to default', out.synthPattern[0] === 1, JSON.stringify(out.synthPattern));
  check('over-range clamps to 15', out.synthPattern[1] === 15);
  check('under-range clamps to 0', out.synthPattern[2] === 0);
  const outInf = loader.load({ synthPattern: [Infinity, 7.6, 'x'] });
  check('Infinity element falls back to default', outInf.synthPattern[0] === 1);
  check('fraction rounds', outInf.synthPattern[1] === 8);
  check('non-number element falls back to default', outInf.synthPattern[2] === 3);
  check('no NaN anywhere in output', out.synthPattern.every((v) => Number.isFinite(v)));
  const outNone = loader.load({});
  check('absent candidate pattern returns default copy',
    JSON.stringify(outNone.synthPattern) === '[1,2,3]' && outNone.synthPattern !== loader.defaults.synthPattern);
}
// --- #5b: arrayKeys fallback with a non-array default ---
{
  const loader = M.buildLoader([
    entry('synthPattern', [0]),
    entry('weirdArr', 42, true),
    entry('realArr', [9], true),
  ]);
  let out = null, threw = null;
  try { out = loader.load({}); } catch (e) { threw = e; }
  check('arrayKeys: non-array default does not throw', threw === null, String(threw));
  check('arrayKeys: non-array default passes through as fallback', out?.weirdArr === 42);
  let out2 = null, threw2 = null;
  try { out2 = loader.load({ weirdArr: 'nope', realArr: 'nope' }); } catch (e) { threw2 = e; }
  check('arrayKeys: non-array candidate does not throw', threw2 === null, String(threw2));
  check('arrayKeys: real array default restored', JSON.stringify(out2?.realArr) === '[9]');
  const src = [5, 6];
  const out3 = loader.load({ realArr: src });
  check('arrayKeys: array candidate copied (not aliased)',
    JSON.stringify(out3.realArr) === '[5,6]' && out3.realArr !== src);
}
// --- regression: normal registry shape unchanged ---
{
  const loader = M.buildLoader([
    entry('synthPattern', [0, 1, 2]),
    entry('gpgpuCount', 4096),
    entry('particleColor', 'white'),
    entry('backgroundColor', 'black'),
  ]);
  const out = loader.load({ gpgpuCount: 8192 });
  check('regression: candidate wins over default', out.gpgpuCount === 8192);
  check('regression: defaults fill gaps', JSON.stringify(out.synthPattern) === '[0,1,2]');
  check('regression: contrast rule intact', out.backgroundColor === 'black');
  const clash = loader.load({ particleColor: 'white', backgroundColor: 'white' });
  check('regression: contrast rule flips background', clash.backgroundColor === 'black');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('ALL PASS');
