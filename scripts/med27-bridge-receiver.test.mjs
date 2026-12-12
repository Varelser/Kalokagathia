// MED-27 dedicated tests: BridgeReceiver idempotency must
// compare content (S8-#8). A resend with the same id,
// generation AND content is a duplicate; the same id and
// generation with different content (a restarted sender
// that renumbered) must be refused loudly, never dropped
// silently. An apply-handler failure must come back as a
// nack, not an exception. Run from the isolated tree root.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const BUNDLE = join(ROOT, 'scripts', `.med27-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { BridgeReceiver, BridgeSender, parseBridgeMessage } from './lib/bridgeProtocol.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
let M;
try {
  M = await import(pathToFileURL(BUNDLE).href);
} finally {
  try { unlinkSync(BUNDLE); } catch {}
}

const TABLE = [
  { channel: '/csg/operand-a', sink: { kind: 'csg-mesh', target: 'operand-a' } },
  { channel: '/grid/density', sink: { kind: 'grid-package', target: 'density' } },
];
const OBJ_V1 = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const OBJ_V2 = 'v 0 0 0\nv 2 0 0\nv 0 2 0\nv 0 0 2\nf 1 2 3\nf 1 3 4\n';

// ---- true resend vs restarted sender ---------------------------------------
{
  const applied = [];
  const receiver = new M.BridgeReceiver(TABLE, (a) => applied.push(a));
  const sender = new M.BridgeSender('peer');
  const msg = sender.buildReplaceMesh('/csg/operand-a', OBJ_V1);
  const first = receiver.receive(msg);
  check('first delivery applies and acks', first.type === 'ack' && first.duplicate === false && applied.length === 1, JSON.stringify(first));

  const resend = receiver.receive(msg);
  check('same id + generation + content is a duplicate ack without re-applying',
    resend.type === 'ack' && resend.duplicate === true && applied.length === 1, JSON.stringify(resend));

  // A restarted sender with the same peer id renumbers from
  // scratch: same id, same generation, different content.
  const restarted = new M.BridgeSender('peer');
  const clash = restarted.buildReplaceMesh('/csg/operand-a', OBJ_V2);
  check('restarted sender reproduces the same id and generation',
    clash.id === msg.id && clash.generation === msg.generation, `${clash.id} / ${clash.generation}`);
  const refused = receiver.receive(clash);
  check('same id + generation but different content is refused, not silently dropped',
    refused.type === 'nack' && refused.reason === 'duplicate-id-conflict', JSON.stringify(refused));
  check('the refusal carries the current generation for renumbering',
    refused.currentGeneration === 1, JSON.stringify(refused));
  check('the clashing content was not applied',
    applied.length === 1 && receiver.channelState('/csg/operand-a').appliedCount === 1, JSON.stringify(receiver.channelState('/csg/operand-a')));

  restarted.handleResponse(refused);
  check('the sender adopts the receiver generation from the refusal',
    restarted.currentGeneration('/csg/operand-a') === 1, String(restarted.currentGeneration('/csg/operand-a')));
  const retry = restarted.buildReplaceMesh('/csg/operand-a', OBJ_V2);
  const retryRes = receiver.receive(retry);
  check('the renumbered retry applies cleanly',
    retry.generation === 2 && retryRes.type === 'ack' && applied.length === 2 && applied[1].content === OBJ_V2, JSON.stringify(retryRes));
}

// ---- apply-handler failure ---------------------------------------------------
{
  let failOnce = true;
  const applied = [];
  const receiver = new M.BridgeReceiver(TABLE, (a) => {
    if (failOnce) { failOnce = false; throw new Error('sink exploded'); }
    applied.push(a);
  });
  const sender = new M.BridgeSender('peer');
  const msg = sender.buildReplaceMesh('/csg/operand-a', OBJ_V1);
  let res;
  let escaped = '';
  try { res = receiver.receive(msg); } catch (e) { escaped = String(e && e.message || e); }
  check('an apply-handler exception comes back as a nack, never thrown',
    escaped === '' && res && res.type === 'nack' && res.reason === 'apply-failed', escaped || JSON.stringify(res));
  check('a failed apply consumes no generation and records nothing',
    receiver.channelState('/csg/operand-a') === undefined, JSON.stringify(receiver.channelState('/csg/operand-a')));
  const retry = receiver.receive(msg);
  check('the same message can be resent after the handler recovers',
    retry.type === 'ack' && retry.duplicate === false && applied.length === 1, JSON.stringify(retry));
}

// ---- wire format --------------------------------------------------------------
{
  const base = { type: 'nack', id: 'peer-1', channel: '/csg/operand-a', generation: 1 };
  check('the parser accepts the new nack reasons',
    M.parseBridgeMessage({ ...base, reason: 'duplicate-id-conflict', currentGeneration: 1 }) !== null
      && M.parseBridgeMessage({ ...base, reason: 'apply-failed' }) !== null);
  check('the parser still rejects unknown nack reasons',
    M.parseBridgeMessage({ ...base, reason: 'some-new-reason' }) === null);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
