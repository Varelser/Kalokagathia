// Phase B unit L (nested dielectrics): the trace loop's
// boolean interior state is now a fixed-capacity (4)
// medium stack. This test pins (1) the stack discipline
// itself, via a CPU reference model run over scripted
// interface sequences, and (2) the shader sources of both
// twins to the same rules.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(name, ok, detail) {
  if (ok) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (detail ? '  ' + detail : '')); }
}

// ---- CPU reference model of the stack discipline ----
const CAP = 4;
function makeStack() { return { s: [], }; }
function top(st) { return st.s.length > 0 ? st.s[st.s.length - 1] : 0; }
function push(st, id) { if (st.s.length < CAP) { st.s.push(id); } }
function pop(st, id) {
  for (let i = st.s.length - 1; i >= 0; i--) {
    if (st.s[i] === id) { st.s.splice(i, 1); break; }
  }
}
function farAfterPop(st, id) {
  let idx = -1;
  for (let i = st.s.length - 1; i >= 0; i--) { if (st.s[i] === id) { idx = i; break; } }
  if (idx < 0) { return top(st); }
  if (idx < st.s.length - 1) { return st.s[st.s.length - 1]; }
  if (st.s.length >= 2) { return st.s[st.s.length - 2]; }
  return 0;
}
const IOR = 1.5;
const iorOf = (id) => (id === 0 ? 1.0 : IOR);
// One interface crossing. Returns { eta, pass, depth }.
function cross(st, hitMed, front) {
  let near = top(st);
  let far = hitMed;
  if (!front) { near = hitMed; far = farAfterPop(st, hitMed); }
  const eta = iorOf(near) / iorOf(far);
  const pass = near === far && near !== 0;
  // Both the pass-through and a refraction update the
  // stack the same way; a reflection never does (tested
  // separately below). (Landing form 2026-12-14: the
  // submitted form wrapped this update in an always-true
  // condition, flagged by oxlint; the update is
  // unconditional by design, so the wrapper is dropped
  // at landing. Behavior is unchanged.)
  if (front) { push(st, hitMed); } else { pop(st, hitMed); }
  return { eta, pass, depth: st.s.length };
}

// 1. Single medium in/out reduces to the boolean form.
{
  const st = makeStack();
  let r = cross(st, 1, true);
  check('enter mesh from air: eta = 1/ior, depth 1', Math.abs(r.eta - 1 / IOR) < 1e-9 && r.depth === 1 && !r.pass);
  r = cross(st, 1, false);
  check('exit mesh to air: eta = ior, depth 0', Math.abs(r.eta - IOR) < 1e-9 && r.depth === 0 && !r.pass);
}
// 2. Nested: particle inside the sphere.
{
  const st = makeStack();
  cross(st, 1, true);
  let r = cross(st, 2, true);
  check('enter particle inside sphere: eta = 1 (no air ratio)', Math.abs(r.eta - 1) < 1e-9 && r.depth === 2 && !r.pass);
  r = cross(st, 2, false);
  check('exit particle inside sphere: eta = 1, far = mesh', Math.abs(r.eta - 1) < 1e-9 && r.depth === 1 && !r.pass);
  r = cross(st, 1, false);
  check('exit sphere afterwards: eta = ior, depth 0', Math.abs(r.eta - IOR) < 1e-9 && r.depth === 0);
}
// 3. Same-medium overlap is reference-counted and passes.
{
  const st = makeStack();
  cross(st, 2, true);
  let r = cross(st, 2, true);
  check('enter second same-medium particle: pass-through, depth 2', r.pass === true && r.depth === 2);
  r = cross(st, 2, false);
  check('exit inner same-medium particle: pass-through, depth 1', r.pass === true && r.depth === 1);
  r = cross(st, 2, false);
  check('exit outer particle: eta = ior, depth 0', Math.abs(r.eta - IOR) < 1e-9 && r.depth === 0 && !r.pass);
}
// 4. Out-of-order exit (particle pokes out of the sphere).
{
  const st = makeStack();
  cross(st, 1, true); cross(st, 2, true);
  const far = farAfterPop(st, 1);
  check('out-of-order: far side of the sphere exit is the particle medium', far === 2);
  pop(st, 1);
  check('out-of-order: after pop the current medium is the particle', top(st) === 2 && st.s.length === 1);
}
// 5. Capacity: the fifth push is ignored.
{
  const st = makeStack();
  push(st, 1); push(st, 2); push(st, 1); push(st, 2); push(st, 1);
  check('capacity 4: fifth push ignored', st.s.length === 4);
}
// 6. Pop of an absent medium is a no-op; far = current top.
{
  const st = makeStack();
  cross(st, 2, true);
  check('pop of absent medium: far = current top', farAfterPop(st, 1) === 2);
  pop(st, 1);
  check('pop of absent medium: stack unchanged', st.s.length === 1 && top(st) === 2);
}
// 7. Boolean agreement along a completed trace at depth
// <= 1 over an event script (old rules, corrected
// 2026-12-14: refract -> the state takes front, mirror ->
// the state takes !front, opaque bounce clears; the
// earlier text of this test wrongly described the old
// mirror rule as "keeps the state"). The script's mirror
// event sits at a back face while inside, where !front
// reproduces the stack state; mirrors on untracked paths
// diverge instead (tests 8 and 9).
{
  const st = makeStack();
  let inside = false;
  const events = [
    ['refr', 1, true], ['mirror', 1, false], ['refr', 1, false],
    ['refr', 2, true], ['opaque'], ['refr', 1, true], ['opaque'],
  ];
  let okAll = true;
  for (const ev of events) {
    if (ev[0] === 'opaque') { st.s.length = 0; inside = false; }
    else if (ev[0] === 'mirror') { inside = !ev[2]; /* stack: unchanged */ }
    else {
      const [, med, front] = ev;
      if (front) { push(st, med); } else { pop(st, med); }
      inside = front;
    }
    if ((st.s.length > 0) !== inside) { okAll = false; }
  }
  check('completed trace at depth <= 1 matches the boolean form', okAll);
}
// 8. Correction 2026-12-14: a path that starts inside a
// medium is untracked in both forms (no generation-time
// initialisation — the recorded limitation). At a back
// face the old mirror rule sets the state from !front,
// which switches the old Beer gate ON for the next
// segment; the stack leaves the state unchanged, so its
// Beer gate stays OFF. The difference is real in the
// product (it follows from the missing initialisation),
// not an artefact of this model; under the stack
// semantics the old gate was a side effect on untracked
// state and is not restored.
{
  const st = makeStack(); // empty: untracked start
  let inside = false;     // the old form also starts outside
  inside = !false;        // back-face mirror: old rule takes !front
  check('untracked start + back-face mirror: old Beer gate on, stack gate off',
    inside === true && st.s.length === 0);
  const st2 = makeStack();
  const r = cross(st2, 2, false); // exit refraction on the same start
  check('untracked start + exit refraction: both gates off',
    r.depth === 0 && (st2.s.length > 0) === false);
}
// 9. Correction 2026-12-14: a ray whose exit crossing is
// missed re-enters another particle of the same medium at
// a front face. The stack sees near == far and passes
// straight through (eta 1, no interface); the boolean form
// has no pass-through and refracts at the front face with
// the air ratio (eta = 1/ior), bending the ray.
{
  const st = makeStack();
  cross(st, 2, true);            // enter particle A (depth 1)
  // The exit crossing is missed: no event reaches either form.
  const r = cross(st, 2, true);  // front face of particle B
  check('missed exit + same-medium front face: stack passes through (eta 1)',
    r.pass === true && Math.abs(r.eta - 1) < 1e-9 && r.depth === 2);
  const oldEta = 1 / IOR;        // old form: front-face refraction ratio
  check('missed exit + same-medium front face: boolean form refracts (eta 1/ior)',
    Math.abs(oldEta - 1 / IOR) < 1e-9 && oldEta !== 1);
}

// 10. X4 reflection 2026-12-14: a registered path that
// starts outside and reflects at a DIFFERENT medium's
// front face while inside a medium. The old mirror rule
// takes !front = false and drops the medium (its Beer
// gate closes for the next segment); a reflection never
// updates the stack, so the stack keeps the medium and
// its Beer gate stays open. This is the third kind of
// known difference: it sits outside the agreement
// condition as tightened by X4, and the stack side is
// the correct one under the stack semantics (the ray
// never entered the second medium). Whether such a path
// is reachable in a real scene is unverified and is not
// a premise of the condition.
{
  const st = makeStack();
  cross(st, 1, true);            // enter medium 1 (depth 1)
  let inside = true;             // old form: refraction took front
  inside = !true;                // mirror at medium 2's front face: !front
  check('inside medium 1 + reflection at medium 2 front face: stack keeps the medium, boolean form drops it',
    st.s.length === 1 && top(st) === 1 && inside === false);
}

// ---- Source pins (both twins) ----
const wg = readFileSync(join(ROOT, 'lib/gpgpuPbrRender.ts'), 'utf8');
const gl = readFileSync(join(ROOT, 'lib/gpgpuPbrRenderGl.ts'), 'utf8');
for (const [tag, src, decl] of [
  ['WGSL', wg, 'var medStack: array<u32, 4>;'],
  ['GLSL', gl, 'uint medStack[4];'],
]) {
  check(tag + ': fixed-capacity stack declared', src.includes(decl));
  check(tag + ': push/pop/far helpers present',
    src.includes('kaloPtMedPush') && src.includes('kaloPtMedPop') && src.includes('kaloPtMedFarAfterPop'));
  check(tag + ': Beer gate reads the stack depth', src.includes('if (medDepth > 0) {'));
  check(tag + ': eta is taken against the far-side medium',
    src.includes('farMed = kaloPtMedFarAfterPop'));
  check(tag + ': same-medium pass-through present', src.includes('medPass'));
  check(tag + ': refraction outcome pushes/pops',
    src.includes('if (front) { kaloPtMedPush') && src.includes('else { kaloPtMedPop'));
  check(tag + ': no boolean interior assignments remain', !src.includes('inside = '));
  const clears = (src.match(/medDepth = 0;/g) || []).length;
  check(tag + ': opaque/ground clears present (>= 4)', clears >= 4, 'count=' + clears);
}

console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
