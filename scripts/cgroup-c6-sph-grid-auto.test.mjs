// CGROUP-C6-SPH-GRID-AUTO — premise-monitored automatic
// engagement of the adaptive SPH grid.
//
// Coverage:
//   (A) the pure decision module (lib/webgpuSphGridAuto.ts)
//       against a reference transcription of the design
//       rules, over the full enumerated input/state grid;
//   (B) scenario sequences written from the design prose
//       (promotion, latch from probing / promoted,
//       freshness guard, scene boundary, bypass);
//   (C) wiring / registration source pins: the step gate's
//       else-if branch, the supply guard, the diag
//       surface, the pass-layer resolution line, and the
//       new key gpgpuSphAdaptiveAutoEnabled registered
//       exactly once in each of the five places the
//       existing key lives (existing key untouched);
//   (D) the stale TRIM comment correction in
//       lib/webgpuSphGrid.ts (no "unfixed" claim remains).
//
// Run: node scripts/cgroup-c6-sph-grid-auto.test.mjs

import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; return; }
  failed++;
  failures.push(detail ? `${name} — ${detail}` : name);
}

// ---------------------------------------------------------------------------
// Bundle the pure module
// ---------------------------------------------------------------------------
const outDir = mkdtempSync(join(tmpdir(), 'c6-auto-'));
const outFile = join(outDir, 'bundle.mjs');
await build({
  entryPoints: [join(ROOT, 'lib', 'webgpuSphGridAuto.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: outFile, logLevel: 'silent',
});
writeFileSync(join(outDir, 'package.json'), '{"type":"module"}');
const M = await import(pathToFileURL(outFile).href);
const { createSphGridAutoState, decideSphGridAuto, noteSphGridAutoStep, SPH_GRID_AUTO_STALE_LIMIT } = M;

// ---------------------------------------------------------------------------
// (A) Reference transcription of the design rules
// (draft CGROUP_C6 §3.2 / §3.3):
//   R1 manual on, or auto off -> bypass; the decision
//      mirrors the manual resolution; state resets.
//   R2 plan-key change -> new scene: probing, anchor,
//      switches and staleness reset.
//   R3 an observation is judged only while the standing
//      grid's own plan key matches the scene's; the
//      first contact anchors the counter, and a readback
//      that already landed is judged, not discarded.
//   R4 readbacks past the judged count = a fresh
//      observation; otherwise the stale counter advances.
//   R5 fresh drop = 0 in probing -> promoted (switch +1);
//      fresh drop > 0 -> latched (switch +1 only out of
//      promoted); latched never re-promotes in-scene.
//   R6 promoted and stale steps reach the limit ->
//      probing (switch +1), staleness reset.
//   R7 build unless latched; grid supply only promoted.
// ---------------------------------------------------------------------------
function refReset(st) {
  st.phase = 'probing'; st.anchored = false; st.judgedReadbacks = 0;
  st.staleSteps = 0; st.switches = 0;
}
function refDecide(st, inp) {
  if (inp.manualOn || !inp.autoOn) {
    refReset(st); st.planKey = null;
    return { build: inp.manualOn, gridSupply: inp.manualOn, bypass: true };
  }
  if (st.planKey !== inp.planKey) { refReset(st); st.planKey = inp.planKey; }
  const scenes = inp.gridPlanKey !== null && inp.gridPlanKey === inp.planKey;
  let fresh = false;
  if (scenes) {
    if (!st.anchored) {
      st.anchored = true; st.judgedReadbacks = inp.readbacks; st.staleSteps = 0;
      fresh = inp.readbacks > 0;
    } else if (inp.readbacks > st.judgedReadbacks) {
      fresh = true; st.judgedReadbacks = inp.readbacks; st.staleSteps = 0;
    } else {
      st.staleSteps += 1;
    }
  }
  if (fresh && inp.lastDrops !== null && st.phase !== 'latched') {
    if (inp.lastDrops > 0) {
      if (st.phase === 'promoted') st.switches += 1;
      st.phase = 'latched';
    } else if (st.phase === 'probing') {
      st.phase = 'promoted'; st.switches += 1;
    }
  }
  if (st.phase === 'promoted' && st.staleSteps >= SPH_GRID_AUTO_STALE_LIMIT) {
    st.phase = 'probing'; st.switches += 1; st.staleSteps = 0;
  }
  return { build: st.phase !== 'latched', gridSupply: st.phase === 'promoted', bypass: false };
}

let combos = 0;
let mismatches = 0;
for (const phase of ['probing', 'promoted', 'latched']) {
  for (const stKey of [null, 'K1', 'K2']) {
    for (const stAnchored of [false, true]) {
      for (const stJudged of [0, 2]) {
        for (const stStale of [0, 1, 2, 3]) {
          for (const stSw of [0, 1]) {
            for (const manualOn of [false, true]) {
              for (const autoOn of [false, true]) {
                for (const inKey of ['K1', 'K2']) {
                  for (const inGridKey of [null, 'K1', 'K2']) {
                    for (const inDrops of [null, 0, 3]) {
                      for (const inRb of [0, 1, 2, 3, 5]) {
                        const base = {
                          phase, planKey: stKey, anchored: stAnchored,
                          judgedReadbacks: stJudged, staleSteps: stStale, switches: stSw,
                          builds: 7, gridSupplySteps: 11,
                        };
                        const inp = { manualOn, autoOn, planKey: inKey, gridPlanKey: inGridKey, lastDrops: inDrops, readbacks: inRb };
                        const s1 = { ...base };
                        const s2 = { ...base };
                        const d1 = decideSphGridAuto(s1, inp);
                        const d2 = refDecide(s2, inp);
                        combos++;
                        const sameState = s1.phase === s2.phase && s1.planKey === s2.planKey
                          && s1.anchored === s2.anchored && s1.judgedReadbacks === s2.judgedReadbacks
                          && s1.staleSteps === s2.staleSteps && s1.switches === s2.switches
                          && s1.builds === s2.builds && s1.gridSupplySteps === s2.gridSupplySteps;
                        const sameDecision = d1.build === d2.build && d1.gridSupply === d2.gridSupply && d1.bypass === d2.bypass;
                        // Invariants from the design, independent of the reference:
                        const inv = d1.bypass || ((!d1.build ? !d1.gridSupply : true)
                          && (s1.phase === 'latched' ? !d1.build && !d1.gridSupply : true)
                          && (d1.gridSupply ? s1.phase === 'promoted' : true));
                        if (!sameState || !sameDecision || !inv) {
                          mismatches++;
                          if (mismatches <= 5) {
                            failures.push(`table mismatch: state=${JSON.stringify(base)} input=${JSON.stringify(inp)} got=${JSON.stringify(d1)}/${s1.phase} want=${JSON.stringify(d2)}/${s2.phase} inv=${inv}`);
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
check(`(A) decision table: ${combos} combinations match the reference + invariants`, mismatches === 0, `${mismatches} mismatches`);

// ---------------------------------------------------------------------------
// (B) Scenario sequences (wiring simulation: decide ->
// build -> the build's readback lands before the next
// step's decide)
// ---------------------------------------------------------------------------
function runScene(dropsSeq, steps) {
  const st = createSphGridAutoState();
  const grid = { planKey: null, readbacks: 0, drops: null, builds: 0 };
  const trace = [];
  for (let s = 0; s < steps; s++) {
    const d = decideSphGridAuto(st, {
      manualOn: false, autoOn: true, planKey: 'K1',
      gridPlanKey: grid.planKey,
      lastDrops: grid.readbacks > 0 ? grid.drops : null,
      readbacks: grid.readbacks,
    });
    let built = false;
    if (d.build) {
      grid.planKey = 'K1';
      built = true;
      grid.builds++;
    }
    noteSphGridAutoStep(st, built, d.gridSupply && built);
    trace.push({ phase: st.phase, build: d.build, supply: d.gridSupply, switches: st.switches });
    if (built && grid.builds - 1 < dropsSeq.length) {
      grid.readbacks++;
      grid.drops = dropsSeq[grid.builds - 1];
    }
  }
  return { st, trace };
}

// B1: drop = 0 throughout -> promotion, then grid supply.
{
  const { st, trace } = runScene([0, 0, 0, 0, 0, 0], 6);
  check('(B1) safe start: the first step supplies the stock form (no readback yet)',
    trace[0].supply === false && trace[0].build === true, JSON.stringify(trace[0]));
  check('(B1) promotion on the first judged drop=0 readback',
    trace[1].supply === true && trace[1].phase === 'promoted', JSON.stringify(trace[1]));
  check('(B1) supply stays grid afterwards; builds every step; one switch',
    trace.slice(2).every((t) => t.supply && t.build) && st.switches === 1 && st.builds === 6 && st.gridSupplySteps === 5,
    `switches=${st.switches} builds=${st.builds} supplySteps=${st.gridSupplySteps}`);
}
// B2: drop > 0 on the first readback -> latch out of probing.
{
  const { st, trace } = runScene([4, 0, 0, 0], 5);
  check('(B2) latch from probing at the first judged readback: builds stop, no switch counted',
    trace[1].phase === 'latched' && trace.slice(1).every((t) => !t.build && !t.supply) && st.switches === 0,
    JSON.stringify(trace));
  check('(B2) counters: exactly one probe build, no grid supply steps',
    st.builds === 1 && st.gridSupplySteps === 0, `builds=${st.builds}`);
}
// B3: promote, then a later readback reports drops -> latch (2 switches total).
{
  const { st, trace } = runScene([0, 0, 9, 0, 0], 6);
  check('(B3) promote then latch: switches = 2 (the scene maximum)',
    st.switches === 2 && trace[3].phase === 'latched', JSON.stringify(trace.map((t) => t.phase)));
  check('(B3) after the latch the supply is stock and builds stop',
    trace.slice(3).every((t) => !t.build && !t.supply), JSON.stringify(trace));
  check('(B3) grid supply ran only while promoted',
    st.gridSupplySteps === 2, `supplySteps=${st.gridSupplySteps}`);
}
// B4: freshness guard — readbacks stall while promoted.
{
  const st = createSphGridAutoState();
  decideSphGridAuto(st, { manualOn: false, autoOn: true, planKey: 'K1', gridPlanKey: null, lastDrops: null, readbacks: 0 });
  const d2 = decideSphGridAuto(st, { manualOn: false, autoOn: true, planKey: 'K1', gridPlanKey: 'K1', lastDrops: 0, readbacks: 1 });
  check('(B4) setup: promoted after a fresh drop=0', d2.gridSupply === true && st.phase === 'promoted');
  let last = null;
  for (let i = 0; i < SPH_GRID_AUTO_STALE_LIMIT; i++) {
    last = decideSphGridAuto(st, { manualOn: false, autoOn: true, planKey: 'K1', gridPlanKey: 'K1', lastDrops: 0, readbacks: 1 });
  }
  check('(B4) stalled readbacks demote to probing with stock supply (builds continue)',
    st.phase === 'probing' && last.gridSupply === false && last.build === true && st.switches === 2,
    `phase=${st.phase} switches=${st.switches}`);
}
// B5: scene boundary re-enters probing and resets switches;
// the previous scene's grid is not judged.
{
  const { st } = runScene([0, 0, 0], 4);
  const d = decideSphGridAuto(st, { manualOn: false, autoOn: true, planKey: 'K2', gridPlanKey: 'K1', lastDrops: 0, readbacks: 3 });
  check('(B5) plan-key change: probing again, supply stock, switches reset, old grid unjudged',
    st.phase === 'probing' && d.gridSupply === false && d.build === true && st.switches === 0, `phase=${st.phase}`);
}
// B6: bypass semantics.
{
  const st = createSphGridAutoState();
  st.phase = 'promoted'; st.switches = 1;
  const dm = decideSphGridAuto(st, { manualOn: true, autoOn: true, planKey: 'K1', gridPlanKey: null, lastDrops: null, readbacks: 0 });
  check('(B6) manual on: bypass mirrors manual, state reset',
    dm.bypass === true && dm.build === true && dm.gridSupply === true && st.phase === 'probing' && st.planKey === null);
  const da = decideSphGridAuto(st, { manualOn: false, autoOn: false, planKey: 'K1', gridPlanKey: null, lastDrops: null, readbacks: 0 });
  check('(B6) auto off: bypass, no build, no supply',
    da.bypass === true && da.build === false && da.gridSupply === false);
}

// ---------------------------------------------------------------------------
// (C) Wiring / registration source pins
// ---------------------------------------------------------------------------
const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const passesSrc = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
const defaultsSrc = readFileSync(join(ROOT, 'lib', 'appStateDefaultGpgpu.ts'), 'utf8');
const typesSrc = readFileSync(join(ROOT, 'types', 'configGpgpu.ts'), 'utf8');
const catalogSrc = readFileSync(join(ROOT, 'lib', 'parameterCatalog.ts'), 'utf8');
const descriptionsSrc = readFileSync(join(ROOT, 'lib', 'parameterDescriptions.ts'), 'utf8');
const aiCatalogSrc = readFileSync(join(ROOT, 'lib', 'aiControlCatalog.ts'), 'utf8');
const gridSrc = readFileSync(join(ROOT, 'lib', 'webgpuSphGrid.ts'), 'utf8');

const count = (src, s) => src.split(s).length - 1;
check('(C) step gate: manual block kept, auto branch chained as else-if',
  computeSrc.includes('if (f && f.sphEnabled && f.sphAdaptiveEnabled) {')
  && computeSrc.includes('} else if (f && f.sphEnabled && f.sphAdaptiveAutoEnabled) {')
  && computeSrc.includes('encodeSphGridBuild(sphGrid, enc, posIn, sphStatsCopyQueued)'));
check('(C) monitor wired: decide + note + state field + init',
  computeSrc.includes('decideSphGridAuto(state.sphGridAuto, {')
  && computeSrc.includes('noteSphGridAutoStep(')
  && computeSrc.includes('sphGridAuto: SphGridAutoState | null;')
  && computeSrc.includes('sphGridAuto: null,'));
check('(C) supply guard: auto decision gates the grid variant',
  computeSrc.includes('if (sphGrid && (sphAutoDecision === null || sphAutoDecision.gridSupply)) {'));
check('(C) frame params carry both flags',
  computeSrc.includes('sphAdaptiveEnabled?: boolean;') && computeSrc.includes('sphAdaptiveAutoEnabled?: boolean;'));
check('(C) diag surface for the monitor',
  computeSrc.includes('export function getWebGPUSphGridAutoStats'));
check('(C) pass layer resolves the auto flag from the new key',
  passesSrc.includes('sphAdaptiveAutoEnabled: config.gpgpuSphAdaptiveAutoEnabled,')
  && passesSrc.includes('sphAdaptiveEnabled: config.gpgpuSphAdaptiveEnabled,'));
check('(C) new key registered exactly once in each of the five places',
  count(defaultsSrc, 'gpgpuSphAdaptiveAutoEnabled: false,') === 1
  && count(typesSrc, 'gpgpuSphAdaptiveAutoEnabled: boolean;') === 1
  && count(catalogSrc, "key: 'gpgpuSphAdaptiveAutoEnabled'") === 1
  && count(descriptionsSrc, 'gpgpuSphAdaptiveAutoEnabled:') === 1
  && count(aiCatalogSrc, "'gpgpuSphAdaptiveAutoEnabled'") === 1);
check('(C) existing key untouched (still present, still default off)',
  count(defaultsSrc, 'gpgpuSphAdaptiveEnabled: false,') === 1
  && count(typesSrc, 'gpgpuSphAdaptiveEnabled: boolean;') === 1);

// ---------------------------------------------------------------------------
// (D) Stale TRIM comment correction
// ---------------------------------------------------------------------------
check('(D) no "unfixed" claim remains in webgpuSphGrid.ts',
  !gridSrc.includes('unfixed'));
check('(D) the fixed trim is documented as ladder-fixed',
  gridSrc.includes('TRIM-FIX') && gridSrc.includes('SPH_GRID_DENSITY_TRIM = 6.597838903031102'));

console.log(`cgroup-c6-sph-grid-auto: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exit(failed === 0 ? 0 : 1);
