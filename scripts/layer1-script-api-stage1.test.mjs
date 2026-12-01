// Layer-1 test: script API stage 1 (SCRIPT-API) — the
// bake contract widens to attribute read/write, emission
// and fields: the target list gains emitterList, declared
// channels resolve from the attribute definitions, the
// read side refuses missing / mis-sized / non-finite
// columns, the emitter adoption passes the list's own
// canonical parse + serialize, and field overrides resolve
// through the numeric catalog's ranges. Invalid outputs
// are never adopted, and OFF still resolves to no plan.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'script-api-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.script-api-entry.ts'), `
export {
  SCRIPT_TARGETS, validateScriptConfig, resolveScriptBake,
  scriptAttrDeclaredChannels, scriptAttrReadColumns,
  scriptEmitterListFromOutputs, scriptFieldAllowedRanges, scriptFieldOverridesFromOutputs,
} from '${ROOT}/lib/gpgpuScriptBake';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.script-api-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const encode = (text) => Float32Array.from([...text].map((ch) => ch.charCodeAt(0)));

// ── Target extension ───────────────────────────────────
ok(M.SCRIPT_TARGETS.includes('emitterList'), 'the target list gains emitterList');
{
  const v = M.validateScriptConfig({ gpgpuScriptTarget: 'emitterList' });
  ok(v.ok && v.config.gpgpuScriptTarget === 'emitterList', 'config validation accepts the new target');
  ok(!M.validateScriptConfig({ gpgpuScriptTarget: 'bogus' }).ok, 'config validation still refuses unknown targets');
}
{
  const off = M.resolveScriptBake({ gpgpuScriptEnabled: false, gpgpuScriptTarget: 'emitterList' });
  ok(off.ok && off.plan === null, 'OFF resolves to no plan for the new target too');
  const on = M.resolveScriptBake({ gpgpuScriptEnabled: true, gpgpuScriptTarget: 'emitterList', gpgpuScriptSource: 'pass' });
  ok(on.ok && on.plan && on.plan.target === 'emitterList', 'an enabled emitterList script resolves to its plan');
}

// ── Attribute read/write declaration ───────────────────
{
  const defs = JSON.stringify([
    { name: 'heat', expression: '', stage: 0 },
    { name: 'mass', expression: '1', stage: 1 },
    { name: 'heat', expression: 'x', stage: 0 },
  ]);
  const names = M.scriptAttrDeclaredChannels(defs, ['extra', 'heat']);
  ok(names.join(',') === 'heat,mass,extra', 'declared channels come from the definitions, deduplicated, extras appended');
  ok(M.scriptAttrDeclaredChannels('').length === 0 && M.scriptAttrDeclaredChannels(null, []).length === 0,
    'no definitions and no extras declare nothing');
}
{
  const cols = { heat: new Float32Array([1, 2, 3]), mass: new Float32Array([4, 5, 6]) };
  const read = M.scriptAttrReadColumns(cols, 3, ['heat', 'mass']);
  ok(read.ok && read.channels.heat[1] === 2, 'the read side hands the named columns over');
  ok(!M.scriptAttrReadColumns(cols, 3, ['missing']).ok, 'a missing column refuses the read');
  ok(!M.scriptAttrReadColumns(cols, 2, ['heat']).ok, 'a mis-sized column refuses the read');
  ok(!M.scriptAttrReadColumns({ bad: new Float32Array([1, Number.NaN, 3]) }, 3, ['bad']).ok, 'a non-finite column refuses the read');
}

// ── Emission adoption ──────────────────────────────────
{
  const text = JSON.stringify([{ shape: 'sphere', pos: [1, 2, 3] }]);
  const adopted = M.scriptEmitterListFromOutputs({ emitters: encode(text) });
  ok(adopted.ok && adopted.elements.length === 1 && adopted.elements[0].shape === 'sphere',
    'a valid document is adopted through the canonical parse');
  ok(adopted.ok && adopted.document === JSON.stringify(adopted.elements) && adopted.document.includes('"pos":[1,2,3]'),
    'the adopted document is the canonical serialization');
  const empty = M.scriptEmitterListFromOutputs({ emitters: encode('[]') });
  ok(empty.ok && empty.elements.length === 0 && empty.document === '', 'an empty list adopts as the empty document');
  ok(!M.scriptEmitterListFromOutputs({ emitters: encode('{"shape":"sphere"}') }).ok, 'a non-array document refuses');
  ok(!M.scriptEmitterListFromOutputs({ emitters: encode('not json') }).ok, 'unparseable text refuses');
  ok(!M.scriptEmitterListFromOutputs({ emitters: new Float32Array([65.5]) }).ok, 'a non-integer code unit refuses');
  ok(!M.scriptEmitterListFromOutputs({ other: encode('[]') }).ok, 'a missing emitters lane refuses');
  ok(!M.scriptEmitterListFromOutputs({ emitters: new Float32Array([Number.NaN]) }).ok, 'a NaN code unit refuses');
}

// ── Field overrides ────────────────────────────────────
{
  const ranges = M.scriptFieldAllowedRanges();
  ok(ranges.has('gpgpuGravity') && ranges.get('gpgpuGravity').max === 2, 'the allowed ranges come from the numeric catalog');
  const good = M.scriptFieldOverridesFromOutputs({ 'field:gpgpuGravity': new Float32Array([1.5]) });
  ok(good.ok && good.overrides.gpgpuGravity === 1.5, 'an in-range scalar becomes an override');
  ok(!M.scriptFieldOverridesFromOutputs({ 'field:gpgpuGravity': new Float32Array([99]) }).ok, 'an out-of-range value refuses (no silent clamp)');
  ok(!M.scriptFieldOverridesFromOutputs({ 'field:gpgpuNoSuchKey': new Float32Array([1]) }).ok, 'an unknown key refuses');
  ok(!M.scriptFieldOverridesFromOutputs({ 'field:gpgpuGravity': new Float32Array([1, 2]) }).ok, 'a mis-sized lane refuses');
  ok(!M.scriptFieldOverridesFromOutputs({ gpgpuGravity: new Float32Array([1]) }).ok, 'a lane without the field: prefix refuses');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
