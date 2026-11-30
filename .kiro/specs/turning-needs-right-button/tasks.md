# Implementation Plan: turning-needs-right-button

## Overview

This plan adds the Turn_Keys and the Sideways_Scroll to the Hall_View and lists every way to turn in the Keyboard_Help. All code changes are in `@rackwalk/client` (`packages/client`). The order follows the design's split between pure functions and controller shells. The Navigation_Controller comes first (`turnStep`, held turns, `turnBy`), then the Key_Map bindings, then the Input_Controller dispatch of keys and wheel events, the page markup, and the Keyboard_Help. Each step has its property and example tests. The two existing tests that pin the arrows to stepping are updated in the same task group as the key-map change, so the suite passes again from that point on. The edits of Requirement 12 to the hall-view spec files and the header comments come last, followed by the workspace checks.

No file under `packages/backend`, no `package.json` or `package-lock.json`, and no Rackwalk_Settings field changes. Commands follow `rackwalk-tech.md` and always run once: `npm run build` first, then `npm run typecheck`, `npm test`, and `npm run lint`. One package's tests run with `npm run test --workspace=@rackwalk/client`. No task starts Vitest in watch mode, `tsc --watch`, `node --watch`, or the Vite dev server.

## Tasks

- [x] 1. Turn the camera in the Navigation_Controller
  - [x] 1.1 Add the turn rate and the pure Turn_Step
    - `packages/client/src/navigation/navigation-controller.ts`: export `TURN_KEY_RADIANS_PER_SECOND = Math.PI / 2` and `type TurnDirection = "left" | "right"` next to `LOOK_KEY_RADIANS_PER_SECOND` and `LookDirection`
    - Add the pure `turnStep(pose, held, seconds)` of the design among the pure steps, written like `pitchStep`. The direction is +1 for "left" only, −1 for "right" only, and 0 for neither or both. The frame time is capped at `MAX_WALK_SECONDS`, and a negative or non-finite time counts as 0. The heading goes through `wrapAngle`, and the position and pitch stay unchanged
    - `turnStep` returns `pose` itself when no turn applies or when the wrapped heading equals the old heading
    - _Requirements: 1.3, 1.4, 1.5, 1.6, 1.7, 1.12_

  - [x] 1.2 Hold turns in the frame loop and add the Turn_Entry_Point
    - Same file: add the private `#turnHeld = new Set<TurnDirection>()`. `pressTurn(direction)` works like `pressLook`: it ignores a direction that is already held, resets `#lastStep` when the controller is idle, adds the direction, ends any animated move with `#move = null`, and calls `#schedule()`. `releaseTurn(direction)` deletes the direction
    - `#idle()` also checks `#turnHeld`, and `releaseAll()` and `dispose()` also clear it
    - `#tick`: compose `walkStep` (only with a geometry and held movements), then `pitchStep`, then `turnStep` in one frame, and set the pose once, so walking, tilting, and turning combine. The rate uses the real frame times and does not read reduced motion
    - Add `turnBy(radians)` as the design gives it. It does nothing and notifies no listener for 0, a non-finite angle, or an unchanged wrapped heading. Otherwise it sets `#move = null` and calls `#setPose` with the wrapped heading, keeping the position and the pitch. It does not animate and does not check `#looking`
    - Leave `look(dx, dy)`, `lookStep`, `pitchStep`, `levelView`, `walkStep`, `movePose`, the panel-facing moves, and the Hall_Entrance placement unchanged
    - _Requirements: 1.1, 1.2, 1.8, 1.9, 1.10, 1.11, 4.3, 4.6, 4.7, 5.10, 6.1, 6.2, 6.3, 6.4, 6.5, 10.5, 10.8, 10.9, 10.10, 11.2, 11.3, 11.4, 11.6_

  - [x] 1.3 Add the shared test support for turning
    - `packages/client/test/support/arb/turning.ts` holds the fast-check arbitraries that the property tests of tasks 1.4, 1.5, 2.4, and 4.4 share:
      - poses at any floor point, with `arbHeading()` from `test/support/arb/geometry.ts` and a pitch within ±`PITCH_LIMIT` (often 0)
      - held turn sets: the empty set, `{left}`, `{right}`, and `{left, right}`
      - frame times: negative, 0, small, around and above `MAX_WALK_SECONDS`, `NaN`, and ±`Infinity`
      - turn angles: finite non-zero, 0, −0, `NaN`, and ±`Infinity`
      - Scroll_Pixels, wheel `deltaX` values, `deltaMode` values (0, 1, 2, and other integers), and canvas widths (0, negative, and positive)
      - Turn_Key presses (`KeyQ`, `ArrowLeft`, `KeyE`, `ArrowRight`) with any produced character, Shift state, and Ctrl/Alt/Meta state, and Focus_Switch_Key values that include the characters a Turn_Key can produce
    - `packages/client/test/support/navigation-fakes.ts` holds the fakes for tests that need a controller outside `navigation-controller.test.ts`: a fake `NavigationClock` whose frames run 16 ms apart only when the test advances it, a minimal `NavigationStore` over a `fixedHall` state, and a factory for a `NavigationController` with or without reduced motion
    - These files are test support only: they never reach `dist/`, and no non-test file under `src/` imports them
    - _Requirements: 13.9_

  - [x]* 1.4 Write property test for the Turn_Step
    - `packages/client/src/navigation/navigation-controller.turn-step.property.test.ts`, at least 100 runs, tagged `Feature: turning-needs-right-button, Property 1: Held Turn_Keys change only the heading, at the clamped rate, wrapped`
    - Compare `turnStep` with a reference restatement in the test, not with the implementation's own helpers
    - **Property 1: Held Turn_Keys change only the heading, at the clamped rate, wrapped**
    - **Validates: Requirements 1.4, 1.5, 1.6, 1.7, 1.11, 1.12**

  - [x]* 1.5 Write property test for the Turn_Entry_Point
    - `packages/client/src/navigation/navigation-controller.turn-by.property.test.ts`, at least 100 runs, tagged `Feature: turning-needs-right-button, Property 3: The Turn_Entry_Point turns only the heading and matches lookStep`
    - Use a controller from `test/support/navigation-fakes.ts` and bring it to generated start poses through its public methods, for example `moveToPoint` under reduced motion, `turnBy`, and `look(0, dy)` inside Pointer_Look_Mode for the pitch. Then call `turnBy` outside Pointer_Look_Mode and compare the heading with `lookStep` for the same number of pixels
    - **Property 3: The Turn_Entry_Point turns only the heading and matches `lookStep`**
    - **Validates: Requirements 6.1, 6.3, 6.5, 6.6**

  - [x]* 1.6 Write unit tests for held turns and the Turn_Entry_Point
    - `packages/client/src/navigation/navigation-controller.test.ts`, on its own fake clock. Check that:
      - `TURN_KEY_RADIANS_PER_SECOND` equals `Math.PI / 2`
      - a held `pressTurn` turns at that rate, with left raising the heading and right lowering it
      - both directions held together keep the heading
      - a stalled frame turns by at most `MAX_WALK_SECONDS` of turning
      - turning combines with walking and with tilting in the same frames
      - `releaseTurn`, `releaseAll`, and `dispose` each stop the turn
      - `pressTurn` during an animated move ends the move where it stands and turns from that pose
      - the rate is the same with reduced motion from the settings and from the system
      - `turnBy` turns outside Pointer_Look_Mode, ends a running move at its current pose, and applies at once with and without reduced motion
      - `look(dx, dy)` does nothing outside Pointer_Look_Mode and still turns and tilts within ±`PITCH_LIMIT` inside it
      - walking after a turn follows the new heading and stays within the Walkable_Area
    - _Requirements: 13.3, 1.3, 1.6, 1.8, 1.9, 1.10, 1.11, 4.3, 4.6, 4.7, 5.10, 6.1, 6.2, 6.4, 10.5, 10.10, 11.3_

- [x] 2. Bind the Turn_Keys in the Key_Map
  - [x] 2.1 Add the turn commands, their bindings, and the release matcher
    - `packages/client/src/input/key-map.ts`: add `turnLeft` and `turnRight` to `HallCommand` after the movement commands. Add `TURN_OF_COMMAND` and `turnOf(event)` as the design gives them: `turnOf` matches by `code` whatever the modifiers. Import `TurnDirection` as a type next to `LookDirection`
    - `HALL_KEY_BINDINGS`: remove the `ArrowLeft`→`moveLeft` and `ArrowRight`→`moveRight` rows. Directly after the movement rows and before `lookUp`, add `KeyQ` "Q" and `ArrowLeft` "Left arrow" for `turnLeft`, and `KeyE` "E" and `ArrowRight` "Right arrow" for `turnRight`, all matched `by: "code"`. Every other row stays unchanged
    - `COMMAND_DESCRIPTIONS`: `turnLeft` is "Turn left", `turnRight` is "Turn right", `moveLeft` becomes "Step left", and `moveRight` becomes "Step right". "Walk forward" and "Walk backward" stay
    - `matchKey`, `movementOf`, `lookOf`, `keyBindings`, and `keyboardHelp` need no change. The Focus_Switch_Key binding stays first, Ctrl/Alt/Meta still block every command, and `movementOf` and `lookOf` give nothing for a Turn_Key
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 3.1, 3.2, 3.3, 9.1, 9.2, 9.3, 9.4, 9.8, 10.1, 10.2_

  - [x] 2.2 Update the reversed expectations of `key-map.test.ts`
    - `packages/client/src/input/key-map.test.ts`: change only the three expectations that this change reverses:
      - the Shift+Right arrow press now gives `turnRight` instead of `moveRight`
      - in the AZERTY test, `KeyQ` producing "a" now gives `turnLeft`. Rename the test to match. `KeyZ` producing "w" still gives no command, and `movementOf` still gives nothing for `KeyQ`
      - in the help list, "Turn left" now comes directly after `moveRight` ("Step right"), "Turn right" after "Turn left", and "Look up" after "Turn right"
    - Every other expectation stays as it is
    - _Requirements: 13.8_

  - [x] 2.3 Update the arrow rows of the low-equipment preservation test
    - `packages/client/test/low-equipment-visible.preservation.property.test.ts`: in `UNFIXED_BINDINGS`, replace the `moveLeft`/`ArrowLeft` and `moveRight`/`ArrowRight` rows with `turnLeft`/`ArrowLeft` ("Left arrow") and `turnRight`/`ArrowRight` ("Right arrow"). Place them after the movement rows so that the index-order assertion still holds. In `UNFIXED_COMMANDS`, map `ArrowLeft` to `turnLeft` and `ArrowRight` to `turnRight`
    - At both lists, add a comment that cites `.kiro/specs/turning-needs-right-button` and its Property 5
    - Keep `OTHER_LAYOUT_LETTERS`, every other row, the baseline file, and every other assertion unchanged. Do not re-record the baseline
    - **Property 5: Every key other than the arrows keeps its command**
    - **Validates: Requirements 10.1, 10.2**
    - _Requirements: 13.8_

  - [x]* 2.4 Write property test for Turn_Key matching
    - `packages/client/src/input/key-map.turn.property.test.ts`, at least 100 runs, tagged `Feature: turning-needs-right-button, Property 4: Turn_Keys are matched by physical key`
    - Generate both events that equal the configured Focus_Switch_Key and events that do not
    - **Property 4: Turn_Keys are matched by physical key**
    - **Validates: Requirements 2.1, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**

  - [x]* 2.5 Write unit tests for the turn bindings
    - `packages/client/src/input/key-map.test.ts`. Check that:
      - Q, E, the Left arrow, and the Right arrow give the turn commands, with Shift ignored, and A and D still give the step commands
      - `KeyQ` producing "a" gives `turnLeft`, and `KeyA` producing "q" gives `moveLeft`
      - Ctrl, Alt, and Meta block the turn commands, Alt+Left included
      - `turnOf` gives the direction whatever modifiers are held
      - the turn bindings sit directly after the movement bindings and before the first binding matched by `key`
      - a Focus_Switch_Key of "q" wins over `KeyQ` producing "q"
      - the help lists "Turn left" (Q, Left arrow), "Turn right" (E, Right arrow), "Step left" (A), "Step right" (D), "Walk forward" (W, Up arrow), and "Walk backward" (S, Down arrow)
    - _Requirements: 13.4, 2.1, 2.2, 2.4, 2.5, 2.6, 2.7, 3.1, 9.1, 9.2, 9.3, 9.4_

- [x] 3. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 4. Dispatch the Turn_Keys and the Sideways_Scroll in the Input_Controller
  - [x] 4.1 Dispatch Turn_Key presses and releases
    - `packages/client/src/input/input-controller.ts`: `KeyAction` gains `{ kind: "turn"; direction: TurnDirection }`, which `decideKey` returns through `TURN_OF_COMMAND`, next to the look branch
    - `repeats` includes `"turn"`, so the repeats of a held Turn_Key are prevented but not applied again. `#apply` calls `navigation.pressTurn`, and `#keyUp` calls `navigation.releaseTurn` for `turnOf(event)`
    - `InputNavigation` picks `pressTurn`, `releaseTurn`, and `turnBy`. The design names only `turnBy`, but the key dispatch also calls the other two
    - No other change is needed for the rest: `#blur` and `dispose` already call `releaseAll`, which now also releases held turns. The existing `#poseChanged` already schedules the hover pick and reports the tooltip after each turn frame. A Turn_Key held with Ctrl, Alt, or Meta matches no command and keeps its default action
    - _Requirements: 1.1, 1.2, 2.5, 4.1, 4.2, 4.4, 4.5, 4.7, 8.1, 8.3_

  - [x] 4.2 Turn the camera on a Sideways_Scroll
    - Same file: add `WHEEL_LINE_PX = 16` and the pure `scrollPixels(deltaX, deltaMode, canvasWidth)` of the design, plus `InputWheelEvent` and `InputHandlers.wheel`. The constructor connects `wheel` to a private `#wheel`
    - `#wheel` follows the design:
      - it returns at once for a wheel with `ctrlKey`
      - it computes the Scroll_Pixels from `deltaX` with `viewport().width`, and returns without `preventDefault` when they are 0
      - otherwise it calls `preventDefault`, sets the pointer to the wheel position, and calls `navigation.turnBy(-px * LOOK_RADIANS_PER_PIXEL)`, with `LOOK_RADIANS_PER_PIXEL` imported as a value from the Navigation_Controller
      - it never reads `deltaY`
    - `domInputSource`: register a `wheel` listener on the canvas with `{ passive: false }`. It passes `deltaX`, `deltaMode`, `ctrlKey`, the position relative to the canvas, and `preventDefault`, and it is removed together with the other listeners. Add no wheel listener on the region, `#hall-panel`, or the overlays
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 8.1, 8.2_

  - [x] 4.3 Keep a sideways swipe from leaving the page
    - `packages/client/index.html`: add `overscroll-behavior: none` to the `html, body` rule and to the `#hall-canvas` rule
    - Leave `#overlay-root` with `overflow-y: auto` and without `overscroll-behavior`
    - _Requirements: 7.1, 7.2, 7.4_

  - [x]* 4.4 Write property test for Scroll_Pixels
    - `packages/client/src/input/input-controller.scroll-pixels.property.test.ts`, at least 100 runs, tagged `Feature: turning-needs-right-button, Property 2: Scroll_Pixels convert deltaX by deltaMode`
    - **Property 2: Scroll_Pixels convert `deltaX` by `deltaMode`**
    - **Validates: Requirements 5.2, 5.5**

  - [x]* 4.5 Write unit tests for Turn_Key and wheel dispatch
    - `packages/client/src/input/input-controller.test.ts`: give `setup()` a wheel sender that records `preventDefault`. Check that:
      - holding Q, E, the Left arrow, or the Right arrow on the fake clock turns the camera at the rate, and the key-down calls `preventDefault`
      - Q and the Left arrow held together turn at the rate of one key, and Q held with E keeps the heading
      - key repeats of a held Turn_Key are prevented and keep the rate
      - Alt+Left, Ctrl+Right, and Meta+Q keep their default action and do not turn
      - `blur` stops a held turn
      - a positive `deltaX` turns right and a negative one turns left, by `LOOK_RADIANS_PER_PIXEL` per Scroll_Pixel, in pixel, line, and page mode
      - a wheel with `ctrlKey`, a `deltaX` of 0 or a non-finite one, and a wheel with only `deltaY` leave the pose unchanged and do not call `preventDefault`. `preventDefault` is called exactly for the wheels that turn
      - a Shift+wheel that the browser reports as `deltaX` turns the camera
      - after a Turn_Key frame or a wheel turn, the hover pick runs on the next frame, at most once per frame, at the pointer or wheel position, and the tooltip follows the item under it or hides
      - with a focused Hall_View target and no item under the pointer, the tooltip moves to the target's projected position for the new heading
    - The existing tests of right-button Pointer_Look_Mode, the suppressed context menu, and the primary click stay unchanged
    - _Requirements: 13.5, 1.4, 1.5, 4.1, 4.2, 4.5, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 8.1, 8.2, 8.3, 10.6, 10.7_

  - [x]* 4.6 Write DOM tests for the browser event source
    - `packages/client/src/input/input-controller.dom.test.ts` with `// @vitest-environment happy-dom`, recording the handlers that `domInputSource` calls. Check that:
      - the canvas `wheel` listener is registered with `{ passive: false }` and removed by the cleanup function
      - a wheel on the canvas passes `deltaX`, `deltaMode`, `ctrlKey`, and the canvas-relative position, and its `preventDefault` reaches the DOM event
      - a wheel dispatched on content in `#hall-panel` or in `#overlay-root` reaches no handler and keeps its default action
      - `focusout` to an element outside the region, such as an Overlay_Panel after the Focus_Switch_Key, and the window `blur` both call `blur`
    - _Requirements: 4.4, 4.5, 5.8, 5.9, 5.11_

  - [x]* 4.7 Write a test for the page markup
    - `packages/client/test/page-markup.test.ts`: read `packages/client/index.html`, for example through the dynamic `node:fs/promises` import that the low-equipment preservation test uses, because the client has no Node types
    - Check that `overscroll-behavior: none` is set on `html, body` and on `#hall-canvas`, and not on `#overlay-root`
    - _Requirements: 7.1, 7.2, 7.4_

- [x] 5. List every way to turn in the Keyboard_Help
  - [x] 5.1 Add the Pointer_Entries to the Key_Map
    - `packages/client/src/input/key-map.ts`: add `PointerAction`, `PointerHelpEntry`, and the frozen `POINTER_HELP` of the design: "Look around" with "right-click and hold and move the mouse", and "Turn" with "scroll sideways with two fingers on a touchpad"
    - Widen `KeyboardHelpEntry.id` to `HallCommand | OverlayAction | PointerAction`. `keyBindings` and `keyboardHelp` still hold no Pointer_Entry
    - _Requirements: 9.5, 9.7, 9.8_

  - [x] 5.2 Render the Pointer_Entry group
    - `packages/client/src/overlays/KeyboardHelp.tsx`: after the key table and inside the same `<details>`, add a second `<table>` captioned "Pointer and touchpad". It has one row per `POINTER_HELP` entry, with the description in `<th scope="row">` and the gesture as plain text in a `<td>`, not inside `<kbd>`. Update the file header to mention the group
    - `packages/client/src/overlays/KeyboardHelp.test.ts`: scope the `listed` helper to the key table, the table captioned "Hall view keyboard commands", because the new group adds `tbody` rows. The helper's expectations stay unchanged
    - _Requirements: 9.5, 9.6, 9.9_

  - [x]* 5.3 Write DOM tests for the Keyboard_Help
    - `packages/client/src/overlays/KeyboardHelp.test.ts`. Check that:
      - the key table lists "Turn left" (Q, Left arrow), "Turn right" (E, Right arrow), "Step left" (A), and "Step right" (D)
      - "Turn left" and "Turn right" come directly after "Step right" and before "Look up"
      - the Pointer_Entry group comes after the key table, under its caption, with its two gestures
      - no `<kbd>` appears in the group
      - the axe check of the open Keyboard_Help, with the Pointer_Entries shown, reports no violations
    - `packages/client/src/input/key-map.test.ts`: `POINTER_HELP` holds the two entries, and neither a binding of `keyBindings` nor an entry of `keyboardHelp` has a pointer id
    - _Requirements: 13.6, 9.1, 9.2, 9.4, 9.5, 9.6, 9.7, 9.9_

- [x] 6. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 7. Record that the Overview_Map keeps its arrow keys
  - [x]* 7.1 Write a DOM test of the Overview_Map
    - `packages/client/src/overlays/OverviewMap.test.ts` with `// @vitest-environment happy-dom`
    - Mount `OverviewMap` with `overlayStore()` from `test/support/overlay-dom.ts` and the geometry of its open Data_Hall, inside an overlay root beside a `#hall-view` region. Wire the region and its canvas through `domInputSource` to an `InputController` and a `NavigationController` from `test/support/navigation-fakes.ts`
    - With the map focused, check that the Left and Right arrows move the target cursor (by the larger step with Shift, read from the map's polite live region) and do not call `onMove`, and that after the fake clock advances, the camera heading and position are unchanged
    - Check that Enter or Space then calls `onMove` with the cursor target, and that the map rendered with the pose after `turnBy` draws the camera marker at the `cameraMarkerPoints` of the new heading
    - _Requirements: 13.7, 10.3, 10.4, 10.11_

- [x] 8. Update the hall-view spec and the header comments
  - [x] 8.1 Amend the hall-view `requirements.md`
    - `.kiro/specs/hall-view/requirements.md`: reword Requirement 2, criterion 1 with the text that the design suggests, so the movement keys are W, A, S, D, the Up arrow, and the Down arrow
    - Append the Turn_Key criterion and the Sideways_Scroll criterion, in the design's wording, to Requirement 2 after its last criterion (criterion 12), so the criterion numbers that other specs cite stay the same
    - Keep the text of Requirement 9, criterion 9 unchanged
    - Update the "Additions to Confirm" paragraph to items 1 to 41, naming item 41 and the date 2026-11-30
    - Run `validate_spec_format` on the file and fix every error that it reports
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5_

  - [x] 8.2 Amend design choices 12 and 13 of the hall-view `design.md`
    - `.kiro/specs/hall-view/design.md`, design choice 12: drop "(or a configured look key)". Add the Sideways_Scroll paragraph of this spec's design: `deltaX` only, the sign, the `deltaMode` conversion, `LOOK_RADIANS_PER_PIXEL`, `preventDefault` only for wheels that turn, `ctrlKey` left to the browser, `deltaY` unused, the `{ passive: false }` listener, `overscroll-behavior: none` on the canvas and the page root, and `turnBy` as a separate method from `look`
    - Design choice 13: list the Movement_Keys and the Turn_Keys. State that the Turn_Keys are matched by `KeyboardEvent.code` so that Q and E stay beside W on every layout, as W, A, S, and D do, with the AZERTY note, and state their modifier and release rules
    - In design choice 13, reword the closing sentence about letters next to W, A, S, and D so that it explains the choice of Page Up, Page Down, and End without contradicting Q and E
    - _Requirements: 12.6, 12.7_

  - [x] 8.3 Add item 41 to the hall-view `decisions.md`
    - `.kiro/specs/hall-view/decisions.md`: add item 41, titled "(user decision)" and dated 2026-11-30, as this spec's design describes it. The item records:
      - the Turn_Keys with their rate of 90° per second and their matching by `code`
      - the change of the Left and Right arrows from stepping to turning, naming the criteria it supersedes: hall-view Requirement 2, criterion 1; design choice 13; and `low-equipment-not-visible` criterion 3.18
      - the Sideways_Scroll and the Keyboard_Help changes
      - that Requirement 9, criterion 9 still holds for a Keyboard_Help that holds Pointer_Entries
    - Update the introductory paragraph of the Additions to Confirm to name item 41
    - _Requirements: 12.4, 12.8_

  - [x] 8.4 Update the header comment of `key-map.ts`
    - `packages/client/src/input/key-map.ts`: describe the Turn_Keys, their matching by `KeyboardEvent.code`, and their modifier and release rules, and stop listing the Left and Right arrows among the movement keys
    - _Requirements: 12.9_

  - [x] 8.5 Update the header comment of `navigation-controller.ts`
    - `packages/client/src/navigation/navigation-controller.ts`: describe the held Turn_Keys with `TURN_KEY_RADIANS_PER_SECOND`, add `turnStep` to the list of pure steps, and describe `turnBy`
    - _Requirements: 12.10_

  - [x] 8.6 Update the header comment of `input-controller.ts`
    - `packages/client/src/input/input-controller.ts`: describe the Turn_Keys among the dispatched keys, and the Sideways_Scroll with its `preventDefault` and `ctrlKey` rules
    - _Requirements: 12.11_

- [x] 9. Final checkpoint - Run the Workspace_Checks
  - From the workspace root, run once each and without watch mode: `npm run build`, then `npm run typecheck`, `npm test`, and `npm run lint`. Fix every failure in the code of this change without weakening an assertion, and run the checks again until all four pass
  - Confirm with `git status` and `git diff --stat` that:
    - no file under `packages/backend/` changed
    - no `package.json` or `package-lock.json` changed
    - `packages/client/src/settings/settings.ts` is unchanged
    - no Fallback_View code was added or changed
    - `packages/client/test/support/low-equipment-baseline.json` was not re-recorded, so the Hall_Entrance, Benchmark_Walk, and `facePanel` baseline still applies
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 14.1, 11.1, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP: every new property, unit, and DOM test. Three test tasks are not optional, because the suite fails without them or later tests rely on them:
  - tasks 2.2 and 2.3 update the existing tests that this change deliberately reverses
  - task 5.2 scopes the `listed` helper of `KeyboardHelp.test.ts` to the key table
  - task 1.3 adds the shared test support
- Each property test implements one design property, runs at least 100 fast-check iterations, sits next to the source file it covers as `<name>.<topic>.property.test.ts`, and is tagged `Feature: turning-needs-right-button, Property {number}: {title}`. Property 5 is not a new test file: it is the updated key part of the low-equipment preservation test (task 2.3).
- DOM tests are `*.test.ts` files that opt into happy-dom with a `// @vitest-environment happy-dom` docblock, as the existing overlay tests do. Shared arbitraries and fakes live in `packages/client/test/support/`, and no non-test file under `src/` imports `vitest`, `fast-check`, `happy-dom`, or `axe-core`.
- Requirement 7, criterion 3 is a check by hand: swipe sideways with two fingers over the Hall_View_Canvas on macOS in Chrome, Edge, Firefox, and Safari, and confirm that the camera turns and the browser stays on the page. A person runs it after task 4.3; it is not a coding task.
- Requirement 13.8 names only `key-map.test.ts` and the preservation test as tests whose expectations change. Task 5.2 also changes the `listed` helper of `KeyboardHelp.test.ts`, which reads every `tbody tr` and would otherwise pick up the Pointer_Entry rows. The helper's expectations do not change.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.1"] },
    { "id": 2, "tasks": ["1.4", "1.5", "1.6", "2.2", "2.3", "2.4"] },
    { "id": 3, "tasks": ["2.5"] },
    { "id": 4, "tasks": ["3"] },
    { "id": 5, "tasks": ["4.1", "4.3", "5.1"] },
    { "id": 6, "tasks": ["4.2", "4.7", "5.2"] },
    { "id": 7, "tasks": ["4.4", "4.5", "4.6", "5.3"] },
    { "id": 8, "tasks": ["6"] },
    { "id": 9, "tasks": ["7.1", "8.1", "8.2", "8.3", "8.4", "8.5", "8.6"] },
    { "id": 10, "tasks": ["9"] }
  ]
}
```
