# Playing on a phone: the on-screen controller

The owner asked (2026-12-25) for the deployed site to be playable on an iPhone
with touch controls. This is the page's answer: a GameCube controller drawn over
the game on touch screens, and a full-screen view that works where the browser
has none for pages (an iPhone's Safari).

**Status: built and tested in an emulated phone (Chromium), not yet on a real
iPhone.** Section 6 says what that leaves open.

## 1. What a player sees

1. Open the site (the player link, once) in Safari on the phone and tap **Play**
   (or pick a disc image, or join an online game). Nothing is installed.
2. When the game starts it fills the screen, with the controller over it:

   | Held sideways | Held upright |
   |---|---|
   | the picture in the middle, the controls over its edges and the black bars beside it | the picture at the top, the whole controller under it |

   Left thumb: the main stick, with the D-pad above it (sideways) or under it
   (upright). Right thumb: A (large), B, X and Y around it, Z above them, the
   C-stick toward the middle. L and R are above everything else: sideways in the
   screen's top corners, upright just under the picture. Start is the small
   pill in the middle, at the same height.
3. **Menu**, the tab next to Start, brings the page back: the lobby, roster
   packs, Controls, statistics. A tap on the game, or the Fullscreen button,
   returns to the game.
4. The first tap also turns the sound on. The screen stays awake while the game
   runs and during the one-time download of the game data.

Under **Controls**, "On-screen controls" is Auto, On or Off, with a slider for
how solid they are drawn. Auto shows them on a touch screen as long as no
controller plays: a controller that clips onto the phone takes over as soon as
one of its buttons is pressed, and the on-screen controls come back when it is
disconnected.

Online, the on-screen controller counts as a controller: the lobby says "the
touch screen is ready", and it plays whichever player this page is.

## 2. How the controls behave

`engine/web/src/touch-pad.ts` (logic only, no browser needed) decides which
control each finger holds:

- **Buttons** (A B X Y Z Start L R): a finger that lands on a button, or just
  beside it, holds it until it lifts, wherever it drifts meanwhile. The game's
  pitching and swing meters are held presses, so a sliding thumb must not let
  go. With two buttons in reach the nearer wins. L and R are full presses
  (trigger value 255), as on the keyboard.
- **Sticks float.** Where the thumb lands is the stick's centre, and the stick
  leans by how far the thumb has moved from there. Full lean is 0.75 of the
  drawn base's radius. A thumb that goes further drags the centre along, so
  reversing takes effect at once. The values go through the gamepads' own
  `shapeStick` (dead zone 12 %, range ±100, the octagonal gate), so a stick on
  glass gives the game the same numbers as a real one.
- **The D-pad** is read where the thumb is now: eight directions around the
  cross's centre, the diagonals 34° wide, nothing in the middle. A thumb can
  slide from one direction to the next.
- Every finger is its own pointer, so stick + A + R at once works. A finger the
  system takes away (a call, the app switcher, a notification) is let go, and
  so is everything when the page loses the screen.

The tolerances are in `TOUCH_TUNING`, in parts of each control's own size.

## 3. How it reaches the game

`engine/web/src/touch.ts` builds the layer inside `#stage`, measures the drawn
controls, and gives `PadManager.touch` a `PadPart`. The pad manager merges it
into player 1's port (online: this page's player) with the keyboard and any
gamepad, exactly as those two are merged already.

**Determinism is untouched.** The on-screen controller is one more host input
source on the main thread. It reaches the guest only as the `pad` message the
page already sends, applied at the guest's next frame poll through the input
queue. Nothing in `touch-pad.ts` reads a clock, and nothing here talks to the
engine. `inputLog=1` records touch input like any other.

No engine API, mod contract or netplay message changed. The stored settings
(`localStorage["mvp.controls.v2"]`) gained one field, `touch: { mode, opacity }`;
older stored settings read as Auto and 55 %.

## 4. The full-screen view

An iPhone's Safari has no Fullscreen API for pages, and the real one cannot be
entered without a tap. So the page has its own (`body.immersive`,
`engine/web/static/touch.css`): `#stage` becomes a fixed 4:3 box as large as
fits, over a black backdrop, and the rest of the page stays underneath.

- On a touch device it is entered when the game shows its first frame, and left
  with **Menu**, with Escape, or by an error (so the message is readable).
- The Fullscreen button and **F** use it when the on-screen controls are wanted
  or the browser has no fullscreen for pages. A desktop browser keeps the real
  fullscreen as before.
- Sizes are in one unit, `--tu`, clamped so a small phone and a tablet both get
  thumb-sized controls. Positions hang off the screen's corners with
  `env(safe-area-inset-*)`, so the notch and the home bar are avoided.
  Upright, `--tu` is also limited by the room under the picture.

On iOS the layer takes every finger itself (`touch-action: none`, and the
`touchstart` default prevented), so nothing scrolls, zooms, selects text or
swipes back while playing. Styles are set through the CSSOM only: the
deployment's Content-Security-Policy (`style-src 'self'`) refuses inline style
attributes.

Other things done for phones:

- `navigator.audioSession.type = 'playback'` where it exists, so the iPhone's
  ring/silent switch does not mute the game.
- A gesture resumes an audio context that Safari left `interrupted` (a call).
- The Screen Wake Lock, while the game runs or the game data downloads.
- The no-WebGPU message on an iPhone or iPad says to update to iOS 26.
- `viewport-fit=cover`, so the page may draw to the screen's edges.

## 5. Tests

Both need no game data.

- **Unit tests:** `engine/web/tests/touch.test.mjs` (in `test_web_shell`): the
  pad logic, the merge in the pad manager (alone, with a controller, online),
  and the stored settings.
- **Browser check:** `node engine/web/tools/touch_check.mjs` (`--executable PATH`
  runs a Chromium already on the machine; `--shots` writes pictures of each
  layout: the page's own controls over black, nothing of the game). It emulates
  phones and tablets in Chromium with real multi-touch through the DevTools
  protocol, under the deployment's Content-Security-Policy, and asserts on what
  the page sent to the engine. 19 checks: every button; stick + A + R together;
  the C-stick and a sliding D-pad; cancelled touches; Menu and back; the layout
  on eight screens (every control on screen, none overlapping, upright none
  over the picture); turning the phone; the Controls panel's settings; a
  controller taking over; the online lobby; and that a desktop is unchanged.

Result on 2026-12-25 (Linux, Playwright's Chromium build 1243): unit tests 124 of 125 (the one
failure is `packs.test.mjs`, which needs the Emscripten-built `mvp-packs.js`
that this machine did not build; the same before the change), browser check 19
of 19.

## 6. Not tested: a real iPhone

The session that built this had no iPhone, no Safari (WebKit) and no disc. The
controls and the view were tested; **whether the game itself starts and runs
well in Safari on an iPhone has never been tried.** What is known:

| Question | What we know |
|---|---|
| WebGPU | Needs iOS 26 or newer (Safari 26). Older iPhones get the page's message. |
| The engine starting | The deployed page runs the threaded engine with shared memory. If Safari refuses it, the page falls back to the single-threaded engine by itself (slower). Untried on iOS. |
| Memory | The translated game is a 112 MB WebAssembly module, plus the game's own memory and the renderer's textures. Safari on a phone allows a page less memory than a desktop does. Untried. |
| Speed | A recent iPhone is likely fast enough; nothing is measured. Picture 1x is the light setting. |
| The game data | The one-time 1.4 GB download goes into the browser's storage. Safari may delete a site's storage after weeks without a visit; the page then downloads again. Private Browsing cannot keep it. |
| Add to Home Screen | Not tested and not needed. A Home Screen page has its own storage, so it would download the game data again. |
| Android | Chrome on Android has WebGPU; the same controls appear. Untried on a real device too. |

If it fails on the phone, the page shows an error with a stage name, and the
**Engine details** panel (tap Menu, then Engine details) has the log. That text is what an agent
needs to fix it.

Possible later work, none of it started: rumble through the phone's vibration
(Safari has no Vibration API), moving or resizing single controls, analog L/R.
