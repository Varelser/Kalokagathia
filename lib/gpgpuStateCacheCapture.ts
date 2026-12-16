import {
  renderDeterministicSequence,
  resolveWarmupFrames,
  MAX_DETERMINISTIC_FRAMES,
  type DeterministicRenderJob,
  type DeterministicRenderProgress,
} from './deterministicRender';
import {
  assembleStateCache,
  decodeStateCacheFrames,
  encodeStateCacheFrames,
  parseStateCacheManifest,
  serializeStateCacheManifest,
  stateCacheExportAllowed,
  STATE_CACHE_MAX_FRAMES,
  type StateCacheData,
  type StateCacheFrameInput,
  type StateCacheResult,
} from './gpgpuStateCache';
import {
  assembleStateCacheV2,
  decodeStateCacheFramesV2,
  encodeStateCacheFramesV2,
  parseStateCacheManifestV2,
  serializeStateCacheManifestV2,
  STATE_CACHE_FORMAT_V2,
  STATE_CACHE_V1_FORMAT,
  type StateCacheAttributeDecl,
  type StateCacheDataV2,
  type StateCacheProvenance,
  type StateCacheResultV2,
} from './gpgpuStateCacheV2';
import {
  getLastAppliedInitialState,
  getStateCacheInitialStateApplier,
  reapplyLastAppliedInitialState,
} from './gpgpuInitialState';
import { reapplyLastRestoredCheckpoint } from './gpgpuCheckpointBridge';
import {
  assembleBakeV21,
  deriveBakeV21ActivityIntervals,
  parseBakeV21Manifest,
  BAKE_FORMAT_VERSION_V21,
  type BakeV21ActivitySpec,
  type BakeV21EventKeyDeclaration,
  type BakeV21EventKeyReason,
  type BakeV21FrameInput,
  type BakeV21Manifest,
  type BakeV21Result,
} from './gpgpuStateCacheV21';
import {
  memoryChunkSource,
  readBakeV21ActivityChunk,
  writeBakeV21ActivityChunk,
  writeBakeV21Chunks,
  BAKE_V21_ACTIVITY_FILE_NAME,
  type BakeV21ChunkSource,
} from './bakeV21Chunks';
import { bakeChunkFileName } from './bakeV21Opfs';

/**
 * Simulation state cache — the CAPTURE wiring (Grammar 2.0
 * stage 3, slice S0 wiring). lib/gpgpuStateCache.ts is the
 * format (assembly / validation / playback / conversion);
 * this module is everything that connects the format to the
 * live app:
 *
 * - A frame-provider registry. The GPGPU system
 *   (components/sceneGpgpuSystem.tsx) registers a provider
 *   that snapshots the CURRENT frame through the existing
 *   readback plumbing — the same readRenderTargetPixels
 *   positions + readbackParticleVelocities pair the ?diag=1
 *   hook's captureParticlesRaw uses. No new readback route
 *   is created (STAGE3_DESIGN 判断2). ETC-DIAG closed the
 *   WebGPU half of the stage-2 caveat: on the WebGPU route
 *   the provider now serves the compute state's own
 *   diagnostic snapshot pair (awaited per frame, so the
 *   provider may return a promise) and refuses when no pair
 *   completes, instead of reading the WebGL-shaped targets
 *   the simulation never advances there.
 * - A capture session: the pure collector that validates
 *   each snapshot (consistent texSize, full count x 4
 *   buffers, declared attributes present) and hands the
 *   finished frame list to assembleStateCache. The 'age'
 *   attribute, when declared, is derived from the position
 *   buffer's w lane — the same lane the PLY export reads
 *   as age (lib/pointCloudExport.ts).
 * - The capture job driver: a deterministic render job
 *   (fixed timestep, scene remount, clock reset — the
 *   DeterministicRenderManager's envelope) whose per-step
 *   hook (DeterministicRenderJob.onSimFrame) pulls one
 *   provider snapshot per captured frame. The PNG sequence
 *   the manager also produces is discarded part by part
 *   through onPart; it is the price of reusing the stepped
 *   render, and the UI says so.
 * - The v2 save wiring (bake layer v2): when the provider
 *   snapshots carry the Orient pass's accumulated posture
 *   (snapshot.orientations, read from the pass's published
 *   current target — the same target the diag hook's
 *   captureOrientStats reads), the session collects the
 *   channel whole and finishStateCacheCaptureV2 assembles
 *   the v2 format (lib/gpgpuStateCacheV2.ts) with declared
 *   attribute sources and provenance. The v1 path above is
 *   unchanged: a capture whose snapshots carry no posture
 *   assembles and saves exactly as before, and the panel
 *   chooses the v2 job only while the Orient channel is
 *   enabled in the config. A channel that appears or
 *   vanishes mid-capture is refused — the v2 format accepts
 *   an orientation channel only whole, and nothing is
 *   filled in here either.
 * - The liquid q channel (BK-RF-FIX): when the provider
 *   snapshots carry the liquid solver's parked q
 *   (snapshot.liquidQ, read from stateB's current read side
 *   — the same target the checkpoint bridge's readLiquidQ
 *   reads), the session collects the channel whole under
 *   the orientation channel's discipline and the v1 finish
 *   stores it in the v1 format's liquid q channel, so a
 *   resume through the v1 apply driver can hand the solver
 *   its parked state back. A channel that appears or
 *   vanishes mid-capture is refused. The v2 / v2.1 finishes
 *   ignore the channel (their formats carry none yet), the
 *   same asymmetry as the v1 finish ignoring posture.
 * - The v2 valid-count thinning (A-5 follow-up b): the job
 *   args may carry validCount — the scene's authored particle
 *   count (the panel passes min(gpgpuCount, texSize^2), the
 *   applyLodPolicy draw count) — which the session hands to
 *   the v2 assembly so the saved file stores only the valid
 *   leading particles per channel. The v1 finish ignores it:
 *   the v1 format has no thinning and its path is unchanged.
 * - The initial-state carry-over (bake A-2 premise fix):
 *   when an initial state was applied to the live sim
 *   before the job (lib/gpgpuInitialState.ts records it),
 *   the job re-applies it into its own fresh mount via the
 *   job's onSceneReady hook, so a resume capture starts
 *   from the applied state instead of the config-seed bake
 *   the remount produced. Without a record the job is the
 *   exact legacy take.
 * - The file pair: manifest JSON + one binary blob, named
 *   after this module's constants, loadable through
 *   loadStateCacheFromFiles with the format's refusal
 *   discipline (nothing is filled in or decimated). The
 *   v2 pair loads through loadStateCacheFromFilesV2; the
 *   panel dispatches on detectStateCacheFormat so each
 *   format reaches its own loader (the v1 loader still
 *   refuses a v2 pair itself — no forward compatibility
 *   inside either loader).
 * - The edition gate, in ONE place (杉 decision,
 *   STAGE3_DESIGN §4.5-3): the panel's isPublicLibrary flag
 *   (LIBRARY_SCOPE, lib/appStateLibrary.ts) maps to the
 *   edition string stateCacheExportAllowed consumes, and
 *   the capture driver refuses up front when the edition
 *   disallows export. Loading / playback are not gated
 *   here — they follow the point-cache section's existing
 *   public-build convention in the panel.
 */

/* ---------------- frame provider registry ---------------- */

export interface StateCacheFrameSnapshot {
  texSize: number;
  /** count x 4 readback buffer (xyz + age in w). */
  positions: Float32Array;
  /** count x 4 readback buffer (xyz + phase in w). */
  velocities: Float32Array;
  attributes?: Record<string, Float32Array>;
  /** count x 4 accumulated posture (quaternion x, y, z, w —
   *  the Orient render target's shape verbatim, the order
   *  the v2 format stores). Present only while the Orient
   *  channel stands; the v1 finish ignores it, the v2
   *  finish requires it on EVERY frame or on none. */
  orientations?: Float32Array;
  /** count x 2 parked liquid q (q_den, q_div interleaved —
   *  the DFSPH solver's frame-crossing state, read from
   *  stateB's y / z lanes). Present only while the liquid
   *  pass stands; the v1 finish requires it on EVERY frame
   *  or on none and stores it as the format's liquid q
   *  channel (BK-RF-FIX), the v2 / v2.1 finishes ignore it
   *  (their formats carry no such channel yet). */
  liquidQ?: Float32Array;
}

export type StateCacheFrameProvider = () =>
  | StateCacheFrameSnapshot
  | { error: string }
  | null
  | Promise<StateCacheFrameSnapshot | { error: string } | null>;

let provider: StateCacheFrameProvider | null = null;

/** Register the live system's frame provider (mirrors
 *  registerDeterministicRenderHandler). Returns an
 *  unregister function. */
export function registerStateCacheFrameProvider(
  next: StateCacheFrameProvider,
): () => void {
  provider = next;
  return () => {
    if (provider === next) provider = null;
  };
}

export function getStateCacheFrameProvider(): StateCacheFrameProvider | null {
  return provider;
}

/* ---------------- edition gate (single place) ---------------- */

/** Map the panel's public-library flag onto the edition
 *  vocabulary of stateCacheExportAllowed. */
export function stateCacheEditionForPublicLibrary(isPublicLibrary: boolean): string {
  return isPublicLibrary ? 'public' : 'full';
}

/* ---------------- capture plan ---------------- */

export interface StateCacheCapturePlan {
  fps: number;
  frames: number;
  warmupFrames: number;
}

export type StateCacheCapturePlanResult =
  | { ok: true; plan: StateCacheCapturePlan }
  | { ok: false; error: string };

/** Validate a capture request before any job starts. The
 *  frame cap is the tighter of the format cap and the
 *  deterministic renderer's own cap (both 3,600 today). */
export function planStateCacheCapture(args: {
  fps: number;
  frames: number;
  warmupFrames?: number;
}): StateCacheCapturePlanResult {
  const { fps, frames } = args;
  if (!Number.isFinite(fps) || fps <= 0) {
    return { ok: false, error: '撮影の fps は 0 より大きい数値が必要です。' };
  }
  if (!Number.isInteger(frames) || frames < 1) {
    return { ok: false, error: '撮影のフレーム数は 1 以上の整数が必要です。' };
  }
  const cap = Math.min(STATE_CACHE_MAX_FRAMES, MAX_DETERMINISTIC_FRAMES);
  if (frames > cap) {
    return { ok: false, error: `上限超過のため撮影できません: フレーム数 ${frames} が上限 ${cap} フレームを超えています。` };
  }
  if (args.warmupFrames !== undefined && !Number.isFinite(args.warmupFrames)) {
    return { ok: false, error: 'ウォームアップのフレーム数が不正です。' };
  }
  return {
    ok: true,
    plan: { fps, frames, warmupFrames: resolveWarmupFrames({ fps, frames, warmupFrames: args.warmupFrames }) },
  };
}

/* ---------------- capture session (pure collector) ---------------- */

export interface StateCacheCaptureSession {
  fps: number;
  attributeNames: string[];
  loop: boolean;
  interpolation: 'linear' | 'nearest';
  /** texSize of the first pushed frame; 0 until then. */
  texSize: number;
  frames: StateCacheFrameInput[];
  /** Per-frame posture buffers (count x 4), parallel to
   *  frames; filled only while orientationChannel is true. */
  orientations: Float32Array[];
  /** null until the first pushed frame decides the take's
   *  shape: true = every frame carries posture, false =
   *  none does. A change mid-capture is refused in push —
   *  the v2 format takes the channel whole or not at all. */
  orientationChannel: boolean | null;
  /** Per-frame liquid q buffers (count x 2), parallel to
   *  frames; filled only while liquidQChannel is true. */
  liquidQFrames: Float32Array[];
  /** The liquid q channel's presence, decided by the first
   *  pushed frame under the same whole-or-absent discipline
   *  as the orientation channel: a channel appearing or
   *  vanishing mid-capture is refused in push. */
  liquidQChannel: boolean | null;
  /** Valid-count thinning for the v2 finish (A-5 b): store
   *  only this many leading particles per channel. Undefined
   *  = store the whole pool. Validated by the v2 assembly
   *  against the take's texSize; the v1 finish ignores it. */
  validCount?: number;
  /** Event KEY declarations collected during the take
   *  (#284, U2): frames at which the layer that made the
   *  change confirmed a correspondence break, declared
   *  through declareStateCacheCaptureEventKey. The v2.1
   *  finish merges them with the finish option's own plan
   *  and hands the union to the assembler; the v1 / v2
   *  finishes ignore them. Empty = nothing was declared
   *  during the take. */
  eventKeyFrames: BakeV21EventKeyDeclaration[];
}

export function createStateCacheCaptureSession(args: {
  fps: number;
  attributeNames?: string[];
  loop?: boolean;
  interpolation?: 'linear' | 'nearest';
  validCount?: number;
}): StateCacheCaptureSession {
  return {
    fps: args.fps,
    // The position readback's w lane is the particle age
    // (the PLY export's convention), so 'age' is the one
    // attribute every capture can always supply.
    attributeNames: args.attributeNames ?? ['age'],
    loop: args.loop ?? true,
    interpolation: args.interpolation ?? 'linear',
    texSize: 0,
    frames: [],
    orientations: [],
    orientationChannel: null,
    liquidQFrames: [],
    liquidQChannel: null,
    validCount: args.validCount,
    eventKeyFrames: [],
  };
}

/**
 * Declare an event KEY on a capture session (#284, U2):
 * the layer that confirmed a correspondence break during
 * the take reports the frame at which the break first
 * takes effect. The declaration is only recorded here —
 * the v2.1 finish merges it with the job-side plan and
 * the assembler validates and normalizes the union (a
 * frame outside the finished take, or a plan that reaches
 * the assembler without 'delta' coding, is refused there,
 * never silently dropped). The session itself never
 * derives events from frame values: a break is declared
 * by the layer that made it, or it is not an event.
 */
export function declareStateCacheCaptureEventKey(
  session: StateCacheCaptureSession,
  frame: number,
  reason: BakeV21EventKeyReason = 'correspondence-break',
): { ok: true } | { ok: false; error: string } {
  if (!Number.isInteger(frame) || frame < 0) {
    return { ok: false, error: `事象 KEY のフレームは 0 以上の整数が必要です（${String(frame)}）。` };
  }
  if (reason !== 'correspondence-break') {
    return { ok: false, error: `事象 KEY の reason は "correspondence-break" のみ受理します（${String(reason)}）。` };
  }
  session.eventKeyFrames.push({ frame, reason });
  return { ok: true };
}

export function pushStateCacheCaptureFrame(
  session: StateCacheCaptureSession,
  snapshot: StateCacheFrameSnapshot,
): { ok: true } | { ok: false; error: string } {
  const frameIndex = session.frames.length;
  if (session.frames.length >= STATE_CACHE_MAX_FRAMES) {
    return { ok: false, error: `上限超過のため撮影を続けられません: フレーム数 ${session.frames.length + 1} が上限 ${STATE_CACHE_MAX_FRAMES} フレームを超えています。` };
  }
  if (!Number.isInteger(snapshot.texSize) || snapshot.texSize <= 0) {
    return { ok: false, error: `フレーム ${frameIndex} の texSize が不正です。` };
  }
  if (session.texSize === 0) {
    session.texSize = snapshot.texSize;
  } else if (snapshot.texSize !== session.texSize) {
    return { ok: false, error: `フレーム ${frameIndex} の texSize (${snapshot.texSize}) が撮影開始時 (${session.texSize}) と変わっています。` };
  }
  const count = session.texSize * session.texSize;
  if (snapshot.positions.length !== count * 4 || snapshot.velocities.length !== count * 4) {
    return { ok: false, error: `フレーム ${frameIndex} の読み戻しバッファ長が粒子数と一致しません（位置 ${snapshot.positions.length}／速度 ${snapshot.velocities.length}、期待 ${count * 4}）。` };
  }
  const attributes: Record<string, Float32Array> = {};
  for (const name of session.attributeNames) {
    const supplied = snapshot.attributes?.[name];
    if (supplied) {
      if (supplied.length !== count) {
        return { ok: false, error: `フレーム ${frameIndex} の属性 "${name}" の長さが粒子数と一致しません。` };
      }
      attributes[name] = new Float32Array(supplied);
    } else if (name === 'age') {
      // Derived from the position buffer's w lane — the
      // same lane buildPlyPointCloud exports as age.
      const age = new Float32Array(count);
      for (let i = 0; i < count; i++) age[i] = snapshot.positions[i * 4 + 3];
      attributes[name] = age;
    } else {
      return { ok: false, error: `フレーム ${frameIndex} に属性 "${name}" がありません。` };
    }
  }
  // Orientation channel (bake v2 wiring): the channel's
  // presence is fixed by the first frame of the take. A
  // posture buffer of the wrong length, a channel appearing
  // after an un-oriented start, or a channel vanishing
  // mid-take all refuse the frame with the reason — the
  // v2 assembly accepts posture only as a whole channel,
  // and a partial channel is never padded into one here.
  let orientation: Float32Array | null = null;
  if (snapshot.orientations !== undefined && snapshot.orientations !== null) {
    if (snapshot.orientations.length !== count * 4) {
      return { ok: false, error: `フレーム ${frameIndex} の姿勢バッファ長が粒子数と一致しません（${snapshot.orientations.length}、期待 ${count * 4}）。` };
    }
    if (session.orientationChannel === false) {
      return { ok: false, error: `フレーム ${frameIndex} で姿勢チャンネルが現れました（撮影開始時は無し）。チャンネルの有無は撮影を通して固定です。` };
    }
    session.orientationChannel = true;
    orientation = new Float32Array(snapshot.orientations);
  } else {
    if (session.orientationChannel === true) {
      return { ok: false, error: `フレーム ${frameIndex} で姿勢チャンネルが消えました。姿勢は全フレーム分が揃って初めてチャンネルとして保存できます（補完はしません）。` };
    }
    session.orientationChannel = false;
  }
  // Liquid q channel (BK-RF-FIX): the same whole-or-absent
  // discipline as the orientation channel above. The q pair
  // is the liquid solver's parked state at THIS frame; a
  // take whose solver starts or stops mid-capture cannot
  // carry an honest channel, so the change refuses the
  // frame instead of padding the missing side with zeros.
  let liquidQ: Float32Array | null = null;
  if (snapshot.liquidQ !== undefined && snapshot.liquidQ !== null) {
    if (snapshot.liquidQ.length !== count * 2) {
      return { ok: false, error: `フレーム ${frameIndex} の液体 q バッファ長が粒子数と一致しません（${snapshot.liquidQ.length}、期待 ${count * 2}）。` };
    }
    if (session.liquidQChannel === false) {
      return { ok: false, error: `フレーム ${frameIndex} で液体 q チャンネルが現れました（撮影開始時は無し）。チャンネルの有無は撮影を通して固定です。` };
    }
    session.liquidQChannel = true;
    liquidQ = new Float32Array(snapshot.liquidQ);
  } else {
    if (session.liquidQChannel === true) {
      return { ok: false, error: `フレーム ${frameIndex} で液体 q チャンネルが消えました。q は全フレーム分が揃って初めてチャンネルとして保存できます（補完はしません）。` };
    }
    session.liquidQChannel = false;
  }
  session.frames.push({
    positions: new Float32Array(snapshot.positions),
    velocities: new Float32Array(snapshot.velocities),
    attributes,
  });
  if (orientation) session.orientations.push(orientation);
  if (liquidQ) session.liquidQFrames.push(liquidQ);
  return { ok: true };
}

export function finishStateCacheCapture(session: StateCacheCaptureSession): StateCacheResult {
  if (session.frames.length === 0 || session.texSize === 0) {
    return { ok: false, error: 'キャッシュするフレームがありません。' };
  }
  return assembleStateCache({
    fps: session.fps,
    texSize: session.texSize,
    frames: session.frames,
    attributeNames: session.attributeNames,
    // The liquid q channel rides only when the take carried
    // it whole (BK-RF-FIX); a take without it assembles
    // exactly as before.
    liquidQ: session.liquidQChannel ? session.liquidQFrames : null,
    loop: session.loop,
    interpolation: session.interpolation,
  });
}

/**
 * The v2 finish: assemble the SAME collected session as a
 * v2 cache (assembleStateCacheV2). Attribute declarations
 * are derived from the session's attribute names with their
 * capture-side origins: 'age' is the sim's age lane
 * ('sim-age', the v2 test vocabulary), any other declared
 * attribute is a column the provider read back from the
 * sim ('sim-attribute'). The posture channel is passed
 * only when the take carried it whole; a take without
 * posture assembles as a v2 file that declares no
 * orientation channel. Provenance is mandatory in v2, so
 * the caller supplies it (buildStateCacheCaptureProvenance
 * is the panel-side builder). The session's validCount (when
 * the job carried one) is handed to the assembly for the
 * A-5 thinning; the assembly validates it against the
 * take's pool size and refuses with the reason.
 */
export function finishStateCacheCaptureV2(
  session: StateCacheCaptureSession,
  provenance: StateCacheProvenance,
): StateCacheResultV2 {
  if (session.frames.length === 0 || session.texSize === 0) {
    return { ok: false, error: 'キャッシュするフレームがありません。' };
  }
  const attributeDecls: StateCacheAttributeDecl[] = session.attributeNames.map((name) => ({
    name,
    components: 1,
    source: name.trim().toLowerCase() === 'age' ? 'sim-age' : 'sim-attribute',
  }));
  return assembleStateCacheV2({
    fps: session.fps,
    texSize: session.texSize,
    frames: session.frames,
    attributeDecls,
    orientations: session.orientationChannel ? session.orientations : null,
    provenance,
    loop: session.loop,
    interpolation: session.interpolation,
    validCount: session.validCount,
  });
}

/* ---------------- provenance (v2 save) ---------------- */

/** JSON with recursively sorted object keys, so two equal
 *  settings snapshots hash identically regardless of key
 *  insertion order. Arrays keep their order (it is data). */
function stableStringifyForHash(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const s = JSON.stringify(value);
    return s === undefined ? 'null' : s;
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringifyForHash(v)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringifyForHash(v)}`).join(',')}}`;
}

function fnv1aHex(text: string): string {
  let h = 0x811c9dc5;
  const bytes = new TextEncoder().encode(text);
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return ('0000000' + (h >>> 0).toString(16)).slice(-8);
}

/**
 * Build the provenance a v2 capture is stamped with. The
 * settings hash is FNV-1a over the stable serialization
 * of the settings snapshot the panel hands in (its config
 * object at capture time): any settings change changes
 * the hash, which is exactly what the bake-job merge
 * compares across split parts. The seed is the scene seed
 * the same snapshot carries; the generator is this app.
 */
export function buildStateCacheCaptureProvenance(args: {
  settingsSnapshot: unknown;
  seed: number;
  generatorVersion: string;
}): StateCacheProvenance {
  return {
    settingsHash: fnv1aHex(stableStringifyForHash(args.settingsSnapshot)),
    seed: args.seed,
    generator: 'monosphere',
    generatorVersion: args.generatorVersion,
  };
}

/* ---------------- capture job driver ---------------- */

export interface StateCacheCaptureJobArgs {
  fps: number;
  frames: number;
  warmupFrames?: number;
  /** Edition string for the export gate; omit = full. */
  edition?: string;
  attributeNames?: string[];
  loop?: boolean;
  interpolation?: 'linear' | 'nearest';
  /** Valid-count thinning for the v2 driver (A-5 b): the
   *  scene's authored particle count, stored as the v2
   *  manifest's validCount. The v1 driver ignores it. */
  validCount?: number;
  /** Frame coding for the v2.1 driver (candidate 34
   *  wiring): 'absolute' writes codecVersion 1, 'delta'
   *  writes codecVersion 2. Omit = the assembler's own
   *  default ('absolute'), exactly as before this wiring.
   *  The v1 / v2 drivers ignore it. */
  frameCoding?: 'absolute' | 'delta';
  /** Event KEY plan for the v2.1 driver (#284, U2):
   *  frames the calling layer declares as correspondence
   *  breaks (see BakeV21EventKeyDeclaration). It reaches
   *  the assembler only together with frameCoding
   *  'delta': naming it with 'absolute' (or omitting
   *  frameCoding) makes the v2.1 finish refuse, never
   *  silently drop the plan. An empty array is a
   *  confirmed empty plan, distinct from omitting it.
   *  Declarations made on the session during the take
   *  are merged in by the v2.1 finish. The v1 / v2
   *  drivers ignore it. */
  eventKeyFrames?: readonly BakeV21EventKeyDeclaration[];
}

export interface StateCacheCaptureDeps {
  runSequence?: typeof renderDeterministicSequence;
  getProvider?: () => StateCacheFrameProvider | null;
}

type CaptureSessionRun =
  | { ok: true; session: StateCacheCaptureSession }
  | { ok: false; error: string };

/**
 * The shared take: a deterministic render job whose
 * per-step hook snapshots the sim state once per captured
 * frame into a session. Refusals (bad plan, public
 * edition, no provider, a provider error mid-job, a short
 * take) all return { ok: false, error } with the reason —
 * the job never silently delivers a partial cache. The
 * two public drivers below differ only in how the
 * finished session is assembled (v1 / v2).
 */
async function runCaptureSession(
  args: StateCacheCaptureJobArgs,
  onProgress?: DeterministicRenderProgress,
  deps?: StateCacheCaptureDeps,
): Promise<CaptureSessionRun> {
  if (!stateCacheExportAllowed(args.edition)) {
    return { ok: false, error: '公開版では状態キャッシュの撮影・保存はできません（完全版の機能です）。' };
  }
  const planned = planStateCacheCapture(args);
  if (!planned.ok) return { ok: false, error: planned.error };
  const { plan } = planned;
  const getProvider = deps?.getProvider ?? getStateCacheFrameProvider;
  // Existence is checked up front, but the provider itself
  // is NOT captured here: the deterministic job remounts
  // the scene, and the remounted system registers a NEW
  // provider (sceneGpgpuSystem's effect). A provider
  // captured at job start keeps reading the pre-remount
  // system's render targets, which never advance — every
  // captured frame would be the frozen last live frame
  // (stage 5 gate M1 finding). onSimFrame therefore
  // resolves the CURRENT provider per frame below.
  if (!getProvider()) {
    return { ok: false, error: 'GPGPU 粒子の読み戻しチャネルが接続されていません。GPGPU 系の表示が有効な状態でお試しください。' };
  }
  const session = createStateCacheCaptureSession({
    fps: plan.fps,
    attributeNames: args.attributeNames,
    loop: args.loop,
    interpolation: args.interpolation,
    validCount: args.validCount,
  });
  const job: DeterministicRenderJob = {
    fps: plan.fps,
    frames: plan.frames,
    warmupFrames: plan.warmupFrames,
    // Initial-state carry-over (bake A-2 premise fix): when
    // an initial state was applied to the live sim before
    // this job, the job's remount discards it (fresh runtime,
    // pool re-baked from the config seed). Re-apply the
    // recorded state into the fresh mount — through the
    // CURRENT applier, resolved here after the remount, the
    // same discipline as the per-frame provider below — so
    // the capture actually starts from the applied state.
    // A failed re-apply aborts the job with the reason
    // (runCaptureSession's catch turns it into the refusal);
    // the job never silently photographs a fresh run and
    // calls it a resume. No record = no hook effect at all.
    //
    // Checkpoint carry-over (RealFlow option 4): the
    // particle re-apply above cannot carry a restored
    // checkpoint's solver half — the DFSPH q and the clock
    // live only in the bridge's restore record, and the
    // remount discarded the liquid pass the restore was
    // injected into, so without this the capture restarts
    // the liquid from a fresh seeding while the particles
    // start from the boundary state (remeasure finding,
    // REALFLOW_INITIAL_STATE_RESTART_REMEASURE_RECORD §4).
    // Re-apply the whole checkpoint against the fresh
    // mount, after the particle half, so the checkpoint's
    // full state is what stands. Same refusal discipline:
    // a failed re-apply aborts the job with the reason.
    // No restore record = reapply returns null, no effect.
    onSceneReady: async () => {
      if (getLastAppliedInitialState()) {
        const reapplied = reapplyLastAppliedInitialState(getStateCacheInitialStateApplier());
        if (!reapplied.ok) {
          throw new Error(`適用済み初期状態の撮影ジョブへの引き継ぎに失敗しました: ${reapplied.error}`);
        }
      }
      const reappliedCheckpoint = reapplyLastRestoredCheckpoint();
      if (reappliedCheckpoint && !reappliedCheckpoint.ok) {
        throw new Error(`復元済みチェックポイントの撮影ジョブへの引き継ぎに失敗しました: ${reappliedCheckpoint.error}`);
      }
    },
    onSimFrame: async ({ index }) => {
      const currentProvider = getProvider();
      if (!currentProvider) {
        throw new Error(`フレーム ${index} で読み戻しチャネルが接続されていませんでした。`);
      }
      const snapshot = await currentProvider();
      if (!snapshot) {
        throw new Error(`フレーム ${index} で読み戻しチャネルが応答しませんでした。`);
      }
      if ('error' in snapshot) {
        throw new Error(`フレーム ${index} の読み戻しに失敗しました (${snapshot.error})。`);
      }
      const pushed = pushStateCacheCaptureFrame(session, snapshot);
      if (!pushed.ok) throw new Error(pushed.error);
    },
  };
  const runSequence = deps?.runSequence ?? renderDeterministicSequence;
  try {
    // The PNG parts the stepped render produces are not
    // the product here; onPart discards each as it lands
    // so a long take stays at one part of memory.
    await runSequence(job, onProgress ?? (() => {}), () => {});
  } catch (error) {
    return { ok: false, error: `撮影に失敗しました: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (session.frames.length !== plan.frames) {
    return { ok: false, error: `撮影フレーム数が一致しません（${session.frames.length} フレーム、期待 ${plan.frames} フレーム）。` };
  }
  return { ok: true, session };
}

/** Run one capture and assemble it as a v1 cache — the
 *  original driver, behaviour unchanged (a posture channel
 *  in the snapshots is collected by the session but not
 *  part of the v1 format, exactly as before this wiring). */
export async function runStateCacheCaptureJob(
  args: StateCacheCaptureJobArgs,
  onProgress?: DeterministicRenderProgress,
  deps?: StateCacheCaptureDeps,
): Promise<StateCacheResult> {
  const run = await runCaptureSession(args, onProgress, deps);
  if (!run.ok) return run;
  return finishStateCacheCapture(run.session);
}

/** Run one capture and assemble it as a v2 cache
 *  (assembleStateCacheV2): posture channel when the take
 *  carried it whole, declared attribute sources, and the
 *  caller-supplied provenance the v2 format mandates. */
export async function runStateCacheCaptureJobV2(
  args: StateCacheCaptureJobArgs & { provenance: StateCacheProvenance },
  onProgress?: DeterministicRenderProgress,
  deps?: StateCacheCaptureDeps,
): Promise<StateCacheResultV2> {
  const run = await runCaptureSession(args, onProgress, deps);
  if (!run.ok) return run;
  return finishStateCacheCaptureV2(run.session, args.provenance);
}

/* ---------------- v2.1 finish + driver (bake wiring) ---------------- */

/**
 * The v2.1 finish: assemble the SAME collected session as a
 * v2.1 bake (assembleBakeV21). The session's frames carry
 * the readback shape (count x 4, age in the position w
 * lane); the v2.1 codec stores triplets, so the w lane is
 * stripped here — the age itself rides as the declared
 * 'age' attribute column, exactly as the v2 assembly treats
 * it. Attribute declarations mirror the v2 finish (capture
 * origins: 'age' is 'sim-age', others 'sim-attribute').
 * Posture rides only when the take carried it whole
 * (session.orientationChannel). Codec defaults apply
 * (u16 positions, u48 posture when present, velocity on).
 * With options.deriveActivity the bake additionally
 * carries activity intervals derived from the frames
 * (4D unit 1); without it the bake has no activity info.
 * With options.frameCoding the caller chooses the frame
 * coding the assembler writes ('absolute' = codecVersion
 * 1, 'delta' = codecVersion 2); without it the
 * assembler's own default applies, exactly as before.
 * With options.eventKeyFrames the caller hands in an
 * event KEY plan (#284, U2), which the finish merges
 * with the declarations collected on the session during
 * the take (session.eventKeyFrames) into one plan for
 * the assembler. When neither side names a plan, nothing
 * is passed and the bake is exactly the pre-#284 one; an
 * explicitly empty option plan is passed as an empty
 * plan, which the assembler records as a confirmed
 * empty eventKeys declaration.
 */
export function finishStateCacheCaptureV21(
  session: StateCacheCaptureSession,
  provenance: StateCacheProvenance,
  options?: {
    deriveActivity?: boolean;
    frameCoding?: 'absolute' | 'delta';
    eventKeyFrames?: readonly BakeV21EventKeyDeclaration[];
  },
): BakeV21Result {
  if (session.frames.length === 0 || session.texSize === 0) {
    return { ok: false, error: 'キャッシュするフレームがありません。' };
  }
  const count = session.texSize * session.texSize;
  const stripW = (src: Float32Array): Float32Array => {
    const out = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      out[i * 3] = src[i * 4];
      out[i * 3 + 1] = src[i * 4 + 1];
      out[i * 3 + 2] = src[i * 4 + 2];
    }
    return out;
  };
  const frames: BakeV21FrameInput[] = session.frames.map((frame, f) => ({
    positions: stripW(frame.positions),
    velocities: stripW(frame.velocities),
    attributes: frame.attributes ?? {},
    ...(session.orientationChannel ? { orientations: session.orientations[f] } : {}),
  }));
  const attributeDecls = session.attributeNames.map((name) => ({
    name,
    components: 1 as const,
    source: name.trim().toLowerCase() === 'age' ? 'sim-age' : 'sim-attribute',
  }));
  return assembleBakeV21({
    fps: session.fps,
    texSize: session.texSize,
    frames,
    attributeDecls,
    provenance,
    loop: session.loop,
    interpolation: session.interpolation,
    validCount: session.validCount,
    // Opt-in activity grant (4D unit 1): derived from the
    // assembled frames by the parked-position predicate.
    // Default (option absent) = no activity info, exactly
    // the pre-4D bake.
    ...(options?.deriveActivity
      ? {
          activityIntervals: deriveBakeV21ActivityIntervals(
            frames, session.validCount ?? count,
          ).intervals,
        }
      : {}),
    // Opt-in frame coding (candidate 34 wiring): the
    // choice is passed through only when given, so an
    // omitted choice reaches the assembler exactly as
    // before this wiring (its default resolves to
    // 'absolute' / codecVersion 1).
    ...(options?.frameCoding
      ? { frameCoding: options.frameCoding }
      : {}),
    // Opt-in event KEY plan (#284, U2): the finish
    // option's plan and the declarations the session
    // collected during the take are merged into one
    // plan. When neither side names a plan, nothing is
    // passed and the assembler is called exactly as
    // before this wiring; an explicitly empty option
    // plan still passes, as an empty plan.
    ...(options?.eventKeyFrames !== undefined || session.eventKeyFrames.length > 0
      ? {
          eventKeyFrames: [
            ...(options?.eventKeyFrames ?? []),
            ...session.eventKeyFrames,
          ],
        }
      : {}),
  });
}

/** Run one capture and assemble it as a v2.1 bake — the
 *  third driver beside the v1 / v2 ones, sharing the take. */
export async function runStateCacheCaptureJobV21(
  args: StateCacheCaptureJobArgs & { provenance: StateCacheProvenance; deriveActivity?: boolean },
  onProgress?: DeterministicRenderProgress,
  deps?: StateCacheCaptureDeps,
): Promise<BakeV21Result> {
  const run = await runCaptureSession(args, onProgress, deps);
  if (!run.ok) return run;
  return finishStateCacheCaptureV21(run.session, args.provenance, {
    deriveActivity: args.deriveActivity,
    frameCoding: args.frameCoding,
    eventKeyFrames: args.eventKeyFrames,
  });
}

/* ---------------- file pair (save / load) ---------------- */

export const STATE_CACHE_MANIFEST_FILENAME = 'monosphere-state-cache.json';
export const STATE_CACHE_FRAMES_FILENAME = 'monosphere-state-cache.bin';

export interface StateCacheFiles {
  manifestFileName: string;
  manifestText: string;
  framesFileName: string;
  framesBuffer: ArrayBuffer;
}

export function buildStateCacheFiles(cache: StateCacheData): StateCacheFiles {
  return {
    manifestFileName: STATE_CACHE_MANIFEST_FILENAME,
    manifestText: serializeStateCacheManifest(cache),
    framesFileName: STATE_CACHE_FRAMES_FILENAME,
    framesBuffer: encodeStateCacheFrames(cache),
  };
}

/** The v2 file pair: same file names as v1 (the manifest's
 *  format field is what distinguishes them), serialized
 *  through the v2 writer. The v1 loader refuses a v2 pair
 *  with its format-mismatch reason — the format's designed
 *  no-forward-compatibility, unchanged by this wiring; the
 *  panel dispatches on detectStateCacheFormat below so a
 *  v2 pair reaches loadStateCacheFromFilesV2 instead. */
export function buildStateCacheFilesV2(cache: StateCacheDataV2): StateCacheFiles {
  return {
    manifestFileName: STATE_CACHE_MANIFEST_FILENAME,
    manifestText: serializeStateCacheManifestV2(cache),
    framesFileName: STATE_CACHE_FRAMES_FILENAME,
    framesBuffer: encodeStateCacheFramesV2(cache),
  };
}

/** Frames per chunk file in a v2.1 file save. */
export const BAKE_V21_FILES_FRAMES_PER_CHUNK = 60;

export interface StateCacheFilesV21 {
  manifestFileName: string;
  manifestText: string;
  /** Chunk files in index order (chunk_0000.bin, ...). */
  chunkFiles: { fileName: string; bytes: Uint8Array }[];
  /** Activity chunk file (activity.bin), present only when
   *  the bake carries activity info (4D unit 1). */
  activityFile?: { fileName: string; bytes: Uint8Array };
}

/**
 * The v2.1 file set: the same manifest file name as v1/v2
 * (the manifest's formatVersion field is what distinguishes
 * it) plus one chunk file per chunk, named as the OPFS
 * store names them. The chunked container is the point of
 * the format — a v2.1 save is never flattened into one .bin.
 * When the caller passes activity data (and the manifest
 * declares it), the set additionally carries the activity
 * chunk as activity.bin; a manifest that declares activity
 * without the data is a programming error and throws.
 */
export function buildStateCacheFilesV21(
  manifest: BakeV21Manifest,
  binary: ArrayBuffer,
  framesPerChunk: number = BAKE_V21_FILES_FRAMES_PER_CHUNK,
  activity?: BakeV21ActivitySpec,
): StateCacheFilesV21 {
  if (manifest.activity && !activity) {
    throw new Error('マニフェストが activity を宣言していますが、区間データが渡されていません。');
  }
  const chunks = writeBakeV21Chunks(manifest, binary, framesPerChunk);
  return {
    manifestFileName: STATE_CACHE_MANIFEST_FILENAME,
    manifestText: JSON.stringify(manifest, null, 2),
    chunkFiles: chunks.map((bytes, i) => ({ fileName: bakeChunkFileName(i), bytes })),
    ...(activity
      ? {
          activityFile: {
            fileName: BAKE_V21_ACTIVITY_FILE_NAME,
            bytes: writeBakeV21ActivityChunk(manifest, activity),
          },
        }
      : {}),
  };
}

/**
 * Load a state cache from an in-memory file set (file name
 * -> bytes), mirroring loadPointCacheFromFiles: the .json
 * entry is the manifest; the frame binary is the single
 * remaining entry, or — when extra files ride along — the
 * one carrying this module's canonical frames name. Two
 * unnamed candidates are ambiguous and refused. Every
 * failure rejects the whole cache with its reason.
 */
export function loadStateCacheFromFiles(files: Map<string, ArrayBuffer>): StateCacheResult {
  const names = [...files.keys()];
  const manifestFile = names.find((n) => n.toLowerCase().endsWith('.json'));
  if (!manifestFile) {
    return { ok: false, error: 'マニフェスト（.json）が選択に含まれていません。バイナリ（.bin）と一緒に選んでください。' };
  }
  const parsed = parseStateCacheManifest(new TextDecoder().decode(files.get(manifestFile)!));
  if ('error' in parsed) return { ok: false, error: parsed.error };
  const others = names.filter((n) => n !== manifestFile);
  if (others.length === 0) {
    return { ok: false, error: 'フレームデータ（.bin）が選択に含まれていません。マニフェストと一緒に選んでください。' };
  }
  let framesFile: string | undefined;
  if (others.length === 1) {
    framesFile = others[0];
  } else {
    framesFile = others.find(
      (n) => (n.split(/[\\/]/).pop() ?? n) === STATE_CACHE_FRAMES_FILENAME,
    );
    if (!framesFile) {
      return { ok: false, error: 'フレームデータ（.bin）の候補が複数あり、どれか特定できません。マニフェストと .bin の2ファイルだけを選んでください。' };
    }
  }
  return decodeStateCacheFrames(parsed.manifest, files.get(framesFile)!);
}

/* ---------------- v2 load (panel v2 wiring) ---------------- */

/**
 * Which format a file set carries, read from the manifest's
 * format field alone (no full parse, no validation): the
 * panel dispatches on this so a v2 pair reaches the v2
 * loader and everything else reaches the v1 loader, whose
 * refusal reasons for a missing / unreadable / unknown
 * manifest are unchanged. Returns null when there is no
 * .json entry, it is not a JSON object, or its format is
 * neither known value.
 */
export function detectStateCacheFormat(
  files: Map<string, ArrayBuffer>,
): 'v1' | 'v2' | 'v2.1' | null {
  const names = [...files.keys()];
  const manifestFile = names.find((n) => n.toLowerCase().endsWith('.json'));
  if (!manifestFile) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(files.get(manifestFile)!));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const format = (parsed as Record<string, unknown>).format;
  if (format === STATE_CACHE_FORMAT_V2) {
    // v2.1 shares the v2 manifest envelope; formatVersion
    // is the distinguishing field (bake wiring).
    return (parsed as Record<string, unknown>).formatVersion === BAKE_FORMAT_VERSION_V21
      ? 'v2.1'
      : 'v2';
  }
  if (format === STATE_CACHE_V1_FORMAT) return 'v1';
  return null;
}

/**
 * Load a v2 state cache from an in-memory file set — the
 * v1 loader's twin for the posture-carrying format (panel
 * v2 wiring). The file disambiguation mirrors
 * loadStateCacheFromFiles exactly; parsing and decoding go
 * through the v2 reader (parseStateCacheManifestV2 +
 * decodeStateCacheFramesV2, the latter re-verifying every
 * frame hash). A v1 pair is refused here with the reason —
 * the v2 parser would upgrade it, but each loader owns
 * exactly one format, so the panel's dispatch stays the
 * only place the two meet.
 */
export function loadStateCacheFromFilesV2(files: Map<string, ArrayBuffer>): StateCacheResultV2 {
  const names = [...files.keys()];
  const manifestFile = names.find((n) => n.toLowerCase().endsWith('.json'));
  if (!manifestFile) {
    return { ok: false, error: 'マニフェスト（.json）が選択に含まれていません。バイナリ（.bin）と一緒に選んでください。' };
  }
  const parsed = parseStateCacheManifestV2(new TextDecoder().decode(files.get(manifestFile)!));
  if ('error' in parsed) return { ok: false, error: parsed.error };
  if (parsed.manifest.format !== STATE_CACHE_FORMAT_V2) {
    return {
      ok: false,
      error: `マニフェストの format が "${STATE_CACHE_FORMAT_V2}" ではありません（"${parsed.manifest.format}"）。v1 形式は通常の状態キャッシュ読み込みで扱ってください。`,
    };
  }
  const others = names.filter((n) => n !== manifestFile);
  if (others.length === 0) {
    return { ok: false, error: 'フレームデータ（.bin）が選択に含まれていません。マニフェストと一緒に選んでください。' };
  }
  let framesFile: string | undefined;
  if (others.length === 1) {
    framesFile = others[0];
  } else {
    framesFile = others.find(
      (n) => (n.split(/[\\/]/).pop() ?? n) === STATE_CACHE_FRAMES_FILENAME,
    );
    if (!framesFile) {
      return { ok: false, error: 'フレームデータ（.bin）の候補が複数あり、どれか特定できません。マニフェストと .bin の2ファイルだけを選んでください。' };
    }
  }
  return decodeStateCacheFramesV2(parsed.manifest, files.get(framesFile)!);
}

/* ---------------- v2.1 load (bake wiring) ---------------- */

export type StateCacheLoadResultV21 =
  | { ok: true; manifest: BakeV21Manifest; source: BakeV21ChunkSource; activity?: BakeV21ActivitySpec }
  | { ok: false; error: string };

/**
 * Load a v2.1 bake from an in-memory file set: the .json
 * entry is the manifest (parsed by the v2.1 reader, which
 * verifies the encoding block), and the chunk files —
 * named chunk_0000.bin, chunk_0001.bin, ... as the writer
 * and the OPFS store name them — become a memory chunk
 * source for the stream player. Chunk indices must be
 * contiguous from 0; a gap or a missing manifest refuses
 * the whole load with the reason. Chunk bytes themselves
 * are verified by the player on read (magic / CRC /
 * directory), not here. A manifest declaring activity
 * (4D unit 1) additionally requires activity.bin in the
 * selection, verified here by the activity chunk reader.
 */
export function loadStateCacheFromFilesV21(
  files: Map<string, ArrayBuffer>,
): StateCacheLoadResultV21 {
  const names = [...files.keys()];
  const manifestFile = names.find((n) => n.toLowerCase().endsWith('.json'));
  if (!manifestFile) {
    return { ok: false, error: 'マニフェスト（.json）が選択に含まれていません。チャンク（chunk_*.bin）と一緒に選んでください。' };
  }
  const parsed = parseBakeV21Manifest(new TextDecoder().decode(files.get(manifestFile)!));
  if (parsed.kind === 'error') return { ok: false, error: parsed.error };
  if (parsed.kind !== 'v21') {
    return { ok: false, error: 'このマニフェストは v2.1 形式ではありません（encoding ブロックがありません）。v1／v2 形式は通常の状態キャッシュ読み込みで扱ってください。' };
  }
  const chunkByIndex = new Map<number, Uint8Array>();
  for (const name of names) {
    if (name === manifestFile) continue;
    const base = name.split(/[\\/]/).pop() ?? name;
    const match = /^chunk_(\d+)\.bin$/i.exec(base);
    if (!match) continue;
    chunkByIndex.set(Number(match[1]), new Uint8Array(files.get(name)!));
  }
  if (chunkByIndex.size === 0) {
    return { ok: false, error: 'チャンクファイル（chunk_0000.bin など）が選択に含まれていません。マニフェストと一緒に選んでください。' };
  }
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < chunkByIndex.size; i++) {
    const chunk = chunkByIndex.get(i);
    if (!chunk) {
      return { ok: false, error: `チャンク ${i}（chunk_${String(i).padStart(4, '0')}.bin）が選択に含まれていません。チャンクは欠けなく揃えて選んでください。` };
    }
    chunks.push(chunk);
  }
  // Activity (4D unit 1): a manifest that DECLARES activity
  // requires the activity chunk in the same selection —
  // loading the bake without its declared activity would
  // silently change its meaning, so it refuses. A manifest
  // without the declaration ignores a stray activity.bin,
  // like any other extra file.
  let activity: BakeV21ActivitySpec | undefined;
  if (parsed.manifest.activity) {
    const activityName = names.find(
      (n) => (n.split(/[\\/]/).pop() ?? n) === BAKE_V21_ACTIVITY_FILE_NAME,
    );
    if (!activityName) {
      return { ok: false, error: `活性チャンク（${BAKE_V21_ACTIVITY_FILE_NAME}）が選択に含まれていません。マニフェストが activity を宣言しているため、チャンクファイルと一緒に選んでください。` };
    }
    const read = readBakeV21ActivityChunk(new Uint8Array(files.get(activityName)!), parsed.manifest);
    if (!read.ok) return { ok: false, error: read.error };
    activity = read.activity;
  }
  return {
    ok: true, manifest: parsed.manifest, source: memoryChunkSource(chunks),
    ...(activity ? { activity } : {}),
  };
}
