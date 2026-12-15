// Headless sweep case-set generator (Round 37 agreement, ledger memo #72).
// Builds scripts/headless-sweep-cases.json from the CURRENT catalog thumbs,
// classified with the same classifier as verify:thumbs:
//   flagged (non-OK) presets + all sibling variants of flagged bases
//   + negative controls (OK-classified, spread across id families).
// Case definitions are review targets: regenerate, diff, and review before
// committing a changed case file. Assert relaxation requires a reason.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelsFromFile, classifyThumbChannels } from './verify-thumbs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const thumbsDir = path.resolve(opt('--thumbs-dir', path.join(here, '..', '..', 'site', 'catalog', 'thumbs')));
const presetsDir = path.resolve(opt('--presets-dir', path.join(here, '..', '..', 'site', 'presets')));
const outFile = path.resolve(opt('--out', path.join(here, 'headless-sweep-cases.json')));
const controlCount = Number(opt('--controls', '12'));
const write = args.includes('--write');

const VARIANT_SUFFIXES = ['', '-lite', '-lites', '-litess'];
const baseOf = (id) => id.replace(/-(lite|lites|litess)$/, '');

const thumbFiles = fs.readdirSync(thumbsDir).filter((f) => f.endsWith('.jpg')).sort();
const presetIds = new Set(
  fs.readdirSync(presetsDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)),
);

const classified = [];
for (const f of thumbFiles) {
  const id = f.slice(0, -4);
  const ch = await channelsFromFile(path.join(thumbsDir, f));
  classified.push({ id, cls: classifyThumbChannels(ch) });
}
const byId = new Map(classified.map((c) => [c.id, c.cls]));
const flagged = classified.filter((c) => c.cls !== 'OK');
const bases = [...new Set(flagged.map((c) => baseOf(c.id)))].sort();

const cases = [];
const seen = new Set();
for (const base of bases) {
  for (const suf of VARIANT_SUFFIXES) {
    const id = base + suf;
    if (!presetIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    const cls = byId.get(id);
    cases.push({
      id,
      times: [2, 8],
      kind: cls && cls !== 'OK' ? 'flagged' : 'variant',
      baseline: cls ?? null,
    });
  }
}

// Negative controls: OK-classified ids, round-robin across id families
// (first dash segment), families ordered by size desc then name, ids sorted.
const okByFamily = new Map();
for (const c of classified) {
  if (c.cls !== 'OK' || seen.has(c.id)) continue;
  const fam = c.id.split('-')[0];
  if (!okByFamily.has(fam)) okByFamily.set(fam, []);
  okByFamily.get(fam).push(c.id);
}
const families = [...okByFamily.entries()]
  .map(([fam, ids]) => [fam, ids.sort()])
  .sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
const controls = [];
let progressed = true;
while (controls.length < controlCount && progressed) {
  progressed = false;
  for (const [, ids] of families) {
    if (controls.length >= controlCount) break;
    const next = ids.find((id) => !controls.includes(id));
    if (next) {
      controls.push(next);
      progressed = true;
    }
  }
}
for (const id of controls) {
  cases.push({ id, times: [2, 8], kind: 'control', baseline: 'OK' });
}

const counts = {
  flagged: cases.filter((c) => c.kind === 'flagged').length,
  variant: cases.filter((c) => c.kind === 'variant').length,
  control: cases.filter((c) => c.kind === 'control').length,
  total: cases.length,
};
const doc = {
  tool: 'headless-sweep-cases',
  version: 1,
  agreement:
    'Round 37 (ledger memo #72), crosschecked by #9: flagged + variant completion + 12 negative controls; capture times 2s and 8s in one continuous run; assert on the 8s frame (2s-only abnormal = warning); first real-GPU run is a dedicated flight.',
  generatedFrom: `catalog thumbs in ${path.basename(thumbsDir)} classified by verify-thumbs classifier (spike v3 port)`,
  counts,
  cases,
};
console.log('counts:', JSON.stringify(counts));
console.log('controls:', controls.join(', '));
if (write) {
  fs.writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n');
  console.log('written:', outFile);
} else {
  console.log('(dry run; pass --write to save)');
}
