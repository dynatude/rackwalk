# Requirements Document

## Introduction

**Problem.** In the Hall_View, the only way to turn the camera is Pointer_Look_Mode: the User holds the right mouse button (`LOOK_BUTTON = 2` in `packages/client/src/input/input-controller.ts`) and moves the pointer. Most laptop touchpads cannot hold a right button down while moving. Touchpad Users can walk (W, A, S, D, and the arrow keys) and tilt the view (Page Up, Page Down, End), but they can only turn by jumping to Equipment with Tab, the comma key, or N. Keyboard-only Users cannot turn at all, although hall-view Requirement 9, criterion 1 asks for keyboard-only operation of movement. The Reference_Hardware is a laptop, and the "touch-first navigation" exclusion of the product context covers touchscreens, not touchpads. The Keyboard_Help does not mention the right-button look either, so mouse Users do not find it.

**Fix (user decisions, 2026-11-30).** This feature adds two ways to turn and documents all three:

- **Turn_Keys.** Q and the Left arrow turn the camera left, and E and the Right arrow turn it right, at 90° per second while held. They are matched by physical key, as W, A, S, and D are. The Left and Right arrows stop stepping sideways; A and D still step sideways.
- **Sideways_Scroll.** A sideways two-finger scroll over the Hall_View_Canvas turns the camera at the rate of the right-button look.
- **Keyboard_Help.** The Keyboard_Help lists the Turn_Keys, renames "Walk left" and "Walk right" to "Step left" and "Step right", and gains a group of Pointer_Entries for the right-button look and the Sideways_Scroll.

**Deliberate changes to existing behavior.** The Left and Right arrows change from stepping to turning. This supersedes, for those two keys only, hall-view Requirement 2, criterion 1, hall-view design choice 13, and criterion 3.18 of the `low-equipment-not-visible` bugfix (`.kiro/specs/low-equipment-not-visible/bugfix.md`), which kept every key of the keyboard map on its command. Every other key keeps its command.

**Out of scope.** The vertical scroll (`deltaY`) over the Hall_View_Canvas, new Rackwalk_Settings, touchscreens, the browser Pointer Lock API, the Fallback_View, and the Rackwalk_Backend. The edits to the hall-view spec files and the code comments that Requirement 12 lists belong to later tasks of this spec.

### Code facts this spec relies on

Checked against the code on 2026-11-30:

- `HALL_KEY_BINDINGS` in `packages/client/src/input/key-map.ts` binds `ArrowLeft` to `moveLeft` and `ArrowRight` to `moveRight` by `KeyboardEvent.code`, labelled "Left arrow" and "Right arrow". `COMMAND_DESCRIPTIONS` names `moveLeft` "Walk left" and `moveRight` "Walk right", so the Keyboard_Help lists "Walk left" with A and Left arrow, and "Walk right" with D and Right arrow.
- `keyBindings(focusSwitchKey)` puts the Focus_Switch_Key binding before every entry of `HALL_KEY_BINDINGS`. `matchKey` returns no command while Ctrl, Alt, or Meta is held. `movementOf` matches a release by `code`, and `lookOf` matches a release by `key`, both whatever the modifiers.
- `KeyboardHelpEntry.id` is `HallCommand | OverlayAction`, and `OverlayAction` is `"overlayMove" | "viewLayerToggle" | "goTo"`.
- `navigation-controller.ts` defines `LOOK_RADIANS_PER_PIXEL = 0.003`, `MAX_WALK_SECONDS = 0.25`, `LOOK_KEY_RADIANS_PER_SECOND = π/4`, and `wrapAngle`, which returns an angle in [−π, π). `lookStep` lowers the heading when the pointer moves right, so a right turn lowers the heading. `look(dx, dy)` acts only while Pointer_Look_Mode is active. `releaseAll()` releases the held Movement_Keys and Look_Keys.
- `InputController` calls `releaseAll()` and `endLook()` on `blur`. `domInputSource` sends `blur` when keyboard focus leaves the Hall_View_Focus_Region (`#hall-view`) and when the window loses focus. `focusSwitch()` itself releases nothing: a held key is released through the DOM `focusout` that follows the focus move to the Overlay_Panels.
- The Overview_Map handles the arrow keys in its own `onKeyDown` (`OverviewMap.tsx`), which calls `preventDefault` and `stopPropagation`, and the Overlay_Panels sit in `#overlay-root`, a column beside `#hall-view` (`packages/client/index.html`), outside the Hall_View_Focus_Region. Wheel events over the Overlay_Panels therefore never reach the Hall_View_Canvas.
- No wheel listener and no `overscroll-behavior` exists in `packages/client` today.
- Two existing tests pin the arrows to stepping: `packages/client/src/input/key-map.test.ts` (KeyQ giving no command, ArrowRight giving `moveRight`, and "Look up" directly after `moveRight` in the help list) and `packages/client/test/low-equipment-visible.preservation.property.test.ts` (`UNFIXED_BINDINGS` and `UNFIXED_COMMANDS`, checked in Keyboard_Help order).

### Choices made in these requirements

These details were not in the user's request and were chosen to match the existing code. Each can be changed in review.

1. A Turn_Key press ends a running animated camera move where it stands, as a Movement_Key press does (Requirement 1, criterion 10), and a Sideways_Scroll turn ends it as Pointer_Look_Mode movement does (Requirement 6, criterion 4).
2. The page root, as well as the Hall_View_Canvas, gets `overscroll-behavior: none` (Requirement 7, criterion 2). The user asked for the page root "if needed". It is needed: [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/overscroll-behavior) describes the property as acting on scroll containers, and a canvas is not one.
3. The Pointer_Entries form a separate group with its own caption, and their gestures are not marked up as keys (Requirement 9, criteria 5 and 6).
4. The Keyboard_Help keeps the key-table order, so "Turn left" and "Turn right" come directly after "Step right" (Requirement 9, criterion 4).
5. Hall-view Requirement 9, criterion 9 keeps its text, and the check is recorded in the hall-view decisions item (Requirement 12, criterion 4).
6. Design choice 12 drops its mention of "a configured look key", which neither the key map nor the Rackwalk_Settings hold (Requirement 12, criterion 6).

## Glossary

Shared terms, such as Hall_View, Pointer_Look_Mode, Keyboard_Help, Overlay_Panel, Focus_Switch_Key, Overview_Map, Navigation_Controller, Rackwalk_Client, Rackwalk_Settings, Benchmark_Walk, Hall_Entrance, and Fallback_View, are defined in `.kiro/steering/rackwalk-product.md`. The terms below are new in this spec.

- **Hall_View_Canvas**: The `<canvas>` element of the Hall_View (`#hall-canvas`), which takes the pointer events.
- **Hall_View_Focus_Region**: The element that holds the Hall_View_Canvas and the panel in Interactive_Mode and takes the key events (`#hall-view`). The Hall_View has keyboard focus while keyboard focus is in this element.
- **Key_Map**: The module `packages/client/src/input/key-map.ts`: the key table `HALL_KEY_BINDINGS`, the matchers `matchKey`, `movementOf`, and `lookOf`, and the Keyboard_Help list `keyboardHelp`.
- **Input_Controller**: The module `packages/client/src/input/input-controller.ts`: the class `InputController`, which dispatches the key, pointer, and wheel events of the Hall_View, and the browser event source `domInputSource`.
- **Movement_Key**: A key that walks or steps the camera while held: W and the Up arrow (forward), A (step left), S and the Down arrow (backward), and D (step right). Movement_Keys are matched by `KeyboardEvent.code`.
- **Look_Key**: Page Up and Page Down, which tilt the view while held, and End, which levels the view (bugfix `low-equipment-not-visible`).
- **Turn_Key**: A key that turns the camera while held: Q and the Left arrow (the left Turn_Keys) and E and the Right arrow (the right Turn_Keys), matched by the `KeyboardEvent.code` values `KeyQ`, `ArrowLeft`, `KeyE`, and `ArrowRight`.
- **Turn_Left**: To rotate the camera's heading about the vertical axis toward the camera's left side, the same way as moving the pointer left in Pointer_Look_Mode. A left turn raises the heading.
- **Turn_Right**: To rotate the camera's heading about the vertical axis toward the camera's right side, the same way as moving the pointer right in Pointer_Look_Mode. A right turn lowers the heading.
- **TURN_KEY_RADIANS_PER_SECOND**: The new constant in `navigation-controller.ts` for the turn rate of a held Turn_Key: π/2 radians (90°) per second.
- **LOOK_RADIANS_PER_PIXEL**: The existing constant in `navigation-controller.ts` for the camera turn per pixel of pointer movement in Pointer_Look_Mode: 0.003 radians.
- **MAX_WALK_SECONDS**: The existing constant in `navigation-controller.ts` for the longest time that one frame of a held key advances: 0.25 seconds.
- **Turn_Step**: The pure function that gives the camera pose after the held Turn_Keys have turned the camera for one frame.
- **Turn_Entry_Point**: The Navigation_Controller method that turns the heading by a given angle whether or not Pointer_Look_Mode is active, for example `turnBy(radians)`.
- **Sideways_Scroll**: A wheel event over the Hall_View_Canvas whose `deltaX` is not 0, such as a sideways two-finger swipe on a touchpad.
- **Scroll_Pixels**: The `deltaX` of a wheel event converted to CSS pixels by the event's `deltaMode`.
- **Pointer_Entry**: An entry of the Keyboard_Help that describes a pointer or touchpad gesture instead of a key.
- **Hall_View_Spec**: The hall-view spec files `.kiro/specs/hall-view/requirements.md`, `design.md`, and `decisions.md`.
- **Client_Test_Suite**: The Vitest tests of `@rackwalk/client`, run once by `npm test`.
- **Workspace_Checks**: The root commands `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint`.

## Requirements

### Requirement 1: Turn the camera with held Turn_Keys

**User Story:** As a User on a laptop touchpad or on the keyboard alone, I want to turn the camera with keys, so that I can look along any aisle without holding the right mouse button.

#### Acceptance Criteria

1. WHILE the Hall_View has keyboard focus, WHEN the User holds Q or the Left arrow, THE Navigation_Controller SHALL Turn_Left the camera at TURN_KEY_RADIANS_PER_SECOND.
2. WHILE the Hall_View has keyboard focus, WHEN the User holds E or the Right arrow, THE Navigation_Controller SHALL Turn_Right the camera at TURN_KEY_RADIANS_PER_SECOND.
3. THE Navigation_Controller SHALL define TURN_KEY_RADIANS_PER_SECOND in `navigation-controller.ts` as π/2 radians per second.
4. WHILE a left Turn_Key and a right Turn_Key are held together, THE Navigation_Controller SHALL keep the heading unchanged.
5. WHILE two Turn_Keys of the same direction are held together, THE Navigation_Controller SHALL turn the camera at TURN_KEY_RADIANS_PER_SECOND, the rate of one Turn_Key.
6. WHEN the Navigation_Controller turns the camera for one frame of held Turn_Keys, THE Navigation_Controller SHALL change the heading by TURN_KEY_RADIANS_PER_SECOND times the frame time, with the frame time capped at MAX_WALK_SECONDS and a negative or non-finite frame time counted as 0.
7. WHEN the Navigation_Controller turns the camera, THE Navigation_Controller SHALL wrap the new heading through `wrapAngle` into the interval [−π, π) and keep the camera position and the pitch unchanged.
8. WHILE a Movement_Key and a Turn_Key are held together, THE Navigation_Controller SHALL both walk and turn the camera in each frame.
9. WHILE Page Up or Page Down and a Turn_Key are held together, THE Navigation_Controller SHALL both tilt and turn the camera in each frame.
10. WHEN the User presses a Turn_Key while an animated camera move runs, THE Navigation_Controller SHALL end the move at the pose of its last frame and turn the camera from that pose, as a Movement_Key press does.
11. WHERE the operating system or the Rackwalk_Settings request reduced motion, THE Navigation_Controller SHALL turn the camera for held Turn_Keys at the same rate as without reduced motion.
12. THE Navigation_Controller SHALL compute the turn of each frame through a pure Turn_Step function of the pose, the held turn directions, and the frame time, which returns the given pose object when no turn applies.

### Requirement 2: Match the Turn_Keys by physical key

**User Story:** As a User of any keyboard layout, I want the turn keys to sit beside the movement keys, so that I can walk and turn with one hand on every layout.

#### Acceptance Criteria

1. THE Key_Map SHALL bind a turn-left command to the `KeyboardEvent.code` values `KeyQ` and `ArrowLeft`, labelled "Q" and "Left arrow", and a turn-right command to `KeyE` and `ArrowRight`, labelled "E" and "Right arrow", with Shift ignored.
2. THE Key_Map SHALL place the Turn_Key bindings in `HALL_KEY_BINDINGS` directly after the Movement_Key bindings and before every binding matched by `KeyboardEvent.key`.
3. IF a keyboard layout makes the `KeyQ` or `KeyE` key produce the character of a command matched by `KeyboardEvent.key`, THEN THE Key_Map SHALL give the turn command of that physical key, except where that character is the Focus_Switch_Key.
4. WHEN a key event matches the configured Focus_Switch_Key, THE Key_Map SHALL give the Focus_Switch_Key command before checking the Turn_Key bindings.
5. IF Ctrl, Alt, or Meta is held when the User presses a Turn_Key, THEN THE Key_Map SHALL give no command, so that the Input_Controller starts no turn and keeps the key's default action, such as Alt+Left going back in the browser.
6. WHEN the User releases a Turn_Key, THE Key_Map SHALL give that key's turn direction by its `KeyboardEvent.code`, whatever modifiers are held.
7. WHEN the User presses the `KeyQ` key on a layout where that key produces another character, such as "a" on AZERTY, THE Key_Map SHALL give the turn-left command.
8. THE Key_Map SHALL give no movement direction through `movementOf` and no look direction through `lookOf` for a Turn_Key.

### Requirement 3: The Left and Right arrows turn instead of stepping

**User Story:** As a keyboard User, I want the Left and Right arrows to turn the camera, so that the arrow keys walk and turn the way they do in most first-person views.

#### Acceptance Criteria

1. THE Key_Map SHALL bind the Left arrow and the Right arrow to the turn commands only, and to no movement command.
2. WHILE the Hall_View has keyboard focus, WHEN the User holds A or D, THE Navigation_Controller SHALL step the camera left or right at the walking speed set in the Rackwalk_Settings, as before this change.
3. WHILE the Hall_View has keyboard focus, WHEN the User holds W or the Up arrow, or S or the Down arrow, THE Navigation_Controller SHALL walk the camera forward or backward at the walking speed set in the Rackwalk_Settings, as before this change.

### Requirement 4: Key presses, key repeats, and stopping held turns

**User Story:** As a User, I want a turn to stop whenever I let go of the key or leave the hall, so that the camera never keeps spinning on its own.

#### Acceptance Criteria

1. WHEN the Input_Controller starts a turn for a Turn_Key press, THE Input_Controller SHALL call `preventDefault` on the key event, so that the Left and Right arrows do not scroll the page.
2. WHILE the User holds a Turn_Key, WHEN the browser sends key repeats of that key, THE Input_Controller SHALL call `preventDefault` on each repeat and keep the turn rate unchanged.
3. WHEN the User releases a Turn_Key, THE Navigation_Controller SHALL stop the turn in that key's direction.
4. WHEN keyboard focus leaves the Hall_View_Focus_Region, including when the Focus_Switch_Key moves keyboard focus to the Overlay_Panels, THE Input_Controller SHALL release every held Turn_Key.
5. WHEN the browser window loses focus, THE Input_Controller SHALL release every held Turn_Key.
6. WHEN `releaseAll` is called, THE Navigation_Controller SHALL release every held Turn_Key together with every held Movement_Key and Look_Key.
7. WHEN the Input_Controller or the Navigation_Controller is disposed, THE Navigation_Controller SHALL stop every held turn.

### Requirement 5: Turn the camera with a Sideways_Scroll

**User Story:** As a User on a laptop touchpad, I want a sideways two-finger scroll over the hall to turn the camera, so that I can look around without a right mouse button.

#### Acceptance Criteria

1. WHEN a wheel event without `ctrlKey` arrives at the Hall_View_Canvas with a finite `deltaX` other than 0, THE Input_Controller SHALL turn the camera by LOOK_RADIANS_PER_PIXEL times the event's Scroll_Pixels, as Turn_Right for a positive `deltaX` and as Turn_Left for a negative `deltaX`.
2. THE Input_Controller SHALL compute the Scroll_Pixels of a wheel event from its `deltaX` by its `deltaMode`: `deltaX` itself for `DOM_DELTA_PIXEL` (0), `deltaX` times 16 for `DOM_DELTA_LINE` (1), and `deltaX` times the width of the Hall_View_Canvas in CSS pixels for `DOM_DELTA_PAGE` (2).
3. WHEN a wheel event turns the camera, THE Input_Controller SHALL call `preventDefault` on that wheel event.
4. IF a wheel event has `ctrlKey` set, such as a touchpad pinch, THEN THE Input_Controller SHALL leave the camera unchanged and leave the event's default action in place.
5. IF a wheel event's `deltaX` is 0 or not finite, THEN THE Input_Controller SHALL leave the camera unchanged and leave the event's default action in place.
6. WHEN a wheel event has a `deltaY` other than 0, THE Input_Controller SHALL leave the `deltaY` unused, so that the `deltaY` changes neither the heading, the pitch, nor the camera position.
7. WHERE the browser reports Shift with a mouse wheel as `deltaX`, THE Input_Controller SHALL turn the camera for that wheel event as criterion 1 states.
8. THE Input_Controller SHALL register the wheel listener on the Hall_View_Canvas in `domInputSource`'s `listen` with `{ passive: false }`, and SHALL remove the wheel listener together with the other listeners.
9. THE Input_Controller SHALL receive wheel events through the `InputEventSource` interface, so that tests drive the Sideways_Scroll without a DOM.
10. WHEN a Sideways_Scroll turns the camera, THE Navigation_Controller SHALL apply the turn at once, without an animated move, whether or not reduced motion is requested.
11. WHEN the User scrolls over an Overlay_Panel or over the content of a Front_Panel or Rear_Panel in Interactive_Mode, THE Rackwalk_Client SHALL keep the scroll's default action and leave the camera unchanged.

### Requirement 6: A Turn_Entry_Point outside Pointer_Look_Mode

**User Story:** As a developer, I want a turn method separate from the pointer look, so that the Sideways_Scroll turns the camera without faking a Pointer_Look_Mode movement.

#### Acceptance Criteria

1. THE Navigation_Controller SHALL offer a Turn_Entry_Point that turns the heading by a given angle whether or not Pointer_Look_Mode is active.
2. THE Navigation_Controller SHALL keep `look(dx, dy)` acting only while Pointer_Look_Mode is active.
3. WHEN the Turn_Entry_Point is called, THE Navigation_Controller SHALL wrap the new heading through `wrapAngle` and keep the camera position and the pitch unchanged.
4. WHEN the Turn_Entry_Point is called while an animated camera move runs, THE Navigation_Controller SHALL end the move at its current pose and turn the camera from that pose, as `look(dx, dy)` does in Pointer_Look_Mode.
5. IF the Turn_Entry_Point is called with 0 or a non-finite angle, THEN THE Navigation_Controller SHALL keep the pose unchanged and notify no pose listener.
6. THE Navigation_Controller SHALL turn the heading through the Turn_Entry_Point for a Sideways_Scroll of p Scroll_Pixels by the same angle as `lookStep` turns the heading for a Pointer_Look_Mode movement of p pixels.

### Requirement 7: Keep the browser on the page during a sideways swipe

**User Story:** As a User on a Mac touchpad, I want a sideways swipe over the hall to turn the camera and not to go back or forward in the browser, so that I do not leave Rackwalk by accident.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL set `overscroll-behavior: none` on the Hall_View_Canvas.
2. THE Rackwalk_Client SHALL set `overscroll-behavior: none` on the page root (the `html` and `body` elements), because the Hall_View_Canvas is not a scroll container.
3. WHEN the User swipes sideways with two fingers over the Hall_View_Canvas in a supported browser on macOS, THE Rackwalk_Client SHALL turn the camera and keep the browser on the Rackwalk page, as checked by hand in Chrome, Edge, Firefox, and Safari.
4. WHEN the User scrolls the Overlay_Panels, THE Rackwalk_Client SHALL scroll them as before this change.

### Requirement 8: Hover pick and tooltip after a turn

**User Story:** As a mouse or touchpad User, I want the tooltip to follow what is under the pointer after I turn, so that the tooltip never names an item that is no longer under the pointer.

#### Acceptance Criteria

1. WHEN a Turn_Key or a Sideways_Scroll turns the camera while the pointer rests over the Hall_View_Canvas and Pointer_Look_Mode is not active, THE Input_Controller SHALL pick the Hall_Item under the pointer on the next animation frame, at most once per frame, and show the tooltip of that Hall_Item, or hide the pointer's tooltip when the pointer points at no Hall_Item.
2. WHEN a wheel event turns the camera, THE Input_Controller SHALL use the event's position over the Hall_View_Canvas as the pointer position for the pick of criterion 1.
3. WHEN the camera turns while a Hall_View target has keyboard focus and the pointer points at no Hall_Item, THE Input_Controller SHALL show the tooltip of the focused target at the target's position projected for the new heading.

### Requirement 9: Keyboard_Help entries for turning and pointer gestures

**User Story:** As a User, I want the Keyboard_Help to list every way to turn, so that I find the turn keys, the right-button look, and the touchpad turn.

#### Acceptance Criteria

1. THE Keyboard_Help SHALL list "Turn left" with the keys Q and Left arrow, and "Turn right" with the keys E and Right arrow.
2. THE Keyboard_Help SHALL list "Step left" with the key A only, and "Step right" with the key D only, in place of "Walk left" and "Walk right".
3. THE Keyboard_Help SHALL list "Walk forward" with the keys W and Up arrow, and "Walk backward" with the keys S and Down arrow, as before this change.
4. THE Keyboard_Help SHALL list the key entries in the order of the key table, with "Turn left" and "Turn right" directly after "Step right" and directly before "Look up".
5. THE Keyboard_Help SHALL show, after the key entries, a group of Pointer_Entries under a caption or heading of the group's own: "Look around" with the gesture "right-click and hold and move the mouse", and "Turn" with the gesture "scroll sideways with two fingers on a touchpad".
6. THE Keyboard_Help SHALL show the gesture of each Pointer_Entry as text that is not marked up as a key.
7. THE Key_Map SHALL extend the `KeyboardHelpEntry` id type with a pointer action type, so that each Keyboard_Help entry is identified as a Hall_View command, an overlay action, or a pointer action, and SHALL hold no key binding for a Pointer_Entry.
8. THE Key_Map SHALL build the key entries of the Keyboard_Help from the key table, as before this change.
9. WHEN the Keyboard_Help is open with the Pointer_Entries shown, THE Keyboard_Help SHALL pass the axe accessibility check of `KeyboardHelp.test.ts` with no violations.

### Requirement 10: Preservation of keys and pointer input

**User Story:** As a User, I want every other key and the right-button look to work as before, so that the new turning does not break what I already use.

#### Acceptance Criteria

1. WHEN the User presses any key of the hall-view keyboard map other than the Left arrow and the Right arrow, THE Key_Map SHALL give the same command as before this change, under the same Shift, Ctrl, Alt, and Meta rules: W and the Up arrow walk forward, A steps left, S and the Down arrow walk backward, D steps right, Page Up and Page Down tilt, End levels the view, Enter selects, Space toggles Interactive_Mode, Escape leaves Interactive_Mode or clears the selection, C clears the selection, Tab and Shift+Tab move keyboard focus, the comma faces the other panel, N is the Next_Issue_Control, and M opens the Overview_Map.
2. WHEN the User presses the configured Focus_Switch_Key, THE Key_Map SHALL give the Focus_Switch_Key command before every other binding, the Turn_Key bindings included.
3. WHILE the Overview_Map has keyboard focus, WHEN the User presses an arrow key, THE Overview_Map SHALL move the Overview_Map's target cursor, by the larger step while Shift is held, and leave the camera heading and position unchanged.
4. WHILE the Overview_Map has keyboard focus, WHEN the User presses Enter or Space, THE Overview_Map SHALL move the camera to the target cursor as before this change.
5. WHILE Pointer_Look_Mode is active, WHEN the User moves the pointer, THE Navigation_Controller SHALL turn the heading and tilt the pitch by LOOK_RADIANS_PER_PIXEL per pixel as before this change, with the pitch within ±`PITCH_LIMIT`.
6. THE Input_Controller SHALL keep entering Pointer_Look_Mode while the right mouse button is held, without the browser Pointer Lock API, and keep suppressing the context menu of the Hall_View_Canvas.
7. WHEN the User clicks the Hall_View_Canvas with the primary button, THE Input_Controller SHALL pick, select, and enter Interactive_Mode as before this change.
8. WHILE the Hall_View has keyboard focus, WHEN the User holds Page Up or Page Down, THE Navigation_Controller SHALL tilt the view at `LOOK_KEY_RADIANS_PER_SECOND` within ±`PITCH_LIMIT`, as before this change.
9. WHILE the Hall_View has keyboard focus, WHEN the User presses End, THE Navigation_Controller SHALL level the view, as before this change.
10. WHEN the User walks after a turn, THE Navigation_Controller SHALL walk along the new heading at the walking speed and keep the camera within the Walkable_Area, as before this change.
11. WHEN the camera turns, THE Overview_Map SHALL show the camera marker along the new heading.

### Requirement 11: Preservation of camera moves, settings, other views, and the backend

**User Story:** As a maintainer, I want the change confined to turning, so that camera moves, settings, the Fallback_View, and the backend stay as they are.

#### Acceptance Criteria

1. THE Rackwalk_Client SHALL keep the Rackwalk_Settings to the fields `walkingSpeed`, `reducedMotion`, `focusSwitchKey`, `componentDrawDistance`, `viewLayersOn`, and `reducedDetailMode`, with the same ranges, defaults, and stored format as before this change.
2. WHERE the operating system or the Rackwalk_Settings request reduced motion, THE Navigation_Controller SHALL replace animated camera moves with instant moves, as before this change.
3. WHERE the operating system or the Rackwalk_Settings request reduced motion, THE Navigation_Controller SHALL apply held walking, held tilting, and held turning at the rates that apply without reduced motion.
4. WHEN a Data_Hall opens, THE Navigation_Controller SHALL place the camera at the Hall_Entrance with the same position and heading, level, as before this change.
5. WHEN the Benchmark_Walk is built for a Data_Hall, THE Rackwalk_Client SHALL give the same poses as before this change, level and facing along the path.
6. WHEN the Navigation_Controller faces a panel for the Go_To_Control, a search result, the Next_Issue_Control, the Rear_Panel control of the details, Tab, or the face-the-other-panel key, THE Navigation_Controller SHALL move the camera to the same pose that `facePanel` gave before this change.
7. THE Rackwalk_Client SHALL keep the Fallback_View unchanged.
8. THE Rackwalk_Backend SHALL keep every file under `packages/backend` and every response unchanged.
9. THE Rackwalk_Client SHALL add no dependency to any `package.json` of the workspace.

### Requirement 12: Spec documents and code comments

**User Story:** As a maintainer, I want the hall-view spec and the code comments to describe the new turning, so that the documents and the code agree.

#### Acceptance Criteria

1. THE Hall_View_Spec SHALL amend hall-view Requirement 2, criterion 1 so that the movement keys are W, A, S, D, the Up arrow, and the Down arrow, moving the camera forward (W, Up arrow), left (A), backward (S, Down arrow), or right (D).
2. THE Hall_View_Spec SHALL add to hall-view Requirement 2 an EARS criterion for the Turn_Keys: while the Hall_View has keyboard focus, holding Q or the Left arrow turns the camera left, and holding E or the Right arrow turns the camera right, at 90 degrees per second.
3. THE Hall_View_Spec SHALL add to hall-view Requirement 2 an EARS criterion for the Sideways_Scroll: a sideways scroll over the Hall_View turns the camera in the direction of the scroll.
4. THE Hall_View_Spec SHALL keep the text of hall-view Requirement 9, criterion 9, which names the keys that the Keyboard_Help lists at the least and excludes no other entry, and SHALL record in the new decisions item that the criterion still holds for a Keyboard_Help that holds Pointer_Entries.
5. THE Hall_View_Spec SHALL update the "Additions to Confirm" paragraph of `requirements.md` to name the new decisions items and the date 2026-11-30.
6. THE Hall_View_Spec SHALL update design choice 12 to describe the Sideways_Scroll (the `deltaX` only, the sign, the `deltaMode` conversion, LOOK_RADIANS_PER_PIXEL, the `preventDefault` rule, the `ctrlKey` rule, the unused `deltaY`, the `{ passive: false }` listener, `overscroll-behavior`, and the Turn_Entry_Point separate from `look`), and SHALL drop the mention of "a configured look key", which the code does not have.
7. THE Hall_View_Spec SHALL update design choice 13 to list the Movement_Keys and the Turn_Keys, state that the Turn_Keys are matched by `KeyboardEvent.code` because Q and E sit beside W in the left-hand key cluster and matching by `code` keeps them there on every layout, as for W, A, S, and D (on AZERTY the character "q" is on the A key, which steps left), state the modifier and release rules of the Turn_Keys, and reword the closing sentence about letters next to W, A, S, and D so that the sentence explains the choice of the Look_Keys without contradicting Q and E.
8. THE Hall_View_Spec SHALL add to `decisions.md` new items, numbered from 41 and titled "(user decision)" with the date 2026-11-30, that record the Turn_Keys with their rate and their matching by `code`, the change of the Left and Right arrows from stepping to turning with the criteria that the change supersedes (hall-view Requirement 2, criterion 1, design choice 13, and `low-equipment-not-visible` criterion 3.18), the Sideways_Scroll, and the Keyboard_Help changes, and SHALL update the introductory paragraph of the Additions to Confirm to name the new items.
9. THE Key_Map SHALL describe in the header comment of `key-map.ts` the Turn_Keys, their matching by `KeyboardEvent.code`, and their modifier and release rules, and SHALL no longer list the Left and Right arrows among the movement keys there.
10. THE Navigation_Controller SHALL describe in the header comment of `navigation-controller.ts` the held Turn_Keys with TURN_KEY_RADIANS_PER_SECOND, the Turn_Step among the pure steps, and the Turn_Entry_Point.
11. THE Input_Controller SHALL describe in the header comment of `input-controller.ts` the Turn_Keys among the dispatched keys and the Sideways_Scroll with its `preventDefault` and `ctrlKey` rules.

### Requirement 13: Tests

**User Story:** As a maintainer, I want tests for the turning and for the unchanged behavior, so that a later change cannot break either without a failing test.

#### Acceptance Criteria

1. THE Client_Test_Suite SHALL include fast-check property tests of the Turn_Step, each run at least 100 times and tagged with the property of this spec's design that the test validates, in the form "Feature: turning-needs-right-button, Property N: <title>", that check that the heading changes by TURN_KEY_RADIANS_PER_SECOND times the frame time capped at MAX_WALK_SECONDS and wraps into [−π, π), that the position and the pitch stay unchanged, and that opposite Turn_Keys cancel out.
2. THE Client_Test_Suite SHALL include a fast-check property test of the Turn_Entry_Point, run at least 100 times and tagged in the same form, that checks that the Turn_Entry_Point changes the heading only, wraps the heading, and turns by the same angle as `lookStep` for the same number of pixels.
3. THE Client_Test_Suite SHALL include Navigation_Controller tests on a fake clock that check the turn rate of held Turn_Keys, turning combined with walking and with tilting, the stop on release and on `releaseAll`, the end of an animated move on a Turn_Key press, the same rate under reduced motion, the Turn_Entry_Point outside Pointer_Look_Mode, and `look(dx, dy)` doing nothing outside Pointer_Look_Mode.
4. THE Client_Test_Suite SHALL include Key_Map tests that check that Q, E, the Left arrow, and the Right arrow give the turn commands, that A and D still give the step commands, that Ctrl, Alt, and Meta block the turn commands, that the release of a Turn_Key gives its direction whatever modifiers are held, and that matching uses the physical key, with `KeyQ` producing "a" giving turn-left and `KeyA` producing "q" giving step-left.
5. THE Client_Test_Suite SHALL include Input_Controller tests that check that a `deltaX` turns the camera with the sign of Requirement 5, criterion 1, that each `deltaMode` is converted as Requirement 5, criterion 2 states, that wheel events with `ctrlKey` and the `deltaY` are ignored, that `preventDefault` is called exactly for the wheel events that turn the camera, that key repeats of a held Turn_Key keep the rate, that Alt+Left keeps its default action, that window blur and focus leaving the Hall_View_Focus_Region stop held turns, and that the hover pick of Requirement 8 runs after a turn.
6. THE Client_Test_Suite SHALL include KeyboardHelp tests that check the "Turn left", "Turn right", "Step left", and "Step right" entries with their keys, the group of Pointer_Entries with its two gestures, the gestures not marked up as keys, and the axe check with no violations.
7. THE Client_Test_Suite SHALL include a DOM test of the Overview_Map that checks that the Left and Right arrows move the target cursor while the Overview_Map has keyboard focus and leave the camera heading unchanged.
8. THE Client_Test_Suite SHALL update only those expectations of existing tests that this change deliberately reverses: in `key-map.test.ts`, the `KeyQ` press that gave no command, the Right arrow that gave the step-right command, and "Look up" directly after the step-right entry; in `test/low-equipment-visible.preservation.property.test.ts`, the Left and Right arrow entries of `UNFIXED_BINDINGS` and `UNFIXED_COMMANDS`, with a comment that cites this spec; and every other expectation of those tests unchanged.
9. THE Client_Test_Suite SHALL place each unit and property test next to the source file that the test covers, shared test helpers and fast-check arbitraries in `test/support/`, and no `vitest` or `fast-check` import in a file under `src/` that is not a test file, as `.kiro/steering/rackwalk-tech.md` states.

### Requirement 14: Workspace checks

**User Story:** As a maintainer, I want the whole workspace to build and pass its checks, so that the change is ready to merge.

#### Acceptance Criteria

1. WHEN the change is complete, THE Workspace_Checks SHALL pass: `npm run build`, then `npm run typecheck`, `npm test`, and `npm run lint`, each run once from the workspace root without watch mode.
