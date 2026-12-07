// Phase 18 stage 2 — GPGPU force application order.
//
// The velocity shader's built-in force blocks (see
// components/gpgpuShaderSimulationVelocityMainForces.ts) run in
// the order their chunks are concatenated. This module is the
// pure, dependency-free definition of that order: the default
// name list (the historical order) plus the correction rules
// for the user-facing gpgpuForceOrder key (a comma-separated
// list of chunk names). Correction is total and safe: unknown
// names and duplicates are dropped, and any chunk the list
// omits is appended in default order, so the result is always
// a permutation of the full chunk set.

export const GPGPU_FORCE_CHUNK_NAMES = [
  'pyro-buoyancy',
  'turbulence',
  'audio-blast',
  // Golden Showcase GS-01 (candidate E): the tangential
  // twin of 'audio-blast' — the same composed signal applied
  // in the azimuthal direction. Like 'steer-seek' below,
  // this chunk is VARIANT-GATED: it is spliced into the
  // built shader only while the audio-swirl variant is
  // selected (the gpgpuAudioSwirl key above zero), so the
  // default-order assembly without the variant stays
  // byte-identical. The name lives in the order list so a
  // user order can place it; without the variant the
  // builder skips the chunk. It sits right after
  // 'audio-blast', its radial sibling.
  'audio-swirl',
  'nbody',
  'curl',
  'pyro-disturbance',
  'boids',
  'kuramoto',
  'particle-life',
  'attractor',
  // Phase 27 (9-6 stage 1): strange attractor unit 2. Like
  // 'steer-seek' below, this chunk is VARIANT-GATED: it is
  // spliced into the built shader only while the attractor2
  // variant is selected (the unit-2 enable key on), so the
  // default-order assembly without the variant stays
  // byte-identical. The name lives in the order list so a
  // user order can place it; without the variant the builder
  // skips the chunk.
  'attractor-2',
  // Phase 29 (9-6 stage 2): attractor units 3 and 4, produced
  // by the same replication machinery as unit 2. Variant-gated
  // identically: spliced in only while the matching unit's
  // variant is selected, so the default-order assembly without
  // the variants stays byte-identical.
  'attractor-3',
  'attractor-4',
  'levy',
  'vortex',
  'wind',
  'wind-volume',
  'slope',
  'well',
  'elastic',
  'magnetic',
  'steer-avoid',
  // Phase 20 stage 2: crowd steering (lib/steering.ts). This
  // chunk is VARIANT-GATED: it is spliced into the built shader
  // only while the Phase 20 steering variant is selected (the
  // steer-seek keys on), so the default-order assembly without
  // the variant stays byte-identical to the pre-Phase-20 string.
  // The name still lives in the order list so a user order can
  // place it; without the variant the builder skips the chunk.
  'steer-seek',
  // Grammar 2.0 stage 2 (B1): field instances — placed vortex /
  // well / wind volumes supplied through the column-data
  // texture (lib/gpgpuFieldInstances.ts). Variant-gated
  // identically: spliced in only while at least one instance
  // resolves, so the default-order assembly without the
  // variant stays byte-identical. Appended last (the column
  // layout's append-only discipline, one level up).
  'field-instances',
  // Grammar 2.0 stage 2 (B3): relative-velocity drag — the
  // velocity relaxes toward the wind velocity vector instead
  // of receiving an additive acceleration. Variant-gated
  // identically: spliced in only while the drag rate key is
  // above zero, so the default-order assembly without the
  // variant stays byte-identical. Appended last (the
  // append-only discipline again).
  'rel-drag',
  // Grammar 2.0 stage 2 (B7): Meander — the Phase AA1 wander
  // term promoted out of the Particle Life block into its
  // own chunk (lib/gpgpuMeander.ts). Variant-gated
  // identically: spliced in only while the standalone enable
  // stands (enable key on + amount above zero), so the
  // default-order assembly without the variant stays
  // byte-identical; with Particle Life on and the standalone
  // off, the term keeps its legacy home inside the
  // 'particle-life' block and this name assembles nothing.
  // Appended last (the append-only discipline again).
  'meander',
  // Layer 1 WP5 phase D: the generic surface-tension chunk —
  // the Akinci law (lib/gpgpuLifecycle.ts
  // sphSurfaceTensionAkinciForce) standing on its own
  // neighbour scan, for pools without the SPH solver.
  // Variant-gated identically: spliced in only while
  // genericSurfaceTensionActive resolves (Akinci strength
  // above zero AND the SPH solver off — the CPU-side mutual
  // exclusion with the SPH form, which applies the same law
  // inside its own loop while SPH stands), so the
  // default-order assembly without the variant stays
  // byte-identical. Appended last (the append-only discipline
  // again).
  'surface-tension',
  // GS-07 premise work: the optical-flow chunk — particles
  // follow the media source's estimated motion field (the
  // 'flow-field' map supply). Variant-gated identically:
  // spliced in only while the flow force key is on, so the
  // default-order assembly without the variant stays
  // byte-identical. Appended last (the append-only discipline
  // again).
  'flow',
  // PATH-FOLLOW: the main pool's own path-follow force over
  // the shared path asset (lib/gpgpuPathFollow.ts), with the
  // attachment hold on the same chunk. Variant-gated
  // identically: spliced in only while the follow force or
  // the hold can act, so the default-order assembly without
  // the variant stays byte-identical. Appended last (the
  // append-only discipline again).
  'path-follow',
  // Surface force family: the Sheeter chunk — a dedicated
  // surface force on its own neighbour scan, promoting thin
  // sheets against surface-tension contraction (TS twin:
  // lib/gpgpuSheeter.ts). Variant-gated identically: spliced
  // in only while the Sheeter strength key is above zero, so
  // the default-order assembly without the variant stays
  // byte-identical. Appended last (the append-only discipline
  // again).
  'sheeter',
  // XP §2-08: the density repulsion operator — a
  // standalone modifier reading the local density (the
  // lib/gpgpuDensity.ts definition) and pushing away
  // from the denser side. Variant-gated identically:
  // spliced in only while the enable key stands
  // (lib/gpgpuDensityRepel.ts: densityRepelActive), so
  // the default-order assembly without it stays
  // byte-identical. Appended last (the append-only
  // discipline again).
  'density-repel',
] as const;

export type GpgpuForceChunkName = (typeof GPGPU_FORCE_CHUNK_NAMES)[number];

const KNOWN = new Set<string>(GPGPU_FORCE_CHUNK_NAMES);

/** Normalise any order input into a full permutation of the chunk names. */
export function normalizeGpgpuForceOrder(order?: string | readonly string[] | null): string[] {
  const raw = typeof order === 'string'
    ? order.split(',')
    : Array.isArray(order)
      ? order
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    const name = String(entry).trim();
    if (!name || !KNOWN.has(name) || seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  for (const name of GPGPU_FORCE_CHUNK_NAMES) {
    if (!seen.has(name)) result.push(name);
  }
  return result;
}

/** True when the input denotes the default order (including '' / unset). */
export function isDefaultGpgpuForceOrder(order?: string | readonly string[] | null): boolean {
  if (order == null) return true;
  if (typeof order === 'string' && order.trim() === '') return true;
  const names = normalizeGpgpuForceOrder(order);
  return names.every((name, index) => name === GPGPU_FORCE_CHUNK_NAMES[index]);
}

/** Serialise a (possibly partial) order back to the canonical key form. */
export function serializeGpgpuForceOrder(order?: string | readonly string[] | null): string {
  if (isDefaultGpgpuForceOrder(order)) return '';
  return normalizeGpgpuForceOrder(order).join(',');
}
