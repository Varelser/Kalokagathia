/**
 * 基-11 ライブ橋プロトコルコア（隔離実装）
 *
 * 製品の前例に倣う:
 * - lib/oscControl.ts (ws://127.0.0.1:8765) / lib/linkSync.ts (8766):
 *   「ブラウザは外部プロトコルを直接話せないので、JSON over WebSocket で
 *   小さなローカルブリッジと話す」＋「割り当て表（外部名→内部キー）」。
 *   本モジュールは通信そのものではなく、その内側のプロトコル核
 *   （メッセージ型・世代/競合規則・割り当て表・ack/nack・再送の冪等性）
 *   だけを純ロジックとして切り出したもの。WebSocket は一切開かない。
 * - 受け口: lib/csgMeshImport.ts（STL/glTF→weld→OBJテキスト
 *   `gpgpuCsgMeshObjText` へ正規化する入口）と
 *   lib/stateCacheGridPackage.ts（format 'grid-package-v1' の
 *   manifest＋f32 群を受ける入口）。差し替えメッセージの payload は
 *   この2つの入口が受ける形に合わせる（mesh = OBJテキスト、
 *   grid = manifest JSON。大きなバイナリは実配線時に帯域外で運ぶ想定で、
 *   核は contentHash で同一性だけを扱う）。
 *
 * 世代・競合の規則（本モジュールの正）:
 * - 世代番号はチャンネルごとに単調増加する整数。送信側が採番する。
 * - 両側同時編集の競合は「世代が新しい方を正」とする。受信側は
 *   自分の最終適用世代より大きくない世代の差し替えを適用しない。
 * - ただし「同じ世代・同じメッセージ id」の再送は競合ではない:
 *   ack 喪失時の再送である。再適用せず、duplicate:true の ack を返す
 *   （冪等）。これにより再送で二重適用は起きない。
 * - payload 検証に失敗した差し替えは世代を消費しない（nack の後に
 *   同じ世代で直して送り直せる）。
 * - hello は世代スナップショットを交換し、チャンネルごとに
 *   勝者（local/remote/equal）と要再送の有無を決めるだけ。
 *   hello 自体は内容を適用しない。
 */

export const BRIDGE_PROTOCOL = 'ki11-bridge-v1';

/** 受け口の種類。製品の入口関数に対応する。 */
export type BridgeSinkKind = 'csg-mesh' | 'grid-package';

export interface BridgeSink {
  kind: BridgeSinkKind;
  /** csg-mesh: CSGオペランド名（例 'operand-a'）。grid-package: 用途名（例 'density'）。 */
  target: string;
}

/** 割り当て表の1行: 外部チャンネル（OSC風アドレス）→ 受け口。 */
export interface BridgeAssignment {
  channel: string;
  sink: BridgeSink;
}

export type BridgeAssignmentTable = readonly BridgeAssignment[];

/** チャンネル名の検証。oscControl.isValidOscAddress と同じ流儀。 */
export function isValidBridgeChannel(channel: unknown): channel is string {
  return (
    typeof channel === 'string' &&
    channel.length > 1 &&
    channel.startsWith('/') &&
    !/\s/.test(channel)
  );
}

function isValidSink(value: unknown): value is BridgeSink {
  if (!value || typeof value !== 'object') return false;
  const sink = value as BridgeSink;
  return (
    (sink.kind === 'csg-mesh' || sink.kind === 'grid-package') &&
    typeof sink.target === 'string' &&
    sink.target.length > 0
  );
}

/** 割り当て表の検証。壊れた行は oscControl の load と同じく黙って落とすのではなく、
 *  統合時の設定ミスを可視化するため、落とした行も理由付きで返す。 */
export function validateAssignments(input: unknown): {
  table: BridgeAssignment[];
  dropped: { entry: unknown; reason: string }[];
} {
  const table: BridgeAssignment[] = [];
  const dropped: { entry: unknown; reason: string }[] = [];
  if (!Array.isArray(input)) return { table, dropped: [{ entry: input, reason: 'not-an-array' }] };
  const seen = new Set<string>();
  for (const entry of input) {
    if (!entry || typeof entry !== 'object') {
      dropped.push({ entry, reason: 'not-an-object' });
      continue;
    }
    const a = entry as BridgeAssignment;
    if (!isValidBridgeChannel(a.channel)) {
      dropped.push({ entry, reason: 'invalid-channel' });
      continue;
    }
    if (!isValidSink(a.sink)) {
      dropped.push({ entry, reason: 'invalid-sink' });
      continue;
    }
    if (seen.has(a.channel)) {
      dropped.push({ entry, reason: 'duplicate-channel' });
      continue;
    }
    seen.add(a.channel);
    table.push({ channel: a.channel, sink: { kind: a.sink.kind, target: a.sink.target } });
  }
  return { table, dropped };
}

export function resolveAssignment(
  table: BridgeAssignmentTable,
  channel: string,
): BridgeAssignment | undefined {
  return table.find((a) => a.channel === channel);
}

/** 内容ハッシュ。基-13/基-12 と同じ FNV-1a（文字列→8桁hex）。 */
export function fnv1aHex(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function contentHashOf(content: string): string {
  return fnv1aHex(content);
}

// ---------------------------------------------------------------- メッセージ型

export interface ChannelGeneration {
  channel: string;
  generation: number;
}

export interface HelloMessage {
  type: 'hello';
  protocol: string;
  peerId: string;
  /** 送信側が知る各チャンネルの現在世代（差し替え内容は含まない）。 */
  generations: ChannelGeneration[];
}

interface ReplaceEnvelope {
  /** 送信側で一意なメッセージ id。再送時は同じ id を使う（冪等性の鍵）。 */
  id: string;
  channel: string;
  generation: number;
}

export interface ReplaceMeshMessage extends ReplaceEnvelope {
  type: 'replace-mesh';
  payload: {
    /** csgMeshImport の正規化形: OBJテキスト。 */
    format: 'obj-text';
    objText: string;
    contentHash: string;
  };
}

export interface ReplaceGridPackageMessage extends ReplaceEnvelope {
  type: 'replace-grid-package';
  payload: {
    /** stateCacheGridPackage の形式名。 */
    format: 'grid-package-v1';
    /** manifest.json の文字列そのもの。f32 本体は実配線時に帯域外。 */
    manifestJson: string;
    contentHash: string;
  };
}

export type ReplaceMessage = ReplaceMeshMessage | ReplaceGridPackageMessage;

export type NackReason =
  | 'unknown-channel'
  | 'stale-generation'
  | 'bad-payload'
  | 'protocol-mismatch'
  | 'wrong-sink-kind'
  | 'duplicate-id-conflict'
  | 'apply-failed';

export interface AckMessage {
  type: 'ack';
  /** 適用（または冪等に受理）された差し替えメッセージの id。 */
  id: string;
  channel: string;
  generation: number;
  /** true = 再送の再受理であり、再適用はしていない。 */
  duplicate: boolean;
}

export interface NackMessage {
  type: 'nack';
  id: string;
  channel: string;
  generation: number;
  reason: NackReason;
  /** stale-generation／duplicate-id-conflict のとき受信側の現在世代（送信側の再採番の手がかり）。 */
  currentGeneration?: number;
}

export type BridgeMessage = HelloMessage | ReplaceMessage | AckMessage | NackMessage;
export type BridgeResponse = AckMessage | NackMessage;

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isGeneration = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1;

/** ワイヤから来た未知の値をメッセージとして検証する（構造検証のみ）。 */
export function parseBridgeMessage(input: unknown): BridgeMessage | null {
  if (!input || typeof input !== 'object') return null;
  const m = input as Record<string, unknown>;
  if (m.type === 'hello') {
    if (typeof m.protocol !== 'string' || !isNonEmptyString(m.peerId)) return null;
    if (!Array.isArray(m.generations)) return null;
    for (const g of m.generations) {
      if (!g || typeof g !== 'object') return null;
      const gg = g as Record<string, unknown>;
      if (!isValidBridgeChannel(gg.channel)) return null;
      if (typeof gg.generation !== 'number' || !Number.isInteger(gg.generation) || gg.generation < 0)
        return null;
    }
    return m as unknown as HelloMessage;
  }
  if (m.type === 'replace-mesh' || m.type === 'replace-grid-package') {
    if (!isNonEmptyString(m.id) || !isValidBridgeChannel(m.channel) || !isGeneration(m.generation))
      return null;
    const p = m.payload as Record<string, unknown> | undefined;
    if (!p || typeof p !== 'object' || !isNonEmptyString(p.contentHash)) return null;
    if (m.type === 'replace-mesh') {
      if (p.format !== 'obj-text' || typeof p.objText !== 'string') return null;
    } else {
      if (p.format !== 'grid-package-v1' || typeof p.manifestJson !== 'string') return null;
    }
    return m as unknown as ReplaceMessage;
  }
  if (m.type === 'ack') {
    if (!isNonEmptyString(m.id) || !isValidBridgeChannel(m.channel) || !isGeneration(m.generation))
      return null;
    if (typeof m.duplicate !== 'boolean') return null;
    return m as unknown as AckMessage;
  }
  if (m.type === 'nack') {
    if (!isNonEmptyString(m.id) || !isValidBridgeChannel(m.channel) || !isGeneration(m.generation))
      return null;
    const reasons: NackReason[] = [
      'unknown-channel',
      'stale-generation',
      'bad-payload',
      'protocol-mismatch',
      'wrong-sink-kind',
      'duplicate-id-conflict',
      'apply-failed',
    ];
    if (!reasons.includes(m.reason as NackReason)) return null;
    // currentGeneration は送信側の採番表へ採用される値なので、
    // 世代として妥当な形（0以上の整数）でなければメッセージ自体を弾く。
    // Infinity や小数が入り込むと以降の採番が恒久的に壊れる。
    if (
      m.currentGeneration !== undefined &&
      (typeof m.currentGeneration !== 'number' ||
        !Number.isInteger(m.currentGeneration) ||
        m.currentGeneration < 0)
    )
      return null;
    return m as unknown as NackMessage;
  }
  return null;
}

// ---------------------------------------------------------------- hello の突き合わせ

export interface HelloReconciliation {
  channel: string;
  localGeneration: number;
  remoteGeneration: number;
  /** 世代が新しい方。競合規則の勝者。 */
  winner: 'local' | 'remote' | 'equal';
  /** remote が勝者なら、内容は hello に無いので差し替えの再送が要る。 */
  needsResyncFromRemote: boolean;
}

/** hello の世代スナップショットと自側状態の突き合わせ（純関数）。 */
export function reconcileHello(
  local: ReadonlyMap<string, number>,
  hello: HelloMessage,
): HelloReconciliation[] {
  const remote = new Map(hello.generations.map((g) => [g.channel, g.generation]));
  const channels = new Set([...local.keys(), ...remote.keys()]);
  const out: HelloReconciliation[] = [];
  for (const channel of channels) {
    const l = local.get(channel) ?? 0;
    const r = remote.get(channel) ?? 0;
    out.push({
      channel,
      localGeneration: l,
      remoteGeneration: r,
      winner: l === r ? 'equal' : l > r ? 'local' : 'remote',
      needsResyncFromRemote: r > l,
    });
  }
  return out.sort((a, b) => (a.channel < b.channel ? -1 : 1));
}

// ---------------------------------------------------------------- 受信側

export interface AppliedReplacement {
  channel: string;
  sink: BridgeSink;
  generation: number;
  messageId: string;
  /** mesh は objText、grid は manifestJson（入口へ渡す正規化形）。 */
  content: string;
}

export interface ChannelState {
  generation: number;
  lastAppliedId: string | null;
  lastContentHash: string | null;
  appliedCount: number;
}

/** 適用は注入された sink ハンドラ経由でのみ行う（核は製品入口を知らない）。 */
export type ApplyHandler = (applied: AppliedReplacement) => void;

export class BridgeReceiver {
  private readonly table: BridgeAssignmentTable;
  private readonly applyHandler: ApplyHandler;
  private readonly state = new Map<string, ChannelState>();

  constructor(table: BridgeAssignmentTable, applyHandler: ApplyHandler) {
    this.table = table;
    this.applyHandler = applyHandler;
  }

  generationSnapshot(): ChannelGeneration[] {
    return [...this.state.entries()]
      .filter(([, s]) => s.generation > 0)
      .map(([channel, s]) => ({ channel, generation: s.generation }))
      .sort((a, b) => (a.channel < b.channel ? -1 : 1));
  }

  channelState(channel: string): ChannelState | undefined {
    const s = this.state.get(channel);
    return s ? { ...s } : undefined;
  }

  /** 差し替え1件の受理判定と適用。戻り値は必ず ack か nack。 */
  receive(msg: ReplaceMessage): BridgeResponse {
    const assignment = resolveAssignment(this.table, msg.channel);
    if (!assignment) {
      return {
        type: 'nack',
        id: msg.id,
        channel: msg.channel,
        generation: msg.generation,
        reason: 'unknown-channel',
      };
    }
    const expectedKind: BridgeSinkKind =
      msg.type === 'replace-mesh' ? 'csg-mesh' : 'grid-package';
    if (assignment.sink.kind !== expectedKind) {
      return {
        type: 'nack',
        id: msg.id,
        channel: msg.channel,
        generation: msg.generation,
        reason: 'wrong-sink-kind',
      };
    }

    const cur = this.state.get(msg.channel) ?? {
      generation: 0,
      lastAppliedId: null,
      lastContentHash: null,
      appliedCount: 0,
    };

    // 冪等な再受理: 同じ世代・同じ id・同じ内容は ack 喪失時の再送。再適用しない。
    // 同じ id・世代でも内容が違えば再送ではなく、再起動した送信側が採番を
    // 振り直した衝突。黙って捨てず、現在世代を添えて拒否し再採番を促す。
    if (msg.generation === cur.generation && cur.lastAppliedId !== null && msg.id === cur.lastAppliedId) {
      if (msg.payload.contentHash === cur.lastContentHash) {
        return { type: 'ack', id: msg.id, channel: msg.channel, generation: msg.generation, duplicate: true };
      }
      return {
        type: 'nack',
        id: msg.id,
        channel: msg.channel,
        generation: msg.generation,
        reason: 'duplicate-id-conflict',
        currentGeneration: cur.generation,
      };
    }
    // 競合規則: 新しい世代だけが正。古い（または同世代の別 id）は拒否。
    if (msg.generation <= cur.generation) {
      return {
        type: 'nack',
        id: msg.id,
        channel: msg.channel,
        generation: msg.generation,
        reason: 'stale-generation',
        currentGeneration: cur.generation,
      };
    }

    // payload 検証（失敗しても世代は消費しない）。
    const content = msg.type === 'replace-mesh' ? msg.payload.objText : msg.payload.manifestJson;
    if (!this.payloadIsValid(msg, content)) {
      return {
        type: 'nack',
        id: msg.id,
        channel: msg.channel,
        generation: msg.generation,
        reason: 'bad-payload',
      };
    }

    try {
      this.applyHandler({
        channel: msg.channel,
        sink: assignment.sink,
        generation: msg.generation,
        messageId: msg.id,
        content,
      });
    } catch {
      // 適用の失敗は世代も状態も消費しない。同じ世代・id のまま送り直せる。
      return {
        type: 'nack',
        id: msg.id,
        channel: msg.channel,
        generation: msg.generation,
        reason: 'apply-failed',
      };
    }
    this.state.set(msg.channel, {
      generation: msg.generation,
      lastAppliedId: msg.id,
      lastContentHash: msg.payload.contentHash,
      appliedCount: cur.appliedCount + 1,
    });
    return { type: 'ack', id: msg.id, channel: msg.channel, generation: msg.generation, duplicate: false };
  }

  private payloadIsValid(msg: ReplaceMessage, content: string): boolean {
    if (content.length === 0) return false;
    if (fnv1aHex(content) !== msg.payload.contentHash) return false;
    if (msg.type === 'replace-grid-package') {
      try {
        const manifest = JSON.parse(content) as Record<string, unknown>;
        return manifest.format === 'grid-package-v1';
      } catch {
        return false;
      }
    }
    // mesh: csgMeshImport の入口形（OBJテキスト）かどうかの最小確認。
    return /(^|\n)v\s/.test(content) && /(^|\n)f\s/.test(content);
  }

  /** hello を受けて自側スナップショットと突き合わせ結果を返す（適用はしない）。 */
  receiveHello(hello: HelloMessage): HelloReconciliation[] | null {
    if (hello.protocol !== BRIDGE_PROTOCOL) return null;
    const local = new Map(this.generationSnapshot().map((g) => [g.channel, g.generation]));
    return reconcileHello(local, hello);
  }
}

// ---------------------------------------------------------------- 送信側

export class BridgeSender {
  private readonly peerId: string;
  private seq = 0;
  private readonly generations = new Map<string, number>();
  private readonly pending = new Map<string, ReplaceMessage>();

  constructor(peerId: string) {
    this.peerId = peerId;
  }

  hello(): HelloMessage {
    return {
      type: 'hello',
      protocol: BRIDGE_PROTOCOL,
      peerId: this.peerId,
      generations: [...this.generations.entries()]
        .map(([channel, generation]) => ({ channel, generation }))
        .sort((a, b) => (a.channel < b.channel ? -1 : 1)),
    };
  }

  currentGeneration(channel: string): number {
    return this.generations.get(channel) ?? 0;
  }

  buildReplaceMesh(channel: string, objText: string): ReplaceMeshMessage {
    const generation = this.bump(channel);
    const msg: ReplaceMeshMessage = {
      type: 'replace-mesh',
      id: this.nextId(),
      channel,
      generation,
      payload: { format: 'obj-text', objText, contentHash: contentHashOf(objText) },
    };
    this.pending.set(msg.id, msg);
    return msg;
  }

  buildReplaceGridPackage(channel: string, manifestJson: string): ReplaceGridPackageMessage {
    const generation = this.bump(channel);
    const msg: ReplaceGridPackageMessage = {
      type: 'replace-grid-package',
      id: this.nextId(),
      channel,
      generation,
      payload: { format: 'grid-package-v1', manifestJson, contentHash: contentHashOf(manifestJson) },
    };
    this.pending.set(msg.id, msg);
    return msg;
  }

  /** ack/nack を受けて pending を整理する。stale／duplicate-id-conflict の nack では受信側世代へ採番を合わせる。 */
  handleResponse(res: BridgeResponse): void {
    if (res.type === 'ack') {
      this.pending.delete(res.id);
      return;
    }
    if (
      (res.reason === 'stale-generation' || res.reason === 'duplicate-id-conflict') &&
      typeof res.currentGeneration === 'number' &&
      Number.isInteger(res.currentGeneration) &&
      res.currentGeneration >= 0
    ) {
      this.pending.delete(res.id);
      const cur = this.generations.get(res.channel) ?? 0;
      if (res.currentGeneration > cur) this.generations.set(res.channel, res.currentGeneration);
    }
    // それ以外の nack は pending に残す（payload を直して同じ世代で送り直す判断は呼び出し側）。
    // 送り直さないと判断した場合は dropPending で取り下げること。
  }

  /** 未確認の差し替えを取り下げる。resendPending の対象から外れる。
   *  戻り値は「その id の pending が実在して消えたか」。
   *  差し替えは「新しいメッセージを build してから古い方を drop」する形で行う。 */
  dropPending(id: string): boolean {
    return this.pending.delete(id);
  }

  /** ack が来ていない差し替えを、同じ id・同じ世代のまま再送する。 */
  resendPending(): ReplaceMessage[] {
    return [...this.pending.values()];
  }

  pendingCount(): number {
    return this.pending.size;
  }

  private bump(channel: string): number {
    const next = (this.generations.get(channel) ?? 0) + 1;
    this.generations.set(channel, next);
    return next;
  }

  private nextId(): string {
    this.seq += 1;
    return `${this.peerId}-${this.seq}`;
  }
}
