/**
 * GS-03 consumer side (leakage inventory A5): the readback
 * aggregations for the lineage texture (unit 1,
 * lib/auxInherit.ts) and the Aux-side REP (unit 2,
 * lib/auxRep.ts), plus the CPU twin of the cohort colour the
 * Aux draw derives from the lineage cohort key.
 *
 * Unit 1 shipped the lineage texture as record-only — no
 * consumer read it back — and unit 2's Aux REP was consumed
 * only by the later-stage rule evaluation. This module is
 * the analysis consumer: the diag hook's captureLineageStats
 * (components/sceneGpgpuSystem.tsx) reads the three levels'
 * lineage targets and Aux REP targets back and aggregates
 * them through the pure functions below, over the ACTIVE
 * texels only — the same yardstick captureInheritStats
 * applies (an Aux position not in the park form
 * (0, -9999, 0), tested as pos.y > -9000). Nothing here
 * feeds back into the simulation.
 *
 * The cohort colour twin must agree with the GLSL
 * kaloCohortColor in components/gpgpuShaderAux.ts (the Aux
 * draw's lineage variant): same golden-ratio hue step, same
 * saturation / value fold. The colour is a visualisation
 * only — no measurement reads it — but the two sides are
 * pinned to the same constants by the A5 unit test so the
 * diag-side preview and the on-screen tint cannot drift.
 */

/** One cohort's population in a lineage summary. */
export interface AuxLineageCohortStat {
  /** The cohort key (lineage texel .b). */
  key: number;
  /** Active, recorded texels carrying this key. */
  count: number;
}

export interface AuxLineageSummary {
  texSize: number;
  /** texSize * texSize. */
  count: number;
  /** Texels whose Aux position is not in the park form. */
  activeCount: number;
  /** Active texels carrying a lineage record (.a > 0). */
  recordedCount: number;
  /** recordedCount / activeCount (0 while nothing is active). */
  recordedRate: number;
  /** Distinct cohort keys among the recorded texels. */
  cohortKinds: number;
  /**
   * Per-cohort populations, sorted by count descending then
   * key ascending, capped at 64 entries (cohortKinds keeps
   * the full distinct count).
   */
  cohorts: AuxLineageCohortStat[];
  /** Largest generation (.a) among the recorded texels (0 while none). */
  generationMax: number;
  /** Mean generation among the recorded texels (0 while none). */
  generationMean: number;
  /** Mean birth snapshot (.g) among the recorded texels (0 while none). */
  snapshotMean: number;
  /** Largest parent index (.r) among the recorded texels (-1 while none). */
  parentIndexMax: number;
}

const COHORT_LIST_CAP = 64;

/**
 * Aggregate one level's lineage texture against the same
 * level's Aux position texture (both RGBA float arrays of
 * texSize * texSize * 4). Pure: the diag hook reads the
 * render targets back and hands the arrays over.
 */
export function summarizeLineageTexels(
  lineage: ArrayLike<number>,
  pos: ArrayLike<number>,
  texSize: number,
): AuxLineageSummary {
  const count = texSize * texSize;
  // Defensive bounds (GS-19): the loop reads only texels
  // fully present in BOTH arrays — a short readback must not
  // turn undefined reads into silent "inactive" texels — and
  // a value enters the statistics only when it is finite, so
  // a non-finite generation / snapshot / key / parent index
  // cannot poison the max, the means or the distribution.
  // The sole caller always passes full-length arrays of
  // finite values, where every result below is unchanged.
  const available = Math.min(
    count,
    Math.floor(pos.length / 4),
    Math.floor(lineage.length / 4),
  );
  let active = 0;
  let recorded = 0;
  let generationMax = 0;
  let generationSum = 0;
  let snapshotSum = 0;
  let snapshotCount = 0;
  let parentIndexMax = -1;
  const cohortCounts = new Map<number, number>();
  for (let i = 0; i < available; i++) {
    if (!(pos[i * 4 + 1] > -9000)) continue;
    active++;
    const generation = lineage[i * 4 + 3];
    if (!(Number.isFinite(generation) && generation > 0)) continue;
    recorded++;
    const cohortKey = lineage[i * 4 + 2];
    if (Number.isFinite(cohortKey)) {
      cohortCounts.set(cohortKey, (cohortCounts.get(cohortKey) ?? 0) + 1);
    }
    if (generation > generationMax) generationMax = generation;
    generationSum += generation;
    const snapshot = lineage[i * 4 + 1];
    if (Number.isFinite(snapshot)) {
      snapshotSum += snapshot;
      snapshotCount++;
    }
    const parentIndex = lineage[i * 4];
    if (Number.isFinite(parentIndex) && parentIndex > parentIndexMax) {
      parentIndexMax = parentIndex;
    }
  }
  const cohorts = [...cohortCounts.entries()]
    .map(([key, n]) => ({ key, count: n }))
    .sort((a, b) => (b.count - a.count) || (a.key - b.key))
    .slice(0, COHORT_LIST_CAP);
  return {
    texSize,
    count,
    activeCount: active,
    recordedCount: recorded,
    recordedRate: active ? recorded / active : 0,
    cohortKinds: cohortCounts.size,
    cohorts,
    generationMax,
    generationMean: recorded ? generationSum / recorded : 0,
    snapshotMean: snapshotCount ? snapshotSum / snapshotCount : 0,
    parentIndexMax,
  };
}

/** One REP state value's population in an Aux REP summary. */
export interface AuxRepStateStat {
  /**
   * The state value: the Aux REP texel .g decoded from its
   * / 255 encoding with the product's own readback
   * convention (floor(g * 255 + 0.5) — the form the rule-eval
   * shaders apply to prev.g in lib/gpgpuParticleRulesLive.ts).
   */
  state: number;
  /** Active texels carrying this state. */
  count: number;
}

export interface AuxRepSummary {
  texSize: number;
  count: number;
  activeCount: number;
  /** Distinct state values among the active texels. */
  stateKinds: number;
  /**
   * Per-state populations, sorted by state ascending,
   * capped at 64 entries (stateKinds keeps the full count).
   */
  states: AuxRepStateStat[];
  /** Mean raw .g among the active texels (0 while none). */
  meanG: number;
}

const STATE_LIST_CAP = 64;

/**
 * Aggregate one level's Aux REP texture (the rule-eval
 * pass's current target; .g is the state / group value the
 * later-stage rules read, stored as the value / 255 — the
 * form the rule-eval passes write) against the same level's
 * Aux position texture. Pure, same active yardstick as
 * above. The state distribution decodes .g with the
 * product's own readback convention (see AuxRepStateStat);
 * meanG stays the raw .g mean.
 */
export function summarizeAuxRepTexels(
  rep: ArrayLike<number>,
  pos: ArrayLike<number>,
  texSize: number,
): AuxRepSummary {
  const count = texSize * texSize;
  // Same defensive bounds as the lineage aggregation
  // (GS-19): only texels fully present in both arrays are
  // read, and a non-finite .g enters neither the mean nor
  // the state distribution. The texel itself stays active —
  // active is a property of the position texture alone.
  const available = Math.min(
    count,
    Math.floor(pos.length / 4),
    Math.floor(rep.length / 4),
  );
  let active = 0;
  let gSum = 0;
  let gCount = 0;
  const stateCounts = new Map<number, number>();
  for (let i = 0; i < available; i++) {
    if (!(pos[i * 4 + 1] > -9000)) continue;
    active++;
    const g = rep[i * 4 + 1];
    if (!Number.isFinite(g)) continue;
    gSum += g;
    gCount++;
    // Decode the / 255 encoding with the product's own
    // readback convention — floor(g * 255 + 0.5), the form
    // the rule-eval shaders apply to prev.g. Rounding the
    // raw .g instead collapses every state below 128 to 0
    // and the distribution is lost (the summarizer is a
    // diagnostic consumer; this changes no product
    // behaviour — the REP texture and the shaders are
    // untouched).
    const state = Math.floor(g * 255.0 + 0.5);
    stateCounts.set(state, (stateCounts.get(state) ?? 0) + 1);
  }
  const states = [...stateCounts.entries()]
    .map(([state, n]) => ({ state, count: n }))
    .sort((a, b) => a.state - b.state)
    .slice(0, STATE_LIST_CAP);
  return {
    texSize,
    count,
    activeCount: active,
    stateKinds: stateCounts.size,
    states,
    meanG: gCount ? gSum / gCount : 0,
  };
}

// ── Raw lineage records (per-texel parent correspondence) ──
//
// The summaries above aggregate the lineage texture; the
// per-child parent correspondence itself — which parent
// each recorded child names — is not recoverable from an
// aggregate. The extractor below returns the recorded
// texels one by one, raw: the same values the summarizer
// reads, with no decoding and no aggregation, for the diag
// hook's captureLineageRaw (components/sceneGpgpuSystem.tsx).
// The lineage .g (birth snapshot) and .b (cohort key) are
// the / 255 encoded forms, exactly as summarizeLineageTexels
// returns them in snapshotMean and the cohort keys; callers
// bridge them the same way. Nothing here feeds back into
// the simulation.

/** One recorded lineage texel, raw. */
export interface AuxLineageRecord {
  /** The child's own texel index (row-major over the level texture). */
  index: number;
  /** Parent index (lineage texel .r), as read back. */
  parentIndex: number;
  /** Birth snapshot (lineage texel .g), raw / 255 encoded form. */
  snapshot: number;
  /** Cohort key (lineage texel .b), raw / 255 encoded form. */
  cohortKey: number;
  /** Generation (lineage texel .a). */
  generation: number;
}

export interface AuxLineageRecords {
  texSize: number;
  /** texSize * texSize. */
  count: number;
  /** Texels whose Aux position is not in the park form. */
  activeCount: number;
  /** Active texels carrying a lineage record (.a > 0). */
  recordedCount: number;
  /** One entry per recorded texel, in texel-index order. */
  records: AuxLineageRecord[];
}

/**
 * Extract one level's lineage records texel by texel
 * against the same level's Aux position texture. Pure,
 * with the same defensive bounds and the same active /
 * recorded yardsticks as summarizeLineageTexels (only
 * texels fully present in both arrays are read; a texel is
 * recorded when its generation is finite and > 0). The
 * record's fields are passed through exactly as read back
 * — the port's job is fidelity, not cleaning.
 */
export function extractLineageRecords(
  lineage: ArrayLike<number>,
  pos: ArrayLike<number>,
  texSize: number,
): AuxLineageRecords {
  const count = texSize * texSize;
  const available = Math.min(
    count,
    Math.floor(pos.length / 4),
    Math.floor(lineage.length / 4),
  );
  let active = 0;
  let recorded = 0;
  const records: AuxLineageRecord[] = [];
  for (let i = 0; i < available; i++) {
    if (!(pos[i * 4 + 1] > -9000)) continue;
    active++;
    const generation = lineage[i * 4 + 3];
    if (!(Number.isFinite(generation) && generation > 0)) continue;
    recorded++;
    records.push({
      index: i,
      parentIndex: lineage[i * 4],
      snapshot: lineage[i * 4 + 1],
      cohortKey: lineage[i * 4 + 2],
      generation,
    });
  }
  return {
    texSize,
    count,
    activeCount: active,
    recordedCount: recorded,
    records,
  };
}

// ── Cohort colour (draw consumer twin) ────────────────────
//
// The Aux draw's lineage variant colours each recorded
// child by its cohort key (.b): golden-ratio hue steps at
// fixed saturation / value, so neighbouring keys land on
// visibly different hues and the same key always yields the
// same colour on every level and every frame. Key 0 is the
// no-membership cohort (children of groupless parents) and
// colours like any other key.

export const AUX_COHORT_HUE_STEP = 0.6180339887498949;
export const AUX_COHORT_SATURATION = 0.65;
export const AUX_COHORT_VALUE = 0.85;

function cohortFract(x: number): number {
  return x - Math.floor(x);
}

function cohortClamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/**
 * Twin of the GLSL kaloCohortColor
 * (components/gpgpuShaderAux.ts): the colour the Aux draw
 * mixes toward for a child whose lineage cohort key is
 * `cohortKey`, as [r, g, b] in 0..1.
 */
export function auxCohortColor(cohortKey: number): [number, number, number] {
  const h = cohortFract(cohortKey * AUX_COHORT_HUE_STEP);
  const channel = (offset: number): number => {
    const m = (h * 6 + offset) % 6;
    const rgb = cohortClamp01(Math.abs(m - 3) - 1);
    return AUX_COHORT_VALUE * (1 + (rgb - 1) * AUX_COHORT_SATURATION);
  };
  return [channel(0), channel(4), channel(2)];
}
