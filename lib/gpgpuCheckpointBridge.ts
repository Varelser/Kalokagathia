/**
 * gpgpuCheckpointBridge.ts — RealFlow option 4 (A6 solver-hook
 * checkpoint, placement sheet PLACEMENT_SHEET_REALFLOW_OPTION4):
 * the bridge between the LIVE simulation state and the bake
 * v2.1 checkpoint format (lib/bakeV21Checkpoint.ts, used
 * unmodified). The checkpoint is the "complete resume state"
 * the frame caches cannot carry: pool particles (position /
 * velocity incl. the Kuramoto phase lane / age / posture),
 * the clock (simTimeSec and friends) and the DFSPH solver's
 * parked warm-start fields (stateB .y = q_den, .z = q_div).
 *
 * Division of labour:
 *  - This module owns the pure conversions (live arrays ⇄
 *    checkpoint object), the save/restore refusal rules, the
 *    frame clock the meta section needs, and the orchestration
 *    (save / restore / re-apply) against a set of live hooks.
 *  - The scene (components/sceneGpgpuSystem.tsx) registers the
 *    live hooks: the frame readback (the same pair the state
 *    cache's frame provider uses), the liquid pass's q read /
 *    injection ports, the sim clock ref and the save context
 *    resolved from the current config.
 *  - Particle injection reuses the state cache's initial-state
 *    route (lib/gpgpuInitialState.ts): the runtime's applier
 *    writes posData / velData / orientData into the pool's
 *    seed targets and the restore is recorded there, so the
 *    deterministic capture job's remount re-apply keeps
 *    working. This module additionally keeps its own restore
 *    record so the liquid q and the clock can be re-applied
 *    alongside (reapplyLastRestoredCheckpoint).
 *
 * Refusal discipline (never drop state silently):
 *  - Save refuses, with a reason, while any live state the
 *    format cannot carry is in play: the CFL controller's
 *    history (its previous count / cool-down flag have no
 *    section), the WP12 adaptive controller's pending dt,
 *    a restarted spawn epoch or an active spawn envelope
 *    (the epoch offset / envelope clock have no section),
 *    attribute passes whose per-particle state the bridge
 *    does not extract, and the WebGPU route (its targets are
 *    never advanced by the WebGL readback path, so a capture
 *    would silently read a frozen state).
 *  - Restore refuses, with a reason, on a particle-count
 *    mismatch, on sections this bridge does not restore
 *    (MPM / FLIP / XPBD — present sections are never dropped
 *    silently), on a partial posture attribute set, and on
 *    the WebGPU route (the initial-state applier's own
 *    refusal, restated here before anything is written).
 */

import {
  BAKE_V21_PRODUCT_DFSH_WARM_START_MODE,
  createBakeV21CheckpointMeta,
  parseBakeV21Checkpoint,
  serializeBakeV21Checkpoint,
  bakeV21CheckpointSerializedLength,
  type BakeV21Checkpoint,
} from './bakeV21Checkpoint';
import { LIQUID_SPACING_PER_SUPPORT } from './gpgpuLiquid';
import { canvasRecoveryReapplyBlockReason } from './gpgpuCanvasRecovery';
import {
  applyInitialDataAsInitialState,
  type InitialStateResult,
} from './gpgpuInitialState';
import type { GpgpuInitialData } from './gpgpuInitialData';

/** Extra attribute carrying the velocity texture's w lane
 *  (the Kuramoto phase). The state-cache formats seed this
 *  lane with 0; the checkpoint carries it so a resume does
 *  not restart the phase field. */
export const CHECKPOINT_EXTRA_KURAMOTO_PHASE = 'kuramotoPhase';
/** Posture extras: the orientation quaternion split into
 *  four scalar lanes, the format's only posture carriage
 *  (handover §3). Whole-or-absent, like the v2 driver. */
export const CHECKPOINT_EXTRA_ORIENT = ['orientX', 'orientY', 'orientZ', 'orientW'] as const;

/** PRNG section algorithm label. The live GPU solver has no
 *  counter-based PRNG state at all — its randomness is the
 *  stateless dmHash11 hash family — so the section records
 *  exactly that, with the configured seed and zero counters
 *  (placement sheet §5). */
export const CHECKPOINT_PRNG_ALGORITHM = 'stateless-dmhash11';

/** One live frame as the extraction path reads it: the same
 *  readback pair the state cache's frame provider publishes
 *  (positions RGBA = xyz + age, velocities RGBA = xyz +
 *  Kuramoto phase), plus the posture target's contents while
 *  the Orient channel stands. */
export interface CheckpointFrameSnapshot {
  texSize: number;
  positions: Float32Array;
  velocities: Float32Array;
  orientations?: Float32Array | null;
}

/** Everything the save-side refusal rules and the meta
 *  section need from the live configuration, resolved by the
 *  scene at call time (the panel / diag callers never see a
 *  stale config). */
export interface CheckpointSaveContext {
  liveRules: boolean;
  route: 'webgl' | 'webgpu';
  seed: number;
  ageMax: number;
  sphRadius: number;
  cflEnabled: boolean;
  adaptiveEnabled: boolean;
  spawnEpochRestarted: boolean;
  spawnEnvelopeEnabled: boolean;
  /** Names of active per-particle attribute channels whose
   *  state this bridge does not extract (attribute passes,
   *  aux pools). Non-empty refuses the save. */
  unextractableAttributes: string[];
  recipeHash: string;
  envFingerprint: string;
}

/** The live ports the scene registers. All reads/writes are
 *  frame-boundary operations: callers invoke save/restore
 *  between frames, never inside a step. */
export interface CheckpointLiveHooks {
  captureFrame(): CheckpointFrameSnapshot | { error: string };
  /** The liquid pass's parked q fields from stateB's current
   *  read side; null while no liquid pass stands. */
  readLiquidQ(): { qDen: Float32Array; qDiv: Float32Array } | null;
  hasLiquidPass(): boolean;
  /** Writes q back through the pass's restore port (which
   *  also marks the solver state as started). False only
   *  when no pass stands. */
  injectLiquidQ(qDen: Float32Array, qDiv: Float32Array): boolean;
  /** Stand the liquid pass now, if the scene's config has
   *  the solver enabled and no pass stands yet. The pass
   *  otherwise stands lazily inside the first frame that
   *  runs the solver, so a restore landing at a frame
   *  boundary before that frame (a capture job's
   *  onSceneReady right after a remount) finds nowhere for
   *  the q to go. Constructing early builds exactly what
   *  the first solver frame would build; the restore port
   *  then parks the q before that frame's run(), whose
   *  seeding preserves it by contract. Returns whether a
   *  pass stands afterwards. Optional: a scene that cannot
   *  construct early omits it, and restores then keep the
   *  plain refusal below. */
  ensureLiquidPass?: () => boolean;
  getTexSize(): number;
  getSimTimeSec(): number;
  setSimTimeSec(value: number): void;
  getSaveContext(): CheckpointSaveContext;
}

/** Deterministic JSON with recursively sorted object keys —
 *  the input discipline for the provenance hashes below. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

/** FNV-1a 32-bit, hex. Provenance hashing only (the format's
 *  recipeHash / envFingerprint are descriptive fields; no
 *  refusal hangs on them). */
export function fnv1a32Hex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** recipeHash: a fingerprint of the full configuration the
 *  checkpoint was taken under (any config change moves it). */
export function checkpointRecipeHash(config: unknown): string {
  return fnv1a32Hex(stableStringify(config));
}

/** envFingerprint: the environment the format's consumer
 *  needs to recognise — this bridge, the WebGL route and the
 *  pool width. */
export function checkpointEnvFingerprint(texSize: number): string {
  return fnv1a32Hex(`bake-v21-checkpoint|gpgpuCheckpointBridge|webgl|texSize=${texSize}`);
}

function liveRefusal(action: '保存' | '復元'): string {
  return `ライブルールが有効な間はチェックポイントを${action}できません（状態・群・滞在時間は保存形式に含まれません）。捕食・ライフサイクルを含むライブルールを無効にしてから${action}してください。`;
}

/**
 * The save-side refusal rules (placement sheet §6). Returns
 * the reason to show, or null when the live state is fully
 * carried by the format. Pure — the scene supplies the
 * resolved context.
 */
export function evaluateCheckpointSaveRefusal(ctx: CheckpointSaveContext): string | null {
  if (ctx.route === 'webgpu') {
    return 'WebGPU 経路ではチェックポイントを保存できません（WebGL 側の読み戻し対象は WebGPU 経路では進まないため、凍結した状態を黙って保存することになります）。WebGL 経路に切り替えてお試しください。';
  }
  if (ctx.cflEnabled) {
    return 'CFL 制御が有効な間はチェックポイントを保存できません（CFL の前回サブステップ数とクールダウン状態はチェックポイント形式に欄がありません）。CFL 制御を無効にしてから保存してください。';
  }
  if (ctx.adaptiveEnabled) {
    return '液体の適応制御（時間刻み適応）が有効な間はチェックポイントを保存できません（適応制御の次回 dt 保留値はチェックポイント形式に欄がありません）。適応制御を無効にしてから保存してください。';
  }
  if (ctx.spawnEpochRestarted) {
    return 'スポーンエポックが再設定済みの間はチェックポイントを保存できません（エポック開始時刻のずれはチェックポイント形式に欄がありません）。';
  }
  if (ctx.spawnEnvelopeEnabled) {
    return 'スポーンエンベロープが有効な間はチェックポイントを保存できません（エンベロープの蓄積時計はチェックポイント形式に欄がありません）。エンベロープを無効にしてから保存してください。';
  }
  if (ctx.liveRules) return liveRefusal('保存');
  if (ctx.unextractableAttributes.length > 0) {
    return `有効な属性（${ctx.unextractableAttributes.join('、')}）の状態はチェックポイントに抽出できないため、保存できません。その属性を無効にしてから保存してください。`;
  }
  return null;
}

export interface CheckpointLiveStateInput {
  snapshot: CheckpointFrameSnapshot;
  /** stateB read side's .y / .z; null while no liquid pass
   *  stands (the dfsph section is then written zeroed — the
   *  product mode is 'stored', whose section is mandatory). */
  qDen: Float32Array | null;
  qDiv: Float32Array | null;
  simTimeSec: number;
  dtPrev: number;
  frameIndex: number;
  totalSubsteps: number;
  seed: number;
  ageMax: number;
  sphRadius: number;
  recipeHash: string;
  envFingerprint: string;
}

/**
 * Live arrays → checkpoint object (pure). life is filled
 * with the configured ageMax and mass / volume with the
 * solver's own lattice derivation (spacing = 0.4 · h,
 * mass = spacing³, volume = spacing³ — the paper twin's
 * values, lib/gpgpuLiquid.ts), because the live pool carries
 * neither lane as state (design investigation §9.4: derive
 * and fill). Throws on a length mismatch — callers treat a
 * throw as a failed save with the message as the reason.
 */
export function buildCheckpointFromLiveState(input: CheckpointLiveStateInput): BakeV21Checkpoint {
  const { snapshot } = input;
  const count = snapshot.texSize * snapshot.texSize;
  if (snapshot.positions.length !== count * 4 || snapshot.velocities.length !== count * 4) {
    throw new Error(`ライブ状態の長さ（位置 ${snapshot.positions.length} / 速度 ${snapshot.velocities.length}）が粒子数（${count}）と一致しません。`);
  }
  if (input.qDen !== null && input.qDen.length !== count) {
    throw new Error(`q_den の長さ（${input.qDen.length}）が粒子数（${count}）と一致しません。`);
  }
  if (input.qDiv !== null && input.qDiv.length !== count) {
    throw new Error(`q_div の長さ（${input.qDiv.length}）が粒子数（${count}）と一致しません。`);
  }
  const position = new Float32Array(count * 3);
  const velocity = new Float32Array(count * 3);
  const age = new Float32Array(count);
  const phase = new Float32Array(count);
  const particleId = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    position[i * 3] = snapshot.positions[i * 4];
    position[i * 3 + 1] = snapshot.positions[i * 4 + 1];
    position[i * 3 + 2] = snapshot.positions[i * 4 + 2];
    age[i] = snapshot.positions[i * 4 + 3];
    velocity[i * 3] = snapshot.velocities[i * 4];
    velocity[i * 3 + 1] = snapshot.velocities[i * 4 + 1];
    velocity[i * 3 + 2] = snapshot.velocities[i * 4 + 2];
    phase[i] = snapshot.velocities[i * 4 + 3];
    particleId[i] = i;
  }
  const extras: Record<string, Float32Array> = {
    [CHECKPOINT_EXTRA_KURAMOTO_PHASE]: phase,
  };
  const orientations = snapshot.orientations ?? null;
  if (orientations !== null) {
    if (orientations.length !== count * 4) {
      throw new Error(`姿勢データの長さ（${orientations.length}）が粒子数（${count}）と一致しません。`);
    }
    for (let lane = 0; lane < 4; lane++) {
      const values = new Float32Array(count);
      for (let i = 0; i < count; i++) values[i] = orientations[i * 4 + lane];
      extras[CHECKPOINT_EXTRA_ORIENT[lane]] = values;
    }
  }
  const spacing = LIQUID_SPACING_PER_SUPPORT * Math.max(0.001, input.sphRadius);
  const cellVolume = spacing * spacing * spacing;
  const life = new Float32Array(count).fill(Math.max(0, input.ageMax));
  const mass = new Float32Array(count).fill(cellVolume);
  const volume = new Float32Array(count).fill(cellVolume);
  return {
    meta: createBakeV21CheckpointMeta({
      frameIndex: input.frameIndex,
      totalSubsteps: input.totalSubsteps,
      simTimeSec: input.simTimeSec,
      dtPrev: input.dtPrev,
      substepResidualTime: 0,
      recipeHash: input.recipeHash,
      envFingerprint: input.envFingerprint,
      dfsphWarmStartMode: BAKE_V21_PRODUCT_DFSH_WARM_START_MODE,
    }),
    prng: {
      algorithm: CHECKPOINT_PRNG_ALGORITHM,
      seed: input.seed >>> 0,
      counterHi: 0,
      counterLo: 0,
    },
    particles: {
      count,
      particleId,
      position,
      velocity,
      age,
      life,
      mass,
      volume,
      extra: extras,
    },
    solvers: {
      dfsph: {
        kappa: input.qDen ? input.qDen.slice() : new Float32Array(count),
        kappaV: input.qDiv ? input.qDiv.slice() : new Float32Array(count),
      },
    },
  };
}

/** Section names present in a checkpoint, in file order —
 *  what the panel lists and the summary reports. */
export function describeCheckpointSections(ckpt: BakeV21Checkpoint): string[] {
  const sections = ['meta', 'prng', 'particles'];
  if (ckpt.solvers.dfsph) sections.push('dfsph');
  if (ckpt.solvers.mpm) sections.push('mpm');
  if (ckpt.solvers.flip) sections.push('flip');
  if (ckpt.solvers.xpbd) sections.push('xpbd');
  return sections;
}

export interface CheckpointSummary {
  frameIndex: number;
  totalSubsteps: number;
  simTimeSec: number;
  particleCount: number;
  byteLength: number;
  sections: string[];
  hasOrientation: boolean;
  warmStartMode: BakeV21Checkpoint['meta']['dfsphWarmStartMode'];
}

export function summarizeCheckpoint(ckpt: BakeV21Checkpoint, byteLength: number): CheckpointSummary {
  const extra = ckpt.particles.extra ?? {};
  return {
    frameIndex: ckpt.meta.frameIndex,
    totalSubsteps: ckpt.meta.totalSubsteps,
    simTimeSec: ckpt.meta.simTimeSec,
    particleCount: ckpt.particles.count,
    byteLength,
    sections: describeCheckpointSections(ckpt),
    hasOrientation: CHECKPOINT_EXTRA_ORIENT.every((name) => !!extra[name]),
    warmStartMode: ckpt.meta.dfsphWarmStartMode,
  };
}

export interface CheckpointRestorePlan {
  initialData: GpgpuInitialData;
  /** The dfsph section's arrays (kappa → q_den, kappaV →
   *  q_div). Always present in a plan: a
   *  'zeroed-at-boundary' checkpoint parses to zero-filled
   *  arrays, and a missing section under that mode plans
   *  as zeros too. */
  qDen: Float32Array;
  qDiv: Float32Array;
  /** True when both q arrays are entirely zero — the
   *  orchestration may then restore into a scene with no
   *  liquid pass standing (nothing would be lost); a
   *  non-zero q with nowhere to go refuses instead. */
  qAllZero: boolean;
  simTimeSec: number;
  frameIndex: number;
  totalSubsteps: number;
  dtPrev: number;
}

export type CheckpointRestorePlanResult =
  | { ok: true; plan: CheckpointRestorePlan }
  | { ok: false; error: string };

/**
 * Checkpoint object → restore plan (pure): every refusal is
 * decided here, before anything is written anywhere.
 */
export function planCheckpointRestore(
  ckpt: BakeV21Checkpoint,
  env: { texSize: number; liveRules?: boolean; route: 'webgl' | 'webgpu' },
): CheckpointRestorePlanResult {
  if (env.route === 'webgpu') {
    return {
      ok: false,
      error: 'WebGPU 経路ではチェックポイントの復元は未対応です（WebGPU 側の状態はベイクから別途シードされるため、WebGL 側への書き込みでは再開できません）。WebGL 経路に切り替えてお試しください。',
    };
  }
  if (env.liveRules) return { ok: false, error: liveRefusal('復元') };
  const count = env.texSize * env.texSize;
  const { particles } = ckpt;
  if (
    particles.count !== count ||
    particles.position.length !== count * 3 ||
    particles.velocity.length !== count * 3 ||
    particles.age.length !== count ||
    particles.particleId.length !== count
  ) {
    return {
      ok: false,
      error: `チェックポイントの粒子数（${particles.count}）が現在のプール（${count}）と一致しないため、復元できません。粒子数のリサンプルはしません。`,
    };
  }
  // The parser validates meta numerics for the byte
  // path; this object-level entry point must apply
  // the same rule (REVIEW (iii) S2 #12) — otherwise
  // a hand-built checkpoint's NaN time or negative
  // frame count flows straight into the restored
  // clock. Same rule as lib/bakeV21Checkpoint.ts:
  // frameIndex / totalSubsteps are non-negative
  // integers, the time fields are finite.
  const meta = ckpt.meta;
  if (
    !Number.isInteger(meta.frameIndex) || meta.frameIndex < 0 ||
    !Number.isInteger(meta.totalSubsteps) || meta.totalSubsteps < 0 ||
    !Number.isFinite(meta.simTimeSec) ||
    !Number.isFinite(meta.dtPrev) ||
    !Number.isFinite(meta.substepResidualTime)
  ) {
    return {
      ok: false,
      error: 'チェックポイントの meta の数値フィールドが不正なため、復元できません（frameIndex／totalSubsteps は 0 以上の整数、時刻系は有限数が必要です）。',
    };
  }
  const unsupported: string[] = [];
  if (ckpt.solvers.mpm) unsupported.push('mpm');
  if (ckpt.solvers.flip) unsupported.push('flip');
  if (ckpt.solvers.xpbd) unsupported.push('xpbd');
  if (unsupported.length > 0) {
    return {
      ok: false,
      error: `チェックポイントにはこの復元路が扱わない節（${unsupported.join('、')}）が含まれています。その節の状態を黙って落とすことはしません。`,
    };
  }
  const extra = particles.extra ?? {};
  for (const [name, values] of Object.entries(extra)) {
    if (values.length !== count) {
      return {
        ok: false,
        error: `チェックポイントの追加属性「${name}」の長さ（${values.length}）が粒子数（${count}）と一致しないため、復元できません。`,
      };
    }
  }
  const orientPresent = CHECKPOINT_EXTRA_ORIENT.map((name) => !!extra[name]);
  const orientCount = orientPresent.filter(Boolean).length;
  if (orientCount > 0 && orientCount < 4) {
    return {
      ok: false,
      error: 'チェックポイントの姿勢の追加属性（orientX/Y/Z/W）が不完全なため、復元できません。姿勢を黙って落とすことはしません。',
    };
  }
  const dfsph = ckpt.solvers.dfsph;
  if (!dfsph && ckpt.meta.dfsphWarmStartMode === 'stored') {
    return {
      ok: false,
      error: 'チェックポイントの warm start 方式が "stored" なのに DFSPH 節がありません。',
    };
  }
  if (dfsph && (dfsph.kappa.length !== count || dfsph.kappaV.length !== count)) {
    return {
      ok: false,
      error: `チェックポイントの DFSPH 節の長さ（kappa ${dfsph.kappa.length} / kappaV ${dfsph.kappaV.length}）が粒子数（${count}）と一致しないため、復元できません。`,
    };
  }
  const qDen = dfsph ? dfsph.kappa : new Float32Array(count);
  const qDiv = dfsph ? dfsph.kappaV : new Float32Array(count);
  // Non-finite scan over every array this plan
  // consumes (REVIEW (iii) S2 #12): a NaN/Inf in the
  // positions, velocities, ages, extras or the
  // DFSPH q arrays would otherwise flow straight
  // into the GPU state. particleId is Uint32 and
  // cannot hold a non-finite value; life / mass /
  // volume are not consumed by this plan.
  const consumedArrays: [string, ArrayLike<number>][] = [
    ['position', particles.position],
    ['velocity', particles.velocity],
    ['age', particles.age],
    ...Object.entries(extra).map(([name, values]): [string, ArrayLike<number>] => [`追加属性「${name}」`, values]),
    ...(dfsph ? [['kappa（qDen）', dfsph.kappa], ['kappaV（qDiv）', dfsph.kappaV]] as [string, ArrayLike<number>][] : []),
  ];
  for (const [name, values] of consumedArrays) {
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(values[i])) {
        return {
          ok: false,
          error: `チェックポイントの${name}に有限でない値（NaN／Inf、位置 ${i}）が含まれているため、復元できません。`,
        };
      }
    }
  }
  const posData = new Float32Array(count * 4);
  const velData = new Float32Array(count * 4);
  const phase = extra[CHECKPOINT_EXTRA_KURAMOTO_PHASE];
  for (let i = 0; i < count; i++) {
    posData[i * 4] = particles.position[i * 3];
    posData[i * 4 + 1] = particles.position[i * 3 + 1];
    posData[i * 4 + 2] = particles.position[i * 3 + 2];
    posData[i * 4 + 3] = particles.age[i];
    velData[i * 4] = particles.velocity[i * 3];
    velData[i * 4 + 1] = particles.velocity[i * 3 + 1];
    velData[i * 4 + 2] = particles.velocity[i * 3 + 2];
    // The phase lane the state-cache route seeds with 0 is
    // restored from the checkpoint's extra (0 when absent).
    velData[i * 4 + 3] = phase ? phase[i] : 0;
  }
  const initialData: GpgpuInitialData = { posData, velData };
  if (orientCount === 4) {
    const orientData = new Float32Array(count * 4);
    for (let lane = 0; lane < 4; lane++) {
      const values = extra[CHECKPOINT_EXTRA_ORIENT[lane]];
      for (let i = 0; i < count; i++) orientData[i * 4 + lane] = values[i];
    }
    initialData.orientData = orientData;
  }
  let qAllZero = true;
  for (let i = 0; i < count; i++) {
    if (qDen[i] !== 0 || qDiv[i] !== 0) { qAllZero = false; break; }
  }
  return {
    ok: true,
    plan: {
      initialData,
      qDen,
      qDiv,
      qAllZero,
      simTimeSec: ckpt.meta.simTimeSec,
      frameIndex: ckpt.meta.frameIndex,
      totalSubsteps: ckpt.meta.totalSubsteps,
      dtPrev: ckpt.meta.dtPrev,
    },
  };
}

// ---------------------------------------------------------------------------
// Live registry, frame clock and orchestration
// ---------------------------------------------------------------------------

let liveHooks: CheckpointLiveHooks | null = null;
let clock = { frameIndex: 0, totalSubsteps: 0, dtPrev: 0 };
let lastRestored: { checkpoint: BakeV21Checkpoint; sourceName: string } | null = null;

/** Registered by the scene for its lifetime; returns the
 *  unregister function (the registration pattern of
 *  lib/gpgpuInitialState.ts). */
export function registerCheckpointLiveHooks(hooks: CheckpointLiveHooks): () => void {
  liveHooks = hooks;
  return () => {
    if (liveHooks === hooks) liveHooks = null;
  };
}

export function getCheckpointLiveHooks(): CheckpointLiveHooks | null {
  return liveHooks;
}

/** Frame-boundary note from the scene's step tail: the
 *  bridge counts completed frames and keeps the latest
 *  frame dt for the meta section. */
export function noteCheckpointFrame(dt: number): void {
  clock.frameIndex += 1;
  if (Number.isFinite(dt)) clock.dtPrev = dt;
}

/** Substep note: the liquid pass reports each substep it
 *  runs (one density evaluation per substep), so the count
 *  is the substeps that actually ran, not a plan that a
 *  failed sort supply could have skipped. */
export function noteCheckpointLiquidSubsteps(count: number): void {
  if (Number.isFinite(count) && count > 0) clock.totalSubsteps += Math.floor(count);
}

export function getCheckpointClock(): { frameIndex: number; totalSubsteps: number; dtPrev: number } {
  return { ...clock };
}

/** A fresh mount restarts the sim clock; the scene calls
 *  this alongside so the checkpoint numbering follows. */
export function resetCheckpointClock(): void {
  clock = { frameIndex: 0, totalSubsteps: 0, dtPrev: 0 };
}

export type CheckpointSaveResult =
  | { ok: true; bytes: Uint8Array; checkpoint: BakeV21Checkpoint; summary: CheckpointSummary }
  | { ok: false; error: string };

/**
 * Save the live state as a checkpoint. Runs at a frame
 * boundary (the caller's invocation point between frames);
 * the extraction reads the last completed frame's targets,
 * exactly like the state cache's capture readback.
 */
export function saveLiveCheckpoint(): CheckpointSaveResult {
  const hooks = liveHooks;
  if (!hooks) {
    return { ok: false, error: 'シーンがまだ立っていないため、チェックポイントを保存できません。' };
  }
  const ctx = hooks.getSaveContext();
  const refusal = evaluateCheckpointSaveRefusal(ctx);
  if (refusal) return { ok: false, error: refusal };
  const snapshot = hooks.captureFrame();
  if ('error' in snapshot) {
    return { ok: false, error: `ライブ状態を読み取れませんでした（${snapshot.error}）。` };
  }
  const q = hooks.readLiquidQ();
  let checkpoint: BakeV21Checkpoint;
  try {
    checkpoint = buildCheckpointFromLiveState({
      snapshot,
      qDen: q ? q.qDen : null,
      qDiv: q ? q.qDiv : null,
      simTimeSec: hooks.getSimTimeSec(),
      dtPrev: clock.dtPrev,
      frameIndex: clock.frameIndex,
      totalSubsteps: clock.totalSubsteps,
      seed: ctx.seed,
      ageMax: ctx.ageMax,
      sphRadius: ctx.sphRadius,
      recipeHash: ctx.recipeHash,
      envFingerprint: ctx.envFingerprint,
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const bytes = serializeBakeV21Checkpoint(checkpoint);
  return { ok: true, bytes, checkpoint, summary: summarizeCheckpoint(checkpoint, bytes.length) };
}

export type CheckpointRestoreResult =
  | { ok: true; summary: CheckpointSummary }
  | { ok: false; error: string };

function restoreCheckpointObject(
  ckpt: BakeV21Checkpoint,
  sourceName: string,
  byteLength: number,
): CheckpointRestoreResult {
  const hooks = liveHooks;
  if (!hooks) {
    return { ok: false, error: 'シーンがまだ立っていないため、チェックポイントを復元できません。' };
  }
  const texSize = hooks.getTexSize();
  const context = hooks.getSaveContext();
  const planned = planCheckpointRestore(ckpt, {
    texSize,
    route: context.route, liveRules: context.liveRules,
  });
  if (!planned.ok) return planned;
  const { plan } = planned;
  // A checkpoint carrying non-zero DFSPH state needs
  // somewhere for the q to go; refuse BEFORE any target is
  // written. An all-zero q (a checkpoint taken without a
  // solver, or a zeroed-at-boundary one) loses nothing by
  // having no pass to land in.
  let liquidStands = hooks.hasLiquidPass();
  if (!liquidStands && !plan.qAllZero) {
    // The pass stands lazily inside the first solver frame;
    // a restore at a frame boundary before that frame (the
    // capture job's onSceneReady after a remount) finds
    // nowhere for the q to go even though the scene IS a
    // liquid scene. Ask the scene to stand the pass first,
    // and refuse only when it cannot (liquid disabled, or
    // no early construction available).
    hooks.ensureLiquidPass?.();
    liquidStands = hooks.hasLiquidPass();
    if (!liquidStands) {
      return {
        ok: false,
        error: 'チェックポイントには DFSPH の継続状態が含まれていますが、現在の場面では液体ソルバが立っていないため、復元できません。液体を有効にしてから復元してください。',
      };
    }
  }
  // Inject the q BEFORE applying the particles
  // (FIX-S2-BRIDGE, review S2 #7): the previous order
  // applied the particle state first, so a failed
  // injection left the scene holding checkpoint particles
  // under the old clock and the old q — a partial
  // application the caller could not undo. The pass's
  // restore port only parks the q in stateB, which the
  // particle apply does not touch, and restores run at a
  // frame boundary, so the order is safe. The previous q
  // is read first so the one remaining failure path
  // (the particle apply refusing after the injection)
  // can put it back.
  const prevQ = liquidStands ? hooks.readLiquidQ() : null;
  if (liquidStands) {
    // Stored values, or zeros for a zeroed-at-boundary
    // checkpoint — injected either way, so a stale q from
    // the pre-restore run cannot leak into the resumed
    // solve.
    if (!hooks.injectLiquidQ(plan.qDen, plan.qDiv)) {
      return {
        ok: false,
        error: '液体の継続状態（q）の注入に失敗したため、復元しませんでした（粒子状態は変更していません）。',
      };
    }
  }
  const applied: InitialStateResult = applyInitialDataAsInitialState({
    texSize,
    frameIndex: plan.frameIndex,
    initialData: plan.initialData,
  });
  if (!applied.ok) {
    if (liquidStands && prevQ) {
      // Roll the q back: the restore is refused, so the
      // parked state must remain the pre-restore one.
      hooks.injectLiquidQ(prevQ.qDen, prevQ.qDiv);
    }
    return applied;
  }
  hooks.setSimTimeSec(plan.simTimeSec);
  clock = {
    frameIndex: plan.frameIndex,
    totalSubsteps: plan.totalSubsteps,
    dtPrev: plan.dtPrev,
  };
  lastRestored = { checkpoint: ckpt, sourceName };
  return { ok: true, summary: summarizeCheckpoint(ckpt, byteLength) };
}

/**
 * Restore a checkpoint from its serialized bytes. The
 * particle count is verified STRUCTURALLY by the parser
 * (MED-02): every per-particle section's length is an exact
 * function of the count, so a file written for a different
 * count fails to parse at this pool's count, and the meta
 * fields that flow into the live clock are validated on the
 * way in. The previous byte-exact re-serialization check is
 * gone: it rejected valid files whose section order differed
 * from the serializer's, and reported them as count
 * mismatches. (Hand-built objects go through
 * restoreCheckpointObject, whose plan carries its own count
 * check.)
 */
export function restoreLiveCheckpoint(bytes: Uint8Array, sourceName = 'checkpoint'): CheckpointRestoreResult {
  const hooks = liveHooks;
  if (!hooks) {
    return { ok: false, error: 'シーンがまだ立っていないため、チェックポイントを復元できません。' };
  }
  const texSize = hooks.getTexSize();
  const parsed = parseBakeV21Checkpoint(bytes, texSize * texSize);
  if (!parsed.ok) {
    if (parsed.code === 'count-mismatch') {
      return {
        ok: false,
        error: `チェックポイントの粒子数が現在のプール（${texSize * texSize}）と一致しないため、復元できません。粒子数のリサンプルはしません。`,
      };
    }
    return { ok: false, error: `チェックポイントを読み取れませんでした: ${parsed.error}` };
  }
  return restoreCheckpointObject(parsed.checkpoint, sourceName, bytes.length);
}

/** The bridge's own restore record (the initial-state store
 *  keeps the particle half; this keeps the whole checkpoint
 *  so the liquid q and the clock can be re-applied too). */
export function getLastRestoredCheckpoint(): { checkpoint: BakeV21Checkpoint; sourceName: string } | null {
  return lastRestored;
}

/** Re-apply the last restored checkpoint against the current
 *  live hooks — the deterministic capture job's remount case,
 *  mirroring reapplyLastAppliedInitialState for the particle
 *  half. Null when nothing was restored yet. */
export function reapplyLastRestoredCheckpoint(): CheckpointRestoreResult | null {
  // Canvas-remount recovery gate (FIX-GS16-RECOVERY-U2-REBUILD,
  // placements 1-2): while the second stage waits for the new
  // generation's C08, the live hooks still belong to the
  // retired generation — refuse with the reason instead of
  // restoring into them. lastRestored itself is untouched.
  const recoveryBlock = canvasRecoveryReapplyBlockReason();
  if (recoveryBlock) return { ok: false, error: recoveryBlock };
  if (!lastRestored) return null;
  return restoreCheckpointObject(
    lastRestored.checkpoint,
    lastRestored.sourceName,
    bakeV21CheckpointSerializedLength(lastRestored.checkpoint),
  );
}
