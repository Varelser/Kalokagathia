// Golden Showcase GS-01 — audio treble blast (isolated
// tree): the new key gpgpuAudioTrebleBlast (registration +
// normalizeConfig survival + AI catalog / parameter catalog
// / description presence) and the blast composition's
// behaviour — with the gain at its default 0 the composition
// must be BIT-IDENTICAL to the pre-key formula across
// randomised levels, and with a gain set it must add exactly
// treble * gain. Design: kalokagathia-pro/showcase-stage1/
// design-gs01-mechanism-fix.md §2.2 (candidate A-2).
// The live response itself (real GPU, E3 revised / the
// GS-01 re-measurement) is NOT covered here — it waits for
// the real-GPU slot.
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs01-audio-treble-blast-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolveGpgpuAudioBlast } from './components/gpgpuExecutionRouting.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { AI_SPEC_BY_KEY } from './lib/aiControlCatalog.ts';
      export { getParameterDescription } from './lib/parameterDescriptions.ts';
      export { PARAMETER_CATALOG } from './lib/parameterCatalog.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  resolveGpgpuAudioBlast, normalizeConfig, AI_SPEC_BY_KEY,
  getParameterDescription, PARAMETER_CATALOG,
} = lib;

// --- 1. key registration ---
{
  const def = normalizeConfig({});
  check('1a default gpgpuAudioTrebleBlast is 0', def.gpgpuAudioTrebleBlast === 0,
    `got ${def.gpgpuAudioTrebleBlast}`);
  const on = normalizeConfig({ gpgpuAudioTrebleBlast: 1.5 });
  check('1b opt-in value survives normalizeConfig', on.gpgpuAudioTrebleBlast === 1.5,
    `got ${on.gpgpuAudioTrebleBlast}`);
  const spec = AI_SPEC_BY_KEY.get('gpgpuAudioTrebleBlast');
  check('1c AI catalog spec exists with range 0..4 step 0.05',
    !!spec && spec.kind === 'number' && spec.min === 0 && spec.max === 4 && spec.step === 0.05,
    JSON.stringify(spec));
  const entry = PARAMETER_CATALOG.find((e) => e.key === 'gpgpuAudioTrebleBlast');
  check('1d parameter catalog entry exists (Audio Blast (Treble), 0..4, 0.05)',
    !!entry && entry.label === 'Audio Blast (Treble)' && entry.min === 0 && entry.max === 4 && entry.step === 0.05,
    JSON.stringify(entry));
  check('1e parameter description exists',
    typeof getParameterDescription('gpgpuAudioTrebleBlast') === 'string'
    && getParameterDescription('gpgpuAudioTrebleBlast').length > 0);
}

// --- 2. composition: default 0 is bit-identical to the legacy formula ---
// Legacy (pre-key) formula, copied from the pre-change
// resolveGpgpuAudioBlast:
const legacyBlast = (config, levels) => {
  if (!config.gpgpuAudioReactive || !config.audioEnabled) return 0;
  return (levels.bass * 0.55 + levels.pulse * 0.9) * config.gpgpuAudioBlast;
};
// Deterministic PRNG so the sweep is reproducible.
let seed = 1101;
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
{
  let identical = true;
  let additive = true;
  let gated = true;
  for (let i = 0; i < 2000; i++) {
    const levels = { bass: rand(), treble: rand(), pulse: rand() };
    const base = {
      gpgpuAudioReactive: true,
      audioEnabled: true,
      gpgpuAudioBlast: rand() * 4,
    };
    const withZero = { ...base, gpgpuAudioTrebleBlast: 0 };
    if (resolveGpgpuAudioBlast(withZero, levels) !== legacyBlast(withZero, levels)) identical = false;
    const gain = rand() * 4;
    const withGain = { ...base, gpgpuAudioTrebleBlast: gain };
    if (resolveGpgpuAudioBlast(withGain, levels) !== legacyBlast(withGain, levels) + levels.treble * gain) additive = false;
    const offReactive = { ...withGain, gpgpuAudioReactive: false };
    const offAudio = { ...withGain, audioEnabled: false };
    if (resolveGpgpuAudioBlast(offReactive, levels) !== 0) gated = false;
    if (resolveGpgpuAudioBlast(offAudio, levels) !== 0) gated = false;
  }
  check('2a gain 0: composition bit-identical to legacy over 2000 random cases', identical);
  check('2b gain g: composition = legacy + treble * g exactly over 2000 random cases', additive);
  check('2c gates unchanged: reactive off or audio off returns 0 even with a gain set', gated);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
