// Foundation Ki-1 (coupling registry + momentum-exchange CPU twin) —
// product port of the isolated test (foundation-impl/ki1-coupling).
// The test body lives in foundation-ki1-coupling.test.ts next to this
// runner; it is bundled with esbuild and executed in a child process.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'ki1-test-'));
const bundle = join(tmp, 'bundle.mjs');
try {
  await build({
    entryPoints: [join(HERE, 'foundation-ki1-coupling.test.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
  });
  const out = execFileSync(process.execPath, [bundle], { encoding: 'utf8' });
  process.stdout.write(out);
  console.log('ALL PASS (foundation-ki1-coupling)');
} catch (e) {
  if (e.stdout) process.stdout.write(e.stdout);
  if (e.stderr) process.stderr.write(e.stderr);
  console.error('FAIL (foundation-ki1-coupling)', e.message ?? e);
  process.exit(1);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
