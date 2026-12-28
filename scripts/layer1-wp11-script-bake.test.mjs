#!/usr/bin/env node
// layer1-wp11-script-bake.test.mjs — Layer 1 WP11, phase B:
// the C1 (Pyodide) script-bake contracts ported into the
// tree's lib layer (lib/gpgpuScriptBake.ts). The contracts
// follow the bake channel's prototype (kalokagathia-pro/
// pyodide-integration-proto/, record PYODIDE_PROTO_IMPL_
// RECORD.md §1; prototype fixed at its 2026-11-28 state for
// this intake). Contracts + connection points only: no
// Worker execution, no Pyodide assets, no panel wiring.
//
// Pins:
// (a) hashing: the pure-TS SHA-256 matches the published
//     vectors, and hashScriptOutputs' composition (name
//     order + name bytes + raw bytes) matches node:crypto;
// (b) static check: whitelisted imports pass, the forbidden
//     patterns and non-whitelist imports are refused, the
//     32,000-char cap boundary;
// (c) config validation: the defaults validate, the seven
//     refusal classes of the prototype store are refused,
//     the static check runs only while enabled;
// (d) store: a failed applyConfig leaves current and the
//     recorded good bake untouched; recordGoodBake moves
//     lastGoodBake and the output-hash key; share payloads
//     exclude the source unless explicitly flagged, and a
//     flagged payload demands run confirmation;
// (e) output validation: type / expected length / NaN /
//     Inf / total-element cap;
// (f) OFF identity: the registered defaults are OFF, an OFF
//     slice resolves to a null plan (the legacy path), no
//     file outside the registration set + the new lib reads
//     the script keys, and the legacy attribute bake is a
//     pure function of its inputs (two calls, byte-equal);
// (g) connection point 1 (attribute bake): execution inputs
//     derive from the same initial data buildAttributeData
//     consumes, and declared channels come back as one
//     Float32Array(count) column per name;
// (h) connection point 2 (initial state): pos / vel / age
//     outputs convert through the canonical
//     buildGpgpuInitialDataFromStateFrame, byte-equal to a
//     direct call;
// (i) registration: the fingerprint record carries the six
//     script keys (total re-pinned 2026-11-28 by WP11 phase C:
//     glslSharedSnippets + the six replacement keys; 1,703 ->
//     1,710; re-pinned again 2026-11-29 at the 第45期統合
//     fixed value: 1,738). 液体統合で 1,747 へ再ピン.
//
// Run: node scripts/layer1-wp11-script-bake.test.mjs

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const S = await load('lib/gpgpuScriptBake.ts');
const DEF = await load('lib/appStateConfigDefaults.ts');
const ATTR = await load('lib/gpgpuAttributes.ts');
const INIT = await load('lib/gpgpuInitialData.ts');

const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const f32 = (xs) => new Float32Array(xs);

// ---- (a) hashing ------------------------------------------------------------

check('a sha256 of the empty source matches the published vector',
  S.hashScriptSource('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
check('a sha256 of "abc" matches the published vector',
  S.hashScriptSource('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
{
  const outputs = { vel: f32([0.5, -1.25, 3]), pos: f32([1, 2, 3, 4, 5, 6]) };
  const h = createHash('sha256');
  for (const name of Object.keys(outputs).sort()) {
    h.update(Buffer.from(name, 'utf8'));
    h.update(bytes(outputs[name]));
  }
  check('a output hash composition matches node:crypto (sorted names, name bytes + raw bytes)',
    S.hashScriptOutputs(outputs) === h.digest('hex'));
  check('a output hash is independent of record key order',
    S.hashScriptOutputs({ pos: outputs.pos, vel: outputs.vel }) === S.hashScriptOutputs(outputs));
  check('a output hash changes with the data',
    S.hashScriptOutputs({ pos: f32([1, 2, 3, 4, 5, 7]), vel: outputs.vel }) !== S.hashScriptOutputs(outputs));
  check('a output hash handles a view with a byte offset',
    S.hashScriptOutputs({ x: new Float32Array(new Float32Array([9, 8, 7]).buffer, 4, 1) })
      === S.hashScriptOutputs({ x: f32([8]) }));
}

// ---- (b) static check ---------------------------------------------------------

check('b a numpy + math script passes',
  S.staticCheckScript('import numpy as np\nimport math\ndef bake(state):\n    pass').ok === true);
check('b a from-import of a whitelisted module passes',
  S.staticCheckScript('from fractions import Fraction').ok === true);
for (const [label, src] of [
  ['import os', 'import os'],
  ['import sys', 'import sys'],
  ['import subprocess', 'import subprocess'],
  ['from os import path', 'from os import path'],
  ['import json (not whitelisted)', 'import json'],
  ['import pathlib (not whitelisted)', 'import pathlib'],
  ['eval()', 'x = eval("1")'],
  ['exec()', 'exec("x = 1")'],
  ['open()', 'f = open("a.txt")'],
  ['__import__()', 'm = __import__("os")'],
  ['a dunder access', 'x = state.__class__'],
  ['input()', 'x = input()'],
  ['getattr()', 'x = getattr(state, "pos")'],
]) {
  check(`b forbidden source is refused: ${label}`, S.staticCheckScript(src).ok === false);
}
check('b a 32,000-char source passes the length cap',
  S.staticCheckScript('# ' + 'a'.repeat(32000 - 2)).ok === true);
check('b a 32,001-char source is refused by the length cap',
  S.staticCheckScript('# ' + 'a'.repeat(32001 - 2)).ok === false);
check('b a non-string source is refused without throwing',
  S.staticCheckScript(42).ok === false);

// ---- (c) config validation ----------------------------------------------------

{
  const v = S.validateScriptConfig({});
  check('c the empty candidate validates to the defaults',
    v.ok === true && v.config.gpgpuScriptEnabled === false
      && v.config.gpgpuScriptTarget === 'attrBake'
      && v.config.gpgpuScriptSource === ''
      && v.config.gpgpuScriptSeed === 0
      && v.config.gpgpuScriptFormatVersion === 1
      && v.config.gpgpuScriptOutputHash === '');
}
for (const [label, patch] of [
  ['an unknown target', { gpgpuScriptTarget: 'shader' }],
  ['a negative seed', { gpgpuScriptSeed: -1 }],
  ['a fractional seed', { gpgpuScriptSeed: 1.5 }],
  ['a seed past uint32', { gpgpuScriptSeed: 0x100000000 }],
  ['a format version mismatch', { gpgpuScriptFormatVersion: 2 }],
  ['an over-long source', { gpgpuScriptSource: 'a'.repeat(32001) }],
  ['a malformed output hash', { gpgpuScriptOutputHash: 'xyz' }],
  ['a non-boolean enabled flag', { gpgpuScriptEnabled: 'yes' }],
  ['enabling with an empty source', { gpgpuScriptEnabled: true, gpgpuScriptSource: '  ' }],
  ['enabling with a forbidden import', { gpgpuScriptEnabled: true, gpgpuScriptSource: 'import os' }],
]) {
  check(`c invalid candidate is refused: ${label}`,
    S.validateScriptConfig({ ...S.SCRIPT_CONFIG_DEFAULTS, ...patch }).ok === false);
}
check('c enabling with a valid source validates',
  S.validateScriptConfig({ gpgpuScriptEnabled: true, gpgpuScriptSource: 'import math\ndef bake(state):\n    pass' }).ok === true);
check('c OFF keeps a source unexamined (the static check runs only while enabled)',
  S.validateScriptConfig({ gpgpuScriptEnabled: false, gpgpuScriptSource: 'import os' }).ok === true);
check('c a recorded output hash in sha256 hex validates',
  S.validateScriptConfig({ gpgpuScriptOutputHash: 'a'.repeat(64) }).ok === true);
check('c a non-object candidate is refused without throwing',
  S.validateScriptConfig(null).ok === false && S.validateScriptConfig(7).ok === false);

// ---- (d) store -----------------------------------------------------------------

{
  const store = new S.GpgpuScriptBakeStore();
  check('d a fresh store holds the defaults and no good bake',
    store.current.gpgpuScriptEnabled === false && store.lastGoodBake === null);
  const before = store.current;
  const bad = store.applyConfig({ gpgpuScriptTarget: 'nope' });
  check('d a failed applyConfig reports the error and retains current',
    bad.ok === false && store.current === before && bad.retained === before);
  const good = store.applyConfig({
    gpgpuScriptEnabled: true,
    gpgpuScriptTarget: 'attrBake',
    gpgpuScriptSource: 'import numpy as np\ndef bake(state):\n    pass',
    gpgpuScriptSeed: 42,
  });
  check('d a valid applyConfig replaces current', good.ok === true && store.current.gpgpuScriptSeed === 42);
  const outputs = { 'channel:rand': f32([0.25, 0.5]) };
  const hash = S.hashScriptOutputs(outputs);
  const bake = store.recordGoodBake(outputs, hash);
  check('d recordGoodBake records the bake and moves the output-hash key',
    bake.hash === hash && bake.target === 'attrBake'
      && bake.sourceHash === S.hashScriptSource(store.current.gpgpuScriptSource)
      && store.current.gpgpuScriptOutputHash === hash
      && store.lastGoodBake === bake);
  const bad2 = store.applyConfig({ gpgpuScriptSeed: -3 });
  check('d a later failed applyConfig leaves the good bake standing',
    bad2.ok === false && store.lastGoodBake === bake && store.current.gpgpuScriptSeed === 42);
  const share = store.toSharePayload();
  check('d the default share payload excludes the source and needs no confirmation',
    share.gpgpuScriptIncluded === false && !('gpgpuScriptSource' in share)
      && share.requiresRunConfirmation === undefined);
  const shareInc = store.toSharePayload(true);
  check('d an inclusive share payload carries the source and demands run confirmation',
    shareInc.gpgpuScriptIncluded === true && shareInc.requiresRunConfirmation === true
      && shareInc.gpgpuScriptSource === store.current.gpgpuScriptSource);
}

// ---- (e) output validation -------------------------------------------------------

check('e well-formed outputs pass',
  S.validateScriptOutputs({ pos: f32([1, 2, 3]) }, { count: 1, expected: { pos: 3 } }).ok === true);
check('e a non-Float32Array entry is refused',
  S.validateScriptOutputs({ pos: [1, 2, 3] }, { count: 1 }).ok === false);
check('e an expected-length mismatch is refused',
  S.validateScriptOutputs({ pos: f32([1, 2]) }, { count: 1, expected: { pos: 3 } }).ok === false);
check('e a NaN element is refused',
  S.validateScriptOutputs({ pos: f32([1, NaN, 3]) }, { count: 1 }).ok === false);
check('e an Inf element is refused',
  S.validateScriptOutputs({ pos: f32([1, Infinity, 3]) }, { count: 1 }).ok === false);
check('e the total-element cap is per particle (count x 64)',
  S.validateScriptOutputs({ big: new Float32Array(129) }, { count: 2 }).ok === false
    && S.validateScriptOutputs({ big: new Float32Array(128) }, { count: 2 }).ok === true);
check('e a non-object output set is refused without throwing',
  S.validateScriptOutputs(null).ok === false && S.validateScriptOutputs('x').ok === false);

// ---- (f) OFF identity -------------------------------------------------------------

{
  const d = DEF.DEFAULT_CONFIG;
  check('f the registered defaults are the OFF slice',
    d.gpgpuScriptEnabled === false && d.gpgpuScriptTarget === 'attrBake'
      && d.gpgpuScriptSource === '' && d.gpgpuScriptSeed === 0
      && d.gpgpuScriptFormatVersion === 1 && d.gpgpuScriptOutputHash === '');
  const off = S.resolveScriptBake({
    gpgpuScriptEnabled: d.gpgpuScriptEnabled, gpgpuScriptTarget: d.gpgpuScriptTarget,
    gpgpuScriptSource: d.gpgpuScriptSource, gpgpuScriptSeed: d.gpgpuScriptSeed,
    gpgpuScriptFormatVersion: d.gpgpuScriptFormatVersion, gpgpuScriptOutputHash: d.gpgpuScriptOutputHash,
  });
  check('f an OFF slice resolves to a null plan (the legacy path stands)',
    off.ok === true && off.plan === null);
  const on = S.resolveScriptBake({ gpgpuScriptEnabled: true, gpgpuScriptSource: 'import math', gpgpuScriptSeed: 7 });
  check('f an enabled valid slice resolves to a plan',
    on.ok === true && on.plan !== null && on.plan.seed === 7 && on.plan.target === 'attrBake');
  check('f an enabled invalid slice is an error, never a silent disable',
    S.resolveScriptBake({ gpgpuScriptEnabled: true, gpgpuScriptSource: 'import sys' }).ok === false);
}
{
  // Structural pin: in this phase nothing outside the
  // registration files and the new lib may read the keys —
  // that is what makes OFF bit-identical rather than merely
  // defaulted.
  // Phase D registration (WP11 phase D, the execution
  // wiring): the runner and its Worker factory are registered
  // consumers of the phase-B store — they read the keys only
  // through GpgpuScriptBakeStore / resolveScriptBake, and OFF
  // still resolves to a null plan before any Worker exists.
  // Phase C registration (WP11 phase C, 2026-11-28): the
  // script-bake panel is the authoring consumer — it edits
  // the keys through updateConfig and reads the share
  // contract / output hash; it runs no Worker.
  // WP12 phase B (2026-11-28): lib/verificationFormat.ts
  // mentions the keys only to type the provenance field of
  // the shared verification format (a Pyodide-originated
  // reference value carries its output hash); it reads no
  // config and runs nothing.
  // 第45期統合 (2026-11-29): WP12 は統合対象外のため
  // lib/verificationFormat.ts はこのツリーに存在しない。
  // よって言及集合は残りの8ファイルが正本になる (WP12 が
  // 入る統合で verificationFormat.ts が戻れば、この集合へ
  // 再び加えること).
  // SCRIPT-WINDOW 統合 (2026-12-01): 著述ウィンドウの2ファイル
  // (窓ブリッジ lib/scriptBakeWindow.ts と著述面
  // components/ScriptBakeWindow.tsx) が言及集合へ加わる。
  // どちらもキーの読み書きはスライス／パッチの契約経由で、
  // Worker のベイク実行は窓から起動しない。
  // PIN RE-RECORDED 2026-12-02 (SCRIPT-WINDOW stage 2):
  // the host orchestration lib (lib/gpgpuScriptBakeHost.ts)
  // joins the mention set — it reads the pool keys to
  // build the execution inputs. The window now starts the
  // bake through the host; the containment point stands
  // (no other file may mention the script keys).
  // SCRIPT-OPERATOR integration (2026-12-06): the static
  // list evaluator (lib/pipelineListEval.ts) joins the
  // mention set — it imports staticCheckScript from the
  // script-bake house so a script node's source must pass
  // the house's static check before its baked result is
  // folded. The mention is the module path only: it reads
  // no script config keys and runs no Worker. The
  // containment point stands (no other file may mention
  // the script keys).
  const allowed = new Set([
    'lib/gpgpuScriptBake.ts',
    'lib/gpgpuScriptBakeRunner.ts',
    'lib/gpgpuScriptBakeWorkerFactory.ts',
    'lib/gpgpuScriptBakeHost.ts',
    'lib/appStateDefaultGpgpu.ts',
    'lib/aiControlCatalog.ts',
    'lib/parameterDescriptions.ts',
    // SHELL-S7 follow-up (2026-12-02): the English mirror of
    // parameterDescriptions.ts joins the mention set — script keys
    // appear in its description text legitimately, same as the
    // Japanese original above. Product behaviour is unchanged.
    'lib/parameterDescriptionsEn.ts',
    'types/configGpgpu.ts',
    'components/controlPanelGlobalDisplayGpgpuScriptBake.tsx',
    // FIX-MED-BAKE-HOST-COMPLETION-BELONGS (#250, 2026-12-14):
    // the config helpers join the mention set — they own
    // setConfig, and the host's guarded completion stamp is
    // decided there, inside setConfig's functional form,
    // reading the standing script slice's keys to run the
    // shared belonging judgment (scriptBakeBelongsTo). It
    // writes only the output-hash key, and only when the
    // judgment passes. The containment point stands.
    'components/useControlPanelConfigHelpers.ts',
    // #250 (same unit): the shared panel props type
    // (components/controlPanelTabsShared.tsx) joins the
    // mention set — the mention is the gpgpuScriptBake
    // module path only, in a type-only import of the
    // provenance shape carried by the guarded stamp's
    // signature (ControlPanelContentProps). It reads no
    // script config values, holds no config, and runs no
    // Worker. The containment point stands.
    'components/controlPanelTabsShared.tsx',
    'lib/scriptBakeWindow.ts',
    'components/ScriptBakeWindow.tsx',
    'lib/pipelineListEval.ts',
    // PANEL-TOGGLE-INDEX (2026-12-06): the generated panel
    // toggle index (lib/panelToggleEntries.ts) joins the
    // mention set — the script-bake toggle's key appears in
    // it as a settings-search label entry only, the same
    // text-only pattern as parameterDescriptions.ts: it reads
    // no script config values and runs no Worker. The
    // containment point stands. (This entry was first added
    // by the FIX-LIFE-VISIBILITY integration earlier the
    // same day, when the file was the hand-written Forces
    // panel toggle table; PANEL-TOGGLE-INDEX replaced that
    // table with the generated panel-wide index, and the
    // entry itself is unchanged.)
    'lib/panelToggleEntries.ts',
    // EXT-4 (2026-12-06): the procedural extension connection
    // (lib/gpgpuExtensionScriptNodes.ts) joins the mention
    // set — the mention is the gpgpuScriptBake module path
    // only: it imports the house static check to judge
    // extension script sources at take-in time. It reads no
    // script config keys, holds no config, and runs no Worker
    // (execution stays in the bake route). The containment
    // point stands.
    'lib/gpgpuExtensionScriptNodes.ts',
    // F1-U1-GLOBAL (2026-12-07): the deep dictionary
    // (lib/uiStrings.ts) joins the mention set — the
    // script-bake dictionary ids (global.gpgpuScriptBake.*)
    // contain the key stem as text only: it reads no script
    // config values, holds no config, and runs no Worker.
    // The containment point stands.
    'lib/uiStrings.ts',
    // F1-U11-APP-RUNTIME-SURFACE (2026-12-07): two app-surface
    // components join the mention set — both reference only the
    // dictionary id global.gpgpuScriptBake.close (the
    // dictionary's close label, reused by F1 unit 11) for their
    // close buttons' aria-labels: they read no script config
    // values, hold no config, and run no Worker. The
    // containment point stands.
    'components/FirstRunTutorial.tsx',
    'components/GpuTierWarningHost.tsx',
  ]);
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(ROOT, dir))) {
      if (entry.endsWith('.bak')) continue;
      const rel = `${dir}/${entry}`;
      const st = statSync(join(ROOT, rel));
      if (st.isDirectory()) { walk(rel); continue; }
      if (!/\.tsx?$/.test(entry)) continue;
      if (readFileSync(join(ROOT, rel), 'utf8').includes('gpgpuScript')) found.push(rel);
    }
  };
  walk('lib'); walk('components'); walk('types');
  check('f only the registration set + the new lib mention the script keys',
    JSON.stringify(found.sort()) === JSON.stringify([...allowed].sort()));
}
{
  // The legacy attribute bake is a pure function of its
  // inputs; the script keys are not among them.
  const texSize = 2;
  const count = texSize * texSize;
  const posData = new Float32Array(count * 4);
  const velData = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    posData.set([i * 0.5 - 0.75, 0.25 * i, -0.1 * i, i * 0.3], i * 4);
    velData.set([0.1 * i, 0, -0.05 * i, 0], i * 4);
  }
  const args = {
    texSize, posData, velData, ageMax: 4, bounceRadius: 10, speciesCount: 1,
    names: ['seed'], sources: ['hash', 'species', 'radius', 'height'],
  };
  const first = ATTR.buildAttributeData(args);
  const second = ATTR.buildAttributeData(args);
  check('f the legacy attribute bake is byte-identical across calls',
    Buffer.compare(bytes(first), bytes(second)) === 0 && first.length === count * 4);
}

// ---- (g) connection point 1: the attribute bake -----------------------------------

{
  const count = 3;
  const posData = f32([1, 2, 3, 0.1, 4, 5, 6, 0.2, 7, 8, 9, 0.3]);
  const velData = f32([0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0]);
  const inputs = S.scriptBakeInputsFromInitialData(posData, velData);
  check('g execution inputs derive from the bake initial data (triplets + age lane)',
    inputs !== null && inputs.count === count
      && [...inputs.pos].join(',') === '1,2,3,4,5,6,7,8,9'
      && [...inputs.age].join(',') === '0.10000000149011612,0.20000000298023224,0.30000001192092896'
      && [...inputs.vel].join(',') === '0.5,0,0,0,0.5,0,0,0,0.5');
  check('g absent velocities derive as zeros',
    S.scriptBakeInputsFromInitialData(posData, null).vel.every((v) => v === 0));
  check('g mis-sized lanes are refused as null (nothing padded)',
    S.scriptBakeInputsFromInitialData(f32([1, 2, 3, 4, 5, 6]), null) === null
      && S.scriptBakeInputsFromInitialData(posData, f32([1, 2, 3, 4])) === null);

  const rand = f32([0.25, 0.5, 0.75]);
  const outputs = {
    pos: f32([1, 2, 3, 4, 5, 6, 7, 8, 9]),
    vel: f32([0, 0, 0, 0, 0, 0, 0, 0, 0]),
    age: f32([0.1, 0.2, 0.3]),
    'channel:rand': rand,
    'channel:undeclared': f32([9, 9, 9]),
  };
  const cols = S.scriptAttrBakeColumns(outputs, count, ['rand', 'missing']);
  check('g declared channels come back as one column per written name',
    cols.ok === true && cols.channels.rand === rand
      && !('missing' in cols.channels) && !('undeclared' in cols.channels));
  check('g a wrong-length declared channel refuses the whole set',
    S.scriptAttrBakeColumns({ 'channel:rand': f32([1, 2]) }, count, ['rand']).ok === false);
  check('g a NaN anywhere in the outputs refuses the whole set',
    S.scriptAttrBakeColumns({ 'channel:rand': f32([1, NaN, 3]) }, count, ['rand']).ok === false);
}

// ---- (h) connection point 2: initial-state generation ------------------------------

{
  const count = 3;
  const outputs = {
    pos: f32([1, 2, 3, 4, 5, 6, 7, 8, 9]),
    vel: f32([0.5, 0, 0, 0, 0.5, 0, 0, 0, 0.5]),
    age: f32([0.1, 0.2, 0.3]),
  };
  const via = S.scriptInitialStateFromOutputs(outputs, count);
  const direct = INIT.buildGpgpuInitialDataFromStateFrame({
    count, positions: outputs.pos, velocities: outputs.vel, ages: outputs.age,
  });
  check('h outputs convert to initial data through the canonical conversion',
    via.ok === true && direct !== null
      && Buffer.compare(bytes(via.data.posData), bytes(direct.posData)) === 0
      && Buffer.compare(bytes(via.data.velData), bytes(direct.velData)) === 0);
  check('h the converted lanes carry age as posData w and 0 as velData w',
    via.ok === true && via.data.posData[3] === outputs.age[0] && via.data.velData[3] === 0
      && via.data.posData.length === count * 4);
  check('h a missing lane is refused with the reason',
    S.scriptInitialStateFromOutputs({ pos: outputs.pos, vel: outputs.vel }, count).ok === false);
  check('h a mis-sized lane is refused',
    S.scriptInitialStateFromOutputs({ ...outputs, age: f32([0.1, 0.2]) }, count).ok === false);
  check('h a NaN lane is refused',
    S.scriptInitialStateFromOutputs({ ...outputs, pos: f32([1, 2, NaN, 4, 5, 6, 7, 8, 9]) }, count).ok === false);
}

// ---- (i) registration ---------------------------------------------------------------

{
  const record = JSON.parse(readFileSync(join(ROOT, 'scripts/validate-keys.fingerprint.json'), 'utf8'));
  const six = ['gpgpuScriptEnabled', 'gpgpuScriptTarget', 'gpgpuScriptSource',
    'gpgpuScriptSeed', 'gpgpuScriptFormatVersion', 'gpgpuScriptOutputHash'];
  // Pin updated 2026-12-02 (GS-06R integration): the fingerprint
  // record was re-recorded (the GS-06 seven registered);
  // 1,763 -> 1,890 keys, fingerprint d9bf16fa -> e18dbfa8.
  // Pin updated 2026-12-03 (E03-S1b integration): the record was
  // re-recorded (the eight gpgpuStrand keys registered);
  // 1,890 -> 1,898 keys, fingerprint e18dbfa8 -> 83775d44;
  // re-pinned by GS-18-FLOOR (2026-12-03): 1,898 -> 1,899 keys, fingerprint 83775d44 -> a6fb8b10.
  // re-pinned by E03-S2B (2026-12-04): 1,899 -> 1,902 keys, fingerprint a6fb8b10 -> 373352aa.
  // re-pinned by E03-S2C (2026-12-04): 1,902 -> 1,907 keys, fingerprint 373352aa -> 79c491ef.
  // re-pinned by GS-03-A5 (2026-12-04): 1,907 -> 1,908 keys, fingerprint 79c491ef -> 38073cdd.
  // re-pinned by RULE-BIND (2026-12-04): 1,908 -> 1,909 keys, fingerprint 38073cdd -> 6440933c.
  // re-pinned by SCANLINE-TOGGLE (2026-12-05): 1,909 -> 1,910 keys, fingerprint 6440933c -> 052e3a66.
  // re-pinned by SURFACE-FORCE (2026-12-05): 1,910 -> 1,914 keys, fingerprint 052e3a66 -> e2bfc54e.
  // re-pinned by GS-13-3CD (2026-12-05): 1,914 -> 1,916 keys, fingerprint e2bfc54e -> ea4ecb50.
  // re-pinned by PM-3 (2026-12-05): 1,916 -> 1,917 keys, fingerprint ea4ecb50 -> 94b7209b.
  // re-pinned by F2-APIC-CONSUMPTION (2026-12-06): 1,919 -> 1,920 keys, fingerprint 3269ec43 -> 3a2609e5.
  // re-pinned by SHAPE-AUTHOR (2026-12-06): 1,920 -> 1,921 keys, fingerprint 3a2609e5 -> dd8e5ad3.
  // re-pinned by SPAWN-S3 (2026-12-06): 1,921 -> 1,922 keys, fingerprint dd8e5ad3 -> 25f90843.
  // re-pinned by SPAWN-COLLIDE (2026-12-06): 1,922 -> 1,923 keys, fingerprint 25f90843 -> 450c9578.
  // re-pinned by TEXT-ASSET (2026-12-06): 1,924 -> 1,925 keys, fingerprint 72b95217 -> 1fc888cd.
  // re-pinned by FLIP-BOUNDARY (2026-12-06): 1,931 -> 1,931 keys, fingerprint 133adb0d -> 46b16f07.
  // re-pinned by GS-19S2 (2026-12-06): 1,931 -> 1,932 keys, fingerprint 46b16f07 -> d05a2715.
  // re-pinned by SHAPE-STACK-WIRE (2026-12-06): 1,932 -> 1,933 keys, fingerprint d05a2715 -> fd96d7d2.
  // re-pinned by SPECIES-PLACEMENT-WIRE (2026-12-06): 1,933 -> 1,935 keys, fingerprint fd96d7d2 -> ee9c5736.
  // re-pinned by LIFECYCLE-DEMON (2026-12-06): 1,935 -> 1,936 keys, fingerprint ee9c5736 -> ed11ebcb.
  // re-pinned by BLACKBOX-RELATIONS (2026-12-06): 1,936 -> 1,938 keys, fingerprint ed11ebcb -> b05e0198.
  // re-pinned by MODULE-STACK (2026-12-06): 1,938 -> 1,939 keys, fingerprint b05e0198 -> 3a6c9303.
  // re-pinned by MATERIAL-LAYER-STACK (2026-12-06): 1,939 -> 1,940 keys, fingerprint 3a6c9303 -> b1df87a0.
  // re-pinned by PARAM-KEYFRAME (2026-12-06): 1,940 -> 1,941 keys, fingerprint b1df87a0 -> bd7016da.
  // re-pinned by SECONDARY-EMISSION (2026-12-06): 1,941 -> 1,946 keys, fingerprint bd7016da -> 90b30795.
  // re-pinned by PATH-STEERING (2026-12-06): 1,946 -> 1,948 keys, fingerprint 90b30795 -> d9274ed3.
  // re-pinned by EXT-2 (2026-12-06): 1,954 -> 1,955 keys, fingerprint 9b916500 -> dd07dee2.
// re-pinned by XP208-DENSITY-REPEL (2026-12-07): 1,955 -> 1,958 keys, fingerprint dd07dee2 -> d008a241.
// re-pinned by PBR-W2-BUNDLE-A (2026-12-07): 1,958 -> 1,965 keys, fingerprint d008a241 -> ce602416.
// re-pinned by PBR-W2-24 (2026-12-07): 1,965 -> 1,967 keys, fingerprint ce602416 -> 119996bf.
// re-pinned by PBR-W2-BUNDLE-B (2026-12-07): 1,967 -> 1,971 keys, fingerprint 119996bf -> a248113b.
// re-pinned by DATAMOSH-CORE (2026-12-07): 1,971 -> 1,974 keys, fingerprint a248113b -> 246b101f.
// re-pinned by WC-KI9P2-SVGF (integration, 2026-12-08): 1,974 -> 1,975 keys, fingerprint 246b101f -> 05d46c33.
// re-pinned by SPLAT-S5-STREAM (landing integration, 2026-12-09): 1,978 -> 1,980 keys, fingerprint 8f2d78ce -> f47b4eee.
// re-pinned by NP2-TAA-T2 (landing integration, 2026-12-09): 1,981 -> 1,982 keys, fingerprint 328582f0 -> 5cc4d257.
// re-pinned by PBR-NEXT1-STAGE1 (landing integration, 2026-12-09): 1,982 -> 1,984 keys, fingerprint 5cc4d257 -> 025cac26.
// re-pinned by GS14-10M-RA (landing integration, 2026-12-09): 1,984 -> 1,985 keys, fingerprint 025cac26 -> 8b4550fd.
// re-pinned by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10): 1,985 -> 1,993 keys, fingerprint 8b4550fd -> 4d1e743b.
// re-pinned by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10): 1,993 -> 1,995 keys, fingerprint 4d1e743b -> 81625a54.
// re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys, fingerprint 81625a54 -> 9fda9214.
// re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys, fingerprint 9fda9214 -> 8d7f17df.
// re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): 1,999 -> 2,000 keys, fingerprint 8d7f17df -> dc2e93fd.
// re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys, fingerprint dc2e93fd -> d1471b2d.
// re-pinned by CAND43-SPEC-CORE (landing integration, 2026-12-13): 2,001 -> 2,002 keys, fingerprint d1471b2d -> 3c1ecf93.
  check('i the fingerprint record carries the six script keys at 1,898 total',
    six.every((k) => record.keys.includes(k)) && record.keyCount === 2074 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
      && record.keyCount === record.keys.length,
    `keyCount=${record.keyCount}`);
}

console.log(`layer1-wp11-script-bake: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error(`${failures} FAILURES`); process.exit(1); }
console.log('ALL PASS');
