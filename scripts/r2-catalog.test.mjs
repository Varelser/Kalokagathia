// FIX-R2-G3-CATALOG dedicated test: the seven English
// descriptions exist and are English, the brush accum
// catalog entries sit on the PostFx panel's tab, and
// their ranges are unchanged.
import fs from 'node:fs';
import { join } from 'node:path';

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const hasJa = (text) => /[぀-ヿ一-鿿]/.test(text);

const en = fs.readFileSync(join(process.cwd(), 'lib/parameterDescriptionsEn.ts'), 'utf8');
const entry = (key) => {
  const m = en.match(new RegExp(`"${key}":\\s*"([^"]*)"`)) || en.match(new RegExp(`${key}:\\s*'([^']*)'`));
  return m ? m[1] : null;
};
for (const k of ['layer1BrushAccumEnabled', 'layer1BrushAccumDecay', 'layer1BrushAccumStrength',
  'layer1BrushAccumBlend', 'layer1BrushAccumProfile', 'layer1BrushAccumFieldFollow', 'gpgpuMpmFloorNoslipLowest']) {
  const v = entry(k);
  ok(`EN description exists and is English: ${k}`, typeof v === 'string' && v.length > 0 && !hasJa(v));
}

const catalog = fs.readFileSync(join(process.cwd(), 'lib/parameterCatalog.ts'), 'utf8');
for (const [k, range] of [['layer1BrushAccumDecay', 'min: 0, max: 0.99, step: 0.01'],
  ['layer1BrushAccumStrength', 'min: 0, max: 2, step: 0.05'],
  ['layer1BrushAccumFieldFollow', 'min: 0, max: 1, step: 0.01']]) {
  const line = catalog.split('\n').find((l) => l.includes(`key: '${k}'`)) ?? '';
  ok(`catalog tab follows the PostFx placement: ${k}`, line.includes("tab: 'global'") && line.includes(range));
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
