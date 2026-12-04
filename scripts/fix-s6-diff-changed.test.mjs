/**
 * FIX-S6-DIFF — diff の isChanged の3つの欠けを検証する。
 * #6a センチネル分岐が rawFromReader の有無で早期 return し、rawMap を
 *     渡さない呼び出しでは対象キーの変更が常に「なし」になった。
 * #6b 明示 null が ?? で既定値に吸収され「変更なし」になった。
 * #6c NaN が数値分岐の比較を全て false にし「変更なし」になった。
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.fix-s6-diff-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.fix-s6-diff-bundle.mjs');

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

writeFileSync(ENTRY, `
import { isChanged, computeDiff } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/diff.ts'))};
export { isChanged, computeDiff };
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true }); rmSync(BUNDLE, { force: true });

const numEntry = { key: 'n', type: 'number', default: 100 };
const arrEntry = { key: 'a', type: 'array', default: [1, 2] };
const objEntry = { key: 'o', type: 'object', default: { x: 1 } };
const strEntry = { key: 's', type: 'string', default: 'abc' };
const sentinelEntry = {
  key: 'g', type: 'string', default: '',
  persistence: { emptySentinelConfirmed: true },
};
const sentinelObjEntry = {
  key: 'g2', type: 'string', default: { nodes: [] },
  persistence: { emptySentinelConfirmed: true },
};

// --- #6a: sentinel keys without raw info compare by value ---
{
  check('sentinel: no raw + value equals default -> unchanged',
    M.isChanged(sentinelEntry, '') === false);
  check('sentinel: no raw + value differs -> changed (was always false)',
    M.isChanged(sentinelEntry, '{"a":1}') === true);
  check('sentinel(obj default): no raw + equal -> unchanged',
    M.isChanged(sentinelObjEntry, { nodes: [] }) === false);
  check('sentinel(obj default): no raw + differs -> changed',
    M.isChanged(sentinelObjEntry, { nodes: [1] }) === true);
  // with raw supplied, presence still decides
  check('sentinel: raw empty string -> unchanged', M.isChanged(sentinelEntry, 'whatever', '') === false);
  check('sentinel: raw sentinel -> changed', M.isChanged(sentinelEntry, '', '[]') === true);
  check('sentinel: raw value -> changed', M.isChanged(sentinelEntry, '', '{"a":1}') === true);
  // computeDiff without rawMap now sees the change
  const diff = M.computeDiff({ g: '{"a":1}' }, [sentinelEntry]);
  check('computeDiff: sentinel change found without rawMap', diff.includes('g'));
  const diffClean = M.computeDiff({ g: '' }, [sentinelEntry]);
  check('computeDiff: sentinel at default not in diff', !diffClean.includes('g'));
}
// --- #6b: explicit null is a change for array/object defaults ---
{
  check('null: array default + null current -> changed (was absorbed)',
    M.isChanged(arrEntry, null) === true);
  check('null: object default + null current -> changed',
    M.isChanged(objEntry, null) === true);
  check('null: undefined current still means absent -> unchanged',
    M.isChanged(arrEntry, undefined) === false);
  check('null: equal array -> unchanged', M.isChanged(arrEntry, [1, 2]) === false);
  check('null: different array -> changed', M.isChanged(arrEntry, [1, 3]) === true);
  check('null: equal object -> unchanged', M.isChanged(objEntry, { x: 1 }) === false);
}
// --- #6c: NaN is a change ---
{
  check('NaN: number default + NaN current -> changed (was false)',
    M.isChanged(numEntry, NaN) === true);
  check('NaN: within tolerance -> unchanged', M.isChanged(numEntry, 100 + 1e-7) === false);
  check('NaN: beyond tolerance -> changed', M.isChanged(numEntry, 101) === true);
  check('NaN: Infinity current -> changed', M.isChanged(numEntry, Infinity) === true);
  const diff = M.computeDiff({ n: NaN }, [numEntry]);
  check('computeDiff: NaN found in diff', diff.includes('n'));
}
// --- regression: plain types unchanged ---
{
  check('regression: string equal', M.isChanged(strEntry, 'abc') === false);
  check('regression: string differs', M.isChanged(strEntry, 'abd') === true);
  check('regression: number equal', M.isChanged(numEntry, 100) === false);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('ALL PASS');
