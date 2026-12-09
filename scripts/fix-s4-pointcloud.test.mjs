// FIX-S4-POINTCLOUD — S4 finding #11 (PARTIALLY verified:
// only the one confirmed item is fixed here):
// buildCloud's hasPoint gate — "at least one row must carry
// a real (x, y) pair" — tested typeof only, so a NaN or
// infinite coordinate counted as a real point, unlike
// fillColumn in the same file, which already requires
// Number.isFinite for the very same table.
//
// Reachability note (established while implementing):
// today's parseDataTable coerces every non-finite cell to
// null, so through parseAttrPointCloud the gate cannot
// currently observe a non-finite pair — the defect is in
// the gate's own contract (DataTable is an exported
// interface; buildCloud must not silently depend on the
// parser's coercion policy). The finding pin is therefore
// a source pin on the gate's condition (the wavec suites'
// WGSL-string-pin pattern), backed by behavioural
// regressions through the public entry.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-pointcloud-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { parseAttrPointCloud } from './lib/attrPointCloud.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { parseAttrPointCloud } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// ---- behavioural regressions through the public entry ---------------------
{
  const cloud = parseAttrPointCloud('x,y,z\n1,2,3\n4,5,6');
  check('regression: a plain CSV table builds a cloud',
    cloud !== null && cloud.positions[0] === 1 && cloud.positions[1] === 2 && cloud.positions[2] === 3);
  check('regression: a table with no numeric pair is not a cloud',
    parseAttrPointCloud('x,y\na,b\nc,d') === null);
  check('regression: empty cells do not make a point',
    parseAttrPointCloud('x,y\n,\n,') === null);
  const mixed = parseAttrPointCloud('x,y\n,\n7,8');
  check('regression: one real pair among empty rows still builds a cloud',
    mixed !== null && mixed.positions[3] === 7 && mixed.positions[4] === 8);
  const json = parseAttrPointCloud('[{"x":1,"y":2},{"x":3,"y":4}]');
  check('regression: the JSON path builds a cloud', json !== null && json.positions[3] === 3);
}

// ---- #11: the gate itself requires a finite pair ---------------------------
{
  const src = readFileSync(join(ROOT, 'lib', 'attrPointCloud.ts'), 'utf8');
  const start = src.indexOf('let hasPoint');
  const end = src.indexOf('if (!hasPoint)', start);
  const gate = start >= 0 && end > start ? src.slice(start, end) : '';
  check('#11: the hasPoint gate checks finiteness of both coordinates',
    gate.includes('Number.isFinite(x)') && gate.includes('Number.isFinite(y)'),
    `gate region: ${JSON.stringify(gate.slice(0, 200))}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
