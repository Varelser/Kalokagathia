// EXT-1 dedicated test: the extension store and manifest
// validation (EXT-METHOD-DESIGN, design D2/D4/D4b).
// Pins: (1) a well-formed package validates and its content
// hash is stable; (2) every intake rule rejects with reasons —
// shape, id form, reserved namespace, version form, kind,
// API range (design D4: out-of-range is refused, not warned),
// unknown referenced keys, the size cap; (3) registration
// never enables, re-registration replaces and lands disabled
// (D4/D4b); (4) isExtensionReferenced needs BOTH the master
// switch and the record flag (D4b); (5) persistence round
// trips and a malformed store parses to entries-or-empty
// without throwing.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log('PASS:', name); } else { fail++; console.log('FAIL:', name); } };

const dir = mkdtempSync(join(tmpdir(), 'ext1-'));
const outfile = join(dir, 'bundle.mjs');
await build({
  stdin: {
    contents: `
export {
  EXT_API_VERSION, EXT_PACKAGE_MAX_BYTES,
  validateExtensionPackage, extensionContentHash,
  registerExtensionPackage, registerExtension, removeExtension,
  setExtensionEnabled, getExtensionRecords, getExtensionRecord,
  isExtensionReferenced, parseExtensionRecords, serializeExtensionRecords,
} from './lib/gpgpuExtensionStore';
`,
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, format: 'esm', outfile, logLevel: 'silent',
});
const M = await import(pathToFileURL(outfile).href);

const known = new Set(['gpgpuAgeEnabled', 'gpgpuAgeMax']);
const goodPkg = () => ({
  manifest: {
    id: 'example.hello-rules', name: 'サンプルルール', nameEn: 'Sample Rules',
    version: '1.0.0', kind: 'rule-set', apiMin: 1, apiMax: 1,
  },
  items: [{ name: 'rule-a', keys: ['gpgpuAgeEnabled'], data: { ops: [] } }],
});

{ const v = M.validateExtensionPackage(goodPkg(), known);
  check('1 well-formed package validates', v.ok === true);
  check('1b content hash is stable across calls', v.ok && M.extensionContentHash(v.pkg) === v.contentHash && v.contentHash.length === 64);
}
{ const bad = (mutate) => { const p = goodPkg(); mutate(p); return M.validateExtensionPackage(p, known); };
  check('2a non-object package rejected', M.validateExtensionPackage(42, known).ok === false);
  check('2b id without namespace rejected', bad((p) => { p.manifest.id = 'hellorules'; }).ok === false);
  check('2c reserved namespace rejected', bad((p) => { p.manifest.id = 'kalokagathia.rules'; }).ok === false);
  check('2d bad version rejected', bad((p) => { p.manifest.version = '1.0'; }).ok === false);
  check('2e unknown kind rejected', bad((p) => { p.manifest.kind = 'widget'; }).ok === false);
  check('2f API range above the product refused', bad((p) => { p.manifest.apiMin = 2; p.manifest.apiMax = 3; }).ok === false);
  check('2g API range below the product refused', bad((p) => { p.manifest.apiMin = 0; p.manifest.apiMax = 0; }).ok === false);
  check('2h unknown referenced key rejected with the key named',
    (() => { const v = bad((p) => { p.items[0].keys = ['gpgpuNoSuchKey']; }); return v.ok === false && v.errors.some((e) => e.includes('gpgpuNoSuchKey')); })());
  check('2i empty items rejected', bad((p) => { p.items = []; }).ok === false);
  check('2j oversized package rejected', bad((p) => { p.items[0].data = 'x'.repeat(M.EXT_PACKAGE_MAX_BYTES + 10); }).ok === false);
  check('2k rejection carries reasons, never silent', bad((p) => { p.manifest.id = 'x'; }).errors.length >= 1);
}
{ const v = M.registerExtensionPackage(goodPkg(), known);
  check('3 registration succeeds and lands disabled', v.ok === true && v.record.enabled === false);
  check('3b record is listed', M.getExtensionRecords().length === 1 && M.getExtensionRecord('example.hello-rules') !== undefined);
  check('3c explicit enable works', M.setExtensionEnabled('example.hello-rules', true) === true && M.getExtensionRecord('example.hello-rules').enabled === true);
  const p2 = goodPkg(); p2.manifest.version = '1.1.0';
  const v2 = M.registerExtensionPackage(p2, known);
  check('3d re-registration replaces (no coexistence) and lands disabled again',
    v2.ok === true && M.getExtensionRecords().length === 1 && M.getExtensionRecord('example.hello-rules').enabled === false && M.getExtensionRecord('example.hello-rules').manifest.version === '1.1.0');
  check('3e invalid package registers nothing', M.registerExtensionPackage({ manifest: {}, items: [] }, known).ok === false && M.getExtensionRecords().length === 1);
  check('3f removal works', M.removeExtension('example.hello-rules') === true && M.getExtensionRecords().length === 0);
}
{ M.registerExtensionPackage(goodPkg(), known);
  const rec = M.getExtensionRecord('example.hello-rules');
  check('4 master off: never referenced even when enabled',
    M.setExtensionEnabled('example.hello-rules', true) && M.isExtensionReferenced(rec, false) === false);
  check('4b master on + enabled: referenced', M.isExtensionReferenced(M.getExtensionRecord('example.hello-rules'), true) === true);
  check('4c master on + disabled: not referenced',
    M.setExtensionEnabled('example.hello-rules', false) && M.isExtensionReferenced(M.getExtensionRecord('example.hello-rules'), true) === false);
  M.removeExtension('example.hello-rules');
}
{ const recs = [{ manifest: goodPkg().manifest, items: goodPkg().items, contentHash: 'abc', enabled: true }];
  const round = M.parseExtensionRecords(M.serializeExtensionRecords(recs));
  check('5 persistence round trips', round.length === 1 && round[0].manifest.id === 'example.hello-rules' && round[0].enabled === true);
  check('5b malformed store parses empty without throwing',
    M.parseExtensionRecords('{broken').length === 0 && M.parseExtensionRecords(null).length === 0 && M.parseExtensionRecords('{"x":1}').length === 0);
  check('5c malformed entries drop one by one',
    M.parseExtensionRecords(JSON.stringify([recs[0], { nope: 1 }, null])).length === 1);
}

console.log(fail === 0 ? 'ALL PASS' : `${fail} FAILURES`);
process.exit(fail === 0 ? 0 : 1);
