#!/usr/bin/env node
// named-signal-source-u77e-stage2.test.mjs — U7-7 E stage 2: a named
// external signal (OSC address) as a modulation source of its own.
//
// Pins (brief §3, values registered before implementation):
// (1) discrimination: a 'signal' route moves ONLY its target's
//     effective value. The base config object keeps every value (it is
//     deep-frozen here), no other effective key differs, and nothing
//     outside the target is used as a relay.
// (2) the received value reaches the drive through the OSC conversion
//     (0 / 0.75 / 1.0 measured end to end from a real UDP packet
//     through tools/osc-bridge; the conversion's edges measured at the
//     store).
// (3) silence: 1000 ms after the last reception the value still
//     holds, past that it is 0; a new message revives it.
// (4) defaults: without a 'signal' route the engine output is
//     identical whatever the store holds, and the eight existing kinds
//     reproduce the digest measured on the base tree.
// (5) persistence: the route (name included) round-trips through
//     modulationSetup and modulationGraph; malformed names never throw
//     and read 0.
// (6) wiring: the OSC section feeds the store before the learn branch
//     and leaves the assignment path as it was; both source selects
//     offer the kind; every string exists in both languages.
//
// Run: node scripts/named-signal-source-u77e-stage2.test.mjs
//   --digest <root>  prints the (4) digest of another tree and exits

import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import dgram from 'node:dgram';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const digestFlag = process.argv.indexOf('--digest');
const ROOT = digestFlag > 0 ? resolve(process.argv[digestFlag + 1]) : HERE;

let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || detail === '' ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const hasSignals = existsSync(join(ROOT, 'lib/namedSignals.ts'));
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u77e-stage2-')), 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export * from './lib/modulation';
      export { getNoiseLinkReceiver } from './lib/noiseLink';
      export { setDataTable } from './lib/dataTable';
      export { PARAMETER_CATALOG } from './lib/parameterCatalog';
      export { DEFAULT_CONFIG } from './lib/appStateConfig';
      export { oscValueToRatio } from './lib/oscControl';
      export { UI_STRINGS } from './lib/uiStrings';
      ${hasSignals ? "export * from './lib/namedSignals';" : ''}
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const M = await import(pathToFileURL(BUNDLE).href);
rmSync(dirname(BUNDLE), { recursive: true });

const TARGET = 'gpgpuGravity';
const entry = M.PARAMETER_CATALOG.find((candidate) => candidate.key === TARGET);
const makeSetup = (routes) => ({ ...M.createDefaultModulationSetup(), enabled: true, routes });
const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
};
const base = deepFreeze({ ...structuredClone(M.DEFAULT_CONFIG), [TARGET]: 0 });
const baseJson = JSON.stringify(base);
const changedKeys = (a, b) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));

// Existing kinds over a fixed (time, input) grid. Every live input is
// fed deterministically; the noise state is re-fed on each step.
function existingKindsDigest() {
  // Mid-range base, so both signal directions show up unclamped.
  const midBase = { ...base, [TARGET]: 1 };
  M.setDataTable({ columns: ['a', 'b'], rows: [[0, 5], [1, 3], [4, 1], [2, 9]], mins: [0, 1], maxs: [4, 9] });
  const kinds = {
    lfo: { kind: 'lfo', index: 1 },
    audio: { kind: 'audio', band: 'bass' },
    noise: { kind: 'noise', source: 'layer1' },
    vnoise: { kind: 'vnoise', seed: 7, rate: 0.7, octaves: 3 },
    envelope: { kind: 'envelope', trigger: 'audio', attack: 0.05, decay: 0.5 },
    data: { kind: 'data', column: 'a', rate: 3 },
    uparam: { kind: 'uparam', name: 'undeclared' },
    expr: { kind: 'expr', text: 'x*0.5+p_gpgpugravity*0.25', input: { kind: 'audio', band: 'treble' } },
  };
  const rows = [];
  for (const [label, source] of Object.entries(kinds)) {
    const setup = makeSetup([
      { id: `d-${label}`, source, target: TARGET, depth: 0.4 },
      { id: `d-${label}-chained`, source, target: 'layer2FlowSpeed', depth: -0.3, lag: 0.2, chain: [{ op: 'spring', freq: 2, damping: 0.4 }] },
    ]);
    for (let step = 0; step < 60; step += 1) {
      const time = step * 0.05;
      const wave = (step % 11) / 10;
      const audio = { bass: wave, treble: 1 - wave, pulse: step % 20 === 10 ? 1 : 0, bandA: 0, bandB: 0, sub: 0, low: 0, mid: 0, high: 0, presence: 0, level: wave };
      M.getNoiseLinkReceiver().handleMessage(
        { app: 'noise', type: 'state', ts: 0, master: 1, layers: [{ type: 'pink', gain: wave, on: true }], binauralHz: null, playing: true },
        Date.now(),
      );
      const next = M.applyModulation(midBase, setup, time, audio);
      rows.push([label, step, next[TARGET], next.layer2FlowSpeed]);
    }
    rows.push([label, M.describeModulationSource(source), M.serializeModulationSetup(setup)]);
  }
  M.getNoiseLinkReceiver().stop();
  M.setDataTable(null);
  const distinct = Object.keys(kinds).map((label) => new Set(rows.filter((row) => row[0] === label && row.length === 4).map((row) => row[2])).size);
  return { digest: createHash('sha256').update(JSON.stringify(rows)).digest('hex'), distinct };
}

if (digestFlag > 0) {
  console.log(JSON.stringify(existingKindsDigest()));
  process.exit(0);
}

const ADDRESS = '/dancer/左手/height';
const signalRoute = (name, extra = {}) => ({ id: 'r-signal', source: { kind: 'signal', name }, target: TARGET, depth: 0.25, ...extra });
const span = entry.max - entry.min;
const drivenBy = (value) => Number((Math.round((0.25 * value * span) / entry.step) * entry.step).toFixed(6));

// ---- (1)(2) end to end: UDP packet -> bridge -> store -> drive ----
const freeUdpPort = () => new Promise((done) => {
  const probe = dgram.createSocket('udp4');
  probe.bind(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
});
const oscInPort = await freeUdpPort();
const wsPort = await freeUdpPort();
const bridge = spawn(process.execPath, [join(ROOT, 'tools/osc-bridge/osc-bridge.mjs'), '--osc-in', String(oscInPort), '--osc-out', String(await freeUdpPort()), '--ws', String(wsPort)], { stdio: 'ignore' });
const { encodeOscMessage } = await import(join(ROOT, 'tools/osc-bridge/osc-bridge.mjs'));
const udp = dgram.createSocket('udp4');
try {
  let socket = null;
  for (let attempt = 0; attempt < 100 && !socket; attempt += 1) {
    socket = await new Promise((done) => {
      const candidate = new WebSocket(`ws://127.0.0.1:${wsPort}`);
      candidate.onopen = () => done(candidate);
      candidate.onerror = () => setTimeout(() => done(null), 100);
    });
  }
  check('2: the real OSC bridge accepts a WebSocket client', socket !== null);
  const receive = (address, args) => new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`no OSC message for ${address}`)), 5000);
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.type !== 'osc' || message.address !== address) return;
      clearTimeout(timer);
      done(message);
    };
    udp.send(encodeOscMessage(address, args), oscInPort, '127.0.0.1');
  });
  const setup = makeSetup([signalRoute(ADDRESS)]);
  for (const value of [0, 0.75, 1.0]) {
    const message = await receive(ADDRESS, [value]);
    const numeric = message.args.find((arg) => typeof arg === 'number');
    M.noteNamedSignal(message.address, numeric);
    const next = M.applyModulation(base, setup, 0, undefined);
    console.log(`      received ${value} -> effective ${TARGET} ${next[TARGET]} (base ${base[TARGET]})`);
    check(`2: received ${value} drives ${TARGET} to ${drivenBy(value)}`, next[TARGET] === drivenBy(value), String(next[TARGET]));
    const changed = changedKeys(base, next);
    check(`1: received ${value} changes no effective key but the target`,
      JSON.stringify(changed) === JSON.stringify(value === 0 ? [] : [TARGET]), changed.join(','));
    check(`1: received ${value} leaves the base config unchanged`, JSON.stringify(base) === baseJson && next !== base);
  }
  socket.close();
} finally {
  udp.close();
  bridge.kill();
}

// ---- (2) conversion edges and name handling at the store ----
const store = new M.NamedSignalStore();
for (const [raw, expected] of [[-1, 0], [0, 0], [0.75, 0.75], [1, 1], [1.01, 1.01 / 127], [63.5, 0.5], [127, 1], [440, 1]]) {
  store.note('/edge', raw, 0);
  check(`2: raw ${raw} reads ${expected.toFixed(6)}`, store.getValue('/edge', 0) === expected && expected === M.oscValueToRatio(raw));
}
check('2: names are told apart', store.note('/other', 0.25, 0) && store.getValue('/other', 0) === 0.25 && store.getValue('/edge', 0) === 1);
check('2: received names are listed sorted for the picker', JSON.stringify(store.getNames()) === '["/edge","/other"]');
check('2: unusable names and values are refused',
  [['fader', 1], ['/', 1], ['/a b', 1], [42, 1], ['/x', NaN], ['/x', '1'], [`/${'x'.repeat(M.NAMED_SIGNAL_NAME_MAX_LENGTH)}`, 1]]
    .every(([name, raw]) => store.note(name, raw, 0) === false) && store.getNames().length === 2);
const crowded = new M.NamedSignalStore();
for (let i = 0; i < M.NAMED_SIGNAL_MAX_NAMES; i += 1) crowded.note(`/n${i}`, 0.5, i);
crowded.note('/n0', 0.5, 1000);
crowded.note('/extra', 0.5, 1001);
check('2: over the name limit the longest-silent name goes first',
  crowded.getNames().length === M.NAMED_SIGNAL_MAX_NAMES && crowded.getNames().includes('/n0') && !crowded.getNames().includes('/n1'));

// ---- (3) silence ----
store.clear();
store.note('/s', 0.8, 5000);
check('3: holds up to 1000 ms after the last message', store.getValue('/s', 5000) === 0.8 && store.getValue('/s', 6000) === 0.8 && store.isLive('/s', 6000));
check('3: reads 0 past 1000 ms', store.getValue('/s', 6001) === 0 && !store.isLive('/s', 6001));
check('3: a silent name stays pickable', store.getNames().includes('/s'));
check('3: a new message revives it', store.note('/s', 0.3, 9000) && store.getValue('/s', 9500) === 0.3);
{
  // Through the engine, on the real clock.
  const setup = makeSetup([signalRoute('/clock')]);
  M.noteNamedSignal('/clock', 0.75);
  const before = M.applyModulation(base, setup, 0, undefined)[TARGET];
  await new Promise((done) => setTimeout(done, 1100));
  const after = M.applyModulation(base, setup, 1.1, undefined)[TARGET];
  console.log(`      driven ${before} -> ${after} after 1.1 s of silence`);
  check('3: the driven value returns to the base after 1 s of silence', before === drivenBy(0.75) && after === base[TARGET], `${before} -> ${after}`);
}

// ---- (4) defaults and the eight existing kinds ----
// Measured on the base tree (whole-tree fingerprint af086541…1446ec)
// with: node <this file> --digest <base tree>
const BASE_DIGEST = '3248a303a9564ca44ae091545f50d0407cadabbeb0bfb1097d0ca921b84e5715';
M.clearNamedSignals();
const quiet = existingKindsDigest();
M.noteNamedSignal('/unrelated', 1);
const busy = existingKindsDigest();
check('4: the eight existing kinds reproduce the base tree digest', quiet.digest === BASE_DIGEST, quiet.digest);
check('4: a live but unrouted signal changes nothing', busy.digest === quiet.digest);
check('4: the digest covers moving values (all kinds but the undeclared uparam)',
  quiet.distinct.filter((count) => count > 1).length === 7, quiet.distinct.join(','));
check('4: engine off / no routes return the same object',
  M.applyModulation(base, M.createDefaultModulationSetup(), 0, undefined) === base
  && M.applyModulation(base, { ...makeSetup([signalRoute('/unrelated')]), enabled: false }, 0, undefined) === base);

// ---- (5) persistence ----
const nested = { id: 'r-expr', source: { kind: 'expr', text: '1-x', input: { kind: 'signal', name: ADDRESS } }, target: TARGET, depth: 0.2 };
const json = M.serializeModulationSetup(makeSetup([signalRoute(ADDRESS), nested]));
const viaSetup = M.parseModulationSetupConfigValue(json);
const viaGraph = M.resolveModulationSetup(json, M.createDefaultModulationSetup());
check('5: the route round-trips through modulationSetup with its name',
  JSON.stringify(viaSetup.routes[0].source) === JSON.stringify({ kind: 'signal', name: ADDRESS }));
check('5: the route round-trips through modulationGraph with its name',
  JSON.stringify(viaGraph.routes[0].source) === JSON.stringify({ kind: 'signal', name: ADDRESS }));
check('5: a signal wrapped by an expression round-trips',
  JSON.stringify(viaSetup.routes[1].source.input) === JSON.stringify({ kind: 'signal', name: ADDRESS }));
M.noteNamedSignal(ADDRESS, 0.75);
check('5: a signal wrapped by an expression arrives as x',
  M.evaluateSource(nested.source, viaSetup, 0, undefined, 'r-expr').value01 === 0.25);
const malformed = M.parseModulationSetupConfigValue(JSON.stringify({
  enabled: true,
  routes: [42, undefined, '', ' /trimmed ', 'x'.repeat(999)].map((name, i) => ({ id: `m${i}`, source: { kind: 'signal', name }, target: TARGET, depth: 0.3 })),
}));
check('5: malformed names survive as inert text',
  JSON.stringify(malformed.routes.map((route) => route.source.name.slice(0, 9))) === JSON.stringify(['', '', '', '/trimmed', 'xxxxxxxxx'])
  && malformed.routes[4].source.name.length === M.NAMED_SIGNAL_NAME_MAX_LENGTH);
check('5: malformed names drive nothing', M.applyModulation(base, malformed, 0, undefined)[TARGET] === base[TARGET]);
check('5: the source describes itself by its name', M.describeModulationSource({ kind: 'signal', name: '/fader1' }) === '外部信号 /fader1');

// ---- (6) wiring ----
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const io = read('components/controlPanelPlayTabIo.tsx');
const osc = io.slice(io.indexOf('export const OscSection'));
const feed = 'if (numeric !== undefined) noteNamedSignal(address, numeric);';
check('6: the OSC section feeds the store once, before the learn branch',
  osc.split('noteNamedSignal(').length === 2 && osc.includes(feed)
  && osc.indexOf(feed) < osc.indexOf('const learnTarget = learnTargetRef.current;'));
check('6: the assignment path is as before',
  osc.includes(`      if (numeric === undefined) return;
      const assignment = resolveOscAssignment(assignmentsRef.current, address);
      if (assignment) applyTarget(assignment.target, numeric);`));
const panel = read('components/controlPanelSettingsModulation.tsx');
check('6: both source selects offer the kind', (panel.match(/value="signal:name"/g) ?? []).length === 2);
check('6: the select value maps both ways',
  panel.includes("if (kind === 'signal')") && panel.includes("? 'signal:name'"));
const usedKeys = [...new Set(panel.match(/play\.stage\.(?:signal\w+|mod\w*Signal)/g) ?? [])];
check('6: every new string exists in Japanese and English',
  usedKeys.length === 11 && usedKeys.every((key) => M.UI_STRINGS[key]?.ja && M.UI_STRINGS[key]?.en), usedKeys.join(','));

console.log(`\n${checks - failures}/${checks} checks passed`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
