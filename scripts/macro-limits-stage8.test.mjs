// #303 MACRO-LIMITS-STAGE8 dedicated test: pins the macro
// upper limits (`to` values) adopted in UI prototype stage 8
// (Spread / Chaos / Speed / Weight / Trails / Glow — 17 targets
// raised to their catalog caps), and pins every other target
// (9 targets, incl. all `from` values) at its pre-stage8 value,
// so the change stays limited to exactly those 17 limits.
// Also pins that each raised `to` is reachable by the field's
// own slider (the PARAMETER_CATALOG range covers it), which is
// the data-level precondition for the post-landing functional
// check (slider reaches the new range / presets bite to the cap).
//
// Values source of truth: mini ~/uiproto/out/stage8/cand/
// macroControls.adopted.ts (stage8b/stage8c measurement reports).
import fs from 'node:fs';
import { join } from 'node:path';

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const src = fs.readFileSync(join(process.cwd(), 'lib/macroControls.ts'), 'utf8');

// Parse every macro target in declaration order.
const targets = [];
for (const m of src.matchAll(/\{ key: '(\w+)', from: (-?[\d.]+), to: (-?[\d.]+)([^}]*)\}/g)) {
  targets.push({ key: m[1], from: Number(m[2]), to: Number(m[3]), rest: m[4] });
}
ok('macro definitions: 8 macros present', (src.match(/id: '/g) || []).length === 8);
ok('macro targets: 26 targets present', targets.length === 26);

// Full expected table (from, to). The 17 raised limits carry the
// stage8 adopted values; the other 9 are the pre-stage8 values.
const EXPECTED = {
  layer2Count: [200, 20000],
  layer3Count: [100, 12000],
  gpgpuCount: [1024, 10000000],
  layer2RadiusScale: [0.3, 6],
  layer3RadiusScale: [0.3, 6],
  layer2Complexity: [0, 50],
  layer3Complexity: [0, 50],
  gpgpuTurbulence: [0, 1],
  layer2FlowSpeed: [0, 8],
  layer3FlowSpeed: [0, 8],
  gpgpuSpeed: [0.1, 5],
  rotationSpeedY: [0, 0.16],
  layer2Gravity: [0, -200],
  layer3Gravity: [0, -200],
  layer2Resistance: [0, 0.9],
  layer3Resistance: [0, 0.9],
  gpgpuGravity: [0, 2],
  screenPersistenceIntensity: [0, 0.99],
  layer2Trail: [0, 0.99],
  layer3Trail: [0, 0.99],
  layer2Burst: [0, 1.6],
  layer3Burst: [0, 1.6],
  screenBurstDrive: [0, 1.5],
  particleGlow: [0, 1.5],
  postBloomIntensity: [0, 5],
  opacity: [0.35, 1],
};
const RAISED = [
  'layer2RadiusScale', 'layer3RadiusScale',
  'layer2Complexity', 'layer3Complexity',
  'layer2FlowSpeed', 'layer3FlowSpeed', 'gpgpuSpeed', 'rotationSpeedY',
  'layer2Gravity', 'layer3Gravity', 'layer2Resistance', 'layer3Resistance', 'gpgpuGravity',
  'screenPersistenceIntensity', 'layer2Trail', 'layer3Trail',
  'postBloomIntensity',
];
const byKey = new Map(targets.map((t) => [t.key, t]));
for (const [key, [from, to]] of Object.entries(EXPECTED)) {
  const t = byKey.get(key);
  ok(`target ${key}: from ${from} / to ${to}`, !!t && t.from === from && t.to === to);
}
// scale/roundTo stay confined to the Density targets (no collateral edits).
ok('scale/roundTo only on density targets', targets.every((t) =>
  (t.key === 'layer2Count' || t.key === 'layer3Count' || t.key === 'gpgpuCount')
    ? t.rest.includes("scale: 'log'")
    : !t.rest.includes('scale') && !t.rest.includes('roundTo')));

// Reachability: each raised `to` must lie inside the field's own
// PARAMETER_CATALOG slider range (parsed from the catalog source).
const catalog = fs.readFileSync(join(process.cwd(), 'lib/parameterCatalog.ts'), 'utf8');
const ranges = new Map();
for (const m of catalog.matchAll(/\{ key: '(\w+)',[^\n]*?min: (-?[\d.]+), max: (-?[\d.]+)/g)) {
  if (!ranges.has(m[1])) ranges.set(m[1], [Number(m[2]), Number(m[3])]);
}
// The two RadiusScale fields have no PARAMETER_CATALOG slider row
// of their own (the panel exposes per-source RadiusScales arrays
// instead), so reachability is pinned as "no catalog row" for them;
// if a catalog row appears later, this pin forces a deliberate
// re-check of the raised limit against it.
const NO_CATALOG_ROW = ['layer2RadiusScale', 'layer3RadiusScale'];
for (const key of RAISED) {
  const t = byKey.get(key);
  const r = ranges.get(key);
  if (NO_CATALOG_ROW.includes(key)) {
    ok(`raised limit has no own catalog slider row (pinned): ${key}`, !!t && !r);
  } else {
    ok(`raised limit reachable by slider: ${key} to=${t ? t.to : '?'} within [${r ? r[0] : '?'}, ${r ? r[1] : '?'}]`,
      !!t && !!r && r[0] <= t.to && t.to <= r[1]);
  }
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
