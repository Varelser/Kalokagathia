/**
 * Fast-path scaffolding for the PBR export renderer (next-plan
 * item (1): subgroups + shader-f16 full adoption, stage 1 =
 * wiring and receptacles only — no kernel consumes these yet).
 *
 * Two opt-in fast paths, both default off and both gated by the
 * device features the capability registry negotiates:
 *
 *   - subgroups fast path: WGSL subgroup-aggregated atomics
 *     (subgroupAdd + one elected lane issues the atomic) instead
 *     of per-lane atomic contention.
 *   - f16 storage: the precision prelude aliases `KaloHalf` to
 *     f16 so eligible data (SH / colour / density — the registry's
 *     F16_ELIGIBLE_USAGES) can be STORED in half precision. All
 *     arithmetic still happens in f32 after widening; positions,
 *     integration (including the accumulation buffers) and PCG
 *     dot products stay f32 by the registry's discipline
 *     (F32_STRICT_USAGES) and never route through KaloHalf.
 *
 * The prelude is a single-source pattern: one WGSL header whose
 * contents depend on the resolved modes, so shader bodies are
 * never duplicated. When both options are off the prelude is the
 * empty string and the shader source is byte-identical to the
 * pre-fast-path form. When an option is on but the device lacks
 * the feature, the mode is 'fallback': the prelude still emits
 * (alias resolves to f32, helpers take the direct form) and the
 * mode is reported through the renderer's diagnostics instead of
 * silently degrading.
 */

export interface PbrFastPathOptions {
  /** Opt in to subgroup-aggregated atomics where consumed. */
  subgroupsFastPath?: boolean;
  /** Opt in to f16 storage for eligible usages (SH/colour/density). */
  f16Storage?: boolean;
}

export type PbrFastPathMode = 'off' | 'active' | 'fallback';

export interface PbrFastPathModes {
  subgroups: PbrFastPathMode;
  f16: PbrFastPathMode;
}

export const PBR_FAST_PATH_OFF: PbrFastPathModes = {
  subgroups: 'off',
  f16: 'off',
};

/** The subset of a GPUDevice this module needs (structural, so
 *  tests can pass plain objects). */
export interface PbrFeatureProbe {
  has(name: string): boolean;
}

function modeFor(
  wanted: boolean | undefined,
  features: PbrFeatureProbe | undefined,
  feature: string,
): PbrFastPathMode {
  if (!wanted) return 'off';
  return features?.has(feature) ? 'active' : 'fallback';
}

/** Resolve the effective fast-path modes from the user's options
 *  and the negotiated device features. Pure and total: a missing
 *  feature probe reads as "feature absent". */
export function resolvePbrFastPathModes(
  features: PbrFeatureProbe | undefined,
  options: PbrFastPathOptions | undefined,
): PbrFastPathModes {
  return {
    subgroups: modeFor(options?.subgroupsFastPath, features, 'subgroups'),
    f16: modeFor(options?.f16Storage, features, 'shader-f16'),
  };
}

/** Read the fast-path options out of a GPGPU config object (the
 *  two opt-in keys). Unknown/absent keys read as off. */
export function pbrFastPathOptionsFromConfig(
  config: { gpgpuSubgroupsFastPath?: unknown; gpgpuF16Storage?: unknown } | undefined,
): PbrFastPathOptions {
  return {
    subgroupsFastPath: config?.gpgpuSubgroupsFastPath === true,
    f16Storage: config?.gpgpuF16Storage === true,
  };
}

// NOTE (measured, stage 1): WGSL atomics support only i32/u32 —
// there is no atomic<f32>. That is why the product's contended
// accumulations (photon splat, grid counts) already run on
// fixed-point u32 atomics, and why the aggregated helper exists
// only in the u32 form. Float accumulation buffers are written
// per-pixel without atomic contention, so there is no f32
// atomic site to aggregate.
const AGGREGATED_ATOMICS_SUBGROUP = /* wgsl */ `
// Fast path (subgroups): subgroup-aggregated atomic add. Each
// subgroup sums its lanes' values and one elected lane issues a
// single atomic, cutting contention by the subgroup width.
// Lanes MUST agree on the address (same-cell splats/counts).
fn kaloFastAtomicAddU32(addr: ptr<storage, atomic<u32>, read_write>, value: u32) {
  let total = subgroupAdd(value);
  if (subgroupElect()) {
    atomicAdd(addr, total);
  }
}
`;

const AGGREGATED_ATOMICS_DIRECT = /* wgsl */ `
// Fast path (fallback form): direct per-lane atomic add — the
// pre-fast-path behaviour, kept as the portable path.
fn kaloFastAtomicAddU32(addr: ptr<storage, atomic<u32>, read_write>, value: u32) {
  atomicAdd(addr, value);
}
`;

/**
 * Build the WGSL prelude for the resolved modes. Returns the
 * empty string when both modes are off, so the consuming shader
 * source stays byte-identical to its pre-fast-path form.
 *
 * Contents, in order: the WGSL enable directives the active
 * features require, the KaloHalf precision alias (f16 only when
 * the f16 mode is active; f32 otherwise — storage through this
 * alias is the ONLY sanctioned half-precision route, and strict
 * usages never use it), and the aggregated-atomic helpers in
 * their subgroup or direct form.
 */
export function buildPbrFastPathPrelude(modes: PbrFastPathModes): string {
  if (modes.subgroups === 'off' && modes.f16 === 'off') return '';
  const lines: string[] = [];
  if (modes.subgroups === 'active') lines.push('enable subgroups;');
  if (modes.f16 === 'active') lines.push('enable f16;');
  lines.push(
    modes.f16 === 'active'
      ? 'alias KaloHalf = f16;'
      : 'alias KaloHalf = f32;',
  );
  lines.push(
    modes.subgroups === 'active'
      ? AGGREGATED_ATOMICS_SUBGROUP
      : AGGREGATED_ATOMICS_DIRECT,
  );
  return lines.join('\n') + '\n';
}
