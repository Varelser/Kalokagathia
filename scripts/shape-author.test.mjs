// SHAPE-AUTHOR stage 1 dedicated test: the authoring
// grammar (parse / serialise round trip, normalisation,
// caps), the operand conversion, and the evaluation fold
// through a recording runner double.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const req = createRequire(join(process.cwd(), 'package.json'));
const esbuild = req('esbuild');
const out = await esbuild.build({
  entryPoints: [join(process.cwd(), 'lib/gpgpuShapeAuthoring.ts')],
  bundle: true, format: 'esm', write: false, logLevel: 'silent',
});
const mod = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
const {
  parseShapeAuthoring,
  serializeShapeAuthoring,
  shapeAuthoringOperandToCsg,
  evaluateShapeAuthoring,
  summarizeShapeAuthoring,
  SHAPE_AUTHORING_MAX_STEPS,
} = mod;

let fails = 0;
const check = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++; };

const prim = (kind, size = 2) => ({ type: 'primitive', kind, size, segments: 32, offset: [0, 0, 0] });

// 1. Empty forms.
{
  check('empty text parses to the empty def', parseShapeAuthoring('').def.steps.length === 0);
  check('serialising the empty def yields empty text', serializeShapeAuthoring({ steps: [] }) === '');
  check('invalid JSON yields the empty def with an issue', (() => {
    const r = parseShapeAuthoring('{nope');
    return r.def.steps.length === 0 && r.issues.length === 1;
  })());
}

// 2. Round trip is byte-stable.
{
  const text = JSON.stringify({ steps: [
    { op: 'union', operand: prim('cube') },
    { op: 'difference', operand: prim('sphere', 3) },
    { op: 'intersection', operand: { type: 'extrude', profile: 'circle', size: 2, segments: 24, height: 1, divisions: 2, twistDegrees: 45, scaleTop: 0.5, offset: [1, 0, 0] } },
  ] });
  const { def, issues } = parseShapeAuthoring(text);
  check('a valid sequence parses without issues', issues.length === 0 && def.steps.length === 3);
  check('serialise(parse(text)) is byte-identical', serializeShapeAuthoring(def) === text);
}

// 3. The first step's op normalises to union; unusable steps
//    drop with issues; unknown ops fall back to union.
{
  const { def, issues } = parseShapeAuthoring(JSON.stringify({ steps: [
    { op: 'difference', operand: prim('cube') },
    { op: 'bogus', operand: prim('sphere') },
    { op: 'union', operand: { type: 'primitive', kind: 'pyramid' } },
    { op: 'union', operand: { type: 'extrude', profile: 'custom', size: 1, segments: 8, height: 1, divisions: 1, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0] } },
  ] }));
  check('first op normalises to union', def.steps[0].op === 'union');
  check('unknown op falls back to union', def.steps[1].op === 'union');
  check('unusable operands drop with issues', def.steps.length === 2 && issues.length === 2);
}

// 4. The step cap holds.
{
  const steps = Array.from({ length: SHAPE_AUTHORING_MAX_STEPS + 4 }, () => ({ op: 'union', operand: prim('cube') }));
  const { def, issues } = parseShapeAuthoring(JSON.stringify({ steps }));
  check('steps are capped', def.steps.length === SHAPE_AUTHORING_MAX_STEPS && issues.length === 4);
}

// 5. Operand conversion carries the spec fields.
{
  const csg = shapeAuthoringOperandToCsg(prim('torus', 4));
  check('primitive converts to a CSG primitive operand', csg.type === 'primitive' && csg.spec.kind === 'torus' && csg.spec.size === 4);
  const ex = shapeAuthoringOperandToCsg({ type: 'extrude', profile: 'polygon', size: 2, segments: 6, height: 3, divisions: 1, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0] });
  check('extrude converts to a CSG extrude operand', ex.type === 'extrude' && ex.spec.profile === 'polygon' && ex.spec.height === 3);
}

// 6. The fold: order, ops, and the accumulated mesh operand.
{
  const calls = [];
  const runner = async (a, b, op) => {
    calls.push({ aType: a.type, bType: b.type, op });
    return { positions: new Float32Array([calls.length]), indices: new Uint32Array([0]) };
  };
  const { def } = parseShapeAuthoring(JSON.stringify({ steps: [
    { op: 'union', operand: prim('cube') },
    { op: 'difference', operand: prim('sphere') },
    { op: 'intersection', operand: prim('cone') },
  ] }));
  const folded = await evaluateShapeAuthoring(def, runner);
  check('the fold runs one operation per later step', folded.operationsRun === 2 && calls.length === 2);
  check('the fold applies ops left to right', calls[0].op === 'difference' && calls[1].op === 'intersection');
  check('the accumulated result feeds the next step as a mesh', calls[0].aType === 'primitive' && calls[1].aType === 'mesh');
  check('the fold returns the final mesh', folded.mesh !== null && folded.mesh.positions[0] === 2);
  const single = await evaluateShapeAuthoring(parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: prim('cube') }] })).def, runner);
  check('a single step runs no operation and returns its base', single.operationsRun === 0 && single.base !== null && single.mesh === null);
  const empty = await evaluateShapeAuthoring({ steps: [] }, runner);
  check('an empty def evaluates to nothing', empty.mesh === null && empty.base === null && empty.operationsRun === 0);
}

// 7. Summary + wiring pins.
{
  check('summary names the step count', summarizeShapeAuthoring(parseShapeAuthoring(JSON.stringify({ steps: [{ op: 'union', operand: prim('cube') }] })).def).includes('1 ステップ'));
  const gate = readFileSync(join(process.cwd(), 'components/AppModeGate.tsx'), 'utf8');
  check('the app mode gate routes the shape author window', gate.includes('SHAPE_AUTHOR_WINDOW_MODE_VALUE') && gate.includes('ShapeAuthorWindow'));
  const bridge = readFileSync(join(process.cwd(), 'lib/shapeAuthorWindow.ts'), 'utf8');
  check('the bridge refuses unparseable patches', bridge.includes('pickShapeAuthorWindowPatch') && bridge.includes("issue.includes('not valid JSON')"));
}

console.log(fails === 0 ? 'ALL PASS' : `${fails} FAILURES`);
process.exit(fails === 0 ? 0 : 1);
