// FIX-R2-S2-PROFILE (S2-14) dedicated test: the pass
// gate applies tet precedence (source pins — the pass
// function itself needs a GL context), and the profile
// registry still bundles both families (the fix is at
// the execution gate, not by unregistering the profile).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-profile-entry.ts');
fs.writeFileSync(entry, `
export { solverProfile, resolveProfileFamilies } from ${JSON.stringify(join(process.cwd(), 'lib/solverFamilyRegistry.ts'))};
`);
const out = join(tmpdir(), 'r2-profile-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const fams = M.resolveProfileFamilies('unified-cloth-tet');
ok('profile still bundles both families', !!fams && fams.has('vellum-mesh') && fams.has('vellum-tet'));

const src = fs.readFileSync(join(process.cwd(), 'components/gpgpuSimulationPasses.ts'), 'utf8');
ok('tetReady is computed at the gate', src.includes('const tetReady = !!xpbdReady && !!tetSupply;'));
ok('meshReady excludes the tet-standing case', src.includes('const meshReady = !!xpbdReady && !!meshSupply && !tetReady;'));
ok('the precedence is documented at the gate', src.includes('S2-14: tet precedence'));

const runtime = fs.readFileSync(join(process.cwd(), 'components/useGpgpuRuntime.ts'), 'utf8');
ok('the bake side keeps its tet-precedence rule', runtime.includes('topologies cannot share one bake'));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
