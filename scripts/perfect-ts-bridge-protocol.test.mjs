#!/usr/bin/env node
// perfect-ts-bridge-protocol.test.mjs — 単位 #381
// PERFECT-TS-BRIDGEPROTOCOL
//
// 対象: lib/bridgeProtocol.ts（ブリッジ規約）のテスト強化。
// 変異実測（2026-12-15）で生き残った21件を対象に、
// チャンネル検証・割り当て表・ハッシュ・メッセージ解析を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-bridge-protocol.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/bridgeProtocol.ts');

check('規約名', M.BRIDGE_PROTOCOL === 'ki11-bridge-v1');
check('チャンネル 正常', M.isValidBridgeChannel('/mesh') === true && M.isValidBridgeChannel('/a') === true);
check('チャンネル 不正', M.isValidBridgeChannel('/') === false
  && M.isValidBridgeChannel('mesh') === false
  && M.isValidBridgeChannel('/a b') === false
  && M.isValidBridgeChannel(3) === false);
check('割り当て 正常', (() => {
  const v = M.validateAssignments([{ channel: '/mesh', sink: { kind: 'csg-mesh', target: 't' } }]);
  return v.table.length === 1 && v.dropped.length === 0;
})());
check('割り当て 不正sink', M.validateAssignments(
  [{ channel: '/mesh', sink: { kind: 'bogus', target: 't' } }]).dropped.length === 1);
check('割り当て 空target', M.validateAssignments(
  [{ channel: '/mesh', sink: { kind: 'csg-mesh', target: '' } }]).dropped.length === 1);
check('割り当て 1文字target', M.validateAssignments(
  [{ channel: '/mesh', sink: { kind: 'grid-package', target: 'x' } }]).table.length === 1);
check('割り当て 非オブジェクト', M.validateAssignments(['x']).dropped.length === 1);
check('割り当て 非配列', M.validateAssignments('x').dropped.length === 1);
check('ハッシュ 空', M.fnv1aHex('') === '811c9dc5');
check('ハッシュ 値', M.fnv1aHex('a') === 'e40c292c' && M.contentHashOf('a') === 'e40c292c');
check('hello 解析', M.parseBridgeMessage({
  type: 'hello', protocol: 'ki11-bridge-v1', peerId: 'p',
  generations: [{ channel: '/mesh', generation: 0 }],
}) !== null);
check('hello 世代負は不可', M.parseBridgeMessage({
  type: 'hello', protocol: 'ki11-bridge-v1', peerId: 'p',
  generations: [{ channel: '/mesh', generation: -1 }],
}) === null);
check('ack 解析', M.parseBridgeMessage({
  type: 'ack', id: 'i', channel: '/mesh', generation: 1, duplicate: false,
}) !== null);
check('ack id空は不可', M.parseBridgeMessage({
  type: 'ack', id: '', channel: '/mesh', generation: 1, duplicate: false,
}) === null);

console.log(`perfect-ts-bridge-protocol: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
