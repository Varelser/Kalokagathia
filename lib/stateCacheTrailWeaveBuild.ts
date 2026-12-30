/**
 * Trail weave, cache-level build (unit #555, X-26).
 *
 * Bridges the held state cache and the pure weave core
 * (lib/stateCacheTrailWeave.ts): every particle's
 * trajectory over the export window becomes plane
 * segments, the core decides the crossings and which
 * side is under at each, and the result is handed back
 * as per-particle mask maps for the tube builder
 * (lib/stateCacheTrailGeometry.ts, buildTubeFromTrajectory's
 * weaveMasks). The cache is read, never written.
 *
 * Readings fixed at the unit's start record:
 * - The window is the trail export's own trailing
 *   window (trailFrameWindow): the weave reads every
 *   frame the export uses, no fewer (J-12 (b)).
 * - A particle's line is cut where the tube builder
 *   itself cuts (a non-finite sample) and at a rebirth:
 *   the age attribute rolling back between kept
 *   stations is the primary signal; when the caller
 *   supplies a distance threshold (the panel passes
 *   gpgpuRibbonMaxSegLen, the existing segment-length
 *   cap convention), a longer jump between kept
 *   stations is the auxiliary signal. At a cut the
 *   slot's crossing records restart, per the core's
 *   restart rule.
 * - The tube is NOT cut at a rebirth — only the weave's
 *   segment chain is. The drawn tube keeps the existing
 *   build; the weave simply has no segment there.
 * - Runs and segments are counted exactly as the tube
 *   builder counts them (maximal finite runs; kept
 *   stations after the TRAIL_MIN_SEGMENT collapse), so
 *   a mask key `${run}:${segment}` names the same
 *   segment on both sides.
 */
import type { StateCacheData } from './gpgpuStateCache';
import {
  TRAIL_MIN_SEGMENT,
  extractTrajectory,
  trailFrameWindow,
  type StateCacheTrailWeaveStats,
  type TrailGeometryParams,
  type TrailWeaveMaskMap,
} from './stateCacheTrailGeometry';
import {
  runWeave,
  weaveGate,
  weavePlane,
  type Plane,
  type PlaneSpec,
  type WeaveDiagnostic,
  type WeaveSource,
} from './stateCacheTrailWeave';

export interface StateCacheTrailWeaveRequest {
  enabled: boolean;
  backend: 'webgl' | 'webgpu';
  /** Production plane; absent = the registered
   *  default (world XZ at height 0). A named plane
   *  must carry its reason (core rule, J-11 (b)). */
  plane?: PlaneSpec;
  /** Auxiliary rebirth threshold, in world units. */
  rebirthDistance?: number;
}

export type StateCacheTrailWeaveBuildResult =
  | { kind: 'off' }
  | { kind: 'unsupported-webgpu' }
  | {
      kind: 'on';
      masksByParticle: Map<number, TrailWeaveMaskMap>;
      stats: StateCacheTrailWeaveStats;
    };

/** Age rollback tolerance: ages advance by the frame
 *  step, so a drop larger than this between kept
 *  stations is a respawn, not rounding. */
const AGE_ROLLBACK_EPS = 1e-6;

interface Station {
  /** Absolute frame index in the cache. */
  frame: number;
  x: number;
  y: number;
  z: number;
}

const dist3 = (a: Station, b: Station): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Collect the weave sources of the whole cache over
 * the export window, with, per source, the tube-side
 * address (run, segment) its mask belongs to. The
 * address is keyed by (slot, from, to) — a kept
 * segment's frame pair occurs once per particle, so
 * the prepared segments the core returns resolve back
 * to exactly one address.
 */
function collectWeaveSources(
  cache: StateCacheData,
  params: TrailGeometryParams,
  rebirthDistance: number | undefined,
): { sources: WeaveSource[]; addressByFramePair: Map<string, { run: number; seg: number }> } {
  const window = trailFrameWindow(cache, params);
  const start = window.windowStartIndex;
  const count = cache.manifest.count;
  const ageIndex = cache.manifest.attributes.findIndex(
    (name) => name.trim().toLowerCase() === 'age',
  );
  const ageFrames = ageIndex >= 0 ? cache.attrFrames[ageIndex] : undefined;
  const ageAt = (frame: number, particle: number): number | undefined => {
    const col = ageFrames?.[frame];
    if (!col || particle >= col.length) return undefined;
    const v = col[particle];
    return Number.isFinite(v) ? v : undefined;
  };

  const sources: WeaveSource[] = [];
  const addressByFramePair = new Map<string, { run: number; seg: number }>();

  for (let p = 0; p < count; p++) {
    const trajectory = extractTrajectory(cache, p, start, start + window.framesUsed);
    // Maximal finite runs, then the tube builder's
    // collapse, in the builder's own order.
    let run: Station[] = [];
    let runIndex = -1;
    const flushRun = () => {
      if (run.length === 0) return;
      runIndex++;
      const kept: Station[] = [];
      for (const st of run) {
        const last = kept[kept.length - 1];
        if (last && dist3(st, last) < TRAIL_MIN_SEGMENT) continue;
        kept.push(st);
      }
      run = [];
      let lifeStart = true; // first segment of a run opens a life
      for (let i = 0; i + 1 < kept.length; i++) {
        const a = kept[i];
        const b = kept[i + 1];
        const ageA = ageAt(a.frame, p);
        const ageB = ageAt(b.frame, p);
        const rolledBack =
          ageA !== undefined && ageB !== undefined && ageB < ageA - AGE_ROLLBACK_EPS;
        const jumped =
          rebirthDistance !== undefined && dist3(a, b) > rebirthDistance;
        if (rolledBack || jumped) {
          // Rebirth inside this segment's own span: no
          // segment across the cut; the NEXT segment
          // opens the new life.
          lifeStart = true;
          continue;
        }
        sources.push({
          slot: p,
          from: a.frame,
          to: b.frame,
          seq: i,
          p: [a.x, a.y, a.z],
          q: [b.x, b.y, b.z],
          ...(lifeStart ? { runStart: true } : {}),
        });
        addressByFramePair.set(`${p}:${a.frame}:${b.frame}`, { run: runIndex, seg: i });
        lifeStart = false;
      }
    };
    for (let f = 0; f < window.framesUsed; f++) {
      const x = trajectory[f * 3];
      const y = trajectory[f * 3 + 1];
      const z = trajectory[f * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        flushRun();
        continue;
      }
      run.push({ frame: start + f, x, y, z });
    }
    flushRun();
  }
  return { sources, addressByFramePair };
}

function computeWeave(
  cache: StateCacheData,
  params: TrailGeometryParams,
  request: StateCacheTrailWeaveRequest,
): { masksByParticle: Map<number, TrailWeaveMaskMap>; stats: StateCacheTrailWeaveStats } {
  const plane: Plane = weavePlane(request.plane);
  const { sources, addressByFramePair } = collectWeaveSources(
    cache,
    params,
    request.rebirthDistance,
  );
  let degenerateSegments = 0;
  const overflowBySlot = new Map<number, { stored: number; requested: number }>();
  const report = (d: WeaveDiagnostic) => {
    if (d.kind === 'degenerate') degenerateSegments++;
    else overflowBySlot.set(d.slot, { stored: d.stored, requested: d.requested });
  };
  const { book } = runWeave(plane, sources, report);

  const masksByParticle = new Map<number, Map<string, { lo: number; hi: number }[]>>();
  let maskedSegments = 0;
  for (const entry of book.entries()) {
    const { lower, lo, hi } = entry.mask;
    const address = addressByFramePair.get(`${lower.slot}:${lower.from}:${lower.to}`);
    if (!address) {
      throw Error(
        `trail weave: no tube address for segment ${lower.slot}:${lower.from}:${lower.to} (internal mismatch)`,
      );
    }
    let perParticle = masksByParticle.get(lower.slot);
    if (!perParticle) {
      perParticle = new Map();
      masksByParticle.set(lower.slot, perParticle);
    }
    const key = `${address.run}:${address.seg}`;
    const list = perParticle.get(key);
    if (list) list.push({ lo, hi });
    else {
      perParticle.set(key, [{ lo, hi }]);
      maskedSegments++;
    }
  }
  const stats: StateCacheTrailWeaveStats = {
    crossings: book.entries().length,
    maskedSegments,
    overflow: [...overflowBySlot.entries()]
      .map(([particleIndex, v]) => ({ particleIndex, stored: v.stored, requested: v.requested }))
      .sort((a, b) => a.particleIndex - b.particleIndex),
    degenerateSegments,
  };
  return { masksByParticle, stats };
}

/**
 * The export-time entry point. The gate is the core's:
 * off means the held cache is not read at all; WebGPU
 * means the operator does not run and says so; there
 * is no automatic fallback (judgment 12).
 */
export function buildStateCacheTrailWeave(
  cache: StateCacheData,
  params: TrailGeometryParams,
  request: StateCacheTrailWeaveRequest,
): StateCacheTrailWeaveBuildResult {
  const gated = weaveGate(request.enabled, request.backend, () =>
    computeWeave(cache, params, request),
  );
  if (gated.kind !== 'on') return gated;
  return { kind: 'on', masksByParticle: gated.value.masksByParticle, stats: gated.value.stats };
}
