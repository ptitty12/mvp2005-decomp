// Browser check for the on-screen controller and the full-screen view (touch.ts,
// touch-pad.ts, touch.css): a phone and a tablet emulated in Chromium (viewport,
// touch screen, real multi-touch through the DevTools protocol), under the
// deployment's Content-Security-Policy. Every step asserts on what the page sent
// to the engine (window.mvp.pads) or shows.
//
//   node engine/web/tools/touch_check.mjs [--browser chromium|chrome|msedge] [--executable PATH]
//        [--out DIR] [--site DIR] [--headed] [--only NAME[,NAME]] [--shots]
//
// --executable (or MVP_CHROMIUM) runs a Chromium that is already on the machine
// instead of the one Playwright downloads.
//
// It needs no game data: the page is served without a disc and the engine never
// starts (the controller is tried in the full-screen view over the empty
// screen). --shots writes pictures of each layout to --out (the page's own
// controls over black; nothing of the game). Exit status 0 when every check
// passed. What it cannot show: Safari on a real iPhone (docs/engine/TOUCH.md).

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PADS, installFakePads } from './fake_pads.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = resolve(here, '..', '..', '..');
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes(name);

const browserName = opt('--browser', 'chromium');
const out = resolve(opt('--out', join(repo, 'build', 'engine', 'touch-check')));
const site = resolve(opt('--site', join(repo, 'build', 'engine', 'emscripten', 'web', 'site')));
const only = opt('--only', '').split(',').filter(Boolean);
const headed = flag('--headed');
const shots = flag('--shots');
const executablePath = opt('--executable', process.env.MVP_CHROMIUM || undefined);
mkdirSync(out, { recursive: true });

const PAD = { LEFT: 0x1, RIGHT: 0x2, DOWN: 0x4, UP: 0x8, Z: 0x10, R: 0x20, L: 0x40, A: 0x100, B: 0x200, X: 0x400, Y: 0x800, START: 0x1000 };
// The game pages' policy on the deployment (engine/server: SITE_CSP). Styles set as inline attributes
// would be refused there, so the check runs under it.
const SITE_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; " +
  "img-src 'self' data: blob:; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
                  'Version/26.0 Mobile/15E148 Safari/604.1';
const touchScreen = (width, height) => ({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: IPHONE_UA });
const SCREENS = {
  'phone sideways': touchScreen(844, 390),
  'phone sideways, the browser\'s bars showing': touchScreen(750, 340),
  'small phone sideways': touchScreen(667, 331),
  'phone upright': touchScreen(390, 664),
  'small phone upright': touchScreen(375, 548),
  'large phone upright': touchScreen(430, 780),
  'tablet sideways': touchScreen(1024, 768),
  'tablet upright': touchScreen(768, 1024),
};
const DESKTOP = { viewport: { width: 1280, height: 900 } };

// ---- the server (serve.mjs, no disc) ----
const server = spawn(process.execPath, [join(here, 'serve.mjs'), '--port', '0', '--root', site], { stdio: ['ignore', 'pipe', 'inherit'] });
const base = await new Promise((resolveUrl, reject) => {
  server.stdout.on('data', (d) => {
    const m = /serving (http:\/\/[^\s;]+)/.exec(String(d));
    if (m) resolveUrl(m[1].endsWith('/') ? m[1] : `${m[1]}/`);
  });
  server.on('exit', (code) => reject(new Error(`server exited ${code}`)));
});

const launchers = {
  chromium: () => chromium.launch({ headless: !headed, executablePath }),
  chrome: () => chromium.launch({ channel: 'chrome', headless: !headed }),
  msedge: () => chromium.launch({ channel: 'msedge', headless: !headed }),
};
const browser = await launchers[browserName]().catch((e) => {
  server.kill();
  console.error(String(e.message ?? e));
  process.exit(2);
});

// ---- helpers ----
const results = [];
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
function eq(actual, expected, message) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
const frames = (page, n = 3) => page.evaluate((count) => new Promise((resolveFrames) => {
  let k = 0;
  const step = () => (++k >= count ? resolveFrames() : requestAnimationFrame(step));
  requestAnimationFrame(step);
}), n);
const port = (page, p = 0) => page.evaluate((i) => window.mvp.pads?.[i] ?? null, p);
const touchState = (page) => page.evaluate(() => window.mvp.touch());
const text = (page, sel) => page.$eval(sel, (e) => e.textContent);

async function openPage(context, query = '', lobby = false) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    // A refused style or script would be reported here ("Refused to apply inline style ...").
    if (m.type() === 'error' && !/WebGPU|Failed to load resource|WebSocket/.test(m.text())) errors.push(m.text());
  });
  await page.addInitScript(installFakePads);
  await page.route('**/*', async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, headers: { ...r.headers(), 'content-security-policy': SITE_CSP } });
  });
  // No disc: the engine never starts. A lobby only where a check scripts one.
  if (lobby) {
    await page.route('**/config.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await page.routeWebSocket(/\/ws$/, (ws) => {
      ws.send(JSON.stringify({ t: 'welcome', v: 1, iceServers: [] }));
      ws.onMessage((raw) => {
        const m = JSON.parse(String(raw));
        if (m.t === 'join') ws.send(JSON.stringify({ t: 'room', room: m.room, player: 2, invite: `${base}?room=${m.room}`, delay: 3, peer: false }));
      });
    });
  } else {
    await page.route('**/config.json', (r) => r.fulfill({ status: 404, body: 'no' }));
  }
  await page.goto(`${base}${query}`);
  await page.waitForSelector('#controls .ctl-status', { state: 'attached' });
  await page.waitForFunction(() => typeof window.mvp?.touch === 'function');
  await frames(page, 2);
  page.__errors = errors;
  return page;
}

// Real touches (several at once) through the DevTools protocol. A press or a move lists every finger
// that is down; a lift lists the finger that left (the others stay down).
class Fingers {
  constructor(cdp) {
    this.cdp = cdp;
    this.points = new Map();
  }
  static async on(page) {
    return new Fingers(await page.context().newCDPSession(page));
  }
  list() {
    return [...this.points].map(([id, p]) => ({ id, x: p.x, y: p.y, radiusX: 8, radiusY: 8, force: 1 }));
  }
  async down(id, x, y) {
    this.points.set(id, { x, y });
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: this.list() });
  }
  async move(id, x, y) {
    this.points.set(id, { x, y });
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: this.list() });
  }
  async up(id) {
    const gone = this.list().filter((p) => p.id === id);
    this.points.delete(id);
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: gone });
  }
  async cancel() {
    this.points.clear();
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  }
}

// The full-screen view through the bar's button, tapped as a finger would.
async function enter(page) {
  await page.tap('#fullscreen');
  await frames(page, 3);
  const t = await touchState(page);
  assert(await page.evaluate(() => document.body.classList.contains('immersive')), 'the page is in its full-screen view');
  return t;
}

// Where everything is, and that it is a usable controller: on the screen, nothing on top of anything else.
async function layout(page, { below = null } = {}) {
  const m = await page.evaluate(() => {
    const box = (e) => {
      const r = e.getBoundingClientRect();
      return { name: e.dataset.control ?? e.id, x: r.left, y: r.top, w: r.width, h: r.height, round: getComputedStyle(e).borderRadius === '50%' };
    };
    return {
      w: innerWidth, h: innerHeight,
      canvas: box(document.getElementById('screen')),
      stage: box(document.getElementById('stage')),
      exit: box(document.getElementById('immersive-exit')),
      parts: [...document.querySelectorAll('#touch > .tc')].map(box),
      unit: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tu')) || null,
    };
  });
  const all = [...m.parts, m.exit];
  eq(m.parts.map((p) => p.name).sort(), ['A', 'B', 'L', 'R', 'START', 'X', 'Y', 'Z', 'c', 'dpad', 'stick'], 'every control is drawn');
  for (const p of all) {
    assert(p.w >= 24 && p.h >= 18, `${p.name} is too small to hit: ${p.w.toFixed(0)} x ${p.h.toFixed(0)}`);
    assert(p.x >= -0.5 && p.y >= -0.5 && p.x + p.w <= m.w + 0.5 && p.y + p.h <= m.h + 0.5,
           `${p.name} is off the screen: ${JSON.stringify(p)} in ${m.w} x ${m.h}`);
  }
  const apart = (a, b) => {
    if (a.round && b.round) {
      const d = Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2), a.y + a.h / 2 - (b.y + b.h / 2));
      return d - a.w / 2 - b.w / 2;
    }
    const dx = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)), dy = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h));
    return Math.max(dx, dy);
  };
  for (let i = 0; i < all.length; ++i) {
    for (let j = i + 1; j < all.length; ++j) {
      const gap = apart(all[i], all[j]);
      assert(gap >= 2, `${all[i].name} and ${all[j].name} overlap or touch (gap ${gap.toFixed(1)} px)`);
    }
  }
  // The picture: 4:3, as large as fits the screen.
  const c = m.canvas;
  assert(Math.abs(c.w / c.h - 4 / 3) < 0.01, `the picture is not 4:3: ${c.w} x ${c.h}`);
  const fit = Math.min(m.w, (m.h * 4) / 3);
  assert(Math.abs(c.w - fit) < 1.5, `the picture is ${c.w} wide, ${fit} fits`);
  assert(c.x >= -0.5 && c.y >= -0.5 && c.x + c.w <= m.w + 0.5 && c.y + c.h <= m.h + 0.5, 'the picture is on the screen');
  if (below === true) {
    // Upright: the picture at the top, every control under it.
    assert(c.y < 1, `the picture is at the top (y ${c.y})`);
    for (const p of all) assert(p.y >= c.y + c.h - 0.5, `${p.name} is over the picture (its top ${p.y.toFixed(0)}, the picture ends at ${(c.y + c.h).toFixed(0)})`);
  }
  return m;
}

const centre = (geo, name) => {
  const b = geo.buttons[name] ?? geo.sticks[name] ?? (name === 'dpad' ? geo.dpad : null);
  if (!b) throw new Error(`no control ${name} in the measured layout`);
  return b;
};

const checks = [];
const check = (name, fn, screen = 'phone sideways') => checks.push({ name, fn, screen });

// ---- the checks ----

check('a phone: the controls are wanted, show only in the full-screen view, and every button reaches player 1', async (context) => {
  const page = await openPage(context);
  let t = await touchState(page);
  eq([t.wanted, t.touchDevice, t.shown], [true, true, false], 'wanted on a touch screen, not shown over the page');
  eq(await text(page, '#pad-chip'), 'Touch controls', 'the bar says what plays');
  eq(await page.$eval('#pad-chip', (e) => e.dataset.state), 'ready', 'and that it is ready');
  assert(await page.$eval('#touch', (e) => e.hidden), 'the layer is hidden');
  eq((await port(page)).buttons, 0, 'nothing pressed');

  t = await enter(page);
  eq([t.shown, t.covering, t.measured], [true, true, true], 'shown and measured in the full-screen view');
  assert(await page.evaluate(() => document.body.classList.contains('touch-on')), 'the page knows the controls are up');
  await layout(page);
  if (shots) await page.screenshot({ path: join(out, 'phone-sideways.png') });

  const f = await Fingers.on(page);
  for (const name of ['A', 'B', 'X', 'Y', 'Z', 'START', 'L', 'R']) {
    const b = centre(t.geometry, name);
    await f.down(1, b.x, b.y);
    await frames(page, 2);
    const p = await port(page);
    eq(p.buttons, PAD[name], `${name} down`);
    eq([p.trigL, p.trigR], [name === 'L' ? 255 : 0, name === 'R' ? 255 : 0], `${name}: the triggers`);
    assert(await page.$eval(`#touch [data-control="${name}"]`, (e) => e.classList.contains('on')), `${name} lights up`);
    await f.up(1);
    await frames(page, 2);
    eq((await port(page)).buttons, 0, `${name} up`);
  }
  eq((await port(page, 1)).connected, false, 'player 2 is not plugged in');
  eq(page.__errors, [], 'no page errors (nothing refused by the Content-Security-Policy)');
  await page.close();
});

check('several fingers: the stick leans from where the thumb lands while A and R are held', async (context) => {
  const page = await openPage(context);
  const t = await enter(page);
  const f = await Fingers.on(page);
  const s = centre(t.geometry, 'stick'), a = centre(t.geometry, 'A'), r = centre(t.geometry, 'R');
  const travel = s.hw * 0.75;
  await f.down(1, s.x + 10, s.y - 6);  // off the drawn centre: the stick floats, so no lean yet
  await frames(page, 2);
  eq([(await port(page)).stickX, (await port(page)).stickY], [0, 0], 'landing does not lean');
  await f.move(1, s.x + 10 + travel, s.y - 6);
  await f.down(2, a.x, a.y);
  await f.down(3, r.x, r.y);
  await frames(page, 2);
  let p = await port(page);
  eq([p.buttons, p.stickX, p.stickY, p.trigR], [PAD.A | PAD.R, 100, 0, 255], 'stick right with A and R');
  // The knob is drawn where the thumb is (styles set through the CSSOM, which the policy allows).
  const knob = await page.$eval('#touch .tc-stick-stick .tc-knob', (e) => new DOMMatrix(getComputedStyle(e).transform).m41);
  assert(Math.abs(knob - travel) < 1, `the knob moved ${knob} px, the thumb ${travel}`);
  await f.move(1, s.x + 10, s.y - 6 - travel);
  await frames(page, 2);
  p = await port(page);
  eq([p.buttons, p.stickX, p.stickY], [PAD.A | PAD.R, 0, 100], 'stick up (the screen\'s y grows downwards)');
  await f.up(2);
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.R, 'A let go, R and the stick still held');
  await f.up(1);
  await f.up(3);
  await frames(page, 2);
  p = await port(page);
  eq([p.buttons, p.stickX, p.stickY, p.trigR], [0, 0, 0, 0], 'all let go');
  eq(page.__errors, [], 'no page errors');
  await page.close();
});

check('the C-stick flicks, the D-pad follows a sliding thumb, and a held button does not let go when the thumb drifts', async (context) => {
  const page = await openPage(context);
  const t = await enter(page);
  const f = await Fingers.on(page);
  const c = centre(t.geometry, 'c'), d = centre(t.geometry, 'dpad'), a = centre(t.geometry, 'A'), b = centre(t.geometry, 'B');
  await f.down(1, c.x, c.y);
  await f.move(1, c.x, c.y + c.hw);
  await frames(page, 2);
  let p = await port(page);
  eq([p.cX, p.cY, p.stickX, p.stickY], [0, -100, 0, 0], 'C-stick down, the main stick untouched');
  await f.up(1);
  await f.down(2, d.x, d.y - d.hw * 0.6);
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.UP, 'D-pad up');
  await f.move(2, d.x + d.hw * 0.6, d.y);
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.RIGHT, 'slid to right');
  await f.move(2, d.x + d.hw * 0.5, d.y + d.hw * 0.5);
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.RIGHT | PAD.DOWN, 'the diagonal');
  await f.up(2);
  await f.down(3, a.x, a.y);
  await f.move(3, b.x, b.y);
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.A, 'A stays held when the thumb slides onto B');
  await f.up(3);
  await frames(page, 2);
  eq((await port(page)).buttons, 0, 'let go');
  await page.close();
});

check('fingers the browser takes away (another app, a system gesture) are let go', async (context) => {
  const page = await openPage(context);
  const t = await enter(page);
  const f = await Fingers.on(page);
  const a = centre(t.geometry, 'A'), s = centre(t.geometry, 'stick');
  await f.down(1, a.x, a.y);
  await f.down(2, s.x, s.y);
  await f.move(2, s.x - 60, s.y);
  await frames(page, 2);
  eq([(await port(page)).buttons, (await port(page)).stickX], [PAD.A, -100], 'held');
  await f.cancel();
  await frames(page, 2);
  eq([(await port(page)).buttons, (await port(page)).stickX], [0, 0], 'cancelled touches are released');
  await f.down(1, a.x, a.y);
  await frames(page, 2);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await frames(page, 2);
  eq((await port(page)).buttons, 0, 'the page lost the screen: released');
  await page.close();
});

check('Menu brings the page back and the controls go; the button in the bar returns to the game', async (context) => {
  const page = await openPage(context);
  const t = await enter(page);
  const f = await Fingers.on(page);
  const a = centre(t.geometry, 'A');
  await f.down(1, a.x, a.y);
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.A, 'A held');
  await f.up(1);
  eq(await text(page, '#fullscreen'), 'Exit fullscreen', 'the bar\'s button says so');
  await page.tap('#immersive-exit');
  await frames(page, 3);
  assert(!(await page.evaluate(() => document.body.classList.contains('immersive'))), 'back on the page');
  assert(await page.$eval('#touch', (e) => e.hidden), 'the controls are gone');
  eq([(await touchState(page)).shown, (await port(page)).buttons], [false, 0], 'and press nothing');
  eq(await text(page, '#fullscreen'), 'Fullscreen', 'the bar\'s button is back');
  assert(await page.$eval('.col-menu', (e) => e.getBoundingClientRect().width > 100), 'the panels are there');
  await enter(page);
  eq((await touchState(page)).shown, true, 'shown again');
  await page.close();
});

for (const name of ['phone sideways, the browser\'s bars showing', 'small phone sideways', 'tablet sideways']) {
  check(`layout: ${name}`, async (context) => {
    const page = await openPage(context);
    const t = await enter(page);
    await layout(page);
    if (shots) await page.screenshot({ path: join(out, `${name.replace(/[^a-z]+/g, '-')}.png`) });
    // The measured places are where the controls are drawn.
    const a = centre(t.geometry, 'A');
    const drawn = await page.$eval('#touch .tc-a', (e) => {
      const r = e.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    assert(Math.abs(a.x - drawn[0]) < 0.6 && Math.abs(a.y - drawn[1]) < 0.6, 'A is measured where it is drawn');
    await page.close();
  }, name);
}

for (const name of ['phone upright', 'small phone upright', 'large phone upright', 'tablet upright']) {
  check(`layout: ${name}: the picture at the top, the controller under it`, async (context) => {
    const page = await openPage(context);
    const t = await enter(page);
    await layout(page, { below: true });
    if (shots) await page.screenshot({ path: join(out, `${name.replace(/[^a-z]+/g, '-')}.png`) });
    const f = await Fingers.on(page);
    const a = centre(t.geometry, 'A'), s = centre(t.geometry, 'stick');
    await f.down(1, a.x, a.y);
    await f.down(2, s.x, s.y);
    await f.move(2, s.x, s.y + s.hw);
    await frames(page, 2);
    const p = await port(page);
    eq([p.buttons, p.stickX, p.stickY], [PAD.A, 0, -100], 'A and the stick down');
    await page.close();
  }, name);
}

check('turning the phone: the controls move, are measured again, and still hit', async (context) => {
  const page = await openPage(context);
  let t = await enter(page);
  const sideways = centre(t.geometry, 'A');
  await page.setViewportSize({ width: 390, height: 664 });
  await frames(page, 4);
  t = await touchState(page);
  const upright = centre(t.geometry, 'A');
  assert(t.measured && (Math.abs(upright.x - sideways.x) > 50 || Math.abs(upright.y - sideways.y) > 50), 'A moved with the screen');
  await layout(page, { below: true });
  const f = await Fingers.on(page);
  await f.down(1, upright.x, upright.y);
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.A, 'A where it is now');
  await f.up(1);
  await page.setViewportSize({ width: 844, height: 390 });
  await frames(page, 4);
  await layout(page);
  eq((await port(page)).buttons, 0, 'nothing held after turning back');
  await page.close();
});

check('the Controls panel: Off, On and how solid; the choice is kept in this browser', async (context) => {
  const page = await openPage(context);
  await page.$eval('#controls-details', (d) => { d.open = true; });
  await frames(page, 2);
  eq(await page.$eval('#ctl-touch', (e) => e.value), 'auto', 'Auto by default');
  assert((await text(page, '#ctl-status')).includes('on-screen controls play player 1'), 'the status says the on-screen controls play');
  await page.selectOption('#ctl-touch', 'off');
  await frames(page, 3);
  eq((await touchState(page)).wanted, false, 'Off: not wanted');
  eq(await text(page, '#pad-chip'), 'No controller (keyboard)', 'the bar follows');
  await page.selectOption('#ctl-touch', 'on');
  await page.$eval('#ctl-touch-opacity', (e) => {
    e.value = '0.9';
    e.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await frames(page, 3);
  eq((await page.evaluate(() => window.mvp.controls().touch)), { mode: 'on', opacity: 0.9 }, 'the setting');
  await page.$eval('#controls-details', (d) => { d.open = false; });
  await enter(page);
  eq(await page.$eval('#touch', (e) => getComputedStyle(e).getPropertyValue('--tc-opacity').trim()), '0.9', 'drawn that solid');
  eq(await page.$eval('#touch .tc-a', (e) => getComputedStyle(e).opacity), '0.9', 'the buttons too');
  await page.reload();
  await page.waitForFunction(() => typeof window.mvp?.controls === 'function');
  await frames(page, 2);
  eq((await page.evaluate(() => window.mvp.controls().touch)), { mode: 'on', opacity: 0.9 }, 'kept across a reload');
  eq(page.__errors, [], 'no page errors');
  await page.close();
});

check('a controller clipped onto the phone takes over once it is used, and the controls come back when it goes', async (context) => {
  const page = await openPage(context);
  await enter(page);
  eq((await touchState(page)).shown, true, 'the on-screen controls at first');
  await page.evaluate((spec) => window.__pads.connect(0, spec), PADS.xbox);
  await page.evaluate(() => window.__pads.set(0, { 0: 1 }));  // its A
  await frames(page, 4);
  let t = await touchState(page);
  eq([t.wanted, t.shown], [false, false], 'the controller plays: the on-screen controls step aside');
  eq((await port(page)).buttons, PAD.A, 'its A reaches the game');
  assert(await page.evaluate(() => document.body.classList.contains('immersive')), 'still the full-screen view');
  assert(await page.$eval('#immersive-exit', (e) => e.getBoundingClientRect().width > 20), 'with its way back to the page');
  assert(!(await page.evaluate(() => document.body.classList.contains('touch-on'))), 'the picture is laid out without the controller');
  await page.evaluate(() => window.__pads.disconnect(0));
  await frames(page, 4);
  t = await touchState(page);
  eq([t.wanted, t.shown, (await port(page)).buttons], [true, true, 0], 'unplugged: the on-screen controls are back');
  await page.close();
});

check('online: the lobby says the touch screen is ready, and it plays this page\'s player', async (context) => {
  const page = await openPage(context, '', true);
  await page.waitForSelector('#online-pad', { state: 'attached' });
  await frames(page, 3);
  eq(await page.$eval('#online-pad', (e) => e.dataset.state), 'ready', 'ready without waking anything up');
  assert((await text(page, '#online-pad')).includes('the touch screen is ready'), `the lobby line: ${await text(page, '#online-pad')}`);
  await page.goto(`${base}?room=abc`);
  await page.waitForSelector('#online-pad', { state: 'attached' });
  await page.waitForFunction(() => window.mvp.net?.player === 2);
  await frames(page, 3);
  assert((await text(page, '#online-pad')).includes('plays as player 2'), 'the lobby line names the player');
  const t = await enter(page);
  const f = await Fingers.on(page);
  const y = centre(t.geometry, 'Y');
  await f.down(1, y.x, y.y);
  await frames(page, 3);
  eq([(await port(page)).buttons, (await port(page, 1)).connected], [PAD.Y, false], 'port 0 of the page plays, port 1 is empty');
  await page.close();
});

check('a computer: no on-screen controls, the browser\'s own fullscreen as before', async (context) => {
  const page = await openPage(context);
  const t = await touchState(page);
  eq([t.wanted, t.touchDevice, t.shown], [false, false, false], 'not wanted with a mouse');
  eq(await text(page, '#pad-chip'), 'No controller (keyboard)', 'the bar as before');
  await page.click('#fullscreen');
  await page.waitForFunction(() => document.fullscreenElement?.id === 'stage');
  await frames(page, 3);
  assert(!(await page.evaluate(() => document.body.classList.contains('immersive'))), 'the browser\'s fullscreen, not the page\'s own');
  eq((await touchState(page)).shown, false, 'and no controller over it');
  assert(await page.$eval('#immersive-exit', (e) => getComputedStyle(e).display === 'none'), 'nor the Menu tab');
  await page.keyboard.down('Enter');
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.START, 'the keyboard plays');
  await page.keyboard.up('Enter');
  await page.evaluate(() => document.exitFullscreen());
  await page.close();
}, 'desktop');

check('a computer with touch=1: the controls in the browser\'s fullscreen, pressed with the mouse', async (context) => {
  const page = await openPage(context, '?touch=1');
  await page.click('#fullscreen');
  await frames(page, 4);
  assert(await page.evaluate(() => document.body.classList.contains('immersive')), 'asked for, the page\'s own full-screen view');
  const t = await touchState(page);
  eq([t.wanted, t.shown], [true, true], 'forced on');
  const a = centre(t.geometry, 'A'), s = centre(t.geometry, 'stick');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await frames(page, 2);
  eq((await port(page)).buttons, PAD.A, 'A with the mouse');
  await page.mouse.up();
  await page.mouse.move(s.x, s.y);
  await page.mouse.down();
  await page.mouse.move(s.x - s.hw, s.y, { steps: 3 });
  await frames(page, 2);
  eq([(await port(page)).buttons, (await port(page)).stickX], [0, -100], 'the stick dragged left');
  await page.mouse.up();
  await frames(page, 2);
  eq((await port(page)).stickX, 0, 'let go');
  await page.keyboard.press('Escape');
  await frames(page, 2);
  assert(!(await page.evaluate(() => document.body.classList.contains('immersive'))), 'Escape leaves it');
  await page.close();
}, 'desktop');

check('a browser without fullscreen for pages (an iPhone\'s): the button gives the page\'s own full-screen view', async (context) => {
  await context.addInitScript(() => {
    delete Element.prototype.requestFullscreen;
    delete Element.prototype.webkitRequestFullscreen;
  });
  const page = await openPage(context, '?touch=0');
  await page.click('#fullscreen');
  await frames(page, 3);
  assert(await page.evaluate(() => document.body.classList.contains('immersive')), 'the page\'s own view');
  const m = await page.evaluate(() => {
    const c = document.getElementById('screen').getBoundingClientRect();
    return { w: innerWidth, h: innerHeight, cw: c.width, ch: c.height, cx: c.left, cy: c.top };
  });
  const fit = Math.min(m.w, (m.h * 4) / 3);
  assert(Math.abs(m.cw - fit) < 1.5 && Math.abs(m.cw / m.ch - 4 / 3) < 0.01, `the picture fills the window: ${JSON.stringify(m)}`);
  assert(Math.abs(m.cx - (m.w - m.cw) / 2) < 1 && Math.abs(m.cy - (m.h - m.ch) / 2) < 1, 'centred');
  eq((await touchState(page)).shown, false, 'touch=0: no controller');
  // Nothing of the page shows through or takes a click.
  const top = await page.evaluate(() => document.elementFromPoint(20, innerHeight - 20)?.tagName);
  eq(top, 'BODY', 'the page under it is covered');
  await page.click('#immersive-exit');
  await frames(page, 2);
  assert(!(await page.evaluate(() => document.body.classList.contains('immersive'))), 'Menu leaves it');
  await page.close();
}, 'desktop');

// ---- run ----
let failed = 0;
for (const { name, fn, screen } of checks) {
  if (only.length && !only.some((o) => name.includes(o))) continue;
  const t0 = Date.now();
  // Each check gets a clean browser profile: no stored settings from the one before.
  const context = await browser.newContext(screen === 'desktop' ? DESKTOP : SCREENS[screen]);
  try {
    await fn(context);
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`ok     ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    failed++;
    results.push({ name, ok: false, ms: Date.now() - t0, error: String(e.message ?? e) });
    console.log(`FAILED ${name}: ${flag('--verbose') ? String(e.stack ?? e) : String(e.message ?? e).split(String.fromCharCode(10))[0]}`);
    const page = context.pages()[0];
    if (page) await page.screenshot({ path: join(out, `fail-${results.length}.png`) }).catch(() => {});
  }
  await context.close();
}
await browser.close();
server.kill();
writeFileSync(join(out, `summary-${browserName}.json`), JSON.stringify({ browser: browserName, results }, null, 2));
console.log(`${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
