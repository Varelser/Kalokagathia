// WP28 stage 2: group hierarchy — the parent reference on
// group definitions (no new key), the backward-compatible
// reading (no parent = top-level), hierarchy validation
// (unknown parent / cycle / caps) and the tree helpers
// (roots / children / depth / path / flatten / summary).
// Legacy payloads without the field parse and re-serialise
// byte-identically.
// Run: node scripts/layer1-wp28-stage2-group-hierarchy.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wp28s2-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
await build({
  stdin: {
    contents: `
      export {
        parseGpgpuGroups, serializeGpgpuGroups,
        GPGPU_GROUP_TREE_MAX_DEPTH, GPGPU_GROUP_TREE_MAX_CHILDREN,
        groupChildrenOf, groupTreeRoots, groupDepthOf, groupPathOf,
        flattenGroupTree, groupTreeSummary, validateGroupHierarchy,
      } from './lib/gpgpuGroups.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const pred = { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } };
const def = (id, parentId) => (parentId
  ? { id, name: id, source: pred, parentId }
  : { id, name: id, source: pred });

// -- backward compatibility ------------------------------------------------------
const legacyText = JSON.stringify([def('a'), def('b')]);
const legacy = M.parseGpgpuGroups(legacyText);
check('legacy defs parse with no parent', legacy.every((d) => d.parentId === undefined));
check('legacy payload re-serialises byte-identically',
  M.serializeGpgpuGroups(legacy) === legacyText);
check('legacy defs are all roots', M.groupTreeRoots(legacy).length === 2);
check('legacy hierarchy validates clean', M.validateGroupHierarchy(legacy).length === 0);

// -- hierarchy ---------------------------------------------------------------------
const tree = M.parseGpgpuGroups(JSON.stringify([
  def('root'), def('mid', 'root'), def('leaf', 'mid'), def('side', 'root'), def('alone'),
]));
check('parent reference survives the round trip',
  M.parseGpgpuGroups(M.serializeGpgpuGroups(tree)).find((d) => d.id === 'leaf').parentId === 'mid');
check('roots are the parentless defs', eq(M.groupTreeRoots(tree).map((d) => d.id), ['root', 'alone']));
check('children of root', eq(M.groupChildrenOf(tree, 'root').map((d) => d.id), ['mid', 'side']));
check('depth counts from the root', M.groupDepthOf(tree, 'leaf') === 2 && M.groupDepthOf(tree, 'root') === 0);
check('path joins ids from the root', M.groupPathOf(tree, 'leaf') === '/root/mid/leaf');
check('flatten is depth-first tree order',
  eq(M.flattenGroupTree(tree).map((d) => d.id), ['root', 'mid', 'leaf', 'side', 'alone']));
const summary = M.groupTreeSummary(tree);
check('summary', summary.roots === 2 && summary.depth === 2 && summary.maxChildren === 2);
check('a well-formed tree validates clean', M.validateGroupHierarchy(tree).length === 0);

// -- validation ----------------------------------------------------------------------
const unknown = M.parseGpgpuGroups(JSON.stringify([def('x', 'ghost')]));
check('unknown parent is reported',
  M.validateGroupHierarchy(unknown).some((p) => p.groupId === 'x' && p.kind === 'unknown-parent'));
const cyclic = M.parseGpgpuGroups(JSON.stringify([def('p', 'q'), def('q', 'p')]));
check('a cycle is reported for both members',
  M.validateGroupHierarchy(cyclic).filter((p) => p.kind === 'cycle').length === 2);
const selfParent = M.parseGpgpuGroups(JSON.stringify([def('s', 's')]));
check('a self-parent is dropped at parse (reads as top-level)',
  selfParent[0].parentId === undefined);
let deep = [def('d0')];
for (let i = 1; i <= M.GPGPU_GROUP_TREE_MAX_DEPTH + 1; i++) deep.push(def(`d${i}`, `d${i - 1}`));
const deepDefs = M.parseGpgpuGroups(JSON.stringify(deep));
check('depth beyond the cap is reported',
  M.validateGroupHierarchy(deepDefs).some((p) => p.kind === 'depth-exceeded'));
check('flatten keeps unreachable defs instead of dropping them',
  M.flattenGroupTree(cyclic).length === 2);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
