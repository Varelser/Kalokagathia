// EXT-3 dedicated test: project extension references, bundling
// and reconciliation (EXT-METHOD-DESIGN, design D6 + D4b).
// Pins: (1) a project block is built only from referenced
// records (master on AND enabled), declarative packages are
// bundled, procedural ones never; no references -> no block
// (ordinary projects keep their saved shape); (2) the block
// parse is tolerant; (3) reconciliation distinguishes ok /
// missing / changed / master-off, and master-off reports every
// reference in the same shape (never a silent skip);
// (4) bundled packages register on apply and turn a missing
// reference ok, while a bundled procedural package is refused
// with a reason; (5) buildProjectData carries the block and
// parseProjectData round-trips it, and the sync/async builders
// stay deep-equal (the autosave pin).
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert';

let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log('PASS:', name); } else { fail++; console.log('FAIL:', name); } };

const dir = mkdtempSync(join(tmpdir(), 'ext3-'));
const outfile = join(dir, 'bundle.mjs');
await build({
  stdin: {
    contents: `
export {
  registerExtensionPackage, setExtensionEnabled, removeExtension, getExtensionRecords,
} from './lib/gpgpuExtensionStore';
export {
  buildExtensionProjectBlock, parseExtensionProjectBlock, reconcileExtensionProject,
  registerEmbeddedExtensions, applyExtensionProjectBlock, getExtensionProjectNotice,
  extensionProjectNoticeText,
} from './lib/gpgpuExtensionProject';
export { buildProjectData, buildProjectDataAsync, parseProjectData } from './lib/projectStateStorage';
export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults';
`,
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, format: 'esm', outfile, logLevel: 'silent',
});
const M = await import(pathToFileURL(outfile).href);

const known = new Set(Object.keys(M.DEFAULT_CONFIG));
const declPkg = () => ({
  manifest: { id: 'example.hello-rules', name: 'サンプル', nameEn: 'Sample', version: '1.0.0', kind: 'rule-set', apiMin: 1, apiMax: 1 },
  items: [{ name: 'rule-a', data: { ops: [] } }],
});
const procPkg = () => ({
  manifest: { id: 'example.hello-op', name: '演算子', nameEn: 'Op', version: '1.0.0', kind: 'script-operator', apiMin: 1, apiMax: 1 },
  items: [{ name: 'op-a', data: { code: 'result = []' } }],
});

M.registerExtensionPackage(declPkg(), known);
M.registerExtensionPackage(procPkg(), known);
check('1 no block while nothing is enabled (master on)',
  M.buildExtensionProjectBlock(M.getExtensionRecords(), true) === undefined);
check('1b no block while the master switch is off',
  (() => { M.setExtensionEnabled('example.hello-rules', true); return M.buildExtensionProjectBlock(M.getExtensionRecords(), false) === undefined; })());
const block = M.buildExtensionProjectBlock(M.getExtensionRecords(), true);
check('1c block carries the enabled reference only',
  block !== undefined && block.refs.length === 1 && block.refs[0].id === 'example.hello-rules');
M.setExtensionEnabled('example.hello-op', true);
const block2 = M.buildExtensionProjectBlock(M.getExtensionRecords(), true);
check('1d procedural package is referenced but never bundled',
  block2.refs.length === 2 && block2.embedded.length === 1 && block2.embedded[0].manifest.id === 'example.hello-rules');

check('2 parse tolerates junk and round-trips the block',
  M.parseExtensionProjectBlock(null) === undefined
  && M.parseExtensionProjectBlock({ refs: 'x' }) === undefined
  && M.parseExtensionProjectBlock({ refs: [{ id: 1 }] }) === undefined
  && JSON.stringify(M.parseExtensionProjectBlock(JSON.parse(JSON.stringify(block2)))) === JSON.stringify(block2));

{ const rec = (records, master) => M.reconcileExtensionProject(block2, records, master);
  check('3 all references ok against the live store', rec(M.getExtensionRecords(), true).problems.length === 0);
  check('3b master off reports every reference as master-off',
    rec(M.getExtensionRecords(), false).problems.every((p) => p.status === 'master-off') && rec(M.getExtensionRecords(), false).problems.length === 2);
  const without = M.getExtensionRecords().filter((r) => r.manifest.id !== 'example.hello-rules');
  check('3c an unregistered reference is missing',
    rec(without, true).problems.some((p) => p.ref.id === 'example.hello-rules' && p.status === 'missing'));
  const changed = M.getExtensionRecords().map((r) => r.manifest.id === 'example.hello-rules' ? { ...r, contentHash: 'deadbeef' } : r);
  check('3d a changed registration is changed, not ok',
    rec(changed, true).problems.some((p) => p.ref.id === 'example.hello-rules' && p.status === 'changed'));
}

{ // A fresh machine: the store holds nothing; the bundled copy
  // registers on apply and the reference turns ok. The
  // procedural reference stays missing and is reported.
  M.removeExtension('example.hello-rules');
  M.removeExtension('example.hello-op');
  const result = M.applyExtensionProjectBlock(block2, known, true);
  check('4 bundled declarative registers on apply and reconciles ok',
    result.entries.find((e) => e.ref.id === 'example.hello-rules').status === 'ok');
  check('4b the unbundled procedural reference stays missing and is reported',
    result.problems.some((p) => p.ref.id === 'example.hello-op' && p.status === 'missing'));
  check('4c the notice is active and names the problem',
    M.getExtensionProjectNotice().active === true && M.extensionProjectNoticeText(M.getExtensionProjectNotice()).includes('example.hello-op'));
  const refused = M.registerEmbeddedExtensions({ refs: [], embedded: [procPkg()] }, known);
  check('4d a bundled procedural package is refused with a reason',
    refused.registeredIds.length === 0 && refused.errors.length === 1);
}

{ // Section 4 re-registered hello-rules, which lands disabled:
  // enable it again so the project build sees a live reference.
  M.setExtensionEnabled('example.hello-rules', true);
  const input = {
    config: { ...M.DEFAULT_CONFIG, gpgpuExtensionsEnabled: true },
    activePresetId: null, presetBlendDuration: 1.5, sequenceLoopEnabled: true,
    presets: [], presetSequence: [],
  };
  const data = M.buildProjectData(input);
  check('5 buildProjectData carries the block for referenced extensions',
    data.extensions !== undefined && data.extensions.refs.some((r) => r.id === 'example.hello-rules'));
  const parsed = M.parseProjectData(JSON.parse(JSON.stringify(data)));
  check('5b parseProjectData round-trips the block',
    parsed !== null && JSON.stringify(parsed.extensions) === JSON.stringify(data.extensions));
  const asyncData = await M.buildProjectDataAsync(input);
  check('5c sync/async builders attach the identical extensions block',
    JSON.stringify(asyncData.extensions) === JSON.stringify(data.extensions));
  const plain = M.buildProjectData({ ...input, config: { ...M.DEFAULT_CONFIG, gpgpuExtensionsEnabled: false } });
  check('5d master off: no block is written', plain.extensions === undefined);
}

console.log(fail === 0 ? 'ALL PASS' : `${fail} FAILURES`);
process.exit(fail === 0 ? 0 : 1);
