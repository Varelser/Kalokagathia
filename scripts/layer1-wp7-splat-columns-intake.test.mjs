// Layer 1 WP7 Phase C — splat columns intake port
// (integration 68, step 7, item 9 columns form).
//
// The columns form's render-side wiring (store -> resolve ->
// textures -> sort -> draw) shipped with C3, but the store had
// no intake: nothing in the app called setSplatColumns, so the
// columns form could never be reached from the UI (gate item 9
// columns form: unmeasurable). The intake lives in the Play
// tab's Data Source section, shaped exactly like the Layer 3
// S1 attribute-cloud registration next to it: the same text,
// parsed as a data table, converted by buildSplatColumns and
// published through setSplatColumns. In-memory only — no
// config key is written. Pinned here:
//  (a) source pins for the intake (import, the handler's
//      parse -> build -> set chain, the register / clear
//      buttons, and the section's existing registrations left
//      in place);
//  (b) the behavioural round-trip through the intake's own
//      chain: text -> parseDataTable -> buildSplatColumns ->
//      setSplatColumns -> getSplatColumns, the clear path, and
//      the refusal of a text with no usable point.
// The real-GPU appearance of the columns form is a gate-side
// item, NOT judged here.
import { build } from 'esbuild';
import {mkdtempSync,  readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'layer1-wp7-splat-columns-intake-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// ── (a) source pins ────────────────────────────────────────
{
  // UI-RELOC-5 (2026-12-20): the Data Source section moved into its own
  // file; the pins below read the moved file, assertions unchanged.
  const tools = readFileSync(join(ROOT, 'components', 'controlPanelDataSourceSection.tsx'), 'utf8');
  check('a tools: imports the columns builder + store port',
    tools.includes("import { buildSplatColumns, setSplatColumns, useSplatColumns } from '../lib/gpgpuSplatColumns';"));
  const handlerStart = tools.indexOf('const registerSplatColumns = () => {');
  check('a tools: the intake handler exists', handlerStart > -1);
  const handler = handlerStart > -1 ? tools.slice(handlerStart, tools.indexOf('};', handlerStart)) : '';
  check('a tools: the handler parses the section text as a data table',
    handler.includes('const table = parseDataTable(text);'));
  check('a tools: the handler converts through buildSplatColumns',
    handler.includes('buildSplatColumns(table)'));
  check('a tools: the handler publishes through setSplatColumns',
    handler.includes('setSplatColumns(columns);'));
  check('a tools: the register button is wired to the handler',
    tools.includes('onClick={registerSplatColumns}'));
  check('a tools: the clear button empties the store',
    tools.includes('setSplatColumns(null);'));
  check('a tools: the existing registrations stay in place (signal columns / attribute cloud)',
    tools.includes('const registerColumns = () => {') && tools.includes('const registerAttrCloud = () => {')
    && tools.includes('setDataTable(table);') && tools.includes('setAttrPointCloud(cloud);'));
}

// ── (b) behavioural round-trip ─────────────────────────────
await build({
  stdin: {
    contents: `
      export { parseDataTable } from './lib/dataTable.ts';
      export {
        buildSplatColumns, setSplatColumns, getSplatColumns,
      } from './lib/gpgpuSplatColumns.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: BUNDLE,
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

{
  M.setSplatColumns(null);
  check('b store: starts empty', M.getSplatColumns() === null);
  const text = 'x, y, z, r, g, b\n0, 0, 0, 1, 0, 0\n10, 4, 2, 0, 1, 0\n-6, 8, -3, 0, 0, 1\n';
  const table = M.parseDataTable(text);
  const columns = table ? M.buildSplatColumns(table) : null;
  check('b intake chain: the section text converts to a column set', !!columns);
  if (columns) {
    M.setSplatColumns(columns);
    const stored = M.getSplatColumns();
    check('b store: the published set is readable back', !!stored && stored.count === 3,
      `count=${stored?.count}`);
    check('b store: the published set carries the converted payloads',
      !!stored && stored.centerData.length === stored.texSize * stored.texSize * 4
      && stored.centerData[4] === 10 && stored.centerData[5] === 4);
    M.setSplatColumns(null);
    check('b store: the clear path empties the store', M.getSplatColumns() === null);
  }
  const badTable = M.parseDataTable('name, note\nfoo, bar\n');
  const badColumns = badTable ? M.buildSplatColumns(badTable) : null;
  check('b intake chain: a text with no usable point is refused', badColumns === null);
}

console.log(`layer1-wp7-splat-columns-intake: ${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`}`);
if (failures > 0) process.exit(1);
