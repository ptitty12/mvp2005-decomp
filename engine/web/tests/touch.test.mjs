// The on-screen controller for touch screens, data-free: which control a finger takes
// (touch-pad.ts), the pad those fingers make, and how it joins the keyboard and the gamepads
// on player 1's port (pad-manager.ts) and the stored settings (controls-store.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './site.mjs';

const g = await load('gamepad.js');
const tp = await load('touch-pad.js');
const store = await load('controls-store.js');
const mgr = await load('pad-manager.js');
const { PAD } = g;
const { TouchPad, TOUCH_TUNING, dpadBits, distanceTo } = tp;

// A controller laid out like a phone held sideways (844 x 390): sizes in pixels.
const circle = (x, y, r) => ({ x, y, hw: r, hh: r, round: true });
const rect = (x, y, hw, hh) => ({ x, y, hw, hh, round: false });
const GEO = {
  buttons: {
    A: circle(700, 300, 33), B: circle(646, 336, 24), X: circle(760, 282, 24), Y: circle(682, 240, 24),
    L: rect(105, 28, 45, 22), R: rect(739, 28, 45, 22), Z: rect(751, 78, 33, 18), START: rect(455, 21, 30, 15),
  },
  sticks: { stick: circle(135, 300, 57), c: circle(560, 340, 39) },
  dpad: circle(114, 118, 48),
};
const fresh = () => {
  const p = new TouchPad();
  p.setGeometry(structuredClone(GEO));
  return p;
};
const NONE = { buttons: 0, stickX: 0, stickY: 0, cX: 0, cY: 0, trigL: 0, trigR: 0 };

test('nothing held: an empty pad, and a finger on the picture takes nothing', () => {
  const p = fresh();
  assert.deepEqual(p.part(), NONE);
  assert.equal(p.down(1, 422, 200), null);
  assert.deepEqual(p.part(), NONE);
  assert.equal(p.touches, 0);
});

test('buttons: a finger on one holds it until it lifts, wherever it drifts', () => {
  const p = fresh();
  assert.equal(p.down(1, 700, 300), 'A');
  assert.equal(p.part().buttons, PAD.A);
  p.move(1, 646, 336);  // slides onto B: still A (a held meter must not let go)
  assert.equal(p.part().buttons, PAD.A);
  p.move(1, 400, 100);  // and far away
  assert.equal(p.part().buttons, PAD.A);
  p.up(1);
  assert.deepEqual(p.part(), NONE);
});

test('buttons: just beside a button still presses it, the nearest one between two', () => {
  const p = fresh();
  const reach = TOUCH_TUNING.buttonReach * 24 + TOUCH_TUNING.buttonSlop;  // B's
  assert.equal(p.down(1, 646 - 24 - reach + 1, 336), 'B');
  p.up(1);
  assert.equal(p.down(1, 646 - 24 - reach - 2, 336), 'c', 'past the reach it is the C-stick\'s zone');
  p.up(1);
  // Between A and B (their edges are about 8 px apart): the nearer edge wins.
  const ax = 700, ay = 300, bx = 646, by = 336;
  const ux = (bx - ax) / Math.hypot(bx - ax, by - ay), uy = (by - ay) / Math.hypot(bx - ax, by - ay);
  assert.equal(p.down(1, ax + ux * 35, ay + uy * 35), 'A');
  p.up(1);
  assert.equal(p.down(1, bx - ux * 26, by - uy * 26), 'B');
  p.up(1);
  // Rectangles: inside, beside, and a corner.
  assert.equal(distanceTo(GEO.buttons.L, 105, 28) < 0, true);
  assert.equal(distanceTo(GEO.buttons.L, 160, 28), 10);
  assert.equal(Math.round(distanceTo(GEO.buttons.L, 153, 54)), 5);
  assert.equal(p.down(1, 155, 30), 'L');
});

test('buttons: several fingers, two on one button, and START', () => {
  const p = fresh();
  assert.equal(p.down(1, 700, 300), 'A');
  assert.equal(p.down(2, 760, 282), 'X');
  assert.equal(p.down(3, 455, 21), 'START');
  assert.equal(p.part().buttons, PAD.A | PAD.X | PAD.START);
  assert.equal(p.down(4, 705, 305), 'A');
  p.up(1);
  assert.equal(p.part().buttons, PAD.A | PAD.X | PAD.START, 'the second finger still holds A');
  p.up(4);
  assert.equal(p.part().buttons, PAD.X | PAD.START);
});

test('L and R are full presses: the click and the whole analog travel; Z is a button', () => {
  const p = fresh();
  p.down(1, 105, 28);
  assert.deepEqual(p.part(), { ...NONE, buttons: PAD.L, trigL: 255 });
  p.down(2, 739, 28);
  p.down(3, 751, 78);
  assert.deepEqual(p.part(), { ...NONE, buttons: PAD.L | PAD.R | PAD.Z, trigL: 255, trigR: 255 });
});

test('main stick: it floats: where the finger lands is the centre', () => {
  const p = fresh();
  const travel = 57 * TOUCH_TUNING.stickTravel;
  assert.equal(p.down(1, 160, 320), 'stick');  // off the drawn centre: no lean yet
  assert.deepEqual(p.part(), NONE);
  p.move(1, 160 + travel, 320);  // full right
  assert.deepEqual([p.part().stickX, p.part().stickY], [100, 0]);
  p.move(1, 160, 320 - travel);  // full up (the screen's y grows downwards)
  assert.deepEqual([p.part().stickX, p.part().stickY], [0, 100]);
  p.move(1, 160, 320 + travel / 2);  // half down, past the dead zone
  const half = p.part().stickY;
  assert.ok(half < -35 && half > -55, `half down gives ${half}`);
  p.move(1, 160 + 2, 320 + 2);  // inside the dead zone
  assert.deepEqual([p.part().stickX, p.part().stickY], [0, 0]);
  p.up(1);
  assert.deepEqual(p.part(), NONE);
});

test('main stick: the gamepads\' shape: a diagonal reaches the octagon\'s notch', () => {
  const p = fresh();
  const travel = 57 * TOUCH_TUNING.stickTravel;
  p.down(1, 135, 300);
  p.move(1, 135 + travel * Math.SQRT1_2, 300 - travel * Math.SQRT1_2);
  const { stickX, stickY } = p.part();
  assert.equal(stickX, stickY);
  assert.ok(stickX >= 70 && stickX <= 71, `diagonal ${stickX}`);
  // The same values as a gamepad stick held there with this dead zone.
  const m = { ...g.defaultMapping(), deadzone: TOUCH_TUNING.stickDeadzone };
  assert.deepEqual([stickX, stickY], g.shapeStick(Math.SQRT1_2, Math.SQRT1_2, m));
});

test('main stick: past its travel the centre follows, so reversing answers at once', () => {
  const p = fresh();
  const travel = 57 * TOUCH_TUNING.stickTravel;
  p.down(1, 135, 300);
  p.move(1, 135 + 3 * travel, 300);  // far right: full, and the centre came along
  assert.equal(p.part().stickX, 100);
  const v = p.view().sticks.stick;
  assert.ok(Math.abs(v.ox - (135 + 2 * travel)) < 1e-6 && Math.abs(v.kx - travel) < 1e-6);
  p.move(1, 135 + 3 * travel - travel, 300);  // back by one travel: centred again
  assert.equal(p.part().stickX, 0);
  p.move(1, 135 + 3 * travel - 2 * travel, 300);  // and full left one travel later
  assert.equal(p.part().stickX, -100);
});

test('the two sticks: one finger each, the C-stick on its own axes, a third finger is ignored', () => {
  const p = fresh();
  const tc = 39 * TOUCH_TUNING.stickTravel;
  assert.equal(p.down(1, 135, 300), 'stick');
  assert.equal(p.down(2, 560, 340), 'c');
  assert.equal(p.down(3, 140, 310), null, 'the main stick already has its finger');
  p.move(1, 135, 300 - 100);
  p.move(2, 560 - tc, 340);
  assert.deepEqual(p.part(), { ...NONE, stickY: 100, cX: -100 });
  p.up(2);
  assert.deepEqual(p.part(), { ...NONE, stickY: 100 });
  assert.equal(p.down(4, 570, 350), 'c', 'free again');
});

test('a stick takes fingers around its base, not across the screen', () => {
  const p = fresh();
  const zone = 57 * TOUCH_TUNING.stickZone;
  assert.equal(p.down(1, 135 + zone - 1, 300), 'stick');
  p.up(1);
  assert.equal(p.down(1, 135 + zone + 1, 300), null);
});

test('D-pad: eight directions, narrow diagonals, nothing in the middle', () => {
  const R = 48;
  assert.equal(dpadBits(0, 0, R), 0);
  assert.equal(dpadBits(5, -5, R), 0, 'inside the hub');
  assert.equal(dpadBits(30, 0, R), PAD.RIGHT);
  assert.equal(dpadBits(-30, 0, R), PAD.LEFT);
  assert.equal(dpadBits(0, -30, R), PAD.UP, 'the screen\'s y grows downwards');
  assert.equal(dpadBits(0, 30, R), PAD.DOWN);
  assert.equal(dpadBits(25, -25, R), PAD.UP | PAD.RIGHT);
  assert.equal(dpadBits(-25, -25, R), PAD.UP | PAD.LEFT);
  assert.equal(dpadBits(-25, 25, R), PAD.DOWN | PAD.LEFT);
  assert.equal(dpadBits(25, 25, R), PAD.DOWN | PAD.RIGHT);
  // 25 degrees off a direction is still that direction alone (a diagonal is 34 degrees wide).
  const at = (deg) => dpadBits(30 * Math.cos((deg * Math.PI) / 180), -30 * Math.sin((deg * Math.PI) / 180), R);
  assert.equal(at(25), PAD.RIGHT);
  assert.equal(at(65), PAD.UP);
  assert.equal(at(30), PAD.UP | PAD.RIGHT);
  assert.equal(at(60), PAD.UP | PAD.RIGHT);
  assert.equal(at(-25), PAD.RIGHT);
  assert.equal(at(205), PAD.LEFT);
  // Every angle gives a direction, and never two opposite ones.
  for (let deg = 0; deg < 360; ++deg) {
    const b = at(deg);
    assert.notEqual(b, 0, `nothing at ${deg}`);
    assert.notEqual(b & (PAD.UP | PAD.DOWN), PAD.UP | PAD.DOWN);
    assert.notEqual(b & (PAD.LEFT | PAD.RIGHT), PAD.LEFT | PAD.RIGHT);
  }
  assert.equal(dpadBits(10, 0, 0), 0, 'not laid out');
});

test('D-pad: read where the finger is now, so a thumb slides from one direction to the next', () => {
  const p = fresh();
  assert.equal(p.down(1, 114, 118 - 30), 'dpad');
  assert.equal(p.part().buttons, PAD.UP);
  p.move(1, 114 + 30, 118);
  assert.equal(p.part().buttons, PAD.RIGHT);
  p.move(1, 114, 118);  // back over the hub: nothing
  assert.equal(p.part().buttons, 0);
  p.move(1, 114 - 200, 118);  // far outside, still the same finger: left
  assert.equal(p.part().buttons, PAD.LEFT);
  assert.equal(p.down(2, 114, 118 + 30), null, 'the D-pad has its finger; a second one on it is ignored');
  assert.equal(p.part().buttons, PAD.LEFT);
  p.up(1);
  assert.deepEqual(p.part(), NONE);
});

test('everything at once: stick, C-stick, D-pad, A and R on five fingers', () => {
  const p = fresh();
  p.down(1, 135, 300);
  p.move(1, 135 - 100, 300);
  p.down(2, 560, 340);
  p.move(2, 560, 340 + 100);
  p.down(3, 114 + 30, 118);
  p.down(4, 700, 300);
  p.down(5, 739, 28);
  assert.deepEqual(p.part(), { buttons: PAD.RIGHT | PAD.A | PAD.R, stickX: -100, stickY: 0, cX: 0, cY: -100, trigL: 0, trigR: 255 });
  assert.equal(p.touches, 5);
  p.clear();  // the page lost the screen
  assert.deepEqual(p.part(), NONE);
  assert.equal(p.touches, 0);
});

test('a new layout (the phone turned) lets every finger go', () => {
  const p = fresh();
  p.down(1, 700, 300);
  p.down(2, 135, 300);
  p.move(2, 200, 300);
  assert.notDeepEqual(p.part(), NONE);
  p.setGeometry(structuredClone(GEO));
  assert.deepEqual(p.part(), NONE);
  p.move(2, 300, 300);  // the old finger means nothing now
  p.up(1);
  assert.deepEqual(p.part(), NONE);
});

test('the view for drawing: what is held, and where each stick sits', () => {
  const p = fresh();
  let v = p.view();
  assert.equal(v.buttons, 0);
  assert.deepEqual(v.sticks.stick, { held: false, ox: 135, oy: 300, kx: 0, ky: 0 });
  p.down(1, 150, 310);
  p.move(1, 160, 300);
  p.down(2, 700, 300);
  p.down(3, 114, 118 + 30);
  v = p.view();
  assert.equal(v.buttons, PAD.A | PAD.DOWN);
  assert.deepEqual(v.sticks.stick, { held: true, ox: 150, oy: 310, kx: 10, ky: -10 });
  assert.equal(v.sticks.c.held, false);
});

test('no geometry yet: fingers take nothing', () => {
  const p = new TouchPad();
  assert.equal(p.down(1, 100, 100), null);
  assert.deepEqual(p.part(), NONE);
  assert.deepEqual(p.view().sticks.c, { held: false, ox: 0, oy: 0, kx: 0, ky: 0 });
});

// ---- joining the other inputs (pad-manager.ts) ----

const emptyKeys = new Set();
function standardPad() {
  return {
    index: 0, id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', mapping: 'standard', connected: true,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })), axes: [0, 0, 0, 0],
  };
}

test('manager: the on-screen controls play player 1, with the keyboard, and player 2 stays empty', () => {
  const m = new mgr.PadManager(() => [], store.defaultConfig());
  m.keys = emptyKeys;
  let ports = m.sample();
  assert.equal(ports[0].buttons, 0);
  m.touch = { buttons: PAD.A | PAD.L, stickX: -40, stickY: 100, cX: 0, cY: 7, trigL: 255, trigR: 0 };
  ports = m.sample();
  assert.deepEqual(ports[0], { connected: true, buttons: PAD.A | PAD.L, stickX: -40, stickY: 100, cX: 0, cY: 7, trigL: 255, trigR: 0 });
  assert.equal(ports[1].connected, false);
  m.keys = new Set(['KeyZ', 'KeyL']);  // B and main stick right on the keyboard, at the same time
  ports = m.sample();
  assert.equal(ports[0].buttons, PAD.A | PAD.B | PAD.L);
  assert.equal(ports[0].stickX, 60);
  m.touch = null;  // the controls went away (the full-screen view closed)
  ports = m.sample();
  assert.equal(ports[0].buttons, PAD.B);
  assert.equal(ports[0].stickX, 100);
});

test('manager: with a controller on player 1 the three merge; the keyboard moved to player 2 leaves touch on 1', () => {
  const pad = standardPad();
  const cfg = store.defaultConfig();
  const m = new mgr.PadManager(() => [pad], cfg);
  m.keys = emptyKeys;
  m.sample();
  pad.buttons[1] = { pressed: true, touched: true, value: 1 };  // B
  m.touch = { buttons: PAD.START, stickX: 0, stickY: 0, cX: 0, cY: 0, trigL: 0, trigR: 0 };
  let ports = m.sample();
  assert.equal(ports[0].buttons, PAD.B | PAD.START);
  m.config = { ...cfg, keyboardPort: 1 };
  m.keys = new Set(['KeyX']);
  ports = m.sample();
  assert.equal(ports[0].buttons, PAD.B | PAD.START);
  assert.equal(ports[1].buttons, PAD.A);
});

test('manager: online the on-screen controls are this page\'s player, and rebinding silences them', () => {
  const m = new mgr.PadManager(() => [], { ...store.defaultConfig(), keyboardPort: -1 });
  m.keys = emptyKeys;
  m.online = true;
  m.touch = { buttons: PAD.Y, stickX: 12, stickY: -34, cX: 0, cY: 0, trigL: 0, trigR: 0 };
  let ports = m.sample();
  assert.deepEqual(ports[0], { connected: true, buttons: PAD.Y, stickX: 12, stickY: -34, cX: 0, cY: 0, trigL: 0, trigR: 0 });
  assert.equal(ports[1].connected, false);
  m.capture = true;
  ports = m.sample();
  assert.equal(ports[0].buttons, 0);
  assert.equal(ports[0].stickX, 0);
});

// ---- the stored settings (controls-store.ts) ----

test('settings: the on-screen controls default to Auto, and are read field by field', () => {
  const d = store.defaultConfig();
  assert.deepEqual(d.touch, { mode: 'auto', opacity: 0.55 });
  // A configuration stored before the on-screen controls existed.
  const old = JSON.parse(JSON.stringify(d));
  delete old.touch;
  old.keyboardPort = 1;
  const c = store.parseConfig(JSON.stringify(old));
  assert.equal(c.keyboardPort, 1);
  assert.deepEqual(c.touch, d.touch);
  const set = (touch) => store.parseConfig(JSON.stringify({ ...d, touch })).touch;
  assert.deepEqual(set({ mode: 'off', opacity: 0.9 }), { mode: 'off', opacity: 0.9 });
  assert.deepEqual(set({ mode: 'on' }), { mode: 'on', opacity: 0.55 });
  assert.deepEqual(set({ mode: 'sometimes', opacity: 3 }), d.touch);
  assert.deepEqual(set({ mode: 'on', opacity: 0.01 }), { mode: 'on', opacity: 0.55 });
  assert.deepEqual(set('on'), d.touch);
  assert.deepEqual(set(null), d.touch);
  // Saved and read back through storage.
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  store.saveConfig(storage, { ...d, touch: { mode: 'on', opacity: 0.3 } });
  assert.deepEqual(store.loadConfig(storage).touch, { mode: 'on', opacity: 0.3 });
});
