// U4-7a — derive the numeric lines from the uniform extractor
// alone. Never calls the adaptive extractor.
import { ANALYTIC, analyticChi, damBreakParticles, deriveLines, edgeAudit, loadLib, particleChi, PHASES, surfaceInput } from './u47a-flip-f8-support.mjs';

const lib = await loadLib();
const input = surfaceInput(lib, analyticChi(ANALYTIC.sphere, PHASES[0]));
const runs = [0, 1].map(() => lib.extractIsosurface(input.field, input.isoLevel));
console.log('identical input, repeated run: bitwise equal =',
  Buffer.compare(Buffer.from(runs[0].vertices.buffer), Buffer.from(runs[1].vertices.buffer)) === 0
  && Buffer.compare(Buffer.from(runs[0].faces.buffer), Buffer.from(runs[1].faces.buffer)) === 0);
for (const [name, sdf] of Object.entries(ANALYTIC)) {
  console.log(name, JSON.stringify(deriveLines(lib, (phase) => analyticChi(sdf, phase))));
}
const t0 = performance.now();
const dam = damBreakParticles(lib);
console.log(`dam break: ${dam.count} particles, ${Math.round(performance.now() - t0)} ms`);
console.log('damBreak', JSON.stringify(deriveLines(lib, (phase) => particleChi(lib, dam, 3, phase))));
const uniform = surfaceInput(lib, particleChi(lib, dam, 0, PHASES[0]));
console.log('dam break uniform edges', JSON.stringify(edgeAudit(lib.extractIsosurface(uniform.field, uniform.isoLevel))));
