// EXT-2 dedicated test: the master switch key and the settings
// page reachability of the Extensions section (EXT-METHOD-DESIGN).
// Pins: (1) gpgpuExtensionsEnabled is registered in the defaults
// and defaults to false (existing behaviour unchanged);
// (2) the settings search lands on the section's master row on
// the env page for the Japanese word, the English word and the
// exact key name; (3) the viewer window URL round-trips the
// extension id.
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log('PASS:', name); } else { fail++; console.log('FAIL:', name); } };

const dir = mkdtempSync(join(tmpdir(), 'ext2-'));
const outfile = join(dir, 'bundle.mjs');
await build({
  stdin: {
    contents: `
export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults';
export { searchSettingsIndex } from './lib/settingsIndex';
export { parseExtensionWindowId, EXTENSION_WINDOW_ID_PARAM, EXTENSION_WINDOW_MODE_VALUE } from './lib/extensionWindow';
`,
    resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts',
  },
  bundle: true, format: 'esm', outfile, logLevel: 'silent',
});
const M = await import(pathToFileURL(outfile).href);

check('1 master key exists in defaults and defaults to false',
  'gpgpuExtensionsEnabled' in M.DEFAULT_CONFIG && M.DEFAULT_CONFIG.gpgpuExtensionsEnabled === false);

const lands = (q) => M.searchSettingsIndex(q).some(
  (r) => r.kind === 'page-row' && r.pageTab === 'env' && r.anchor === 'env-gpgpuExtensionsEnabled');
check('2 search 拡張 lands on the section master row', lands('拡張'));
check('2b search "extension" lands on the section master row', lands('extension'));
check('2c search by exact key name lands on the section master row', lands('gpgpuExtensionsEnabled'));

check('3 window id round-trips',
  M.parseExtensionWindowId(`?appMode=${M.EXTENSION_WINDOW_MODE_VALUE}&${M.EXTENSION_WINDOW_ID_PARAM}=example.hello-rules`) === 'example.hello-rules'
  && M.parseExtensionWindowId('?appMode=other') === null);

console.log(fail === 0 ? 'ALL PASS' : `${fail} FAILURES`);
process.exit(fail === 0 ? 0 : 1);
