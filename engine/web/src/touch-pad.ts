// The on-screen controller's logic (phones and tablets): which control each
// finger holds and the GameCube pad that makes. Pure functions over plain
// numbers, so tests/touch.test.mjs covers it without a browser; touch.ts draws
// the controls, measures where they are and feeds the fingers in.
//
// Determinism: like the keyboard and the gamepads, this only turns host input
// into a PadPart on the main thread. It reaches the guest solely through the
// engine's input queue at the frame poll (E0c-IN1); nothing here reads a clock.
//
// How the controls behave:
//   - buttons (A B X Y Z START L R): a finger that lands on or just beside a
//     button holds it until it lifts, wherever it drifts meanwhile (the game's
//     meters are held presses; a thumb that slides must not let go). L and R
//     are full presses, as on the keyboard;
//   - the sticks float: where the finger lands is the stick's centre, and the
//     stick leans by how far the finger has moved from there. A finger that
//     goes past the stick's travel drags the centre along, so reversing takes
//     effect at once. The shape is the gamepads' (dead zone, octagonal gate);
//   - the D-pad is read where the finger is now: eight directions around the
//     cross's centre, with the diagonals narrower than the four directions and
//     nothing in the middle, so a thumb can slide from one direction to the next.

import { PAD, defaultMapping, shapeStick, type GamepadMapping, type PadPart } from './gamepad.js';

export type TouchButton = 'A' | 'B' | 'X' | 'Y' | 'Z' | 'START' | 'L' | 'R';
export const TOUCH_BUTTONS: readonly TouchButton[] = ['A', 'B', 'X', 'Y', 'Z', 'START', 'L', 'R'];
export type TouchStick = 'stick' | 'c';
export const TOUCH_STICKS: readonly TouchStick[] = ['stick', 'c'];
export type TouchControl = TouchButton | TouchStick | 'dpad';

// A control's place, in the layer's own pixels: its centre and half its size.
// `round`: a circle of radius hw (hh is ignored), else a rectangle.
export interface Box {
  x: number;
  y: number;
  hw: number;
  hh: number;
  round: boolean;
}

export interface TouchGeometry {
  buttons: Partial<Record<TouchButton, Box>>;
  sticks: Partial<Record<TouchStick, Box>>;  // the drawn base: its radius is hw
  dpad: Box | null;
}

// How forgiving the controls are, in parts of each control's own size.
export const TOUCH_TUNING = {
  buttonReach: 0.35,   // a button is hit this far outside its edge (of its smaller half size), plus buttonSlop
  buttonSlop: 4,       // pixels
  dpadReach: 1.2,      // the D-pad takes a finger within this many radii of its centre
  dpadCentre: 0.22,    // nothing inside this part of the radius
  dpadDiagonal: 34,    // degrees of each diagonal's sector (the four directions get the rest: 56)
  stickZone: 1.6,      // a stick takes a finger within this many base radii of its resting place
  stickTravel: 0.75,   // full lean at this part of the base's radius from where the finger landed
  stickDeadzone: 0.12, // of the travel
} as const;

const BITS: Record<TouchButton, number> = {
  A: PAD.A, B: PAD.B, X: PAD.X, Y: PAD.Y, Z: PAD.Z, START: PAD.START, L: PAD.L, R: PAD.R,
};

// The sticks' shape: the gamepads' defaults (range, octagonal gate) with the touch dead zone.
const STICK_SHAPE: GamepadMapping = { ...defaultMapping(), deadzone: TOUCH_TUNING.stickDeadzone };

type Held =
  | { kind: 'button'; name: TouchButton }
  | { kind: 'dpad'; bits: number }
  | { kind: 'stick'; name: TouchStick; ox: number; oy: number; x: number; y: number; travel: number };

// How far a point is outside a box (0 or less: inside).
export function distanceTo(b: Box, x: number, y: number): number {
  if (b.round) return Math.hypot(x - b.x, y - b.y) - b.hw;
  const dx = Math.abs(x - b.x) - b.hw, dy = Math.abs(y - b.y) - b.hh;
  if (dx <= 0 && dy <= 0) return Math.max(dx, dy);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
}

// The D-pad's directions for a finger at (dx, dy) from its centre (screen
// coordinates: y grows downwards), as pad bits.
export function dpadBits(dx: number, dy: number, radius: number): number {
  if (!(radius > 0) || Math.hypot(dx, dy) < radius * TOUCH_TUNING.dpadCentre) return 0;
  const deg = (Math.atan2(-dy, dx) * 180) / Math.PI;  // 0 = right, 90 = up
  const a = (deg + 360) % 360;
  const half = TOUCH_TUNING.dpadDiagonal / 2;
  const near = (centre: number) => Math.abs(((a - centre + 540) % 360) - 180);
  if (near(45) < half) return PAD.UP | PAD.RIGHT;
  if (near(135) < half) return PAD.UP | PAD.LEFT;
  if (near(225) < half) return PAD.DOWN | PAD.LEFT;
  if (near(315) < half) return PAD.DOWN | PAD.RIGHT;
  if (near(0) <= 45) return PAD.RIGHT;
  if (near(90) <= 45) return PAD.UP;
  if (near(180) <= 45) return PAD.LEFT;
  return PAD.DOWN;
}

// What the drawing needs: the buttons and directions held, and where each stick is.
export interface StickView {
  held: boolean;
  ox: number;  // the centre while held (the layer's pixels), else the base's resting place
  oy: number;
  kx: number;  // the knob's offset from that centre, within the travel
  ky: number;
}
export interface TouchView {
  buttons: number;  // pad bits (buttons and D-pad directions)
  sticks: Record<TouchStick, StickView>;
}

export class TouchPad {
  private geo: TouchGeometry = { buttons: {}, sticks: {}, dpad: null };
  private readonly held = new Map<number, Held>();

  /** Where the controls are now. Fingers still down are let go: their places no longer mean anything. */
  setGeometry(g: TouchGeometry): void {
    this.geo = g;
    this.held.clear();
  }

  get geometry(): TouchGeometry {
    return this.geo;
  }

  /** A finger went down. Returns the control it took, or null (it touched nothing). */
  down(id: number, x: number, y: number): TouchControl | null {
    this.held.delete(id);
    // Buttons first: the nearest one the finger is on or just beside.
    let best: TouchButton | null = null, bestD = Infinity;
    for (const name of TOUCH_BUTTONS) {
      const b = this.geo.buttons[name];
      if (!b) continue;
      const d = distanceTo(b, x, y);
      const reach = TOUCH_TUNING.buttonReach * Math.min(b.hw, b.round ? b.hw : b.hh) + TOUCH_TUNING.buttonSlop;
      if (d <= reach && d < bestD) {
        best = name;
        bestD = d;
      }
    }
    if (best) {
      this.held.set(id, { kind: 'button', name: best });
      return best;
    }
    const pad = this.geo.dpad;
    if (pad && Math.hypot(x - pad.x, y - pad.y) <= pad.hw * TOUCH_TUNING.dpadReach && !this.owner('dpad')) {
      this.held.set(id, { kind: 'dpad', bits: dpadBits(x - pad.x, y - pad.y, pad.hw) });
      return 'dpad';
    }
    // The sticks: the nearest free one whose zone the finger is in. Its centre is where the finger landed.
    let stick: TouchStick | null = null, stickD = Infinity;
    for (const name of TOUCH_STICKS) {
      const b = this.geo.sticks[name];
      if (!b || this.owner(name)) continue;
      const d = Math.hypot(x - b.x, y - b.y);
      if (d <= b.hw * TOUCH_TUNING.stickZone && d < stickD) {
        stick = name;
        stickD = d;
      }
    }
    if (stick) {
      const b = this.geo.sticks[stick]!;
      this.held.set(id, { kind: 'stick', name: stick, ox: x, oy: y, x, y, travel: b.hw * TOUCH_TUNING.stickTravel });
      return stick;
    }
    return null;
  }

  /** A finger that is down moved. */
  move(id: number, x: number, y: number): void {
    const h = this.held.get(id);
    if (!h || h.kind === 'button') return;
    if (h.kind === 'dpad') {
      const pad = this.geo.dpad;
      if (pad) h.bits = dpadBits(x - pad.x, y - pad.y, pad.hw);
      return;
    }
    h.x = x;
    h.y = y;
    const d = Math.hypot(x - h.ox, y - h.oy);
    if (d > h.travel && d > 0) {  // past the travel: the centre follows
      const k = (d - h.travel) / d;
      h.ox += (x - h.ox) * k;
      h.oy += (y - h.oy) * k;
    }
  }

  /** A finger lifted (or the browser took it away). */
  up(id: number): void {
    this.held.delete(id);
  }

  /** Every finger gone: the page lost the screen (hidden, rotated, the controls taken away). */
  clear(): void {
    this.held.clear();
  }

  get touches(): number {
    return this.held.size;
  }

  private owner(control: TouchStick | 'dpad'): boolean {
    for (const h of this.held.values()) {
      if (control === 'dpad' ? h.kind === 'dpad' : h.kind === 'stick' && h.name === control) return true;
    }
    return false;
  }

  /** The pad these fingers make (PADStatus terms). */
  part(): PadPart {
    const out: PadPart = { buttons: 0, stickX: 0, stickY: 0, cX: 0, cY: 0, trigL: 0, trigR: 0 };
    for (const h of this.held.values()) {
      if (h.kind === 'button') out.buttons |= BITS[h.name];
      else if (h.kind === 'dpad') out.buttons |= h.bits;
      else {
        const [sx, sy] = shapeStick((h.x - h.ox) / h.travel, -(h.y - h.oy) / h.travel, STICK_SHAPE);
        if (h.name === 'stick') [out.stickX, out.stickY] = [sx, sy];
        else [out.cX, out.cY] = [sx, sy];
      }
    }
    if (out.buttons & PAD.L) out.trigL = 255;
    if (out.buttons & PAD.R) out.trigR = 255;
    return out;
  }

  /** For drawing. */
  view(): TouchView {
    const rest = (name: TouchStick): StickView => {
      const b = this.geo.sticks[name];
      return { held: false, ox: b?.x ?? 0, oy: b?.y ?? 0, kx: 0, ky: 0 };
    };
    const v: TouchView = { buttons: 0, sticks: { stick: rest('stick'), c: rest('c') } };
    for (const h of this.held.values()) {
      if (h.kind === 'button') v.buttons |= BITS[h.name];
      else if (h.kind === 'dpad') v.buttons |= h.bits;
      else v.sticks[h.name] = { held: true, ox: h.ox, oy: h.oy, kx: h.x - h.ox, ky: h.y - h.oy };
    }
    return v;
  }
}
