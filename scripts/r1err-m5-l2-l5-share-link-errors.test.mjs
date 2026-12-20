// R1 M-5 / L-2 / L-5 — share-link effect error handling (App.tsx).
//  M-5: a single catch conflated "decode/fetch failed" with "apply threw"
//       and told nobody. Starter-load try now wraps only the load; apply
//       failures and fetch failures are separated and surfaced.
//  L-2: a rejecting catalog fetch re-ran on every `presets` change forever;
//       now bounded (SHARE_FETCH_MAX_FAILURES) and then settled + notified.
//  L-5: the async IIFE had no outer catch.
// NOTE (overlap with CC-1 H-2): this file does not test normalization of
// shared configs (that is H-2 / lib/safeApplySharedConfig.ts in CC-1).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };

const app = readFileSync(join(ROOT, 'App.tsx'), 'utf8');
const effStart = app.indexOf('if (shareHandledHashRef.current === shareHash) return;');
const effEnd = app.indexOf('initialPresetSequenceRef.current === null', effStart);
const eff = effStart >= 0 && effEnd > effStart ? app.slice(effStart, effEnd) : '';
check('share effect located', eff.length > 500);

// M-5 (1): #c= — decode failure vs apply failure
const cStart = eff.indexOf('decodeConfigPayload(parsed.payload)');
const cEnd = eff.indexOf('return () => { cancelled = true; };', cStart);
const cBlock = cStart >= 0 ? eff.slice(cStart, cEnd) : '';
check('M-5: #c= apply runs under runShareApply (apply errors are not "malformed payload")', cBlock.includes('runShareApply('));
check('M-5: #c= decode failure is announced', cBlock.includes('SHARE_DECODE_FAILED_MESSAGE'));
check('M-5: #c= apply failure is announced (reportShareApplyFailure -> SHARE_APPLY_FAILED_MESSAGE)',
  cBlock.includes('reportShareApplyFailure') && /const reportShareApplyFailure = [\s\S]*?SHARE_APPLY_FAILED_MESSAGE/.test(eff));

// M-5 (2): starter try must only wrap the load
const tryStart = eff.indexOf('try {\n          starter = await loadStarterPresetLibrary();');
let starterTry = '';
if (tryStart >= 0) {
  let i = eff.indexOf('{', tryStart); let depth = 1; let j = i + 1;
  while (j < eff.length && depth > 0) { if (eff[j] === '{') depth++; else if (eff[j] === '}') depth--; j++; }
  starterTry = eff.slice(i + 1, j - 1);
}
check('M-5: starter-load try located', starterTry.length > 0);
check('M-5: the starter try body does NOT contain applyConfigMorph (apply errors are no longer swallowed as "starter load failed")',
  starterTry.length > 0 && !starterTry.includes('applyConfigMorph') && !starterTry.includes('applyPresetDeclarations'));
check('M-5: local-library hit applies under runShareApply', /const local = presets\.find[\s\S]*?runShareApply\(/.test(eff));

// M-5 (3) + L-2: catalog fetch failure
const fetchStart = eff.indexOf('fetchCatalogPreset(parsed.id)');
const fetchBlock = fetchStart >= 0 ? eff.slice(fetchStart) : '';
check('M-5: apply errors thrown by the catalog .then handler reach a trailing .catch that reports SHARE_APPLY_FAILED (fetch failures are handled by the 2nd .then argument, not conflated)',
  /\}, \(error\) => \{[\s\S]*?\}\)\s*\.catch\(\(error\) => \{[\s\S]*?reportShareApplyFailure\(error\)/.test(fetchBlock));
check('L-2: fetch rejection is counted against a retry budget', fetchBlock.includes('recordShareFetchFailure('));
check('L-2: budget exhausted -> hash settled and user told', fetchBlock.includes('SHARE_FETCH_FAILED_MESSAGE') && fetchBlock.includes('shareHandledHashRef.current = shareHash'));
check('M-5: catalog catch is no longer an empty swallow', !/\.catch\(\(\) => \{ \/\* unknown preset id: keep the default scene \*\/ \}\)/.test(eff));

// L-5: IIFE outer catch
check('L-5: async IIFE has an outer .catch', /\}\)\(\)\.catch\(/.test(eff) || /\}\)\(\)\s*\n?\s*\.catch\(/.test(eff));

// existing contract that must stay (med18r): the .then((rec) => { handler marker
check('contract: .then((rec) => { handler still present for the med18r pins', eff.includes('.then((rec) => {'));

const BUNDLE = join(ROOT, 'scripts', `.r1-m5-test-${process.pid}.mjs`);
let lib = null;
try {
  await build({
    stdin: { contents: "export * from './lib/shareApplyGuard.ts';", resolveDir: ROOT, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  });
  lib = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (error) {
  check(`shareApplyGuard bundles (${String(error.message).split('\n')[0]})`, false);
}
if (lib) {
  let failed = null;
  check('runShareApply: success -> true, no report', lib.runShareApply(() => {}, (e) => { failed = e; }) === true && failed === null);
  check('runShareApply: throw -> false + reported', lib.runShareApply(() => { throw new Error('bad'); }, (e) => { failed = e; }) === false && failed?.message === 'bad');
  check('runShareApply: a throwing reporter is contained', lib.runShareApply(() => { throw new Error('a'); }, () => { throw new Error('b'); }) === false);
  const counter = { hash: null, count: 0 };
  const seq = [1, 2, 3].map(() => lib.recordShareFetchFailure(counter, '#p=x'));
  check('retry budget: 2 retries allowed, the 3rd failure spends it', seq.join() === 'false,false,true');
  check('retry budget restarts for a different link', lib.recordShareFetchFailure(counter, '#p=y') === false && counter.count === 1);
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
