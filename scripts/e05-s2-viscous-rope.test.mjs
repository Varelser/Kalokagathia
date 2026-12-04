// E05-S2 dedicated test — viscous thread buckling twin.
// Design: expanded-ruler/e05-s2-buckling-design-20261202.md
// Registered gate (commander decision, design section 9): B2, the
// height bracket at Re = 0.3. B1 (the Re bracket) is a documented
// limitation of the bead form and is printed as INFO only.
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.e05-s2-entry.ts');
const BUNDLE = join(here, '.e05-s2-bundle.mjs');
writeFileSync(ENTRY, [
  `export * from ${JSON.stringify(join(root, 'lib', 'gpgpuViscousRope.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}

// ── B2: Re = 0.3, height bracket ──────────────────────────────
const h3 = M.runRope({ re: 0.3, height: 6 });
ok('B2 ratio 3 (below folding 4.810): no buckling', h3.deposits === 350 && h3.allFinite && !h3.buckled,
  `rms=${h3.depositRadiusRms.toFixed(3)}`);
const h6 = M.runRope({ re: 0.3, height: 12 });
ok('B2 ratio 6 (between the criticals): record only — run completes finite', h6.deposits === 350 && h6.allFinite,
  `rms=${h6.depositRadiusRms.toFixed(3)} (record)`);
const h10 = M.runRope({ re: 0.3, height: 20 });
ok('B2 ratio 10 (above coiling 7.663): buckling', h10.deposits === 350 && h10.allFinite && h10.buckled,
  `rms=${h10.depositRadiusRms.toFixed(3)}`);
const h14 = M.runRope({ re: 0.3, height: 28 });
ok('B2 ratio 14: buckling', h14.deposits === 350 && h14.allFinite && h14.buckled,
  `rms=${h14.depositRadiusRms.toFixed(3)}`);

// ── determinism ───────────────────────────────────────────────
{
  const again = M.runRope({ re: 0.3, height: 20 });
  ok('determinism: identical deposit hash across runs', again.hash === h10.hash, `hash=${again.hash}`);
}

// ── B1 (limitation, INFO only — not asserted) ─────────────────
for (const re of [0.6, 0.9, 1.5, 2.0]) {
  const r = M.runRope({ re, height: 20 });
  console.log(`INFO B1 Re=${re}: rms=${r.depositRadiusRms.toFixed(3)} buckled=${r.buckled} (limitation: bead form does not reproduce the Re regime structure)`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
