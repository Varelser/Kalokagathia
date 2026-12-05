// Dedicated tests for SHAPE-AUTHOR stage 2 (the loft
// operand): parse caps, byte-stable round trips, the
// mesh builder's counts / orientation / determinism, and
// the conversion + evaluation fold.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
const out = await esbuild.build({
  entryPoints: [join(root, 'lib/gpgpuShapeAuthoring.ts')],
  bundle: true, format: 'esm', write: false, logLevel: 'silent',
});
const M = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
const { parseShapeAuthoring, serializeShapeAuthoring, shapeAuthoringOperandToCsg, buildLoftMesh, evaluateShapeAuthoring } = M;

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures++;
};

const loft = (sections, pointsPerSection = 24) => ({ type: 'loft', sections, pointsPerSection, offset: [0, 0, 0] });
const circleSection = (z, size = 2) => ({ profile: 'circle', size, segments: 24, z, scale: 1, rotationDegrees: 0 });

// Parse + round trip.
{
  const text = JSON.stringify({ steps: [{ op: 'union', operand: loft([circleSection(0), circleSection(1.5, 1.2)]) }] });
  const { def, issues } = parseShapeAuthoring(text);
  check('loft parses without issues', issues.length === 0 && def.steps.length === 1 && def.steps[0].operand.type === 'loft');
  check('round trip is byte-stable', serializeShapeAuthoring(def) === text);
}
// Fewer than 2 sections: the step is dropped.
{
  const text = JSON.stringify({ steps: [{ op: 'union', operand: loft([circleSection(0)]) }] });
  const { def, issues } = parseShapeAuthoring(text);
  check('single-section loft is dropped with an issue', def.steps.length === 0 && issues.length === 1);
}
// Section cap: 10 sections become 8.
{
  const sections = Array.from({ length: 10 }, (_, i) => circleSection(i * 0.5));
  const { def } = parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: loft(sections) }] }));
  check('sections are capped at 8', def.steps[0].operand.sections.length === 8);
}
// Unknown profile in a section: that section is skipped.
{
  const bad = { profile: 'star', size: 2, segments: 24, z: 0, scale: 1, rotationDegrees: 0 };
  const { def } = parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: loft([bad, circleSection(0), circleSection(1)]) }] }));
  check('a bad-profile section is skipped', def.steps[0].operand.sections.length === 2);
}

// Mesh builder: counts and orientation.
{
  const operand = parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: loft([circleSection(0), circleSection(2)], 16) }] })).def.steps[0].operand;
  const mesh = buildLoftMesh(operand);
  check('vertex count = rings*k + 2 cap centres', mesh.positions.length / 3 === 2 * 16 + 2);
  check('index count = sides 16*6 + caps 16*3*2', mesh.indices.length === 16 * 6 + 16 * 3 * 2);
  // Signed volume must be positive (outward winding).
  let volume = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t] * 3, b = mesh.indices[t + 1] * 3, c = mesh.indices[t + 2] * 3;
    const ax = mesh.positions[a], ay = mesh.positions[a + 1], az = mesh.positions[a + 2];
    const bx = mesh.positions[b], by = mesh.positions[b + 1], bz = mesh.positions[b + 2];
    const cx = mesh.positions[c], cy = mesh.positions[c + 1], cz = mesh.positions[c + 2];
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  check('signed volume is positive', volume > 0);
  check('volume is near the cylinder volume', Math.abs(volume - Math.PI * 1 * 2) < 0.35);
}
// Determinism + section order independence.
{
  const a = parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: loft([circleSection(0), circleSection(2)]) }] })).def.steps[0].operand;
  const b = parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: loft([circleSection(2), circleSection(0)]) }] })).def.steps[0].operand;
  const ma = buildLoftMesh(a);
  const mb = buildLoftMesh(b);
  check('sections are sorted by z (authoring order does not matter)', Buffer.from(ma.positions.buffer).equals(Buffer.from(mb.positions.buffer)));
  const ma2 = buildLoftMesh(a);
  check('the builder is deterministic', Buffer.from(ma.positions.buffer).equals(Buffer.from(ma2.positions.buffer)) && Buffer.from(ma.indices.buffer).equals(Buffer.from(ma2.indices.buffer)));
}
// Mixed profiles loft cleanly (square into circle).
{
  const operand = parseShapeAuthoring(JSON.stringify({
    steps: [{ op: 'union', operand: loft([{ profile: 'square', size: 2, segments: 4, z: 0, scale: 1, rotationDegrees: 0 }, circleSection(1.5)], 12) }],
  })).def.steps[0].operand;
  const mesh = buildLoftMesh(operand);
  check('mixed profiles produce a finite mesh', mesh.positions.length === (2 * 12 + 2) * 3 && [...mesh.positions].every(Number.isFinite));
}
// Conversion: a loft operand becomes a mesh operand.
{
  const operand = parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: loft([circleSection(0), circleSection(1)]) }] })).def.steps[0].operand;
  const csg = shapeAuthoringOperandToCsg(operand);
  check('conversion yields a mesh operand', csg.type === 'mesh' && csg.positions.length > 0 && csg.indices.length > 0);
}
// Evaluation: a lone loft step is the base (no runner call).
{
  const { def } = parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: loft([circleSection(0), circleSection(1)]) }] }));
  let calls = 0;
  const result = await evaluateShapeAuthoring(def, async () => { calls++; throw new Error('must not run'); });
  check('a lone loft step stays the base', calls === 0 && result.base?.type === 'mesh' && result.operationsRun === 0);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
