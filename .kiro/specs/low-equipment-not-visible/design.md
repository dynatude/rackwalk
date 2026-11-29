# Low Equipment Not Visible Bugfix Design

## Overview

Equipment in low Rack_Slots is not visible in the Hall_View. In the reported case, the Data_Hall `aws-demo:us-east-1`, the Hall_View shows the VM_Rack but none of its 2 VM_Servers, although the client hall state holds them and the Health_Summary counts them. The bug is provider-neutral: it hides the Equipment in the low Rack_Slots of any Rack, of any Rack_Kind, in any Data_Hall.

The exploration test (task 1) confirmed the cause. The draw path works, and the VM_Servers lie below the camera's view. They sit in Rack_Slots 1 and 2, 0 to 0.10 m above the floor. The camera has a fixed eye height of 1.6 m, no pitch, and a 60° vertical field of view. The 1.2 m aisles stop it at most about 1.2 m from a Rack face, from where the lowest height in view is about 0.91 m. The moves that face a panel (Go_To_Control, search results, the Next_Issue_Control, the face-the-other-panel key, Tab) stand 0.6 m from the face, where the lowest height in view is about 1.25 m.

The fix has two parts, both user decisions:

1. **3.0 m aisles.** One default in `placeHall` widens every aisle along a Rack face, the end aisles included, from 1.2 m to 3.0 m. The User can then walk back to about 2.8 m from the face, where the level view reaches the floor. Every position that the hall geometry derives from the aisle width moves with it, and everything placed relative to a Rack stays the same.
2. **Camera pitch.** The Navigation_Controller gains a pitch, clamped to ±60°. Vertical pointer movement in Pointer_Look_Mode and two look keys tilt the view, a third key levels it, and `facePanel` aims every panel-facing move at the centre of the target panel.

The Rackwalk_Backend and the Layout_Mapper are unchanged, and the Interaction_Distance stays 3 m.

## Glossary

- **Bug_Condition (C)**: An Equipment item and a face of its Rack for which either no reachable level pose in that face's aisle shows the item whole (C_a), or the pose that `facePanel` gives for the item's panel on that face does not show the panel (C_b). Defined below.
- **Property (P)**: After the fix, `dMax ≥ 2.8 m` for every Rack face, so the level view from the farthest walkable pose shows the whole face (Property 1a), and every `facePanel` pose is walkable, within Interaction_Distance, pitched within the clamp, and shows its panel (Property 1b).
- **Preservation**: Everything placed relative to a Rack, Rack order, Row facing, the cross aisle, the backend, the hall-view geometry properties, the keyboard map, and every view result of a level camera stay the same. Only the Row positions, what derives from them, and the new pitch change.
- **Rack face aisle**: The `AisleSegment` (`packages/client/src/geometry/place-hall.ts`) along a face of a Row: the Row's `frontAisle` for front faces, its `rearAisle` for rear faces.
- **Pitch**: The new `Pose.pitch`, in radians: 0 is level, positive looks up, negative looks down. Always within ±`PITCH_LIMIT`.
- **PITCH_LIMIT**: π / 3 (60°), the new constant beside `Pose` in `place-hall.ts`, with `clampPitch(p)`.
- **Look keys**: Page Up (look up), Page Down (look down), and End (level the view), new commands of the hall-view keyboard map.
- **dMax(g, rack, face)**: The largest distance `d`, at most Interaction_Distance (3 m, `INTERACTION_DISTANCE` in `navigation/face-panel.ts`), such that the floor point `face.center + d × face.normal` lies in the Walkable_Area (`isWalkable`) and in the Rack face aisle. With aisle width `a` it equals `min(a, 3)`, because the aisle ends at the facing Row's footprint or at the wall.
- **lowestVisible(d, pitch)**: `EYE_HEIGHT + d × tan(pitch − HALL_FOV_Y / 2)`, the lowest height on a Rack face that a camera with that pitch sees from horizontal distance `d`; minus infinity at pitch −60°. At pitch 0 it is `1.6 − d × tan 30°`: about 1.254 m at d = 0.6 m, 0.907 m at d = 1.2 m, 0.734 m at d = 1.5 m, and below 0 for d ≥ 1.6 / tan 30° ≈ 2.771 m.
- **Farthest walkable pose**: The level camera pose at eye height on the floor point at `dMax` in front of the face centre, heading along the reverse of the face normal.
- **panelInView(camera, panel)**: The centre of the panel lies in the view (`isPointInView`) and the camera can show the panel (`canShowFace`), both from the reference model in `packages/client/test/support/arb/geometry.ts`.
- **DEFAULT_AISLE_WIDTH**: The new named constant in `place-hall.ts`, 3.0 m, which becomes `DEFAULT_GEOMETRY_OPTIONS.aisleWidth`. `MIN_AISLE_WIDTH` stays 1.2 m.
- **Low-equipment hall**: A Data_Hall whose every Equipment item starts below 0.9 m, of any Rack_Kind of `GEOMETRY_RACK_KINDS` and any Rack_Slot count from 1 to 48. It replaces the AWS-shaped hall of the first revision; the reported case is one such hall.

## Bug Details

### Bug Condition

The bug manifests for every Equipment item in a low Rack_Slot of any Rack, in any hall laid out with the default geometry options. It shows as an empty Rack in halls whose Racks hold Equipment only in low Rack_Slots, such as sparse AWS and Azure halls, and as moves to a panel that show nothing of the panel.

**Formal Specification:**
```
FUNCTION dMax(g, rack, face)
  INPUT: g: HallGeometry, rack: RackPlacement, face: PanelFace
  OUTPUT: metres
  aisle ← (face = front) ? g.rows[rack.row].frontAisle.rect : g.rows[rack.row].rearAisle.rect
  RETURN max { d IN (0, INTERACTION_DISTANCE] :
               isWalkable(g, P(d)) AND P(d) IN aisle
               WHERE P(d) = floor(rack.face(face).center + d × rack.face(face).normal) }
END FUNCTION

FUNCTION lowestVisible(d, pitch)
  RETURN EYE_HEIGHT + d × tan(pitch − HALL_FOV_Y / 2)    // 1.6 − d × tan 30° when level
END FUNCTION

FUNCTION panelInView(camera, panel)
  RETURN isPointInView(camera, panel.center) AND canShowFace(camera, panel)
END FUNCTION

FUNCTION isBugCondition(X)
  INPUT: X = (g: HallGeometry, e: placed Equipment item, face: PanelFace)
  OUTPUT: boolean
  rack  ← g.racks[e.rack]
  panel ← (face = front) ? e.frontFace : e.rearFace
  pose  ← facePanel(g, e, face)
  C_a   ← e.box.min.y < lowestVisible(dMax(g, rack, face), 0)
  C_b   ← NOT panelInView(hallCamera(pose), panel)
  RETURN C_a OR C_b
END FUNCTION
```

On the unfixed code `dMax = 1.2 m` for every Rack face, so C_a holds for every item that starts below 0.907 m. `facePanel` stands at `min(a / 2, 1.5) = 0.6 m` from the face, level, so C_b holds for every item whose panel lies wholly below about 1.254 m. In a 40-slot VM_Rack (0.05 m per Rack_Slot) C_a holds for Rack_Slots 1 to 19 and C_b for Rack_Slots 1 to 25. In a 20-slot Host_Rack (0.10 m per Rack_Slot) C_a holds for Rack_Slots 1 to 10 and C_b for Rack_Slots 1 to 12.

### Examples

- Reported case: VM_Servers `aws-demo:arn:aws:ec2:us-east-1:123456789012:instance/i-0abc1234def567890` and its neighbour in Rack_Slots 1 and 2 (0 to 0.10 m). From the farthest walkable pose, 1.2 m from the front face, the lowest height in view is 0.907 m, so the front and rear views show an empty VM_Rack. Go_To on either VM_Server stands 0.6 m from the face, level, and shows nothing of it. Expected: from about 2.8 m both VM_Servers show their plates, Status_LEDs, VM_Markers, and front Power_Indicators, and Go_To stands 1.5 m from the face pitched about −46° and shows the panel at the centre of the view.
- Shrunk counterexample of task 1: one Running, Healthy VM in Rack_Slot 1, entities in the first response, camera 1.1 m from the face.
- Simulated hall: a full VM_Rack hides Rack_Slots 1 to 18 and part of Rack_Slot 19 from every point of its aisles, and Next_Issue on a Critical VM_Server in Rack_Slot 5 shows nothing of it. Expected: all 40 Rack_Slots in view from about 2.8 m, and the Next_Issue pose shows the VM_Server.
- Edge: a 1-slot Rack (one Rack_Slot 2.0 m tall). Its single item starts at 0 m and is never in view whole before the fix. After the fix it is in view whole from the farthest walkable pose, and `facePanel` aims at its centre at 1.0 m (pitch about −22°).
- Edge: an explicit 1.2 m aisle. `facePanel` stands 0.6 m from the face. For the lowest panel centre (about 0.02 m, Rack_Slot 1 of 48) the aim would be −69°, so the pitch is clamped to −60°, and the panel still lies in the view, whose lower edge is then straight down.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- Rack size (0.6 × 1.2 × 2.0 m), Rack_Slot heights `2.0 / slotCount`, Rack order along each Row, Row facing alternation, and the cross aisle (2.4 m, between the two columns) (3.6).
- Equipment, Component, Status_LED, VM_Marker, Power_Indicator, and label instance data relative to its Rack, for simulated halls and for Equipment of other Extensions (3.1, 3.5).
- Unresolved or out-of-view Equipment stays undrawn (3.2).
- Racks, Rack_Beacons, and the Health_Summary draw as before, at the new Row positions (3.3).
- The backend hall response, and all backend code (3.4).
- The Rack_Beacon sight-line property, hall-view Property 2, from level viewpoints (3.7).
- The Hall_Entrance on the cross aisle, every aisle reachable, and `clampToWalkable` exact (3.8).
- `facePanel` poses in the Walkable_Area within Interaction_Distance, on the panel's normal through the centre of the Equipment item (3.9).
- The Benchmark_Walk as hall-view defines it, level and facing along the path, with the rear-aisle leg within Interaction_Distance of the Rear_Panels (3.10).
- The Overview_Map shows every Rack, and its camera marker depends on the position and heading only (3.11).
- `placeHall` with an explicit `aisleWidth` gives the same geometry as before, with widths below 1.2 m raised to 1.2 m (3.12).
- Opening a Data_Hall puts the camera at the Hall_Entrance, level (3.13).
- A level camera gives the same frustum, culls, draw sets, pointer rays, picks, and tooltip projection as before (3.14).
- Walking, the Overview_Map click, and horizontal pointer movement move and turn as before, keeping the pitch (3.15).
- The clamp after a Layout change keeps the heading and the pitch (3.16).
- Reduced motion makes camera moves instant, including their pitch change (3.17).
- Every key of the hall-view keyboard map and the Focus_Switch_Key keeps its command (3.18).

**Scope:** Every input where isBugCondition is false keeps its drawing. This covers Equipment in high Rack_Slots seen from a level pose within 1.2 m of its Rack face, every call of `placeHall` with an explicit `aisleWidth`, every level camera, every existing key, and all backend behavior. What changes for those inputs is only where Rows stand in the Data_Hall, the poses and paths derived from that, and the pitch that `facePanel` adds to its poses.

## Hypothesized Root Cause

### Confirmed root cause

Two limits together put low Equipment out of view, and `faceIndicators` (`render-model/draw-set.ts`) correctly culls every face whose box lies below the frustum, so low Equipment never reaches a mesh:

1. **The default aisle width.** `DEFAULT_GEOMETRY_OPTIONS.aisleWidth = MIN_AISLE_WIDTH = 1.2` (`packages/client/src/geometry/place-hall.ts`) limits how far the camera can stand from a Rack face.
2. **The level camera.** `Pose` has no pitch, so the eye height of 1.6 m (`EYE_HEIGHT`) and `HALL_FOV_Y` = 60° (`renderer/camera.ts`) fix the lowest height in view at a given distance. `lookStep` turns the heading only, no key tilts the view, and `facePanel` returns a level pose at `min(a / 2, 1.5)` from the face.

Task 1 recorded the first limit as a failure at step 1 (view) of the exploration test. The second follows from the same arithmetic for the `facePanel` poses (C_b above).

### Investigated and refuted

The first revision of this design ranked three hypotheses about the draw path. Task 1 tested each:

1. **First mesh never drawn with data (GPU partial uploads).** Not checked on the GPU, because a Node step failed first. It cannot explain the report: `faceIndicators` culls these VM_Servers, so no instance reaches any mesh, and the plate mesh of a 2-VM hall is created on its first non-empty write, so it never draws empty first.
2. **Entities arrive after the hall loads.** Refuted in Node: with the same hall raised to Rack_Slots 30 and 31, steps 2 to 4 pass in all three update orders.
3. **AWS data shape.** Refuted in Node: the draw path from step 2 on works with ARN keys and without `vcpuCount` and `memoryBytes`. The draw path in `src/render-model/` and `src/renderer/` reads neither field, and `src/panels/panel-content.test.ts` covers VM details without them, so the revised tests need no AWS-shaped fixture.

## Correctness Properties

Property 1: Bug Condition - Every Rack_Slot can be brought into view

_For any_ hall laid out with the default geometry options, including low-equipment halls of every Rack_Kind and Rack_Slot count and the reported hall, and _for any_ Rack face, (a) the fixed `placeHall` SHALL give `dMax ≥ 2.8 m`, and the level farthest walkable pose of that face, which lies in the Walkable_Area, in that face's aisle, and within Interaction_Distance of the face, SHALL have the whole face of the Rack in front of it (0 to 2.0 m) in view, so that every resolved Equipment item of that Rack passes `faceIndicators` with `statusLed` (and `vmMarker` on VM_Servers) true on that face and, in the reported case, is drawn through `equipmentFrameBatches` into the meshes of the `EquipmentLayer`; and (b) _for any_ hall laid out with the default options or an explicit aisle width, _for any_ Equipment item of any Equipment_Kind in any Rack_Slot, and _for any_ face, the fixed `facePanel` SHALL return a pose whose floor point is walkable, whose eye lies within Interaction_Distance of the panel (`distanceToPlaneRect`), whose pitch lies within ±`PITCH_LIMIT`, and from which `panelInView` holds and `faceIndicators` shows the Status_LED on that face; with the default options the panel centre lies on the view axis. In the reported case both VM_Servers in Rack_Slots 1 and 2 are drawn, front and rear, with their front Power_Indicators, from the farthest walkable pose and from the `facePanel` pose.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6**

Property 2: Preservation - Rack-local drawing, level views, and hall invariants are unchanged

_For any_ generated hall, including simulated halls with Host_Racks, VM_Racks, Hosting_Associations, and Equipment of other Extensions, the fixed code SHALL keep the Rack-local geometry, the Equipment instance data in Rack-local coordinates, the Rack order, the Row facing, and the cross aisle as the original gives them; _for any_ level camera at the same pose relative to a Rack face and within 1.2 m of it, that Rack's Equipment SHALL give the same `faceIndicators` and the same batch instances in Rack-local coordinates; `placeHall` with an explicit `aisleWidth` SHALL give the same geometry as the original; _for any_ level camera, `drawnEquipment`, `faceIndicators`, `visibleComponents`, `visibleLinks`, `pointerRay`, `cameraViewProjection`, and `threeCameraParams` SHALL give the results that the original gives for that camera; the Hall_Entrance and every Benchmark_Walk pose SHALL be level; the Overview_Map camera marker and the walking step SHALL not depend on the pitch; every existing key binding SHALL give the same command; and the Rack_Beacon sight lines, the Hall_Entrance and reachability, `clampToWalkable`, `facePanel` within Interaction_Distance, the Benchmark_Walk definition, the Overview_Map's Racks, and the backend response SHALL hold as before.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 3.15, 3.16, 3.17, 3.18**

## Fix Implementation

### Changes Required

#### Part 1: 3.0 m aisles

**File**: `packages/client/src/geometry/place-hall.ts`

**Function**: `placeHall`, through `DEFAULT_GEOMETRY_OPTIONS`

1. **One named constant**: add `export const DEFAULT_AISLE_WIDTH = 3.0;` with a doc comment that gives the reason (eye height 1.6 m, 60° field of view, 1.6 / tan 30° ≈ 2.77 m, within the 3 m Interaction_Distance; user decision, bugfix `low-equipment-not-visible`). Set `DEFAULT_GEOMETRY_OPTIONS.aisleWidth` to it. Keep `MIN_AISLE_WIDTH = 1.2` and the clamp in `resolveOptions`, and keep `crossAisleWidth` at 2.4 m.
2. **Header comment**: the header says "1.2 m unless the options widen it". State the 3.0 m default and that 1.2 m stays the minimum.
3. **The aisles that change (user decision: end aisles too)**: `a` already sets the shared front-to-front aisles, the shared back-to-back aisles, the outermost aisle of each column, and the end aisle between each column's outer end and the side wall. The user decided that the end aisles also become 3.0 m, so the one constant widens all four kinds, and no second width is added. The Row pitch goes from 2.4 m to 4.2 m.
4. **Check every place derived from the aisle width or the Row pitch.** Most follow `a` without change. Check each, and fix any that hard-codes the old width:
   - wall and floor bounds (`bounds`, `depth`, `maxX`), and the camera far plane `cameraFar(bounds)` in `renderer/camera.ts`;
   - the Walkable_Area (`obstacles`) and `clampToWalkable`, whose exactness relies on every footprint keeping at least `a` from the walls and from other footprints;
   - the `AisleSegment` rects (`lowAisle`, `highAisle`) and the cross aisle rect;
   - the Cable_Tray segments along each Row and across the cross aisle, and the Link routes through them (`routeLink`), which get longer between Rows;
   - the Row signs on the Row end faces;
   - the Hall_Entrance at `z = a / 2` (moves from 0.6 m to 1.5 m from the near wall);
   - `facePanel` (`navigation/face-panel.ts`): the standoff `min(a / 2, PANEL_STANDOFF_MAX)` goes from 0.6 m to 1.5 m, still within Interaction_Distance (hypot(1.5, 1.6) ≈ 2.19 m);
   - the Rack_Beacon check viewpoints (`geometry/beacons.ts`, aisle centres, now 1.5 m from the faces);
   - the Overview_Map scale, which fits a larger floor;
   - the Benchmark_Walk path (`bench/benchmark-walk.ts`, which reads `a`, with `BENCH_REAR_STANDOFF = 0.6`);
   - every hard-coded 1.2 m or 2.4 m in client `src/`, tests, `test/support/` (for example `arbGeometryOptions`, which draws `arbWidth(1.2, 3)` with 1.2 as the default), and `bench/` (including `packages/backend/bench/support/scale-hall.ts` and `packages/backend/bench/client/benchmark-walk.walk.ts` if they assume the floor size). A 1.2 that stands for the minimum or the Rack depth stays; one that stands for the old default changes.

#### Part 2: camera pitch

**Files**: `geometry/place-hall.ts`, `geometry/vec.ts`, `render-model/draw-set.ts`, `renderer/camera.ts`, `renderer/hall-renderer.ts`, `input/key-map.ts`, `input/input-controller.ts`, `navigation/navigation-controller.ts`, `navigation/face-panel.ts`, `overlays/KeyboardHelp.tsx` (through `keyboardHelp`), all under `packages/client/src/`.

1. **Pose and range.** `Pose` gains a required `pitch: number` (radians, 0 level, positive up). Required rather than optional, so that the compiler lists every place that builds a `Pose`. Add `PITCH_LIMIT = Math.PI / 3` and `clampPitch(p)` beside `Pose`. The range is ±60° because:
   - the lowest aim that `facePanel` needs with 3.0 m aisles is about −46.5° (Rack_Slot 1 of 48 from 1.5 m), and with an explicit 1.2 m aisle −69°, whose panel −60° still shows;
   - at −60° the lower edge of the 60° view is straight down, so a steeper pitch would show nothing more;
   - the forward direction keeps a horizontal part of at least cos 60° = 0.5, so the heading stays defined and the view never flips over the vertical;
   - +60° lets the User look up at the Rack_Beacons and the Cable_Trays.
2. **One camera basis.** Add `viewBasis(heading, pitch)` to `geometry/vec.ts`: forward `(sin h cos p, sin p, cos h cos p)`, right `(−cos h, 0, sin h)`, up `(−sin h sin p, cos p, −cos h sin p)`. At p = 0 these are exactly the level vectors, because cos 0 = 1 and sin 0 = 0 in floating point, so a level camera gives the same results as before (3.14). `cameraBasis`/`frustumPlanes` in `draw-set.ts` and `cameraAxes`/`pointerRay`/`cameraViewProjection` in `input-controller.ts` use it. The right vector stays horizontal, so `walkDirection` (heading only) is unchanged and walking moves along the floor whatever the pitch (3.15).
3. **three.js camera.** `threeCameraParams` returns `pitch` beside `yaw`. The Hall_Renderer sets `rotation.order = "YXZ"` once and `rotation.set(p.pitch, p.yaw, 0)` each frame (`hall-renderer.ts`, now `rotation.set(0, p.yaw, 0)`). With that order a positive x rotation tilts the camera's −z view axis upward. A unit test checks that the three.js camera's world direction equals the forward of `viewBasis`.
4. **Pointer_Look_Mode.** `InputPointerEvent` gains `movementY`, and the pointer source passes it. `NavigationController.look(dx, dy)` and `lookStep(pose, dx, dy)` turn the heading by `dx` as now and set `pitch = clampPitch(pitch − dy × LOOK_RADIANS_PER_PIXEL)`, so moving the pointer up looks up, at the same 0.003 rad per pixel as the heading.
5. **Look keys (keyboard parity).** New commands `lookUp`, `lookDown`, and `levelView`, bound to Page Up, Page Down, and End:
   - Matching follows design choice 13: they are command keys, matched by `KeyboardEvent.key` (`"PageUp"`, `"PageDown"`, `"End"`). These named keys give the same `key` on every layout, Mac laptops produce them with Fn+Up, Fn+Down, and Fn+Right, and no key of the existing map uses them. Ctrl+Page Up and Ctrl+Page Down keep switching browser tabs, because the key map ignores keys held with Ctrl, Alt, or Meta.
   - Page Up and Page Down are held like movement keys: while one is held, each frame changes the pitch by `LOOK_KEY_RADIANS_PER_SECOND` (π / 4, 45° per second) times the frame time (capped at `MAX_WALK_SECONDS`), clamped. A new `lookOf(event)` matches their release by `key` whatever the modifiers, as `movementOf` does for movement keys. Pressing one ends an animated move, as walking does. `releaseAll` releases them on blur. The input controller lets their key repeats through, as it does for movement keys, and calls `preventDefault`, so they do not scroll the page.
   - End levels the view: a camera move to pitch 0 that keeps the position and the heading.
   - Alternatives considered: R and F, or Q and E, next to W, A, S, D. They are letters, matched by the character they produce, so on AZERTY and other layouts they would not sit next to the movement keys, which are matched by physical position.
6. **Camera moves and reduced motion.** `movePose` interpolates the pitch linearly with the same easing as the position (the clamped range needs no wrap). Under reduced motion, `#moveTo` already places the target pose at once, so the pitch of the move jumps too (3.17). This is how heading changes behave: pointer turns and held keys follow the User's input directly, and programmatic moves animate unless reduced motion is requested.
7. **Poses that keep or reset the pitch.** `clampPose`, `walkStep`, and `moveToPoint` (Overview_Map) keep the pitch, so the clamp after a Layout change keeps it (3.16). The Hall_Entrance pose of `placeHall` has pitch 0, so opening a Data_Hall levels the camera (3.13). The Benchmark_Walk builds every pose with pitch 0 (3.10). The initial pose of the controller has pitch 0.
8. **`facePanel` aims at the panel centre.** After the floor point is computed and clamped as now, `pitch = clampPitch(atan2(panel.center.y − EYE_HEIGHT, horizontal distance from the floor point to panel.center))`. With the 3.0 m default and the 1.5 m standoff the pitch runs from about −46.5° (Rack_Slot 1 of 48) to +14° (Rack_Slot 48 of 48), and the panel centre lies on the view axis. Every caller gets the aim without change: Go_To (`goTo`), search results (`goToSearchResult`), the Next_Issue_Control (`next-issue.ts`), the Rear_Panel control of the details and the face-the-other-panel key (`#face`), and Tab and entering Interactive_Mode from beyond Interaction_Distance (`input-controller.ts`, `#facePanel`). Update the file header and the `PANEL_STANDOFF_MAX` comment.
9. **Keyboard_Help.** `keyboardHelp` builds its entries from the key table, so the new bindings appear once `COMMAND_DESCRIPTIONS` has "Look up", "Look down", and "Level the view", with the labels "Page Up", "Page Down", and "End".

#### Places that assume a level camera

The implementer checks each of these:
- **Types**: `Pose` (`geometry/place-hall.ts`) and the `Camera` doc comment of `render-model/draw-set.ts`, which says "a pose without pitch".
- **Frustum and view tests**: `cameraBasis` and `frustumPlanes` in `draw-set.ts`, through which the per-Rack cull (`forEachRackInView`), `drawnEquipment`, `faceIndicators`, `visibleComponents`, and `visibleLinks` read the view. The rear-face orientation test (`facesEye`) compares the eye position with the face plane and does not depend on the pitch.
- **Reference model**: `Camera`, `cameraAt`, `cameraBasis`, `isPointInView`, `isBoxInView`, `canShowFace`, and `arbCamera` in `packages/client/test/support/arb/geometry.ts`, and `perspectiveViewProjection` in `test/support/fixed-hall.ts` (it takes a forward vector and works for a pitched one).
- **Picking rays and projection**: `cameraAxes`, `pointerRay`, `cameraViewProjection`, and the `screenPointOf` comment ("the camera does not pitch") in `input/input-controller.ts`. `pickRay` in `navigation/pick.ts` takes the ray and the view-projection and needs no change.
- **three.js camera**: `threeCameraParams` and the header of `renderer/camera.ts`, and the rotation in `renderer/hall-renderer.ts`.
- **Overview_Map**: `cameraMarkerPoints` in `overlays/overview-map-model.ts` reads the heading only and stays so (3.11).
- **Rack_Beacon check**: the viewpoints of `geometry/beacons.ts` are level points with rays to each beacon and use no camera; unchanged (3.7).
- **Stored or sent camera state**: none. The pose lives in the `NavigationController`, the shell's `pose` signal (`app/bootstrap.ts`), and `BenchHooks.pose`. The Rackwalk_Settings, the transport, and the store hold no pose, so nothing is migrated.

#### Interaction_Distance stays 3 m

The user decided to keep the 3 m default of the product glossary and hall-view. With pitch, the User stands at the aisle centre, 1.5 m from the face, and looks down. The eye is then about 2.16 m from the nearest point of a Rack_Slot 1 panel (hypot(1.5, 1.55)) and about 2.18 m from its centre, well within 3 m. Without pitch, the User would have had to stand about 2.77 m back to see that panel, where the eye is about 3.2 m from it, beyond the Interaction_Distance. This resolves the two open questions of the earlier revision: the lowest panels can be opened by pointer from the aisle, and Go_To, search results, and the Next_Issue_Control show low Equipment, because `facePanel` aims at it.

The 3.0 m aisles stay part of the fix, as the user decided. With them the User also sees a whole Rack face at once with a level view.

#### Hall-view requirements checked

No hall-view requirement fixes a level camera, so none changes and none conflicts:
- Requirement 2, criterion 2 asks that pointer movement rotate the camera in the direction of the movement; vertical movement now does so too.
- Requirement 2, criteria 1, 3, and 5 (walking, the Walkable_Area, the Overview_Map click) read the floor position and heading, which the pitch leaves unchanged.
- Requirement 2, criterion 4 and Requirement 3 show the camera position and heading on the Overview_Map, which stays heading-only.
- Requirement 2, criteria 7 and 8, Requirement 4, criterion 17, Requirement 5, criterion 9, and Requirement 9, criteria 2 and 12 ask that the camera face a panel, within Interaction_Distance where stated; aiming at the panel meets them better than before.
- Requirement 4, criteria 1 and 7 measure the Interaction_Distance from the camera position, which the pitch does not change.
- Requirement 1, criterion 8 and Requirement 5, criterion 29 place the camera at the Hall_Entrance, which stays level.
- Requirement 6, criteria 1 and 9 forbid moving the camera on updates except the clamp, which keeps the pitch.
- Requirement 8, criterion 1 and the product glossary's Benchmark_Walk have the camera face along the path, which stays level.
- Requirement 9, criterion 1 asks for keyboard-only operation of movement; the look keys give keyboard parity for the pitch.
- Requirement 9, criterion 5 replaces animated camera moves with instant moves under reduced motion, which covers the pitch of those moves.
- Requirement 9, criterion 9 asks the Keyboard_Help to list every Hall_View key, which includes the look keys.
- Requirement 9, criterion 10 (no keyboard trap) is unaffected, because Tab and the Focus_Switch_Key keep their meaning.

#### Hall-view design text

Updated in this revision in `.kiro/specs/hall-view/design.md`, each marked "(user decision, bugfix `low-equipment-not-visible`)":
- Design choice 11: 3.0 m aisles, the end aisles included, with the reason and the floor and beacon arithmetic.
- Design choice 12: the pitch in Pointer_Look_Mode, the ±60° range, the level Hall_Entrance, and panel moves that aim at the panel.
- Design choice 13: the look keys.
- "Navigation and picking": `facePanel` returns a pitched pose aimed at the panel centre.
- Data Models: `Pose` has `pitch`. Testing Strategy: `arbCamera` draws pitches.

`.kiro/specs/hall-view/decisions.md` item 11 records the 3.0 m aisles and keeps the statement that Requirement 1, criterion 9 asks for at least 1.2 m. Hall-view Property 1 ("at least 1.2 metres") and Property 2 (level viewpoints at the aisle centre, 0.5 m beyond each end Rack, at 1.6 m) state no width-dependent distance and no camera orientation, and are unchanged.

### Risks and known limits

- **Frame rate.** A 33-Row hall grows from about 28.8 × 42.0 m to about 32.4 × 74.4 m, about twice the floor area. The rendering spike (`.kiro/specs/hall-view/rendering-spike.md`) measured a floor of 30.4 × 53.2 m. More Racks may fall in the view from the longer aisles, so hall-view Requirement 8's frame-rate target should be measured again with the existing bench (`packages/backend/bench/client/benchmark-walk.walk.ts`). The Benchmark_Walk, over which the target is measured, stays level and gets longer. The pitch leaves the far plane unchanged, so a pitched view reaches no farther than a level one.
- **Keys in an Interactive_Mode panel.** The panel DOM belongs to the Hall_View focus region (design choice 10), so Page Up and Page Down there tilt the view, as the arrows there walk. A panel that later needs paging would need another key for it.
- **Hall-view decisions item 11** recorded the 1.2 m aisle; it is updated in this revision.

## Testing Strategy

### Validation Approach

Task 1 already ran an exploration test on the unfixed code and found the failing step. The revised exploration test checks both parts of Property 1 on provider-neutral low-equipment halls. It still fails on the unfixed code, because `dMax ≈ 1.2 m` and `facePanel` returns a level pose 0.6 m from the face. Preservation tests are written and run on the unfixed code first, then the fix is applied and both are re-run.

### Exploratory Bug Condition Checking

**Goal**: Confirm both root causes: no reachable level pose shows the low Equipment, and no panel-facing move shows it.

**Test Plan**: Replace `packages/client/test/aws-vm-servers-drawn.property.test.ts` with `packages/client/test/low-equipment-visible.property.test.ts`, whose header names the bugfix `low-equipment-not-visible` and Property 1. Replace `packages/client/test/support/aws-hall.ts` with provider-neutral support, by extending existing files instead of adding one:
- `test/support/fixed-hall.ts`: `FixedRack` gains optional `rackKind`, `equipmentKind`, `entityKind`, and per-entity `fields`, with today's values as defaults, so its existing callers are unchanged. The reported case becomes a fixed example: one Row, one VM_Rack of 40 Rack_Slots, 2 VM_Servers (`COMPUTE_KINDS.vm` entities with `powerState`) in Rack_Slots 1 and 2, with Healthy Health_States.
- `test/support/arb/geometry.ts`: its standalone Layouts (`arbStandaloneLayout`, `buildDataHall`) already pack placements from Rack_Slot 1 over every Rack_Kind of `GEOMETRY_RACK_KINDS` with Rack_Slot counts from 1 to 48. Add a `DataHallLayoutOptions.maxStartHeight` (metres; absent, generation is unchanged), `arbLowEquipmentHall()` (standalone Layouts with every item starting below 0.9 m), and `standaloneLayoutAndState(hall)`, which builds a `LayoutAndState` through `fixedHallResponse` with one resolved entity and Health_State per placement (a VM with `powerState` for VM_Server, a Host for Host_Server, an entity of the Equipment_Kind's name otherwise).
- `test/support/arb/hall-state.ts` is not extended. Its Layouts come from generated declarations through its own mapping, with at most `maxSlotCount` Rack_Slots (default 6), and it offers no control of where placements start.
- The reference camera of `test/support/arb/geometry.ts` gains the pitch through a test helper `pitchOf(pose)` that reads `pitch` and treats it as 0 when absent, so the oracle models a pitched camera and the test file type-checks before and after the fix. At pitch 0 the oracle is unchanged, so the existing tests keep passing.
- `aws-hall.ts` is deleted once nothing imports it.

The test cases:
- **(a)**: compute `dMax` from the geometry under test, never hard-coded, and place the level farthest walkable pose for the front and the rear face. Assert `dMax ≥ 2.8`, `lowestVisible(dMax, 0) ≤ 0`, that the face's bottom and top centre points (0 m and 2.0 m) are in view, and `isBoxInView`, `canShowFace`, and `faceIndicators` for every Equipment item.
- **(b)**: for every Equipment item and face, take `facePanel` and assert: the floor point is walkable, `distanceToPlaneRect(pose.position, panel) ≤ INTERACTION_DISTANCE`, `|pitchOf(pose)| ≤ π / 3` (the test's own constant), `panelInView`, and `faceIndicators` shows the Status_LED.
- **Draw path**: steps 2 to 4 of the task-1 test (instances, batches, meshes through `HallSync` and a real `EquipmentLayer`) run for the reported case from the (a) pose and from the (b) pose.

**Test Cases**:
1. **Reported case, (a)**: 2 VM_Servers in Rack_Slots 1 and 2, front and rear farthest walkable poses (will fail on unfixed code: `dMax = 1.2`).
2. **Reported case, (b)**: `facePanel` for both VM_Servers, front and rear, and the draw path from those poses (will fail on unfixed code: level pose 0.6 m from the face).
3. **Low-equipment halls, (a) and (b)**: `arbLowEquipmentHall()` with default options, every Rack face and every Equipment item, at least 100 runs (will fail on unfixed code).
4. **Generated halls**: `arbDataHallLayout()` with the default options, `dMax ≥ 2.8` for every Rack face; and (b) with `arbGeometryOptions()`, any aisle width, at least 100 runs (will fail on unfixed code).
5. **Raised VM_Servers**: the reported hall with its VM_Servers in Rack_Slots 30 and 31, steps 2 to 4 from a level pose at the aisle centre (passes on unfixed code; kept to guard the draw path).

**Expected Counterexamples**: `dMax = 1.200 m < 2.8 m`; "the box of `<key>` in Rack_Slot 1 (0.000 m to 0.050 m) is not in the view of the camera 1.200 m from the face"; and "`facePanel` for `<key>` stands 0.600 m from the face with pitch 0, and its panel (0.000 m to 0.050 m) lies below the view (lowest height 1.254 m)".

### Fix Checking

```
FOR ALL (g, e, face) WHERE isBugCondition(g_original, e, face) DO
  g' ← placeHall_fixed(layout)
  far ← farthestWalkablePose(g', g'.racks[e.rack], face)      // level
  ASSERT dMax(g', g'.racks[e.rack], face) ≥ 2.8
  ASSERT isBoxInView(far, e.box) AND canShowFace(far, panel of e on face)
  ASSERT faceIndicators(state, g', far)[e, face].statusLed
  pose ← facePanel_fixed(g', e, face)
  ASSERT isWalkable(g', floor(pose)) AND distanceToPlaneRect(pose.position, panel) ≤ 3
  ASSERT |pose.pitch| ≤ PITCH_LIMIT AND panelInView(hallCamera(pose), panel)
  ASSERT faceIndicators(state, g', hallCamera(pose))[e, face].statusLed
  ASSERT e's plate, Status_LED, VM_Marker (and front Power_Indicator) are in the layer's meshes
END FOR
```

### Preservation Checking

```
FOR ALL (layout, options, rack, relativePose, camera) WHERE NOT isBugCondition(...) DO
  g  ← placeHall_original(layout, options)      // observed on unfixed code
  g' ← placeHall_fixed(layout, options)
  ASSERT rackLocal(g) = rackLocal(g')            // Rack size, slot heights, Equipment boxes, faces
  ASSERT rackOrder(g) = rackOrder(g') AND facing(g) = facing(g') AND crossAisleWidth(g) = crossAisleWidth(g')
  IF options.aisleWidth is given THEN ASSERT g = g'
  IF distance(relativePose) ≤ 1.2 AND relativePose is level THEN
    ASSERT faceIndicators restricted to rack, at relativePose in g  =  same in g'
    ASSERT batch instances of rack, in Rack-local coordinates, in g  =  same in g'
  IF camera is level THEN
    ASSERT viewResults_original(state, g, camera) = viewResults_fixed(state, g, camera)
      // drawnEquipment, faceIndicators, visibleComponents, visibleLinks,
      // pointerRay, cameraViewProjection, threeCameraParams
END FOR
```

Because the fix changes only the default aisle width, `placeHall(layout, { aisleWidth: 1.2 })` gives the original default geometry on both the unfixed and the fixed code. The Rack-local tests compare the default geometry with that explicit 1.2 m geometry, after mapping each Rack into its own coordinates, so they pass on the unfixed code (both sides are equal) and test the real change after the fix.

The level-camera results and the explicit-width geometry are observed on the unfixed code and recorded. The test draws its cases from a fixed fast-check seed and from arbitraries that the fix does not change: `arbDataHallLayout()` and `arbDisplayedState(...)` with fixed options, and camera and aisle-width arbitraries defined in the test file itself. Run with `RACKWALK_RECORD_BASELINE=1` on the unfixed code, it writes `packages/client/test/support/low-equipment-baseline.json`, which holds one SHA-256 digest of the canonical JSON of the observed outputs per case. Every other run compares with that file, and a missing file fails the test. The digest covers only the fields that the unfixed outputs have (for a pose its position and heading, for `threeCameraParams` its fov, aspect, near, far, position, and yaw), so the new `pitch` fields leave it unchanged; the test asserts separately that `pitchOf` of each such output is 0. A level camera is built through a test helper `levelPose(position, heading)`, the one place that the pitch task changes in this file (to add `pitch: 0`).

**Testing Approach**: Property-based testing with fast-check over generated halls, at least 100 runs, observing the outputs on the unfixed code first.

**Test Cases**:
1. **Rack-local geometry**: Rack boxes, Rack_Slot heights, Equipment boxes and faces in Rack-local coordinates, Rack order, facing, and cross aisle width are equal.
2. **Rack-local drawing**: for level cameras at the same Rack-relative pose within 1.2 m of a face, that Rack's `faceIndicators` and `equipmentFrameBatches` instances in Rack-local coordinates are equal; unresolved and out-of-view Equipment has no instance.
3. **Explicit options**: `placeHall` with an explicit `aisleWidth` (including values below 1.2) equals the recorded output.
4. **Level camera**: `drawnEquipment`, `faceIndicators`, `visibleComponents`, `visibleLinks`, `pointerRay`, `cameraViewProjection`, and `threeCameraParams` equal the recorded outputs.
5. **Level and heading-only poses**: the Hall_Entrance and every Benchmark_Walk pose have pitch 0 (`pitchOf`); `cameraMarkerPoints` and `walkStep` give the same result for a pose and for the same pose with any pitch (passed through a cast before the fix).
6. **Keys**: every binding of the existing key table, and the Focus_Switch_Key, gives the same command as the table recorded in the test.
7. **Hall invariants on the default geometry**: `checkBeaconSightLines` has no failures; the Hall_Entrance lies on the cross aisle and every aisle is reachable; `clampToWalkable` returns the nearest walkable point; `facePanel` poses are walkable, within 3 m of the panel, and on the panel's normal through the centre of the Equipment item; the Benchmark_Walk's rear leg is within Interaction_Distance of the Rear_Panels; the Overview_Map model lists every Rack.
8. **Backend**: no file under `packages/backend/src/` changes, and the backend tests pass unchanged.

### Unit Tests

- `placeHall` with no options uses `DEFAULT_AISLE_WIDTH` (3.0 m), and below-minimum options are still raised to 1.2 m.
- `dMax` of the reported hall is 3.0 m for both faces after the fix and 1.2 m before.
- `facePanel` standoff is 1.5 m with the default options, and its pitch for Rack_Slot 1 of a 40-slot Rack is about −46.4°.
- `clampPitch` holds the pitch at ±60°; `lookStep` with `dy < 0` looks up and stops at the limit; `movePose` interpolates the pitch; `clampPose`, `walkStep`, and `moveToPoint` keep it; opening a Data_Hall levels it.
- `matchKey` gives `lookUp`, `lookDown`, and `levelView` for Page Up, Page Down, and End, and nothing with Ctrl, Alt, or Meta; `lookOf` matches their release; `keyboardHelp` lists them.
- The three.js camera built from `threeCameraParams` looks along the forward of `viewBasis`, for pitches across the range.
- Under reduced motion, a panel-facing move and End place the target pitch at once.

### Property-Based Tests

- Property 1 over the reported hall, low-equipment halls of every Rack_Kind and Rack_Slot count, and generated halls (every Rack face, every Equipment item, default and explicit aisle widths).
- Property 2 over generated simulated halls and halls with Extension Equipment, comparing Rack-local outputs of the default geometry with the explicit 1.2 m geometry, and comparing level-camera outputs and explicit-width geometry with the recorded baseline.
- After the fix, `arbCamera` draws pitches within ±60°, with 0 often, so hall-view Properties 18 and 19 (`visibleComponents`, `visibleLinks` against the reference model) cover pitched cameras.

### Integration Tests

- `HallSync` with a real `EquipmentLayer` and `Scene` for the reported case, drawn from the farthest walkable pose and from the `facePanel` pose (the exploration test).
- `InputController` with a fake event source: holding Page Down tilts the view down at 45° per second and stops at −60°; End levels it; vertical pointer movement in Pointer_Look_Mode tilts it; Tab onto a low panel aims the camera at it.
- The existing hall-view geometry, beacon, navigation, input, and benchmark-walk tests run on the new default and with the pitch.
- Manual follow-up (not part of the checkpoint): the bench frame-rate measurement of hall-view Requirement 8 on the larger floor.
