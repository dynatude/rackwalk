# Design Document

## Overview

Today the only way to rotate the camera in the Hall_View is Pointer_Look_Mode: hold the right mouse button (`LOOK_BUTTON = 2`) and move the pointer. Laptop touchpads and keyboard-only Users cannot do this, so they cannot turn. This feature adds two ways to turn and documents all three, with no new Rackwalk_Settings and no backend change.

The change touches four client modules and the page markup, all under `packages/client`:

- **Navigation_Controller** (`src/navigation/navigation-controller.ts`) gains the constant `TURN_KEY_RADIANS_PER_SECOND` (π/2), a pure `turnStep` among its pure steps, a held-turn set driven by `pressTurn`/`releaseTurn`, and a `turnBy(radians)` entry point that turns the heading outside Pointer_Look_Mode.
- **Key_Map** (`src/input/key-map.ts`) gains the commands `turnLeft` and `turnRight`, bound to the physical codes `KeyQ`/`ArrowLeft` and `KeyE`/`ArrowRight`, a `turnOf` release matcher, the `Turn left`/`Turn right` and renamed `Step left`/`Step right` help labels, and a Pointer_Entry group in the Keyboard_Help list.
- **Input_Controller** (`src/input/input-controller.ts`) dispatches Turn_Key presses and releases to the Navigation_Controller, adds a `wheel` handler that turns on a Sideways_Scroll through a pure `scrollPixels` conversion, and runs the hover pick after a turn.
- **Keyboard_Help** (`src/overlays/KeyboardHelp.tsx`) renders the new key entries and a separate Pointer_Entry group whose gestures are plain text, not keys.
- **Page markup** (`packages/client/index.html`) sets `overscroll-behavior: none` on the canvas and the page root so a sideways swipe does not navigate the browser.

The guiding idea matches the existing design (hall-view design choice 3): the turn math is pure functions (`turnStep`, `scrollPixels`, the existing `wrapAngle` and `lookStep`), and the controllers are the impure shell. This keeps the behavior property-testable with fast-check and keeps `src/` free of `vitest`/`fast-check` imports, as `rackwalk-tech.md` requires.

### Research notes

- **`WheelEvent.deltaMode`** reports the unit of `deltaX`/`deltaY`: `DOM_DELTA_PIXEL` (0), `DOM_DELTA_LINE` (1), `DOM_DELTA_PAGE` (2). Code must read `deltaMode` and must not assume pixels ([MDN, WheelEvent.deltaMode](https://developer.mozilla.org/en-US/docs/Web/API/WheelEvent/deltaMode)). Requirement 5, criterion 2 fixes the conversion: pixel as-is, line × 16, page × canvas width. Content was rephrased for compliance with licensing restrictions.
- **Passive wheel listeners.** Chrome treats `wheel` listeners on the document/root as passive by default, so `preventDefault()` is ignored unless the listener is registered with `{ passive: false }` ([web.dev / Chrome, scrolling intervention](https://developer.chrome.com/blog/scrolling-intervention-2)). The design registers the canvas `wheel` listener with `{ passive: false }` (Requirement 5, criterion 8). Content was rephrased for compliance with licensing restrictions.
- **`overscroll-behavior: none`** stops a scroll from continuing past a scroll container and stops the overscroll "bounce"; it acts on scroll containers ([MDN, overscroll-behavior](https://developer.mozilla.org/en-US/docs/Web/CSS/overscroll-behavior)). A `<canvas>` is not a scroll container, so the page root (`html`, `body`) also needs the property to stop a two-finger swipe from triggering browser Back/Forward on macOS ([Dan Burzo, overscroll-behavior](https://danburzo.ro/css-overscroll-behavior/); [xyflow discussion](https://github.com/xyflow/xyflow/discussions/3379)). This matches Requirement 7, criteria 1 and 2 and the requirements' choice 2. Content was rephrased for compliance with licensing restrictions.
- **Code facts** (checked 2026-11-30): `HALL_KEY_BINDINGS` binds `ArrowLeft`→`moveLeft` and `ArrowRight`→`moveRight` by `code`; `keyBindings(focusSwitchKey)` prepends the Focus_Switch_Key binding and `matchKey` returns the first match, with Ctrl/Alt/Meta blocked; `lookStep(dx, dy)` lowers the heading by `dx * LOOK_RADIANS_PER_PIXEL` (so a right turn lowers the heading); `wrapAngle` returns a value in [−π, π); `pitchStep` is the held-key pattern that `turnStep` mirrors; the controller's `#tick` composes `walkStep` and `pitchStep`; `releaseAll()` clears the held sets and `dispose()` calls it; `domInputSource` registers canvas pointer and region key listeners and fires `blur()` on region `focusout` and on window `blur`; the Overlay_Panels live in `#overlay-root`, outside the Hall_View region `#hall-view`, and `OverviewMap`'s own `onKeyDown` calls `preventDefault`/`stopPropagation` for the arrows.

### Scope and non-goals

In scope: held Turn_Keys, the Sideways_Scroll, the Turn_Entry_Point, the Keyboard_Help entries, `overscroll-behavior`, the hover pick after a turn, and the spec/comment documentation edits of Requirement 12.

Out of scope (Requirements 5 and 11, and the requirements' "Out of scope"): vertical `deltaY`, new Rackwalk_Settings, touchscreens, the Pointer Lock API, the Fallback_View, and the Rackwalk_Backend. No `package.json` changes.

### Deliberate change to existing behavior

The Left and Right arrows change from stepping to turning. This supersedes, for those two keys only, hall-view Requirement 2 criterion 1, hall-view design choice 13, and `low-equipment-not-visible` criterion 3.18. Every other key keeps its command. Two existing tests pin the arrows to stepping and are updated (see Testing Strategy).

## Architecture

```mermaid
flowchart TD
  subgraph DOM
    C[canvas #hall-canvas]
    R[region #hall-view]
  end
  C -- wheel {passive:false} --> IS[domInputSource]
  R -- keydown/keyup --> IS
  IS --> IC[InputController]
  IC -- matchKey/turnOf --> KM[key-map pure]
  IC -- scrollPixels --> KM2[scrollPixels pure]
  IC -- pressTurn/releaseTurn --> NC[NavigationController shell]
  IC -- turnBy radians --> NC
  NC -- turnStep/walkStep/pitchStep --> PS[pure steps]
  NC -- onPoseChange --> IC
  IC -- scheduleHover --> PICK[hover pick + tooltip]
  KH[KeyboardHelp.tsx] -- keyboardHelp + POINTER_HELP --> KM
```

Two input paths reach the Navigation_Controller:

1. **Held Turn_Keys.** `domInputSource` delivers `keydown`/`keyup` on the region. `InputController` maps a press through `matchKey` to the `turnLeft`/`turnRight` command, calls `navigation.pressTurn(direction)`, and on release maps through `turnOf` by `code` and calls `navigation.releaseTurn(direction)`. The controller's frame loop advances the heading by `turnStep` each frame, composed with `walkStep` and `pitchStep`, so a held Turn_Key combines with walking and tilting.

2. **Sideways_Scroll.** `domInputSource` delivers a `wheel` event on the canvas with `{ passive: false }`. `InputController` converts `deltaX` to Scroll_Pixels with the pure `scrollPixels`, and if non-zero calls `navigation.turnBy(-scrollPixels * LOOK_RADIANS_PER_PIXEL)`, which applies the turn at once.

Both paths wrap the new heading through `wrapAngle` and leave the camera position and pitch unchanged. The existing `onPoseChange` listener in `InputController` already reschedules the hover pick and the tooltip on every pose change, so a turn updates the tooltip for free; the wheel path additionally sets the pointer position to the wheel's position first (Requirement 8, criterion 2).

### Why the Turn_Keys are matched by `code`, unlike the other letter keys

W, A, S, D are matched by `KeyboardEvent.code` so they stay in the same physical cluster on every layout; the other command letters (N, C, M, the comma) are matched by `KeyboardEvent.key` so they follow the printed label (hall-view design choice 13). Q and E sit directly beside W in the left-hand cluster, so the hand that walks also turns. To keep them there on every layout they are matched by `code` (`KeyQ`, `KeyE`), as W/A/S/D are, not by the character they produce. On AZERTY the character "q" is printed on the physical A key, which steps left; matching Q by `code` means the key beside W turns left regardless of the character it prints. The arrows are already `code`-matched.

## Components and Interfaces

### Navigation_Controller (`src/navigation/navigation-controller.ts`)

New constant and type:

```ts
/** The turn rate of a held Turn_Key, in radians per second: 90° per second (Req 1.3). */
export const TURN_KEY_RADIANS_PER_SECOND = Math.PI / 2;

/** The direction of a held Turn_Key: left raises the heading, right lowers it. */
export type TurnDirection = "left" | "right";
```

New pure step, mirroring `pitchStep` (Requirement 1, criteria 4, 5, 6, 7, 12):

```ts
/**
 * The pose after holding the Turn_Keys `held` for `seconds` (capped at MAX_WALK_SECONDS, a
 * negative or non-finite time counted as 0): the heading changes by TURN_KEY_RADIANS_PER_SECOND
 * per second, raised for "left" and lowered for "right", wrapped through `wrapAngle` into
 * [−π, π). Both directions together cancel out. The position and the pitch are unchanged.
 * Returns `pose` itself when no turn applies.
 */
export function turnStep(
  pose: Pose,
  held: ReadonlySet<TurnDirection>,
  seconds: number,
): Pose {
  const direction = (held.has("left") ? 1 : 0) - (held.has("right") ? 1 : 0);
  const time = Math.min(Math.max(Number.isFinite(seconds) ? seconds : 0, 0), MAX_WALK_SECONDS);
  if (direction === 0 || time === 0) return pose;
  const heading = wrapAngle(pose.heading + direction * TURN_KEY_RADIANS_PER_SECOND * time);
  if (heading === pose.heading) return pose;
  return { position: pose.position, heading, pitch: pose.pitch };
}
```

Sign: "left" adds to the heading (a left turn raises the heading, per the spec glossary); "right" subtracts. This matches `lookStep`, which lowers the heading for a rightward pointer movement.

New held set and shell methods, mirroring `pressLook`/`releaseLook`:

- Private field `#turnHeld = new Set<TurnDirection>()`.
- `pressTurn(direction)`: if already held, return; if `#idle()` reset `#lastStep`; add to `#turnHeld`; clear any animated move (`#move = null`, Requirement 1, criterion 10); `#schedule()`.
- `releaseTurn(direction)`: delete from `#turnHeld` (Requirement 4, criterion 3).
- `#idle()` becomes `#held.size === 0 && #lookHeld.size === 0 && #turnHeld.size === 0`.
- `releaseAll()` also clears `#turnHeld` (Requirement 4, criterion 6).
- `dispose()` already calls the clears; `#turnHeld.clear()` is added (Requirement 4, criterion 7).

The frame loop composes the three pure steps (Requirement 1, criteria 8, 9):

```ts
// in #tick, the "not idle" branch:
let pose = this.#pose;
const geometry = this.#geometry;
if (geometry !== null && this.#held.size > 0) {
  pose = walkStep(geometry, pose, this.#held, this.#deps.settings.get().walkingSpeed, seconds);
}
pose = pitchStep(pose, this.#lookHeld, seconds);
pose = turnStep(pose, this.#turnHeld, seconds);
this.#setPose(pose);
```

Because `turnStep` is independent of reduced motion and the loop uses real frame times, held turns run at the same rate under reduced motion (Requirements 1.11, 11.3).

New entry point, parallel to `look` but active outside Pointer_Look_Mode (Requirement 6):

```ts
/**
 * Turns the heading by `radians`, whether or not Pointer_Look_Mode is active, ending any animated
 * move at its current pose (as `look` does). The heading is wrapped through `wrapAngle`; the
 * position and the pitch are unchanged. A 0 or non-finite angle changes nothing and notifies no
 * pose listener (Req 6.1, 6.3, 6.4, 6.5).
 */
turnBy(radians: number): void {
  if (!Number.isFinite(radians) || radians === 0) return;
  const heading = wrapAngle(this.#pose.heading + radians);
  if (heading === this.#pose.heading) return;
  this.#move = null;
  this.#setPose({ position: this.#pose.position, heading, pitch: this.#pose.pitch });
}
```

`look(dx, dy)` is unchanged and still returns early unless `#looking` (Requirement 6, criterion 2; Requirement 10, criterion 5).

Equivalence to `lookStep` (Requirement 6, criterion 6): `lookStep(pose, p)` sets `heading = wrapAngle(pose.heading - p * LOOK_RADIANS_PER_PIXEL)`. The Sideways_Scroll calls `turnBy(-p * LOOK_RADIANS_PER_PIXEL)`, which sets `heading = wrapAngle(pose.heading - p * LOOK_RADIANS_PER_PIXEL)` for the same `p`. So a scroll of `p` Scroll_Pixels turns by exactly the angle `lookStep` would for a pointer movement of `p` pixels, and a positive `deltaX` lowers the heading (Turn_Right), a negative `deltaX` raises it (Turn_Left) (Requirement 5, criterion 1).

### Key_Map (`src/input/key-map.ts`)

New commands in `HallCommand`: `turnLeft`, `turnRight` (added directly after the movement commands in the union, before the look commands).

New direction map and release matcher, mirroring `LOOK_OF_COMMAND`/`lookOf`:

```ts
import type { LookDirection, TurnDirection } from "../navigation/navigation-controller.js";

/** The turn direction of each held turn command. */
export const TURN_OF_COMMAND: Readonly<Partial<Record<HallCommand, TurnDirection>>> =
  Object.freeze({ turnLeft: "left", turnRight: "right" });

/**
 * The turn direction of a Turn_Key by its `KeyboardEvent.code` (`KeyQ`, `ArrowLeft`, `KeyE`,
 * `ArrowRight`), whatever the modifiers; for key releases (Req 2.6, 2.8).
 */
export function turnOf(event: Pick<KeyInput, "code">): TurnDirection | undefined {
  for (const binding of HALL_KEY_BINDINGS) {
    if (binding.match.by === "code") {
      const turn = TURN_OF_COMMAND[binding.command];
      if (turn !== undefined && binding.match.value === event.code) return turn;
    }
  }
  return undefined;
}
```

`HALL_KEY_BINDINGS` after the change (Requirement 2, criteria 1, 2; Requirement 3, criterion 1). The Left and Right arrow rows move out of `moveLeft`/`moveRight` and into the turn commands, placed directly after the movement bindings and before the first `key`-matched binding (`lookUp`):

```ts
{ command: "moveForward", match: { by: "code", value: "KeyW" }, label: "W" },
{ command: "moveForward", match: { by: "code", value: "ArrowUp" }, label: "Up arrow" },
{ command: "moveLeft", match: { by: "code", value: "KeyA" }, label: "A" },
{ command: "moveBackward", match: { by: "code", value: "KeyS" }, label: "S" },
{ command: "moveBackward", match: { by: "code", value: "ArrowDown" }, label: "Down arrow" },
{ command: "moveRight", match: { by: "code", value: "KeyD" }, label: "D" },
{ command: "turnLeft", match: { by: "code", value: "KeyQ" }, label: "Q" },
{ command: "turnLeft", match: { by: "code", value: "ArrowLeft" }, label: "Left arrow" },
{ command: "turnRight", match: { by: "code", value: "KeyE" }, label: "E" },
{ command: "turnRight", match: { by: "code", value: "ArrowRight" }, label: "Right arrow" },
{ command: "lookUp", match: { by: "key", value: "PageUp" }, label: "Page Up" },
// … the rest unchanged …
```

`matchKey` and `movementOf` need no change: because the turn bindings are `code` bindings placed before the `key`-matched ones, and `keyBindings(focusSwitchKey)` still prepends the Focus_Switch_Key binding, the match order is Focus_Switch_Key → movement (code) → turn (code) → other (key). So:

- A Turn_Key whose character is a command character (for example `KeyQ` printing "a", or printing "n") matches the turn binding by `code` before reaching any `key` binding (Requirement 2, criteria 3, 7).
- The Focus_Switch_Key still wins first (Requirement 2, criterion 4; Requirement 10, criterion 2).
- Ctrl/Alt/Meta still block every command, turns included, through the existing `hasCommandModifier` gate (Requirement 2, criterion 5).
- `movementOf` no longer matches `ArrowLeft`/`ArrowRight` (they are now turn commands, and `MOVEMENT_OF_COMMAND` has no entry for turn commands), and `lookOf` never matched them, so a Turn_Key yields no movement and no look direction (Requirement 2, criterion 8; Requirement 3, criterion 1).

`COMMAND_DESCRIPTIONS` changes: `moveLeft` from "Walk left" to "Step left", `moveRight` from "Walk right" to "Step right"; new entries `turnLeft: "Turn left"`, `turnRight: "Turn right"` (Requirement 9, criteria 1, 2). `moveForward`/`moveBackward` keep "Walk forward"/"Walk backward" (Requirement 9, criterion 3).

Keyboard_Help id type and Pointer_Entries (Requirement 9, criteria 5, 6, 7, 8):

```ts
/** A pointer or touchpad gesture that the Keyboard_Help lists (Req 9.5, 9.7). */
export type PointerAction = "pointerLook" | "pointerTurn";

/** One line of the Keyboard_Help: a Hall_View command, an overlay action, or a pointer action. */
export interface KeyboardHelpEntry {
  id: HallCommand | OverlayAction | PointerAction;
  description: string;
  keys: string[];
}

/** One Pointer_Entry of the Keyboard_Help: a gesture, not keys (Req 9.6). */
export interface PointerHelpEntry {
  id: PointerAction;
  description: string;
  gesture: string;
}

/** The Pointer_Entries, shown as a group of their own in the Keyboard_Help (Req 9.5). */
export const POINTER_HELP: readonly PointerHelpEntry[] = Object.freeze([
  {
    id: "pointerLook",
    description: "Look around",
    gesture: "right-click and hold and move the mouse",
  },
  {
    id: "pointerTurn",
    description: "Turn",
    gesture: "scroll sideways with two fingers on a touchpad",
  },
]);
```

`keyboardHelp(focusSwitchKey)` is unchanged in shape and still builds the key entries from `keyBindings` and then the overlay entries, so the `Turn left`/`Turn right` and `Step left`/`Step right` entries appear in key-table order, with the turn entries directly after `moveRight` ("Step right") and before `lookUp` ("Look up") (Requirement 9, criteria 4, 8). The `KeyboardHelpEntry.id` type is widened to include `PointerAction` so the component can treat every row under one id type; `keyBindings` holds no Pointer_Entry, so no key binding exists for a gesture (Requirement 9, criterion 7).

### Input_Controller (`src/input/input-controller.ts`)

New pure conversion (Requirement 5, criteria 2, 5):

```ts
/** The CSS-pixel height of one wheel "line" for DOM_DELTA_LINE (Req 5.2). */
export const WHEEL_LINE_PX = 16;

/**
 * The Scroll_Pixels of a wheel event: `deltaX` for DOM_DELTA_PIXEL (0) and any other mode,
 * `deltaX` × 16 for DOM_DELTA_LINE (1), and `deltaX` × the canvas width in CSS pixels for
 * DOM_DELTA_PAGE (2). 0 when `deltaX` is 0 or not finite (Req 5.2, 5.5).
 */
export function scrollPixels(deltaX: number, deltaMode: number, canvasWidth: number): number {
  if (!Number.isFinite(deltaX) || deltaX === 0) return 0;
  switch (deltaMode) {
    case 1:
      return deltaX * WHEEL_LINE_PX;
    case 2:
      return deltaX * (canvasWidth > 0 ? canvasWidth : 0);
    default:
      return deltaX;
  }
}
```

New event on the source interface and handlers (Requirement 5, criterion 9):

```ts
/** A wheel event on the canvas, with `x`/`y` in CSS pixels from its top-left corner. */
export interface InputWheelEvent {
  readonly deltaX: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly x: number;
  readonly y: number;
  preventDefault(): void;
}

export interface InputHandlers {
  // … existing handlers …
  wheel(event: InputWheelEvent): void;
}
```

`InputNavigation` adds `"turnBy"` to its `Pick` of `NavigationController`.

Key dispatch. `KeyAction` gains `{ kind: "turn"; direction: TurnDirection }`. `decideKey` returns it from the direction map, mirroring the look branch:

```ts
const turn = TURN_OF_COMMAND[command];
if (turn !== undefined) return { kind: "turn", direction: turn };
```

`isHandled` already returns true for any action except `none`/`leave`, so a Turn_Key press calls `event.preventDefault()` (Requirement 4, criterion 1). `repeats` adds `"turn"`, so a held Turn_Key's repeats are still prevented but not re-applied, and the rate stays unchanged (Requirement 4, criterion 2):

```ts
return action.kind === "move" || action.kind === "look" || action.kind === "turn" || action.kind === "focus";
```

`#apply` adds `case "turn": navigation.pressTurn(action.direction); return;`. `#keyUp` adds, beside the movement and look releases:

```ts
const turn = turnOf(event);
if (turn !== undefined) this.#deps.navigation.releaseTurn(turn);
```

Window blur and focus leaving the region already route to `#blur()`, which calls `navigation.releaseAll()`; that now releases held turns too (Requirement 4, criteria 4, 5). `dispose()` already calls `releaseAll()` (Requirement 4, criterion 7).

Wheel dispatch (Requirement 5, criteria 1, 3, 4, 6, 7, 10; Requirement 8, criteria 1, 2):

```ts
#wheel(event: InputWheelEvent): void {
  if (event.ctrlKey) return; // a pinch; leave the default zoom (Req 5.4)
  const px = scrollPixels(event.deltaX, event.deltaMode, this.#deps.viewport().width);
  if (px === 0) return; // deltaX 0 or non-finite; leave the default (Req 5.5), deltaY unused (Req 5.6)
  event.preventDefault(); // only when the wheel turns (Req 5.3)
  this.#pointer = { x: event.x, y: event.y }; // the pick uses the wheel position (Req 8.2)
  this.#deps.navigation.turnBy(-px * LOOK_RADIANS_PER_PIXEL); // positive deltaX → Turn_Right (Req 5.1)
}
```

`turnBy` fires the pose listener synchronously; the existing `#poseChanged` then calls `#scheduleHover()` and `#reportTooltip()`, so the hover pick runs on the next frame at the wheel position and the tooltip follows (Requirement 8, criteria 1, 2). When the pointer rests over no Hall_Item but a Hall_View target has focus, `#reportTooltip` falls back to the focused target's projected position (Requirement 8, criterion 3). The handler reads `deltaX` only, so `deltaY` changes nothing (Requirement 5, criterion 6), and it keys on `deltaX` whether or not Shift set it (Requirement 5, criterion 7). `turnBy` never animates, so the turn is instant regardless of reduced motion (Requirement 5, criterion 10).

`LOOK_RADIANS_PER_PIXEL` is imported from the Navigation_Controller (it is already exported there).

Browser event source. `domInputSource` registers the canvas `wheel` listener with `{ passive: false }` and removes it with the others (Requirement 5, criterion 8):

```ts
const wheel = (event: WheelEvent) => {
  const box = canvas.getBoundingClientRect();
  handlers.wheel({
    deltaX: event.deltaX,
    deltaMode: event.deltaMode,
    ctrlKey: event.ctrlKey,
    x: event.clientX - box.left,
    y: event.clientY - box.top,
    preventDefault: () => event.preventDefault(),
  });
};
canvas.addEventListener("wheel", wheel, { passive: false });
// … in the returned cleanup: canvas.removeEventListener("wheel", wheel);
```

The listener is on the canvas only, not on the region, the interactive panel DOM (`#hall-panel`), or the overlays, so scrolling an Overlay_Panel or the content of a panel in Interactive_Mode never reaches the handler and keeps its default scroll (Requirement 5, criterion 11).

### Keyboard_Help (`src/overlays/KeyboardHelp.tsx`)

The existing table of key entries is unchanged in structure (built from `keyboardHelp`). A second group renders `POINTER_HELP` under its own caption, with each gesture as plain text, not inside `<kbd>` (Requirement 9, criteria 5, 6, 9). Outline:

```tsx
// after the existing <table> of key entries, inside the same <details>:
<table style={{ ...textStyle("notification-text"), borderCollapse: "collapse" }}>
  <caption style={{ ...textStyle("panel-muted-text"), textAlign: "left" }}>
    Pointer and touchpad
  </caption>
  <tbody>
    {POINTER_HELP.map((entry) => (
      <tr key={entry.id}>
        <th scope="row" style={{ ...CELL_STYLE, textAlign: "left", fontWeight: "normal" }}>
          {entry.description}
        </th>
        <td style={CELL_STYLE}>{entry.gesture}</td>
      </tr>
    ))}
  </tbody>
</table>
```

A second `<table>` with its own `<caption>` keeps the gestures in a group of their own (Requirement 9, criterion 5) and keeps each table a valid labelled table for the axe check (Requirement 9, criterion 9). The gesture sits in a plain `<td>` with no `<kbd>` (Requirement 9, criterion 6).

### Overview_Map (`src/overlays/OverviewMap.tsx`) and the page markup

The Overview_Map needs no code change. Its `onKeyDown` already handles the arrows with `preventDefault`/`stopPropagation`, and it lives in `#overlay-root`, outside the Hall_View region, so its arrow presses move the target cursor and never reach the Input_Controller's region listener; the camera heading and position are unchanged (Requirement 10, criteria 3, 4). A new DOM test records this (Requirement 13, criterion 7).

The page markup adds `overscroll-behavior: none` in the `<style>` block of `packages/client/index.html` (Requirement 7, criteria 1, 2, 4):

```css
html, body { height: 100%; margin: 0; overscroll-behavior: none; }
#hall-canvas { display: block; width: 100%; height: 100%; overscroll-behavior: none; }
```

`#overlay-root` keeps `overflow-y: auto` and no `overscroll-behavior`, so the Overlay_Panels scroll as before (Requirement 7, criterion 4). The four-browser manual check of the sideways swipe is recorded as a manual step (Requirement 7, criterion 3).

## Data Models

The feature adds small types and reuses the existing `Pose`.

```ts
// navigation-controller.ts
export type TurnDirection = "left" | "right";
export const TURN_KEY_RADIANS_PER_SECOND = Math.PI / 2;
// Pose is unchanged: { position: Vec3; heading: number; pitch: number } (place-hall.ts).

// key-map.ts
type HallCommand = /* … */ | "turnLeft" | "turnRight";
export type PointerAction = "pointerLook" | "pointerTurn";
export interface PointerHelpEntry { id: PointerAction; description: string; gesture: string; }
// KeyboardHelpEntry.id widens to HallCommand | OverlayAction | PointerAction.

// input-controller.ts
export interface InputWheelEvent {
  readonly deltaX: number; readonly deltaMode: number; readonly ctrlKey: boolean;
  readonly x: number; readonly y: number; preventDefault(): void;
}
// KeyAction gains { kind: "turn"; direction: TurnDirection }.
```

No change to `Pose`, `Settings`, the wire types, or any backend model. Times are the existing frame times in milliseconds; angles are radians in [−π, π).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The pure functions `turnStep`, `scrollPixels`, and the heading law of `turnBy` (against `lookStep` as the model) carry the turn math, and the key matcher carries the binding rules; these are the property-tested surface. Each property-based test runs at least 100 iterations and is tagged `Feature: turning-needs-right-button, Property N: <title>`.

### Property 1: Held Turn_Keys change only the heading, at the clamped rate, wrapped

*For any* pose, any set of held turn directions, and any frame time, `turnStep` returns a pose whose position and pitch equal the input's; whose heading equals `wrapAngle(heading + d · TURN_KEY_RADIANS_PER_SECOND · t)` where `d` is `+1` for left only, `−1` for right only, and `0` for neither or both, and `t` is the frame time capped at `MAX_WALK_SECONDS` with a negative or non-finite time counted as `0`; the result lies in [−π, π); and when `d` is `0` or `t` is `0` the returned value is the input pose object.

**Validates: Requirements 1.4, 1.5, 1.6, 1.7, 1.11, 1.12**

### Property 2: Scroll_Pixels convert `deltaX` by `deltaMode`

*For any* `deltaX`, any `deltaMode`, and any canvas width, `scrollPixels` equals `deltaX` for mode 0 and any mode other than 1 and 2, `deltaX × 16` for mode 1, and `deltaX ×` the canvas width for mode 2, and equals `0` when `deltaX` is `0` or not finite.

**Validates: Requirements 5.2, 5.5**

### Property 3: The Turn_Entry_Point turns only the heading and matches `lookStep`

*For any* pose and any finite non-zero angle, `turnBy` leaves the camera position and pitch unchanged, sets the heading to `wrapAngle(heading + angle)` in [−π, π), and notifies the pose listener; *for any* number of Scroll_Pixels `p`, `turnBy(−p · LOOK_RADIANS_PER_PIXEL)` produces the same heading that `lookStep(pose, p)` produces; and *for any* `0` or non-finite angle, `turnBy` leaves the pose unchanged and notifies no listener.

**Validates: Requirements 6.1, 6.3, 6.5, 6.6**

### Property 4: Turn_Keys are matched by physical key

*For any* produced character and any Shift state, and with no Ctrl/Alt/Meta, `matchKey` gives `turnLeft` for the codes `KeyQ` and `ArrowLeft` and `turnRight` for the codes `KeyE` and `ArrowRight`, except when the event equals the configured Focus_Switch_Key, in which case it gives `focusSwitch`; with Ctrl, Alt, or Meta held it gives no command; `turnOf` gives the key's turn direction by `code` whatever the modifiers; and `movementOf` and `lookOf` give nothing for a Turn_Key.

**Validates: Requirements 2.1, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**

### Property 5: Every key other than the arrows keeps its command

*For any* key of the hall-view keyboard map other than the Left arrow and the Right arrow, on any layout and under any Shift state, `matchKey` gives the same command as before this change, gives no command when Ctrl, Alt, or Meta is held, and gives `focusSwitch` for the configured Focus_Switch_Key before every other binding.

**Validates: Requirements 10.1, 10.2**

## Error Handling

The feature has no I/O and no new failure modes; it hardens the input math against degenerate values:

- **Non-finite or zero frame time** in `turnStep` counts as `0` (no turn), matching `pitchStep` (Requirement 1, criterion 6).
- **Non-finite or zero `deltaX`** makes `scrollPixels` return `0`, so the wheel handler leaves the camera and the event's default action alone and does not call `preventDefault` (Requirement 5, criterion 5).
- **Non-finite or zero turn angle** makes `turnBy` a no-op that notifies no listener (Requirement 6, criterion 5).
- **`ctrlKey` wheel** (touchpad pinch) is left to the browser's default (Requirement 5, criterion 4).
- **A stalled frame** is already capped at `MAX_WALK_SECONDS` by `turnStep`, so a long gap between frames cannot fling the heading (Requirement 1, criterion 6).
- **Lost focus** (region `focusout` or window `blur`) releases every held Turn_Key through `releaseAll`, so the camera never keeps spinning (Requirement 4, criteria 4, 5).

## Testing Strategy

Dual approach: fast-check property tests (at least 100 iterations each, tagged with the design property) for the pure turn math and key matching, and example/integration tests for the controller shells, the DOM, and the preserved behavior. Tests are placed by `rackwalk-tech.md`: unit and property tests beside their source in `src/`, multi-module tests in `test/`, and no `vitest`/`fast-check` import in a non-test `src/` file. No new dependency is added (Requirement 11, criterion 9).

Property-based testing is appropriate here because the turn rate, the wheel conversion, the heading wrap, and the key matching are pure functions over large input spaces (angles, frame times, `deltaX`, `deltaMode`, layouts, modifiers). The DOM wiring, the `{ passive: false }` registration, and the four-browser swipe check are example, integration, or manual tests instead.

### Property tests

- **`src/navigation/navigation-controller.turn-step.property.test.ts`** — Property 1 over arbitrary poses, held-direction sets (including `{}`, `{left}`, `{right}`, `{left,right}`), and frame times (negative, 0, small, large, `NaN`, `Infinity`). (Requirement 13, criterion 1.)
- **`src/navigation/navigation-controller.turn-by.property.test.ts`** — Property 3: `turnBy` on a controller with a fake clock and no geometry, over arbitrary start poses and angles, compared with `lookStep` for the scroll-pixel equivalence; checks the no-listener case for `0`/non-finite angles. (Requirement 13, criterion 2.)
- **`src/input/scroll-pixels.property.test.ts`** (or within a key/input property file) — Property 2 over arbitrary `deltaX`, `deltaMode`, and width. (Requirement 13, criterion 5.)
- **`src/input/key-map.turn.property.test.ts`** — Property 4 over arbitrary characters, Shift, modifiers, and Focus_Switch_Key values. (Requirement 13, criterion 4.)
- **`test/low-equipment-visible.preservation.property.test.ts`** — Property 5, by updating only the two arrow rows (see below). (Requirement 13, criterion 8; Requirement 10, criterion 1.)

### Example and integration tests

- **Navigation_Controller** (`src/navigation/navigation-controller.test.ts`): `TURN_KEY_RADIANS_PER_SECOND === Math.PI / 2` (1.3); held-turn rate on the fake clock; turning combined with walking (1.8) and with tilting (1.9); stop on `releaseTurn` and on `releaseAll` (4.3, 4.6); a Turn_Key press ending an animated move (1.10); the same rate under reduced motion (1.11); `turnBy` outside Pointer_Look_Mode (6.1) and ending a move (6.4); `look(dx, dy)` doing nothing outside Pointer_Look_Mode (6.2). (Requirement 13, criterion 3.)
- **Key_Map** (`src/input/key-map.test.ts`): Q, E, Left arrow, Right arrow give the turn commands; A and D still give the step commands; `KeyQ` printing "a" gives turn-left and `KeyA` printing "q" gives step-left (2.7); Ctrl/Alt/Meta block turns; `turnOf` gives the direction under any modifiers; the binding order (2.2). Update the existing `KeyQ`-gives-nothing expectation, the `ArrowRight`-gives-`moveRight` expectation, and the `lookUp` index that was `moveRight + 1` (now after the turn entries). (Requirement 13, criteria 4, 8.)
- **Input_Controller** (`src/input/input-controller.test.ts`): a `deltaX` turns with the sign of Requirement 5 criterion 1; each `deltaMode` is converted per criterion 2; `ctrlKey` and `deltaY`-only wheels are ignored; `preventDefault` is called exactly for the wheels that turn; key repeats of a held Turn_Key keep the rate; Alt+Left keeps its default; window blur and focus leaving the region stop held turns; the hover pick runs after a turn at the wheel position (8.1, 8.2). (Requirement 13, criterion 5.)
- **KeyboardHelp** (`src/overlays/KeyboardHelp.test.ts`): the `Turn left`, `Turn right`, `Step left`, `Step right` entries with their keys; the order (turn after step-right, before look-up); the Pointer_Entry group with its caption and two gestures; the gestures not inside `<kbd>`; the axe check with no violations. (Requirement 13, criterion 6.)
- **Overview_Map** (`src/overlays/OverviewMap.test.ts`, new DOM test under happy-dom): the Left and Right arrows move the target cursor while the map has focus and leave the camera heading unchanged. (Requirement 13, criterion 7.)

### Updating the preservation test

In `test/low-equipment-visible.preservation.property.test.ts`, change only the two arrow rows, with a comment citing this spec:

- In `UNFIXED_BINDINGS`, replace the `moveLeft`/`ArrowLeft` and `moveRight`/`ArrowRight` rows with `turnLeft`/`ArrowLeft` ("Left arrow") and `turnRight`/`ArrowRight` ("Right arrow"), placed after the movement rows so the index-order assertion still holds.
- In `UNFIXED_COMMANDS`, change the `ArrowLeft`→`moveLeft` and `ArrowRight`→`moveRight` entries to `ArrowLeft`→`turnLeft` and `ArrowRight`→`turnRight`.

Every other binding and command in those lists stays, so the test still asserts that all other keys keep their command (Requirement 13, criterion 8). The `OTHER_LAYOUT_LETTERS` map (w/a/s/d) is unchanged, because the turn codes `KeyQ`/`KeyE` are not in it and the arrows carry no letter.

### Workspace checks

After the change, run once from the workspace root, in order: `npm run build`, `npm run typecheck`, `npm test`, `npm run lint` (Requirement 14, criterion 1). `npm run lint` also guards Requirement 11 criterion 9, because `noUndeclaredDependencies` fails on a production `src/` file importing a devDependency, and no new dependency is declared.

## Documentation and spec updates (Requirement 12)

These edits keep the hall-view spec and the code comments in step with the new turning. They are applied as later tasks of this spec; the concrete wording is given here.

### hall-view `requirements.md`

- **Requirement 2, criterion 1** (12.1): reword the movement keys so they are W, A, S, D, the Up arrow, and the Down arrow, moving the camera forward (W, Up arrow), left (A), backward (S, Down arrow), or right (D), at the walking speed in the Rackwalk_Settings. Suggested text: *"WHILE the Hall_View has keyboard focus, WHEN the User holds a movement key (W or the Up arrow for forward, A for left, S or the Down arrow for backward, or D for right), THE Navigation_Controller SHALL move the camera in that direction at the walking speed set in the Rackwalk_Settings (default 1.5 meters per second)."*
- **New criterion in Requirement 2 for the Turn_Keys** (12.2): *"WHILE the Hall_View has keyboard focus, WHEN the User holds Q or the Left arrow, THE Navigation_Controller SHALL turn the camera left, and WHEN the User holds E or the Right arrow, THE Navigation_Controller SHALL turn the camera right, at 90 degrees per second."*
- **New criterion in Requirement 2 for the Sideways_Scroll** (12.3): *"WHEN the User scrolls sideways over the Hall_View, THE Navigation_Controller SHALL turn the camera in the direction of the scroll."*
- **Requirement 9, criterion 9** (12.4): keep the text unchanged; the new decisions item records that the criterion still holds when the Keyboard_Help also shows Pointer_Entries.
- **Additions to Confirm paragraph** (12.5): update it to name the new decisions item (41) and the date 2026-11-30.

After editing, run `validate_spec_format` on the hall-view `requirements.md`.

### hall-view `design.md`

- **Design choice 12** (12.6): drop the phrase "or a configured look key" (the key map and the Rackwalk_Settings hold no such key). Add a paragraph describing the Sideways_Scroll: the handler reads `deltaX` only; a positive `deltaX` turns right and a negative one turns left; `deltaMode` is converted (pixel as-is, line × 16, page × canvas width) to Scroll_Pixels, turned by `LOOK_RADIANS_PER_PIXEL` per pixel; `preventDefault` is called only on wheels that turn; a `ctrlKey` wheel is left to the browser; `deltaY` is unused; the canvas `wheel` listener is registered `{ passive: false }`; `overscroll-behavior: none` sits on the canvas and the page root; and the turn uses the Navigation_Controller's `turnBy` entry point, separate from `look`.
- **Design choice 13** (12.7): list the Movement_Keys (W, A, S, D, the Up arrow, the Down arrow) and the Turn_Keys (Q, the Left arrow, E, the Right arrow). State that the Turn_Keys are matched by `KeyboardEvent.code` (`KeyQ`, `ArrowLeft`, `KeyE`, `ArrowRight`) because Q and E sit beside W in the left-hand cluster and matching by `code` keeps them there on every layout, as for W, A, S, D (on AZERTY the character "q" is on the physical A key, which steps left). State that the Turn_Keys do nothing while Ctrl, Alt, or Meta is held and that their release is matched by `code` whatever the modifiers. Reword the closing sentence so it explains the choice of the named Look_Keys (Page Up, Page Down, End) without implying that letters cannot sit beside W/A/S/D — because Q and E now do, matched by `code`.

### hall-view `decisions.md`

- **New item 41** (12.8), titled "(user decision)" and dated 2026-11-30, recording: the Turn_Keys Q/Left arrow (left) and E/Right arrow (right) at 90°/s, matched by `KeyboardEvent.code`; the change of the Left and Right arrows from stepping to turning, naming the superseded criteria (hall-view Requirement 2 criterion 1, hall-view design choice 13, and `low-equipment-not-visible` criterion 3.18); the Sideways_Scroll; and the Keyboard_Help changes (Turn left/Turn right entries, Step left/Step right renames, the Pointer_Entry group), with the note that hall-view Requirement 9 criterion 9 still holds for a Keyboard_Help that shows Pointer_Entries. Update the introductory paragraph of the Additions to Confirm to name item 41.

### Code header comments

- **`key-map.ts`** (12.9): describe the Turn_Keys, their matching by `KeyboardEvent.code`, and their modifier and release rules; stop listing the Left and Right arrows among the movement keys.
- **`navigation-controller.ts`** (12.10): describe the held Turn_Keys with `TURN_KEY_RADIANS_PER_SECOND`, `turnStep` among the pure steps, and the `turnBy` entry point.
- **`input-controller.ts`** (12.11): describe the Turn_Keys among the dispatched keys and the Sideways_Scroll with its `preventDefault` and `ctrlKey` rules.

## Notes on the code and the requirements

No place was found where the code contradicts the requirements. The requirements' deliberate reversal (the Left and Right arrows turn instead of stepping) and its two test updates are the only changes to settled behavior, and the requirements already call them out. The design keeps every other binding, the right-button Pointer_Look_Mode, the look keys, `facePanel`, the Benchmark_Walk, the Hall_Entrance, the Fallback_View, and the backend untouched.
