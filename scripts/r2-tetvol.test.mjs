// FIX-R2-S2-TETVOL (S2-11) dedicated test: the legacy
// volume gate excludes the tet case like the mesh case,
// and the surrounding solve structure is unchanged (the
// passes are GL-bound, so the pins are on the source).
import fs from 'node:fs';
import { join } from 'node:path';

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const src = fs.readFileSync(join(process.cwd(), 'components/gpgpuSimulationPasses.ts'), 'utf8');
const gateAt = src.indexOf('const volumeEngaged = !meshReady');
const gate = gateAt >= 0 ? src.slice(gateAt, gateAt + 400) : '';
ok('volume gate excludes mesh and tet alike', gate.startsWith('const volumeEngaged = !meshReady && !tetReady && vellum.modeId === 1 && vellum.volumeEnabled'));
ok('volume gate keeps its supply requirements', gate.includes('args.vellumVolumeChain && args.vellumVolumeChain.length > 0') && gate.includes('args.vellumGradTex && args.vellumVolumeInfo'));
ok('the tet solve still runs under tetReady', src.includes('if (tetReady) {') && src.includes('Tet volume solve (CONSTITUTIVE stage 2)'));
ok('the pressure fallback still keys off volumeEngaged', src.includes('uVellumPressure.value = vellum.active && !volumeEngaged ? vellum.pressure : 0'));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
