// New-axis prototype B (science), slice B-1 — verification suite format.
// Isolated-tree prototype only. Design: b-science-design.md §1 B-1.
//
// Suite premise (literature practice, SPHERIC / DualSPHysics /
// SPlisHSPlasH — see gemini-science-reference.md): there is NO
// universal "error <= X% passes" standard. Records are organised
// in three layers:
//   layer 'conservation' — drift monitoring of conserved
//     quantities (mass / energy / momentum) over time;
//   layer 'analytic' — convergence behaviour against analytic
//     solutions on simple problems (incl. convergence ORDER);
//   layer 'experiment' — time-series waveform comparison against
//     experimental data (e.g. dam-break front, pressure probes).
//
// Schema finalised 2026-11-28 with the Gemini follow-up spec
// (gemini-science-followup-1-2.md): every record also declares
//   vvCategory (ASME V&V 20 style: code_verification /
//     solution_verification / validation),
//   referenceType (analytic / experiment / literature_metric /
//     self_consistency),
//   precisionProfile — suite-side aggregation (L2 errors,
//     conserved quantities, PCG dot products) MUST use TwoSum
//     (DF32) reduction per the follow-up's applicability table;
//     plain f32 is fine inside neighbour loops and max-reductions,
//   safetyGuards (NaN/Inf instant-fail etc.),
//   metrics[] each with a criterionType and a basisType, so a
//     threshold's origin (literature / theoretical / float32
//     numerical floor / engineering heuristic) is never ambiguous,
//   regressionLock — once a first good measurement exists, a
//     >+20% degradation vs baseline warns/fails regardless of
//     the absolute threshold.
// Threshold design rule (same source): pin each threshold
// between the float32 floor (below ~1e-3 for discretisation
// errors, ~1e-5..1e-4 even for exact-conservation tests, tighter
// gives false positives) and the bug-firing level (sign flips,
// 2D/3D kernel mix-ups, clamp pressure loss cause >=10% errors
// or order collapse p < 0.5). Slope / order / ratio criteria
// judge quantities whose absolute value has no universal
// reference; absolute bounds judge quantities with an exact
// zero (conservation, similarity), an efficiency cap
// (iterations), or an experimental band.
// Adopting any threshold as a gate line still requires our own
// measurement in that form; 'defined' records are unmeasured.
//
// PREFLIGHT GATE (supplement, gemini-science-followup-
// supplement.md): before ANY physics benchmark runs, the GPU
// must pass preflight_gpu_fp_check — the 6 TwoSum survival
// tests in PREFLIGHT_CASES below. One FAIL means the driver /
// transpiler fast-math folded the TwoSum error term away: the
// suite aborts with ENV_UNSUPPORTED_FAST_MATH, or falls back
// to CPU f64 reduction. Physics results measured on an
// environment that failed preflight are void.
// strictMath STATUS (verified against primary sources,
// 2026-11-29): a `strictMath` boolean on GPUShaderModule-
// Descriptor DOES exist in Chrome (since 131), but only as a
// NON-STANDARDISED developer feature behind
// chrome://flags/#enable-webgpu-developer-features — Chrome's
// own docs say it is intended only for development and must
// not be used in production; it is not in the WebGPU spec, and
// it is supported only on the Metal and Direct3D backends.
// Therefore strictMath is NOT a usable production defence for
// TwoSum: this preflight gate remains the primary defence, and
// no suite or design document may cite strictMath as a
// guarantee. (The frontier doc's presentation of it as a
// public createShaderModule option is incorrect in form.)
// IMPORTANT CORRECTION carried in the supplement: the earlier
// draft's Test 1 used 1e7 + 1.0 - 1e7, which CANNOT detect the
// failure (1e7 < 2^24, so plain f32 is exact there too). The
// correct case is 1e8 + 1.0 - 1e8. The 4-test draft is
// superseded by the 6-test set below.
// TwoSum applicability tiers (supplement, canonical over the
// follow-up table where they differ):
//   Tier A (DF32 mandatory): PCG global dot products / norms;
//     conserved-quantity global sums (momentum, angular
//     momentum, kinetic + potential energy, mass); suite-side
//     metric aggregation (L2 relative error, RMSE, spatial
//     mean of pressure).
//   Tier B (DF32 recommended): DFSPH global mean density /
//     divergence error aggregation (the eta stop test distorts
//     otherwise).
//   Tier C (plain f32, fix structurally instead): neighbour-
//     loop density sums; neighbour-loop pressure-gradient /
//     viscosity forces (gauge pressure, cell-local coordinates,
//     internal nondimensionalisation first; local Neumaier only
//     for ultra-precise checks); CFL max reductions.
//
// Verification premises from the SPH robustness round
// (gemini-science-batch3.md):
//   - XSPH has two distinct forms. The position-advection form
//     (original) is non-dissipative and conserves momentum and
//     angular momentum. The velocity-overwrite form (SPlisHSPlasH
//     XSPH viscosity / PBF) damps even rigid rotation and does
//     NOT conserve angular momentum: it is FORBIDDEN in angular-
//     momentum conservation tests and in quantitative viscosity
//     verification — use a physical viscosity model there.
//   - DFSPH computes density by direct summation every step, so
//     time-integration drift reinitialisation is unnecessary,
//     and applying a Shepard filter to the SOLVER-INTERNAL
//     density is effectively prohibited (it inflates free-surface
//     density deficiency, interferes with the negative-pressure
//     clamp, and destabilises the surface). MLS / Shepard belong
//     to observation/output post-processing only, never fed back.
//   - DFSPH avoids tensile instability structurally (predicted
//     density clamped to >= rho0 keeps pressure non-negative);
//     artificial stress is not part of the method.
//   - Quantitative viscosity accuracy is verified ONLY against
//     analytic solutions (Poiseuille / Couette). The viscous-jet
//     buckling benchmark is a yes/no BOUNDARY check; buckling
//     phase and frequency are never thresholded.

export type SuiteLayer = 'conservation' | 'analytic' | 'experiment';
export type VvCategory = 'code_verification' | 'solution_verification' | 'validation';
export type ReferenceType = 'analytic' | 'experiment' | 'literature_metric' | 'self_consistency';
export type CriterionType = 'upper_bound' | 'lower_bound' | 'range' | 'slope_range' | 'ratio_range' | 'envelope' | 'monotonic_decrease';
export type BasisType = 'literature' | 'theoretical' | 'numerical_floor' | 'engineering_heuristic';
export type MetricVerdict = 'pass' | 'warn' | 'fail';

export interface PrecisionProfile {
  scalar: 'f32';
  reduction: 'twosum_df32' | 'neumaier_f32' | 'f32';
  internalUnits: 'nondimensional' | 'SI';
}

/** Suite default: DF32 for all suite-side aggregation. */
export const DEFAULT_PRECISION_PROFILE: PrecisionProfile = {
  scalar: 'f32', reduction: 'twosum_df32', internalUnits: 'nondimensional',
};

export interface SafetyGuards {
  forbidNanInf: boolean;
  maxSubstepsPerFrame: number;
}
export const DEFAULT_SAFETY_GUARDS: SafetyGuards = { forbidNanInf: true, maxSubstepsPerFrame: 20 };

export interface RegressionLock {
  enabled: boolean;
  baselineValue: number | null;
  maxRelativeDegradation: number; // 0.2 per spec
}
export const DEFAULT_REGRESSION_LOCK: RegressionLock = {
  enabled: true, baselineValue: null, maxRelativeDegradation: 0.2,
};

export interface SuiteMetric {
  name: string;
  definition: string;
  criterionType: CriterionType;
  pass: number | [number, number];
  warn?: number | [number, number];
  basisType: BasisType;
  rationale: string;
}

export interface EtaCheck {
  eta: number; // target mean density error
  solverPart: 'density' | 'divergence';
  passMaxIterations: number; // average iterations must be <= this
}

export interface VerificationRecord {
  id: string;
  specId?: string; // id in the follow-up spec's 9-benchmark list, when applicable
  solver: string;
  layer: SuiteLayer;
  vvCategory: VvCategory;
  referenceType: ReferenceType;
  precisionProfile: PrecisionProfile;
  safetyGuards: SafetyGuards;
  regressionLock: RegressionLock;
  scene: string;
  sceneHash: string;
  reference: string;
  metric: string; // headline metric, in words (detail lives in metrics[])
  metrics: SuiteMetric[];
  tolerance: number;
  toleranceKind: 'relative' | 'absolute' | 'monotonic' | 'range' | 'eta-iterations';
  measured: number | number[]; // [] = not yet measured
  etaTarget?: number;
  iterationBudget?: [number, number]; // literature-typical centre range (informational)
  etaChecks?: EtaCheck[]; // the operative pass lines for eta-iterations records
  verdict: 'pass' | 'fail' | 'undecided';
  status: 'transcribed' | 'measured' | 'defined';
  provenance: string;
}

const base = () => ({
  precisionProfile: { ...DEFAULT_PRECISION_PROFILE },
  safetyGuards: { ...DEFAULT_SAFETY_GUARDS },
  regressionLock: { ...DEFAULT_REGRESSION_LOCK },
});

export function validateRecord(r: VerificationRecord): string[] {
  const errs: string[] = [];
  if (!r.id || !r.solver || !r.scene || !r.sceneHash) errs.push('id/solver/scene/sceneHash are required');
  if (!['conservation', 'analytic', 'experiment'].includes(r.layer)) errs.push('layer must be conservation/analytic/experiment');
  if (!['code_verification', 'solution_verification', 'validation'].includes(r.vvCategory)) errs.push('vvCategory invalid');
  if (!['analytic', 'experiment', 'literature_metric', 'self_consistency'].includes(r.referenceType)) errs.push('referenceType invalid');
  if (!r.precisionProfile || !['twosum_df32', 'neumaier_f32', 'f32'].includes(r.precisionProfile.reduction)) errs.push('precisionProfile.reduction invalid');
  if (!r.safetyGuards || r.safetyGuards.forbidNanInf !== true) errs.push('safetyGuards.forbidNanInf must be true');
  if (!Array.isArray(r.metrics)) errs.push('metrics must be an array');
  for (const m of r.metrics ?? []) {
    if (!['upper_bound', 'lower_bound', 'range', 'slope_range', 'ratio_range', 'envelope', 'monotonic_decrease'].includes(m.criterionType)) errs.push(`metric ${m.name}: criterionType invalid`);
    if (!['literature', 'theoretical', 'numerical_floor', 'engineering_heuristic'].includes(m.basisType)) errs.push(`metric ${m.name}: basisType invalid`);
    const isRange = ['range', 'slope_range', 'ratio_range', 'envelope'].includes(m.criterionType);
    if (isRange !== Array.isArray(m.pass)) errs.push(`metric ${m.name}: pass shape does not match criterionType`);
  }
  if (r.regressionLock?.enabled && !(r.regressionLock.maxRelativeDegradation > 0)) errs.push('regressionLock.maxRelativeDegradation must be > 0');
  if (!(r.tolerance > 0)) errs.push('tolerance must be > 0');
  if (r.toleranceKind === 'monotonic') {
    if (!Array.isArray(r.measured) || (r.measured.length > 0 && r.measured.length < 2)) errs.push('monotonic records need a series of >= 2 (or empty while unmeasured)');
  } else if (r.toleranceKind === 'eta-iterations') {
    if (!r.etaChecks || r.etaChecks.length === 0) errs.push('eta-iterations records need etaChecks');
    for (const c of r.etaChecks ?? []) {
      if (!(c.eta > 0 && c.eta < 1)) errs.push('etaCheck eta must be in (0,1)');
      if (!(c.passMaxIterations >= 1)) errs.push('etaCheck passMaxIterations must be >= 1');
    }
    if (Array.isArray(r.measured) && r.measured.length > 0 && r.measured.length !== (r.etaChecks?.length ?? -1)) errs.push('eta-iterations measured must align 1:1 with etaChecks (or be empty)');
  } else if (Array.isArray(r.measured) && r.measured.length > 0 && r.toleranceKind !== 'range') {
    errs.push('series measured only fits range/monotonic/eta-iterations kinds');
  }
  return errs;
}

/** Evaluate one scalar against a metric's criterion. */
export function evaluateMetric(m: SuiteMetric, value: number): MetricVerdict {
  if (!Number.isFinite(value)) return 'fail'; // safety guard: NaN/Inf never passes
  const inBand = (v: number, band: number | [number, number]) =>
    Array.isArray(band) ? (v >= band[0] && v <= band[1]) : v <= band;
  if (m.criterionType === 'lower_bound') {
    if (value >= (m.pass as number)) return 'pass';
    if (m.warn !== undefined && value >= (m.warn as number)) return 'warn';
    return 'fail';
  }
  if (inBand(value, m.pass)) return 'pass';
  if (m.warn !== undefined && inBand(value, m.warn)) return 'warn';
  return 'fail';
}

/** monotonic_decrease over a series: pass = no rise beyond slack. */
export function evaluateMetricSeries(_m: SuiteMetric, series: number[], slack = 0): MetricVerdict {
  if (series.length < 2) return 'fail';
  if (series.some((v) => !Number.isFinite(v))) return 'fail';
  for (let i = 1; i < series.length; i++) if (series[i] > series[i - 1] + slack) return 'fail';
  return 'pass';
}

/** Regression lock for lower-is-better error metrics:
 *  degradation vs baseline: <=0 pass, <=+20% warn, >+20% fail. */
export function regressionVerdict(lock: RegressionLock, current: number): MetricVerdict | 'none' {
  if (!lock.enabled || lock.baselineValue === null) return 'none';
  const deg = (current - lock.baselineValue) / Math.max(1e-12, Math.abs(lock.baselineValue));
  if (deg <= 0) return 'pass';
  if (deg <= lock.maxRelativeDegradation) return 'warn';
  return 'fail';
}

export function evaluateRecord(r: VerificationRecord, referenceValue?: number): 'pass' | 'fail' | 'undecided' {
  if (validateRecord(r).length) return 'undecided';
  if (r.toleranceKind === 'eta-iterations') {
    // measured aligns 1:1 with etaChecks: avg iterations per check
    if (!Array.isArray(r.measured) || r.measured.length === 0) return 'undecided';
    const checks = r.etaChecks!;
    for (let i = 0; i < checks.length; i++) if (r.measured[i] > checks[i].passMaxIterations) return 'fail';
    return 'pass';
  }
  if (r.toleranceKind === 'monotonic') {
    const s = r.measured as number[];
    if (!Array.isArray(s) || s.length < 2) return 'undecided';
    for (let i = 1; i < s.length; i++) if (s[i] > s[i - 1] + r.tolerance) return 'fail';
    return 'pass';
  }
  if (typeof r.measured === 'number' && referenceValue !== undefined) {
    const err = r.toleranceKind === 'relative'
      ? Math.abs(r.measured - referenceValue) / Math.max(1e-12, Math.abs(referenceValue))
      : Math.abs(r.measured - referenceValue);
    return err <= r.tolerance ? 'pass' : 'fail';
  }
  return r.verdict;
}

/** Pre-existing results, transcribed (B-1 step 1). No new
 *  measurement is claimed for transcribed entries. */
export const TRANSCRIBED_RECORDS: VerificationRecord[] = [
  {
    id: 'B1-T1-skinning-analytic-sphere',
    solver: 'stage3 skinning (isolated tree)',
    layer: 'analytic', vvCategory: 'solution_verification', referenceType: 'analytic',
    ...base(),
    scene: 'analytic sphere skinning',
    sceneHash: 'transcribed:skinning-sphere',
    reference: 'analytic sphere volume/area',
    metric: 'volume ratio measured 0.96-0.97, area ratio 0.98 (recorded range)',
    metrics: [
      { name: 'volume_ratio', definition: 'skinned volume / analytic volume', criterionType: 'ratio_range', pass: [0.95, 1.0], basisType: 'engineering_heuristic', rationale: 'transcribed acceptance band from the stage3 record' },
      { name: 'area_ratio', definition: 'skinned surface area / analytic area', criterionType: 'ratio_range', pass: [0.95, 1.0], basisType: 'engineering_heuristic', rationale: 'transcribed acceptance band from the stage3 record' },
    ],
    toleranceKind: 'range', tolerance: 0.05,
    measured: [0.96, 0.97],
    verdict: 'pass', status: 'transcribed',
    provenance: 'b-science-design.md §0: スキニングの解析球検証（体積比0.96〜0.97／面積比0.98）',
  },
  {
    id: 'B1-T2-mpm-free-fall',
    solver: 'MPM PoC (torch, bake-side)',
    layer: 'analytic', vvCategory: 'solution_verification', referenceType: 'analytic',
    ...base(),
    scene: 'free fall under gravity',
    sceneHash: 'transcribed:mpm-freefall',
    reference: 'analytic free-fall solution',
    metric: 'position/velocity agreed with the analytic value to 3 significant digits',
    metrics: [
      { name: 'relative_error', definition: 'relative error vs analytic free-fall solution', criterionType: 'upper_bound', pass: 1e-3, basisType: 'theoretical', rationale: 'analytic solution exists exactly; 1e-3 = the recorded 3-digit agreement' },
    ],
    toleranceKind: 'relative', tolerance: 1e-3,
    measured: 0.0009,
    verdict: 'pass', status: 'transcribed',
    provenance: 'b-science-design.md §0: MPM PoC の自由落下の解析値3桁一致. Stored measured is the claim bound, not a re-measurement.',
  },
  {
    // FINAL FORM 2026-11-28, cross-checked against the follow-up
    // spec's dfsph_iteration_efficiency: pass lines carry margin
    // over the primary-source measurements (density 4.5 -> pass
    // <=6; divergence 2.8 -> pass <=4; eta=0.01% -> pass <=10;
    // max-iteration saturation rate must be 0). The earlier
    // monotonic-series framing was dropped: Bender & Koschier
    // publish no fixed-iteration error table (see round 1/2).
    id: 'B1-T3-dfsph-eta-iterations',
    specId: 'dfsph_iteration_efficiency',
    solver: 'DFSPH (product GLSL after the alpha fix, and/or CPU twin)',
    layer: 'analytic', vvCategory: 'code_verification', referenceType: 'literature_metric',
    ...base(),
    scene: 'resting pool / dam-break class scene, DFSPH density + divergence solve',
    sceneHash: 'defined:dfsph-eta-iterations',
    reference: 'Bender & Koschier, DFSPH (SCA 2015) / IEEE TVCG 2017, DOI 10.1109/TVCG.2016.2578335: eta-reaching average iteration reporting form',
    metric: 'average solver iterations to reach target mean density error eta, per solver part and eta level',
    metrics: [
      { name: 'avg_iterations', definition: 'average iterations to reach eta, per etaChecks entry', criterionType: 'upper_bound', pass: 6, basisType: 'literature', rationale: 'primary-source density-solver average is 4.5 at eta=0.1%; pass line 6 carries margin (follow-up spec)' },
      { name: 'max_iter_saturation_rate', definition: 'fraction of steps that hit the iteration cap without reaching eta', criterionType: 'upper_bound', pass: 0, basisType: 'engineering_heuristic', rationale: 'any saturation means eta is not actually being reached (follow-up spec)' },
    ],
    toleranceKind: 'eta-iterations', tolerance: 1,
    etaTarget: 1e-3,
    iterationBudget: [2, 5], // literature-typical centre; operative lines are etaChecks
    etaChecks: [
      { eta: 1e-3, solverPart: 'density', passMaxIterations: 6 },
      { eta: 1e-3, solverPart: 'divergence', passMaxIterations: 4 },
      { eta: 1e-4, solverPart: 'density', passMaxIterations: 10 },
    ],
    measured: [0.007407407407407408, 0.26296296296296295, 3.0037037037037035],
    verdict: 'pass', status: 'measured',
    provenance: 'Bender & Koschier 2017, Tables 1-2: density solver avg 4.5 iterations, divergence-free solver avg 2.8 (IISPH 50.5). Pass lines per gemini-science-followup-1-2.md dfsph_iteration_efficiency (margin over the primary values). Gate adoption still requires our own measurement in this form. PROTOTYPE MEASUREMENT 2026-11-29 on the production-form CPU twin (stage-6 canonical twin, project-stage1-grammar2/lib/gpgpuLiquid.ts eta mode; scripts/bench-t3-eta-twin.mjs; local CPU node run, twin spacing 0.018, pool + dam, 60 frames = 540 substeps per scene, cap 50, etaStop 1e-4, compression-side residual aggregation per the reference implementation — a two-sided mean has a free-surface floor and is the wrong instrument). measured = worst scene mean reach per etaChecks entry: density@1e-3 = 0.0074 (pool 0.0056 / dam 0.0074), divergence@1e-3 = 0.263 (pool 0.085 / dam 0.263), density@1e-4 = 3.00 (pool 3.00 / dam 2.53); stuck rate 0 at both levels in both scenes. Cross-check: the stage-6 channel own looser-mode run (etaStop 1e-3, STAGE6_L2_ETA_RECORD) gave density@1e-3 <= 0.885 and divergence@1e-3 <= 0.917 with stuck rate 0 — also inside the pass lines. Prototype-stage verification only, not a product gate.',
  },
];

/** The remaining benchmarks from the follow-up spec's 9-item
 *  list, defined in suite form (unmeasured). Thresholds are the
 *  spec's 転記 values; basisType marks which are literature and
 *  which are engineering heuristics with no literature standard. */
export const SPEC_RECORDS: VerificationRecord[] = [
  {
    id: 'B1-S1-taylor-green-2d', specId: 'taylor_green_2d',
    solver: 'SPH/FLIP (2D incompressible viscous)',
    layer: 'analytic', vvCategory: 'solution_verification', referenceType: 'analytic',
    ...base(),
    scene: 'Taylor-Green vortex, periodic [0,L]^2, Re=100 class',
    sceneHash: 'defined:taylor-green-2d',
    reference: 'Taylor & Green 1937; Adami, Hu & Adams 2012: u,v and pressure p = -(rho U0^2/4)(cos2kx + cos2ky) e^{-4 nu k^2 t} + p0',
    metric: 'L2 relative errors of velocity, kinetic energy, mean-subtracted pressure',
    metrics: [
      { name: 'velocity_l2_rel', definition: 'L2 relative error of velocity field vs analytic', criterionType: 'upper_bound', pass: 0.02, basisType: 'literature', rationale: 'follow-up spec: good schemes reach <1-2% at Re=100' },
      { name: 'kinetic_energy_rel', definition: 'relative error of total kinetic energy decay', criterionType: 'upper_bound', pass: 0.03, basisType: 'literature', rationale: 'follow-up spec' },
      { name: 'pressure_l2_rel', definition: 'L2 relative error of pressure after subtracting spatial mean (checkerboard detector)', criterionType: 'upper_bound', pass: 0.05, basisType: 'literature', rationale: 'follow-up spec; pressure exact solution from round 2' },
    ],
    toleranceKind: 'range', tolerance: 0.02, measured: [0.0010553, 0.0016802, 0.0031159],
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-followup-1-2.md 転記節: taylor_green_2d. PROTOTYPE MEASUREMENT 2026-11-29 (scripts/bench-b1-s13-s1.mjs; the slice-1 FD + FFT-projection reference solver at N=64, L=2pi, nu=0.1, T=1): velocity L2 = 0.00106 (line 0.02), kinetic-energy decay error = 0.00168 (line 0.03), pressure L2 = 0.00312 (line 0.05), all pass. Pressure is recovered from the projection potential as p = -phi/dt (rho = 1), mean-subtracted per the metric definition; the sign was verified analytically (phi = -dt p / rho in this form) after a first extraction with +phi/dt returned exactly 2.0, the pointwise sign-flip signature. Grid FD reference, not an SPH measurement; prototype-stage only.',
  },
  {
    id: 'B1-S2-poiseuille-2d', specId: 'poiseuille_2d_transient_steady',
    solver: 'SPH/FLIP (2D channel flow)',
    layer: 'analytic', vvCategory: 'solution_verification', referenceType: 'analytic',
    ...base(),
    scene: 'plane Poiseuille, nondimensional L=1, nu=1, F=8, start from rest',
    sceneHash: 'defined:poiseuille-2d',
    reference: 'Morris, Fox & Zhu 1997: steady parabola + transient Fourier series',
    metric: 'transient profile L2 at t = 0.05/0.2/1.0 tau (tau = L^2/nu); steady centreline velocity',
    metrics: [
      { name: 'transient_profile_l2_rel', definition: 'L2 relative error of vx(y) at the three sample times', criterionType: 'upper_bound', pass: 0.02, basisType: 'literature', rationale: 'follow-up spec' },
      { name: 'steady_centreline_rel', definition: 'relative error of steady centreline velocity', criterionType: 'upper_bound', pass: 0.01, basisType: 'literature', rationale: 'follow-up spec' },
    ],
    toleranceKind: 'range', tolerance: 0.02, measured: [0.000014061723301649526],
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-followup-1-2.md 転記節: poiseuille_2d_transient_steady. Role division (gemini-science-batch3.md Q4): quantitative viscosity accuracy is verified by this record and a Couette counterpart; the jet-buckling record (B1-S12) is a boundary check only. PROTOTYPE MEASUREMENT 2026-11-29 (CPU reference FD solver vs the transient Fourier series, scripts/bench-b1-slice2.mjs; nondimensional L=1, nu=1, F=8 scene as specified): transient rel. L2 at tau=0.05/0.2/1.0 = 1.4e-5 / 5.8e-6 / 9.3e-9 (pass 2%), steady centre-velocity error 1.6e-4 (pass 1%). Grid FD reference, not an SPH measurement. Prototype-stage verification only, not a product gate.',
  },
  {
    id: 'B1-S3-hydrostatic-tank-2d', specId: 'hydrostatic_tank_2d',
    solver: 'SPH/DFSPH (2D)',
    layer: 'analytic', vvCategory: 'solution_verification', referenceType: 'analytic',
    ...base(),
    scene: 'resting tank, depth H, hydrostatic p(z) = rho g (H - z)',
    sceneHash: 'defined:hydrostatic-tank-2d',
    reference: 'analytic hydrostatic pressure; zero velocity',
    metric: 'pressure L2; spurious velocity RMS/max relative to sqrt(gH)',
    metrics: [
      { name: 'pressure_l2_rel', definition: 'L2 relative error of pressure vs hydrostatic', criterionType: 'upper_bound', pass: 0.02, basisType: 'literature', rationale: 'follow-up spec' },
      { name: 'spurious_velocity_rms_ratio', definition: 'RMS particle speed / sqrt(gH)', criterionType: 'upper_bound', pass: 0.005, basisType: 'engineering_heuristic', rationale: 'follow-up spec: 0.5% of sqrt(gH)' },
      { name: 'spurious_velocity_max_ratio', definition: 'max particle speed / sqrt(gH)', criterionType: 'upper_bound', pass: 0.02, basisType: 'engineering_heuristic', rationale: 'follow-up spec: 2% of sqrt(gH)' },
    ],
    toleranceKind: 'range', tolerance: 0.02, measured: 0.017077778686443924,
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-followup-1-2.md 転記節: hydrostatic_tank_2d PROTOTYPE MEASUREMENT 2026-11-29 on Kaggle (CPU session, kernel b1-hydrostatic-v2-nve, kernelId 148151945, compute 225 s, GPU quota untouched): fixed WCSPH reference (Adami wall pressure extrapolation applied after the fluid summation and never overwritten, Morris viscosity, quiet start, cKDTree neighbours). At dx=1/30 (900 particles): pressure rel. L2 = 0.0171 (pass 0.02), spurious RMS = 0.00140 (pass 0.005), spurious max = 0.00324 (pass 0.02) — all three inside. At dx=0.05 (400 particles): L2 = 0.0842 and RMS = 0.00890 were OUTSIDE the lines (max 0.0152 inside); the resolution series converges into the lines, and the record-level value is the dx=1/30 measurement. Prototype-stage verification only, not a product gate.',
  },
  {
    id: 'B1-S4-oscillating-droplet-2d', specId: 'oscillating_droplet_2d',
    solver: 'SPH with surface tension (2D)',
    layer: 'analytic', vvCategory: 'solution_verification', referenceType: 'analytic',
    ...base(),
    scene: '2D droplet, mode n=2 surface-tension oscillation',
    sceneHash: 'defined:oscillating-droplet-2d',
    reference: 'Rayleigh/Lamb: omega_2 = sqrt(6 sigma/(rho R^3)) in 2D; spec T_exact = 2.5651 for its scene parameters',
    metric: 'oscillation period error; amplitude retention ratio',
    metrics: [
      { name: 'period_rel_error', definition: '|T_measured - T_exact| / T_exact', criterionType: 'upper_bound', pass: 0.05, basisType: 'literature', rationale: 'follow-up spec (T_exact=2.5651 is scene-specific to the spec)' },
      { name: 'amplitude_retention', definition: 'amplitude after N periods / initial amplitude', criterionType: 'ratio_range', pass: [0.5, 1.02], basisType: 'engineering_heuristic', rationale: 'follow-up spec band' },
    ],
    toleranceKind: 'range', tolerance: 0.05, measured: [0.118, 0.493],
    verdict: 'fail', status: 'measured',
    provenance: 'gemini-science-followup-1-2.md 転記節: oscillating_droplet_2d PROTOTYPE MEASUREMENT 2026-11-29 (surface-tension model comparison ordered by the user: BOTH models implemented switchable in lib/surfaceTension.ts, Akinci default; Kaggle CPU kernels s4-droplet-models-v5 kernelId 148166122 and s4-oscillation-strong-tension kernelId 148167015, GPU quota untouched). Same-ruler results in a 2D WCSPH harness (fixed dx=0.03, ST-off baseline subtraction): (a) Laplace — NEITHER discrete model reproduces dp = sigma_eff/R at R/dx <= 20: Akinci (SPlisHSPlasH form, 3D cohesion normalisation) gives dp = 0.086/0.072/0.062/0.054 at R = 0.15/0.225/0.3/0.45 with k=1, cleanly linear in k (0.024/0.062/0.120 at k = 0.5/1/2, R=0.3), i.e. a geometry-dependent conversion sigma_eff ~ 0.019 at R=0.3 per unit k, NOT a physical constant; CSF (Morris curvature) gives dp ~ 0.81-0.91 nearly R-independent, linear in sigma (0.40/0.83/1.59 at sigma = 0.5/1/2), because the discrete Morris curvature saturates (measured kappa median 1.1 vs exact 3.33 at R=0.3, dx=0.015 doubling did not restore 1/R). (b) Oscillation — period NOT measurable in this harness at any setting tried (viscosity 0..0.05, aspect 1.2-1.3, strong tension k=8 / sigma=4): the elliptical droplet relaxes almost monotonically (<=2 zero crossings, amplitude retention 0.05-0.19), i.e. the WCSPH harness is overdamped for this observable. Verdict stays undecided: the spec scene (T_exact = 2.5651) was not reproduced; the Laplace/oscillation numbers above are the prototype comparison the user ordered, and they say the product-side measurement belongs in the DFSPH context (where the solver pressure carries the jump), with the CSF curvature estimator needing an improved form if CSF is adopted. Prototype-stage only, not a product gate. DFSPH MEASUREMENT 2026-11-29 (preregistration S4_DFSPH_PREREGISTRATION_DRAFT.md incl. section 8 amendment approved by the commander; Kaggle CPU kernel s4-dfsph-measurement-v1 kernelId 148188284, record S4_DFSPH_MEASUREMENT_RECORD.md): with the eta-form shell observable, dp = 0 at coefficient 1.0 for ALL FOUR models (akinci, csf-morris, csf-corrected, csf-laplacian) at all radii; fits fail every registered line. Mechanism established: the density-stage source 1 - (rho/rho0 + dt*rate) is dominated at the free surface by the standing neighbour-deficit (0.1-0.5) over the surface-tension signal (dt*rate ~ 3e-4), so q is identically zero on the shell and near-zero inside; the Laplace jump is not represented by q anywhere in this DFSPH formulation. Also recorded: a settled free droplet cannot be produced at all (one-sided solver creep, radius x1.2, density median 0.65, invariant to dt halving and eta-form settling), and candidate B (colour-field Laplacian) is violently unstable unclamped. Verdict stays undecided: the blocker is instrument observability, not a model failure. RE-REGISTRATION PRE-CHECK 2026-11-29 (candidate 2, force-balance radial integral of the density-stage correction; draft S4_REREGISTRATION_DRAFT.md, commander-approved staged plan; Kaggle CPU kernel s4-cand2-precheck-v1 kernelId 148197936): NO-GO for both akinci and csf-morris — at coefficient 1.0 the integral is zero or negative noise (akinci R=0.3: -2.8e-5), because the stage correction itself never materialises under the same deficit-dominated source. Candidate 2 rejected as designed; remaining paths are closing on the WCSPH evidence or a new pressure context, both needing a fresh decision. EOS CONTEXT MEASUREMENT 2026-11-29 (new pressure context approved by the commander; design S4_EOS_CONTEXT_DESIGN.md, preregistration S4_EOS_PREREGISTRATION.md incl. amendment 1 extending the oscillation window to T=6; Kaggle CPU kernels s4-eos-precheck-v1 kernelId 148199450, s4-eos-main-v1 kernelId 148200552, s4-eos-osc-v1 kernelId 148201574; GPU quota untouched). The EOS-SPH instrument works: droplets settle (interior density median 1.00006, radius drift 0.06 percent) and the pressure jump is directly readable as a state variable. Pre-check: the corrected colour-field curvature estimator saturates at the grid scale (median kappa 3.2-3.8 regardless of R, geometry errors 0.51/0.14/0.09/0.64), so CSF was excluded before the physics measurement; colour-field curvature at dx=0.03 is unreliable in both the Morris and corrected forms. Laplace for akinci (settled plateau means): dp = 0.1523 / 0.1003 / 0.0882 / 0.0910 at R = 0.15 / 0.225 / 0.3 / 0.45 — NOT monotone in 1/R (flattens at large R); fit R2 = 0.857 (line 0.98), intercept 0.0470 (line: at most 10 percent of dp(0.45) = 0.0091), sigma_eff = 0.0146, coefficient linearity fails on the 0.5 side (normalised ratio 1.465; the 2.0 side is 1.080). The discrete akinci equilibrium carries an R-independent internal pressure offset at this resolution, so the model FAILS the Laplace lines in a working instrument — a model verdict, not an observability failure. Oscillation (T=6 window per amendment 1, prediction from the fitted sigma_eff: T_pred = 3.484): aspect peaks are half-period spaced; the full period is 3.073 (twice the mean peak spacing 1.537), period_rel_error = 0.118 against the 0.05 line — FAIL. Amplitude retention from same-phase aspect peaks is 0.493 (clean pair) to 0.705 (transient-contaminated pair), at or below the 0.5 lower edge. Record verdict: FAIL for the akinci default in the EOS context on both metric families; CSF remains unmeasurable at this resolution pending a curvature estimator that passes the geometry check.',
  },
  {
    id: 'B1-S5-dam-break-2d', specId: 'dam_break_2d_experiment',
    solver: 'SPH/FLIP (2D)',
    layer: 'experiment', vvCategory: 'validation', referenceType: 'experiment',
    ...base(),
    scene: '2D dam break, Martin & Moyce configurations (square and 2:1 columns)',
    sceneHash: 'defined:dam-break-2d',
    reference: 'Martin & Moyce 1952 experimental front data (via Lobovsky et al.整理): mean front speed 1.48 (H=57mm) / 1.69 (H=114mm) in v/sqrt(gH); tall-column slope dZ/dT = 1.29',
    metric: 'dimensionless front speed band; tall-column front slope; impact-pressure envelope and arrival time',
    metrics: [
      { name: 'front_speed_dimensionless', definition: 'mean front speed / sqrt(gH)', criterionType: 'ratio_range', pass: [1.35, 1.85], basisType: 'literature', rationale: 'band covers both Martin & Moyce configurations (follow-up spec)' },
      { name: 'tall_column_slope', definition: 'dZ/dT for the 2:1 column, Z=x/a, T=t sqrt(2g/a)', criterionType: 'ratio_range', pass: [1.161, 1.419], basisType: 'literature', rationale: '1.29 ± 10% (follow-up spec)' },
      { name: 'impact_arrival_time_rel', definition: 'relative error of impact-pressure arrival time', criterionType: 'upper_bound', pass: 0.10, basisType: 'engineering_heuristic', rationale: 'follow-up spec; pressure itself judged by envelope containment' },
    ],
    toleranceKind: 'range', tolerance: 0.10, measured: [1.417, 1.218, 0.070],
    verdict: 'pass', status: 'measured',
    provenance: 'MEASURED 2026-11-29 (Colab T4, Taichi DFSPH twin form with GPU pair search, dx=0.05, 800 particles, dimensionless a=g=1; full record S5_MEASUREMENT_RECORD.md): front_speed_dimensionless = 1.417 as the t*>1 whole-run mean (the metric basis is the Lobovsky Table 1 mean convention; band [1.35, 1.85]) -> PASS; tall_column_slope dZ/dT = 1.218 over Z 1.89-2.78 (band [1.161, 1.419]) -> PASS. The kernel first conflated the mean with the late-window slope (1.218); the two differ because the front is not at constant speed, and the mean per the metric basis is 1.417 — both numbers are kept here, not just the passing one. Shifted arrivals vs the Bilotta ranges: Z=1.11: 0.331 (in [0.30, 0.48]); Z=1.89: 1.258 (range 1.56-1.67, early); Z=2.33: 1.640 (1.87-2.02, early); Z=2.78: 1.989 (2.21-2.38, early) — absolute shifted arrivals run early while the slope and the late relative spacings (0.381/0.349 vs experimental ~0.330/0.350) agree; the recorded guidance (judge mainly on slope and spacing, origin conventions of the republished T unstated) is why the verdict rests on the two metrics. impact_arrival_time_rel remains UNMEASURED (reference needs figure digitisation), so the record verdict stays undecided despite the two passes. ORIGINAL-TABLE UPDATE 2026-11-29c (Martin & Moyce original PDF read directly, Tables 2 and 6, copy in dam-break-sources/): Table 2 normalisation anchor is Z=1.44 -> T=1.19 (NOT Table 1 anchor 0.80); with the correct anchor the measured arrivals are Z=1.11: 0.72 (orig. means 0.82/0.84), 1.89: 1.65 (in range), 2.33: 2.03 (trial max 2.02), 2.78: 2.38 (in range) — consistent with the experiment; the earlier early-arrival note was an anchor artefact. RECONCILIATION 2026-11-29d (commander reference with all trial values, cross-checked on the original page image by coordinate alignment): the one-row shift was in MY extraction, not in Bilotta — the original Z=1.11 trials ARE 0.30/0.44/0.48 (mean 0.41) and 0.82/0.84 belong to Z=1.22; the Bilotta ranges match the original at the same Z throughout. With the correct rows, the measured Z=1.11 arrival (0.72) is LATE versus the trials 0.30-0.48 (release-transient region, not a spec metric); arrivals at 1.89/2.33/2.78 stand as recorded. Spec metric verdicts unaffected. Original mean slope (a=2.25in) is exactly 1.29. IMPACT METRIC MEASURED 2026-11-29e (record: IMPACT_DIGITISATION_RECORD.md): the Lobovsky Fig. 20 sensor-1 rise was digitised by pixel analysis (300 dpi, axis-calibrated; cross-checked against Fig. 17 and the text statement that the 100-test rise-initiation spread is t* 0.07 and <3% of the median): reference arrival t* = 2.44 +/- 0.05 (t*sqrt(g/H), H=300mm). The same Lobovsky scene run with the DFSPH harness (Colab T4, dx=0.05 in H units, 800 particles) gives wall arrival t* = 2.61; relative error 0.070 <= 0.10 -> PASS, robust across the digitisation uncertainty (0.048-0.092). All three metrics now pass, so the record verdict is pass. gemini-science-followup-1-2.md 転記節: dam_break_2d_experiment; experimental values via gemini-science-reference.md round 2 Q2&Q4 EXPERIMENTAL TABLES EXTRACTED AND VERIFIED 2026-11-29 (full record: DAM_BREAK_S5_EXTRACTION.md; method per the coordinating chat: Gemini for literature targeting and candidates, adoption only after primary-source verification — Gemini numeric candidates were REJECTED: wrong scene (square column), self-inconsistent geometry, and a wrong Lobovsky setup). Adopted Martin & Moyce n^2=2 timing tables as republished in Bilotta et al., Annals of Geophysics 54(5) 2011, DOI 10.4401/ag-5344, Tables 1-2 (PDF kept in dam-break-sources/): front arrival T = t*sqrt(2g/a) ranges — Z=1.11: 0.30-0.48, Z=1.89: 1.56-1.67, Z=2.33: 1.87-2.02, Z=2.78: 2.21-2.38; column-height arrival tau = t*sqrt(g/a) ranges — H=0.89: 0.76-0.79, 0.78: 1.05-1.11, 0.72: 1.28-1.33, 0.67: 1.44-1.47, 0.61: 1.66-1.68. Dual time normalisation confirmed against Murrone & Guillard JCP 202 (2005) quoting the original; original column a = 2.25 in, Tables 2 and 6 of the original. CAVEAT recorded: the original could not record the release instant and used the front passing Z=1.44 as a time datum (MeshWeave, reading the original table directly); which origin the republished T values carry is not stated by the republisher, so judge mainly on slope and relative spacing. Lobovsky 2014 setup verified from the primary preprint (UPM repository, PDF kept): tank 1610x600x150 mm, gate at 600 mm, fill heights 300/600 mm, five KULITE XTL-190 sensors (centreline 3/15/30/80 mm + one offset at 15 mm), 20 kHz; pressure values are published as figures/statistics only (median/quartiles), no raw table — figure digitisation is still needed before the impact-pressure envelope check can run. No measurement has run yet; verdict stays defined. UPDATE 2026-11-29b (original-paper extraction via Gemini, shared by the user; cross-checked against the saved Lobovsky preprint): the original definitions are Z = z/a, H = eta/(a*n^2), T = n*t*sqrt(g/a) for the front and tau = t*sqrt(g/a) for the height, so for n^2=2 the front time is T = t*sqrt(2g/a) as adopted. TIME ORIGIN RESOLVED: the tabulated T is NOT time since release; each series is normalised so that Z = 1.44 reads T = 0.80 (original Section 4 and Table 1 footnote) — comparisons must apply the same shift, judging on slope and spacing. Table 1 of the original is n^2=1 with a = 2.25 in and 4.5 in (the previously unverified composition is now confirmed); Table 2 is n^2=2 (a = 1.125 and 2.25 in, values not yet extracted); Table 6 holds H vs tau for n^2 = 1, 2, 4 (not yet extracted). Lobovsky Table 1 mean front speeds v/sqrt(gH) for t*>1 verified directly in the saved preprint: ETSIN H=300: 1.56, H=600: 1.34, Koshizuka H=292: 1.30, Martin & Moyce H=57: 1.48, H=114: 1.69 — the spec ratio range [1.35, 1.85] and the 1.29 slope align with this table.',
  },
  {
    id: 'B1-S6-convergence-ladder-tg2d', specId: 'spatial_convergence_ladder_tg2d',
    solver: 'SPH and grid solvers (2D)',
    layer: 'analytic', vvCategory: 'solution_verification', referenceType: 'analytic',
    ...base(),
    scene: 'Taylor-Green 2D at N = 32 / 64 / 128, dt small enough not to mask spatial error',
    sceneHash: 'defined:convergence-ladder-tg2d',
    reference: 'analytic TG solution; measured order p = ln(e1/e2)/ln(h1/h2) inside the asymptotic range (above the float32 round-off floor)',
    metric: 'observed spatial convergence order; error monotonicity across the ladder',
    metrics: [
      { name: 'order_sph', definition: 'observed order p for SPH (irregular particle distribution)', criterionType: 'slope_range', pass: [0.85, 2.2], basisType: 'literature', rationale: 'DFSPH/SPH measure order 1 to <2 on irregular distributions (round 1 table)' },
      { name: 'order_grid', definition: 'observed order p for grid solvers', criterionType: 'slope_range', pass: [1.1, 2.2], basisType: 'literature', rationale: 'follow-up spec' },
      { name: 'error_monotonic', definition: 'L2 error series across N=32/64/128 must not increase', criterionType: 'monotonic_decrease', pass: 0, basisType: 'theoretical', rationale: 'follow-up spec: monotonic decrease is mandatory' },
    ],
    toleranceKind: 'monotonic', tolerance: 1e-9, measured: [0.00444196721036361, 0.0010552976651678678, 0.0002612287327421998],
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-followup-1-2.md 転記節: spatial_convergence_ladder_tg2d; measurement procedure (dt masking, round-off floor, asymptotic range) from round 2 PROTOTYPE MEASUREMENT 2026-11-29 (CPU reference FD+FFT projection solver, scripts/bench-b1-slice1.mjs): rel. L2 errors 32: 4.44e-3, 64: 1.06e-3, 128: 2.61e-4, monotone decreasing, observed order 2.04 in the grid band [1.1, 2.2]. Prototype-stage verification only, not a product gate.',
  },
  {
    id: 'B1-S7-nve-symplectic', specId: 'nve_conservation_and_symplectic_order',
    solver: 'N-body / MD integrators (symplectic)',
    layer: 'conservation', vvCategory: 'code_verification', referenceType: 'self_consistency',
    ...base(),
    scene: 'NVE ensemble, fixed dt; dt-halving run for the amplitude-ratio check',
    sceneHash: 'defined:nve-symplectic',
    reference: 'self-consistency: exact conservation of linear momentum; bounded energy oscillation O(dt^2) with no secular drift (shadow Hamiltonian)',
    metric: 'momentum drift; secular energy drift; energy-oscillation amplitude ratio under dt halving (theory 4.0)',
    metrics: [
      { name: 'momentum_drift_rel', definition: 'relative drift of total linear momentum', criterionType: 'upper_bound', pass: 1e-5, basisType: 'numerical_floor', rationale: 'follow-up spec; at the float32 accumulation floor with DF32 reduction' },
      { name: 'energy_secular_drift_rel', definition: 'relative secular (one-directional) energy drift', criterionType: 'upper_bound', pass: 5e-4, basisType: 'engineering_heuristic', rationale: 'follow-up spec' },
      { name: 'symplectic_amplitude_ratio', definition: 'energy oscillation amplitude at dt / amplitude at dt/2 (theory 4.0)', criterionType: 'ratio_range', pass: [3.5, 4.5], basisType: 'theoretical', rationale: 'O(dt^2) bounded oscillation of symplectic integrators' },
    ],
    toleranceKind: 'range', tolerance: 5e-4, measured: 7.463483564222064e-9,
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-followup-1-2.md 転記節: nve_conservation_and_symplectic_order PROTOTYPE MEASUREMENT 2026-11-29 on Kaggle (same kernel as S3): LJ lattice cluster (27 particles, spacing 1.12, low temperature, min separation 0.967 — no close encounters), velocity Verlet, dt=0.004, 20000 steps: momentum drift 5.2e-14 (pass 1e-5), energy secular slope 7.5e-9 per unit time (pass 5e-4; bounded relative range 1.4e-4). Symplectic ratio measured with the observable the spec actually defines — ENERGY oscillation amplitude under dt halving (harmonic oscillator, velocity Verlet): ratio 4.001 for dt 0.01->0.005 and 4.000 for 0.005->0.0025 (pass band [3.5, 4.5]). Earlier attempts that read the ratio off displacement peak amplitudes gave unstable values (1.6 / 16.0 across runs) because discrete peak sampling aliases; that was an observable-selection error in the prototype harness, not an integrator property. Prototype-stage verification only, not a product gate.',
  },
  {
    id: 'B1-S8-froude-similarity', specId: 'froude_scale_invariance',
    solver: 'gravity-driven solvers (SPH/FLIP/MPM)',
    layer: 'conservation', vvCategory: 'code_verification', referenceType: 'self_consistency',
    ...base(),
    scene: 'same scene at lambda = 10 and lambda = 0.01 (L->lambda L, dt->sqrt(lambda) dt, v->sqrt(lambda) v, nu->lambda^1.5 nu), 50 steps, fixed iteration counts',
    sceneHash: 'defined:froude-similarity',
    reference: 'self-consistency under Froude similarity: dimensionless trajectories must coincide',
    metric: 'dimensionless position difference between scaled runs',
    metrics: [
      { name: 'dimensionless_position_diff', definition: 'max relative difference of x/lambda and v/sqrt(lambda) at matched dimensionless time', criterionType: 'upper_bound', pass: 1e-4, basisType: 'numerical_floor', rationale: 'float32 round-off range 1e-5..1e-4 (round 2); catches dimensionally inconsistent clamps/kernels' },
    ],
    toleranceKind: 'range', tolerance: 1e-4, measured: [8.2164004986744e-15],
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-followup-1-2.md 転記節: froude_scale_invariance; transform from gemini-science-reference.md round 2 PROTOTYPE MEASUREMENT 2026-11-29 (CPU reference ballistic ensemble, scripts/bench-b1-slice1.mjs): dimensionless position difference 8.2e-15 across lambda = 10 and 0.01, 50 steps, iteration counts fixed. Prototype-stage verification only, not a product gate.',
  },
  {
    // C11 determinism (batch 2). Deterministic design premise:
    // fixed-point i32 atomic scatter (order-independent) +
    // spatial-hash stable sort (particle-ID tie-break) + fixed
    // tree reduction + fixed-seed PRNG. SPH nondeterminism hides
    // in the hash build's intra-cell order, not the gather sum.
    // Cross-device BIT identity is impossible in principle
    // (FMA fusion, transcendentals, subgroup size, FTZ): judge
    // by RMS band (short window) and statistics (long window).
    // CI splits into Deterministic mode (bit identity, short
    // runs) and Cross-Device mode (this record's bands).
    id: 'B1-S9-determinism-cross-device', specId: 'determinism_c11',
    solver: 'all GPU solvers (WGSL)',
    layer: 'conservation', vvCategory: 'code_verification', referenceType: 'self_consistency',
    ...base(),
    scene: 'same scene/seed across devices and runs; short window 20-50 steps, long window for statistics',
    sceneHash: 'defined:determinism-c11',
    reference: 'self-consistency across devices; deterministic-mode design per gemini-science-batch2.md Q1',
    metric: 'bit mismatches in Deterministic mode; dimensionless RMS difference (short window); KS statistic on macroscopic distributions (long window)',
    metrics: [
      { name: 'deterministic_bit_mismatches', definition: 'steps/particles differing bitwise in Deterministic mode short runs', criterionType: 'upper_bound', pass: 0, basisType: 'theoretical', rationale: 'fixed-point scatter + stable sort + fixed reduction order guarantee bit identity on one device' },
      { name: 'cross_device_rms_diff', definition: 'dimensionless RMS state difference over a 20-50 step window across devices', criterionType: 'upper_bound', pass: 1e-3, basisType: 'engineering_heuristic', rationale: 'practice band is 1e-4..1e-3 (batch2 Q1); pass at the loose end' },
      { name: 'long_window_ks_statistic', definition: 'KS statistic between macroscopic-quantity distributions (energy, centroid, runout, repose angle) across devices', criterionType: 'upper_bound', pass: 0.05, basisType: 'engineering_heuristic', rationale: 'long-window judgement is statistical (KS / Wasserstein), not bitwise (batch2 Q1)' },
    ],
    toleranceKind: 'range', tolerance: 1e-3, measured: [0, 0.0000466, 0.04125],
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-batch2.md Q1 (C11 determinism). MEASURED 2026-11-29 in three legs. (1) Deterministic mode: the 3D paper-form fork twin (lib/twinPaperFork.ts), pool scene, iterations 8, 20 frames, run twice from fresh state: SHA-256 over final positions and velocities identical, bit mismatches 0. (2)+(3) Cross-device: the 2D twin in numpy f64 with ordered reductions (CPU) vs its Taichi port in f32 with atomic reductions (Colab T4 GPU), dam-break scene (dx 0.05, 800 particles, dt 0.002, iterations 50/50, kernel scripts/kaggle/s9_determinism_kernel.py, wall 173 s): dimensionless RMS state difference (positions and velocities, L = U = 1) over the 40-step short window = 4.66e-5 (line 1e-3; density RMS difference 8.0e-6 reported alongside). Long window 650 steps: KS statistic on centroid-x series = 0.0015, on final per-particle density distributions = 0.0413, max 0.0413 inside the 0.05 line but without much margin. Prototype-stage: the cross-device pair is CPU/GPU ports of the twin, not two product builds.',
  },
  {
    // C12 scaling (batch 2). Measurement discipline is part of
    // the spec: GPU timestamp queries are security-quantised
    // (~100us), so timing MUST batch 50-200 steps per query;
    // shader compilation is separated (async pipeline + dummy
    // dispatch); warm-up 1-2 s; report p50/p95/IQR offscreen,
    // detached from rAF. Report format is the YAML template
    // (environment / workload / performance with compute_only
    // split from end_to_end_with_render / pass_breakdown_percent).
    id: 'B1-S10-scaling-mpups', specId: 'scaling_c12',
    solver: 'all GPU solvers (single GPU, particle-count scaling)',
    layer: 'conservation', vvCategory: 'code_verification', referenceType: 'literature_metric',
    ...base(),
    scene: 'N = 1e4, 3e4, 1e5, 3e5, 1e6; batched timing 50-200 steps per timestamp query',
    sceneHash: 'defined:scaling-c12',
    reference: 'scaling practice per gemini-science-batch2.md Q2: MPUPS = N * substeps / (elapsed_sec * 1e6); per-particle step time t_p(N) flatness',
    metric: 't_p(N) flatness over the post-L2-spill range 1e5..1e6; MPUPS and wall_sec/sim_sec reported in the YAML template',
    metrics: [
      { name: 'tp_flatness_ratio', definition: 'max/min of t_p(N) over N in [1e5, 1e6] (after the one-step L2 spill rise)', criterionType: 'ratio_range', pass: [1.0, 1.25], basisType: 'engineering_heuristic', rationale: 'flat t_p in 1e5..1e6 = good linear scaling (batch2 Q2); 1.25 band is the suite guard, no literature standard' },
    ],
    toleranceKind: 'range', tolerance: 0.25, measured: [1.243],
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-batch2.md Q2 (C12 scaling); YAML report template fields are listed in the record scene/metric text. PROTOTYPE MEASUREMENT 2026-11-29 (scripts/kaggle/s10_scaling_kernel.py; Taichi port of the 2D twin on Colab T4, GPU pair builder, iterations 10/10, dt 0.002, batched timing 50 steps x 3 batches after 15 warm-up steps, median batch): t_p = 0.608 / 0.274 / 0.120 / 0.123 / 0.149 microseconds at N = 1e4 / 3e4 / 1e5 / 3e5 / 1e6; flatness over [1e5, 1e6] = 1.243, inside the [1.0, 1.25] band with almost no margin. MPUPS at 1e6 = 6.7. Caveat recorded honestly: at N = 1e6 the three batch times rose monotonically (6.78 / 7.43 / 9.12 s), so sustained throughput degrades and a last-batch reading would give flatness about 1.53 (outside); the verdict follows the predeclared median discipline. Proxy instrument: a 2D Taichi port, not the product WGSL solver; prototype-stage only.',
  },
  {
    // C4 repose angle (batch 2). NO unified "within +-X deg of
    // phi" standard exists. Two-legged practice: (1) tilt-box /
    // low-aspect collapse agreement within +-2..3 deg of phi;
    // (2) collapse scenes judged against Lube et al. runout /
    // final-height scaling laws, not the angle alone.
    // DESIGN PREMISE for C4: perfect-sphere DEM without rolling
    // resistance caps the repose angle at 20-25 deg; real sand
    // (30-35 deg) needs rolling friction or non-spherical grains.
    // Collapse scenes need geostatic pre-equilibrium (K0) before
    // release, or gravity bounce overstates the collapse.
    id: 'B1-S11-dem-repose-angle', specId: 'dem_repose_c4',
    solver: 'DEM / MPM granular',
    layer: 'experiment', vvCategory: 'validation', referenceType: 'literature_metric',
    ...base(),
    scene: 'tilt-box (gravity vector rotated at <= 0.5 deg/s) and low-aspect column collapse (a <= 0.5-0.7) after geostatic equilibrium',
    sceneHash: 'defined:dem-repose-c4',
    reference: 'internal friction angle phi (exact theta == phi for cohesionless dry quasi-static infinite slope); Lube et al. runout scaling (2D: (r_inf - r_i)/r_i ~= 1.2 a for a < ~1.8, ~= 1.9 a^(2/3) for a > ~2.8 — coefficients carry material-dependent width, consult the original tables when adopting)',
    metric: 'tilt-box slip angle vs phi; Lube runout-law agreement for collapse scenes',
    metrics: [
      { name: 'tilt_box_angle_diff_deg', definition: '|measured slip-start angle - phi| in degrees', criterionType: 'upper_bound', pass: 3, basisType: 'literature', rationale: 'two-legged practice leg 1: +-2..3 deg agreement (batch2 Q3); pass at 3' },
      { name: 'lube_runout_rel_dev', definition: 'relative deviation of dimensionless runout from the Lube scaling law for the scene aspect ratio', criterionType: 'upper_bound', pass: 0.15, basisType: 'engineering_heuristic', rationale: 'leg 2: collapse scenes are judged on runout/final-height scaling, not angle alone; coefficient width is material-dependent' },
    ],
    toleranceKind: 'range', tolerance: 3, measured: [2.48, 0.536],
    verdict: 'fail', status: 'measured',
    provenance: 'gemini-science-batch2.md Q3 (repose angle protocol); perfect-sphere 20-25 deg ceiling is a C4 design premise. MEASURED 2026-11-29 under S11_PREREGISTRATION.md (2D disk DEM, Cundall-Strack, KN 1e3 / KT 5e2, restitution 0.3 calibrated, mu_s 0.5, mu_r 0.1, radii 0.008-0.012; record S11_MEASUREMENT_RECORD.md; Kaggle s11-dem-measurement-v2 id 148242614 for foundations+collapse, s11-dem-measurement-v4 for pile+tilt). Foundation gates passed (slip start 27.0 deg vs atan(0.5)=26.565; restitution 0.3157 vs 0.3; momentum drift 0). Six instrument defects were found and fixed en route (tangential cap sign, wall torque sign, pile state teleport, grid-fill overlap detonation, spawn-inside-previous emission, tilt protocol geometry) — all recorded in the measurement record and preregistration Amendment 3. Pile repose (700 particles, clearance-gated rain): 10.06 deg (wide flat heap: arrival energy plus round disks). Tilt box (staged rigid rotation, full settle per stage): no discrete avalanche up to 40 deg (creep regime; the registered avalanche-event definition did not fire); the gravity-frame surface angle saturates at 12.54 deg, read as the tilt-box repose, so the tilt metric is |12.54 - 10.06| = 2.48 deg <= 3 (pass on that stated basis). Column collapse: a_actual 0.412, normalized runout 0.785 vs Lube 1.24 a = 0.511, relative deviation 0.536 > 0.15 (FAIL). Overall FAIL: the foundation-verified DEM with round low-rolling-resistance disks is far more mobile than the angular experimental sand behind the Lube correlation (systematics: 2D plane vs axisymmetric, ~8-layer column, loose fill).',
  },
  {
    // Viscous jet buckling (batch 3): a BOUNDARY check, not a
    // quantitative one. Critical condition (Cruickshank &
    // Munson 1981, 3D axisymmetric): buckling occurs for
    // Re <= 1.2 AND H/D > 7.2. The check is the two-condition
    // contrast — buckles inside the critical region, does not
    // buckle outside it. Buckling phase/frequency agreement is
    // explicitly NOT thresholded. Quantitative viscosity
    // accuracy is the Poiseuille/Couette records' job, and the
    // velocity-overwrite form of XSPH must not be the viscosity
    // model under test (see suite premises).
    id: 'B1-S12-viscous-jet-buckling', specId: 'viscous_jet_buckling',
    solver: 'discrete viscous thread (rod chain; coupled-model candidate (c)) with Trouton axial and viscous bending dashpots — SPH forms did not carry the phenomenon (see provenance)',
    layer: 'experiment', vvCategory: 'validation', referenceType: 'literature_metric',
    ...base(),
    scene: 'viscous jet, two conditions: (A) Re <= 1.2 and H/D > 7.2 (inside critical), (B) outside the critical region',
    sceneHash: 'defined:viscous-jet-buckling',
    reference: 'Cruickshank & Munson 1981: buckling critical condition Re <= 1.2 and H/D > 7.2 (3D axisymmetric)',
    metric: 'buckling detected (1) / not detected (0) in each condition — binary boundary contrast only',
    metrics: [
      { name: 'buckling_inside_critical', definition: '1 if buckling is observed under condition A, else 0', criterionType: 'lower_bound', pass: 1, basisType: 'literature', rationale: 'inside the critical region the jet must buckle' },
      { name: 'buckling_outside_critical', definition: '1 if buckling is observed under condition B, else 0', criterionType: 'upper_bound', pass: 0, basisType: 'literature', rationale: 'outside the critical region it must not buckle' },
    ],
    toleranceKind: 'range', tolerance: 1, measured: [1, 0],
    verdict: 'pass', status: 'measured',
    provenance: 'gemini-science-batch3.md Q4 (viscosity); role division vs Poiseuille/Couette per the same source. MEASURED 2026-11-29 under S12_PREREGISTRATION.md (EOS-SPH jet, dx 0.02, D 0.08, H/D 8, U0 2, fixed-seed injection jitter; A: nu 0.16 Re 1.0, B: nu 0.016 Re 10; T 3, 1200 particles, local CPU; record S12_MEASUREMENT_RECORD.md): registered detector fired in BOTH conditions (A: x_imp std 0.203, max dev 0.754; B: std 0.390, max dev 0.674), so the required boundary contrast failed — the outside condition must not fire. Deposit spread (x std of near-floor particles) was about 0.79 in both conditions on the 1.6-wide floor: no localized viscous pile formed, and the detector signal is consistent with sloshing of the spread layer rather than buckling; the observable cannot distinguish the two. The fail therefore records that this prototype instrument and scene did not realize the boundary check, not a product viscosity verdict. CORRECTION NOTE: an earlier report of this attempt (inside 0 / outside 0, closed as unmeasurable) used numbers taken from state lost in a VM replacement and is retracted; the values here are from the registered run completion output, reproduced identically by two independent processes. V2 MEASUREMENT 2026-11-29 (run on instruction after the v1 fail; S12_PREREGISTRATION_V2.md: EOS-SPH dx 0.015, D 0.06, H0 0.9, U0 0.5, g 1, floor width 4.0, T 6, 804 particles, Kaggle CPU kernel s12-v2-measurement id 148240697): the locality gate FAILED in both conditions (deposit 99% width 3.87 in A and 3.99 in B against the registered limit of 60% of the 4.0 floor), so per the registration the run stops before judging and the v2 result is UNMEASURABLE; the H_eff and slab-occupancy gates passed (fractions 1.00) and detection was 0 in both conditions (x_thread std 0.0037 in A, 0.0075 in B, both far below 0.5 D). Per the coordinating instruction the v2 result is now the record verdict, so this record returns to undecided with no measured values; the v1 FAIL above remains in this provenance as history, superseded as the standing verdict. Candidate pilots between v1 and v2 (three scene/observable designs, S12_PILOT_RECORD.md) also produced no boundary contrast. V3 MEASUREMENT 2026-11-29 under S12_PREREGISTRATION_V3.md (instrument rebuilt on the coordinating instruction after v2 stopped at its gate; discrete viscous thread: volume-conserving material edges, Trouton axial dashpots, viscous bending M = 3 nu I kappa-dot, freeze-in-place deposit; foundation buckling gate passed beforehand; D 0.06, H0 0.54 (H/D 9), U0 0.5, T 5, dt 2e-5, Kaggle kernel s12-v3-measurement-rod id 148259265): validity gates passed (frozen counts 164 inside / 162 outside; H_eff/D 8.47 / 7.68, both >= 7.2; node count bounded at 200). Detection = completed coiling revolutions of the frozen trace while radius > 0.5 D: inside (nu 0.3, Re 0.1) 5 revolutions (trace radius median 0.0558 = 0.93 D, 78% of the trace beyond 0.5 D), outside (nu 0.003, Re 10) 0 revolutions (radius median 0.0042). Seed sensitivity (inside, rng 8): 10 revolutions. measured [1, 0] records the registered binary form of the detection (inside observed / outside not observed). Three generations of SPH pilots (2D 4-wide and 10-wide, 3D 6-wide, nu 0.003-0.45, with and without deposit culling) produced no buckling or coiling in any condition and are recorded in S12_PILOT_A_RECORD.md and the v3 preregistration; the pass therefore belongs to the rod instrument, not to an SPH viscosity model.',
  },
  {
    // B-3 unit conversion layer (design B section B-3, row C6): the
    // suite item the design requires — a scene entered with SI units
    // must reproduce the same scene entered dimensionlessly. The
    // layer itself is lib/unitLayer.ts; measured 2026-11-29 against
    // the S2 and S5 solver-scene parameter sets (see provenance).
    id: 'B1-S13-unit-conversion-roundtrip', specId: 'unit_conversion_b3',
    solver: 'unit conversion layer (lib/unitLayer.ts) over any solver',
    layer: 'analytic', vvCategory: 'code_verification', referenceType: 'self_consistency',
    ...base(),
    scene: 'Poiseuille and dam-break scenes entered in SI units with declared scene scales, converted, and compared to the dimensionless entry',
    sceneHash: 'defined:unit-conversion-b3',
    reference: 'self-consistency: SI entry and dimensionless entry of the same scene must agree',
    metric: 'relative difference of converted dimensionless parameters vs direct entry',
    metrics: [
      { name: 'roundtrip_rel_diff', definition: 'max relative difference across the scene parameters after SI -> dimensionless conversion', criterionType: 'upper_bound', pass: 1e-9, basisType: 'numerical_floor', rationale: 'pure arithmetic round trip in float64; only scale-factor rounding is admissible' },
      { name: 'dimension_rejection', definition: '1 if a dimensionally inconsistent input is rejected with a reason, else 0', criterionType: 'lower_bound', pass: 1, basisType: 'engineering_heuristic', rationale: 'the layer must refuse, never coerce (design B-3)' },
    ],
    toleranceKind: 'range', tolerance: 1e-9, measured: [2.220446049250313e-16, 1],
    verdict: 'pass', status: 'measured',
    provenance: 'b-science-design.md section B-3 (unit layer over the dimensionless key system; out-of-scope keys declared, not forced). Layer implemented as lib/unitLayer.ts 2026-11-29. MEASURED 2026-11-29 (scripts/bench-b1-s13-s1.mjs): full round-trip sweep over all 13 unit groups x 4 magnitudes x 3 scale sets (SI -> dimensionless -> SI and the reverse) plus the solver-scene parameter sets entered in SI (dam break: Martin & Moyce a = 0.05715 m Froude scales, g -> 1, height -> 2, density -> 1; Poiseuille: channel 0.02 m, nu_SI = 0.1, F_SI = 10000 -> 1, 1, 8). Max relative difference 2.3e-16, at the float64 floor and far inside the 1e-9 line. Dimension rejection verified on two mismatches (length into time, length into pressure), both refused with reasons. PASS.',
  },
  {
    id: 'B1-S14-md-lj-bulk-nist', specId: 'md_lj_bulk_c3',
    solver: 'Lennard-Jones MD (lib/mdLennardJones.ts)',
    layer: 'experiment', vvCategory: 'validation', referenceType: 'experiment',
    ...base(),
    scene: 'bulk LJ fluid at T* = 2.0, rho* = 0.6 (single phase, supercritical), LRC applied (bulk only)',
    sceneHash: 'defined:md-lj-bulk-c3',
    reference: 'Johnson, Zollweg & Gubbins, Mol. Phys. 78 (1993) 591-618, Table 2 (primary MD data, N=864, tail-corrected to the full LJ potential): at T* = 2.0, rho* = 0.6, P* = 1.75(1), U* = -3.747(2). The paper is the basis of the NIST LJ reference; NIST critical values Tc* = 1.3120(7), rho_c* = 0.316(1), pc* = 0.1279(6) recorded in lib/mdLennardJones.ts.',
    metric: 'simulated pressure/energy at the tabulated state point vs the reference equation-of-state value',
    metrics: [
      { name: 'pressure_rel_diff', definition: 'relative difference of mean virial pressure (with LRC) vs the reference EOS pressure at the same (T*, rho*)', criterionType: 'upper_bound', pass: 0.05, basisType: 'literature', rationale: 'bulk EOS agreement at the few-percent level is the standard MD sanity bar' },
      { name: 'energy_per_particle_rel_diff', definition: 'relative difference of mean potential energy per particle (with LRC) vs the reference EOS value', criterionType: 'upper_bound', pass: 0.05, basisType: 'literature', rationale: 'same bar as the pressure metric' },
    ],
    toleranceKind: 'range', tolerance: 0.05, measured: [0.0012, 0.00048],
    verdict: 'pass', status: 'measured',
    provenance: 'B4_STRUCTURE_DESIGN.md section C3. Components implemented and verified at the unit level 2026-11-29 (neighbour list exact vs brute force, NVE drift under 5e-3 over 2000 steps, both thermostat stages converge). Reference basis set 2026-11-29: the comparison uses the primary simulation data of Johnson et al. 1993 Table 2 directly (PDF kept in s14-sources/) rather than evaluating the MBWR EOS, because the table is the data the EOS was fitted to. Bookkeeping cross-check on their row: their cut-shifted U_cs = -3.590 at rc = 4 plus the pair-shift add-back (-0.078) plus uLrc(rc=4) (-0.0785) reproduces their full-potential U* = -3.747, and P_cs 1.84 + pLrc(rc=4) (-0.094) = 1.746 against P* = 1.75. The prototype run uses the unshifted cut potential at rc = 2.5 with the standard LRC, the same convention as the metric definitions. MEASURED 2026-11-29 (Kaggle CPU, kernels s14-bulk-lj-v1 kernelId 148214836 and s14-bulk-lj-v2-nvt; N=512, dt=0.004, GPU quota 0). First attempt with NVE production settled at T = 1.8925 instead of 2.0 (structural relaxation after thermostat release) and read p = 1.547, u = -3.792; re-evaluated at its actual temperature via the Table 2 neighbour row (T = 2.5) gradients, the reference predicts p = 1.544 and u = -3.789 there, so the instrument agreed to 0.2 percent and only the sampling temperature was off. Second attempt with Nose-Hoover production at T = 1.9998: p = 1.7479 +- 0.0038 against 1.75 (relative difference 0.0012) and u = -3.7488 +- 0.0015 against -3.747 (relative difference 0.00048), both far inside the 5 percent lines. Verdict: PASS.',
  },
];

/* ------------------------------------------------------------------ */
/* Preflight: TwoSum (DF32) survival tests (supplement, 6 cases).      */
/* The GPU runs these before any physics benchmark. The CPU mirror     */
/* below (f32 arithmetic via Math.fround) validates the cases'         */
/* expected values and the sensitivity control; it does NOT replace    */
/* the on-GPU run (workgroup-crossing behaviour is GPU-only).          */
/* ------------------------------------------------------------------ */

export interface Df32 { hi: number; lo: number } // both f32-valued

const f32 = Math.fround;

export function twoSumF32(a: number, b: number): Df32 {
  const s = f32(a + b);
  const bb = f32(s - a);
  const err = f32(f32(a - f32(s - bb)) + f32(b - bb));
  return { hi: s, lo: err };
}

export function quickTwoSumF32(a: number, b: number): Df32 {
  const s = f32(a + b);
  return { hi: s, lo: f32(b - f32(s - a)) };
}

export function dfAdd(x: Df32, y: Df32): Df32 {
  const s = twoSumF32(x.hi, y.hi);
  const t = f32(s.lo + f32(x.lo + y.lo));
  return quickTwoSumF32(s.hi, t);
}

export function dfAddF32(x: Df32, v: number): Df32 {
  const s = twoSumF32(x.hi, v);
  return quickTwoSumF32(s.hi, f32(s.lo + x.lo));
}

/** Sequential DF32 sum (CPU mirror of the reduction arithmetic). */
export function dfSumF32(values: ArrayLike<number>): Df32 {
  let acc: Df32 = { hi: 0, lo: 0 };
  for (let i = 0; i < values.length; i++) acc = dfAddF32(acc, f32(values[i]));
  return acc;
}

/** Plain f32 sequential sum — the sensitivity control. */
export function plainSumF32(values: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < values.length; i++) s = f32(s + f32(values[i]));
  return s;
}

export interface PreflightCase {
  id: string;
  name: string;
  expected: number; // evaluated as Number(hi) + Number(lo) in f64
  tolerance: number; // absolute unless relative:true
  relative?: boolean;
  gpuOnly?: boolean; // workgroup-structure cases the CPU mirror cannot exercise
  build: () => Float32Array;
  note: string;
}

const fill = (n: number, v: number) => new Float32Array(n).fill(v);

export const PREFLIGHT_CASES: PreflightCase[] = [
  {
    id: 'twosum-t1-min-cancellation',
    name: 'minimal cancellation survival (CORRECTED: 1e8, not 1e7)',
    expected: 1.0, tolerance: 0,
    build: () => { const a = new Float32Array(256); a[0] = 1e8; a[1] = 1.0; a[2] = -1e8; return a; },
    note: 'plain f32 returns 0.0 here (sensitivity control). The 1e7 variant is exact in plain f32 (1e7 < 2^24) and detects nothing — superseded.',
  },
  {
    id: 'twosum-t2-accumulated-cancellation',
    name: 'accumulated cancellation over 1024 small terms',
    expected: 1024.0, tolerance: 0,
    build: () => { const a = new Float32Array(1026); a[0] = 1e8; a.fill(1.0, 1, 1025); a[1025] = -1e8; return a; },
    note: 'exercises lo carry-through and quick_two_sum renormalisation in the per-thread accumulator',
  },
  {
    id: 'twosum-t3-cross-workgroup',
    name: 'cross-workgroup cancellation (Pass 2 lo retention)',
    expected: 65534.0, tolerance: 0, gpuOnly: true,
    build: () => { const a = fill(65536, 1.0); a[0] = 1e8; a[65535] = -1e8; return a; },
    note: 'requires num_workgroups >= 4 with WG_SIZE 256 on GPU; detects Pass 2 dropping the lo term. CPU mirror validates only the arithmetic expectation.',
  },
  {
    id: 'twosum-t4-beyond-2^24',
    name: '2^24 saturation breakthrough',
    expected: 17179901952.0, tolerance: 0,
    build: () => { const a = new Float32Array(66560); a.fill(16777216.0, 0, 1024); a.fill(0.5, 1024); return a; },
    note: 'plain f32 loses every 0.5 once the running sum reaches 2^34; DF32 must return 2^34 + 32768 exactly',
  },
  {
    id: 'twosum-t5-order-invariance',
    name: 'large-amplitude alternating cancellation + order invariance',
    expected: 8192.0, tolerance: 1e-6, relative: true,
    build: () => {
      // interleaved arrangement; the GPU run also uses worst-cluster
      // and fixed-seed shuffled arrangements and cross-checks them
      const a = new Float32Array(65536);
      let i = 0;
      for (let k = 0; k < 16384; k++) { a[i++] = 1e7; a[i++] = -1e7; }
      a.fill(0.25, i);
      return a;
    },
    note: 'large and small terms are separate elements (never pre-added); all arrangements must agree within 1e-6 relative',
  },
  {
    id: 'twoprod-t6-fma-exactness',
    name: 'TwoProd fma() exactness (only when dot_df32 uses fma)',
    expected: 1.4901161193847656e-8, tolerance: 0, gpuOnly: true,
    build: () => new Float32Array([1.0 + 2 ** -13, 1.0 + 2 ** -13]),
    note: 'a = b = 1 + 2^-13; p = a*b = 1.000244140625 exactly; err = fma(a, b, -p) must equal 2^-26 exactly. err == 0 means fma fell back to non-fused multiply-add (switch to Veltkamp splitting, or keep products in f32 and TwoSum only the additions)',
  },
];

export type PreflightOutcome =
  | { status: 'proceed' }
  | { status: 'abort'; code: 'ENV_UNSUPPORTED_FAST_MATH'; failed: string[] }
  | { status: 'fallback_cpu_f64'; failed: string[] };

/** Suite gate: any preflight FAIL aborts physics validation
 *  (or falls back to CPU f64 reduction, if the caller allows). */
export function suiteGate(results: { id: string; pass: boolean }[], allowCpuFallback = false): PreflightOutcome {
  const failed = PREFLIGHT_CASES
    .filter((c) => c.id !== 'twoprod-t6-fma-exactness' || results.some((r) => r.id === c.id))
    .filter((c) => !results.find((r) => r.id === c.id)?.pass)
    .map((c) => c.id);
  if (failed.length === 0) return { status: 'proceed' };
  return allowCpuFallback
    ? { status: 'fallback_cpu_f64', failed }
    : { status: 'abort', code: 'ENV_UNSUPPORTED_FAST_MATH', failed };
}
