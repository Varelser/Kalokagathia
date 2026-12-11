import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BridgeSender, contentHashOf } from '../lib/bridgeProtocol.ts';
import {
  Ki11BridgeClient,
  Ki11GridDataAssembler,
  applyGridPackageReplacement,
  base64ToBytes,
  bytesToBase64,
  chunkGridFile,
  gridFilesRequiredBy,
  loadKi11Assignments,
  saveKi11Assignments,
  validateKi11Assignments,
  type Ki11GridApplyResult,
  type Ki11SocketLike,
} from '../lib/ki11Bridge.ts';

// ------------------------------------------------------------ フェイクソケット

class FakeSocket implements Ki11SocketLike {
  readyState = 0;
  peer: FakeSocket | null = null;
  /** When true, send() records but does not deliver (a lost frame). */
  muted = false;
  readonly sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  send(data: string): void {
    this.sent.push(data);
    if (!this.muted) this.peer?.deliver(data);
  }
  deliver(data: string): void {
    this.onmessage?.({ data });
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
}

interface Harness {
  a: Ki11BridgeClient;
  b: Ki11BridgeClient;
  aSockets: FakeSocket[];
  bSockets: FakeSocket[];
  appliedMesh: { key: string; objText: string; channel: string; generation: number }[];
  appliedGrid: { result: Ki11GridApplyResult; channel: string; generation: number }[];
  connectLatest: () => void;
}

function makePair(): Harness {
  const aSockets: FakeSocket[] = [];
  const bSockets: FakeSocket[] = [];
  const appliedMesh: Harness['appliedMesh'] = [];
  const appliedGrid: Harness['appliedGrid'] = [];
  const a = new Ki11BridgeClient('ws://127.0.0.1:8767', () => {
    const s = new FakeSocket();
    aSockets.push(s);
    return s;
  }, 'product');
  const b = new Ki11BridgeClient('ws://127.0.0.1:8767', () => {
    const s = new FakeSocket();
    bSockets.push(s);
    return s;
  }, 'peer');
  b.callbacks = {
    onApplyMesh: (key, objText, info) => {
      appliedMesh.push({ key, objText, channel: info.channel, generation: info.generation });
    },
    onApplyGrid: (result, info) => {
      appliedGrid.push({ result, channel: info.channel, generation: info.generation });
    },
  };
  const connectLatest = () => {
    const as = aSockets[aSockets.length - 1];
    const bs = bSockets[bSockets.length - 1];
    as.peer = bs;
    bs.peer = as;
    as.open();
    bs.open();
  };
  return { a, b, aSockets, bSockets, appliedMesh, appliedGrid, connectLatest };
}

const TABLE = [
  { channel: '/csg/a', sink: { kind: 'csg-mesh', target: 'operand-a' } },
  { channel: '/csg/b', sink: { kind: 'csg-mesh', target: 'operand-b' } },
  { channel: '/grid/d', sink: { kind: 'grid-package', target: 'density' } },
] as const;

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';

function densityPackage(): { manifestJson: string; files: Record<string, Uint8Array> } {
  const dims = 4;
  const values = new Float32Array(dims * dims * dims);
  for (let i = 0; i < values.length; i++) values[i] = i / values.length;
  const bytes = new Uint8Array(values.buffer);
  const manifest = {
    format: 'grid-package-v1',
    box: { indexMin: [0, 0, 0], dims: [dims, dims, dims] },
    transform: { voxelSize: [0.5, 0.5, 0.5], indexOriginWorld: [-1, -1, -1] },
    grids: [{ name: 'density' }],
    unmappedGrids: [],
    frames: [
      { index: 0, files: { density: 'f0000_density.f32' } },
      { index: 1, files: { density: 'f0001_density.f32' } },
    ],
  };
  return {
    manifestJson: JSON.stringify(manifest),
    files: { 'f0001_density.f32': bytes },
  };
}

// ------------------------------------------------------------ 割り当て表

test('割り当て表: 未知の受け口は理由付きで落ち、正しい行は残る', () => {
  const { table, dropped } = validateKi11Assignments([
    { channel: '/csg/a', sink: { kind: 'csg-mesh', target: 'operand-a' } },
    { channel: '/csg/x', sink: { kind: 'csg-mesh', target: 'operand-z' } },
    { channel: '/grid/p', sink: { kind: 'grid-package', target: 'pyro' } },
    { channel: '/grid/q', sink: { kind: 'grid-package', target: 'sdf' } },
    { channel: 'no-slash', sink: { kind: 'csg-mesh', target: 'operand-a' } },
  ]);
  assert.equal(table.length, 2);
  const reasons = dropped.map((d) => d.reason);
  assert.ok(reasons.includes('unknown-mesh-target'));
  assert.ok(reasons.includes('unknown-grid-target'));
  assert.ok(reasons.includes('invalid-channel'));
});

test('割り当て表: localStorage への保存と読み戻しが往復する', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  saveKi11Assignments(storage, [...TABLE]);
  const loaded = loadKi11Assignments(storage);
  assert.equal(loaded.table.length, 3);
  assert.equal(loaded.dropped.length, 0);
  assert.deepEqual(loaded.table[0], TABLE[0]);
});

// ------------------------------------------------------------ チャンク搬送

test('base64 と チャンク分割・再組立がバイト単位で往復する', () => {
  const raw = new Uint8Array(600_000);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 31) % 251;
  assert.deepEqual(base64ToBytes(bytesToBase64(raw)), raw);

  const chunks = chunkGridFile('t-1', 'f.f32', raw);
  assert.equal(chunks.length, 3); // 600000 / 262144 -> 3
  const assembler = new Ki11GridDataAssembler();
  assert.equal(assembler.isComplete('t-1', ['f.f32']), false);
  // 逆順＋重複を混ぜても揃う
  assembler.addChunk(chunks[2]);
  assembler.addChunk(chunks[0]);
  assembler.addChunk(chunks[0]);
  assert.equal(assembler.isComplete('t-1', ['f.f32']), false);
  assembler.addChunk(chunks[1]);
  assert.equal(assembler.isComplete('t-1', ['f.f32']), true);
  const taken = assembler.take('t-1', ['f.f32']);
  assert.ok(taken);
  assert.deepEqual(taken['f.f32'], raw);
});

test('gridFilesRequiredBy: 最終フレームのファイルだけを要し、壊れた manifest は空', () => {
  const { manifestJson } = densityPackage();
  assert.deepEqual(gridFilesRequiredBy(manifestJson), ['f0001_density.f32']);
  assert.deepEqual(gridFilesRequiredBy('{not json'), []);
  assert.deepEqual(gridFilesRequiredBy('{"format":"other"}'), []);
});

// ------------------------------------------------------------ grid 適用（純関数）

test('grid 適用: density は最終フレームから DensityField を作る', () => {
  const { manifestJson, files } = densityPackage();
  const result = applyGridPackageReplacement(manifestJson, files, 'density');
  assert.equal(result.ok, true);
  assert.equal(result.frameIndex, 1);
  assert.ok(result.densityField);
  assert.equal(result.densityField.resolution, 4);
  assert.equal(result.densityField.extent, 1);
  assert.equal(result.densityField.values.length, 64);
  assert.equal(result.densityField.values[63], 63 / 64);
  assert.deepEqual(result.report?.knownGrids, ['density']);
});

test('grid 適用: 非立方体はエラー、pyro はオプション無しではエラー、有れば seed ができる', () => {
  const bad = {
    format: 'grid-package-v1',
    box: { indexMin: [0, 0, 0], dims: [4, 4, 2] },
    transform: { voxelSize: [0.5, 0.5, 0.5], indexOriginWorld: [-1, -1, -1] },
    grids: [{ name: 'density' }],
    unmappedGrids: [],
    frames: [{ index: 0, files: { density: 'f.f32' } }],
  };
  const badResult = applyGridPackageReplacement(
    JSON.stringify(bad),
    { 'f.f32': new Uint8Array(4 * 4 * 2 * 4) },
    'density',
  );
  assert.equal(badResult.ok, false);

  const { manifestJson, files } = densityPackage();
  const noOpts = applyGridPackageReplacement(manifestJson, files, 'pyro');
  assert.equal(noOpts.ok, false);
  const seeded = applyGridPackageReplacement(manifestJson, files, 'pyro', {
    resolution: 32,
    halfExtent: 1,
    temperatureScale: 300,
  });
  assert.equal(seeded.ok, true);
  assert.ok(seeded.pyroSeed);
  assert.equal(seeded.pyroSeed.density.length, 32 * 32 * 32);
  assert.ok(seeded.pyroSeed.report.gridsAbsent.includes('temperature'));
});

// ------------------------------------------------------------ クライアント配線

test('配線: mesh 差し替えが相手に適用され ack が戻る', () => {
  const h = makePair();
  h.b.setAssignments([...TABLE]);
  h.a.start();
  h.b.start();
  h.connectLatest();
  assert.equal(h.b.snapshot.connected, true);

  const sent = h.a.sendMesh('/csg/a', OBJ);
  assert.equal(sent.ok, true);
  assert.equal(h.appliedMesh.length, 1);
  assert.equal(h.appliedMesh[0].key, 'gpgpuCsgMeshObjText');
  assert.equal(h.appliedMesh[0].objText, OBJ);
  const channel = h.b.snapshot.channels.find((c) => c.channel === '/csg/a');
  assert.equal(channel?.generation, 1);
  assert.equal(channel?.appliedCount, 1);
  assert.equal(h.a.snapshot.pendingCount, 0);
  h.a.stop();
  h.b.stop();
});

test('配線: 未知チャンネルは nack で、適用は起きない', () => {
  const h = makePair();
  h.b.setAssignments([...TABLE]);
  h.a.start();
  h.b.start();
  h.connectLatest();
  h.a.sendMesh('/unknown', OBJ);
  assert.equal(h.appliedMesh.length, 0);
  const nack = h.a.snapshot.events.find((e) => e.kind === 'nack');
  assert.equal(nack?.reason, 'unknown-channel');
  // 未知チャンネルの nack は pending に残る（直して送り直す判断は呼び出し側）
  assert.equal(h.a.snapshot.pendingCount, 1);
  h.a.stop();
  h.b.stop();
});

test('配線: 古い世代は stale-generation の nack で拒否される', () => {
  const h = makePair();
  h.b.setAssignments([...TABLE]);
  h.a.start();
  h.b.start();
  h.connectLatest();
  h.a.sendMesh('/csg/a', OBJ); // generation 1
  h.a.sendMesh('/csg/a', OBJ); // generation 2

  // 世代1の手組みメッセージを後から流す
  const stale = {
    type: 'replace-mesh',
    id: 'peer-99',
    channel: '/csg/a',
    generation: 1,
    payload: { format: 'obj-text', objText: OBJ, contentHash: contentHashOf(OBJ) },
  };
  h.aSockets[0].send(JSON.stringify(stale));
  assert.equal(h.appliedMesh.length, 2); // 増えない
  const nack = h.b.snapshot.events.filter((e) => e.kind === 'nack').pop();
  assert.equal(nack?.reason, 'stale-generation');
  h.a.stop();
  h.b.stop();
});

test('配線: ack 喪失時の再送で二重適用しない', () => {
  const h = makePair();
  h.b.setAssignments([...TABLE]);
  h.a.start();
  h.b.start();
  h.connectLatest();
  // B -> A の ack を1回落とす
  h.bSockets[0].muted = true;
  h.a.sendMesh('/csg/a', OBJ);
  assert.equal(h.appliedMesh.length, 1);
  assert.equal(h.a.snapshot.pendingCount, 1);
  h.bSockets[0].muted = false;
  h.a.resendPending();
  assert.equal(h.appliedMesh.length, 1); // 再適用しない
  assert.equal(h.a.snapshot.pendingCount, 0); // duplicate ack で片付く
  const dupAck = h.a.snapshot.events.filter((e) => e.kind === 'ack').pop();
  assert.equal(dupAck?.duplicate, true);
  h.a.stop();
  h.b.stop();
});

test('配線: grid 差し替えはチャンクが先行し、相手で DensityField ができる', () => {
  const h = makePair();
  h.b.setAssignments([...TABLE]);
  h.a.start();
  h.b.start();
  h.connectLatest();
  const { manifestJson, files } = densityPackage();
  const sent = h.a.sendGridPackage('/grid/d', manifestJson, files);
  assert.equal(sent.ok, true);
  // 送信順: チャンクが replace 本体より前
  const kinds = h.aSockets[0].sent.map((s) => (JSON.parse(s) as { type: string }).type);
  const firstChunk = kinds.indexOf('ki11-grid-data');
  const replaceAt = kinds.indexOf('replace-grid-package');
  assert.ok(firstChunk >= 0 && replaceAt > firstChunk);
  assert.equal(h.appliedGrid.length, 1);
  assert.equal(h.appliedGrid[0].result.ok, true);
  assert.equal(h.appliedGrid[0].result.densityField?.resolution, 4);
  assert.equal(h.b.snapshot.lastGrid?.ok, true);
  assert.equal(h.a.snapshot.pendingCount, 0);
  h.a.stop();
  h.b.stop();
});

test('配線: grid 本体がデータより先に着いたら保持され、揃った時点で適用される', () => {
  const h = makePair();
  h.b.setAssignments([...TABLE]);
  h.a.start();
  h.b.start();
  h.connectLatest();
  const { manifestJson, files } = densityPackage();
  // 核の Sender で本体だけを先に送る（チャンクは後から手で流す）
  const raw = new BridgeSender('peer');
  const msg = raw.buildReplaceGridPackage('/grid/d', manifestJson);
  h.bSockets[0].deliver(JSON.stringify(msg));
  assert.equal(h.appliedGrid.length, 0);
  const waiting = h.b.snapshot.events.find((e) => e.kind === 'waiting-data');
  assert.ok(waiting);
  // チャンクを流すと適用され ack が返る
  const chunks = chunkGridFile(msg.id, 'f0001_density.f32', files['f0001_density.f32']);
  for (const chunk of chunks) h.bSockets[0].deliver(JSON.stringify(chunk));
  assert.equal(h.appliedGrid.length, 1);
  assert.equal(h.appliedGrid[0].result.ok, true);
  h.a.stop();
  h.b.stop();
});

test('配線: hello の突き合わせで相手の世代が新しいチャンネルが分かる', () => {
  const h = makePair();
  h.b.setAssignments([...TABLE]);
  h.a.start();
  h.b.start();
  h.connectLatest();
  h.a.sendMesh('/csg/a', OBJ); // A の送信側世代は 1 になる

  // B を新しいクライアントに替える（受信世代 0 の状態）
  const b2Sockets: FakeSocket[] = [];
  const b2 = new Ki11BridgeClient('ws://127.0.0.1:8767', () => {
    const s = new FakeSocket();
    b2Sockets.push(s);
    return s;
  }, 'peer');
  b2.setAssignments([...TABLE]);
  b2.start();
  const as = h.aSockets[0];
  const bs = b2Sockets[0];
  as.peer = bs;
  bs.peer = as;
  bs.open();
  // A の現在の hello（送信側世代 1）を b2 へ渡す
  const hello = { type: 'hello', protocol: 'ki11-bridge-v1', peerId: 'product', generations: [{ channel: '/csg/a', generation: 1 }] };
  bs.deliver(JSON.stringify(hello));
  const rec = b2.snapshot.reconciliation?.find((r) => r.channel === '/csg/a');
  assert.equal(rec?.winner, 'remote');
  assert.equal(rec?.needsResyncFromRemote, true);
  h.a.stop();
  h.b.stop();
  b2.stop();
});

test('配線: 切断すると未接続状態になり、再接続で hello が再び流れる', async () => {
  const h = makePair();
  h.b.setAssignments([...TABLE]);
  h.a.start();
  h.b.start();
  h.connectLatest();
  assert.equal(h.a.snapshot.connected, true);
  h.aSockets[0].close();
  assert.equal(h.a.snapshot.connected, false);
  // 再接続（バックオフ最小 750ms）を待つ
  const deadline = Date.now() + 4000;
  while (h.aSockets.length < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(h.aSockets.length, 2);
  h.connectLatest();
  assert.equal(h.a.snapshot.connected, true);
  const hellos = h.aSockets[1].sent.map((s) => (JSON.parse(s) as { type: string }).type);
  assert.ok(hellos.includes('hello'));
  h.a.stop();
  h.b.stop();
});
