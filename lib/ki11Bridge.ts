/**
 * 基-11 ライブ橋の配線層 (WC-KI11).
 *
 * The protocol core lives in lib/bridgeProtocol.ts (message types,
 * generation/conflict rules, assignment table, ack/nack, resend
 * idempotency) and is NOT changed by this unit — it was moved into
 * the product tree earlier and hardened by FIX-S8-BRIDGE. This
 * module is the wiring layer on top of it, following the shape of
 * lib/linkSync.ts (LinkSyncClient): a WebSocket client with
 * automatic reconnect (exponential backoff) and replaceable
 * callbacks, connecting the core's BridgeReceiver / BridgeSender
 * to a tiny local bridge over JSON over WebSocket.
 *
 * Decisions fixed by the placement sheet
 * (expanded-ruler/wc-ki11-live-bridge-placement-sheet-20261207.md):
 * - Bridge port 8767 (OSC is 8765, Link is 8766; 8767 is the next
 *   free number in the run).
 * - No settings-registry keys: the assignment table persists in
 *   localStorage under its own key, exactly like the OSC
 *   assignments; the bridge URL is section-local state.
 * - Mesh sinks: target 'operand-a' writes gpgpuCsgMeshObjText,
 *   'operand-b' writes gpgpuCsgMeshObjTextB — the only two mesh
 *   operands the product has. Assignment rows naming any other
 *   sink target are dropped at load with a reason, so a table the
 *   receiver holds can always be applied (the core's ack keeps
 *   meaning "applied").
 * - Grid sinks: target 'density' builds a DensityField via
 *   densityFieldFromGridPackage, 'pyro' builds a PyroSeed via
 *   pyroSeedFromGridPackage. The applied frame is the manifest's
 *   LAST frame (a live replacement replaces the current state).
 * - f32 bodies travel as wiring-layer JSON chunk messages
 *   (type 'ki11-grid-data', base64, 256 KiB of raw bytes per
 *   chunk, transferId = the replace message's id). The sender
 *   sends every chunk before the replace message itself; the
 *   receiver delivers the replace to the core only once its data
 *   is complete, so the core never acks something whose payload
 *   has not arrived. Binary frames would need a new framing
 *   convention on the bridge side; the existing bridges
 *   (OSC / Link) are JSON-only.
 * - Generation numbers are NOT persisted: the core's guarantee
 *   covers one session, and persisting generations on one side
 *   only can produce false stale rejections after the peer
 *   restarts. Recorded as a remainder in the unit record.
 */

import {
  BridgeReceiver,
  BridgeSender,
  parseBridgeMessage,
  validateAssignments,
  type AppliedReplacement,
  type BridgeAssignment,
  type BridgeMessage,
  type BridgeResponse,
  type HelloReconciliation,
} from './bridgeProtocol';
import {
  densityFieldFromGridPackage,
  gridPackageReport,
  parseGridPackageManifest,
  pyroSeedFromGridPackage,
  type GridPackageManifest,
  type PyroSeed,
  type PyroSeedOptions,
} from './stateCacheGridPackage';
import type { DensityField } from './stateCacheSkinning';

export const DEFAULT_KI11_BRIDGE_URL = 'ws://127.0.0.1:8767';

const ASSIGNMENTS_STORAGE_KEY = 'kalokagathia.ki11Assignments.v1';

/** Product-side peer id used in message ids and hello. */
export const KI11_PEER_ID = 'kalokagathia';

// ------------------------------------------------------------ 割り当て表

/** Mesh sink target -> the config key the apply path writes. */
export const KI11_MESH_TARGET_KEYS: Readonly<
  Record<string, 'gpgpuCsgMeshObjText' | 'gpgpuCsgMeshObjTextB'>
> = {
  'operand-a': 'gpgpuCsgMeshObjText',
  'operand-b': 'gpgpuCsgMeshObjTextB',
};

export const KI11_GRID_TARGETS: readonly string[] = ['density', 'pyro'];

export function meshConfigKeyForTarget(
  target: string,
): 'gpgpuCsgMeshObjText' | 'gpgpuCsgMeshObjTextB' | undefined {
  return KI11_MESH_TARGET_KEYS[target];
}

/**
 * Assignment validation for the wiring layer: the core's
 * validateAssignments plus a sink-target check against the
 * product's real sinks. Rows with unknown targets are dropped
 * with a reason (visible in the UI), never silently kept — a
 * receiver holding only applicable rows keeps the core's ack
 * honest.
 */
export function validateKi11Assignments(input: unknown): {
  table: BridgeAssignment[];
  dropped: { entry: unknown; reason: string }[];
} {
  const { table, dropped } = validateAssignments(input);
  const kept: BridgeAssignment[] = [];
  for (const row of table) {
    if (row.sink.kind === 'csg-mesh' && !(row.sink.target in KI11_MESH_TARGET_KEYS)) {
      dropped.push({ entry: row, reason: 'unknown-mesh-target' });
      continue;
    }
    if (row.sink.kind === 'grid-package' && !KI11_GRID_TARGETS.includes(row.sink.target)) {
      dropped.push({ entry: row, reason: 'unknown-grid-target' });
      continue;
    }
    kept.push(row);
  }
  return { table: kept, dropped };
}

export function loadKi11Assignments(
  storage: Pick<Storage, 'getItem'> | undefined,
): { table: BridgeAssignment[]; dropped: { entry: unknown; reason: string }[] } {
  if (!storage) return { table: [], dropped: [] };
  try {
    const raw = storage.getItem(ASSIGNMENTS_STORAGE_KEY);
    if (!raw) return { table: [], dropped: [] };
    return validateKi11Assignments(JSON.parse(raw) as unknown);
  } catch {
    return { table: [], dropped: [{ entry: null, reason: 'unparseable-storage' }] };
  }
}

export function saveKi11Assignments(
  storage: Pick<Storage, 'setItem'>,
  table: BridgeAssignment[],
): void {
  try {
    storage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(table));
  } catch {
    // Storage full/blocked: assignments simply won't persist.
  }
}

// ------------------------------------------------------------ 設定値ストア

/**
 * Single stores for the bridge's setting values (UI-RELOC-8,
 * 2026-12-21). The settings page's B15 pane edits them; the Play
 * tab's Live Bridge section reads them for connection and status.
 * Until UI-RELOC-8 both values lived in that section's own state,
 * so each had exactly one owner; the stores keep that property
 * after the split. The URL stays session-scoped (it was never
 * persisted), and the assignment table stays backed by the one
 * localStorage key through load/saveKi11Assignments above.
 */
let bridgeUrlState: string = DEFAULT_KI11_BRIDGE_URL;
const bridgeUrlListeners = new Set<() => void>();

export function getKi11BridgeUrl(): string {
  return bridgeUrlState;
}

export function setKi11BridgeUrl(next: string): void {
  if (next === bridgeUrlState) return;
  bridgeUrlState = next;
  for (const listener of [...bridgeUrlListeners]) listener();
}

export function subscribeKi11BridgeUrl(listener: () => void): () => void {
  bridgeUrlListeners.add(listener);
  return () => {
    bridgeUrlListeners.delete(listener);
  };
}

export interface Ki11AssignmentsState {
  table: BridgeAssignment[];
  /** rows the initial load's validation dropped (shown in the editor) */
  dropped: { entry: unknown; reason: string }[];
}

let assignmentsState: Ki11AssignmentsState | null = null;
const assignmentsListeners = new Set<() => void>();

export function getKi11AssignmentsState(): Ki11AssignmentsState {
  if (assignmentsState === null) {
    assignmentsState = loadKi11Assignments(
      typeof window !== 'undefined' ? window.localStorage : undefined,
    );
  }
  return assignmentsState;
}

export function setKi11Assignments(next: BridgeAssignment[]): void {
  const validated = validateKi11Assignments(next);
  assignmentsState = { table: validated.table, dropped: getKi11AssignmentsState().dropped };
  if (typeof window !== 'undefined') saveKi11Assignments(window.localStorage, validated.table);
  for (const listener of [...assignmentsListeners]) listener();
}

export function subscribeKi11Assignments(listener: () => void): () => void {
  assignmentsListeners.add(listener);
  return () => {
    assignmentsListeners.delete(listener);
  };
}

// ------------------------------------------------------------ base64

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// ------------------------------------------------------------ f32 チャンク搬送

/** Raw bytes per chunk message (before base64). */
export const KI11_GRID_CHUNK_BYTES = 256 * 1024;

export interface Ki11GridDataChunk {
  type: 'ki11-grid-data';
  /** The replace message's id this data belongs to. */
  transferId: string;
  /** Package-relative .f32 file name. */
  file: string;
  index: number;
  count: number;
  dataBase64: string;
}

export function isKi11GridDataChunk(value: unknown): value is Ki11GridDataChunk {
  if (!value || typeof value !== 'object') return false;
  const c = value as Ki11GridDataChunk;
  return (
    c.type === 'ki11-grid-data' &&
    typeof c.transferId === 'string' &&
    c.transferId.length > 0 &&
    typeof c.file === 'string' &&
    c.file.length > 0 &&
    Number.isInteger(c.index) &&
    Number.isInteger(c.count) &&
    c.count >= 1 &&
    c.index >= 0 &&
    c.index < c.count &&
    typeof c.dataBase64 === 'string'
  );
}

export function chunkGridFile(
  transferId: string,
  file: string,
  bytes: Uint8Array,
): Ki11GridDataChunk[] {
  const count = Math.max(1, Math.ceil(bytes.length / KI11_GRID_CHUNK_BYTES));
  const out: Ki11GridDataChunk[] = [];
  for (let index = 0; index < count; index++) {
    const part = bytes.subarray(
      index * KI11_GRID_CHUNK_BYTES,
      (index + 1) * KI11_GRID_CHUNK_BYTES,
    );
    out.push({
      type: 'ki11-grid-data',
      transferId,
      file,
      index,
      count,
      dataBase64: bytesToBase64(part),
    });
  }
  return out;
}

/**
 * Reassembles chunk messages into whole files. Chunks may arrive
 * in any order and duplicates are ignored (a re-sent chunk is the
 * same bytes by construction of the sender).
 */
export class Ki11GridDataAssembler {
  private readonly transfers = new Map<
    string,
    Map<string, { count: number; parts: Map<number, string> }>
  >();

  addChunk(chunk: Ki11GridDataChunk): void {
    let files = this.transfers.get(chunk.transferId);
    if (!files) {
      files = new Map();
      this.transfers.set(chunk.transferId, files);
    }
    let entry = files.get(chunk.file);
    if (!entry) {
      entry = { count: chunk.count, parts: new Map() };
      files.set(chunk.file, entry);
    }
    if (entry.count !== chunk.count) return; // inconsistent re-send: keep the first framing
    if (!entry.parts.has(chunk.index)) entry.parts.set(chunk.index, chunk.dataBase64);
  }

  isComplete(transferId: string, files: readonly string[]): boolean {
    const held = this.transfers.get(transferId);
    if (!held) return files.length === 0;
    return files.every((file) => {
      const entry = held.get(file);
      return entry !== undefined && entry.parts.size === entry.count;
    });
  }

  /** Assembles and drops a transfer. Returns null when incomplete. */
  take(transferId: string, files: readonly string[]): Record<string, Uint8Array> | null {
    if (!this.isComplete(transferId, files)) return null;
    const held = this.transfers.get(transferId);
    this.transfers.delete(transferId);
    const out: Record<string, Uint8Array> = {};
    for (const file of files) {
      const entry = held?.get(file);
      if (!entry) {
        out[file] = new Uint8Array(0);
        continue;
      }
      const parts: Uint8Array[] = [];
      let total = 0;
      for (let i = 0; i < entry.count; i++) {
        const bytes = base64ToBytes(entry.parts.get(i) ?? '');
        parts.push(bytes);
        total += bytes.length;
      }
      const joined = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) {
        joined.set(part, offset);
        offset += part.length;
      }
      out[file] = joined;
    }
    return out;
  }

  drop(transferId: string): void {
    this.transfers.delete(transferId);
  }

  clear(): void {
    this.transfers.clear();
  }
}

/** File names a replace message needs before it may be delivered:
 *  the applied (last) frame's files. An unparseable manifest
 *  needs nothing — the core will nack it on its own. */
export function gridFilesRequiredBy(manifestJson: string): string[] {
  try {
    const parsed = parseGridPackageManifest(JSON.parse(manifestJson) as unknown);
    if (!parsed.ok) return [];
    const last = parsed.value.frames[parsed.value.frames.length - 1];
    return last ? [...new Set(Object.values(last.files))] : [];
  } catch {
    return [];
  }
}

// ------------------------------------------------------------ grid 適用（純関数）

export interface Ki11GridApplyResult {
  ok: boolean;
  target: string;
  frameIndex: number | null;
  densityField?: DensityField;
  pyroSeed?: PyroSeed;
  report?: ReturnType<typeof gridPackageReport>;
  error?: string;
}

/**
 * The grid sink's apply path: manifest + f32 bodies -> the
 * product's grid-package constructors. Pure (no state, no I/O) so
 * the wiring tests can pin it deterministically. The applied
 * frame is the manifest's last frame.
 */
export function applyGridPackageReplacement(
  manifestJson: string,
  files: Readonly<Record<string, Uint8Array>>,
  sinkTarget: string,
  pyroOptions?: PyroSeedOptions,
): Ki11GridApplyResult {
  let manifestInput: unknown;
  try {
    manifestInput = JSON.parse(manifestJson) as unknown;
  } catch {
    return { ok: false, target: sinkTarget, frameIndex: null, error: 'manifest JSON が解析できません。' };
  }
  const parsed = parseGridPackageManifest(manifestInput);
  if (!parsed.ok) return { ok: false, target: sinkTarget, frameIndex: null, error: parsed.error };
  const manifest: GridPackageManifest = parsed.value;
  const report = gridPackageReport(manifest);
  const frame = manifest.frames[manifest.frames.length - 1];
  if (!frame) {
    return { ok: false, target: sinkTarget, frameIndex: null, report, error: 'グリッドパッケージにフレームがありません。' };
  }
  if (sinkTarget === 'density') {
    const fileName = frame.files['density'];
    if (!fileName) {
      return { ok: false, target: sinkTarget, frameIndex: frame.index, report, error: '最終フレームに density グリッドがありません。' };
    }
    const bytes = files[fileName];
    if (!bytes) {
      return { ok: false, target: sinkTarget, frameIndex: frame.index, report, error: `density のデータ（${fileName}）が届いていません。` };
    }
    const built = densityFieldFromGridPackage(manifest, frame.index, bytes);
    if (!built.ok) return { ok: false, target: sinkTarget, frameIndex: frame.index, report, error: built.error };
    return { ok: true, target: sinkTarget, frameIndex: frame.index, report, densityField: built.value };
  }
  if (sinkTarget === 'pyro') {
    if (!pyroOptions) {
      return { ok: false, target: sinkTarget, frameIndex: frame.index, report, error: 'Pyro seed のオプションが配線側から渡されていません。' };
    }
    const built = pyroSeedFromGridPackage(manifest, frame.index, files, pyroOptions);
    if (!built.ok) return { ok: false, target: sinkTarget, frameIndex: frame.index, report, error: built.error };
    return { ok: true, target: sinkTarget, frameIndex: frame.index, report, pyroSeed: built.value };
  }
  return { ok: false, target: sinkTarget, frameIndex: frame.index, report, error: `未知の grid 受け口です（${sinkTarget}）。` };
}

// ------------------------------------------------------------ クライアント

export type Ki11BridgeEventKind =
  | 'connected'
  | 'disconnected'
  | 'hello'
  | 'ack'
  | 'nack'
  | 'applied'
  | 'apply-error'
  | 'sent'
  | 'waiting-data'
  | 'assignments-reset';

export interface Ki11BridgeEvent {
  kind: Ki11BridgeEventKind;
  at: number;
  channel?: string;
  generation?: number;
  messageId?: string;
  reason?: string;
  duplicate?: boolean;
  detail?: string;
}

export interface Ki11ChannelStatus {
  channel: string;
  sinkKind: string;
  sinkTarget: string;
  /** Receiver-side applied generation (0 = nothing applied yet). */
  generation: number;
  appliedCount: number;
  lastContentHash: string | null;
}

export interface Ki11GridSummary {
  target: string;
  frameIndex: number | null;
  ok: boolean;
  error?: string;
  knownGrids: string[];
  unmappedGrids: string[];
  frameCount: number;
}

export interface Ki11BridgeState {
  connected: boolean;
  url: string;
  channels: Ki11ChannelStatus[];
  /** Sender-side unacked replacements. */
  pendingCount: number;
  /** Latest hello reconciliation (null until a hello arrives). */
  reconciliation: HelloReconciliation[] | null;
  lastGrid: Ki11GridSummary | null;
  events: Ki11BridgeEvent[];
}

export interface Ki11BridgeCallbacks {
  onState?: (state: Ki11BridgeState) => void;
  /** A mesh replacement was applied: write objText to this key. */
  onApplyMesh?: (
    configKey: 'gpgpuCsgMeshObjText' | 'gpgpuCsgMeshObjTextB',
    objText: string,
    info: { channel: string; generation: number },
  ) => void;
  /** A grid replacement reached the sink constructors. */
  onApplyGrid?: (result: Ki11GridApplyResult, info: { channel: string; generation: number }) => void;
}

/** The minimal socket surface the client needs (WebSocket-shaped). */
export interface Ki11SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export type Ki11SocketFactory = (url: string) => Ki11SocketLike;

const RECONNECT_MIN_MS = 750;
const RECONNECT_MAX_MS = 8000;
const EVENT_LOG_LIMIT = 50;

const defaultSocketFactory: Ki11SocketFactory = (url) =>
  new WebSocket(url) as unknown as Ki11SocketLike;

/**
 * WebSocket client for the KI11 live bridge. Mirrors
 * LinkSyncClient: automatic reconnect with exponential backoff,
 * replaceable callbacks, and a state snapshot the UI reads.
 * The socket factory is injectable so tests can drive the whole
 * client deterministically without a network.
 */
export class Ki11BridgeClient {
  callbacks: Ki11BridgeCallbacks = {};

  private readonly socketFactory: Ki11SocketFactory;
  private url: string;
  private socket: Ki11SocketLike | null = null;
  private stopped = true;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = RECONNECT_MIN_MS;

  private table: BridgeAssignment[] = [];
  private receiver: BridgeReceiver;
  private readonly sender: BridgeSender;
  private readonly assembler = new Ki11GridDataAssembler();
  /** Grid replaces held until their f32 data is complete. */
  private readonly held = new Map<string, Extract<BridgeMessage, { type: 'replace-grid-package' }>>();
  /** f32 bodies of grid replacements we sent, kept until acked. */
  private readonly sentGridFiles = new Map<string, Record<string, Uint8Array>>();
  private pyroOptions?: PyroSeedOptions;

  private connected = false;
  private reconciliation: HelloReconciliation[] | null = null;
  private lastGrid: Ki11GridSummary | null = null;
  private events: Ki11BridgeEvent[] = [];

  constructor(
    url: string = DEFAULT_KI11_BRIDGE_URL,
    socketFactory: Ki11SocketFactory = defaultSocketFactory,
    peerId: string = KI11_PEER_ID,
  ) {
    this.url = url;
    this.socketFactory = socketFactory;
    this.sender = new BridgeSender(peerId);
    this.receiver = new BridgeReceiver([], (applied) => this.handleApplied(applied));
  }

  get snapshot(): Ki11BridgeState {
    const channels: Ki11ChannelStatus[] = this.table.map((row) => {
      const state = this.receiver.channelState(row.channel);
      return {
        channel: row.channel,
        sinkKind: row.sink.kind,
        sinkTarget: row.sink.target,
        generation: state?.generation ?? 0,
        appliedCount: state?.appliedCount ?? 0,
        lastContentHash: state?.lastContentHash ?? null,
      };
    });
    return {
      connected: this.connected,
      url: this.url,
      channels,
      pendingCount: this.sender.pendingCount(),
      reconciliation: this.reconciliation,
      lastGrid: this.lastGrid,
      events: [...this.events],
    };
  }

  setUrl(url: string): void {
    this.url = url;
  }

  setPyroOptions(options: PyroSeedOptions | undefined): void {
    this.pyroOptions = options;
  }

  /**
   * Replaces the assignment table. The core receiver binds its
   * table at construction, so this rebuilds the receiver and its
   * generation state resets — the hello reconciliation with the
   * peer is the recovery path (a peer ahead of us is asked to
   * resync), which is exactly the protocol's design. The reset
   * is surfaced as an event, never silent.
   */
  setAssignments(table: BridgeAssignment[]): void {
    const hadState = this.table.length > 0;
    this.table = [...table];
    this.receiver = new BridgeReceiver(this.table, (applied) => this.handleApplied(applied));
    this.held.clear();
    if (hadState) this.pushEvent({ kind: 'assignments-reset', detail: '割り当て表が差し替わり、受信側の世代状態はリセットされました。' });
    this.emit();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.openSocket();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        /* already gone */
      }
    }
    this.connected = false;
    this.assembler.clear();
    this.held.clear();
    this.pushEvent({ kind: 'disconnected' });
    this.emit();
  }

  /** Sends a mesh replacement for the channel's current OBJ text. */
  sendMesh(channel: string, objText: string): { ok: boolean; error?: string } {
    if (!this.connected) return { ok: false, error: 'ブリッジに接続していません。' };
    const msg = this.sender.buildReplaceMesh(channel, objText);
    this.sendJson(msg);
    this.pushEvent({ kind: 'sent', channel, generation: msg.generation, messageId: msg.id });
    this.emit();
    return { ok: true };
  }

  /**
   * Sends a grid replacement: all chunks for the applied frame's
   * files first, then the replace message (the receiver delivers
   * it to the core only once the data is complete).
   */
  sendGridPackage(
    channel: string,
    manifestJson: string,
    files: Readonly<Record<string, Uint8Array>>,
  ): { ok: boolean; error?: string } {
    if (!this.connected) return { ok: false, error: 'ブリッジに接続していません。' };
    const required = gridFilesRequiredBy(manifestJson);
    for (const file of required) {
      if (!files[file]) return { ok: false, error: `グリッドのデータ（${file}）が送信側にありません。` };
    }
    const msg = this.sender.buildReplaceGridPackage(channel, manifestJson);
    const kept: Record<string, Uint8Array> = {};
    for (const file of required) kept[file] = files[file];
    this.sentGridFiles.set(msg.id, kept);
    this.sendGridChunks(msg.id, kept);
    this.sendJson(msg);
    this.pushEvent({ kind: 'sent', channel, generation: msg.generation, messageId: msg.id });
    this.emit();
    return { ok: true };
  }

  /** Re-sends every unacked replacement (same id, same generation). */
  resendPending(): void {
    for (const msg of this.sender.resendPending()) {
      if (msg.type === 'replace-grid-package') {
        const files = this.sentGridFiles.get(msg.id);
        if (files) this.sendGridChunks(msg.id, files);
      }
      this.sendJson(msg);
    }
  }

  // ---------------------------------------------------------- internals

  private handleApplied(applied: AppliedReplacement): void {
    if (applied.sink.kind === 'csg-mesh') {
      const configKey = meshConfigKeyForTarget(applied.sink.target);
      if (!configKey) {
        // validateKi11Assignments keeps this unreachable; if it is
        // ever reached, surface it instead of dropping silently.
        this.pushEvent({
          kind: 'apply-error',
          channel: applied.channel,
          generation: applied.generation,
          messageId: applied.messageId,
          detail: `未知の mesh 受け口です（${applied.sink.target}）。`,
        });
        return;
      }
      this.callbacks.onApplyMesh?.(configKey, applied.content, {
        channel: applied.channel,
        generation: applied.generation,
      });
      this.pushEvent({
        kind: 'applied',
        channel: applied.channel,
        generation: applied.generation,
        messageId: applied.messageId,
      });
      return;
    }
    const required = gridFilesRequiredBy(applied.content);
    const files = this.assembler.take(applied.messageId, required) ?? {};
    const result = applyGridPackageReplacement(
      applied.content,
      files,
      applied.sink.target,
      this.pyroOptions,
    );
    this.lastGrid = {
      target: result.target,
      frameIndex: result.frameIndex,
      ok: result.ok,
      error: result.error,
      knownGrids: result.report?.knownGrids ?? [],
      unmappedGrids: result.report?.unmappedGrids ?? [],
      frameCount: result.report?.frameCount ?? 0,
    };
    this.callbacks.onApplyGrid?.(result, {
      channel: applied.channel,
      generation: applied.generation,
    });
    this.pushEvent({
      kind: result.ok ? 'applied' : 'apply-error',
      channel: applied.channel,
      generation: applied.generation,
      messageId: applied.messageId,
      detail: result.ok ? undefined : result.error,
    });
  }

  private deliverToReceiver(msg: BridgeMessage & { type: 'replace-mesh' | 'replace-grid-package' }): void {
    const response: BridgeResponse = this.receiver.receive(msg);
    this.sendJson(response);
    this.pushEvent({
      kind: response.type,
      channel: response.channel,
      generation: response.generation,
      messageId: response.id,
      reason: response.type === 'nack' ? response.reason : undefined,
      duplicate: response.type === 'ack' ? response.duplicate : undefined,
    });
    this.emit();
  }

  private handleMessage(raw: unknown): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof raw === 'string' ? raw : '');
    } catch {
      return;
    }
    if (isKi11GridDataChunk(parsed)) {
      this.assembler.addChunk(parsed);
      // A held replace may have become deliverable. Snapshot the
      // held ids first: delivering one replace removes it from
      // `held`, and delivery must not disturb the scan.
      const heldIds: string[] = [];
      this.held.forEach((_heldMsg, id) => heldIds.push(id));
      for (const id of heldIds) {
        const heldMsg = this.held.get(id);
        if (!heldMsg) continue;
        if (this.assembler.isComplete(id, gridFilesRequiredBy(heldMsg.payload.manifestJson))) {
          this.held.delete(id);
          this.deliverToReceiver(heldMsg);
        }
      }
      return;
    }
    const msg = parseBridgeMessage(parsed);
    if (!msg) return;
    if (msg.type === 'hello') {
      const reconciliation = this.receiver.receiveHello(msg);
      if (reconciliation) {
        this.reconciliation = reconciliation;
        const resync = reconciliation.filter((r) => r.needsResyncFromRemote);
        this.pushEvent({
          kind: 'hello',
          detail:
            resync.length > 0
              ? `相手が新しいチャンネル: ${resync.map((r) => r.channel).join(', ')}（再送待ち）`
              : '世代スナップショットを突き合わせました。',
        });
        this.emit();
      }
      return;
    }
    if (msg.type === 'ack' || msg.type === 'nack') {
      this.sender.handleResponse(msg);
      // The kept f32 bodies are released exactly when the core
      // drops the pending entry: on ack, and on a stale nack
      // (handleResponse drops it and re-bases the numbering).
      // Other nacks keep the pending entry for a fixed resend,
      // so their bodies are kept too.
      if (msg.type === 'ack' || msg.reason === 'stale-generation') {
        this.sentGridFiles.delete(msg.id);
      }
      this.pushEvent({
        kind: msg.type,
        channel: msg.channel,
        generation: msg.generation,
        messageId: msg.id,
        reason: msg.type === 'nack' ? msg.reason : undefined,
        duplicate: msg.type === 'ack' ? msg.duplicate : undefined,
      });
      this.emit();
      return;
    }
    // replace-*
    if (msg.type === 'replace-grid-package') {
      const required = gridFilesRequiredBy(msg.payload.manifestJson);
      if (!this.assembler.isComplete(msg.id, required)) {
        this.held.set(msg.id, msg);
        this.pushEvent({
          kind: 'waiting-data',
          channel: msg.channel,
          generation: msg.generation,
          messageId: msg.id,
          detail: 'グリッドのデータの到着を待っています。',
        });
        this.emit();
        return;
      }
    }
    this.deliverToReceiver(msg);
  }

  private sendGridChunks(transferId: string, files: Record<string, Uint8Array>): void {
    for (const [file, bytes] of Object.entries(files)) {
      for (const chunk of chunkGridFile(transferId, file, bytes)) {
        this.sendJson(chunk);
      }
    }
  }

  private sendJson(payload: unknown): void {
    if (this.socket && this.socket.readyState === 1 /* OPEN */) {
      try {
        this.socket.send(JSON.stringify(payload));
      } catch {
        /* a dead socket surfaces via onclose/reconnect */
      }
    }
  }

  private pushEvent(event: Omit<Ki11BridgeEvent, 'at'>): void {
    this.events = [...this.events.slice(-(EVENT_LOG_LIMIT - 1)), { ...event, at: Date.now() }];
  }

  private emit(): void {
    this.callbacks.onState?.(this.snapshot);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private openSocket(): void {
    if (this.stopped) return;
    let socket: Ki11SocketLike;
    try {
      socket = this.socketFactory(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      this.reconnectDelay = RECONNECT_MIN_MS;
      this.connected = true;
      this.pushEvent({ kind: 'connected', detail: this.url });
      // Exchange generation snapshots, then re-offer anything the
      // peer has not acked (same ids — the peer's receiver treats
      // a re-delivered apply as a duplicate, never a double apply).
      this.sendJson(this.sender.hello());
      this.resendPending();
      this.emit();
    };
    socket.onmessage = (event) => {
      this.handleMessage(event.data);
    };
    socket.onclose = () => {
      if (this.socket === socket) this.socket = null;
      this.connected = false;
      this.assembler.clear();
      this.held.clear();
      this.pushEvent({ kind: 'disconnected' });
      this.emit();
      this.scheduleReconnect();
    };
    socket.onerror = () => {
      try {
        socket.close();
      } catch {
        /* onclose will follow */
      }
    };
  }
}
