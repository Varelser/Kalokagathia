// FIX-GS03-AUXREP-DECODE — GS-03 column 66 premise (iv):
// the Aux REP state summarizer's decode fix.
//
// summarizeAuxRepTexels (lib/auxLineageStats.ts) built the
// REP state distribution with Math.round(g) on the raw
// texel .g. The REP texture stores .g as the state / 255
// (the form the rule-eval passes write), so every state
// below 128 rounded to 0 and the distribution always came
// back {0: all} — the column 66 rehearsal measured exactly
// that collapse ({0: 512} against a derived {0: 256,
// 2: 128, 7: 128}). The fix decodes with the product's own
// readback convention, floor(g * 255 + 0.5) — the form the
// rule-eval shaders apply to prev.g
// (lib/gpgpuParticleRulesLive.ts). The summarizer is a
// diagnostic consumer: the REP texture, the shaders and
// every other summary field (meanG stays the raw .g mean)
// are unchanged.
//
// The decode cases below fail on the unmodified base (the
// distribution collapses to state 0). The guard cases pin
// the GS-19 behaviour (parked / non-finite / short arrays)
// together with the corrected decode; on the base they
// fail through the decode, while their guard aspects
// (active counts, the raw mean) already hold there.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-gs03-auxrep-decode-bundle-${process.pid}.mjs`);

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-12;

await build({
  stdin: {
    contents: `
      export { summarizeAuxRepTexels } from './lib/auxLineageStats.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { summarizeAuxRepTexels } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// Texel builders. REP texel: only .g matters here and is
// fed in the / 255 encoded form the texture carries.
// Position texel: only .y matters (active iff y > -9000;
// the park form is y = -9999).
const rep = (g) => [0, g, 0, 0];
const pos = (y) => [0, y, 0, 0];
const flat = (texels) => texels.flat();
const enc = (state) => state / 255;

// ---------- decode cases (fail on the unmodified base) ----------

{
  // The whole byte range, stored as float32 exactly the
  // way a readback delivers it: state k must come back as
  // state k for every k in 0..255.
  const repTexels = [];
  const posTexels = [];
  for (let k = 0; k < 256; k++) {
    repTexels.push(rep(enc(k)));
    posTexels.push(pos(0));
  }
  const s = summarizeAuxRepTexels(new Float32Array(flat(repTexels)), new Float32Array(flat(posTexels)), 16);
  let exact = s.stateKinds === 256 && s.states.length === 64; // list capped at 64
  // states list is capped; verify the full distribution via
  // a second pass over quarters of the range instead.
  check('decode: full range yields 256 distinct states', s.stateKinds === 256 && s.activeCount === 256,
    JSON.stringify({ stateKinds: s.stateKinds, activeCount: s.activeCount }));
  let quartersOk = true;
  for (let q = 0; q < 4; q++) {
    const r = [];
    const p = [];
    for (let k = q * 64; k < q * 64 + 64; k++) {
      r.push(rep(enc(k)));
      p.push(pos(0));
    }
    const sq = summarizeAuxRepTexels(new Float32Array(flat(r)), new Float32Array(flat(p)), 8);
    if (sq.stateKinds !== 64 || sq.states.length !== 64) { quartersOk = false; continue; }
    for (let j = 0; j < 64; j++) {
      if (sq.states[j].state !== q * 64 + j || sq.states[j].count !== 1) quartersOk = false;
    }
  }
  check('decode: every state 0..255 round-trips exactly under float32 storage', quartersOk && exact);
}

{
  // The rehearsal's derived distribution shape
  // ({0: 256, 2: 128, 7: 128}), scaled down: the marked
  // cohort (state 7) and the seed states (2) must be
  // visible as themselves, not collapsed into 0.
  const repTexels = [];
  const posTexels = [];
  for (let i = 0; i < 6; i++) { repTexels.push(rep(enc(0))); posTexels.push(pos(0)); }
  for (let i = 0; i < 3; i++) { repTexels.push(rep(enc(2))); posTexels.push(pos(0)); }
  for (let i = 0; i < 3; i++) { repTexels.push(rep(enc(7))); posTexels.push(pos(0)); }
  for (let i = 0; i < 4; i++) { repTexels.push(rep(enc(9))); posTexels.push(pos(-9999)); }
  const s = summarizeAuxRepTexels(new Float32Array(flat(repTexels)), new Float32Array(flat(posTexels)), 4);
  check('decode: rehearsal-shape distribution is read as derived, not collapsed to {0: all}',
    s.activeCount === 12 && s.stateKinds === 3
      && JSON.stringify(s.states) === JSON.stringify([
        { state: 0, count: 6 }, { state: 2, count: 3 }, { state: 7, count: 3 },
      ]),
    JSON.stringify(s));
}

{
  // Between-encodings values follow the shader's
  // floor(x + 0.5) convention, not a plain round of the
  // raw value.
  const s = summarizeAuxRepTexels(
    flat([rep(3.4 / 255), rep(3.6 / 255), rep(0), rep(9 / 255)]),
    flat([pos(0), pos(0), pos(0), pos(-9999)]),
    2,
  );
  check('decode: fractional encodings follow floor(g * 255 + 0.5)',
    s.stateKinds === 3
      && JSON.stringify(s.states) === JSON.stringify([
        { state: 0, count: 1 }, { state: 3, count: 1 }, { state: 4, count: 1 },
      ]),
    JSON.stringify(s));
}

{
  // meanG is unchanged by the fix: still the raw .g mean
  // (the measurement side bridges it with x255 itself).
  const s = summarizeAuxRepTexels(
    flat([rep(enc(2)), rep(enc(4)), rep(enc(9)), rep(enc(9))]),
    flat([pos(0), pos(0), pos(-9999), pos(-9999)]),
    2,
  );
  check('decode: meanG stays the raw .g mean',
    s.activeCount === 2 && near(s.meanG, 3 / 255), JSON.stringify(s));
}

// ---------- guard cases (pass on both versions) ----------

{
  const s = summarizeAuxRepTexels(
    flat([rep(NaN), rep(Infinity), rep(enc(2)), rep(enc(9))]),
    flat([pos(0), pos(0), pos(0), pos(-9999)]),
    2,
  );
  check('guard: non-finite .g stays active but enters neither mean nor distribution',
    s.activeCount === 3 && s.stateKinds === 1
      && JSON.stringify(s.states) === JSON.stringify([{ state: 2, count: 1 }])
      && near(s.meanG, enc(2)),
    JSON.stringify(s));
}

{
  const s = summarizeAuxRepTexels(
    flat([rep(enc(2)), rep(enc(4))]), // only 2 of 4 texels present
    flat([pos(0), pos(0), pos(0), pos(0)]),
    2,
  );
  check('guard: a short REP array reads only the texels fully present',
    s.activeCount === 2 && s.stateKinds === 2 && near(s.meanG, 3 / 255),
    JSON.stringify(s));
}

{
  const src = readFileSync(join(ROOT, 'lib', 'auxLineageStats.ts'), 'utf8');
  check('source pin: the decode is the product convention, the raw round is gone',
    src.includes('Math.floor(g * 255.0 + 0.5)') && !src.includes('Math.round(g)'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
