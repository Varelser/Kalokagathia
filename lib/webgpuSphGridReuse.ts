/**
 * Cross-step SPH grid reuse — automatic control (candidate
 * 30, part 2; the design-A twin for the WebGPU SPH grid,
 * lib/webgpuSphGrid.ts). Pure CPU-side resolution: no GPU
 * work, no device dependency (the grid state is an opaque
 * token), so the decision logic is unit-testable in
 * isolation, exactly like lib/gpgpuSortReuse.ts on the
 * WebGL2 route.
 *
 * Background: the step builds the SPH grid from the
 * positions the velocity pass is about to read, every step
 * (encodeSphGridBuild in lib/webgpuCompute.ts). The
 * velocity pass's grid variant judges every candidate by
 * its CURRENT position (the step's posIn); only the cell
 * REGISTRATION ages when a build is skipped. A candidate
 * falls out of the 27-cell scan only when its registration
 * cell sits two or more cells away from the seeker's
 * current cell along some axis, and any point of such a
 * cell is more than cellSize away from the seeker along
 * that axis — so a miss needs a displacement since the
 * build greater than skin = cellSize - sphRadius (the
 * margin the plan already carries: resolveSphGrid resolves
 * cellSize >= sphRadius, strictly larger whenever the
 * span rule or the total-cell cap widens the cells).
 * Reuse is therefore admitted only while the THEORETICAL
 * displacement bound stays under skin / 2 — the same
 * safety factor design A applies — and never when
 * skin <= 0.
 *
 * The bound's scale is this route's own: the position
 * pass integrates pos += vel * delta * speed * 60
 * (POS_WGSL in lib/webgpuCompute.ts), so vel is world
 * units per 1/60 s frame and the displacement over
 * ageSec seconds is bounded by
 * effectiveCap * 60 * speed * ageSec. The velocity pass
 * clamps speed to the hard ceiling of 350 (the VEL_WGSL
 * tail) and this route has no gpgpuMaxSpeed clamp —
 * configs that set one require the
 * 'global-velocity-limit' feature and are routed to
 * WebGL (lib/webgpuComputeFoundation.ts) — so the
 * effective cap here is the ceiling unless a caller
 * supplies a tighter bound it can prove. With the
 * ceiling alone the bound crosses skin / 2 within a
 * step at any realistic plan, and the decision resolves
 * to a build every step (stock behaviour); reuse
 * engages only where a tighter proven cap exists. That
 * is the design-A stage-1 posture on this route, not an
 * oversight: stage 2 (a measured max speed instead of
 * the bound) is a separate decision, exactly as on the
 * WebGL2 route.
 *
 * Blockers: the bound covers only the motion the
 * velocity -> position integration produces. Anything
 * else that writes positions outside that bound — the
 * position pass's own respawn / teleport segments (the
 * age lifecycle, the rule kills, pointer paint), the
 * SDF push-out, Verlet's carried displacement, the rule
 * velocity effects' post-clamp scale — makes the bound
 * void, so the caller reports those as `blocked` for
 * the step; the DEM / MPM groups' position updates are
 * reported by invalidating the state outright (they run
 * after the SPH block of their step, so the invalidation
 * lands before the next step's decision). One further
 * caller-side block: a build that dropped registrations
 * (cell overflow, counted in the grid stats) already
 * serves an incomplete pair set, so the caller blocks
 * reuse while the last build's overflow count stands —
 * reuse must not extend the overflow window (the
 * premise check's stats-counter monitoring condition).
 */

/** Hard cap on consecutive reuse steps, whatever the
 *  bound says (the design-A value): bounds drift
 *  (external writes the caller cannot see), so no grid
 *  stands longer than this. */
export const SPH_GRID_REUSE_MAX_STEPS = 8;

/** The velocity pass's hard speed ceiling (VEL_WGSL
 *  tail: "if (spd > 350.0)"). */
export const SPH_GRID_REUSE_HARD_SPEED_CEILING = 350;

/** The position pass's integration rate: vel is world
 *  units per 1/60 s frame (POS_WGSL integrates
 *  vel * delta * speed * 60). */
export const SPH_GRID_REUSE_FRAME_RATE = 60;

export interface SphGridReuseState {
  /** sphGridPlanKey of the plan the standing grid was
   *  built for. */
  planKey: string;
  /** Identity of the grid state the standing grid
   *  belongs to (a recreated grid is a new token:
   *  rebuild). */
  gridToken: unknown;
  /** Simulated seconds accumulated since the build. */
  ageSec: number;
  /** Steps accumulated since the build. */
  steps: number;
  /** Whether a grid is known to stand. */
  valid: boolean;
}

export function createSphGridReuseState(): SphGridReuseState {
  return { planKey: '', gridToken: null, ageSec: 0, steps: 0, valid: false };
}

export interface SphGridReuseInput {
  /** sphGridPlanKey(plan, particleCount) of the plan the
   *  step resolved. */
  planKey: string;
  /** The grid state object the step ensured. */
  gridToken: unknown;
  /** This step's dt in seconds (<= 0 forces a build). */
  dt: number;
  /** Proven speed cap in velocity units (0 = none proven
   *  on this route -> the hard ceiling applies). */
  maxSpeed: number;
  /** The step's speed multiplier (the position pass's
   *  u.speed; displacement scales with it). */
  posSpeed: number;
  /** The resolved plan's cell size. */
  cellSize: number;
  /** The SPH radius the plan was resolved for. */
  sphRadius: number;
  /** A position writer outside the bound stands in this
   *  step (see the module header's blocker list). */
  blocked: boolean;
}

/** The plan's skin: the margin between the cell width
 *  and the support radius. A candidate's displacement
 *  since the build must exceed this before the 27-cell
 *  scan can miss it. */
export function sphGridSkin(cellSize: number, sphRadius: number): number {
  return cellSize - Math.max(sphRadius, 0.001);
}

export function sphGridEffectiveSpeedCap(maxSpeed: number): number {
  return maxSpeed > 0
    ? Math.min(maxSpeed, SPH_GRID_REUSE_HARD_SPEED_CEILING)
    : SPH_GRID_REUSE_HARD_SPEED_CEILING;
}

/** The accumulated theoretical displacement bound, in
 *  world units, for a grid of the given age on this
 *  route (cap x 60 x speed x age — the POS_WGSL
 *  integration scale). */
export function sphGridDisplacementBound(ageSec: number, maxSpeed: number, posSpeed: number): number {
  if (!(posSpeed >= 0)) return Infinity;
  return sphGridEffectiveSpeedCap(maxSpeed) * SPH_GRID_REUSE_FRAME_RATE * posSpeed * ageSec;
}

/**
 * Decide whether this step may reuse the standing grid.
 * Returns 'reuse' only while every guard holds; the
 * caller MUST call `noteSphGridBuilt` after an actual
 * build and `noteSphGridReused` after an actual reuse,
 * and `invalidateSphGridReuse` whenever the standing
 * grid stops being valid for any other reason (a DEM /
 * MPM group ran, the adaptive path stood down, an
 * external write reseeded the positions).
 */
export function decideSphGridReuse(state: SphGridReuseState, input: SphGridReuseInput): 'build' | 'reuse' {
  if (input.blocked) return 'build';
  if (!state.valid || state.gridToken === null) return 'build';
  if (state.planKey !== input.planKey) return 'build';
  if (state.gridToken !== input.gridToken) return 'build';
  if (!(input.dt > 0)) return 'build';
  if (state.steps >= SPH_GRID_REUSE_MAX_STEPS) return 'build';
  const skin = sphGridSkin(input.cellSize, input.sphRadius);
  if (!(skin > 0)) return 'build';
  const bound = sphGridDisplacementBound(state.ageSec + input.dt, input.maxSpeed, input.posSpeed);
  return bound < skin / 2 ? 'reuse' : 'build';
}

export function noteSphGridBuilt(
  state: SphGridReuseState,
  planKey: string,
  gridToken: unknown,
): void {
  state.planKey = planKey;
  state.gridToken = gridToken;
  state.ageSec = 0;
  state.steps = 0;
  state.valid = gridToken !== null && gridToken !== undefined;
}

export function noteSphGridReused(state: SphGridReuseState, dt: number): void {
  state.ageSec += dt;
  state.steps += 1;
}

export function invalidateSphGridReuse(state: SphGridReuseState): void {
  state.valid = false;
  state.gridToken = null;
  state.ageSec = 0;
  state.steps = 0;
}
