// FIX-S4-EXTCONSUMERS — S4 finding #6: resolveAttrExtConsumers
// enumerated only the dyn / feedback expressions and the chain
// expressions, so a scene whose ONLY ext-slot readers are the
// channel mappings (gpgpuAttrMappings) or the definition list
// (gpgpuAttrDefinitions) never built the ext texture those
// readers bind (uSrc2 / slot inputs).
//
// Pinned here: mappings count as consumers exactly when an
// entry resolves the way resolveAttrMappings resolves it and
// its source is an ext slot (the buildAttrMappingFragment
// usesExt condition); definitions count when an authored
// definition's expression references — by the definitions
// module's own dependency extraction — a definition whose
// slot index (by order) is 4..7. Everything that was not a
// consumer before stays a non-consumer.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-extconsumers-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { resolveAttrExtConsumers } from './lib/gpgpuAttributes.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { resolveAttrExtConsumers } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const NAMES = ['aa', 'bb', 'cc', 'dd'];
const NAMES2 = ['ee', 'ff', 'gg', 'hh'];
const base = {
  gpgpuAttrDynEnabled: false,
  gpgpuAttrFeedbackEnabled: false,
  gpgpuAttrChainEnabled: false,
  gpgpuAttrExprs: [],
  gpgpuAttrChainExprs: [],
  gpgpuAttrNames: NAMES,
  gpgpuAttrNames2: NAMES2,
  gpgpuAttrMappings: '',
  gpgpuAttrDefinitions: '',
};
const with_ = (patch) => resolveAttrExtConsumers({ ...base, ...patch });

// ---- regressions: the pre-existing enumeration is unchanged -------------
check('regression: untouched config is not a consumer', with_({}) === false);
check('regression: dyn expr naming an ext slot is a consumer',
  with_({ gpgpuAttrDynEnabled: true, gpgpuAttrExprs: ['ee * 2'] }) === true);
check('regression: dyn expr naming only base slots is not',
  with_({ gpgpuAttrDynEnabled: true, gpgpuAttrExprs: ['bb * 2'] }) === false);
check('regression: chain expr naming an ext slot is a consumer',
  with_({ gpgpuAttrChainEnabled: true, gpgpuAttrChainExprs: ['gg + 1'] }) === true);

// ---- #6 mappings ---------------------------------------------------------
check('#6 mappings: ext source resolving to a base target is a consumer',
  with_({ gpgpuAttrMappings: JSON.stringify([{ from: 'ee', to: 'aa' }]) }) === true);
check('#6 mappings: base source only is not a consumer',
  with_({ gpgpuAttrMappings: JSON.stringify([{ from: 'bb', to: 'aa' }]) }) === false);
check('#6 mappings: ext source with an unknown target is rejected, not a consumer',
  with_({ gpgpuAttrMappings: JSON.stringify([{ from: 'ee', to: 'zz' }]) }) === false);
check('#6 mappings: ext source whose target was already claimed is rejected',
  with_({
    gpgpuAttrMappings: JSON.stringify([
      { from: 'bb', to: 'aa' },
      { from: 'ee', to: 'aa' },
    ]),
  }) === false);
check('#6 mappings: reserved name as source does not resolve',
  with_({ gpgpuAttrMappings: JSON.stringify([{ from: 'x', to: 'aa' }]) }) === false);
check('#6 mappings: malformed payload is not a consumer',
  with_({ gpgpuAttrMappings: '{not json' }) === false
    && with_({ gpgpuAttrMappings: JSON.stringify([{ from: 4, to: 'aa' }]) }) === false);
check('#6 mappings: ext target is read-only, entry rejected (source is base)',
  with_({ gpgpuAttrMappings: JSON.stringify([{ from: 'bb', to: 'ee' }]) }) === false);

// ---- #6 definitions ------------------------------------------------------
const defs = (list) => JSON.stringify(list);
check('#6 definitions: expression referencing the slot-4 definition is a consumer',
  with_({
    gpgpuAttrDefinitions: defs([
      { name: 'd0', expression: 'd4 + 1', stage: 0 },
      { name: 'd1', expression: '', stage: 0 },
      { name: 'd2', expression: '', stage: 0 },
      { name: 'd3', expression: '', stage: 0 },
      { name: 'd4', expression: '', stage: 0 },
    ]),
  }) === true);
check('#6 definitions: reference to a base-slot definition only is not',
  with_({
    gpgpuAttrDefinitions: defs([
      { name: 'd0', expression: 'd2 + 1', stage: 0 },
      { name: 'd1', expression: '', stage: 0 },
      { name: 'd2', expression: '', stage: 0 },
      { name: 'd3', expression: '', stage: 0 },
      { name: 'd4', expression: '', stage: 0 },
    ]),
  }) === false);
check('#6 definitions: self-reference of the slot-4 definition is not a consumer read',
  with_({
    gpgpuAttrDefinitions: defs([
      { name: 'd0', expression: '', stage: 0 },
      { name: 'd1', expression: '', stage: 0 },
      { name: 'd2', expression: '', stage: 0 },
      { name: 'd3', expression: '', stage: 0 },
      { name: 'd4', expression: 'd4 + 1', stage: 0 },
    ]),
  }) === false);
check('#6 definitions: reference beyond the slot range (index 8) is not',
  with_({
    gpgpuAttrDefinitions: defs([
      { name: 'd0', expression: 'd8 + 1', stage: 0 },
      { name: 'd1', expression: '', stage: 0 },
      { name: 'd2', expression: '', stage: 0 },
      { name: 'd3', expression: '', stage: 0 },
      { name: 'd4', expression: '', stage: 0 },
      { name: 'd5', expression: '', stage: 0 },
      { name: 'd6', expression: '', stage: 0 },
      { name: 'd7', expression: '', stage: 0 },
      { name: 'd8', expression: '', stage: 0 },
    ]),
  }) === false);
check('#6 definitions: empty key (legacy name-only read) is not a consumer',
  with_({ gpgpuAttrDefinitions: '' }) === false);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
