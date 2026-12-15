// FIX-MED-BAKE-HOST-COMPLETION-BELONGS (#250) — the panel
// host's completion stamp now goes through the SAME
// belonging judgment the store uses. The judgment
// (belongsToCurrent) was extracted from
// GpgpuScriptBakeStore.recordGoodBake into the exported
// pure function scriptBakeBelongsTo (lib/gpgpuScriptBake.ts);
// the store delegates to it, and the host stamps through
// the config helpers' guarded stamp, which decides inside
// setConfig's functional form against the LATEST standing
// config.
//
// What is pinned here:
// (p) the pure function itself, axis by axis: enabled /
//     source / target / seed each veto the stamp on their
//     own; A->B->A belongs again (the judgment reads the
//     completion-time identity, not the history); a missing
//     provenance seed reads against the recorded seed; the
//     non-identity fields (output hash, format version) are
//     NOT axes and never change the verdict; no provenance
//     keeps the legacy unconditional true.
// (s) store equivalence: for every swap scenario, the
//     store's stamp outcome equals the pure function's
//     prediction on the same standing config — the two
//     completion paths share one judgment.
// (h) the guarded stamp itself, through the REAL config
//     helpers with a fake setConfig (React functional-form
//     semantics): an undisturbed completion stamps; a
//     mid-flight swap of any axis (incl. OFF) leaves the
//     standing hash untouched; A->B->A stamps; the public
//     library scope never stamps.
// (w) wiring pins: the host component stamps ONLY through
//     the guarded stamp (no bare
//     updateConfig('gpgpuScriptOutputHash', ...) remains),
//     refuses to start a run while the script stands
//     disabled, and the lib holds exactly ONE copy of the
//     identity expression (inside the pure function), with
//     recordGoodBake delegating to it.
//
// Run: node scripts/fix-med-bake-host-completion-belongs.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};

async function load(rel, define) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent', ...(define ? { define } : {}),
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const S = await load('lib/gpgpuScriptBake.ts');

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const OUT = { pos: new Float32Array([1, 2, 3]) };
const SRC = 'import numpy as np\ndef bake(state):\n    state["channels"]["rand"] = state["pos"][:, 0]\n';
const SRC_B = 'import numpy as np\ndef bake(state):\n    state["channels"]["rand"] = state["pos"][:, 1]\n';
const BASE = {
  gpgpuScriptEnabled: true,
  gpgpuScriptTarget: 'attrBake',
  gpgpuScriptSource: SRC,
  gpgpuScriptSeed: 42,
  gpgpuScriptFormatVersion: 1,
  gpgpuScriptOutputHash: '',
};
const PROV = { sourceHash: S.hashScriptSource(SRC), target: 'attrBake', seed: 42 };

// ---- (p) the pure function, axis by axis --------------------------------------
{
  const belongs = S.scriptBakeBelongsTo;
  check('p0 the shared judgment is exported from the lib', typeof belongs === 'function');
  if (typeof belongs === 'function') {
    check('p1 no provenance keeps the legacy unconditional true',
      belongs(BASE, undefined, 42) === true);
    check('p2 an undisturbed completion belongs',
      belongs(BASE, PROV, 42) === true);
    check('p3 the enabled axis vetoes on its own (OFF at completion)',
      belongs({ ...BASE, gpgpuScriptEnabled: false }, PROV, 42) === false);
    check('p4 the source axis vetoes on its own',
      belongs({ ...BASE, gpgpuScriptSource: SRC_B }, PROV, 42) === false);
    check('p5 the target axis vetoes on its own',
      belongs(BASE, { ...PROV, target: 'fieldBake' }, 42) === false);
    check('p6 the seed axis vetoes on its own',
      belongs(BASE, { ...PROV, seed: 7 }, 42) === false);
    check('p7 A->B->A belongs again (identity at completion time, not history)',
      belongs({ ...BASE, gpgpuScriptSource: SRC_B }, PROV, 42) === false
        && belongs(BASE, PROV, 42) === true);
    check('p8 a missing provenance seed reads against the recorded seed',
      belongs(BASE, { sourceHash: PROV.sourceHash, target: PROV.target }, 42) === true
        && belongs(BASE, { sourceHash: PROV.sourceHash, target: PROV.target }, 7) === false);
    check('p9 non-identity fields are not axes (output hash / format version never change the verdict)',
      belongs({ ...BASE, gpgpuScriptOutputHash: HASH_B, gpgpuScriptFormatVersion: 99 }, PROV, 42) === true
        && belongs({ ...BASE, gpgpuScriptOutputHash: HASH_B, gpgpuScriptFormatVersion: 99, gpgpuScriptEnabled: false }, PROV, 42) === false);
  }
}

// ---- (s) store equivalence -----------------------------------------------------
{
  const belongs = S.scriptBakeBelongsTo;
  const scenarios = [
    ['unchanged', []],
    ['OFF swap', [{ gpgpuScriptEnabled: false }]],
    ['source swap', [{ gpgpuScriptSource: SRC_B }]],
    ['target swap', [{ gpgpuScriptTarget: 'fieldBake' }]],
    ['seed swap', [{ gpgpuScriptSeed: 7 }]],
    ['A->B->A', [{ gpgpuScriptSource: SRC_B }, { gpgpuScriptSource: SRC }]],
  ];
  for (const [name, swaps] of scenarios) {
    const store = new S.GpgpuScriptBakeStore({
      gpgpuScriptEnabled: true, gpgpuScriptSource: SRC, gpgpuScriptSeed: 42,
    });
    for (const swap of swaps) store.applyConfig(swap);
    const predicted = typeof belongs === 'function'
      ? belongs(store.current, PROV, PROV.seed ?? store.current.gpgpuScriptSeed)
      : null;
    store.recordGoodBake(OUT, HASH_A, PROV);
    const stamped = store.current.gpgpuScriptOutputHash === HASH_A;
    check(`s store outcome equals the pure prediction (${name})`,
      predicted !== null && stamped === predicted);
  }
  const store = new S.GpgpuScriptBakeStore({
    gpgpuScriptEnabled: true, gpgpuScriptSource: SRC, gpgpuScriptSeed: 42,
  });
  store.applyConfig({ gpgpuScriptEnabled: false });
  store.recordGoodBake(OUT, HASH_A);
  check('s the legacy no-provenance store call still stamps unconditionally (even OFF)',
    store.current.gpgpuScriptOutputHash === HASH_A);
}

// ---- (h) the guarded stamp through the real config helpers ---------------------
{
  let H = null;
  try {
    H = await load('components/useControlPanelConfigHelpers.ts', { __LIBRARY_SCOPE__: '"private"' });
  } catch (error) {
    check(`h0 the config helpers module loads (${error})`, false);
  }
  if (H) {
    const makeHelpers = (initial, isPublicLibrary = false) => {
      let state = { ...initial };
      const setConfig = (updater) => {
        state = typeof updater === 'function' ? updater(state) : updater;
      };
      const helpers = H.useControlPanelConfigHelpers({ isPublicLibrary, setConfig });
      return { helpers, getState: () => state };
    };
    const probe = makeHelpers(BASE);
    check('h0 the guarded stamp is exposed by the config helpers',
      typeof probe.helpers.stampScriptBakeOutputHash === 'function');
    if (typeof probe.helpers.stampScriptBakeOutputHash === 'function') {
      const cases = [
        ['an undisturbed completion stamps', BASE, true],
        ['an OFF swap mid-flight does not stamp', { ...BASE, gpgpuScriptEnabled: false }, false],
        ['a source swap mid-flight does not stamp', { ...BASE, gpgpuScriptSource: SRC_B }, false],
        ['a target swap mid-flight does not stamp', { ...BASE, gpgpuScriptTarget: 'fieldBake' }, false],
        ['a seed swap mid-flight does not stamp', { ...BASE, gpgpuScriptSeed: 7 }, false],
        ['a standing config back at the executed identity stamps (A->B->A settled)',
          { ...BASE, gpgpuScriptOutputHash: HASH_B }, true],
      ];
      for (const [name, standing, shouldStamp] of cases) {
        const { helpers, getState } = makeHelpers(standing);
        helpers.stampScriptBakeOutputHash(HASH_A, PROV);
        check(`h ${name}`,
          shouldStamp
            ? getState().gpgpuScriptOutputHash === HASH_A
            : getState().gpgpuScriptOutputHash === standing.gpgpuScriptOutputHash);
      }
      const pub = makeHelpers(BASE, true);
      pub.helpers.stampScriptBakeOutputHash(HASH_A, PROV);
      check('h the public library scope never stamps',
        pub.getState().gpgpuScriptOutputHash === '');
    }
  }
}

// ---- (w) wiring pins -------------------------------------------------------------
{
  const libSrc = readFileSync(join(ROOT, 'lib', 'gpgpuScriptBake.ts'), 'utf8');
  const hostSrc = readFileSync(join(ROOT, 'components', 'controlPanelGlobalDisplayGpgpuScriptBake.tsx'), 'utf8');
  const helpersSrc = readFileSync(join(ROOT, 'components', 'useControlPanelConfigHelpers.ts'), 'utf8');
  check('w the lib holds exactly one copy of the identity expression (inside the pure function)',
    libSrc.split('provenance.sourceHash === hashScriptSource').length - 1 === 1);
  check('w recordGoodBake delegates to the shared pure function',
    libSrc.includes('scriptBakeBelongsTo(this.current, provenance, this.lastGoodBake.seed)'));
  check('w the helpers decide through the shared pure function inside setConfig',
    helpersSrc.includes('scriptBakeBelongsTo(current, provenance')
      && helpersSrc.includes('setConfig((prev) =>'));
  check('w the host stamps through the guarded stamp with the executed slice as provenance',
    hostSrc.includes('stampScriptBakeOutputHash(outcome.outputHash, {')
      && hostSrc.includes('hashScriptSource(runSlice.gpgpuScriptSource)'));
  check('w no bare completion stamp remains in the host',
    !hostSrc.includes("updateConfig('gpgpuScriptOutputHash'"));
  check('w the host refuses to start a run while the script stands disabled',
    hostSrc.includes('if (!runSlice.gpgpuScriptEnabled)'));
}

console.log(`fix-med-bake-host-completion-belongs: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
