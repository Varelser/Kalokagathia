// GROUP-DISPLAY: group display rules — the display field on
// group definitions (parse round-trip and leniency), the
// hierarchy inheritance per field, the composition (visibility
// AND, colour last-wins) in the CPU bake, and the wiring pins
// (variant-gated shader chunks, runtime bake, uniform sync,
// panel authoring, settings index). The stock draw vertex
// string must stay byte-identical while no group authors a
// display rule (the variant never stands).
// Run: node scripts/group-display-rules.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.group-display-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
await build({
  stdin: {
    contents: `
      export { parseGpgpuGroups, serializeGpgpuGroups } from './lib/gpgpuGroups.ts';
      export {
        parseGroupDisplayColor, effectiveGroupDisplay,
        groupDisplayAssignments, groupDisplaySupplyStands, buildGroupDisplayData,
      } from './lib/gpgpuGroupDisplay.ts';
      export { buildDrawVert } from './components/gpgpuShaderPoints.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
unlinkSync(BUNDLE);

const pred = (slot, mode, low, high) => ({ kind: 'predicate', predicate: { slot, mode, low, high, invert: false } });

// ---- parse: round-trip, leniency, legacy byte-identity ----
{
  const defs = [
    { id: 'a', name: 'A', source: pred(0, 'above', 0.5, 1), display: { visible: false, color: '#FF0000' } },
    { id: 'b', name: 'B', source: pred(0, 'below', 0, 0.2) },
  ];
  const text = M.serializeGpgpuGroups(defs);
  const back = M.parseGpgpuGroups(text);
  check('display round-trips (colour normalised to lowercase)', eq(back[0].display, { visible: false, color: '#ff0000' }), JSON.stringify(back[0]));
  check('def without display stays without', back[1].display === undefined);
  const legacy = JSON.stringify([{ id: 'x', name: 'X', source: pred(1, 'band', 0.2, 0.8) }]);
  check('legacy payload re-serialises byte-identically', M.serializeGpgpuGroups(M.parseGpgpuGroups(legacy)) === legacy);
  const messy = M.parseGpgpuGroups(JSON.stringify([
    { id: 'c', name: 'C', source: pred(0, 'above', 0, 1), display: { visible: 'no', color: 'red' } },
    { id: 'd', name: 'D', source: pred(0, 'above', 0, 1), display: { color: '#00ff00' } },
    { id: 'e', name: 'E', source: pred(0, 'above', 0, 1), display: 'junk' },
  ]));
  check('non-boolean visible and non-hex colour are dropped (def c loses display)', messy[0].display === undefined, JSON.stringify(messy[0]));
  check('colour-only display is kept', eq(messy[1].display, { color: '#00ff00' }));
  check('non-object display is dropped', messy[2].display === undefined);
}

// ---- colour parsing ----
check("parseGroupDisplayColor('#ff0000')", eq(M.parseGroupDisplayColor('#ff0000'), [1, 0, 0]));
check("parseGroupDisplayColor('#000000')", eq(M.parseGroupDisplayColor('#000000'), [0, 0, 0]));
check('parseGroupDisplayColor rejects junk', M.parseGroupDisplayColor('red') === null && M.parseGroupDisplayColor('#fff') === null);

// ---- hierarchy inheritance (per field) ----
{
  const defs = M.parseGpgpuGroups(JSON.stringify([
    { id: 'parent', name: 'P', source: pred(0, 'above', 0, 1), display: { visible: false, color: '#111111' } },
    { id: 'child', name: 'C', source: pred(0, 'above', 0, 1), parentId: 'parent', display: { color: '#222222' } },
    { id: 'grand', name: 'G', source: pred(0, 'above', 0, 1), parentId: 'child' },
    { id: 'plain', name: 'N', source: pred(0, 'above', 0, 1) },
  ]));
  const byId = Object.fromEntries(defs.map((d) => [d.id, d]));
  check('child inherits visible from parent, own colour wins', eq(M.effectiveGroupDisplay(defs, byId.child), { visible: false, color: '#222222' }));
  check('grandchild inherits through the chain', eq(M.effectiveGroupDisplay(defs, byId.grand), { visible: false, color: '#222222' }));
  check('rule-free def resolves to null', M.effectiveGroupDisplay(defs, byId.plain) === null);
  const cyclic = M.parseGpgpuGroups(JSON.stringify([
    { id: 'p', name: 'P', source: pred(0, 'above', 0, 1), parentId: 'q', display: { color: '#333333' } },
    { id: 'q', name: 'Q', source: pred(0, 'above', 0, 1), parentId: 'p' },
  ]));
  check('cycle in the chain terminates with the found fields', eq(M.effectiveGroupDisplay(cyclic, cyclic[1]), { color: '#333333' }));
}

// ---- assignments / stands ----
{
  const cfg = { gpgpuGroupsData: JSON.stringify([
    { id: 'a', name: 'A', source: pred(0, 'above', 0.5, 1), display: { color: '#ff0000' } },
    { id: 'b', name: 'B', source: pred(0, 'above', 0, 1) },
  ]) };
  check('stands with one authored rule', M.groupDisplaySupplyStands(cfg) === true);
  check('assignments list only rule carriers', eq(M.groupDisplayAssignments(cfg).map((a) => a.groupId), ['a']));
  check('does not stand without rules', M.groupDisplaySupplyStands({ gpgpuGroupsData: '[]' }) === false && M.groupDisplaySupplyStands({}) === false);
  check('bake is null while the supply is down', M.buildGroupDisplayData({ gpgpuGroupsData: '[]' }, new Float32Array(16), 4) === null);
}

// ---- the bake: composition over memberships ----
{
  // slot 0 values: p0 0.1, p1 0.4, p2 0.7, p3 1.0
  const attr = new Float32Array([0.1, 0, 0, 0, 0.4, 0, 0, 0, 0.7, 0, 0, 0, 1.0, 0, 0, 0]);
  const cfg = { gpgpuGroupsData: JSON.stringify([
    { id: 'red', name: 'R', source: pred(0, 'above', 0.5, 1), display: { color: '#ff0000' } },
    { id: 'hide', name: 'H', source: pred(0, 'above', 0.25, 1), display: { visible: false } },
    { id: 'green', name: 'G', source: pred(0, 'above', 0.9, 1), display: { color: '#00ff00' } },
    { id: 'none', name: 'N', source: pred(0, 'below', 0, 0.2) },
  ]) };
  const out = M.buildGroupDisplayData(cfg, attr, 4);
  const texel = (i) => [out[i * 4], out[i * 4 + 1], out[i * 4 + 2], out[i * 4 + 3]];
  check('bake exists', !!out);
  check('p0 (no rule group): neutral texel', eq(texel(0), [-1, -1, -1, 1]), JSON.stringify(texel(0)));
  check('p1 (hide only): hidden, no colour', eq(texel(1), [-1, -1, -1, 0]), JSON.stringify(texel(1)));
  check('p2 (red + hide): red and hidden (AND)', eq(texel(2), [1, 0, 0, 0]), JSON.stringify(texel(2)));
  check('p3 (red + hide + green): last colour wins, still hidden', eq(texel(3), [0, 1, 0, 0]), JSON.stringify(texel(3)));
}

// ---- wiring pins ----
{
  const read = (p) => readFileSync(join(ROOT, p), 'utf8');
  check('def carries the display field', read('lib/gpgpuGroups.ts').includes('display?: GpgpuGroupDisplayRule'));
  check('shader chunk exists and is variant-gated', read('components/gpgpuShaderPoints.ts').includes("(groupDisplay ? DRAW_VERT_GROUP_DISPLAY_COMPUTE : '')"));
  const stock = M.buildDrawVert();
  check('stock vertex string has no display chunk (byte-invariant default)', !stock.includes('uGroupDisplayTex'));
  const withDisplay = M.buildDrawVert({ groupDisplay: true });
  check('variant vertex string carries the display read', withDisplay.includes('uGroupDisplayTex') && withDisplay.includes('grpDisp.a < 0.5'));
  check('runtime builds the display bake beside the crowd bake', read('components/useGpgpuRuntime.ts').includes('buildGroupDisplayData(config, data, texSize * texSize)'));
  check('visual sync binds the display texture', read('components/gpgpuVisualUpdates.ts').includes('uGroupDisplayEnabled'));
  check('scene passes the display texture', read('components/sceneGpgpuSystem.tsx').includes('groupDisplayTexture: groupDisplayTexRef.current'));
  check('panel authors display rules per def', read('components/controlPanelGlobalDisplayGpgpuForcesCore.tsx').includes('setGroupDisplay'));
  check('settings index has the section entry', read('lib/settingsIndex.ts').includes('settings.groupDisplaySectionTitle'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
