// FIX-R2-S2-BAKEHOST dedicated test: executeScriptBakeRun forwards
// the declared channel set into bakeOne, and texSizeForScriptBake
// follows the runtime's power-of-two rule (no 768 step).
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';

const ROOT = process.cwd();
const req = createRequire(join(ROOT, 'package.json'));
const esbuild = req('esbuild');
void build; void esbuild;

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

const entry = join(tmpdir(), 'r2-bakehost-entry.ts');
writeFileSync(entry, `export { executeScriptBakeRun, texSizeForScriptBake } from ${JSON.stringify(join(ROOT, 'lib/gpgpuScriptBakeHost.ts'))};\nexport { getMaxGpgpuTexSize } from ${JSON.stringify(join(ROOT, 'lib/gpuTier.ts'))};\n`);
const outfile = join(tmpdir(), 'r2-bakehost-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const M = await import(outfile);

// texSizeForScriptBake vs the runtime rule (pow2 round-up, floor 16
// here), under the same GPU tier cap the function itself reads.
const CAP = M.getMaxGpgpuTexSize();
const runtimeRule = (count) => {
  const side = Math.ceil(Math.sqrt(Math.max(1, count)));
  let s = 16;
  while (s < side) s <<= 1;
  return Math.min(s, CAP);
};
for (const count of [1, 100, 256, 257, 4096, 65536, 262144, 262145, 300000, 589824, 589825, 1048576]) {
  check(`texSizeForScriptBake(${count}) = ${runtimeRule(count)}`, M.texSizeForScriptBake(count) === runtimeRule(count));
}
check('the former 768 band follows the pow2 rule under the cap', M.texSizeForScriptBake(300000) === runtimeRule(300000));

// declaredChannels propagation through a fake runner.
let seen = null;
const fakeRunner = {
  async bakeOne(request) {
    seen = request;
    return { ok: true, target: 'attrBake', hash: 'h', workerExecMs: 1, startupMs: 0, channels: { heat: new Float32Array(4) }, retained: false };
  },
  dispose() {},
};
const slice = {
  gpgpuScriptEnabled: true, gpgpuScriptTarget: 'attrBake', gpgpuScriptSource: 'x',
  gpgpuScriptSeed: 0, gpgpuScriptFormatVersion: 1, gpgpuScriptOutputHash: '',
};
const inputs = { count: 4, pos: new Float32Array(16), vel: new Float32Array(16), age: new Float32Array(4) };
const out = await M.executeScriptBakeRun({
  slice, inputs, declaredChannels: ['heat', 'density'], createRunner: () => fakeRunner,
});
check('run succeeds through the fake runner', out.ok === true);
check('bakeOne received the declared channels', Array.isArray(seen?.declaredChannels) && seen.declaredChannels.join(',') === 'heat,density');
check('bakeOne received the inputs untouched', seen?.inputs === inputs);
check('summary lists the adopted channel', out.summary.includes('heat'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
