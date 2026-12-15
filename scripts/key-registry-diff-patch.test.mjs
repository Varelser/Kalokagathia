// Key registry D+E (diff / recipe hash / Delta Patch tools).
// Ports the Phase 1B/1D reference test cases to the TypeScript
// modules and pins the pure-TS sha256 against node:crypto, so the
// tool hashes are identical to the reference implementations.
// These are export/import tools; the preset internal format is
// unchanged. Run: node scripts/key-registry-diff-patch.test.mjs
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'key-registry-diff-patch-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { KEY_REGISTRY } from './lib/keyRegistry/index.ts';
      export { sha256Hex } from './lib/keyRegistry/sha256.ts';
      export { computeDiff, recipeHash, resolveLayers } from './lib/keyRegistry/diff.ts';
      export { createPatch, serializePatch, parsePatch, validatePatch, patchHash, applyPatchFiles } from './lib/keyRegistry/deltaPatch.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}
const registry = M.KEY_REGISTRY;

// ---- sha256 equivalence with node:crypto ----
for (const s of ['', 'abc', 'kalokagathia-delta-patch', '{"gpgpuCount":100}', '日本語のテキスト', 'x'.repeat(5000)]) {
  const expected = createHash('sha256').update(s, 'utf8').digest('hex');
  check(`sha256 matches node:crypto (len ${s.length})`, M.sha256Hex(s) === expected);
}

// ---- diff + recipe hash (Phase 1B cases) ----
const base = Object.fromEntries(registry.map((e) => [e.key, e.default]));
const h1 = M.recipeHash({ ...base, gpgpuCount: 100 }, registry);
const h2 = M.recipeHash({ ...base, gpgpuCount: 100.0000001 }, registry);
check('recipe hash stable under float32 noise', h1.hash === h2.hash, `${h1.hash} vs ${h2.hash}`);
const h3 = M.recipeHash({ ...base, gpgpuCount: 101 }, registry);
check('recipe hash differs on real change', h3.hash !== h1.hash);
check('recipe diff holds only changed keys', Object.keys(h1.diff).join() === 'gpgpuCount', Object.keys(h1.diff).join());
check('recipe hash equals node:crypto of the canonical JSON',
  h1.hash === createHash('sha256').update(h1.canonicalJson, 'utf8').digest('hex'));
const dlist = M.computeDiff({ ...base, gpgpuCount: 100 }, registry);
check('diff filter finds the change', dlist.join() === 'gpgpuCount', dlist.join());

// ---- layer composition (category order + conflicts) ----
{
  const lay = M.resolveLayers(registry, {}, [
    { id: 'a-optics', category: 'optics', ops: { gpgpuCount: 500 } },
    { id: 'b-physics', category: 'physics', ops: { gpgpuCount: 300 } },
  ], {});
  check('category order wins (optics after physics)', lay.state.gpgpuCount === 500 && lay.provenance.gpgpuCount === 'patch:a-optics',
    `${lay.state.gpgpuCount}/${lay.provenance.gpgpuCount}`);
  check('conflict recorded', lay.conflicts.some((c) => c.key === 'gpgpuCount' && c.to === 'patch:a-optics'));
}

// ---- Delta Patch (Phase 1D cases) ----
const someNumber = registry.find((e) => e.type === 'number' && e.range);
const someBool = registry.find((e) => e.type === 'boolean');
const sentinel = registry.find((e) => e.persistence?.emptySentinelConfirmed);
const p1 = M.createPatch({ id: 'p1', category: 'physics', ops: { [someNumber.key]: someNumber.range.min, [someBool.key]: true } }, registry);
const back = M.parsePatch(M.serializePatch(p1), registry);
check('patch roundtrip preserves hash', back.hash === p1.hash && M.patchHash(back) === p1.hash);
check('patch roundtrip preserves ops', JSON.stringify(back.ops) === JSON.stringify(p1.ops));
const p2 = M.createPatch({ id: 'p2', category: 'physics', ops: { [someNumber.key]: someNumber.range.min + 1e-9 } }, registry);
const p3 = { ...p2, ops: { [someNumber.key]: Math.fround(someNumber.range.min + 1e-9) } };
check('float32-normalised patch hash stability', M.patchHash(p2) === M.patchHash(p3));
check('unknown key rejected', !M.validatePatch({ format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics', ops: { noSuchKeyXYZ: 1 } }, registry).ok);
check('out of range rejected', !M.validatePatch({ format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics', ops: { [someNumber.key]: someNumber.range.max + 1 } }, registry).ok);
check('sentinel key exists', !!sentinel);
if (sentinel) {
  const noList = { format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'geometry', ops: { [sentinel.key]: '[]' } };
  check('sentinel without listing rejected', !M.validatePatch(noList, registry).ok);
  const withList = M.createPatch({ id: 's1', category: 'geometry', ops: { [sentinel.key]: '[]' }, explicitEmptySentinels: [sentinel.key] }, registry);
  check('sentinel with listing accepted', withList.explicitEmptySentinels.includes(sentinel.key));
}
check('bad category rejected', !M.validatePatch({ format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'bogus', ops: {} }, registry).ok);
{
  const key = someNumber.key;
  const mid = someNumber.range.min + (someNumber.range.max - someNumber.range.min) / 2;
  const pa = M.createPatch({ id: 'a-optics', category: 'optics', ops: { [key]: someNumber.range.max } }, registry);
  const pb = M.createPatch({ id: 'b-physics', category: 'physics', ops: { [key]: mid } }, registry);
  const applied = M.applyPatchFiles(registry, {}, [pa, pb], {});
  check('patch files compose in category order', applied.state[key] === someNumber.range.max && applied.provenance[key] === 'patch:a-optics');
}

// ---- THEME2 (2026-12-07, 2-A): validatePatch enforces allowedValues
// and tolerates open-ended ranges (absent max constrains nothing).
{
  const disc = registry.find((e) => Array.isArray(e.range?.allowedValues));
  check('theme2 a discrete (allowedValues) entry exists', !!disc, 'none found');
  if (disc) {
    const okVal = { format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics', ops: { [disc.key]: disc.range.allowedValues[0] } };
    check('theme2 allowedValues member accepted', M.validatePatch(okVal, registry).ok);
    const badVal = { format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics', ops: { [disc.key]: disc.range.allowedValues[disc.range.allowedValues.length - 1] + 1 } };
    check('theme2 allowedValues non-member rejected', !M.validatePatch(badVal, registry).ok);
  }
  const open = registry.find((e) => e.range && typeof e.range.min === 'number' && e.range.max === undefined && e.range.step === 1);
  check('theme2 an open-ended entry exists', !!open, 'none found');
  if (open) {
    const big = { format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics', ops: { [open.key]: open.range.min + 100000 } };
    check('theme2 open-ended range accepts a large value (no max)', M.validatePatch(big, registry).ok);
    const below = { format: 'kalokagathia-delta-patch', version: 1, id: 'x', category: 'physics', ops: { [open.key]: open.range.min - 1 } };
    check('theme2 open-ended range still rejects below-min', !M.validatePatch(below, registry).ok);
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
