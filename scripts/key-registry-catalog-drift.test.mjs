// Key registry F (tool schema freshness): the product's AI
// control catalog is the tool schema the AI features expose.
// Hard invariants checked here:
//   - every catalog key exists in the registry;
//   - enum value sets agree where both sides are literal sets.
// Kind agreement (catalog number/boolean/enum vs the registry
// type) is RATCHETED, not hard-failed: as of 2026-11-29 the
// catalog carries 156 pre-existing kind mismatches (entries
// bulk-added to the wrong list across many phases — a boolean
// catalogued as 'number' makes validateAiPatch reject boolean
// values and accept numbers for that key). The count must never
// grow; reducing it is a dedicated fix (see
// INTEGRATION_REGISTRY_CGF_RECORD.md). Registry types that are
// named types (not literal unions) are treated as unknown.
// Numeric ranges are intentionally NOT compared: the AI
// catalog's ranges are deliberate safety caps (e.g. particle
// counts capped at 500k against the UI's 2M), not copies of the
// UI ranges.
// Run: node scripts/key-registry-catalog-drift.test.mjs
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'key-registry-catalog-drift-')), 'bundle.mjs');
const KIND_MISMATCH_BASELINE = 0; // 2026-11-29, see header. Lower this when the fix lands; never raise it.
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { KEY_REGISTRY } from './lib/keyRegistry/index.ts';
      export { AI_PARAM_SPECS } from './lib/aiControlCatalog.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const byKey = new Map(M.KEY_REGISTRY.map((e) => [e.key, e]));
const missing = [];
const enumValueMismatch = [];
let kindMismatches = 0;
const definitive = (t) => t === 'number' || t === 'boolean' || t === 'string'
  || (typeof t === 'string' && (t.includes('|') || t.endsWith('[]')));
for (const spec of M.AI_PARAM_SPECS) {
  const e = byKey.get(spec.key);
  if (!e) { missing.push(spec.key); continue; }
  if (spec.kind === 'enum' && Array.isArray(spec.values) && typeof e.type === 'string' && e.type.includes('|')) {
    const lits = [...e.type.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    if (JSON.stringify([...spec.values].sort()) !== JSON.stringify(lits.sort())) {
      enumValueMismatch.push(spec.key);
    }
  }
  if (!definitive(e.type)) continue;
  const regKind = e.type === 'number' ? 'number'
    : e.type === 'boolean' ? 'boolean'
      : e.type.includes('|') ? 'enum' : 'other';
  if (regKind !== 'other' && spec.kind !== regKind) kindMismatches += 1;
}
check(`all ${M.AI_PARAM_SPECS.length} AI catalog keys exist in the registry`, missing.length === 0, missing.slice(0, 5).join(', '));
check('enum value sets agree where both sides are literal', enumValueMismatch.length === 0, enumValueMismatch.slice(0, 5).join(', '));
check(`kind mismatches do not grow (baseline ${KIND_MISMATCH_BASELINE}, now ${kindMismatches})`,
  kindMismatches <= KIND_MISMATCH_BASELINE, `count is ${kindMismatches}`);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
