// Age-fade strengthening (FIX-AGE-FLICKER) — dedicated test.
//
// Defect (triage by the PBR lane, accepted by Sugi 2026-12-06):
// with the age system on, ~8,200 particles/sec die and respawn;
// the brightness step at each birth/death made ~106k pixels
// flicker (vs ~2k with age off) on the triage ruler. Sugi chose
// the fade-strengthening fix: spread the fade envelope so the
// step is smoother, without touching the age distribution, the
// lifetime, or any other behaviour, and with the age-off path
// bit-exact.
//
// Fix: the effective fade windows are twice the authored
// fractions (clamped to 1.0) in the three places the age fade
// is evaluated — the points fragment, the streak fragment, and
// the CPU fallback. An authored 0 keeps the legacy step exactly.
//
// Harness evidence (isolated draw-path measurement, mini):
// per-0.25s-interval pixel steps >64/255 fell 104 -> 19 and
// steps >32 fell 433 -> 321 (medians, the fixed build measured
// against the pristine base) at the default authored
// fades; a squared envelope and a size coupling were measured
// and REJECTED (they steepen the peak slope / grow the sprite
// footprint mid-window and increased the large-step counts).
//
// Pins: (1) the doubled-window form is present in all three
// paths and the legacy single-window form is gone, (2) the
// age-off initialisation (ageFade = 1.0, changes inside the
// uAgeEnabled branch) is intact, (3) the arithmetic: peak
// per-interval envelope step at the defaults is at most 60%
// of legacy, and authored 0 still yields a step envelope.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const points = readFileSync(join(root, 'components/gpgpuShaderPoints.ts'), 'utf8');
const trails = readFileSync(join(root, 'components/gpgpuShaderTrails.ts'), 'utf8');
const cpu = readFileSync(join(root, 'components/CpuFallbackScene.tsx'), 'utf8');

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log('PASS', label); }
  else { fail++; console.log('FAIL', label); }
}

// (1) doubled-window form present, legacy form gone
for (const [name, src] of [['points', points], ['streak', trails]]) {
  ok(src.includes('min(uAgeFadeIn * 2.0, 1.0)'), `${name}: fade-in window doubled`);
  ok(src.includes('min(uAgeFadeOut * 2.0, 1.0)'), `${name}: fade-out window doubled`);
  ok(!src.includes('smoothstep(0.0, uAgeFadeIn, vNormAge)'), `${name}: legacy single-window fade-in gone`);
  ok(!src.includes('smoothstep(1.0, 1.0 - uAgeFadeOut, vNormAge)'), `${name}: legacy single-window fade-out gone`);
  // (2) age-off identity: initialised to 1.0 before the branch
  ok(src.includes('float ageFade = 1.0;\n    if (uAgeEnabled) {'), `${name}: ageFade initialised to 1.0 outside the age branch`);
}
ok(cpu.includes('Math.min(1, ageFadeIn * 2)'), 'cpu: fade-in window doubled');
ok(cpu.includes('Math.min(1, ageFadeOut * 2)'), 'cpu: fade-out window doubled');
ok(cpu.includes('alphaMul = depthAlpha * fi * fo'), 'cpu: envelope still multiplies the depth alpha once');

// (3) arithmetic: envelope step over a fixed interval
function smoothstep(e0, e1, x) {
  if (e0 === e1) return x > e0 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
function envelope(normAge, fin, fout, k) {
  // Mirrors the CPU path's guarded form (the GLSL paths use the
  // same expressions the legacy code already relied on).
  const fiE = Math.min(1, fin * k);
  const foE = Math.min(1, fout * k);
  const fi = fiE <= 0 ? (normAge > 0 ? 1 : 0) : smoothstep(0, fiE, normAge);
  const fo = foE <= 0 ? 1 : smoothstep(1, 1 - foE, normAge);
  return fi * fo;
}
function peakStep(fin, fout, k, ageMax, gapSec) {
  const dN = gapSec / ageMax;
  let peak = 0;
  for (let a = 0; a <= 1; a += 0.001) {
    peak = Math.max(peak, Math.abs(envelope(a + dN, fin, fout, k) - envelope(a, fin, fout, k)));
  }
  return peak;
}
// defaults: fadeIn 0.1, fadeOut 0.2, ageMax 8 s, interval 0.25 s
const legacy = peakStep(0.1, 0.2, 1, 8, 0.25);
const fixed = peakStep(0.1, 0.2, 2, 8, 0.25);
ok(fixed <= 0.6 * legacy, `arithmetic: peak envelope step at defaults falls to <=60% of legacy (${fixed.toFixed(3)} vs ${legacy.toFixed(3)})`);
ok(envelope(0.5, 0.1, 0.2, 2) === 1, 'arithmetic: mid-life envelope is exactly 1 with the fix');
ok(envelope(0, 0.1, 0.2, 2) === 0 && envelope(1, 0.1, 0.2, 2) === 0, 'arithmetic: envelope still reaches exactly 0 at both ends');
// authored 0 = explicit no-fade: the envelope is a step (legacy)
ok(envelope(0.001, 0, 0, 2) === 1 && envelope(0.999, 0, 0, 2) === 1, 'arithmetic: authored 0 keeps the no-fade step');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
