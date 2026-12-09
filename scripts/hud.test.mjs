// PERFKIT-01 integration-unit copy of the kit HUD test suite
// (kit original: tests/hud.test.mjs). Only the import target differs:
// the integration TS source (../lib/perfKit/hud.ts), run via
// Node's type stripping (Node v24). All test bodies and assertions
// are identical to the original.
// Focus: the stop() latch. stop() must hide synchronously inside the
// call, and no later update()/setText() may re-display the strip; only
// an explicit show() resumes display. (Regression guard for the
// column-80 iMac confirmation, where hudDisplayAfterStop read "block":
// a HUD write landing after Stop re-displayed the strip — see the kit
// root's HUD_STOP_TRIAGE.md.)
import { test } from 'node:test';
import assert from 'node:assert/strict';

class FakeStyle {
  constructor() { this._display = ''; }
  set cssText(v) {
    const m = /(?:^|;)\s*display\s*:\s*([^;]+)/.exec(v || '');
    if (m) this._display = m[1].trim();
  }
  get cssText() { return ''; }
  set display(v) { this._display = v; }
  get display() { return this._display; }
}
class FakeEl {
  constructor() {
    this.style = new FakeStyle();
    this.textContent = '';
    this.children = [];
    this.removed = false;
  }
  setAttribute() {}
  appendChild(c) { this.children.push(c); return c; }
  remove() { this.removed = true; }
}
const parent = new FakeEl();
globalThis.document = {
  createElement: () => new FakeEl(),
  body: parent,
  documentElement: new FakeEl(),
};

const { PerfHud } = await import('../lib/perfKit/hud.ts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = { avg: 16.7, p50: 16.7, p95: 16.7, p99: 16.8, max: 16.8, n: 120, fpsFromAvg: 60 };

test('initial state is hidden (display none from cssText)', () => {
  const hud = new PerfHud({ parent });
  assert.equal(hud.el.style.display, 'none');
  hud.dispose();
});

test('show() displays; stop() hides synchronously inside the call', () => {
  const hud = new PerfHud({ parent });
  hud.show();
  assert.equal(hud.el.style.display, 'block');
  hud.stop();
  // No await between stop() and this read: the hide must already be done.
  assert.equal(hud.el.style.display, 'none');
  hud.dispose();
});

test('update() after stop() updates text but does NOT re-display', () => {
  const hud = new PerfHud({ parent });
  hud.update(stats);
  assert.equal(hud.el.style.display, 'block');
  hud.stop();
  assert.equal(hud.el.style.display, 'none');
  hud.update(stats, 'verdict p99 16.8');
  assert.equal(hud.el.style.display, 'none');
  assert.match(hud.el.textContent, /verdict p99 16\.8/);
  hud.dispose();
});

test('setText() after stop() does NOT re-display', () => {
  const hud = new PerfHud({ parent });
  hud.setText('gate: settling…');
  assert.equal(hud.el.style.display, 'block');
  hud.stop();
  hud.setText('gate: failed (see log)');
  assert.equal(hud.el.style.display, 'none');
  assert.equal(hud.el.textContent, 'gate: failed (see log)');
  hud.dispose();
});

test('show() after stop() resumes display; update() displays again', () => {
  const hud = new PerfHud({ parent });
  hud.update(stats);
  hud.stop();
  hud.update(stats);
  assert.equal(hud.el.style.display, 'none');
  hud.show();
  assert.equal(hud.el.style.display, 'block');
  hud.stop();
  hud.show();
  hud.update(stats);
  assert.equal(hud.el.style.display, 'block');
  hud.dispose();
});

test('auto-hide still works, and update() after auto-hide re-displays (not latched)', async () => {
  const hud = new PerfHud({ parent, hideAfterMs: 30 });
  hud.update(stats);
  assert.equal(hud.el.style.display, 'block');
  await sleep(70);
  assert.equal(hud.el.style.display, 'none');
  hud.update(stats);
  assert.equal(hud.el.style.display, 'block');
  hud.dispose();
});

test('stop() cancels a pending auto-hide (no later state change)', async () => {
  const hud = new PerfHud({ parent, hideAfterMs: 30 });
  hud.update(stats);
  hud.stop();
  await sleep(70);
  assert.equal(hud.el.style.display, 'none');
  hud.dispose();
});

test('round3: non-finite / negative hideAfterMs falls back to the default (no instant hide)', async () => {
  // Raw setTimeout collapses NaN / negative / Infinity to ~1 ms, so an
  // unsanitized hideAfterMs made the strip vanish immediately after
  // update(). The kit sanitizes durations everywhere else; HUD now
  // follows the same rule (finite && >= 0, else the 2500 ms default).
  for (const bad of [NaN, -5, Infinity]) {
    const hud = new PerfHud({ parent, hideAfterMs: bad });
    hud.update(stats);
    assert.equal(hud.el.style.display, 'block');
    await sleep(40);
    assert.equal(hud.el.style.display, 'block', `hideAfterMs=${String(bad)} must not hide immediately`);
    hud.dispose();
  }
  // 0 is a valid explicit value and still hides promptly.
  const hud0 = new PerfHud({ parent, hideAfterMs: 0 });
  hud0.update(stats);
  assert.equal(hud0.el.style.display, 'block');
  await sleep(40);
  assert.equal(hud0.el.style.display, 'none');
  hud0.dispose();
});

test('dispose() hides and removes the element', () => {
  const hud = new PerfHud({ parent });
  hud.show();
  hud.dispose();
  assert.equal(hud.el.style.display, 'none');
  assert.equal(hud.el.removed, true);
});
