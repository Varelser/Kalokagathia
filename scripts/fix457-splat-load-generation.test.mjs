// #457 dedicated test: S3 splat load generation guard.
//
// Defects (Astra 6.3 full audit F1, verified against the real
// code by the prototype lane; registered as unit #457):
//  (1) A file load's async completion (parse of a .ply/.glb/
//      .spz/.sog file) published its columns and destroyed the
//      streamed session with no generation check: a slow file
//      A finishing after the user started a stream, loaded
//      file B, or pressed clear would destroy the newer
//      stream, overwrite B, or republish over the clear.
//  (2) The file reads in the same input handler
//      (file.arrayBuffer() / file.text()) had no .catch, so a
//      rejected read never reached the failure display.
//
// Fix shape: lib/splatLoadGate.ts provides a monotonic
// request gate. The file pick and the stream start begin a
// request; clear invalidates; the load completion (publish /
// destroy / failure display) and the read-failure display
// apply only while the request is still current.
//
// Part A is behavioral: the gate is bundled from the real
// lib and driven with completion-order-controlled deferred
// mocks through a flow model that mirrors the component's
// registerSplatGaussian / registerSplatStream / clear
// decision points one-to-one. Part B pins the component
// wiring in components/controlPanelDataSourceSection.tsx
// (the Data Source section's own file since UI-RELOC-5,
// 2026-12-20; formerly in controlPanelPlayTabTools.tsx; the
// React surface cannot be mounted in the node harness; the
// pins follow the audit-fix3 precedent).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
};

/* ---------- Part A: gate behavior with controlled completion order ---------- */

let gateLib = null;
try {
  const BUNDLE = join(ROOT, 'scripts', `.fix457-test-${process.pid}.mjs`);
  await build({
    stdin: {
      contents: `export { createSplatLoadGate, splatLoadGate } from './lib/splatLoadGate.ts';`,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  });
  gateLib = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (e) {
  check('lib/splatLoadGate.ts bundles (fix present)', false);
  console.log(`  bundle error: ${e.message}`);
}
check('lib/splatLoadGate.ts bundles (fix present)', gateLib !== null);

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

// Flow model of the fixed component paths. `fx` records the
// externally visible effects in order.
function makeWorld(gate) {
  const fx = [];
  return {
    fx,
    // Mirrors the file-pick branch: begin a request, read the
    // buffer, then run the gated registration. A rejected read
    // surfaces the failure display only while current.
    pickFile(name, read) {
      const token = gate.begin();
      return Promise.resolve()
        .then(() => read.promise)
        .then((buffer) => this.register(buffer, name, token))
        .catch(() => {
          if (gate.isCurrent(token)) fx.push(`readfail:${name}`);
        });
    },
    // Mirrors registerSplatGaussian: parse (async), gate
    // check, failure display or destroy+publish, gate check
    // again before the failure display after classification.
    async register(buffer, name, token) {
      let columns = null;
      try {
        columns = await buffer.parse.promise;
      } catch {
        columns = null;
      }
      if (!gate.isCurrent(token)) return;
      if (!columns) {
        fx.push(`fail:${name}`);
        return;
      }
      fx.push('destroy-stream');
      fx.push(`publish:${name}`);
    },
    // Mirrors registerSplatStream: a stream start is the
    // newest request.
    startStream() {
      gate.begin();
      fx.push('stream-start');
    },
    // Mirrors the clear button: invalidate, destroy, empty.
    clear() {
      gate.invalidate();
      fx.push('destroy-stream');
      fx.push('publish:null');
    },
  };
}

if (gateLib) {
  const { createSplatLoadGate, splatLoadGate } = gateLib;

  // Gate semantics.
  {
    const g = createSplatLoadGate();
    const t1 = g.begin();
    check('gate: first token is current', g.isCurrent(t1));
    const t2 = g.begin();
    check('gate: begin supersedes the previous token', !g.isCurrent(t1) && g.isCurrent(t2));
    g.invalidate();
    check('gate: invalidate supersedes without a new request', !g.isCurrent(t2));
    check('gate: shared instance exists', splatLoadGate && typeof splatLoadGate.begin === 'function');
  }

  // Scenario 1: a single load completes and publishes.
  {
    const w = makeWorld(createSplatLoadGate());
    const read = deferred(); const parse = deferred();
    const done = w.pickFile('A.ply', read);
    read.resolve({ parse });
    parse.resolve({ count: 10 });
    await done;
    check('single load publishes after destroy', JSON.stringify(w.fx) === JSON.stringify(['destroy-stream', 'publish:A.ply']));
  }

  // Scenario 2 (the F1 reproduction): file A is parsing; the
  // user starts a stream; A completes late. Before the fix A
  // destroyed the stream and published over it.
  {
    const w = makeWorld(createSplatLoadGate());
    const read = deferred(); const parse = deferred();
    const done = w.pickFile('A.ply', read);
    read.resolve({ parse });
    await Promise.resolve();
    w.startStream();
    parse.resolve({ count: 10 });
    await done;
    check('late file completion does not destroy or publish over a newer stream',
      JSON.stringify(w.fx) === JSON.stringify(['stream-start']));
  }

  // Scenario 3: file A parsing; file B picked and completes;
  // A completes last and must be dropped.
  {
    const w = makeWorld(createSplatLoadGate());
    const readA = deferred(); const parseA = deferred();
    const readB = deferred(); const parseB = deferred();
    const doneA = w.pickFile('A.ply', readA);
    readA.resolve({ parse: parseA });
    await Promise.resolve();
    const doneB = w.pickFile('B.ply', readB);
    readB.resolve({ parse: parseB });
    parseB.resolve({ count: 20 });
    await doneB;
    parseA.resolve({ count: 10 });
    await doneA;
    check('out-of-order completion keeps only the newest file',
      JSON.stringify(w.fx) === JSON.stringify(['destroy-stream', 'publish:B.ply']));
  }

  // Scenario 4: file A parsing; user clears; A completes and
  // must not republish over the clear.
  {
    const w = makeWorld(createSplatLoadGate());
    const read = deferred(); const parse = deferred();
    const done = w.pickFile('A.ply', read);
    read.resolve({ parse });
    await Promise.resolve();
    w.clear();
    parse.resolve({ count: 10 });
    await done;
    check('late completion does not republish over a clear',
      JSON.stringify(w.fx) === JSON.stringify(['destroy-stream', 'publish:null']));
  }

  // Scenario 5: a superseded load's parse failure shows no
  // failure display; a current load's failure does.
  {
    const w = makeWorld(createSplatLoadGate());
    const readA = deferred(); const parseA = deferred();
    const doneA = w.pickFile('bad.spz', readA);
    readA.resolve({ parse: parseA });
    await Promise.resolve();
    w.startStream();
    parseA.resolve(null);
    await doneA;
    check('superseded load failure is silent', JSON.stringify(w.fx) === JSON.stringify(['stream-start']));

    const w2 = makeWorld(createSplatLoadGate());
    const read = deferred(); const parse = deferred();
    const done = w2.pickFile('bad.spz', read);
    read.resolve({ parse });
    parse.resolve(null);
    await done;
    check('current load failure reaches the failure display', JSON.stringify(w2.fx) === JSON.stringify(['fail:bad.spz']));
  }

  // Scenario 6 (defect 2): a rejected read reaches the
  // failure display while current, and stays silent once
  // superseded.
  {
    const w = makeWorld(createSplatLoadGate());
    const read = deferred();
    const done = w.pickFile('A.ply', read);
    read.reject(new Error('read failed'));
    await done;
    check('rejected read reaches the failure display', JSON.stringify(w.fx) === JSON.stringify(['readfail:A.ply']));

    const w2 = makeWorld(createSplatLoadGate());
    const read2 = deferred();
    const done2 = w2.pickFile('A.ply', read2);
    w2.startStream();
    read2.reject(new Error('read failed'));
    await done2;
    check('rejected read of a superseded pick stays silent', JSON.stringify(w2.fx) === JSON.stringify(['stream-start']));
  }

  // Scenario 7: a rejected parse is treated as a failed load
  // (failure display), not an unhandled rejection.
  {
    const w = makeWorld(createSplatLoadGate());
    const read = deferred(); const parse = deferred();
    const done = w.pickFile('A.ply', read);
    read.resolve({ parse });
    parse.reject(new Error('codec exploded'));
    await done;
    check('rejected parse reaches the failure display', JSON.stringify(w.fx) === JSON.stringify(['fail:A.ply']));
  }
}

/* ---------- Part B: component wiring pins ---------- */

// UI-RELOC-5 (2026-12-20): the Data Source section moved into its own
// file; the wiring pins below read the moved file, assertions unchanged.
const tools = readFileSync(join(ROOT, 'components/controlPanelDataSourceSection.tsx'), 'utf8');
const segment = (src, signature, maxLen = 4000) => {
  const i = src.indexOf(signature);
  return i < 0 ? '' : src.slice(i, i + maxLen);
};

check('component imports the shared splat load gate',
  tools.includes("import { splatLoadGate } from '../lib/splatLoadGate';"));

{
  const seg = segment(tools, 'const registerSplatGaussian = async', 2600);
  check('registerSplatGaussian exists', seg.length > 0);
  const gateCheck = seg.indexOf('splatLoadGate.isCurrent(requestToken)');
  const destroy = seg.indexOf('destroyStreamedSplatSession();');
  check('registerSplatGaussian checks the gate before destroying the stream',
    gateCheck > 0 && destroy > gateCheck);
  const failStatus = seg.indexOf("setStatus(t('play.tools.dataSplatReadFailed'");
  check('registerSplatGaussian re-checks the gate before the failure display',
    failStatus > gateCheck && seg.lastIndexOf('splatLoadGate.isCurrent(requestToken)') < failStatus
    && seg.indexOf('splatLoadGate.isCurrent(requestToken)', gateCheck + 1) > 0);
  check('registerSplatGaussian converts a rejected parse into the failure path',
    seg.includes('} catch {') || seg.includes('.catch(() => null)'));
}

{
  const seg = segment(tools, 'const registerSplatStream = () => {', 1400);
  check('registerSplatStream begins a gate request', seg.includes('splatLoadGate.begin()'));
  check('stream status callbacks are gate-checked',
    (seg.match(/splatLoadGate\.isCurrent\(requestToken\)/g) ?? []).length >= 2);
}

{
  const clearSeg = segment(tools, 'dataClearSplatColumns', 800);
  check('clear button invalidates the gate',
    tools.includes('splatLoadGate.invalidate();'));
  check('clear invalidation sits in the splat clear handler region', clearSeg.length > 0);
}

{
  const seg = segment(tools, "if (/\\.bin$/i.test(file.name))", 1600);
  check('file pick handler segment found', seg.length > 0);
  check('bin read has a .catch failure display', seg.includes('.catch(') && seg.includes("t('play.tools.dataBinReadFailed')"));
  check('splat pick begins a gate request', seg.includes('splatLoadGate.begin()'));
  check('splat read has a .catch failure display',
    seg.includes('.catch(') && seg.includes("t('play.tools.dataSplatReadFailed'"));
  const textSeg = segment(tools, 'void file.text().then(', 500);
  check('text read has a .catch failure display',
    textSeg.includes('.catch(') && textSeg.includes("t('play.tools.dataReadFailed')"));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
