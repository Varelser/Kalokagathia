// FIX-S1-B1A (re-implementation 2026-12-04) — the SPH slot
// budget raise 2^23 -> 2^24 in lib/webgpuSphGrid.ts.
// Spec: expanded-ruler/fix-s1-b1-option-a-implementation-
// record-20261202.md (the original dedicated test was lost
// with its isolated tree; this suite re-covers the same
// claims from the record. The drop counts of the registered
// simulation depend on the fill generator, so scene B pins
// the mechanism — old budget drops > 0, new budget drops 0 —
// not the original generator's exact 4,137 figure — a
// uniform random fill gives the same order, ~4.1k, under a
// Poisson law with mean occupancy 8.19.)
//
// Pins:
//   - the budget constant and the worst-case buffer size
//     (budget * 4B = 64MB, ~3% of the iMac adapter's
//     measured maxBufferSize 2,147,483,648);
//   - the plan invariants over a sweep, with the budget as
//     the binding constraint where the record says it binds;
//   - the registered drop simulation (cell =
//     floor((p - gridMin) / cellSize), out-of-range skipped,
//     per-cell counter capped at cap): scene B (volume fill,
//     budget-bound) drops vanish under the new budget;
//     scene A (concentrated pool, mean-rule-bound) drops
//     are identical under both budgets.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s1-b1a-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  entryPoints: [join(ROOT, 'lib', 'webgpuSphGrid.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE,
  logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  SPH_GRID_SLOT_BUDGET, SPH_GRID_MAX_CELLS, SPH_GRID_CAP_MIN,
  SPH_GRID_CAP_MAX, SPH_GRID_CAP_MEAN_FACTOR, resolveSphGrid,
  sphGridPlanKey,
} = M;

const OLD_BUDGET = 8388608; // 2^23, the pre-fix budget
const ADAPTER_MAX_BUFFER = 2147483648; // iMac AMD RDNA-1, measured 2026-12-02

check('budget: SPH_GRID_SLOT_BUDGET is 2^24', SPH_GRID_SLOT_BUDGET === 16777216,
  `${SPH_GRID_SLOT_BUDGET}`);
check('budget: worst-case slot buffer is 64MB (budget * 4B)',
  SPH_GRID_SLOT_BUDGET * 4 === 67108864);
check('budget: worst case stays ~3% of the adapter limit',
  (SPH_GRID_SLOT_BUDGET * 4) / ADAPTER_MAX_BUFFER < 0.05,
  `${((SPH_GRID_SLOT_BUDGET * 4) / ADAPTER_MAX_BUFFER).toFixed(4)}`);
check('budget: counts buffer worst case is ~2MB',
  SPH_GRID_MAX_CELLS * 4 <= 2097152, `${SPH_GRID_MAX_CELLS * 4}`);

// Sweep: plan invariants + the budget bound, and the
// measured worst case over the sweep.
let invOk = true;
let budgetOk = true;
let maxBytes = 0;
for (const radius of [5, 17.5, 40, 120, 200]) {
  for (const bounce of [10, 150, 600, 3000]) {
    for (const count of [1024, 65536, 1048576, 4194304]) {
      const q = resolveSphGrid(radius, bounce, count);
      if (!(q.cellSize >= radius)) invOk = false;
      if (!(q.cap >= SPH_GRID_CAP_MIN && q.cap <= SPH_GRID_CAP_MAX)) invOk = false;
      if (!(q.cellCount * q.cap <= SPH_GRID_SLOT_BUDGET)) budgetOk = false;
      const bytes = q.cellCount * q.cap * 4;
      if (bytes > maxBytes) maxBytes = bytes;
    }
  }
}
check('plan: cellSize >= radius and cap in range over the sweep', invOk);
check('plan: cellCount * cap <= budget over the sweep', budgetOk);
check('plan: sweep worst case is 67,008,500 bytes (274,625 cells * cap 61, within budget * 4)',
  maxBytes === 67008500, `${maxBytes}`);

const big = resolveSphGrid(5, 2000, 4194304);
check('big scene: budget clamp engages and is flagged', big.capClampedByBudget === true);
check('big scene: cap is 32 under the new budget', big.cap === 32 && big.cellCount === 512000,
  `cap=${big.cap} cells=${big.cellCount}`);
check('big scene: slot allocation is 65,536,000 bytes (the record figure)',
  big.cellCount * big.cap * 4 === 65536000, `${big.cellCount * big.cap * 4}`);

// The cap the OLD budget would have produced for a plan:
// re-apply the budget clamp by hand from the exported rules.
function capWithBudget(plan, budget) {
  const meanCap = Math.min(
    SPH_GRID_CAP_MAX,
    Math.max(SPH_GRID_CAP_MIN, Math.ceil(plan.meanOccupancy * SPH_GRID_CAP_MEAN_FACTOR)),
  );
  const maxByBudget = Math.floor(budget / plan.cellCount);
  return meanCap > maxByBudget ? Math.max(SPH_GRID_CAP_MIN, maxByBudget) : meanCap;
}
check('big scene: the old budget would have clamped cap to 16',
  capWithBudget(big, OLD_BUDGET) === 16, `${capWithBudget(big, OLD_BUDGET)}`);

// Deterministic PRNG (mulberry32) for the fills.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The registered simulation of the record: cell =
// floor((p - gridMin) / cellSize) per axis, out-of-range
// skipped, per-cell counter capped at cap; drops are the
// registrations past the cap.
function countDrops(plan, cap, positions) {
  const counts = new Uint32Array(plan.cellCount);
  let drops = 0;
  const d = plan.dimX;
  for (let i = 0; i < positions.length; i += 3) {
    const cx = Math.floor((positions[i] - plan.gridMin) / plan.cellSize);
    const cy = Math.floor((positions[i + 1] - plan.gridMin) / plan.cellSize);
    const cz = Math.floor((positions[i + 2] - plan.gridMin) / plan.cellSize);
    if (cx < 0 || cy < 0 || cz < 0 || cx >= d || cy >= d || cz >= d) continue;
    const cell = (cz * d + cy) * d + cx;
    if (counts[cell] >= cap) drops += 1;
    else counts[cell] += 1;
  }
  return drops;
}

// Scene B: uniform random fill of the big scene's span
// (deterministic seed), 4,194,304 particles.
{
  const rand = mulberry32(0xB1A5EED);
  const n = 4194304;
  const pos = new Float32Array(n * 3);
  const span = big.span;
  for (let i = 0; i < n; i++) {
    pos[i * 3] = big.gridMin + rand() * span;
    pos[i * 3 + 1] = big.gridMin + rand() * span;
    pos[i * 3 + 2] = big.gridMin + rand() * span;
  }
  const dropsNew = countDrops(big, big.cap, pos);
  const dropsOld = countDrops(big, capWithBudget(big, OLD_BUDGET), pos);
  check('scene B: drops under the new budget are 0', dropsNew === 0, `${dropsNew}`);
  check('scene B: drops under the old budget are > 1000 (mechanism)',
    dropsOld > 1000, `${dropsOld}`);
}

// Scene A: concentrated pool — 65,536 particles uniform in
// a radius-30 sphere at the centre; the mean rule (not the
// budget) sets cap 16, so drops must not move.
{
  const planA = resolveSphGrid(5, 150, 65536);
  check('scene A: cap comes from the mean rule (16, unclamped)',
    planA.cap === 16 && planA.capClampedByBudget === false,
    `cap=${planA.cap} flag=${planA.capClampedByBudget}`);
  const rand = mulberry32(0xA11CE);
  const n = 65536;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    // Uniform in the sphere via rejection-free mapping.
    const u = rand() * 2 - 1;
    const th = rand() * Math.PI * 2;
    const rr = 30 * Math.cbrt(rand());
    const s = Math.sqrt(1 - u * u);
    pos[i * 3] = rr * s * Math.cos(th);
    pos[i * 3 + 1] = rr * u;
    pos[i * 3 + 2] = rr * s * Math.sin(th);
  }
  const dropsNew = countDrops(planA, planA.cap, pos);
  const dropsOld = countDrops(planA, capWithBudget(planA, OLD_BUDGET), pos);
  check('scene A: drops are nonzero (the pool overflows cap 16)', dropsNew > 0, `${dropsNew}`);
  check('scene A: drops are identical under both budgets (budget not binding)',
    dropsNew === dropsOld, `new=${dropsNew} old=${dropsOld}`);
}

const k1 = sphGridPlanKey(resolveSphGrid(40, 150, 65536), 65536);
const k2 = sphGridPlanKey(resolveSphGrid(40, 150, 65536), 65536);
check('plan key: stable for the same inputs', k1 === k2);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
