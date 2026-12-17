// fix-xp524-overflow-counters.test.mjs — #433
// FIX-XP524-OVERFLOW-COUNTERS dedicated test.
//
// Defect (identification record:
// infra-separation/submitted-copies/FIX-XP524-OVERFLOW-COUNTERS/
// identification-record.md): in the ?diag=1 measurement
// context, with the GPU timestamp diag armed, the DEM
// overflow counters (cellOverflow / slotOverflow) never
// moved even in a scene where capacity overflow is
// provable, although the readback cycle stayed alive and
// framesStepped advanced. Cause: GpuStepTimer handed
// passes outside the sampling-rotation target a
// timestampWrites object with NO indices; that object is
// invalid in Dawn and invalidated the step's whole
// command buffer, so the DEM grid/force passes sharing
// the step never executed and the dStats additions were
// never produced.
//
// Fix (candidate (ii) of the #220 tradeoff, adopted by
// showcase-stage1/judgment-220-tradeoff-rejudgment-433-
// 20261216.md): non-target passes receive valid writes
// into a dedicated scratch slot pair (never resolved,
// never read; a single slot with equal begin/end indices
// is also invalid in Dawn, measured in the rehearsal).
// Candidate (i) — dropping the writes — stays rejected
// (device loss 3/3, #220).
//
// Contract under test:
//   1. Static pins: the timer source carries no index-free
//      writes object and hands the scratch indices to
//      non-target passes; the query set is created with
//      the scratch slot included; AppScene arms the diag
//      under ?diag=1; the DEM stats readback maps
//      dStats[0]/[1] onto cellOverflow / slotOverflow.
//      (The timer's behavioural pins live in
//      scripts/gputimer01-wgpu.test.mjs.)
//   2. Browser (XP524_FIX_BROWSER=1): the positive-control
//      scene of the XP524 capacity A/B (lattice spacing
//      3.6 against cell size 11.212: up to 27 centres per
//      cell in the stepped state, snapshot-verified),
//      run against a served instrumented build (the
//      __kaloDiag surface with getGrainsDemStats, as in
//      the A/B kit builds). Assertions — the unit's
//      acceptance, fixed here:
//        - the stepped state provably exceeds capacity
//          (maxPerCell > 24, cellsOver24 > 0), read from
//          the snapshot occupancy count, independent of
//          the counters;
//        - the readback cycle is alive at the final read
//          (staging buffer unmapped, no pending stats);
//        - BEFORE the placement (initial distribution:
//          registrations are massive but no cell exceeds
//          capacity) both counters are 0 — the
//          no-overcount control;
//        - AFTER the 10 s free run both counters have
//          increased (the acceptance itself);
//        - the timestamp diag lands samples with valid
//          values in the armed state (at least one section
//          with n >= 1 and avgMs > 0 — not the phantom
//          all-zero landings of the defective form);
//        - neither of the two known validation signatures
//          (index-free timestampWrites / Invalid
//          CommandBuffer) appears on the console;
//        - no page errors.
//      Env: XP524_HARNESS (gate harness module, default
//      the XP524 A/B kit on mini), XP524_FIX_ORIGIN
//      (default http://127.0.0.1:8977), XP524_FIX_SERVE_DIR
//      (if set, serve this dist directory on the origin's
//      port for the duration of the test), XP524_FIX_ENTRY
//      (bundle file name for the harness entry check),
//      XP524_FIX_RESULT (result JSON path).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
const ok = (cond, label) => {
  if (cond) { pass += 1; console.log('ok -', label); }
  else { fail += 1; console.log('FAIL -', label); }
};

// ── Part 1: static pins ────────────────────────────────
const diagSrc = readFileSync(join(ROOT, 'lib', 'gpuTimestampDiag.ts'), 'utf8');
ok(!diagSrc.includes('return { querySet: this.querySet };'),
  'timer source has no index-free writes object (the #433 defect form)');
ok(diagSrc.includes('beginningOfPassWriteIndex: GPU_TIMESTAMP_SCRATCH_BEGIN_SLOT') &&
   diagSrc.includes('endOfPassWriteIndex: GPU_TIMESTAMP_SCRATCH_END_SLOT'),
  'non-target writes carry both scratch-pair indices (candidate (ii))');
ok(diagSrc.includes('count: QUERY_COUNT'),
  'query set is created including the scratch pair');
ok(diagSrc.includes('export const GPU_TIMESTAMP_SCRATCH_BEGIN_SLOT = SLOT_COUNT;') &&
   diagSrc.includes('export const GPU_TIMESTAMP_SCRATCH_END_SLOT = SLOT_COUNT + 1;'),
  'scratch pair is the two slots past the 16 section slots');

const appScene = readFileSync(join(ROOT, 'components', 'AppScene.tsx'), 'utf8');
ok(appScene.includes('armGpuTimestampDiag();'),
  'AppScene arms the timestamp diag (the ?diag=1 surface)');

const compute = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
ok(compute.includes('ds.statsCache.cellOverflow = view[0];'),
  'stats readback maps dStats[0] onto cellOverflow');
ok(compute.includes('ds.statsCache.slotOverflow = view[1];'),
  'stats readback maps dStats[1] onto slotOverflow');

// ── Part 2: browser acceptance (positive control) ──────
if (process.env.XP524_FIX_BROWSER === '1') {
  const { spawn } = await import('node:child_process');
  const HARNESS = process.env.XP524_HARNESS ||
    '/Volumes/MyVolume/kalo-work/xp524-cap-ab-20261216/kit/gate_harness.mjs';
  const ORIGIN = process.env.XP524_FIX_ORIGIN || 'http://127.0.0.1:8977';
  const ENTRY = process.env.XP524_FIX_ENTRY || '';
  const RESULT = process.env.XP524_FIX_RESULT ||
    join(ROOT, 'scripts', 'fix-xp524-overflow-counters-result.json');
  const N = 2048;
  const FLOOR_Y = -110;
  const SPACING = 3.6;
  const CELL = 11.212;
  const GRID_MIN = -(59 * 11.212) / 2;

  const DEM = {
    layer1Enabled: false, layer2Enabled: false, layer3Enabled: false, ambientEnabled: false,
    gpgpuEnabled: true, gpgpuEmitShape: 'sphere', gpgpuSeed: 1,
    gpgpuSize: 1.6, gpgpuOpacity: 0.9, gpgpuSpeed: 1, gpgpuGravity: 0.3, gpgpuTurbulence: 0.02,
    gpgpuBounceRadius: 300, gpgpuBounce: 0.15, gpgpuTrailEnabled: false,
    gpgpuFloorEnabled: true, gpgpuFloorY: -110, gpgpuFloorBounce: 0.1,
    gpgpuAgeEnabled: false,
    gpgpuGrainsEnabled: true, gpgpuGrainsSize: 11.212, gpgpuGrainsFriction: 0.6,
    gpgpuGrainsReposeAngle: 0, gpgpuGrainsRestitution: 0,
    gpgpuGrainsDemEnabled: true, gpgpuGrainsDemSubsteps: 64, gpgpuGrainsDemStiffness: 1,
    gpgpuGrainsDemTangentialRatio: 0.5, gpgpuGrainsDemRollingFriction: 0.25,
    gpgpuGrainsDemLocalDamping: 0, gpgpuGrainsDemHistorySlots: 16,
    gpgpuGrainsDemAutoQuality: false, gpgpuGrainsDemClumpShape: 1, gpgpuGrainsDemClump: 0,
    gpgpuExecutionPreference: 'webgpu',
    gpgpuCount: N, gpgpuDeterministicMode: true, gpgpuDeterministicFps: 60,
  };

  function occupancy(pos, n) {
    const cells = new Map();
    let nan = 0;
    for (let i = 0; i < n; i++) {
      const x = pos[i * 4], y = pos[i * 4 + 1], z = pos[i * 4 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) { nan++; continue; }
      const cx = Math.min(58, Math.max(0, Math.floor((x - GRID_MIN) / CELL)));
      const cy = Math.min(58, Math.max(0, Math.floor((y - GRID_MIN) / CELL)));
      const cz = Math.min(58, Math.max(0, Math.floor((z - GRID_MIN) / CELL)));
      const k = (cy * 59 + cz) * 59 + cx;
      cells.set(k, (cells.get(k) || 0) + 1);
    }
    const counts = [...cells.values()].sort((a, b) => b - a);
    return {
      nan, occupiedCells: cells.size, maxPerCell: counts[0] || 0,
      cellsOver24: counts.filter((c) => c > 24).length,
      excessOver24: counts.reduce((s, c) => s + Math.max(0, c - 24), 0),
    };
  }

  let server = null;
  if (process.env.XP524_FIX_SERVE_DIR) {
    const port = Number(new URL(ORIGIN).port || 80);
    server = spawn('python3', ['-m', 'http.server', String(port),
      '--directory', process.env.XP524_FIX_SERVE_DIR],
      { stdio: 'ignore', detached: true });
  }
  const cleanup = () => {
    if (server) { try { process.kill(-server.pid); } catch { /* already gone */ } }
  };

  const out = { kind: 'fix-xp524-overflow-counters-acceptance', startedAt: new Date().toISOString() };
  const { launchGate, loadConfig, verifyEntry } = await import('file://' + HARNESS);
  let browser;
  try {
    browser = await launchGate();
    if (ENTRY) await verifyEntry(ORIGIN, ENTRY);
    const live = await loadConfig(browser, ORIGIN, 'fix-xp524-acceptance', DEM);
    const page = live.page;
    let sigTs = 0;
    let sigCb = 0;
    let pageErrors = 0;
    page.on('console', (msg) => {
      const t = msg.text();
      if (t.includes('beginningOfPassWriteIndex and endOfPassWriteIndex are undefined')) sigTs += 1;
      else if (t.includes('[Invalid CommandBuffer] is invalid')) sigCb += 1;
    });
    page.on('pageerror', () => { pageErrors += 1; });
    await page.waitForFunction(() => !!window.__kaloDiag, null, { timeout: 60000 });
    const routeDeadline = Date.now() + 90000;
    let routeSeen = '';
    while (Date.now() < routeDeadline) {
      routeSeen = await page.evaluate(() => {
        const st = window.__kaloDiag.captureState();
        return st && st.route ? st.route : '';
      }).catch(() => '');
      if (routeSeen === 'webgpu') break;
      await page.waitForTimeout(1000);
    }
    ok(routeSeen === 'webgpu', 'route became webgpu');
    await page.waitForTimeout(3000);
    const toggle = async () => page.evaluate(() => {
      const el = document.querySelector('[data-testid="transport-play-toggle"]');
      if (el) { el.click(); return el.getAttribute('title'); }
      return null;
    });
    const readSet = async () => page.evaluate(() => {
      const d = window.__kaloDiag;
      return {
        stats: d.getGrainsDemStats(),
        debug: typeof d.getGrainsDemStatsDebug === 'function' ? d.getGrainsDemStatsDebug() : null,
      };
    });
    await toggle(); // pause
    await page.waitForTimeout(800);
    out.before = await readSet();
    // No-overcount control: the initial distribution runs
    // the DEM with massive registrations but no cell over
    // capacity, so both counters must still be 0.
    ok(out.before.stats.cellOverflow === 0 && out.before.stats.slotOverflow === 0,
      'control: both counters are 0 before the placement (no overcount)');
    ok(out.before.debug && out.before.debug.stagingMapState === 'unmapped' &&
       out.before.debug.statsPending === false,
      'control: readback cycle is alive before the placement');

    const w = await page.evaluate(async ([n, spacing, floorY]) => {
      const pts = [];
      for (let iy = 0; ; iy++) {
        const y = floorY + 5.6 + iy * spacing;
        for (let ix = -7; ix <= 7; ix++) for (let iz = -7; iz <= 7; iz++) pts.push([ix * spacing, y, iz * spacing]);
        if (pts.length >= n * 2) break;
      }
      pts.sort((p, q) => (p[1] - q[1]) || (p[0] - q[0]) || (p[2] - q[2]));
      const ageHash = (i) => Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
      const pos = new Float32Array(n * 4);
      const vel = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        pos[i * 4] = pts[i][0]; pos[i * 4 + 1] = pts[i][1]; pos[i * 4 + 2] = pts[i][2];
        pos[i * 4 + 3] = ageHash(i);
      }
      return window.__kaloDiag.writeParticlePlacement(0, pos, vel);
    }, [N, SPACING, FLOOR_Y]);
    ok(!!(w && w.ok), 'placement write succeeded');

    const stepped = await page.evaluate(async () => {
      const so = window.__kaloDiag.stepOnce ? await window.__kaloDiag.stepOnce() : { error: 'no-stepOnce' };
      let a = null;
      for (let i = 0; i < 60; i++) {
        a = await window.__kaloDiag.captureParticlesRaw();
        if (a && a.pos) break;
        await new Promise((r) => setTimeout(r, 400));
      }
      return { stepOnce: so, snap: a && a.pos ? { frame: a.frame ?? null, pos: Array.from(a.pos) } : { error: (a && a.error) || 'not-ready' } };
    });
    out.steppedState = stepped.snap.pos
      ? { frame: stepped.snap.frame, occupancy: occupancy(stepped.snap.pos, N) }
      : { error: stepped.snap.error, stepOnce: stepped.stepOnce };
    ok(!!(out.steppedState.occupancy && out.steppedState.occupancy.maxPerCell > 24 &&
          out.steppedState.occupancy.cellsOver24 > 0),
      'stepped state provably exceeds capacity (occupancy, counter-independent)');

    await toggle(); // resume, run freely ~10 s
    await page.waitForTimeout(10000);
    out.afterRun = await readSet();
    ok(out.afterRun.stats.framesStepped > out.before.stats.framesStepped,
      'framesStepped advanced during the free run');
    ok(out.afterRun.debug && out.afterRun.debug.stagingMapState === 'unmapped' &&
       out.afterRun.debug.statsPending === false,
      'readback cycle is alive at the final read');
    // The acceptance itself.
    ok(out.afterRun.stats.cellOverflow > 0,
      `cellOverflow increased in the armed state (got ${out.afterRun.stats.cellOverflow})`);
    ok(out.afterRun.stats.slotOverflow > 0,
      `slotOverflow increased in the armed state (got ${out.afterRun.stats.slotOverflow})`);

    out.gpuTiming = await page.evaluate(() => {
      const b = window.__kaloBench;
      if (!b || typeof b.gpuTiming !== 'function') return { error: 'no-bench-gpuTiming' };
      try { return b.gpuTiming(); } catch (e) { return { error: String(e) }; }
    });
    const sections = (out.gpuTiming && out.gpuTiming.sections) || {};
    const landedValid = Object.values(sections).some((s) => s && s.n >= 1 && s.avgMs > 0);
    ok(landedValid, 'timestamp diag landed at least one sample with a valid (non-zero) value');
    ok(sigTs === 0, `no index-free timestampWrites validation errors (got ${sigTs})`);
    ok(sigCb === 0, `no Invalid CommandBuffer errors (got ${sigCb})`);
    ok(pageErrors === 0, `no page errors (got ${pageErrors})`);
    out.signatures = { timestampWrites: sigTs, invalidCommandBuffer: sigCb, pageErrors };
  } catch (e) {
    out.fatal = String((e && e.message) || e);
    ok(false, 'browser acceptance completed without a fatal error: ' + out.fatal);
  } finally {
    if (browser) await browser.close().catch(() => {});
    cleanup();
    out.finishedAt = new Date().toISOString();
    try { writeFileSync(RESULT, JSON.stringify(out, null, 2)); } catch { /* result is auxiliary */ }
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail > 0) process.exit(1);
console.log('ALL PASS');
