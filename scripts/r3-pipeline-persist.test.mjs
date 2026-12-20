#!/usr/bin/env node
// r3-pipeline-persist.test.mjs — R3 findings M2 (attr exprs baseline made
// visible), M3 (invalid graph text is handed back, not lost), L11 (a throwing
// compile no longer escapes the save / diagnostic).
// Run: node scripts/r3-pipeline-persist.test.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0; let checks = 0;
const check = (name, cond) => { checks += 1; if (!cond) { failures += 1; console.error(`FAIL: ${name}`); } };

const realCompiler = join(ROOT, 'lib/pipelineCompiler.ts');
const throwPlugin = {
  name: 'throwing-compiler',
  setup(b) {
    b.onResolve({ filter: /\/pipelineCompiler$/ }, (a) => (a.importer.endsWith('pipelinePersist.ts') ? { path: 'virtual-compiler', namespace: 'vc' } : null));
    b.onLoad({ filter: /.*/, namespace: 'vc' }, () => ({
      loader: 'js', resolveDir: ROOT,
      contents: `
import * as R from ${JSON.stringify(realCompiler)};
export * from ${JSON.stringify(realCompiler)};
export function compilePipelineGraph(...args) {
  if (globalThis.__r3CompileThrows) throw new Error('boom');
  return R.compilePipelineGraph(...args);
}`,
    }));
  },
};
async function load(rel, plugins = []) {
  const out = await build({ entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const PS = await load('lib/pipelinePersist.ts', [throwPlugin]);
const P = await load('lib/pipelineGraph.ts');
const graphOf = (nodes, edges = []) => P.validatePipelineGraph({ format: 'pipeline-graph-v1', nodes, edges }).graph;
const exprNode = (id, outputSlot, expr) => ({ id, kind: 'expression', label: id, enabled: true, params: { expr, outputSlot } });
const claiming = () => graphOf([exprNode('n1', 'coef', 'age * 2.0')]);

// ---- M2 ------------------------------------------------------------------------------
{
  const noExprs = PS.savePipelineGraphToConfig(claiming(), { attrNames: ['a', 'b', 'c', 'd'], attrNames2: ['i', 'j', 'k', 'l'] });
  check('m2a claiming without current.attrExprs still saves (existing behaviour kept)', noExprs.ok === true && noExprs.patch.gpgpuAttrExprs !== undefined);
  check('m2b ...but the result says the unclaimed expressions were assumed empty', noExprs.attrExprsAssumedEmpty === true);
  const withExprs = PS.savePipelineGraphToConfig(claiming(), { attrNames: ['a', 'b', 'c', 'd'], attrNames2: ['i', 'j', 'k', 'l'], attrExprs: ['hand', '', '', ''] });
  check('m2c with current.attrExprs the flag is not raised and the hand expression is kept',
    withExprs.attrExprsAssumedEmpty !== true && withExprs.patch.gpgpuAttrExprs.length > 0);
  const noClaim = PS.savePipelineGraphToConfig(graphOf([{ id: 'pool', kind: 'pool-source', label: 'Pool', enabled: true }]));
  check('m2d a graph claiming nothing never raises it (no attr keys written)', noClaim.attrExprsAssumedEmpty !== true && noClaim.patch.gpgpuAttrExprs === undefined);
}

// ---- M3 ------------------------------------------------------------------------------
{
  const text = '{"format":"pipeline-graph-v1","nodes":[{"broken":true}],"edges":[]}';
  const loaded = PS.loadPipelineCore({ gpgpuPipelineGraph: text, gpgpuParticleRulesLive: '[]' });
  check('m3a invalid stored graph still loads as invalid-graph', loaded.source === 'invalid-graph');
  check('m3b the original text is returned so the caller can keep or back it up', loaded.rawGraph === text);
  const notJson = PS.loadPipelineCore({ gpgpuPipelineGraph: '{oops' });
  check('m3c unparseable JSON also hands back its text', notJson.source === 'invalid-graph' && notJson.rawGraph === '{oops');
  const good = PS.loadPipelineCore({});
  check('m3d non-invalid sources carry no rawGraph', good.rawGraph === undefined);
}

// ---- L11 -----------------------------------------------------------------------------
{
  globalThis.__r3CompileThrows = true;
  let saved; let threw = false;
  try { saved = PS.savePipelineGraphToConfig(claiming(), { attrNames: ['a'] }); } catch { threw = true; }
  check('l11a a throwing compile does not escape savePipelineGraphToConfig', threw === false);
  check('l11b ...it is refused wholesale with a reason and no patch', saved && saved.ok === false && saved.reason === 'compile-failed' && saved.patch === null);
  const validText = P.serializePipelineGraph(claiming());
  let diag; threw = false;
  try { diag = PS.checkPipelineConfigConsistency({ gpgpuPipelineGraph: validText }); } catch { threw = true; }
  check('l11c a throwing compile does not escape the consistency diagnostic', threw === false);
  check('l11d ...and the config is reported as inconsistent', diag && diag.consistent === false && diag.graphPresent === true);
  globalThis.__r3CompileThrows = false;
  const fine = PS.savePipelineGraphToConfig(claiming(), { attrNames: ['a'] });
  check('l11e with a healthy compiler nothing changes', fine.ok === true);
}

console.log(`r3-pipeline-persist: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
