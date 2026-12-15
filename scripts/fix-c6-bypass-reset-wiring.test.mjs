// FIX-C6-BYPASS-RESET-WIRING dedicated test.
//
// The defect (CGROUP-C6 integration record, candidate c-1):
// the pure module lib/webgpuSphGridAuto.ts carries a bypass
// branch — when the manual key is on or the automatic key
// is off, decideSphGridAuto resets the auto state (latched
// scene judgement and promoted phase cleared, plan key
// dropped) — but the wiring in lib/webgpuCompute.ts called
// the module only inside the step gate's automatic route,
// with the flags fixed to manualOn: false / autoOn: true,
// so the bypass branch was unreachable from the wiring and
// a latched / promoted state survived manual interludes,
// automatic-off periods and SPH-off periods untouched.
//
// The fix is wiring-only (the pure module's semantics are
// NOT changed): ahead of the step gate, on every frame the
// gate will not take the automatic route, the wiring now
// drives decideSphGridAuto once with the keys resolved
// exactly as the gate resolves them, whenever an auto
// state exists. The returned decision is deliberately not
// taken (the manual route's supply resolution and the step
// accounting stay exactly as they were). The drive sits
// ahead of the gate, not behind it, because a landed
// source pin (webgpu-sph-grid-reuse (e)) holds the gate's
// tail text adjacent to the velocity pass verbatim.
//
// (A) pins the wiring's source shape. (B) drives the real
// pure module through a line-for-line transcription of
// the fixed wiring (drive + gate) over a standing-grid
// model with the C6 harness's readback dynamics (a build's
// readback lands before the next step's decide), and
// proves the reset lands on every bypass condition —
// manual ON, automatic OFF, SPH off — and that the
// automatic route and the never-engaged configuration are
// unchanged.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', '.fix-c6-bypass-reset-wiring.bundle.mjs');
let failures = 0;
function check(name, cond, detail = '') {
  if (cond) { console.log(`PASS  ${name}`); }
  else { failures++; console.log(`FAIL  ${name} — ${detail}`); }
}

await build({
  entryPoints: [join(ROOT, 'lib', 'webgpuSphGridAuto.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);

try {
  const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
  const moduleSrc = readFileSync(join(ROOT, 'lib', 'webgpuSphGridAuto.ts'), 'utf8');

  // ── (A) Wiring source pins ──
  {
    // The drive exists, ahead of the gate, guarded on an
    // existing state and on the frame NOT taking the
    // automatic route, with the keys resolved from the
    // frame exactly as the gate resolves them.
    check('(A) bypass drive call is wired with gate-resolved keys',
      computeSrc.includes('decideSphGridAuto(sphAutoBypassState, {\n      manualOn: Boolean(f && f.sphAdaptiveEnabled),\n      autoOn: Boolean(f && f.sphEnabled && f.sphAdaptiveAutoEnabled),'));
    check('(A) drive is guarded on state and the non-automatic route',
      computeSrc.includes('const sphAutoBypassState = state.sphGridAuto;\n  if (\n    sphAutoBypassState\n    && !(f && f.sphEnabled && !f.sphAdaptiveEnabled && f.sphAdaptiveAutoEnabled)\n  ) {'));
    // The drive's return value is not taken: the only
    // assignment of a decision stays the automatic route's.
    const assignCount = computeSrc.split('sphAutoDecision = decideSphGridAuto(').length - 1;
    check('(A) drive decision is discarded (only the automatic route assigns)',
      assignCount === 1, `count=${assignCount}`);
    // Census: exactly two decide calls exist — the drive
    // and the automatic route's — and the state is still
    // created only inside the automatic route.
    const callCount = computeSrc.split('decideSphGridAuto(').length - 1;
    check('(A) decideSphGridAuto call census is 2 (drive + automatic route)',
      callCount === 2, `count=${callCount}`);
    const createCount = computeSrc.split('createSphGridAutoState()').length - 1;
    check('(A) state creation stays inside the automatic route only',
      createCount === 1, `count=${createCount}`);
    // Placement: after the decision declaration, before
    // the step gate — and the gate's tail keeps the landed
    // adjacency the reuse test pins verbatim.
    const declIdx = computeSrc.indexOf('let sphAutoDecision: SphGridAutoDecision | null = null;');
    const driveIdx = computeSrc.indexOf('const sphAutoBypassState = state.sphGridAuto;');
    const gateIdx = computeSrc.indexOf('if (f && f.sphEnabled && f.sphAdaptiveEnabled) {');
    check('(A) drive sits between the declaration and the step gate',
      declIdx >= 0 && driveIdx > declIdx && gateIdx > driveIdx,
      `decl=${declIdx} drive=${driveIdx} gate=${gateIdx}`);
    check('(A) gate tail adjacency pinned by the reuse test stays verbatim',
      computeSrc.includes('invalidateSphGridReuseFor(state);\n  }\n\n  // Velocity pass'));
    // The automatic route itself is untouched: its call
    // still passes the fixed flags.
    check('(A) automatic route call keeps its fixed flags',
      computeSrc.includes('sphAutoDecision = decideSphGridAuto(state.sphGridAuto, {\n      manualOn: false,\n      autoOn: true,'));
    // The module's bypass contract the drive relies on is
    // intact (the module itself is not modified by the
    // unit; pinned here so a future module edit cannot
    // silently change what the drive reaches).
    check('(A) module bypass branch contract intact',
      moduleSrc.includes('if (input.manualOn || !input.autoOn) {')
      && moduleSrc.includes('resetScene(state);')
      && moduleSrc.includes('state.planKey = null;'));
  }

  // ── (B) Toggle scenarios through the transcribed wiring ──
  // The world model: a standing grid whose plan key,
  // consumed-readback count and last build's drops follow
  // the C6 harness dynamics — a build encoded on a step
  // lands its readback before the next step's decide.
  // dropsForBuild(i) gives the drops of the i-th grid
  // build (0-based) across the whole scenario.
  function makeWorld(dropsForBuild) {
    const state = { sphGridAuto: null };
    const grid = { planKey: null, readbacks: 0, drops: null, builds: 0 };
    function landBuild(sceneKey) {
      grid.planKey = sceneKey;
      grid.readbacks++;
      grid.drops = dropsForBuild(grid.builds);
      grid.builds++;
    }
    function step(f, sceneKey) {
      let sphAutoDecision = null;
      // Bypass drive (transcribed from the fixed wiring,
      // ahead of the gate).
      const sphAutoBypassState = state.sphGridAuto;
      if (
        sphAutoBypassState
        && !(f && f.sphEnabled && !f.sphAdaptiveEnabled && f.sphAdaptiveAutoEnabled)
      ) {
        M.decideSphGridAuto(sphAutoBypassState, {
          manualOn: Boolean(f && f.sphAdaptiveEnabled),
          autoOn: Boolean(f && f.sphEnabled && f.sphAdaptiveAutoEnabled),
          planKey: sphAutoBypassState.planKey ?? '',
          gridPlanKey: null,
          lastDrops: null,
          readbacks: 0,
        });
      }
      if (f && f.sphEnabled && f.sphAdaptiveEnabled) {
        // Manual route: the grid is ensured and built; the
        // auto monitor is not consulted.
        landBuild(sceneKey);
      } else if (f && f.sphEnabled && f.sphAdaptiveAutoEnabled) {
        if (!state.sphGridAuto) {
          state.sphGridAuto = M.createSphGridAutoState();
        }
        sphAutoDecision = M.decideSphGridAuto(state.sphGridAuto, {
          manualOn: false,
          autoOn: true,
          planKey: sceneKey,
          gridPlanKey: grid.planKey,
          lastDrops: grid.readbacks > 0 ? grid.drops : null,
          readbacks: grid.readbacks,
        });
        let built = false;
        if (sphAutoDecision.build) { landBuild(sceneKey); built = true; }
        M.noteSphGridAutoStep(state.sphGridAuto, built, sphAutoDecision.gridSupply && built);
      }
      // Else route (SPH off / both keys off): the wiring
      // invalidates the reuse state only; the grid stands.
      return sphAutoDecision;
    }
    return { state, grid, step };
  }
  const AUTO = { sphEnabled: true, sphAdaptiveEnabled: false, sphAdaptiveAutoEnabled: true };
  const MANUAL = { sphEnabled: true, sphAdaptiveEnabled: true, sphAdaptiveAutoEnabled: true };
  const AUTO_OFF = { sphEnabled: true, sphAdaptiveEnabled: false, sphAdaptiveAutoEnabled: false };
  const SPH_OFF_AUTO_KEY = { sphEnabled: false, sphAdaptiveEnabled: false, sphAdaptiveAutoEnabled: true };
  const SPH_OFF_MANUAL_KEY = { sphEnabled: false, sphAdaptiveEnabled: true, sphAdaptiveAutoEnabled: true };
  const CLEAN = () => 0;
  // Two automatic steps promote a clean scene (build,
  // then the anchor judgement on its landed readback).
  function promote(w, key) { w.step(AUTO, key); w.step(AUTO, key); }

  // T1: a manual interlude resets a promoted state; the
  // re-engagement afterwards starts from the reset state
  // (fresh anchor over the standing grid), not the
  // carried-over bookkeeping.
  {
    const w = makeWorld(CLEAN);
    promote(w, 'K1');
    check('(B) T1 setup: automatic route promoted the state',
      w.state.sphGridAuto.phase === 'promoted' && w.state.sphGridAuto.switches === 1,
      `phase=${w.state.sphGridAuto.phase} switches=${w.state.sphGridAuto.switches}`);
    w.step(MANUAL, 'K1');
    const st = w.state.sphGridAuto;
    check('(B) T1 manual ON: bypass reset clears the promotion and the scene binding',
      st.phase === 'probing' && st.planKey === null && st.anchored === false
      && st.judgedReadbacks === 0 && st.staleSteps === 0 && st.switches === 0,
      `phase=${st.phase} planKey=${st.planKey} switches=${st.switches}`);
    const d = w.step(AUTO, 'K1');
    check('(B) T1 re-engagement re-anchors and builds (promotion re-earned, counted anew)',
      d !== null && d.build === true && st.anchored === true && st.phase === 'promoted' && st.switches === 1,
      `build=${d && d.build} phase=${st.phase} switches=${st.switches}`);
  }

  // T2: turning the automatic key off resets a latched
  // state. The re-engagement re-judges the standing grid's
  // evidence at the fresh anchor (the reset restarts the
  // monitor; it does not erase the scene's evidence), so
  // the still-overflowed grid latches again — out of the
  // reset state, not out of the carried-over latch.
  {
    const w = makeWorld((i) => (i === 0 ? 5 : 0));
    w.step(AUTO, 'K1');
    const dLatch = w.step(AUTO, 'K1');
    check('(B) T2 setup: first judged readback latches the state and stops builds',
      w.state.sphGridAuto.phase === 'latched' && dLatch.build === false,
      `phase=${w.state.sphGridAuto.phase} build=${dLatch.build}`);
    w.step(AUTO_OFF, 'K1');
    const st = w.state.sphGridAuto;
    check('(B) T2 automatic OFF: bypass reset clears the latch',
      st.phase === 'probing' && st.planKey === null && st.anchored === false,
      `phase=${st.phase} planKey=${st.planKey}`);
    const d = w.step(AUTO, 'K1');
    check('(B) T2 re-engagement re-judges the standing evidence at a fresh anchor',
      d !== null && st.anchored === true && st.phase === 'latched' && st.switches === 0,
      `phase=${st.phase} switches=${st.switches}`);
  }

  // T3: SPH off (automatic key still on) resets a promoted
  // state — the gate's else route previously only
  // invalidated the reuse state and left the auto state
  // standing.
  {
    const w = makeWorld(CLEAN);
    promote(w, 'K1');
    w.step(SPH_OFF_AUTO_KEY, 'K1');
    const st = w.state.sphGridAuto;
    check('(B) T3 SPH off: bypass reset clears the promotion',
      st.phase === 'probing' && st.planKey === null && st.switches === 0,
      `phase=${st.phase} planKey=${st.planKey}`);
  }

  // T4: SPH off with the manual key on also resets (the
  // gate's manual branch is not reached either; the drive
  // resolves manualOn from the key itself).
  {
    const w = makeWorld(CLEAN);
    promote(w, 'K1');
    w.step(SPH_OFF_MANUAL_KEY, 'K1');
    const st = w.state.sphGridAuto;
    check('(B) T4 SPH off with manual key on: bypass reset clears the promotion',
      st.phase === 'probing' && st.planKey === null && st.switches === 0,
      `phase=${st.phase} planKey=${st.planKey}`);
  }

  // T5: a configuration that never engaged the automatic
  // route creates no state and stays untouched on every
  // bypass condition (the drive is guarded on the state),
  // including a frame with no params at all.
  {
    const w = makeWorld(CLEAN);
    w.step(MANUAL, 'K1'); w.step(AUTO_OFF, 'K1'); w.step(SPH_OFF_AUTO_KEY, 'K1'); w.step(null, 'K1');
    check('(B) T5 never engaged: no state is created by any bypass frame',
      w.state.sphGridAuto === null, `state=${w.state.sphGridAuto}`);
  }

  // T6: the reset is the module's own bypass semantics —
  // the cumulative counters the module deliberately keeps
  // across a scene reset (builds / gridSupplySteps) survive
  // the drive untouched while the scene bookkeeping goes.
  {
    const w = makeWorld(CLEAN);
    promote(w, 'K1');
    const st = w.state.sphGridAuto;
    check('(B) T6 setup: counters recorded the promotion run',
      st.builds === 2 && st.gridSupplySteps === 1, `builds=${st.builds} supply=${st.gridSupplySteps}`);
    w.step(MANUAL, 'K1');
    check('(B) T6 bypass keeps the module cumulative counters',
      st.builds === 2 && st.gridSupplySteps === 1 && st.phase === 'probing' && st.switches === 0,
      `builds=${st.builds} supply=${st.gridSupplySteps} phase=${st.phase}`);
  }

  // T7: the automatic route itself is unaffected by the
  // drive — a promoted state keeps building and supplying
  // across automatic frames, and a scene change still
  // re-enters probing through the gate's own decision.
  {
    const w = makeWorld(CLEAN);
    promote(w, 'K1');
    const d = w.step(AUTO, 'K1');
    check('(B) T7 automatic route unaffected: promoted build + supply continue',
      d !== null && d.build === true && d.gridSupply === true && w.state.sphGridAuto.phase === 'promoted',
      `build=${d && d.build} supply=${d && d.gridSupply} phase=${w.state.sphGridAuto.phase}`);
    const d2 = w.step(AUTO, 'K2');
    check('(B) T7 scene boundary still re-enters probing via the gate',
      d2 !== null && d2.build === true && d2.gridSupply === false && w.state.sphGridAuto.phase === 'probing',
      `build=${d2 && d2.build} supply=${d2 && d2.gridSupply} phase=${w.state.sphGridAuto.phase}`);
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
