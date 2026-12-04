/**
 * FIX-S6-DELTA — deltaPatch の型判定とセンチネルの自己矛盾の修正を検証する。
 * #4a typeOk の 'object' が配列を通していた。
 * #4b センチネル検証が型判定の後にあり、array/object 型キーへ正しく
 *     申告した '[]'/'{}' が type mismatch で必ず拒否されていた。
 * #4c リテラル無しユニオン (number|string 等) が常時 true で素通りした。
 *     あわせて 'x' | 'y' | null の null が誤って拒否されていた。
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.fix-s6-delta-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.fix-s6-delta-bundle.mjs');

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

writeFileSync(ENTRY, `
import { validatePatch, createPatch } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/deltaPatch.ts'))};
export { validatePatch, createPatch };
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true }); rmSync(BUNDLE, { force: true });

const ENTRIES = [
  { key: 'arrKey', type: 'array', persistence: { emptySentinelConfirmed: true } },
  { key: 'objKey', type: 'object', persistence: { emptySentinelConfirmed: true } },
  { key: 'plainObj', type: 'object' },
  { key: 'numKey', type: 'number' },
  { key: 'unionKey', type: "'a' | 'b' | null" },
  { key: 'primUnion', type: 'number|string' },
  { key: 'namedUnion', type: 'ParticleBurstMode | OtherMode' },
  { key: 'strSentinel', type: 'string', persistence: { emptySentinelConfirmed: true } },
];
const patch = (ops, sentinels) => ({
  format: 'kalokagathia-delta-patch', version: 1, id: 't', category: 'physics',
  explicitEmptySentinels: sentinels ?? [], ops,
});
const hasErr = (v, frag) => v.errors.some((e) => e.includes(frag));

// --- #4a: object does not admit arrays ---
{
  const v = M.validatePatch(patch({ plainObj: [1, 2] }), ENTRIES);
  check('object: array value rejected', !v.ok && hasErr(v, 'type mismatch'));
  check('object: plain object accepted', M.validatePatch(patch({ plainObj: { a: 1 } }), ENTRIES).ok);
  check('object: null rejected', !M.validatePatch(patch({ plainObj: null }), ENTRIES).ok);
}
// --- #4b: declared sentinels on array/object keys validate ---
{
  check('sentinel: declared [] on array key ok',
    M.validatePatch(patch({ arrKey: '[]' }, ['arrKey']), ENTRIES).ok);
  check('sentinel: declared {} on object key ok',
    M.validatePatch(patch({ objKey: '{}' }, ['objKey']), ENTRIES).ok);
  const undeclared = M.validatePatch(patch({ arrKey: '[]' }), ENTRIES);
  check('sentinel: undeclared [] on confirmed key rejected by sentinel rule',
    !undeclared.ok && hasErr(undeclared, 'must be listed in explicitEmptySentinels'));
  check('sentinel: undeclared [] is not double-reported as type mismatch',
    !hasErr(undeclared, 'type mismatch'));
  const created = M.createPatch(
    { id: 's', category: 'physics', ops: { arrKey: '[]' }, explicitEmptySentinels: ['arrKey'] }, ENTRIES);
  check('sentinel: createPatch with declared sentinel succeeds', created.explicitEmptySentinels.includes('arrKey'));
  // string-typed confirmed keys keep their existing behavior
  check('sentinel: string key with declared [] still ok',
    M.validatePatch(patch({ strSentinel: '[]' }, ['strSentinel']), ENTRIES).ok);
  // a real array value on the array key still validates as a value
  check('sentinel: real array value ok', M.validatePatch(patch({ arrKey: [1, 2] }), ENTRIES).ok);
  check('sentinel: wrong-typed value still rejected',
    !M.validatePatch(patch({ arrKey: 'not-an-array' }), ENTRIES).ok);
}
// --- #4c: unions are validated member by member ---
{
  check('union: literal member ok', M.validatePatch(patch({ unionKey: 'a' }), ENTRIES).ok);
  check('union: null member ok', M.validatePatch(patch({ unionKey: null }), ENTRIES).ok);
  check('union: unlisted literal rejected', !M.validatePatch(patch({ unionKey: 'c' }), ENTRIES).ok);
  check('union: number rejected', !M.validatePatch(patch({ unionKey: 5 }), ENTRIES).ok);
  check('primUnion: number ok', M.validatePatch(patch({ primUnion: 5 }), ENTRIES).ok);
  check('primUnion: string ok', M.validatePatch(patch({ primUnion: 'x' }), ENTRIES).ok);
  check('primUnion: boolean rejected (was always-true)', !M.validatePatch(patch({ primUnion: true }), ENTRIES).ok);
  check('primUnion: array rejected', !M.validatePatch(patch({ primUnion: [] }), ENTRIES).ok);
  check('namedUnion: named types still defer', M.validatePatch(patch({ namedUnion: 'anything' }), ENTRIES).ok);
}
// --- regression: scalar types unchanged ---
{
  check('scalar: number ok', M.validatePatch(patch({ numKey: 3.5 }), ENTRIES).ok);
  check('scalar: NaN rejected', !M.validatePatch(patch({ numKey: NaN }), ENTRIES).ok);
  check('scalar: string as number rejected', !M.validatePatch(patch({ numKey: '3' }), ENTRIES).ok);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('ALL PASS');
