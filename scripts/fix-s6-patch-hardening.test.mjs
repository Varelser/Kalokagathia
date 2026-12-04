/**
 * FIX-S6-PATCH — deltaPatch／diff の残りの無防備さ（#7）を検証する。
 * #7a 未知カテゴリで CATEGORY_RANK の減算が NaN になり合成順が不定だった。
 * #7b 素のオブジェクトへの `in` 判定で 'toString' 等のプロトタイプキーが
 *     素通りした（resolveLayers の apply、validatePatch のセンチネル照合）。
 * #7c canonical 化の素の代入で '__proto__' キーがプロトタイプに化けて
 *     正規形から消えた（canonicalValue／canonicalOps）。
 * loader は候補の spread が own property を作るため混入しないことを固定する。
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.fix-s6-patch-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.fix-s6-patch-bundle.mjs');

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

writeFileSync(ENTRY, `
import { resolveLayers, canonicalValue } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/diff.ts'))};
import { validatePatch, patchHash, serializePatch, parsePatch } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/deltaPatch.ts'))};
import { buildLoader } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/loader.ts'))};
export { resolveLayers, canonicalValue, validatePatch, patchHash, serializePatch, parsePatch, buildLoader };
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true }); rmSync(BUNDLE, { force: true });

const ENTRIES = [
  { key: 'k1', type: 'number', default: 0 },
  { key: 'k2', type: 'string', default: 'd' },
];
const layer = (id, category, ops) => ({ id, category, ops });

// --- #7a: unknown categories compose deterministically (after known) ---
{
  const patches = [
    layer('u1', 'bogus-category', { k1: 111 }),
    layer('p1', 'physics', { k1: 222 }),
    layer('g1', 'geometry', { k1: 333 }),
  ];
  const r1 = M.resolveLayers(ENTRIES, {}, patches, {});
  check('unknown category applies after known ones', r1.state.k1 === 111, JSON.stringify(r1.state));
  check('provenance names the unknown layer last', r1.provenance.k1 === 'patch:u1');
  const shuffled = [patches[2], patches[0], patches[1]];
  const r2 = M.resolveLayers(ENTRIES, {}, shuffled, {});
  check('composition is input-order independent', r2.state.k1 === 111 && r2.provenance.k1 === 'patch:u1');
  const knownOnly = M.resolveLayers(ENTRIES, {}, [layer('p1', 'physics', { k1: 222 }), layer('g1', 'geometry', { k1: 333 })], {});
  check('known order unchanged (physics after geometry)', knownOnly.state.k1 === 222);
  const twoUnknown = M.resolveLayers(ENTRIES, {}, [layer('z9', 'nope', { k1: 1 }), layer('a1', 'alsono', { k1: 2 })], {});
  check('unknown categories order by id among themselves', twoUnknown.state.k1 === 1 && twoUnknown.provenance.k1 === 'patch:z9');
}
// --- #7b: prototype keys are not applied ---
{
  const edits = JSON.parse('{"toString": 5, "constructor": 6, "__proto__": {"polluted": true}, "k1": 7}');
  const r = M.resolveLayers(ENTRIES, {}, [], edits);
  check('toString edit not applied', typeof r.state.toString === 'function');
  check('constructor edit not applied', typeof r.state.constructor === 'function');
  check('__proto__ edit does not pollute Object.prototype', ({}).polluted === undefined && Object.prototype.polluted === undefined);
  check('real key still applied alongside', r.state.k1 === 7);
  check('provenance has no prototype keys',
    !Object.prototype.hasOwnProperty.call(r.provenance, 'toString')
    && !Object.prototype.hasOwnProperty.call(r.provenance, '__proto__'));
}
// --- #7b': validatePatch sentinel listing uses own-property ---
{
  const bad = {
    format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics',
    explicitEmptySentinels: ['toString'], ops: {},
  };
  const v = M.validatePatch(bad, ENTRIES);
  check('sentinel named toString is reported missing from ops',
    !v.ok && v.errors.some((e) => e.includes('toString') && e.includes('not in ops')), JSON.stringify(v.errors));
  const good = {
    format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics',
    explicitEmptySentinels: ['k2'], ops: { k2: 'v' },
  };
  check('real sentinel listing still validates', M.validatePatch(good, ENTRIES).ok);
}
// --- #7c: '__proto__' survives canonicalization as an own key ---
{
  const src = JSON.parse('{"__proto__": {"x": 1}, "a": 2}');
  const cv = M.canonicalValue(src);
  check('canonicalValue keeps __proto__ as own key',
    Object.prototype.hasOwnProperty.call(cv, '__proto__') && cv.__proto__.x === 1);
  check('canonicalValue does not pollute', ({}).x === undefined && Object.prototype.x === undefined);
  check('canonicalValue round-trips through JSON', JSON.stringify(cv) === '{"__proto__":{"x":1},"a":2}');
  // patchHash over ops carrying __proto__ must see the key (unknown to
  // the registry, but the canonical form itself must not drop it)
  const h1 = M.patchHash({ category: 'physics', ops: JSON.parse('{"__proto__": 5}') });
  const h2 = M.patchHash({ category: 'physics', ops: {} });
  check('patchHash distinguishes __proto__ ops from empty ops', h1 !== h2);
  const ser = M.serializePatch({
    format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics',
    explicitEmptySentinels: [], ops: JSON.parse('{"__proto__": 5}'),
  });
  check('serializePatch keeps __proto__ in the text', ser.includes('"__proto__": 5'), ser);
}
// --- loader: spread merge cannot be polluted by candidate keys ---
{
  const loader = M.buildLoader([
    { key: 'synthPattern', type: 'unknown', default: [0], sources: {} },
  ]);
  const candidate = JSON.parse('{"__proto__": {"polluted": true}, "synthPattern": [3]}');
  const out = loader.load(candidate);
  check('loader: candidate __proto__ does not pollute', ({}).polluted === undefined && Object.prototype.polluted === undefined);
  check('loader: normal keys still load', JSON.stringify(out.synthPattern) === '[3]');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('ALL PASS');
