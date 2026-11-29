// Foundation Ki-16c (Gaussian splatting export) — product port of the isolated roundtrip test
// (foundation-impl). The isolated test body is copied into a temp dir
// with its module import pointed at an esbuild bundle of the product
// lib module, then executed there so file-writing side effects stay
// out of the tree.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const tmp = mkdtempSync(join(tmpdir(), 'gaussianSplattingExport-test-'));
try {
  await build({
    entryPoints: [join(ROOT, 'lib', 'gaussianSplattingExport.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile: join(tmp, 'mod.mjs'), logLevel: 'silent',
  });
  const testPath = join(HERE, 'foundation-gaussianSplattingExport.testbody.mjs');
  let body = readFileSync(testPath, 'utf8');
  body = body.replace("'./gaussianSplattingExport.mjs'", "'./mod.mjs'");
  if (!body.includes('./mod.mjs')) throw new Error('import rewrite failed');
  writeFileSync(join(tmp, 'test.mjs'), body);
  const out = execFileSync(process.execPath, [join(tmp, 'test.mjs')], { encoding: 'utf8', cwd: tmp });
  process.stdout.write(out);
  console.log('ALL PASS (foundation-gaussianSplattingExport)');
} catch (e) {
  if (e.stdout) process.stdout.write(e.stdout);
  if (e.stderr) process.stderr.write(e.stderr);
  console.error('FAIL (foundation-gaussianSplattingExport)', e.message ?? e);
  process.exit(1);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
