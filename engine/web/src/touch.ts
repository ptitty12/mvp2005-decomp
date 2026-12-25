// The on-screen controller (phones and tablets): a GameCube pad drawn over the
// game while it covers the screen. This file is the browser's side: it builds
// the controls (styled and placed by static/touch.css), measures where they
// are, feeds the fingers to touch-pad.ts and hands the resulting pad to the pad
// manager, where it joins the keyboard and the gamepads on player 1's port
// (online: this page's player). Nothing here talks to the engine.
//
// When they show: the setting (Controls panel: Auto / On / Off) says whether
// they are wanted, and the page says whether the game covers the screen
// (main.ts: the full-screen view). Auto means a touch device (the main pointer
// is a finger, or the screen was the last thing pressed) on which no controller
// plays this page's game: a pad that clips onto the phone takes over as soon as
// it is used, and the controls come back when it goes.
//
// iOS Safari: the layer takes every finger itself (touch-action: none, and the
// touchstart's default prevented), so nothing scrolls, zooms, selects text or
// swipes back while playing. Styles are set through the CSSOM only (the
// deployment's Content-Security-Policy allows no inline style attributes).

import { PAD } from './gamepad.js';
import { TOUCH_STICKS, TouchPad, type Box, type TouchButton, type TouchGeometry, type TouchStick } from './touch-pad.js';
import type { HostInput } from './input.js';

export interface TouchOptions {
  /** touch=1 / touch=0 in the address (development, the browser check): on or off whatever the setting says. */
  force?: boolean | null;
}

// The buttons, in the order they are drawn. `round`: hit as a circle.
const BUTTONS: { name: TouchButton; cls: string; label: string; round: boolean; bit: number }[] = [
  { name: 'L', cls: 'tc-l', label: 'L', round: false, bit: PAD.L },
  { name: 'R', cls: 'tc-r', label: 'R', round: false, bit: PAD.R },
  { name: 'Z', cls: 'tc-z', label: 'Z', round: false, bit: PAD.Z },
  { name: 'START', cls: 'tc-start', label: 'Start', round: false, bit: PAD.START },
  { name: 'A', cls: 'tc-a', label: 'A', round: true, bit: PAD.A },
  { name: 'B', cls: 'tc-b', label: 'B', round: true, bit: PAD.B },
  { name: 'X', cls: 'tc-x', label: 'X', round: true, bit: PAD.X },
  { name: 'Y', cls: 'tc-y', label: 'Y', round: true, bit: PAD.Y },
];
const ARMS: [string, number][] = [['up', PAD.UP], ['down', PAD.DOWN], ['left', PAD.LEFT], ['right', PAD.RIGHT]];

function div(cls: string, text = ''): HTMLDivElement {
  const e = document.createElement('div');
  e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export class TouchControls {
  readonly pad = new TouchPad();
  readonly layer: HTMLDivElement;
  private readonly buttons = new Map<TouchButton, { el: HTMLElement; bit: number; round: boolean }>();
  private readonly arms: { el: HTMLElement; bit: number }[] = [];
  private readonly sticks = new Map<TouchStick, { base: HTMLElement; knob: HTMLElement }>();
  private readonly dpad: HTMLElement;
  private readonly coarse: MediaQueryList | null;
  private covering = false;
  private shown = false;
  private dirty = true;        // the controls must be measured before the next finger
  private origin = { x: 0, y: 0 };
  private lastPointer = '';    // the kind of pointer last pressed anywhere on the page
  private drawn = '';
  private opacity = -1;

  /** The controls came or went (the page lays the picture out differently under them). */
  onShown: (shown: boolean) => void = () => {};

  constructor(stage: HTMLElement, private readonly input: HostInput, private readonly opts: TouchOptions = {}) {
    this.layer = div('touch');
    this.layer.id = 'touch';
    this.layer.hidden = true;
    this.layer.setAttribute('aria-hidden', 'true');  // a pointing surface: the game's keys stay the accessible way
    for (const b of BUTTONS) {
      const e = div(`tc tc-btn ${b.cls}`, b.label);
      e.dataset.control = b.name;
      this.buttons.set(b.name, { el: e, bit: b.bit, round: b.round });
      this.layer.append(e);
    }
    this.dpad = div('tc tc-dpad');
    this.dpad.dataset.control = 'dpad';
    for (const [dir, bit] of ARMS) {
      const arm = div(`tc-arm tc-${dir}`);
      this.arms.push({ el: arm, bit });
      this.dpad.append(arm);
    }
    this.layer.append(this.dpad);
    for (const name of TOUCH_STICKS) {
      const base = div(`tc tc-stick tc-stick-${name}`);
      base.dataset.control = name;
      const knob = div('tc-knob', name === 'c' ? 'C' : '');
      base.append(knob);
      this.sticks.set(name, { base, knob });
      this.layer.append(base);
    }
    stage.append(this.layer);

    this.coarse = typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
    window.addEventListener('pointerdown', (e) => { this.lastPointer = e.pointerType; }, { capture: true, passive: true });

    const l = this.layer;
    l.addEventListener('pointerdown', (e) => this.down(e));
    l.addEventListener('pointermove', (e) => this.move(e));
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      l.addEventListener(type, (e) => this.up(e));
    // Safari: no scrolling, zooming or swiping back from a finger that starts on the controls.
    l.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    l.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    l.addEventListener('contextmenu', (e) => e.preventDefault());

    const release = () => this.release();
    window.addEventListener('blur', release);
    window.addEventListener('pagehide', release);
    document.addEventListener('visibilitychange', release);
    const moved = () => { this.dirty = true; };
    window.addEventListener('resize', moved);
    window.addEventListener('orientationchange', moved);
    if (typeof ResizeObserver === 'function') new ResizeObserver(moved).observe(this.layer);
  }

  /** Whether the on-screen controls are wanted now: the setting, the device, a controller in use. */
  wanted(): boolean {
    if (this.opts.force !== undefined && this.opts.force !== null) return this.opts.force;
    const mode = this.input.config.touch.mode;
    if (mode !== 'auto') return mode === 'on';
    if (!this.touchDevice()) return false;
    return !this.input.manager.localDevice()?.active;
  }

  /** A phone or a tablet: the main pointer is a finger, or the screen was the last thing pressed. */
  touchDevice(): boolean {
    return (!!this.coarse?.matches && navigator.maxTouchPoints > 0) || this.lastPointer === 'touch';
  }

  get visible(): boolean {
    return this.shown;
  }

  /** The page says whether the game covers the screen (the controls show only then). */
  setCovering(on: boolean): void {
    this.covering = on;
    this.sync();
  }

  /** Once per animation frame: follow the setting and the controllers, measure after a change of layout. */
  frame(): void {
    this.sync();
    if (!this.shown) return;
    const o = this.input.config.touch.opacity;
    if (o !== this.opacity) {
      this.opacity = o;
      this.layer.style.setProperty('--tc-opacity', String(o));
    }
    if (this.dirty && this.pad.touches === 0) this.measure();
  }

  private sync(): void {
    const show = this.covering && this.wanted();
    if (show === this.shown) return;
    this.shown = show;
    this.layer.hidden = !show;
    this.dirty = true;
    this.pad.clear();
    this.input.manager.touch = show ? this.pad.part() : null;
    this.draw();
    this.onShown(show);
    this.input.poll();
  }

  // Where the controls are, in the layer's own pixels (after the sticks went back to their resting places).
  private measure(): void {
    this.pad.clear();
    this.draw();
    const base = this.layer.getBoundingClientRect();
    this.origin = { x: base.left, y: base.top };
    const box = (e: HTMLElement, round: boolean): Box | null => {
      const r = e.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: r.left - base.left + r.width / 2, y: r.top - base.top + r.height / 2, hw: r.width / 2, hh: r.height / 2, round };
    };
    const g: TouchGeometry = { buttons: {}, sticks: {}, dpad: box(this.dpad, true) };
    for (const [name, b] of this.buttons) {
      const at = box(b.el, b.round);
      if (at) g.buttons[name] = at;
    }
    for (const [name, s] of this.sticks) {
      const at = box(s.base, true);
      if (at) g.sticks[name] = at;
    }
    this.pad.setGeometry(g);
    this.dirty = false;
    this.changed();
  }

  private down(e: PointerEvent): void {
    if (!this.shown) return;
    e.preventDefault();
    if (this.dirty) this.measure();
    const took = this.pad.down(e.pointerId, e.clientX - this.origin.x, e.clientY - this.origin.y);
    if (took) {
      try {
        this.layer.setPointerCapture(e.pointerId);  // a mouse (development); a finger stays with its target anyway
      } catch {
        // the pointer is already gone
      }
    }
    this.changed();
  }

  private move(e: PointerEvent): void {
    if (!this.shown || this.pad.touches === 0) return;
    this.pad.move(e.pointerId, e.clientX - this.origin.x, e.clientY - this.origin.y);
    this.changed();
  }

  private up(e: PointerEvent): void {
    if (this.pad.touches === 0) return;
    this.pad.up(e.pointerId);
    this.changed();
  }

  // The page lost the screen (another app, the tab hidden): no finger is down any more.
  private release(): void {
    if (this.pad.touches === 0) return;
    this.pad.clear();
    this.changed();
  }

  private changed(): void {
    if (this.shown) this.input.manager.touch = this.pad.part();
    this.draw();
    this.input.poll();
  }

  private draw(): void {
    const v = this.pad.view();
    const sig = JSON.stringify(v);
    if (sig === this.drawn) return;
    this.drawn = sig;
    for (const b of this.buttons.values()) b.el.classList.toggle('on', (v.buttons & b.bit) !== 0);
    for (const a of this.arms) a.el.classList.toggle('on', (v.buttons & a.bit) !== 0);
    const geo = this.pad.geometry;
    for (const [name, s] of this.sticks) {
      const sv = v.sticks[name], home = geo.sticks[name];
      s.base.classList.toggle('on', sv.held);
      // Held, the base sits where the finger landed; the knob leans from there.
      s.base.style.transform = sv.held && home ? `translate(${(sv.ox - home.x).toFixed(1)}px, ${(sv.oy - home.y).toFixed(1)}px)` : '';
      s.knob.style.transform = sv.held ? `translate(${sv.kx.toFixed(1)}px, ${sv.ky.toFixed(1)}px)` : '';
    }
  }

  /** For the browser check (window.mvp.touch). */
  snapshot(): Record<string, unknown> {
    return {
      wanted: this.wanted(), touchDevice: this.touchDevice(), covering: this.covering, shown: this.shown,
      touches: this.pad.touches, part: this.pad.part(), geometry: this.pad.geometry, measured: !this.dirty,
    };
  }
}
