import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIDGE_PROTOCOL,
  BridgeReceiver,
  BridgeSender,
  contentHashOf,
  parseBridgeMessage,
  reconcileHello,
  resolveAssignment,
  validateAssignments,
  type AppliedReplacement,
  type BridgeAssignment,
  type BridgeResponse,
  type ReplaceMessage,
} from '../lib/bridgeProtocol.ts';

// 割り当て表: 製品の受け口に対応（mesh=CSGオペランド、grid=グリッドパッケージ）
const TABLE: BridgeAssignment[] = [
  { channel: '/csg/operand-a', sink: { kind: 'csg-mesh', target: 'operand-a' } },
  { channel: '/csg/operand-b', sink: { kind: 'csg-mesh', target: 'operand-b' } },
  { channel: '/grid/density', sink: { kind: 'grid-package', target: 'density' } },
];

const OBJ_V1 = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const OBJ_V2 = 'v 0 0 0\nv 2 0 0\nv 0 2 0\nv 0 0 2\nf 1 2 3\nf 1 3 4\n';
const MANIFEST_V1 = JSON.stringify({
  format: 'grid-package-v1',
  box: { indexMin: [0, 0, 0], dims: [4, 4, 4] },
  grids: [{ name: 'density' }],
  frames: [{ index: 0, files: { density: 'f0_density.f32' } }],
});

/** 2者シミュレーションの配線: 送信側→受信側は同期配送、ack の喪失を差し込める。 */
function makePair() {
  const applied: AppliedReplacement[] = [];
  const receiver = new BridgeReceiver(TABLE, (a) => applied.push(a));
  const sender = new BridgeSender('blender-side');
  let dropNextAck = false;
  const deliver = (msg: ReplaceMessage): BridgeResponse | null => {
    const res = receiver.receive(msg);
    if (dropNextAck) {
      dropNextAck = false;
      return null; // ack が途中で消えた
    }
    sender.handleResponse(res);
    return res;
  };
  return {
    applied,
    receiver,
    sender,
    deliver,
    dropAckOnce: () => {
      dropNextAck = true;
    },
  };
}

test('正常な mesh 差し替えが適用され ack が返る', () => {
  const { applied, receiver, sender, deliver } = makePair();
  const msg = sender.buildReplaceMesh('/csg/operand-a', OBJ_V1);
  assert.equal(msg.generation, 1);
  const res = deliver(msg);
  assert.equal(res?.type, 'ack');
  assert.equal((res as { duplicate: boolean }).duplicate, false);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].sink.target, 'operand-a');
  assert.equal(applied[0].content, OBJ_V1);
  assert.equal(receiver.channelState('/csg/operand-a')?.generation, 1);
  assert.equal(sender.pendingCount(), 0);

  const res2 = deliver(sender.buildReplaceMesh('/csg/operand-a', OBJ_V2));
  assert.equal(res2?.type, 'ack');
  assert.equal(receiver.channelState('/csg/operand-a')?.appliedCount, 2);
});

test('正常な grid-package 差し替えが適用される', () => {
  const { applied, sender, deliver } = makePair();
  const res = deliver(sender.buildReplaceGridPackage('/grid/density', MANIFEST_V1));
  assert.equal(res?.type, 'ack');
  assert.equal(applied.length, 1);
  assert.equal(applied[0].sink.kind, 'grid-package');
  assert.equal(JSON.parse(applied[0].content).format, 'grid-package-v1');
});

test('古い世代の差し替えは拒否され適用されない（競合: 新しい世代が正）', () => {
  const { applied, receiver, sender, deliver } = makePair();
  deliver(sender.buildReplaceMesh('/csg/operand-a', OBJ_V1)); // gen 1
  const newer = sender.buildReplaceMesh('/csg/operand-a', OBJ_V2); // gen 2
  deliver(newer);
  assert.equal(applied.length, 2);

  // 遅れて届いた gen 1 の別メッセージ（同時編集で負けた側）
  const stale: ReplaceMessage = {
    type: 'replace-mesh',
    id: 'other-peer-1',
    channel: '/csg/operand-a',
    generation: 1,
    payload: { format: 'obj-text', objText: OBJ_V1, contentHash: contentHashOf(OBJ_V1) },
  };
  const res = receiver.receive(stale);
  assert.equal(res.type, 'nack');
  assert.equal((res as { reason: string }).reason, 'stale-generation');
  assert.equal((res as { currentGeneration?: number }).currentGeneration, 2);
  assert.equal(applied.length, 2); // 増えていない

  // 同世代の別 id も競合として拒否
  const sameGen: ReplaceMessage = { ...stale, id: 'other-peer-2', generation: 2 };
  const res2 = receiver.receive(sameGen);
  assert.equal(res2.type, 'nack');
  assert.equal(applied.length, 2);
});

test('未知チャンネルは nack で拒否される', () => {
  const { applied, receiver } = makePair();
  const msg: ReplaceMessage = {
    type: 'replace-mesh',
    id: 'x-1',
    channel: '/csg/unknown',
    generation: 1,
    payload: { format: 'obj-text', objText: OBJ_V1, contentHash: contentHashOf(OBJ_V1) },
  };
  const res = receiver.receive(msg);
  assert.equal(res.type, 'nack');
  assert.equal((res as { reason: string }).reason, 'unknown-channel');
  assert.equal(applied.length, 0);
});

test('受け口の種類が違うチャンネルへの差し替えは wrong-sink-kind で拒否', () => {
  const { applied, receiver } = makePair();
  const msg: ReplaceMessage = {
    type: 'replace-mesh',
    id: 'x-2',
    channel: '/grid/density',
    generation: 1,
    payload: { format: 'obj-text', objText: OBJ_V1, contentHash: contentHashOf(OBJ_V1) },
  };
  const res = receiver.receive(msg);
  assert.equal(res.type, 'nack');
  assert.equal((res as { reason: string }).reason, 'wrong-sink-kind');
  assert.equal(applied.length, 0);
});

test('ack 喪失時の再送で二重適用しない（同じ id・同じ世代は冪等な ack）', () => {
  const { applied, receiver, sender, deliver, dropAckOnce } = makePair();
  const msg = sender.buildReplaceMesh('/csg/operand-a', OBJ_V1);
  dropAckOnce();
  const lost = deliver(msg);
  assert.equal(lost, null); // ack は消えた
  assert.equal(applied.length, 1); // 適用自体は済んでいる
  assert.equal(sender.pendingCount(), 1); // 送信側は未確認のまま

  const resends = sender.resendPending();
  assert.equal(resends.length, 1);
  assert.equal(resends[0].id, msg.id);
  assert.equal(resends[0].generation, msg.generation);

  const res = deliver(resends[0]);
  assert.equal(res?.type, 'ack');
  assert.equal((res as { duplicate: boolean }).duplicate, true);
  assert.equal(applied.length, 1); // 二重適用なし
  assert.equal(receiver.channelState('/csg/operand-a')?.appliedCount, 1);
  assert.equal(sender.pendingCount(), 0);
});

test('payload が壊れていれば nack で、世代は消費されない', () => {
  const { applied, receiver, sender } = makePair();
  const good = sender.buildReplaceMesh('/csg/operand-a', OBJ_V1);
  const broken: ReplaceMessage = {
    ...good,
    payload: { ...good.payload, contentHash: 'deadbeef' },
  };
  const res = receiver.receive(broken);
  assert.equal(res.type, 'nack');
  assert.equal((res as { reason: string }).reason, 'bad-payload');
  assert.equal(applied.length, 0);
  // 同じ世代の正しい payload はそのまま通る
  const res2 = receiver.receive(good);
  assert.equal(res2.type, 'ack');
  assert.equal(applied.length, 1);

  // grid の format 不一致も bad-payload
  const badManifest = JSON.stringify({ format: 'something-else' });
  const badGrid: ReplaceMessage = {
    type: 'replace-grid-package',
    id: 'g-1',
    channel: '/grid/density',
    generation: 1,
    payload: {
      format: 'grid-package-v1',
      manifestJson: badManifest,
      contentHash: contentHashOf(badManifest),
    },
  };
  const res3 = receiver.receive(badGrid);
  assert.equal(res3.type, 'nack');
  assert.equal((res3 as { reason: string }).reason, 'bad-payload');
});

test('hello の突き合わせ: 世代が新しい方が勝者、hello 自体は適用しない', () => {
  const { applied, receiver, sender, deliver } = makePair();
  deliver(sender.buildReplaceMesh('/csg/operand-a', OBJ_V1));
  deliver(sender.buildReplaceMesh('/csg/operand-a', OBJ_V2)); // local gen 2

  const hello = {
    type: 'hello' as const,
    protocol: BRIDGE_PROTOCOL,
    peerId: 'other',
    generations: [
      { channel: '/csg/operand-a', generation: 1 }, // local の方が新しい
      { channel: '/grid/density', generation: 3 }, // remote の方が新しい
    ],
  };
  const rec = receiver.receiveHello(hello);
  assert.ok(rec);
  const a = rec.find((r) => r.channel === '/csg/operand-a');
  const g = rec.find((r) => r.channel === '/grid/density');
  assert.equal(a?.winner, 'local');
  assert.equal(a?.needsResyncFromRemote, false);
  assert.equal(g?.winner, 'remote');
  assert.equal(g?.needsResyncFromRemote, true);
  assert.equal(applied.length, 2); // hello では何も適用されていない

  // プロトコル不一致の hello は null
  assert.equal(receiver.receiveHello({ ...hello, protocol: 'other-v9' }), null);
  // reconcileHello 単体でも等世代は equal
  const eq = reconcileHello(new Map([['/x', 2]]), {
    type: 'hello',
    protocol: BRIDGE_PROTOCOL,
    peerId: 'p',
    generations: [{ channel: '/x', generation: 2 }],
  });
  assert.equal(eq[0].winner, 'equal');
});

test('stale の nack を受けた送信側は受信側世代へ採番を合わせる', () => {
  const { sender, deliver } = makePair();
  deliver(sender.buildReplaceMesh('/csg/operand-b', OBJ_V1)); // gen 1 適用
  // 別経路で受信側だけ gen 5 まで進んだ状況を、nack の currentGeneration で知る
  sender.handleResponse({
    type: 'nack',
    id: 'whatever',
    channel: '/csg/operand-b',
    generation: 2,
    reason: 'stale-generation',
    currentGeneration: 5,
  });
  assert.equal(sender.currentGeneration('/csg/operand-b'), 5);
  const next = sender.buildReplaceMesh('/csg/operand-b', OBJ_V2);
  assert.equal(next.generation, 6);
});

test('割り当て表の検証と解決（不正行は理由付きで落ちる）', () => {
  const { table, dropped } = validateAssignments([
    { channel: '/csg/operand-a', sink: { kind: 'csg-mesh', target: 'operand-a' } },
    { channel: 'no-slash', sink: { kind: 'csg-mesh', target: 'x' } },
    { channel: '/csg/operand-a', sink: { kind: 'csg-mesh', target: 'dup' } },
    { channel: '/grid/density', sink: { kind: 'bogus', target: 'x' } },
    'garbage',
  ]);
  assert.equal(table.length, 1);
  assert.equal(dropped.length, 4);
  assert.deepEqual(
    dropped.map((d) => d.reason),
    ['invalid-channel', 'duplicate-channel', 'invalid-sink', 'not-an-object'],
  );
  assert.equal(resolveAssignment(table, '/csg/operand-a')?.sink.target, 'operand-a');
  assert.equal(resolveAssignment(table, '/none'), undefined);
});

test('ワイヤ形式の構造検証 parseBridgeMessage', () => {
  const { sender } = makePair();
  const msg = sender.buildReplaceMesh('/csg/operand-a', OBJ_V1);
  assert.deepEqual(parseBridgeMessage(JSON.parse(JSON.stringify(msg))), msg);
  assert.deepEqual(parseBridgeMessage(sender.hello())?.type, 'hello');
  assert.equal(parseBridgeMessage({ type: 'replace-mesh', id: 'x' }), null);
  assert.equal(parseBridgeMessage({ type: 'nope' }), null);
  assert.equal(parseBridgeMessage(null), null);
  assert.equal(parseBridgeMessage('text'), null);
});
