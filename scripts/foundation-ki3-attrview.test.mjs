// Foundation Ki-3 (attribute view data layer, stage 1) — product port of the isolated test
// (foundation-impl). The test body lives in
// foundation-ki3-attrview.test.ts next to this runner; it is bundled with
// esbuild and executed in a child process so its own pass/fail exit
// code is preserved.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'ki3-attrview-test-'));
const bundle = join(tmp, 'bundle.mjs');
try {
  await build({
    entryPoints: [join(HERE, 'foundation-ki3-attrview.test.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
  });
  const out = execFileSync(process.execPath, [bundle], { encoding: 'utf8' });
  process.stdout.write(out);
  console.log('ALL PASS (foundation-ki3-attrview)');
} catch (e) {
  if (e.stdout) process.stdout.write(e.stdout);
  if (e.stderr) process.stderr.write(e.stderr);
  console.error('FAIL (foundation-ki3-attrview)', e.message ?? e);
  process.exit(1);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
