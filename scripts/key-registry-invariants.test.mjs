// Key registry invariants (E3 stage 1, data side): exhaustive
// predicate checks over EVERY entry of
// lib/keyRegistry/key_registry.json. The count/fingerprint pins
// (key-registry.test.mjs, validate-keys --check) detect THAT the
// registry changed; this file checks that what is in it is
// internally consistent. It does not replace or re-pin them.
//
// Two kinds of check:
//   HARD     zero violations allowed.
//   RATCHET  the violation count measured when this file was written
//            (2026-12-24, 2,070 keys, fingerprint 5379a084...) is the
//            ceiling; only growth fails. Lower a ceiling when the
//            data is fixed; never raise it to make a landing pass.
//
// Ratchet ceilings and first measurement (ceiling = measured value):
//   R1c range on a type with no numeric reading        68
//   R3a slider on a type other than number             13
//   R3b slider without a min/max/step range             3
//   R3d toggle on a type with no discrete value set     4
//   R4d emptySentinel set but not confirmed            62
//   R7a defaultsFile does not exist                     0
//   R7b module differs from the defaultsFile's module   8
// Why these are not hard:
//   R1c  ranges copied from AI_PARAM_SPECS onto string/enum keys.
//   R4d  the 62 values are "candidate:... " notes awaiting review.
//   R7   module is a heuristic attribution (moduleConfidence).
//
// Addendum 2026-12-24: R3c and R4c were removed by the definition
// owner's disposition of the same date
// (disposition-e3-stage1-four-points-20261224.md, sections 2 and 3).
//   R3c  (toggle only on boolean, ceiling 101): the panel's Toggle is a
//        multi-option selector, not a boolean-only control, so enum
//        keys legitimately carry it. R3d is the rule that remains.
//   R4c  (confirmed implies a non-null sentinel, ceiling 5):
//        lib/keyRegistry/reader.ts isSentinel() documents null on a
//        confirmed entry as "both '[]' and '{}' are sentinels", so
//        those entries are not data errors.
// The ids are not reused; the other checks and ceilings are unchanged.
//
// Vacuous today (no entry reaches the predicate; kept for growth):
//   R3e (no select control), R5a (no key-name reference in affects),
//   R6 (every canonicalPath is null).
//
// Node standard library only; no bundling, no node_modules.
// Run: node scripts/key-registry-invariants.test.mjs
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const registry = readJson('lib/keyRegistry/key_registry.json');
const schema = readJson('lib/keyRegistry/key_registry.schema.json');
const entries = registry.keys;

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sample = (list) => list.slice(0, 20).join(', ') + (list.length > 20 ? `, … (+${list.length - 20})` : '');
const hard = (name, scope, bad) => {
  check(`[hard] ${name} (checked ${scope}, violations ${bad.length})`, bad.length === 0, sample(bad));
};
const ratchet = (name, ceiling, scope, bad) => {
  check(`[ratchet] ${name} (checked ${scope}, violations ${bad.length}, ceiling ${ceiling})`,
    bad.length <= ceiling, `grew past the ceiling; all current violations: ${bad.join(', ')}`);
  if (bad.length < ceiling) console.log(`NOTE  ${name}: ceiling can be lowered from ${ceiling} to ${bad.length}`);
};
const keysOf = (list) => list.map((e) => e.key);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

check(`registry is not empty (${entries.length} entries)`, entries.length > 0);

// ---------------------------------------------------------------- R8
// Minimal JSON Schema checker covering exactly the keywords the schema
// uses. An unsupported keyword is reported, never silently ignored.
const ANNOTATIONS = new Set(['$schema', 'title', 'description']);
const ASSERTIONS = new Set(['type', 'properties', 'required', 'items', 'enum', 'const', 'pattern']);
const unsupported = new Set();
const typeMatches = (t, v) => {
  switch (t) {
    case 'null': return v === null;
    case 'array': return Array.isArray(v);
    case 'object': return isPlainObject(v);
    case 'integer': return Number.isInteger(v);
    case 'number': return isNum(v);
    case 'string': return typeof v === 'string';
    case 'boolean': return typeof v === 'boolean';
    default: unsupported.add(`type:${t}`); return true;
  }
};
const scanSchema = (node) => {
  for (const [kw, val] of Object.entries(node)) {
    if (!ANNOTATIONS.has(kw) && !ASSERTIONS.has(kw)) unsupported.add(kw);
    if (kw === 'properties') Object.values(val).forEach(scanSchema);
    if (kw === 'items') scanSchema(val);
  }
};
const validate = (node, v, path, out) => {
  if (node.type !== undefined && ![node.type].flat().some((t) => typeMatches(t, v))) {
    out.push(`${path}: not ${[node.type].flat().join('|')}`);
    return;
  }
  // The schema's enum/const values are all primitives.
  if (node.enum && !node.enum.includes(v)) out.push(`${path}: ${JSON.stringify(v)} not in enum`);
  if ('const' in node && v !== node.const) out.push(`${path}: ${JSON.stringify(v)} is not the const`);
  if (node.pattern && typeof v === 'string' && !new RegExp(node.pattern, 'u').test(v)) out.push(`${path}: pattern mismatch`);
  if (isPlainObject(v)) {
    for (const r of node.required ?? []) if (!Object.hasOwn(v, r)) out.push(`${path}: missing ${r}`);
    for (const [p, sub] of Object.entries(node.properties ?? {})) {
      if (Object.hasOwn(v, p)) validate(sub, v[p], `${path}.${p}`, out);
    }
  }
  if (Array.isArray(v) && node.items) {
    v.forEach((item, i) => validate(node.items, item, `${path}[${item?.key ?? i}]`, out));
  }
};
scanSchema(schema);
const schemaErrors = [];
validate(schema, registry, '$', schemaErrors);
hard('R8a schema uses only keywords this checker implements', 'whole schema', [...unsupported]);
hard('R8b registry conforms to key_registry.schema.json', entries.length, schemaErrors);

// ---------------------------------------------------------------- R1
// Three range shapes exist: min/max/step, open-ended (a bound or the
// step is absent on purpose), and a discrete allowedValues set. Every
// bound that is present is checked. Booleans read as 0/1; number[]
// is checked per element.
const ranged = entries.filter((e) => e.range);
const numericReading = (e) => {
  if (e.type === 'number') return [e.default];
  if (e.type === 'boolean') return [Number(e.default)];
  if (e.type === 'number[]') return e.default;
  return null;
};
const inRange = (r, v) => isNum(v)
  && (r.min === undefined || r.min <= v)
  && (r.max === undefined || v <= r.max)
  && (r.allowedValues === undefined || r.allowedValues.includes(v));
const readable = ranged.filter((e) => numericReading(e) !== null);
hard('R1a default lies within its range', readable.length,
  keysOf(readable.filter((e) => {
    const values = numericReading(e);
    return !Array.isArray(values) || !values.every((v) => inRange(e.range, v));
  })));

// The one known degenerate range: only preset 0 (sand) is supported, so
// lib/parameterCatalog.ts itself declares min 0 / max 0. Exempted by
// name and by exact shape; any other min >= max is a hard failure.
const isKnownSingleton = (e) => e.key === 'gpgpuMpmMaterialPreset' && e.range.min === 0 && e.range.max === 0;
const bounded = ranged.filter((e) => e.range.min !== undefined && e.range.max !== undefined);
hard('R1b min < max (1 named exemption: gpgpuMpmMaterialPreset 0..0)', bounded.length,
  keysOf(bounded.filter((e) => !(e.range.min < e.range.max) && !isKnownSingleton(e))));
const stepped = ranged.filter((e) => e.range.step !== undefined);
hard('R1b step > 0', stepped.length, keysOf(stepped.filter((e) => !(e.range.step > 0))));
hard('R1b range declares a bound or a non-empty allowedValues set', ranged.length,
  keysOf(ranged.filter((e) => e.range.min === undefined && e.range.max === undefined
    && !(e.range.allowedValues?.length > 0))));
ratchet('R1c range only on types with a numeric reading', 68, ranged.length,
  keysOf(ranged.filter((e) => numericReading(e) === null)));

// ---------------------------------------------------------------- R2
// Named types are resolved textually from the product's own sources, so
// the literal sets are never copied into this test.
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const typeSources = readdirSync(join(ROOT, 'types')).filter((f) => f.endsWith('.ts')).sort()
  .map((f) => stripComments(readFileSync(join(ROOT, 'types', f), 'utf8')));
const LITERAL = String.raw`'[^']*'|null`;
const UNION = new RegExp(String.raw`^\s*\|?\s*(?:${LITERAL})(?:\s*\|\s*(?:${LITERAL}))*\s*$`);
const parseUnion = (text) => (UNION.test(text)
  ? new Set([...text.matchAll(/'([^']*)'|null/g)].map((m) => (m[0] === 'null' ? null : m[1])))
  : null);
const resolveNamed = (name, sources) => {
  for (const src of sources) {
    const alias = new RegExp(String.raw`export type ${name}\s*=([^;]*);`).exec(src);
    if (alias) {
      const union = parseUnion(alias[1]);
      if (union) return { union };
      return alias[1].trim().startsWith('{') ? { object: true } : null;
    }
    if (new RegExp(String.raw`export interface ${name}\b`).test(src)) return { object: true };
  }
  return null;
};
const typeCache = new Map();
const resolveType = (type) => {
  if (typeCache.has(type)) return typeCache.get(type);
  let resolved = null;
  const imported = /^import\('([^']+)'\)\.(\w+)$/.exec(type);
  if (imported) {
    const file = `${resolve(ROOT, 'types', imported[1])}.ts`;
    resolved = existsSync(file) ? resolveNamed(imported[2], [stripComments(readFileSync(file, 'utf8'))]) : null;
  } else if (/^\w+$/.test(type)) {
    resolved = resolveNamed(type, typeSources);
  } else {
    const union = parseUnion(type);
    resolved = union ? { union } : null;
  }
  typeCache.set(type, resolved);
  return resolved;
};
// true / false, or null when the type cannot be resolved.
const conforms = (type, v) => {
  if (type === 'number') return isNum(v);
  if (type === 'boolean' || type === 'string') return typeof v === type;
  if (type.endsWith('[]')) {
    const element = type.slice(0, -2);
    if (conforms(element, undefined) === null) return null;
    return Array.isArray(v) && v.every((item) => conforms(element, item) === true);
  }
  if (type === 'Record<string, number>') return isPlainObject(v) && Object.values(v).every(isNum);
  const resolved = resolveType(type);
  if (!resolved) return null;
  return resolved.union ? resolved.union.has(v) : isPlainObject(v);
};
const enumSet = (e) => (['number', 'boolean', 'string'].includes(e.type) || e.type.endsWith('[]')
  ? null : resolveType(e.type)?.union ?? null);
const enumLike = entries.filter((e) => enumSet(e));
hard('R2a type and tsType agree', entries.length, keysOf(entries.filter((e) => e.type !== e.tsType)));
hard('R2b every declared type is resolvable', entries.length,
  entries.filter((e) => conforms(e.type, e.default) === null).map((e) => `${e.key}: ${e.type}`));
hard('R2c default conforms to the declared non-enum type', entries.length - enumLike.length,
  keysOf(entries.filter((e) => !enumSet(e) && conforms(e.type, e.default) === false)));
hard('R2d enum default is a member of the literal set', enumLike.length,
  enumLike.filter((e) => !enumSet(e).has(e.default)).map((e) => `${e.key}=${JSON.stringify(e.default)}`));

// ---------------------------------------------------------------- R3
const controls = new Set(['slider', 'toggle', 'select', null]);
const withControl = (c) => entries.filter((e) => e.ui.control === c);
const [sliders, toggles, selects] = ['slider', 'toggle', 'select'].map(withControl);
hard('R3 ui.control is slider / toggle / select / null', entries.length,
  entries.filter((e) => !controls.has(e.ui.control)).map((e) => `${e.key}=${e.ui.control}`));
ratchet('R3a slider is on a number', 13, sliders.length, keysOf(sliders.filter((e) => e.type !== 'number')));
ratchet('R3b slider has a min/max/step range', 3, sliders.length,
  keysOf(sliders.filter((e) => !['min', 'max', 'step'].every((f) => isNum(e.range?.[f])))));
const isDiscrete = (e) => e.type === 'boolean' || enumSet(e) !== null || e.range?.allowedValues?.length > 0;
ratchet('R3d toggle is on a boolean, enum or allowedValues key', 4, toggles.length,
  keysOf(toggles.filter((e) => !isDiscrete(e))));
hard('R3e select is on an enum or allowedValues key', selects.length,
  keysOf(selects.filter((e) => e.type === 'boolean' || !isDiscrete(e))));

// ---------------------------------------------------------------- R4
// policy comes from the schema's const. The schema leaves storageType an
// open string, so its vocabulary is the measured one (2,008 scalar,
// 62 array_via_normalization).
const STORAGE_TYPES = new Set(['scalar', 'array_via_normalization']);
const POLICY = schema.properties.keys.items.properties.persistence.properties.policy.const;
hard('R4a persistence.storageType is in the vocabulary', entries.length,
  entries.filter((e) => !STORAGE_TYPES.has(e.persistence.storageType)).map((e) => `${e.key}=${e.persistence.storageType}`));
hard('R4b persistence.policy is the schema const', entries.length,
  POLICY === undefined ? ['schema no longer declares a policy const']
    : entries.filter((e) => e.persistence.policy !== POLICY).map((e) => `${e.key}=${e.persistence.policy}`));
const declared = entries.filter((e) => (e.persistence.emptySentinel ?? null) !== null);
ratchet('R4d declared sentinel is confirmed', 62, declared.length,
  keysOf(declared.filter((e) => e.persistence.emptySentinelConfirmed !== true)));

// ---------------------------------------------------------------- R5
// Every current affects value is a "solver:<name>" tag, not a key name.
// No product source defines these ids, so the vocabulary is the measured
// one: it catches typos and unknown tags, not a solver renamed in code.
// A value without a namespace is a key reference and must exist.
const SOLVER_TAGS = new Set(['crowd', 'dem', 'flip', 'fluid', 'grains', 'mpm', 'pyro', 'rigid', 'sph',
  'steering', 'xpbd-vellum'].map((s) => `solver:${s}`));
const keySet = new Set(keysOf(entries));
const refs = entries.flatMap((e) => (e.affects ?? []).map((ref) => ({ key: e.key, ref })));
const keyRefs = refs.filter((r) => !r.ref.includes(':'));
const tagRefs = refs.filter((r) => r.ref.includes(':'));
const showRef = (r) => `${r.key} -> ${r.ref}`;
hard('R5a affects key references exist', keyRefs.length, keyRefs.filter((r) => !keySet.has(r.ref)).map(showRef));
hard('R5b affects tags are known solver tags', tagRefs.length, tagRefs.filter((r) => !SOLVER_TAGS.has(r.ref)).map(showRef));

// ---------------------------------------------------------------- R6
const pathed = entries.filter((e) => (e.canonicalPath ?? null) !== null);
const firstByPath = new Map();
const duplicatePaths = [];
for (const e of pathed) {
  if (firstByPath.has(e.canonicalPath)) duplicatePaths.push(`${e.canonicalPath}: ${firstByPath.get(e.canonicalPath)}, ${e.key}`);
  else firstByPath.set(e.canonicalPath, e.key);
}
hard('R6 non-null canonicalPath is unique', pathed.length, duplicatePaths);

// ---------------------------------------------------------------- R7
const MODULE_OF_FILE = {
  'appStateDefaultAudioSynth.ts': 'audio_synth',
  'appStateDefaultEnvironment.ts': 'environment',
  'appStateDefaultGpgpu.ts': 'gpgpu',
  'appStateDefaultLayer1.ts': 'layer1_solver',
  'appStateDefaultLayer2.ts': 'layer2_solver',
  'appStateDefaultLayer3.ts': 'layer3_post',
  'appStateDefaultPostAmbient.ts': 'post_ambient',
  'appStateDefaultViewDisplay.ts': 'view_display',
};
const isFile = (path) => existsSync(path) && statSync(path).isFile();
ratchet('R7a sources.defaultsFile is a real file under lib/', 0, entries.length,
  entries.filter((e) => !e.sources.defaultsFile || !isFile(join(ROOT, 'lib', e.sources.defaultsFile)))
    .map((e) => `${e.key}: ${e.sources.defaultsFile}`));
ratchet('R7b module matches the defaultsFile', 8, entries.length,
  entries.filter((e) => MODULE_OF_FILE[e.sources.defaultsFile] !== e.module)
    .map((e) => `${e.key}: ${e.sources.defaultsFile} / ${e.module}`));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
