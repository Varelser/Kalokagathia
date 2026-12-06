// EXT-4 dedicated test: the procedural (script-operator)
// registration connection (EXT-METHOD-DESIGN).
// Pins: (1) intake — a script-operator package whose items do
// not carry a string code is refused at registration, a
// well-formed one registers; (2) the take-in list covers
// referenced records only (master off or disabled -> nothing,
// and the master-off case reports nothing as a problem
// either: unreferenced is not an error); (3) an item failing
// the house static check is reported as a problem with its
// reason and never becomes an entry; (4) a built node has the
// script kind and folds through the real pipeline evaluation:
// with a baked result it folds to the list, without one it
// reports script-not-baked (values are never fabricated).
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log('PASS:', name); } else { fail++; console.log('FAIL:', name); } };

const dir = mkdtempSync(join(tmpdir(), 'ext4-'));
const outfile = join(dir, 'bundle.mjs');
await build({
  stdin: {
    contents: `
export { registerExtensionPackage, setExtensionEnabled, getExtensionRecords } from './lib/gpgpuExtensionStore';
export { listExtensionScriptNodes, buildScriptNodeFromExtensionEntry, extensionScriptItemIssue } from './lib/gpgpuExtensionScriptNodes';
export { evaluatePipelineLists } from './lib/pipelineListEval';
export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults';
`,
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, format: 'esm', outfile, logLevel: 'silent',
});
const M = await import(pathToFileURL(outfile).href);
const known = new Set(Object.keys(M.DEFAULT_CONFIG));

const goodCode = 'import math\nresult = [1.0, 2.0]';
const badCode = 'import os\nresult = []';
const pkg = (items) => ({
  manifest: { id: 'example.hello-op', name: '演算子', nameEn: 'Op', version: '1.0.0', kind: 'script-operator', apiMin: 1, apiMax: 1 },
  items,
});

check('1 package without a code string is refused at intake',
  M.registerExtensionPackage(pkg([{ name: 'op-a', data: { result: [1] } }]), known).ok === false
  && M.getExtensionRecords().length === 0);
check('1b well-formed script-operator package registers',
  M.registerExtensionPackage(pkg([
    { name: 'op-baked', data: { code: goodCode, result: [1, 2, 3] } },
    { name: 'op-unbaked', data: { code: goodCode } },
    { name: 'op-bad', data: { code: badCode, result: [] } },
  ]), known).ok === true);

check('2 nothing is listed while the record is disabled',
  M.listExtensionScriptNodes(M.getExtensionRecords(), true).entries.length === 0);
M.setExtensionEnabled('example.hello-op', true);
check('2b nothing is listed while the master switch is off',
  M.listExtensionScriptNodes(M.getExtensionRecords(), false).entries.length === 0
  && M.listExtensionScriptNodes(M.getExtensionRecords(), false).problems.length === 0);

const listed = M.listExtensionScriptNodes(M.getExtensionRecords(), true);
check('3 passing items are listed (baked and unbaked)',
  listed.entries.length === 2 && listed.entries.some((e) => e.itemName === 'op-baked' && JSON.stringify(e.result) === '[1,2,3]'));
check('3b the statically rejected item is a problem with a reason, never an entry',
  listed.problems.length === 1 && listed.problems[0].itemName === 'op-bad' && listed.problems[0].error.length > 0
  && !listed.entries.some((e) => e.itemName === 'op-bad'));

{ const baked = listed.entries.find((e) => e.itemName === 'op-baked');
  const node = M.buildScriptNodeFromExtensionEntry(baked, 'ext-node-1');
  check('4 built node is a script node carrying code, result and origin',
    node.kind === 'script' && node.params.code === goodCode && JSON.stringify(node.params.result) === '[1,2,3]' && node.params.extensionId === 'example.hello-op');
  const graph = { format: 'pipeline-graph-v1', nodes: [node], edges: [] };
  const folded = M.evaluatePipelineLists(graph, []);
  const value = folded.values.get('ext-node-1');
  check('4b the baked node folds to its list through the real evaluation',
    value !== undefined && value.type === 'list' && JSON.stringify(value.values) === '[1,2,3]' && folded.problems.length === 0);
  const unbaked = M.buildScriptNodeFromExtensionEntry(listed.entries.find((e) => e.itemName === 'op-unbaked'), 'ext-node-2');
  const folded2 = M.evaluatePipelineLists({ format: 'pipeline-graph-v1', nodes: [unbaked], edges: [] }, []);
  check('4c an unbaked node reports script-not-baked (no fabricated value)',
    folded2.values.get('ext-node-2') === undefined && folded2.problems.some((p) => p.nodeId === 'ext-node-2' && p.reason === 'script-not-baked'));
}

console.log(fail === 0 ? 'ALL PASS' : `${fail} FAILURES`);
process.exit(fail === 0 ? 0 : 1);
