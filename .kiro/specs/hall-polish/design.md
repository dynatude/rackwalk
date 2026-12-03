# Design Document: hall-polish

## Overview

hall-polish gives the Hall_View, the 3D hall of `packages/client` (`@rackwalk/client`) and its Overlay_Panels, the look and feel of a finished product, and adds the backend data that the look needs. It builds on hall-view and the five specs after it, all implemented in `packages/`, and changes no Inventory, Layout, Health, Operation, sign-in, or 2D semantics beyond what `requirements.md` and `decisions.md` state. It is almost entirely a client spec; its backend part is three additions (measured activity, tags on Hosts and VMs, open-at-provider links) and one Layout_Mapper change (filling Racks from the middle), each additive.

This design follows the hall-view design (`.kiro/specs/hall-view/design.md`) and its numbered design choices, and keeps its five ideas: a pure, deterministic client core with an impure shell (hall-view design choice 3); one displayed state advanced in place with a `HallChangeSet` (choice 25); appearances by identifier with a plain fallback (choice 3, the registry in `render-model/appearances.ts`); the renderer draws only what the camera's view can show (choices 4, 5); and overlays as a small Preact DOM layer on opaque backgrounds (choice 1, idea 5). Every look this spec adds belongs to an Extension's client part, never to a layer that tests a kind name (hall-view design choice 9; `requirements.md` Requirement 1, criterion 3). Drawing, picking, Component positions, Link routes, highlights, and the camera poses that face a panel all read one hall geometry (`geometry/place-hall.ts`), so they agree when units gain depth (Requirement 1, criteria 4 and 5).

The design rests on four ideas of its own, which extend the hall-view five:

1. **Polish is measurement, and the measurements are pure.** Every visual goal of `requirements.md` is a number (its "Measurement conventions"): an On_Screen_Contrast, a CIEDE2000 colour difference, a pixel size, a fog fraction. The Hall_Renderer draws with an unlit, per-face-shaded model, so the On_Screen_Color of a surface is a pure function of its sRGB colour, the face it is on, the Base_Lighting, and the distance from the camera. The light sources (the Light_Fixtures, the Status_LEDs, the Rack_Beacon light bands, and their glow) are emissive: they take no face shade, so they stay the brightest things in view on every face. A new pure module, `render-model/shading.ts`, is that function; the WCAG contrast of `a11y/contrast.ts` and the CIEDE2000 and CIELAB of a new `a11y/colour.ts` run on its output. The lighting fakes of Requirement 6 (pools, sheen, shadows, glow, fog) are added in the fragment shaders on top of Base_Lighting, so the contrast numbers, measured under Base_Lighting at 3 metres (the Measurement conventions), do not depend on where the camera stands. This makes the contrast, difference, and size criteria testable directly with fast-check against the pure shading model, and a `@vitest/browser-playwright` suite reads back the canvas pixels for a handful of example checks that the pure model is faithful.

2. **The Racks become a frame of separate units, in the one geometry.** `geometry/place-hall.ts` grows a `Rack_Frame` of side panels, posts, a top cap, and a plinth around the Rack_Slots, and gives each Equipment item a box set back at least 15 mm behind the posts, with the item's front and rear faces on the front and rear planes of that box. The Rack's own faces stay on the outer plane of the posts, where the Blanking_Panels of the empty Rack_Slots and the Rack_Slot numbers sit, and a vertical power strip and cable manager stand in the channel between each rear post and its side panel. Because the one geometry defines these parts and every reader takes the Equipment faces from it, picking (`navigation/pick.ts`), Component positions (`geometry/component-position.ts`), Link routes (`geometry/link-route.ts`), highlights (`render-model/highlight-instances.ts`), and panel facing (`navigation/face-panel.ts`) all move with the units. The Rack height stays 2.0 m and no part of a Rack but the Rack_Beacon rises above it, so the beacon sight lines of hall-view Property 2 still hold (Requirement 2, criterion 13; decisions item 16), with the rises of Links from the top caps into the Cable_Trays counted as possible blockers (decisions item 51).

3. **Everything new is still instanced, and still drawn once per frame.** Each new effect is one more instanced mesh, one more shader branch, or one more entry in an existing instance buffer; none adds a per-item draw call, a shadow map, or a second draw of the Racks or the Equipment (Requirement 6, criterion 8; Requirement 27, criterion 5). The draw-call count depends on the enabled kinds and their appearances, not on the counts of Racks, Equipment, Components, or Links, and stays at most 200 at the full scale target. Each effect has a stated place in the Reduced_Detail_Mode (the table of Requirement 27), realised as shader uniforms and a few dropped meshes, not as a second code path.

4. **The frame loop draws only when something changed.** The Hall_Renderer today draws every animation frame (`renderer/hall-renderer.ts`). This spec makes it draw a frame only when an input of the frame changed (the camera pose, the Overhead_View, the displayed state, the highlights, hover and focus, the drawing settings, the canvas size, a running animation, or a Critical blink phase), through a pure `perf/frame-need.ts` that the loop consults. `FrameNeed` also tells the loop whether the current refresh is part of continuous drawing, that is, whether an animation of Requirement 21, criterion 4 runs or an input keeps changing at every refresh. The loop feeds `FpsMonitor` (`perf/fps-trigger.ts`, unchanged) only the frames drawn during continuous drawing, and marks every span without continuous drawing as hidden time through the `hide` and `show` calls that the shell already makes for a hidden tab (decisions item 6). An idle view, a view whose only frames are the Critical blink, and the single frame after one input change feed the monitor nothing and never trigger the low-frame-rate offer, while a slow moving view still does.

### The zone blocks (amendment of 2026-12-02)

hall-view Requirement 11 places the Rows of each Availability_Zone in a Zone_Block and the Rows without an Availability_Zone in the Regional_Block, with a Block_Aisle between each two neighbouring blocks (hall-view design choices 29 to 31). hall-view defines that geometry and keeps it stable for this spec ("Hall geometry interfaces for hall-polish" in `.kiro/specs/hall-view/design.md`): `HallGeometry.blocks` (`BlockPlacement` with its `outline`, `band`, `rowsSpan`, and `crossEntries`), `HallGeometry.blockAisles` (`BlockAisle` with its `near`, `far`, `crossing`, and `between`), `AisleSegment.kind` (`shared`, `outer`, or `block`), `RowPlacement.block`, `side`, `indexInBlock`, and `indexOnSide`, the `LightedAisleKind` `block`, and `blockOfRow`. hall-view task 25.1 builds that geometry together with the Decoration that follows it: the Cooling_Units at the outer Row ends, the Light_Fixtures of the Block_Aisles, the aisle signs, and the pairs of Rows of each Cold_Aisle and Hot_Aisle. This design reads those fields and redefines none of them. It adds how the blocks are drawn and named (Requirement 28; Requirement 5, criteria 2 to 4, 8, and 14; Requirement 6, criterion 1; Requirement 10, criteria 14, 19, and 20; Requirement 12; Requirement 20, criterion 6; Requirement 27; decisions items 53 to 62), in design choices 28 to 35 and Properties 39 to 47, and it follows the four ideas above:

- The Block_Tint of each block is a pure function of the zone's Color_By tint, with a precomputed table that a test checks against the function (design choice 28). Every contrast and difference of Requirement 28 is measured on that table with the real `shading.ts`, `a11y/colour.ts`, and `a11y/contrast.ts`.
- The floor marks, the Rack-top names, and the dimmed Links of the Overhead_View are pure layouts and a pure dim set (`render-model/block-marks.ts` and `render-model/overhead-dim.ts`). The renderer draws them with three new instanced draw calls and one new per-instance attribute (design choices 29 to 31).
- Nothing about the blocks changes the frame loop. The marks are static between Layout changes, and entering or leaving the Overhead_View is already an input of the frame need.

### Dependencies this design relies on

The `requirements.md` Dependencies list names nine covered dependencies in the code; this design reads each one as written: the appearance registry and `registerClientPart` (item 1), the hall geometry and face layout (item 2), `HallChangeSet` (item 3), the key map and Keyboard_Help (item 4), `rackwalkSettingsSchema` and the stored settings row (item 5), the sign-in return path and `safeReturnTo` (item 6), the Benchmark_Walk and `npm run bench:client` (item 7), the Layout_Mapper's `firstFreeRun` (item 8), and the three Extension declarations with their Provider_Supports (item 9). Item 10, the Zone_Blocks, is specified in hall-view and not yet built. Until hall-view task 25.1 lands, the code still places two columns (`RowPlacement.column` and `indexInColumn` in `geometry/place-hall.ts`), and the zone-block parts of this design wait for that task.

### Unconfirmed decisions this design depends on

Every item in this section is confirmed as of 2026-11-30: the user confirmed items 1 to 16 and 48 to 52 of `decisions.md` as given, with option B for item 12 and option A for items 50 and 51, and rejected none. The section keeps its heading because `tasks.md` and `decisions.md` cite it by name.

`requirements.md` stated that items 1 to 16 of `decisions.md` change criteria in force of other specs and wait for the user's confirmation, and that until each is confirmed the criterion in force applies as written and the criteria of this spec that the item names wait. This design is written to those proposed criteria, which the other specs now carry, and marks, at each point, the design element that depended on a confirmation. Each entry below keeps the fallback that applied before the confirmation, for the record. The dependencies are:

- **Item 1 and item 2** (short Rack labels, short Row signs), confirmed: the Rack label (`Short_Rack_Name` and Rack_Kind name) in the top cap and the Row sign (`Short_Row_Name`) of design choices 10 and 11 and Property 17. Before the confirmation, the labels kept the full identifiers of hall-view Requirement 1, criteria 2 and 3.
- **Item 3** (text and icons too small to read), confirmed: the text fade and the minimum icon sizes of `render-model/text-size.ts` (design choice 10; Property 16). Before the confirmation, hall-view drew every label and icon at every distance.
- **Item 4** (brightness per Link), confirmed: the per-Link brightness of design choice 9 and Property 14. Before the confirmation, every Link of one Health_State was one colour.
- **Item 5** (Overhead_View and the Walkable_Area), confirmed: the Overhead_View of design choices 7 and 16. Before the confirmation, the camera stayed in the Walkable_Area at eye height.
- **Item 6** (low-frame-rate offer with on-demand drawing), confirmed: the frame-need loop and the detector feed of Architecture, "The frame loop becomes on-demand", and Property 30; `perf/fps-trigger.ts` itself is unchanged. Before the confirmation, the renderer drew every frame and the detector counted every second.
- **Item 7** (see-through outlines), confirmed: the See_Through_Outline pass of design choice 13. Before the confirmation, highlights stayed depth-tested.
- **Item 8** (Arrival_Transition), confirmed: the Arrival_Transition of Requirement 10, criteria 6 to 8, a camera animation of the frame need (Architecture, "The frame loop becomes on-demand"). Before the confirmation, opening a Data_Hall placed the camera at the Hall_Entrance at once, as hall-view Requirement 1, criterion 8 stated, and the Arrival_Card of Requirement 10, criterion 9 showed from that moment.
- **Item 9** (run key), **item 10** (inverted look), **item 11** (field of view at default for the frame-rate bound), all confirmed: the run key, the inverted-look setting, and the field-of-view setting of design choices 16 and 18.
- **Item 12** (filling Racks from the middle), confirmed with option B: the Middle_Out_Order and the one-time re-placement of design choice 24 and Properties 33 and 34, and its exception in hall-model Requirement 3.
- **Item 13** (search fields of Hosts and VMs), confirmed: the backend search of design choice 25.
- **Item 14** (plain reasons from Health_Rule summaries), confirmed: the Health_Rule summary field in the contract ("Components and Interfaces", Backend) and the notification body of `overlays/NotificationCenter.tsx` (Properties 32 and 38).
- **Item 15** (activity in the Cloud_Connection_Status and the adapter settings), confirmed: the Activity_Interval and the last-activity-read time of Architecture, "Backend data flow for measured activity", and design choice 26.
- **Item 16** (the Rack geometry and the beacon sight lines), confirmed: the Rack_Frame geometry of design choice 11.
- **Item 48** ("every animation" in the on-demand drawing rule), confirmed: the reading of Requirement 21, criteria 1 and 4 that "Problems found in the requirements" gives below and that the frame need of Architecture, "The frame loop becomes on-demand", follows. Requirement 21, criterion 1 keeps its words.
- **Item 49** (Color_By_Modes offered only with their Extension), confirmed: the registered Color_By_Modes of design choice 6. Before the confirmation, Requirement 4, criterion 4 applied as written: the Color_By menu listed VM size, Host CPU load, and Host memory load also while the Compute_Extension was disabled, and each of them then coloured no Equipment item, because no Equipment appearance that the mode lists was in use.
- **Item 50** (activity changes that do not fit the Activity_Interval), confirmed with option A: the latest-value send queue of design choice 26 and Property 36. Before the confirmation, State_Sync sent the changes of each read in the stepped batches of Requirement 26, criterion 11, and a read whose changes exceeded 1,000 times the Activity_Interval in seconds could not meet "all within the Activity_Interval"; the design then behaved as item 50 proposes, which keeps every update within the 1,000 items that hall-view Requirement 8, criterion 3 bounds and sends every changed item within ceil(M / 1,000) seconds.
- **Item 51** (the rise from the Rack top to the Cable_Tray), confirmed with option A: the route above the cable manager of design choice 9 and Properties 5 and 13. Before the confirmation, Requirement 8, criterion 4 could not hold for any Link, because every route must pass the 0.8 m between the top cap and the tray, and the design drew that stretch as item 51 proposes.
- **Item 52** (the 35 percent contrast of a Dimmed_Item), confirmed: the dimming factor of design choice 15 and Property 23. Before the confirmation, the design read Requirement 14, criterion 2 as item 52 proposes, because the wording as written could not be met (item 52 gives the arithmetic).

Items 17 to 36 are choices already made in `requirements.md`, 37 to 39 are the research, and 40 to 46 are the drops and deferrals; this design follows them without further confirmation. Item 47 lists the findings of the audit of the code, and items 48 to 52 record the problems found while writing and reviewing this design.

Items 53 to 62 record the zone-block amendment. The parts that each item titles "(user decision, 2026-12-02)" are decisions of the user. The details that each item marks as chosen without user input can still be revised, and this design follows them as written. Where this design chooses a number other than the one an item's scratch check found, it says so at that point: the outline tone and the Rack-top tone of design choice 28 differ from the example tones of items 54 and 58 and meet the same criteria.

### Problems found in the requirements

While writing and reviewing this design, five problems in `requirements.md` surfaced. Each is a new item for the user in `decisions.md`, waiting for confirmation:

- **Item 48** (wording): Requirement 21, criterion 1 lists "every animation" among the inputs that must be unchanged for the Hall_Renderer to draw no frame, and criterion 4 lists the Change_Pulse among the running animations that force a frame at every refresh, but the Change_Pulse and the toast fade are the only animations that can run while the camera and the state are otherwise idle, so the two criteria are consistent only if "animation" in criterion 1 means a running camera or zoom animation and the Change_Pulse is covered by criterion 4. The design reads them that way. It changes no behaviour.
- **Item 49** (scope): Requirement 4, criterion 4 offers the VM and Host Color_By_Modes whatever Extensions are enabled, while design choice 6 lets the Compute client part register them, as Requirement 1, criterion 3 asks. The item proposes offering each mode only while the Extension that registers it is enabled.
- **Item 50** (arithmetic): at the scale target, one read of the Simulated_Adapter changes up to about 152,000 items, and batches of at most 1,000 items at least 1 second apart send at most 60,000 within the default Activity_Interval of 60 seconds, so Requirement 26, criterion 11 cannot hold. The item proposes that a change not yet sent when the next read arrives is replaced by that read's value, sent in a rotating order.
- **Item 51** (geometry): Requirement 8, criterion 2 routes each Link up the cable manager and into the Cable_Tray, which hangs from 2.8 m over the Row's centre line, while Requirement 2, criterion 13 keeps every part of a Rack at or below 2.0 m; the 0.8 m between lies in none of the places that criterion 4 allows. The item proposes a run across the top cap and a rise below the tray, counted in criterion 4's list.
- **Item 52** (arithmetic): Requirement 14, criterion 2 asks for a Dimmed_Item "with at most 35 percent of their usual On_Screen_Contrast", but a contrast ratio is never below 1, so 35 percent of a usual ratio below 2.86, such as the 1.69 of a unit face against its frame, cannot be reached. The item proposes reading it as 35 percent of the luminance difference from the frame.

The zone-block amendment of 2026-12-02 surfaced one more point, a reading that is not yet an item of `decisions.md`:

- **Criterion 10 at full coverage.** Requirement 28, criterion 10 asks a difference of 20 from each Health_State colour of every colour drawn from a Block_Tint. The edge pixels of every glyph and line, and a name that fades from 7 to 4 pixels (Requirement 9, criterion 5), blend the pale name tone with the dark floor through greys near the Unknown grey. The design checks criterion 10 on the colours at full coverage, as Property 2 checks Requirement 1, criterion 8 for Decoration (design choice 28). This changes no behaviour. The user can confirm the reading or ask for a criterion that names it.

## Architecture

### Where the work lands

Nothing in the package or process shape of hall-view changes (hall-view Architecture, "Package and process shape"): `@rackwalk/client` is the browser bundle built by Vite, serving no new origin (Requirement 1, criterion 1), and the backend stays Fastify over the same HTTP routes and the one State_Sync socket. This spec adds modules to the existing folders of `packages/client/src` and `packages/backend/src`, extends three contract files (`settings.ts`, `extension.ts`, `wire.ts`), and bundles one font family (design choice 10).

```mermaid
flowchart TB
  subgraph contract["@rackwalk/contract (extended)"]
    SET[settings.ts: look sensitivity, inverted look,\nfield of view, sound, Color_By_Mode]
    EXT[extension.ts: Health_Rule summary,\nactivity features and fields, tags field]
    WIRE[wire.ts: Console_Link route,\nactivity in Cloud_Connection_Status]
  end
  subgraph backend["@rackwalk/backend (extended)"]
    LM[layout/middle-out.ts, map-layout.ts:\nMiddle_Out_Order + one-time re-placement]
    ACT[inventory activity reads\n+ state-sync stepped batching]
    CON[adapters: Console_Link builders,\nactivity readers, VM/Host tags]
    CE[extensions/compute.ts: tags field,\nactivity fields, rule summaries]
    SR[search: Host and VM search fields]
    CL[server/hall-routes.ts: Console_Link route]
  end
  subgraph core["client pure core (no three, no DOM)"]
    SH[render-model/shading.ts: On_Screen_Color]
    COL[a11y/colour.ts: CIEDE2000, CIELAB]
    GEOM[geometry/place-hall.ts: Rack_Frame,\ndecoration, cable lanes, floor guide]
    QTY[render-model/quantity.ts, color-by.ts:\nkind-free steps, palettes, gauge layout]
    FILT[selection/filter.ts]
    LEG[overlays/legend-model.ts]
    OFF[navigation/off-screen.ts, floor-guide.ts]
    VL[overlays/view-link.ts]
    FN[perf/frame-need.ts]
  end
  subgraph parts["client Extension parts"]
    CP[extensions/compute, network, generic:\nRack_Looks, shapes, Quantity_Gauges,\nColor_By_Modes, traffic marks]
  end
  subgraph shell["client impure shell"]
    R3D[renderer/* layers: decoration,\nlighting, cable bundles, outlines, pulse]
    OV[overlays/*: Legend, Filter, Settings_Panel,\nnotifications, Arrival_Card, Start_View]
    NAV[navigation: Overhead_View, zoom, run,\nclick-to-walk, Viewpoint_History]
    SND[audio/sound.ts: Web Audio]
    FONT[renderer/glyph-atlas.ts: bundled font,\nmipmapped SDF]
  end
  contract --> backend
  contract --> core
  backend -->|hall data, activity, Console_Link| shell
  CP -->|registerClientPart| QTY
  CP -->|registerClientPart| LEG
  core --> shell
  SH --> COL
  GEOM --> R3D
  QTY --> R3D
  FILT --> R3D
  FN --> R3D
```

### The frame loop becomes on-demand

The one structural change to the shell is the frame loop of `renderer/hall-renderer.ts`. Today `#tick` draws on every `requestAnimationFrame`. This spec adds a pure `perf/frame-need.ts` with a `FrameNeed` accumulator that the shell marks dirty when any input of Requirement 21, criterion 1 changes (the Navigation_Controller on a pose change or on entering or leaving the Overhead_View, `HallSync` on a change set, the highlight/hover/focus signals, the settings signals, the resize observer, and the start and end of each animation), and that reports whether a Critical indicator is currently blinking.

`FrameNeed` answers two questions at each refresh, that is, at each `requestAnimationFrame` callback:

- **Is a frame wanted?** Yes when the dirty flag is set, when a running animation of Requirement 21, criterion 4 is active (a camera move by the movement, turn, or look keys or by Pointer_Look_Mode, an animated camera move, a change of the zoom, the Arrival_Transition, the Guided_Walk, or a Change_Pulse), or when a Critical indicator's blink phase differs from the one last drawn (Requirement 21, criteria 1 to 4).
- **Is this refresh part of continuous drawing?** Yes when one of those animations is active, or when the dirty flag was set at this refresh and at the refresh before it, which is the case while an input keeps changing at every refresh, such as hover while the pointer moves. A refresh whose only reason is a blink phase, and the first refresh after a single input change, are not continuous drawing.

Each `#tick`:

1. asks `FrameNeed` whether a frame is wanted and whether the refresh is continuous;
2. updates the continuous-drawing state of the low-frame-rate detector (below);
3. if a frame is wanted, draws it and clears the dirty flag (`tookFrame`), and, only when the refresh is continuous, calls `monitor.frame(timestamp)`; a blink-phase frame and a single frame after one input change are drawn and not fed to the monitor;
4. always requests the next animation frame while the tab is visible, so a later change is drawn at the next refresh (Requirement 21, criterion 2).

**The detector stays unchanged.** `FpsMonitor` and `fpsTrigger` (`perf/fps-trigger.ts`) count frames in 1-second windows of visible time, cut hidden intervals out of the clock, and join the visible time on either side. An empty window counts as low (`#lowRun += index - this.#window - 1`), which is right for a stalled renderer but would make the first frame after ten idle seconds, or ten seconds of blink-only frames, trigger the offer. So the loop hands the monitor no idle time at all: every span without continuous drawing reaches the monitor as hidden time, through the `hide(t)` and `show(t)` calls that the shell already makes for a hidden tab. The shell, through a small pure `DetectorFeed` (`perf/detector-feed.ts`) that wraps the monitor, keeps two causes of hidden time, the tab being hidden and continuous drawing having stopped, and combines them into one hidden state: it calls `monitor.hide(t)` when the first of the two causes begins and `monitor.show(t)` only when both have ended. Calling `show` on the end of one cause alone would be wrong, because `FpsMonitor` ignores a second `hide` while hidden and would then count the remaining hidden time as visible. The renderer's `visibilitychange` handler, which today calls `#monitor.hide` and `#monitor.show` directly, hands the tab's state to this combination instead, and keeps calling `FrameClock.hide` and `show` (`renderer/frame-clock.ts`) for the tab alone, so the blink and the camera animations keep their real-time rate across idle spans. With this, the monitor sees exactly the frames drawn during continuous drawing in a visible tab, its windows are seconds of continuous drawing joined end to end, and ten such seconds each with fewer than 20 drawn frames trigger the offer once, as before (Requirement 21, criteria 5, 6; decisions item 6).

The blink keeps its 1 Hz rate because the loop draws a frame at each half-second phase change of a Critical indicator even when nothing else changed (Requirement 21, criterion 3). This satisfies hall-view design choice 17 with `FpsMonitor` and `fpsTrigger` unchanged; only which frames the loop feeds them, and when it calls `hide` and `show`, change.

### The shading model and Base_Lighting

`render-model/shading.ts` is the pure centre of every contrast, difference, and fade criterion. It defines:

- `BASE_FACE_SHADES`, replacing `BOX_FACE_SHADES` in `render-model/static-hall.ts`: the per-face multipliers of the unlit box, applied in linear light, now `top 1.9, front 1.0, side 0.25, bottom 0.2` instead of today's `0.72/0.72/1/0.45/0.86/0.86`. "Front" is each face whose normal is along z, the direction that every Rack front and rear faces (hall-view design choice 11), and "side" each face whose normal is along x. A Rack_Frame front and side then differ by an On_Screen_Contrast of 1.44 to 1.45 and a top and front by about 1.36 (after 8-bit rounding of the on-screen colours) for the frame tints of the table below, above the 1.35 and 1.29 marks (Requirement 2, criteria 3, 4; decisions item 18). The shades multiply the surface's linear RGB and the result is re-encoded to sRGB, so `onScreenColour(surface, face)` returns the sRGB the canvas receives before the multisample resolve under Base_Lighting (`On_Screen_Color`, Requirement 1's glossary).
- **Emissive surfaces.** The Light_Fixtures, the Status_LEDs, the Rack_Beacon light bands, and their glow take no entry of `BASE_FACE_SHADES`: `onScreenColour(surface, "emissive")` returns the surface colour itself on every face. A Light_Fixture seen from below would otherwise draw at a fifth of its linear colour under the bottom shade: `#f6f6f6` would become `#777777`, only 14.6 in CIEDE2000 from the Unknown grey, below the 20 of Requirement 1, criterion 8. Emissive, the light sources stay the brightest things in view (Requirement 7, criterion 4), and the Status_LED contrast of Requirement 7, criterion 3 does not depend on the face the LED is on. Text labels are drawn in their own colour too, as `TextQuads` draws them today.
- `onScreenContrast(a, b)`, the WCAG ratio of `a11y/contrast.ts` over two `onScreenColour` results at 3 m under Base_Lighting (the Measurement conventions). Every Rack, unit, Blanking_Panel, Status_LED, Decoration, and Link contrast criterion is this function over the pure colours.
- `applyFog(colour, distance)`, the distance blend of Requirement 5, criteria 10 and 11: between 45 and 90 percent of the surface's own colour at 30 m, at least 45 percent at 60 m, toward the fog colour, which is the clear colour; status lights fog at half strength and keep a Critical beacon band at ≥3:1 against the clear colour at any distance. The fragment shaders compute the same blend with the same constants; the pure function is the oracle for the contrast-at-distance properties.

The Base_Lighting colour set lives in a new `overlays/palette.ts` section (the hall palette, distinct from the overlay palette): the plain Rack_Frame tint, the face plate colours, the Blanking_Panel, the floor tints, the Decoration greys, the Light_Fixture colour, the fog colour, and the Cable_Tray and mast colours. The Host, VM, Network, and Generic frame tints are part of the Rack_Looks of their Extensions' client parts (design choice 4). The values below are the design values; the code carries them, and Properties 3, 4, and 12 check the code's values, so a later change of a colour is held to the same criteria. Each figure was measured with a scratch script (sRGB to linear light, WCAG 2.1 relative luminance and contrast, CIELAB under D65, and CIEDE2000, checked against the published test pairs of Sharma, Wu, and Dalal):

| Surface | Base colour | On-screen figures under Base_Lighting |
|---|---|---|
| Rack_Frame tints: plain / Host_Rack / VM_Rack / Network_Rack / Generic_Rack | `#333435` / `#283643` / `#3b313f` / `#1f3938` / `#3e3226` | All five at CIELAB L* 21.6 to 22.0, so one Blanking_Panel and one unit palette fit every tint; the plain tint is a neutral grey (CIELAB chroma 0.8), the others have chroma 10.1 to 10.6 at hues of about 259° (Host), 317° (VM), 194° (Network), and 71° (Generic). Front luminance 0.0342 to 0.0350; front against side 1.44 to 1.45 (≥1.35); top against front 1.36 (≥1.29), after 8-bit rounding of the on-screen colours. Pairwise CIEDE2000 7.6 to 21.7 (≥6); the smallest pair is plain and Host_Rack, the largest VM_Rack and Network_Rack |
| Unit face: appearance / plain unit | `#4f5761` / `#5c6570` | Against every frame front 1.69 to 1.71 (appearance, after 8-bit rounding of the on-screen colours) and 2.09 to 2.11 (plain), all ≥1.35 |
| Unit alternating shades | `#4f5761` and `#555d68` | 1.10 between the two (1.05 to 1.2) |
| Blanking_Panel | `#24272c` | Luminance 0.0201, darker than every frame front; 1.20 to 1.21 against each (1.1 to 1.3); CIEDE2000 at least 44 from each Health_State colour |
| Floor tile | `#2a2d31` | A top face: on screen `#3b3f44`, luminance 0.049, below the lightest unit face (0.128); CIEDE2000 at least 38 from each Health_State colour |
| Cable_Tray and mast | `#1c1f23` | Luminance 0.0135 on a face along z and 0.0256 on a top face (the largest shade, 1.9), both below the darkest frame front, 0.0342 (Requirement 7, criterion 1); against the ceiling 1.29 (tray side), 1.54 (tray end), and 1.56 (tray bottom), all ≥1.15 (Requirement 7, criterion 2) |
| Ceiling | `#6a7079` | Seen from below under the bottom shade: on screen `#2f3237`, luminance 0.032 |
| Light_Fixture | `#f6f6f6`, emissive | Luminance 0.92, the one Decoration brighter than the faces (Requirement 7, criterion 4); CIELAB chroma 0 (≤4, Requirement 6, criterion 1); CIEDE2000 21.7 from the Unknown grey, the nearest Health_State colour (≥20, Requirement 1, criterion 8) |

The Health_State colours are those of `HEALTH_COLOURS` in `overlays/palette.ts` (`#4caf50`, `#ffb300`, `#ff5c5c`, `#9aa0a6`), unchanged. The scratch check while first writing this design also confirmed that twelve Availability_Zone tints with pairwise CIEDE2000 ≥19 and CIEDE2000 ≥15 from every Health_State colour exist in the face-luminance band (Requirement 4, criteria 11, 12), that a Status_LED in a dark bezel window keeps ≥6:1 (Requirement 7, criterion 3), and that a Critical beacon band keeps about 6:1 against the clear colour (Requirement 5, criterion 11).

### Shared geometry when units gain depth

`placeHall` already returns `RackPlacement` with `box`, `frontFace`, `rearFace`, and `beacon`, and `EquipmentGeometry` with a `box`, `frontFace`, and `rearFace` per Equipment item; `geometry/face-layout.ts` and `geometry/component-position.ts` lay the Component_Area over each face. Today each Equipment face copies its Rack's face (`frontFace: { ...rack.frontFace, center: { ...y: midY }, height }`), so it lies on the Rack's outer plane and spans the Rack's full 0.6 m width. This spec extends the geometry with these changes:

- **The Rack's faces stay on the outer plane.** `RackPlacement.frontFace` and `rearFace` keep their plane at the footprint edge, which is now the outer plane of the posts. The Blanking_Panels (flush with that plane, Requirement 2, criterion 7) and the Rack_Slot numbers on the posts (Requirement 2, criterion 12) are placed on these faces.
- **Each Equipment item's faces lie on its own set-back box.** The Equipment `box` is recomputed to lie between the posts' inner edges with a 2 mm gap at each side, 16 mm behind the posts' outer plane at the front and at the rear, and with 4 mm of open space between the boxes of neighbouring Rack_Slots (Requirement 2, criterion 2; design choice 11). `EquipmentGeometry.frontFace` lies on the front plane of that box and `rearFace` on its rear plane, each as wide as the box (0.480 m) and as tall as the box's Rack_Slots less the gap. The face plate, the Status_LED, the face furniture, the Components, the highlight outlines, and the camera pose that faces the panel are all placed from these faces, so the units read as recessed into the frame, and an empty Rack_Slot, whose Blanking_Panel stands 16 mm further forward, reads as a closed hole.
- **The readers follow the Equipment faces.** `componentPosition`, `routeLink`, `facePanel`, and the highlight builders already read `EquipmentGeometry.frontFace`/`rearFace` and the Component_Area, so they move with the faces without a change of their own. `pickRay` changes in one place: today `pickSurface` takes the point where the ray crosses the Rack's face and tests only its height against each Equipment face. It now continues the ray from the Rack's face to the Equipment face plane behind it and hits an Equipment item only where that crossing lies inside the item's face rectangle; a crossing on a post, the side panel, the top cap, the plinth, a Blanking_Panel, or the side wall of the recess hits the Rack, which hides what lies behind it, as an empty Rack_Slot does today.
- `RackPlacement` gains `frame` (the posts, side panels, top cap, and plinth as boxes), `rearFittings` (the power strip and cable manager boxes in the channel at each side of the rear), and `cableManagerLanes` (the riser lanes of each cable manager, Requirement 8, criterion 2).
- `HallGeometry` gains `decoration` (floor tiles, walls, ceiling, door, Light_Fixtures, Cooling_Units — all Decoration), and the Cooling_Units extend `bounds` and `obstacles` so the Navigation_Controller keeps the camera out of them (Requirement 5, criteria 8, 9) and the end aisles keep their width (decisions item 28).
- The Rack_Slots shrink, because they now fill 1.80 m of the height instead of 2.0 m, the plinth and top cap taking the rest, and the Equipment face width shrinks from 0.600 m to 0.480 m because the side panels, the fitting channels, the posts, and the gaps take part of the width (design choice 11; decisions item 16). The low-equipment baseline (`packages/client/test/support/low-equipment-baseline.json`) and the Component_Area constants of the `component-labels-and-marker-overlap` bugfix are recomputed from the new geometry, and their property tests keep their meaning, as decisions item 16 states.

Because every reader takes the Equipment faces and the Component_Area from `placeHall`, the agreement property (Requirement 1, criterion 5) holds by construction: there is one source for each face. Property 1 checks it over generated Layouts, together with the recess itself, so that a geometry that put the Equipment faces back on the Rack's plane would fail it.

### Backend data flow for measured activity

Measured activity is the one new backend data path. The Inventory_Service reads the Activity_Interval of each Cloud_Connection (from `SimSettings` for the Simulated_Adapter, from the saved Cloud_Connection's adapter settings for a Production_Adapter) and, while it is above 0, asks the Cloud_Adapter for the Activity_Values once per interval, on a timer separate from the Refresh_Interval. The Cloud_Adapter reports each value already stepped (percentages down to a multiple of 10, traffic to a power of ten) with the hysteresis of Requirement 26, criterion 10, so a value that wobbles at a boundary sends no change. The Inventory_Service folds the new values into the entity and Component field values it already holds and hands the changes to State_Sync, which sends them in stepped batches of at most 1,000 changed items, at least 1 second apart, through the existing one-second grouping of `sync/scheduler.ts` (Requirement 26, criterion 11).

The batches cannot always carry a whole read within the Activity_Interval. At the scale target one Data_Hall holds about 152,000 items with Activity_Values (20,000 VMs, 2,000 Hosts, 80,000 Virtual_Interfaces, and 50,000 Network_Ports), and the Simulated_Adapter's random walk, which moves each percentage by up to 20 points against steps of 10, changes most of them at each read. Batches of 1,000 items at least 1 second apart carry at most 1,000 × T items in an Activity_Interval of T seconds: 60,000 at the Simulated default of 60 seconds and 10,000 at its minimum of 10. The Production_Adapters fit: at their minimum of 300 seconds they carry 300,000 items, against at most 20,000 VMs on AWS and 20,000 VMs with 80,000 network interfaces on Azure per Data_Hall. The design follows decisions item 50, option A, which waits for confirmation:

- State_Sync keeps, for each Data_Hall, a pending map from each item with an unsent activity change to its latest stepped values. A new read overwrites the entry of an item that is still pending (the latest value wins), adds the items it changed, and removes an item whose new value equals the value last sent for it.
- Once per second, State_Sync sends one update of at most 1,000 pending items, taken in the order of the Data_Hall's activity items by key from a cursor that moves on past each item sent and wraps around at the end. Because the cursor moves past at least 1,000 positions whenever 1,000 or more items are pending, an item that becomes pending is sent within ceil(M / 1,000) seconds, where M is the number of items with Activity_Values in the Data_Hall: 152 seconds at the scale target, and within the Activity_Interval wherever M is at most 1,000 × T.
- Each update holds at most 1,000 items, so it stays within the 1-second bound of hall-view Requirement 8, criterion 3, and State_Sync delivers it within the bounds of hall-model Requirement 7, criteria 3 and 6, counted from the moment State_Sync forms the update (Requirement 26, criterion 12; decisions item 50).

A failed activity read keeps the last values and records the failure, leaving the Unavailable mark and the failing-reads flag untouched (Requirement 26, criterion 13), because activity is not Inventory. The Cloud_Connection_Status gains the time of the last successful activity read (Requirement 26, criterion 14; decisions item 15).

### The marks of the blocks

The marks of the blocks are built once per placed geometry by pure functions and drawn by the existing and new layers. Nothing reads the camera except the size laws of the labels, which the layers already recompute when the camera has moved more than `SIZE_LAW_SLACK`.

```mermaid
flowchart LR
  HG["HallGeometry (hall-view)\nblocks, blockAisles,\nAisleSegment.kind, rows"]
  CB["render-model/color-by.ts\navailabilityZoneTints"]
  BT["render-model/block-tint.ts\nblockTintOf, ZONE_BLOCK_TINTS"]
  BM["render-model/block-marks.ts\nblockMarkLayout, rackTopLayout"]
  OD["render-model/overhead-dim.ts\noverheadKeptLinks"]
  PR["overlays/position-readout-model.ts\nblockAt, placeOf"]
  BML["renderer/block-mark-layer.ts\noutline strips, floor names,\nRack-top names"]
  SH["renderer/static-hall.ts\nRack-top tint attribute"]
  LL["render-model/link-instances.ts\nlinkDimTint"]
  OM["overlays/OverviewMap.tsx\noutline stroke"]
  LG["overlays/legend-model.ts\nblock entries"]
  GW["bench/benchmark-walk.ts\nwalkLegs captions"]
  HG --> BT
  CB --> BT
  HG --> BM
  BT --> BM
  BM --> BML
  BT --> SH
  BT --> OM
  BT --> LG
  OD --> LL
  HG --> PR
  PR --> GW
```

- **Tints.** `blockTintOf` gives each block its three tones from the index of its zone's tint in `AVAILABILITY_ZONE_TINTS`, so the block and the Availability_Zone Color_By_Mode use the same hue (design choice 28).
- **Floor.** `blockMarkLayout(geometry, tints, measure)` gives the outline strips and the floor names of every block (design choice 29). `renderer/block-mark-layer.ts` draws the strips as one instanced mesh and the names as one Bold `TextQuads`, both lying just above the floor.
- **Overhead_View.** `rackTopLayout(geometry, tints, measure)` gives the two Rack-top texts of every Row that holds Racks. The block-mark layer draws them as one more Bold `TextQuads`, which is visible only while the Overhead_View is active. The static hall gives each frame box at the Rack top a second per-instance colour, which its shader takes for the top face while the Overhead_View is active (design choice 30).
- **Links.** `overheadKeptLinks` names the Links that keep their full strength in the Overhead_View, and `linkDimTint` dims every other Link once, with the factor that the Filter uses (design choice 31).
- **Names in text.** `blockAt` names the block or the Block_Aisle at a floor point for the Position_Readout and the Guided_Walk captions, and the Legend lists each block's Block_Mark (design choice 34).

## Design decisions

These numbered choices are the points that `requirements.md` and `decisions.md` left to design. A later spec may cite them as "hall-polish design.md, design choice N".

1. **The pure shading model is the measurement oracle.** `render-model/shading.ts` computes `onScreenColour`, `onScreenContrast`, and `applyFog` as pure functions (idea 1), with the light sources emissive (Architecture, "The shading model and Base_Lighting"). The fragment shaders of every layer compute the same On_Screen_Color from the same constants, so a `@vitest/browser-playwright` example test reads back a few canvas pixels and checks them against the pure model, and the many contrast, difference, and fade criteria are property-tested against the pure model without WebGL. Base_Lighting is the model without the fog and the Requirement 6 fakes, so a contrast "at 3 m under Base_Lighting" is one number (the Measurement conventions).

2. **The hall palette lives beside the overlay palette.** The plain Rack_Frame tint, plate colours, Blanking_Panel, floor tints, Decoration greys, Light_Fixture, fog, tray, and mast colours are added to `overlays/palette.ts` as `HALL_COLOURS`, with the values of the table in "The shading model and Base_Lighting". The frame tints of the Rack_Kinds belong to their Rack_Looks (design choice 4), and the Availability_Zone tints to `render-model/color-by.ts` (design choice 6); the properties iterate over all three sources. The Health_State colours and `OVERLAY_TEXT_STYLES` are unchanged.

3. **Rack_Frame and unit geometry extend `place-hall.ts`.** The frame parts, the set-back Equipment box with its own front and rear faces, the Blanking_Panels on the Rack's outer faces, and the rear fittings are fields of `RackPlacement`, `EquipmentGeometry`, and the geometry (Architecture, "Shared geometry"); no new geometry module is created, so the one source rule holds. The Rack's `frontFace` and `rearFace` stay on the posts' outer plane, and each Equipment item's `frontFace` and `rearFace` lie on the front and rear planes of its own box, 16 mm behind that plane. The concrete dimensions are design choice 11 below.

4. **A Rack_Look is part of the Extension client part.** `extensions/<name>/appearances.ts` gains a `rackLook` on each `OverviewAppearance`-bearing Rack_Kind: a frame tint (the Host_Rack, VM_Rack, Network_Rack, and Generic_Rack tints of the hall palette table) and a top-cap band that reuse the Overview_Map cell's outline and pattern, so the 3D hall and the Overview_Map speak one vocabulary and the existing `same-overview-look` check keeps the Rack_Kinds apart (Requirement 2, criteria 9, 11; decisions item 19). No new appearance identifier is added to any Extension_Declaration (Requirement 1, Architecture rules).

5. **Equipment shapes are face styles in the Extension three.js parts.** The host, VM, switch, and generic shapes of Requirement 3 are the fragment shaders of `extensions/<name>/three-appearances.ts` (the `server`, `switch`, and `generic` face styles already exist; this spec enriches them with the bezel, handles, drive bays, vents, port rows, badge, and disk-shelf), reserved from the Component_Area through `face-furniture.ts` so no Component covers a shape feature (Requirement 3, criteria 9, 10). The Resource_Category_Icon set is drawn for Rackwalk and bundled, never a provider icon (Requirement 3, criterion 7; decisions item 39).

6. **The Extension client parts register their Quantity_Gauges and Color_By_Modes; the core stays kind-free.** Requirement 1, criterion 3 lets the Hall_Renderer choose no look by comparing a kind name with a fixed name, and Requirement 4, criteria 1 and 2 give the gauges to the compute appearances. So no core module names a kind or a field; the client part of each Extension registers its gauges and modes through `registerClientPart`, as it registers its appearances, and an appearance already names a field of its entity where it draws one (the `FaceLabel.field` of the Generic client part, generic-resources design choice 12).
   - **Gauges.** An `EquipmentAppearance` gains `gauges`, each a Quantity_Gauge with the field it reads, a label, a form (bar or pips), a `QuantityScale`, whether a value of 0 counts as no value, and whether the field is an Activity_Value (for the staleness of Requirement 26, criterion 18). A `ComponentAppearance` gains an optional `trafficMark` naming its two traffic fields (Requirement 26, criterion 17).
   - **Modes.** A `ClientExtensionPart` gains `colorByModes`, each with a mode identifier, a label, the Equipment appearance identifiers it applies to, the field it reads, a `QuantityScale`, and the Capability_Set feature it needs, if any. The identifiers come from `COLOR_BY_MODES` in `contract/src/settings.ts` (design choice 18). `registerClientPart` leaves out, as a conflict, a mode whose identifier is not in `COLOR_BY_MODES`, is `none` or `availability-zone` (which the core provides), or is already registered by another part.
   - **The Compute client part** (`packages/client/src/extensions/compute/appearances.ts`) registers on `compute-vm-server` the vCPU gauge (`vcpuCount`, pips, one per power of two from 1 to 128, 0 is no value), the memory gauge (`memoryBytes`, bar, base-2 logarithm from 0.5 GiB to 2 TiB in 12 equal steps, 0 is no value), and the activity CPU and memory gauges (`cpuUtilization`, `memoryUtilization`, bar, percent in steps of 10 points, Activity_Values); on `compute-host-server` the CPU and memory gauges (`cpuUtilization`, `memoryUtilization`, percent in steps of 10 points); and the modes `vm-size` (`vcpuCount` on `compute-vm-server`, the vCPU steps), `host-cpu` and `host-memory` (on `compute-host-server`, percent), and `vm-cpu-activity` (`cpuUtilization` on `compute-vm-server`, percent, needing the `vm-activity` feature). The Network client part registers the traffic mark on `network-port` and `virtual-interface` (`trafficInBitsPerSecond` and `trafficOutBitsPerSecond`, three steps over the powers of ten).
   - **The core** keeps only kind-free helpers. `render-model/quantity.ts` turns a `QuantityScale` and a field value into a step or "no value" (pips per power of two, base-2 logarithmic steps over a range, percent rounded down to a step, powers of ten), and lays out the gauges of a face in the space that `face-furniture.ts` reserves. `render-model/color-by.ts` gives the palette of a mode with n steps, whose relative luminance rises strictly with the step (Requirement 4, criterion 8), resolves the stored mode against the registered modes and the Capability_Set of the opened Data_Hall's Cloud_Connection, and gives each Equipment item its face colour: the palette colour of its step where its resolved appearance is one that the mode lists, and the neutral face colour otherwise (Requirement 4, criterion 6). The Availability_Zone mode is generic and lives in the core: it colours every Equipment item by the zone of its Row, with the tints of `AVAILABILITY_ZONE_TINTS`.
   - The Equipment layer draws the gauges as extra instances and passes the Color_By face colour as the plate instance colour; the Status_LEDs and Rack_Beacons keep the Health_State colour (Requirement 4, criterion 7). The active mode is a Rackwalk_Setting (design choice 18). A stored mode that is not offered, because no registered client part provides it, its Extension is not enabled, or the Capability_Set lacks its feature, applies as None (Requirement 4, criterion 13).
   - Requirement 4, criterion 4 offers the VM and Host modes whatever Extensions are enabled; decisions item 49 proposes offering each registered mode only while the Extension whose client part registers it is enabled, and the Color_By menu follows that proposal, which waits for confirmation.

7. **The room is Decoration in the geometry, drawn by a decoration layer.** The floor tiles, walls, ceiling, door, Light_Fixtures, and Cooling_Units are `HallGeometry.decoration`, drawn by `renderer/decoration-layer.ts` as instanced boxes and tiled planes. Decoration takes no tooltip, highlight, focus, or pick, passes a pick through to what is behind it, keeps 1.5 m clear of each Equipment face, and keeps CIEDE2000 ≥20 from each Health_State colour (Requirement 1, criteria 6 to 8). The pick-through is `pickRay` ignoring Decoration (it already tests only Rack boxes, Equipment, Components, and Links), so the recess change of "Shared geometry" is its only change. While the Overhead_View is active, the camera stands 6 to 30 m above the floor, above the ceiling at 3.4 m, so the decoration layer leaves out the ceiling and the Light_Fixtures (Requirement 5, criterion 12): their meshes are not drawn while the Overhead_View is active, and entering or leaving the Overhead_View is a camera animation and an input of the frame need (Architecture, "The frame loop becomes on-demand"). The pools of light and the floor sheen stay: the Light_Fixtures still exist in the geometry while they are not drawn, so Requirement 6, criteria 2 and 7 still hold, and the pools mark the lit aisles from above, which is what the Overhead_View is for. The sheen then shows as a highlight on the floor between each pool and the camera's floor point, at 2.7 / (h + 2.7) of the distance from the pool's centre to that point for a camera h metres up. Dropping them would make the floor seen from above flat and would need a second set of floor shader constants for one camera mode.

8. **The lighting fakes are shader terms on Base_Lighting, no shadow maps.** The pools of light, floor sheen, contact shadows, shadows between units, and glow are computed in the floor and face and indicator fragment shaders from the Light_Fixture positions and the face edges, without a shadow map and without drawing the Racks or Equipment twice (Requirement 6, criterion 8). They are a uniform block `LIGHTING` that the Reduced_Detail_Mode zeroes (Requirement 6, criterion 9).

9. **Cable lanes and risers are a pure function of the Link key.** `geometry/link-route.ts` gains `laneOf(linkKey, lanesAcross, layers)`, which gives a lane `{ across, layer }` from a hash of the Link key. The Cable_Trays use it with 30 lanes across and 3 layers (`TRAY_LANES_ACROSS`, `TRAY_LAYERS`), and the cable managers with 2 lanes across and 10 layers in their depth (`CABLE_MANAGER_LANES_ACROSS`, `CABLE_MANAGER_LAYERS`, design choice 11). `routeLink` routes each Link from its Component along the Equipment face to the nearer side of the Rack, across the post into the channel, up the Rack's vertical cable manager in the lane that the key gives, across the top cap, and up into the Cable_Tray above the Row, where it takes the tray lane that the key gives (Requirement 8, criteria 1, 2). The Cable_Trays hang from 2.8 m over the Row's centre line, so the stretch from the top of the cable manager at 2.0 m to the tray is a run across the top cap to below the tray's edge and a rise straight up within the tray's width; decisions item 51 proposes adding that stretch to the places of Requirement 8, criterion 4, and the design follows the proposal, which waits for confirmation. The lane is a hash of the Link key alone, so adding or removing one Link leaves every other route unchanged (Requirement 8, criterion 3), and every point of the route lies in a tray, a cable manager, the face run, or the run and rise of item 51 (Requirement 8, criterion 4). The brightness of each Link is a factor in `[0.85, 1.15]` from the key, kept nearer its own Health_State colour than any other (Requirement 8, criterion 5; decisions item 4). The Network_Cable width and tier cue are the Network client part (design choice 5).

10. **Text uses IBM Plex Sans, bundled, with a mipmapped SDF atlas.**
    - **The font.** IBM Plex Sans, under the SIL Open Font License 1.1, as the `LICENSE` file of the `@fontsource/ibm-plex-sans` package states. The build bundles three weights of its Latin subset, which covers the atlas charset (printable ASCII and the Latin-1 Supplement): Regular 400 for the overlay body text, Medium 500 for the labels of the Hall_View (the weight the atlas uses today), and Bold 700 for the Short_Rack_Name and the Row sign titles (Requirement 9, criteria 2 and 4). The woff2 files are 22 to 24 kB each and are bundled unmodified from that package, which `@rackwalk/client` declares under `dependencies`, because files in `src/` import them as Vite asset URLs; the browser fetches them from the Rackwalk_Backend's origin only (Requirement 1, criterion 1; Requirement 9, criterion 1). IBM Plex Sans is chosen over Inter, also OFL-1.1 with a bold weight, because every Plex digit has the same advance of 0.600 em, so Rack_Slot numbers, counts, and the Position_Readout do not shift as digits change, and because its bold Short_Rack_Name is narrower: the longest one, `row-999/rack-999`, is 8.74 em in Plex Bold against 9.41 em in Inter Bold (measured with `opentype.js` on the two packages' Latin files, the larger of the kerned and unkerned advance). `overlays/styles.ts` names the same family for the Overlay_Panels.
    - **Load before the atlas.** `@mapbox/tiny-sdf` draws each glyph with the canvas `font` property, and a canvas silently falls back to another font while the named one has not loaded. So the bootstrap creates one `FontFace` per bundled weight, adds each to `document.fonts`, and awaits `load()` of all three before it calls `buildGlyphAtlas`. If a weight fails to load, the bootstrap builds the atlas with the fallback stack `system-ui, sans-serif`, records the failure once in the client log, and the hall still opens (Error Handling).
    - **Two atlases.** One atlas holds one weight, so the renderer builds two, Medium and Bold, each one texture with its own `TextQuads` mesh, one draw call each.
    - **Mipmaps without bleed.** Requirement 9, criterion 5 leaves a label out below 4 pixels of em height, so a glyph drawn at the atlas size of 32 pixels is minified by at most 8 times before it is left out, and the atlas needs mip levels 0 to 3. A coarser level averages neighbouring texels, so with today's `ATLAS_PADDING` of 1 the ink of one glyph would bleed into the quad of its neighbour from level 1 on. The packer therefore places each glyph cell on an 8-texel grid, rounds each cell up to a multiple of 8 texels, and keeps at least 8 empty texels between cells (`ATLAS_PADDING` 8), so that no texel of levels 1 to 3 covers two glyphs. The atlas builds its four levels itself, each a 2 × 2 box filter of the level above it, and uploads exactly those levels through `DataTexture.mipmaps`, so the GPU never samples a coarser level in which glyphs would merge. The texture uses `LinearMipmapLinearFilter` for minification, and the fragment shader's `fwidth` smoothing stays. The SDF already resolves a glyph by its coverage of each pixel (Requirement 9, criterion 9). Text fade and the minimum sizes of Requirement 9 are pure size functions in a new `render-model/text-size.ts`, applied as a per-label opacity and a leave-out in the vertex shader (design choice 10 of hall-view keeps the atlas instanced).

11. **Concrete Rack_Frame geometry.** The Rack keeps its footprint of 0.6 m by 1.2 m and its height of 2.0 m (hall-view design choice 11). **[Amended 2026-12-03 (Requirement 39, decisions items 85, 93): the Rack is now 1.0 m deep, not 1.2 m; design choice 39 below gives the depth and the numbers that follow from it, and the height and width parts of this choice are unchanged. The VM_Rack now defaults to 30 Rack_Slots, not 40; design choice 40 below gives the slot height and face height that follow.]** Across the width, from each side panel inward:

    | Part | Each side | Both sides | Notes |
    |---|---|---|---|
    | Side panel | 0.010 m | 0.020 m | The full depth and height of the Rack |
    | Fitting channel | 0.020 m | 0.040 m | Between the post and the side panel, the full depth of the Rack. At the rear it holds the rear fittings; at the front it is open and empty |
    | Post | 0.028 m | 0.056 m | Front and rear, 0.028 m wide on the face and 0.015 m deep; wide enough for the Rack_Slot number "48" in IBM Plex Sans Medium at 20 mm, which is 24 mm wide. The face run of a Link crosses the post on its outer face into the channel, as real cables pass outside the rails |
    | Gap between post and Equipment box | 0.002 m | 0.004 m | Open space that separates each unit from the frame |
    | Equipment box and face | | 0.480 m | The width of a 19-inch equipment face (482.6 mm), the width real units have in a 600 mm rack |
    | Total | | 0.600 m | |
    | Top cap | | 0.600 m | The full width, over the side panels |
    | Top-cap label width | | 0.560 m | The top cap less a 0.020 m margin at each side |

    - **Rear fittings.** In each rear fitting channel, the vertical cable manager stands at the rear opening, 0.020 m wide and 0.10 m deep from the rear outer plane, with `cableManagerLanes` of 2 lanes across and 10 in its depth, and the power strip stands directly in front of it, 0.020 m wide and 0.06 m deep. Both run from the plinth top to the top cap bottom. They lie outside the width of the Equipment boxes, between the rear posts and the side panels (Requirement 7, criterion 5). Every Link_Kind declared today connects rear Components; a Link from a front Component would rise in the front channel, to which `cableManagerLanes` also applies, without drawn fittings.
    - **Height.** The plinth is 0.08 m tall and the top cap 0.12 m tall; the Rack_Slots fill the 1.80 m between the plinth top (0.08 m) and the top cap bottom (1.88 m), so a 20-slot Host_Rack has slots of 0.090 m. **[Amended 2026-12-03: the default VM_Rack now has 30 Rack_Slots of 0.060 m, not 40 of 0.045 m; a 40-slot Rack stays at 0.045 m (design choice 40).]** The top cap holds the Rack_Look band and, on its front and rear faces, the Rack label: the Short_Rack_Name at 56 mm and the Rack_Kind's name at 32 mm below it (Requirement 9, criterion 2), 88 mm of em height in the 120 mm of the cap.
    - **Depth.** Each Equipment box sits 0.016 m behind the posts' outer plane at the front and at the rear (above the 15 mm minimum of Requirement 2, criterion 2), with 0.004 m between the boxes of neighbouring Rack_Slots (above the 2 mm minimum), and its `frontFace` and `rearFace` lie on its own front and rear planes (design choice 3). The Blanking_Panels lie on the posts' outer plane (Requirement 2, criterion 7) and span the 0.484 m between the posts. **[Amended 2026-12-03: the Rack is 1.0 m deep (design choice 39), so each Equipment box is 1.0 − 2 × 0.016 = 0.968 m deep, not 1.168 m; the set-back, the gaps, and the Blanking_Panels are unchanged. The space between the boxes' front and rear planes is now the Rack_Core (design choice 41).]**
    - **Labels fit.** The longest Short_Rack_Name at positions up to 999, `row-999/rack-999`, is 8.742 em wide in IBM Plex Sans Bold, 490 mm at 56 mm, which leaves 70 mm of the 0.560 m top-cap label width (Requirement 9, criterion 3; Property 17). Every Plex digit is 0.600 em wide, so no other position is wider. The longest Rack_Kind name of today, `Network_Rack`, is 222 mm at 32 mm in Plex Bold.
    - **Numbers.** The Rack_Slot numbers are drawn on the left front and rear posts at 60 percent of the slot height, at most 20 mm (Requirement 2, criterion 12); for every slot count from 1 to 48 the slot height is at least 37.5 mm, so every number is drawn at 20 mm.
    - Nothing but the Rack_Beacon exceeds 2.0 m, so hall-view Property 2 holds (Requirement 2, criterion 13; decisions item 16), with the rises of Links into the Cable_Trays (design choice 9; decisions item 51) counted among the parts that may block a sight line (Property 5). These replace the opaque box and label strip of `render-model/static-hall.ts`.

12. **Hot and cold aisles from the `AisleSegment.face`.** A front aisle (`AisleSegment.face === "front"`) is a Cold_Aisle, drawn with perforated tiles and a cool low-chroma tint; a rear aisle is a Hot_Aisle, plain tiles and a warm tint (Requirement 5, criteria 2, 3; decisions item 27). The outer, end, and cross aisles are neither. The aisle signs hang above each end of each Cold_Aisle and Hot_Aisle, and the Row sign moves onto the Cooling_Unit's end face (Requirement 5, criteria 4, 7; decisions item 28).

13. **Interaction feedback is three outline passes and a pulse, all instanced.** The Hover_Outline, Focus_Outline, Selected_Item highlight, and each Association_Highlight extend `render-model/highlight-instances.ts` (it already carries the selection and association highlights). The See_Through_Outline is the same highlight geometry drawn in a second pass after every opaque layer, with the depth function `GreaterDepth` (WebGL `GREATER`) and depth writes off: a fragment of the outline passes only where the depth buffer already holds something nearer to the camera, so the pass draws exactly the parts of the highlighted Hall_Items that other parts of the Data_Hall hide, and the first pass, with the usual `LessEqualDepth` test, draws the parts in view (Requirement 13, criteria 9, 10; decisions item 7). The second pass uses a style of its own that differs without colour from the highlight in view, a dashed line of half the outline width, and it is one more instanced draw of the existing highlight instance buffers for each highlight style, so it adds a fixed number of draw calls, independent of the number of highlighted items. The Change_Pulse is a short growing white or grey outline in `render-model/change-pulse.ts`, drawn for the Equipment items a change set named, capped at the 200 nearest the camera that the view can show when more than 200 changed, with the Overview_Map marking the Racks (Requirement 16, criterion 4; decisions item 25). All outline passes are instanced; none adds a per-item draw call.

14. **Off_Screen_Cues and the Floor_Guide are pure.** `navigation/off-screen.ts` gives, for a camera pose, the set of Off_Screen_Cues of Requirement 13, criteria 1 to 3 (the Selected_Item, the Associated_Items and group members by 45° sector, and the Critical Equipment by 45° sector), each exactly the items of those criteria outside the field of view (Requirement 13, criterion 6). Criteria 2 and 3 together could give 16 sector cues against the limit of 9 in criterion 4, so each 45° sector gives one sector cue that carries two parts, the count of Associated_Items and group members and the count of Critical Equipment (either possibly 0), each with its nearest item; with the `selected` cue that is at most 1 + 8 = 9 cues and nothing is dropped (user decision). The overlay draws the Critical part of a cue in a style that differs without colour from the associated part and the `selected` cue (criterion 3). `navigation/floor-guide.ts` gives the shortest path in the Walkable_Area from the camera to the panel pose of the Selected_Item, every point walkable and the length within 0.1 m of the shortest path (Requirement 13, criterion 8). Both are drawn by an overlay and a floor-marks layer; both are instanced and need no animation under reduced motion (Requirement 13, criterion 11).

15. **The Filter is a pure match plus a dim shade.** `selection/filter.ts` holds the Filter (chosen values per group) and `filterMatches(item, filter)`: an Equipment item matches when it matches at least one chosen value of every group that has a chosen value (Requirement 14, criterion 1). The set of Dimmed_Items equals the Equipment items the Filter does not match (Requirement 14, criterion 4). A Dimmed_Item keeps its hue: the shader scales the item's linear RGB by one factor k, which keeps the ratios between the three channels and therefore the CIELAB hue angle (a scaling of X, Y, and Z scales a* and b* by the same factor), instead of mixing the colour toward the frame colour, which would move its hue toward the frame's. The factor brings the item's luminance Y toward the luminance Y_f of the front of its Rack_Frame: k = (Y_f + 0.35 × (Y − Y_f)) / Y, clamped so that no channel exceeds 1. The luminance difference from the frame then falls to 35 percent of its usual value, and so does the On_Screen_Contrast's excess over 1, (C − 1) = (Y − Y_f) / (Y_f + 0.05). Requirement 14, criterion 2 says "at most 35 percent of their usual On_Screen_Contrast", which as a ratio cannot be reached for a usual contrast below 2.86, such as the 1.69 of a unit face against its frame, because no contrast ratio is below 1; decisions item 52 proposes the reading above and waits for confirmation. The scratch check found no change of the hue angle for the unit faces, the Health_State colours, and the frame tints at their factors. The factor is a per-instance attribute that the Filter sets for the Dimmed_Items and leaves at 1 for the rest. Dimmed_Items stay selectable and keep the Tab and Next_Issue order (Requirement 14, criterion 5; decisions item 21). A State_Sync update re-applies the Filter to the changed items (Requirement 14, criterion 8), and opening another Data_Hall clears it (criterion 9).

16. **The movement additions extend the Navigation_Controller and the key map.** The Overhead_View, the zoom (hold key and scroll), the run key (Shift), the click-to-walk, and the Viewpoint_History are added to `navigation/navigation-controller.ts` and `input/key-map.ts` (design choice 13 of hall-view). The Overhead_View lifts the camera to 12 m pitched 60° and pans at 4× walking speed within the walls, leaving the camera at the nearest walkable point on exit (Requirement 15, criteria 1 to 4; decisions items 5, 24). The zoom narrows the field of view to one third (hold key) or in 10 percent steps (scroll `deltaY`, unused today), applied to the draw set, picking, and the pixel sizes (Requirement 15, criteria 6 to 8). The run key is Shift with a movement key, 3× speed, at most 8 m/s (decisions item 9). The click-to-walk moves along the shortest walkable path (Requirement 15, criterion 10). The Viewpoint_History keeps 20 poses and the Back key returns (Requirement 15, criteria 11, 12). The key map gains the Overhead_View, zoom-hold, Back, hide-panels, full-screen, picture, Guided_Walk, Legend, Filter, Settings, sound, and position keys, and Requirement 15, criterion 16 (no two commands share a key, except escape and Clear_Selection on Escape) is a property over the key map, which already holds for the hall-view bindings. A layout can put a key-bound character on a code-bound key (Dvorak produces "," on `KeyW`, and some layouts produce "c" on `KeyA`), so the key map gives `code` bindings precedence over `key` bindings (user decision, task 19.6): after the Focus_Switch_Key, which still comes first, an event whose `code` is a movement or Turn_Key code starts that command only, and its `key` is not matched; the key release follows the same rule (Property 24).

17. **The Legend is a model derived from the registry.** `overlays/legend-model.ts` builds the Legend entries from the same tables the Hall_Renderer draws from: the appearance registry, the Health_State icon table, the Link pattern table, the state-cue table, the Power_Indicator table, the highlight style table, and the Quantity_Gauges and Color_By_Modes that the client parts register, with `stepPalette` and `AVAILABILITY_ZONE_TINTS` (Requirement 4, criterion 14; Requirement 12, criteria 4, 5; design choice 6). The entries equal the cues the Hall_Renderer can draw for the current declarations, one per cue (Requirement 12, criterion 5), so a new kind or appearance adds its Legend entry with no Legend change. Each sample has a text name (Requirement 12, criterion 6).

18. **The Settings_Panel and the new settings extend the contract schema.** `contract/src/settings.ts` adds five fields to `RackwalkSettings`: `lookSensitivity` (0.25 to 4, default 1), `invertedLook` (default off), `fieldOfView` (45 to 75, default 60), `sound` (default off), and `colorByMode` (an identifier of `COLOR_BY_MODES`, default `none`; design choice 6). `rackwalkSettingsSchema` gains them, and the `PUT /api/settings` route and the stored-row reader fill a missing field from the stored value or the default, keep rejecting an unknown key, and write the new shape at the next change, so a row written before the fields exist reads with the old fields as stored and the new fields at their defaults (Requirement 17, criteria 11 to 14; decisions item 33). The client's field-by-field `sanitizeSettings`/`applyPatch` (`settings/settings.ts`) gain the same fields. `STORED_SETTINGS_SCHEMA_VERSION` stays 1 because the migration reads old rows; the design marks this as the one point where the new fields rest on the migration rule rather than a version bump (decisions item 33).
   - **Where the Color_By menu and the sound control sit (user decision, task 33 checkpoint).** With task 32.3's "Color by" fold and task 32.8's sound control in a panel of its own, the Overlay_Panels covered 25.4 percent of a 1366×768 viewport, over the 25 percent limit of Requirement 11, criterion 5. The user decided: the Color_By menu (`overlays/ColorByControl.tsx`) moves into the "View layers" fold, below the rows of the View_Layer_Control in the same panel, and `FOLD_IDS.colorBy` is removed; the Settings_Panel keeps its own Color_By menu. The sound control (`overlays/SoundControl.tsx`) is a bare button in the top bar, as tall as the toggles of the folded controls, with no panel around it and no gap kept for the pending statement, which shows only while the sound is pending. Its live region stays in the page, hidden visually and out of the top bar's flow while empty, so that screen readers still announce the statement (Requirement 22, criterion 8).

19. **A View_Link is a pure query-string codec.** `overlays/view-link.ts` encodes the Data_Hall identifier, the camera pose (position in centimetres, heading and pitch in tenths of a degree), and the selection key into query parameters, and decodes them back, so writing and reading round-trip to within 1 cm and 0.1° (Requirement 18, criterion 10). The codec keeps every other query parameter including `bench`, replaces the history entry at most every 500 ms, caps the path and query at 2,048 characters (`RETURN_TO_MAX_LENGTH`), drops the selection key when too long, and never writes a parameter into the page as markup (Requirement 18, criteria 2, 8, 9, 11). The parameter names are chosen here and are not `bench` (decisions item 31).

20. **Console_Links are built by the Provider_Supports and gated by the backend.** `ProviderSupport` gains an optional `consoleLink(target): string | undefined` per Production_Adapter; the Compute, Generic, and Network parts build AWS and Azure addresses from the identifier, Region, and kind (Requirement 19, criteria 7 to 9). A new route `GET /api/console-link` (`server/hall-routes.ts`) calls the builder within a Session and returns only an address that passes the allowlist of Requirement 19, criterion 6 (`https`, no user/password/port, host `console.aws.amazon.com` or `<Region>.console.aws.amazon.com` for AWS, `portal.azure.com` for Azure), recording any address a builder returned outside the rules; a non-matching or absent address returns "no Console_Link" (Requirement 19, criteria 5, 6, 12). The client checks the address against the same rules again and opens it with `noopener` and `noreferrer` (criterion 11). The Simulated_Adapter builds none (criterion 10). The AWS instance address form is `https://console.aws.amazon.com/ec2/home?region=<Region>#InstanceDetails:instanceId=<id>` and the Azure form is `https://portal.azure.com/#@/resource<resourceId>/overview`, as public console documentation shows ([AWS EC2 console link format](https://airflow.apache.org/docs/apache-airflow-providers-amazon/stable/_api/airflow/providers/amazon/aws/links/ec2/index.html); [Azure portal resource link format](https://learn.microsoft.com/en-us/answers/questions/2224966/can-i-construct-a-url-link-to-open-a-specific-api)). Content was rephrased for compliance with licensing restrictions.

21. **Presentation aids are shell controls.** Hide-panels, full-screen, save-picture, and the Guided_Walk are controls and keys in the shell (`overlays/` and `input/key-map.ts`). The picture is the WebGL frame without the overlays, saved as a PNG from the drawing buffer (Requirement 20, criterion 4; decisions item 46 leaves the overlays out of it). The Guided_Walk drives the Navigation_Controller along the Benchmark_Walk path (`bench/benchmark-walk.ts`) with captions, stopped by any input (Requirement 20, criteria 5 to 8).

22. **Sound is Web Audio, generated or bundled.** `audio/sound.ts` generates the Ambient_Sound and the Critical_Chime with the Web Audio API (or plays bundled assets), off by default, stored in the Rackwalk_Settings, started on the first user input after the browser allows it, silenced when the page hides (Requirement 22; decisions item 30). No audio is fetched from another origin (Requirement 1, criterion 1).

23. **Forced colors and increased contrast are CSS and a second overlay palette.** The Overlay_Panels follow `forced-colors: active` with system colours and borders, and `prefers-contrast: more` with a 7:1 overlay palette (`OVERLAY_TEXT_STYLES_HIGH_CONTRAST` in `overlays/palette.ts`), checked by a property as `OVERLAY_TEXT_STYLES` is checked at 4.5:1 (Requirement 23, criteria 4, 5; decisions item 36). The Legend keeps its colour samples in their own colours (Requirement 23, criterion 3), and the Hall_View canvas keeps its own colours in both modes (criterion 7). `axe-core` runs over the overlays in each mode (criterion 6).

24. **The Middle_Out_Order is backend layout code.** A new pure module `packages/backend/src/layout/middle-out.ts` gives `middleOutOrder(slotCount, height)`, the first Rack_Slots in the order of Requirement 24's Middle_Out_Order definition (nearest the Rack middle first, higher run first on a tie). `firstFreeRun` in `packages/backend/src/layout/map-layout.ts` is replaced by a scan in that order (Requirement 24, criterion 1). Only the Layout_Mapper uses the order: the client draws whatever Rack_Slots the Layout gives, so the order is not part of the contract. The one-time re-placement of a Data_Hall whose stored Layout predates the order re-places each non-Layout_Definition Equipment item within its Rack in the order of its previous first Rack_Slots, keeping every Equipment item in its Rack and every Rack in its Row, recording the re-placement, and at most once per Data_Hall (Requirement 24, criteria 5, 6; decisions item 12). A marker stored with each Data_Hall's Layout records that the Data_Hall is placed in the Middle_Out_Order; a stored Layout without the marker predates the order, and the mapping that re-places it sets the marker, so the re-placement happens at most once. It needs the exception that decisions item 12 proposes in hall-model Requirement 3, which waits for the user's confirmation.

25. **Tags are a search field of the Compute_Extension.** `extensions/compute.ts` declares the field `tags` (`string-list`, "Tags", `searchField: true`, not `forDisplay`) for Host and VM, as the Generic_Extension declares its `tags` (`extension-generic/src/declaration.ts`). The AWS and Azure Provider_Supports read the tags from the `DescribeInstances` response and the virtual-machine resource they already read, as `name=value` entries in tag-name order by UTF-16 code units (the `tagEntries` helper of `extension-generic/src/provider/shared.ts`, which moves to a shared place or is re-implemented in the Compute provider), and the Simulated_Adapter generates zero to three tags from a fixed list, deterministic from the seed (Requirement 25). The backend search reads the Compute search fields once the "entity" wording of decisions item 13 is confirmed (`search-service.ts` already indexes every entity's search fields; only hall-model Requirement 8, criterion 15 waits).

26. **Activity reads are a separate Inventory_Service timer and a stepped batch in State_Sync.** The Inventory_Service reads the Activity_Values of each Cloud_Connection once per Activity_Interval while it is above 0, on a timer separate from the Refresh_Interval, with the Cloud_Connection's credentials (Requirement 26, criterion 5). The Cloud_Adapter steps and applies hysteresis to each value (Requirement 26, criterion 10); the Simulated_Adapter generates a deterministic random walk from the seed and the read time (criteria 8, 9); the AWS adapter reads CloudWatch `GetMetricData` and the Azure adapter `metrics:getBatch` as decisions item 37 specifies (criteria 6, 7). State_Sync sends the changes of the reads in updates of at most 1,000 items, at least 1 second apart, through the existing one-second grouping (criterion 11), from a per-Data_Hall pending map in which a later read replaces an unsent value and a rotating cursor sends every pending item within ceil(M / 1,000) seconds, M being the Data_Hall's number of items with Activity_Values (Architecture, "Backend data flow for measured activity"). This follows decisions item 50, option A, which waits for confirmation: at the scale target the Simulated_Adapter changes up to about 152,000 items in one read, while the batches carry at most 60,000 within its default interval of 60 seconds, so "all within the interval" cannot hold there. The Production_Adapters, at their minimum interval of 300 seconds, carry up to 300,000 items, more than any Data_Hall within the scale target holds, so for them every change of a read is still sent within the interval. A failed read keeps the last values and records it without changing the Unavailable or failing-reads flags (criterion 13). No default Health_Rule reads an Activity_Value (criteria 15, 16). Activity is off by default for the Production_Adapters (decisions item 34).

27. **The Reduced_Detail_Mode is uniforms and a few dropped meshes.** Each effect's treatment in the Reduced_Detail_Mode table of Requirement 27 is realised by the `LIGHTING` uniform block set to zero, the Link style switched to `pixel-line` (already done, `link-instances.ts`), the vent/drive-bay/port/sled shader branches turned off, the power-strip, cable-manager, Rack_Slot-number, and perforation meshes left out, and the Light_Fixtures drawn as unlit strips. The Rack_Frame, set-back boxes, alternating shades, Blanking_Panels, Rack_Look, badge, Quantity_Gauges, Color_By_Modes, floor tiles and tints, walls, ceiling, door, Cooling_Units, fog, cable lanes and risers, text and outlines, and the Arrival_Transition and Change_Pulse are kept, as the table states. The mode stays a render setting, not a state change (hall-view design choice 6).

28. **The Block_Tint is three tones derived from the zone's Color_By tint, with a precomputed table** (glossary, Block_Tint; Requirement 28, criteria 1, 3, 5, 10 to 12, and 20; decisions items 54, 55, and 58).
    - **Same hue as the Color_By tint.** `availabilityZoneTints` (`render-model/color-by.ts`) gives the zones of a Data_Hall's Rows the tints of `AVAILABILITY_ZONE_TINTS` in the order of the zone names by code units, from the first again beyond the twelfth. `blockTintOf(block, zoneTints)` in the new `render-model/block-tint.ts` looks up the tint that this map gives the block's zone, takes its index in `AVAILABILITY_ZONE_TINTS`, and returns `ZONE_BLOCK_TINTS[index]`. The Regional_Block takes `REGIONAL_BLOCK_TINT`. A zone therefore has the same hue on the floor, on the Rack tops, on the Overview_Map, and in the Availability_Zone Color_By_Mode, and it takes the next hue when a zone whose name sorts before it joins the Data_Hall, as decisions item 54 records. Ordering the tints by block would part the floor tint from the Color_By tint, which choice 6 of the amendment rules out.
    - **Three tones, not two.** Each Block_Tint has an `outline` tone for the floor outlines, a `rackTop` tone for the Rack tops of the Overhead_View, and a pale `name` tone for every name and for the outline on the Overview_Map. The two dark tones cannot be one tone. A tone dark enough for the Rack tops shows at about 1.16:1 against the floor, under the 1.5 of criterion 3. The outline tone on a Rack top shows at about 2:1 against the frame fronts, brighter than the Rack_Look tints that the Overhead_View keeps beside it, and the names on it fall to about 4.9:1 for some tints. The `rackTop` tone keeps the 1.35 of the Rack contrast marks. Neither dark tone reaches the 3:1 of criterion 20 against the Overview_Map background (`SURFACES.panel`, `#15191e`; 1.88 to 1.91 for the outline tone), so the map draws the outline in the `name` tone.
    - **The derivation.** `deriveBlockTint(zoneTint, frameTints)` is the pure function behind the table. It takes the CIELAB hue angle h of the zone tint, or no hue for the Regional_Block, fixes the chroma at `BLOCK_TINT_CHROMA` = 6 (0 for the Regional_Block), and scans the CIELAB lightness upward in steps of 0.1. At each step it converts (L*, 6, h) to 8-bit sRGB with the new `labToHex` of `a11y/colour.ts`, which returns null outside the sRGB gamut, and keeps the first colour that passes the tone's tests:
      - `name`, from L* 80: a CIEDE2000 difference of at least 20.5 from each Health_State colour, and at least 4.5:1 against the floor tile as drawn (`onScreenColour(HALL_COLOURS.floorTile, "py")`, `#3b3f44`).
      - `rackTop`, from L* 15: under the top shade (`onScreenColour(tone, "py")`), at least 1.35:1 against the front of every frame tint in `frameTints`, at least 20.5 from each Health_State colour, and the `name` tone at least 4.5:1 against it.
      - `outline`, from L* 20: under the top shade, at least 1.7:1 against the floor tile as drawn and at least 20.5 from each Health_State colour.
      - Every tone, both as given and under the top shade where it is drawn on a top face, has a chroma of at least 4 and less than 12 and a hue within 5 degrees of h; a Regional tone has a chroma of at most 2.

      The margins over the criteria (20.5 over 20, 1.35 over 1.29, and 1.7 over 1.5) absorb the 8-bit rounding of the On_Screen_Colors. The lowest passing lightness keeps each mark as quiet as the criteria allow. The `frameTints` are the plain frame tint and the frame tints of the Rack_Looks of the Compute, Network, and Generic client parts (the hall palette table), passed in so that the core names no Extension. `ZONE_BLOCK_TINTS` and `REGIONAL_BLOCK_TINT` are the function's results, written into the module as constants so that no frame derives them. A unit test checks that each constant equals `deriveBlockTint` over the real modules, and Property 39 checks the hue rule, so the table and the function cannot drift.
    - **The table.** The values below come from a scratch run of the derivation on 2026-12-02 with copies of `labOf`, `ciede2000`, `contrastRatio`, and the top shade of 1.9. The implementation regenerates them with the real modules, and the figures are to be read from that run:

      | Index | Zone tint | Hue | `outline` (as drawn) | `rackTop` (as drawn) | `name` |
      |---|---|---|---|---|---|
      | 0 | `#066678` | 223.9° | `#3b494d` (`#516469`) | `#29363a` (`#3a4b50`) | `#e3f3f8` |
      | 1 | `#c0005a` | 5.1° | `#514446` (`#6e5d60`) | `#3d3134` (`#544448`) | `#f1e1e4` |
      | 2 | `#007200` | 136.0° | `#434940` (`#5c6458`) | `#30362e` (`#434b40`) | `#e3ebe0` |
      | 3 | `#900096` | 326.7° | `#4d454c` (`#695e68`) | `#393239` (`#4f464f`) | `#f0e6f0` |
      | 4 | `#8a5400` | 71.1° | `#4e463e` (`#6a6055`) | `#3a332c` (`#50473e`) | `#f0e5dc` |
      | 5 | `#0064b4` | 277.9° | `#434750` (`#5c616d`) | `#31343d` (`#444854`) | `#edf1fc` |
      | 6 | `#c6001e` | 33.1° | `#504442` (`#6d5d5b`) | `#3e3230` (`#554643`) | `#f1e1de` |
      | 7 | `#005a42` | 166.2° | `#3e4944` (`#55645d`) | `#2c3732` (`#3e4c46`) | `#deede6` |
      | 8 | `#7e5472` | 336.0° | `#4e444b` (`#6a5d66`) | `#3b3238` (`#51464d`) | `#f1e5ed` |
      | 9 | `#545436` | 107.0° | `#48483e` (`#626255`) | `#35352c` (`#4a4a3e`) | `#e9e8dc` |
      | 10 | `#3c3cba` | 301.2° | `#48464f` (`#62606c`) | `#35333b` (`#4a4751`) | `#efebf7` |
      | 11 | `#724236` | 39.9° | `#514441` (`#6e5d59`) | `#3d322f` (`#544642`) | `#f1e1dd` |
      | Regional | none | none | `#474747` (`#616161`) | `#343434` (`#484848`) | `#f1f1f1` |

      The scratch figures, over the twelve zone rows and the Regional row together:
      - `name`: CIELAB L* 90.6 to 95.0 and chroma 5.8 to 6.5 for the zone rows. It keeps 20.5 to 20.7 from the nearest Health_State colour, which is Unknown for every row, 8.36 to 9.39:1 against the floor, 7.07 to 8.10:1 against the `rackTop` tone as drawn, and 13.91 to 15.62:1 against the Overview_Map background.
      - `rackTop`, as drawn: 1.35 to 1.38:1 against the lightest frame front, at least 34.8 from each Health_State colour, and a chroma of 6.5 to 8.1.
      - `outline`, as drawn: 1.70 to 1.73:1 against the floor, at least 24.0 from each Health_State colour, a chroma of 7.0 to 8.1, and a hue within 4.6 degrees of the zone tint's.
    - **Where this differs from the decisions items.** Item 54's scratch outline tone lay at L* 32.4 to 35.9 with 1.9 to 2.2:1, and item 58's Rack top at L* 24 and chroma 8 with about 1.5:1. This design takes the lowest tones that pass with the stated margins, L* 29.9 to 30.2 for the outline and 21.5 to 21.8 at chroma 6 for the Rack top. Both sets meet the criteria. The lower set keeps the marks quieter, and one chroma serves all three tones. The name tones agree with item 54 (L* 90 to 94.5 at chroma 6, about 20.1 to 20.4 from Unknown). Item 55's neutral name `#eeeeee` keeps only 20.1 from Unknown, so the 20.5 margin takes `#f1f1f1`.
    - **The reading of criterion 10.** Criterion 10 is checked on the colours that each mark draws at full coverage, as Requirement 1, criterion 8 is checked for Decoration (Property 2). The coverage edges of the outlines and of the glyphs, and the fade of a name from 7 to 4 pixels (Requirement 9, criterion 5), blend those colours with the floor, as every label of the hall blends with its surface. A blend of a pale name with the dark floor passes near the Unknown grey, but only at the edge pixels of glyphs and in names under 7 pixels of em height.

29. **Floor marks: outline strips and names, three instanced meshes in one new layer** (Requirement 28, criteria 1 to 10; decisions items 53 and 56).
    - **The outline.** `blockMarkLayout(geometry, tints, measure)` in the new `render-model/block-marks.ts` reads each `BlockPlacement.outline`, which hall-view sets a / 2 inside the side walls and a / 2 beyond the block's `rowsSpan` along the hall. It returns four `OutlineStrip`s per block, each `BLOCK_OUTLINE_WIDTH` = 0.1 m wide and centred on one edge of that rectangle. The two strips across the hall run from `outline.minX − 0.05` to `outline.maxX + 0.05`, so that the corners close, and the two along the hall run between them. The line across the hall therefore lies a / 2 beyond the outermost Row faces of the block. On a far side that holds one Row fewer, it lies beyond the open Row band, as the hall-view outline does. The strips of two neighbouring blocks lie a / 2 apart in the Block_Aisle between them, 1.0 m at the default aisle width of 2.0 m (criterion 2; design choice 51). No strip crosses a Row footprint, a Cooling_Unit, a Cold_Aisle, or a Hot_Aisle: the lines across the hall lie in an outer aisle or a Block_Aisle, and the lines along the hall lie in the end aisles, at a / 2 from the side walls of end aisles that are at least a wide (hall-view Requirement 11, criterion 21). So the floor under every line is the plain tile, and its contrast is one number (Property 42).
    - **The names.** Each block gets three names (criterion 4; decisions item 53). The text is the block's Availability_Zone name, or `NO_AVAILABILITY_ZONE_TEXT` ("No Availability Zone") for the Regional_Block. Each name is a `TextLabel` lying on the floor (frame normal +y) in Bold at `BLOCK_NAME_EM` = 0.3 m, in the `name` tone:
      - **Cross aisle:** centred on the spine. The near edge of its em box lies at `outline.minZ + a` and its centre at `outline.minZ + a + em / 2`. Its up vector is +z and its right vector −x, so it reads upright for a User who faces away from the Hall_Entrance. Its place is the cross aisle's width c. Only the near side of the cross aisle gets a name, at the first of the two `crossEntries` (decisions item 53).
      - **Near-wall end aisle:** centred along the hall on the outline. Its up vector points to the wall at x = 0 (−x) and its right vector is −z, so it reads upright for a User who faces that wall. The wall side of its em box lies 0.15 m inside the outline's centre line (the half line width and a margin of 0.1 m), so its centre is a / 2 + 0.15 + em / 2 from the wall: 1.3 m at the default aisle width of 2.0 m, and 0.9 m at the 1.2 m minimum, inside an end aisle at least a wide. Its place is the outline's length along the hall.
      - **Far-wall end aisle:** the mirror image at the far side wall, with its up vector +x and its right vector +z.
    - **The fit rule** (criterion 6). The pure `fitName(width, available, em)` takes the name's width W at its em height, measured with the Bold atlas (`atlasTextMeasure`), and the available length A, which is the place less `NAME_END_MARGIN` = 0.1 m at each end. Where W ≤ A, the name keeps its width. Where W > A and A / W ≥ `NAME_MIN_WIDTH_SCALE` = 0.6, the name keeps its em height and narrows its letters by s = A / W. Otherwise the letters narrow to 0.6, and the em height falls to em × A / (0.6 W). `TextLabel` gains an optional `widthScale`, from 0.6 to 1 and 1 by default, which `labelInstances` multiplies into the `right` axis of each glyph's offset and width. The em height, which the size laws read, is unchanged by narrowing. At the default cross aisle of 2.4 m, A is 2.2 m, so `sim-region-1-az1` (about 2.6 m at 0.3 m) narrows to about 84 percent and "No Availability Zone" (about 3.3 m) to about 67 percent, as decisions item 53 estimates.
    - **Drawing.** The new `renderer/block-mark-layer.ts` draws the marks:
      - **Strips:** one `InstancedMesh` of a horizontal unit quad, each instance a strip widened by `BLOCK_MARK_AA_MARGIN` = 0.05 m on each side. The fragment shader computes the line's coverage of each pixel from the distance to the strip's centre line over `fwidth`, as the floor joints are drawn (Requirement 9, criterion 9; criterion 3). It writes the `outline` tone under the top shade with that coverage as alpha, and applies the floor's `rwFloorLight` terms (pools, contact shadows, sheen) and the fog, so the line is lit like the floor around it and keeps its Base_Lighting contrast wherever it lies.
      - **Floor names:** one `TextQuads` on the Bold atlas.
      - **Rack-top names:** a second Bold `TextQuads`, described in design choice 30.

      Each mesh has an empty `raycast` and `userData.rwBlockMark`. `pickRay` never reads the marks, so a click on a name or a line picks or walks to what lies beneath (criterion 9; Requirement 15, criterion 10).
    - **Draw order and depth.** The decoration floor is opaque and writes depth. The strips lie `BLOCK_MARK_LIFT` = 0.002 m above it, with depth writes off, polygon offset factor and units −1, and a `renderOrder` after the floor. The floor names lie 0.003 m above it with `polygonOffset` 2, after the strips. The Cold_Aisle and Hot_Aisle tints are pieces of the floor mesh itself and never lie under a mark. The Floor_Guide marks stand 12 mm above the floor (`FLOOR_MARK_HEIGHT` in `renderer/floor-guide-layer.ts`), so they stay on top where the guide crosses a block's outline. Racks, Cooling_Units, and everything else that stands on the floor hide the marks through the depth test.
    - **Size law on the floor.** `labelOpacityAt` measures the em height of a label that faces the camera, which a text on the floor does not. The new pure `projectedEmPixels(camera, viewportHeightPixels, centre, up, emMetres)` in `render-model/text-size.ts` projects the em segment from `centre − up × em / 2` to `centre + up × em / 2` and returns its length on screen. `labelOpacity` of that length gives the fade of Requirement 9, criterion 5, and the layer blends the name's colour over the floor as drawn (`fadedLabel`'s rule in `equipment-instances.ts`). It recomputes the colours when the camera has moved more than `SIZE_LAW_SLACK`, as the Equipment layer does. From the Hall_Entrance at the defaults, the cross name of the first block lies from D = 2.0 m to D = 2.3 m ahead, 38.7 to 34.8 degrees below the horizon (it lay 3.0 to 3.3 m ahead at the former 3.0 m aisle). A level view reaches 30 degrees down, so the Hall_Entrance pose looks down by `ENTRANCE_PITCH` = −12 degrees (design choice 51): the name then lies 26.7 to 22.8 degrees below the view's axis, inside its 30 degrees, at about 68 to 57 pixels of em height (criterion 7; decisions items 56 and 113). This depends on open decisions item 113 and is flagged. At the greatest height of the Overhead_View, every point in the lower half of the view has a depth along the camera's axis of at most 34.64 m. Its em along the screen's vertical is at least 0.9353 × 300 × sin 60° / 34.64 ≈ 7.0 pixels, which is the worst heading, and larger for every other heading (criterion 8). Property 43 checks both from the real camera with `projectedEmPixels`.

30. **The Rack tops of the Overhead_View: a second colour per frame box and two texts per Row** (Requirement 28, criteria 11 to 14; decisions item 58).
    - **The tint.** The static hall draws the Rack_Frame boxes (`rackFrameBoxes` in `render-model/static-hall.ts`) as one instanced unit box whose colour is the Rack_Look tint times the face shade. Each instance gains a `topColour` attribute: for each box whose top face lies at the Rack height of 2.0 m (the top cap and the two side panels), the `rackTop` tone of the block of the Rack's Row (`rackTopColours(geometry, tints)`); for every other box, its own frame tint. A uniform `overheadTops`, set at each frame from `overheadView()` as the decoration layer sets `setOverheadView`, makes the vertex shader take `topColour` for the +y face while it is 1. The top shade of 1.9 still applies, and the table of design choice 28 is measured with it. Every other face keeps the Rack_Look tint (criterion 11), and the Color_By_Modes, which colour Equipment faces only, change nothing on a Rack (criterion 14). No draw call is added. The attribute is rewritten with the frame boxes when the geometry is placed again. A State_Sync change of a zone also places the geometry again, because it moves the Row to another block.
    - **The texts.** `rackTopLayout(geometry, tints, measure)` gives, for each Row that holds Racks, two `RackTopText`s with the text `${shortRowName(row.id, dataHallId)} · ${row.availabilityZone ?? NO_AVAILABILITY_ZONE_TEXT}` in Bold at `RACK_TOP_NAME_EM` = 0.28 m, in the block's `name` tone. Each copy is centred along the Row on the footprint and across it 0.4 m from the Row's centre line, on each side of it: the middle of the 0.4 m between the edge of the 0.4 m wide Cable_Tray and the footprint's edge. That leaves 0.06 m at each edge (criterion 12). Each copy lies 0.002 m above the top face with `polygonOffset` 2. Its up vector points toward the Row's centre line, so the copy on the camera's side reads upright while the camera looks across the Row, and that copy is the one that the tray does not hide (decisions item 58). The fit rule of design choice 29 applies with the footprint's length less 0.1 m at each end. A Row of one Rack (0.6 m) therefore narrows to 0.6 and lowers its em height. The text mesh is the second Bold `TextQuads` of the block-mark layer, visible only while the Overhead_View is active, and its fade uses `projectedEmPixels` over the `rackTop` tone as drawn.
    - **Precedence.** The Rack label on the front and rear faces of each top cap keeps its two lines, including the zone line of the Availability_Zone Color_By_Mode (Requirement 4, criterion 10). The top face holds only the two texts of criterion 12, so no face names the zone twice (criterion 14). The Links that run across the top cap at the rear (decisions item 51) are drawn after the texts and over them. The copy on the front strip stays clear of them.
    - **The Regional_Block.** Its Rows show the neutral `rackTop` tone `#343434` and the text `row-7 · No Availability Zone` in the neutral name tone.

31. **Dimmed Links in the Overhead_View join the Filter's dim through one tint** (Requirement 28, criteria 15 to 19; decisions item 59).
    - **What keeps full strength.** The new pure `overheadKeptLinks(state, context)` in `render-model/overhead-dim.ts` returns the Links of criterion 16:
      - the Link that is the Selected_Item;
      - each Link with an end at a Component that is the Selected_Item or whose entity is the Selected_Item's entity (through the Links-by-Component index of the `DisplayedState`);
      - each Link in `context.highlighted`, the Link keys for which `render-model/highlight-instances.ts` builds the Selected_Item highlight, an Association_Highlight, the Health_Summary highlight, the Hover_Outline, the Focus_Outline, or the See_Through_Outline;
      - each Link whose Health_State is Degraded or Critical.
    - **One tint, one factor.** `linkDimTint(instance, dim, overhead?)` in `render-model/link-instances.ts` gains the optional `OverheadDim`: `{ active, kept, frameTintOf }`, where `frameTintOf` is that of `dimSourceOf` over the geometry and the Rack_Looks, which resolves a frame tint whether or not a Filter is active. The function returns the Filter's tint where the Filter makes the Link a Dimmed_Item. Otherwise, while the Overhead_View is active and the Link is not in `kept`, it returns the frame tint of the Rack of the Link's first Component. Otherwise it returns undefined. `dimSegments` then scales the Link's linear colour once with `dimFactorOfLinear`, so a Link is never dimmed twice. The Overhead_View's dim is exactly the Filter's dim, 35 percent of the contrast less 1 with the hue kept (criterion 17). A Link that the Filter dims stays dimmed in the Overhead_View even where it is Critical (criterion 16).
    - **Cost.** The link layer rewrites the dim of a Link's segment range, through the offsets of `LinkInstanceSet.byKey`, only for the Links whose result changed. When the Overhead_View starts or ends, every Link changes, which costs one rewrite of the segment array, as a Filter change does today. A hover or focus change in the Overhead_View changes at most two Links.
    - **Unchanged parts.** The Cable_Trays and the Rack_Beacons read no part of `OverheadDim`. A beacon keeps its Health_State colour or the Filter's dim of Requirement 14, criterion 3 (criterion 18). The Reduced_Detail_Mode's simple lines take the same dimmed segment colours. The highlight layer draws the highlight rails of a kept Link as before.

32. **The block outline on the Overview_Map takes the `name` tone** (Requirement 28, criterion 20; decisions item 54). `OverviewMap.tsx` draws the outlines that hall-view's `blockOutlines(geometry)` returns with the stroke colour `blockTintOf(block, zoneTints).name`, keeping hall-view's dash-dot `BLOCK_OUTLINE_DASH` and its stroke of 0.1 m. The `name` tone keeps 13.91 to 15.62:1 against the map background `SURFACES.panel` (`#15191e`) and at least 20.5 from each Health_State colour, so it meets criteria 10 and 20. The map's label chip keeps its overlay text style. The pattern, the extent from wall to wall, and the name still tell the outline apart without colour (hall-view Requirement 11, criterion 13).

33. **Cold_Aisles and Hot_Aisles from `AisleSegment.kind`, and what the Block_Aisles get** (Requirement 5, criteria 2 to 4, 8, and 14; Requirement 6, criterion 1; decisions item 60).
    - **The classing rule.** A new pure `temperatureAisleKind(aisle)` in `geometry/place-hall.ts` returns `"cold"` for an `AisleSegment` of kind `shared` with face `front`, `"hot"` for one of kind `shared` with face `rear`, and null for every aisle of kind `outer` or `block`. The cross aisle and the end aisles have no `AisleSegment` at all. Today's `placeDecoration` classes every aisle that has a Row before it in its column with `aisle.face === "front" ? "cold" : "hot"`. Once Rows stand in blocks, that rule would class the Block_Aisle part between the last Row of one block and the first Row of the next on one side. hall-view task 25.1 rewrites `placeDecoration` over the sides of each block and calls `temperatureAisleKind` for each pair of neighbouring Rows. If that task lands with an inline test instead, hall-polish replaces it with the call. Property 46 checks the partition. The header of `TemperatureAisle`, which says "between two Rows of one column", changes to "two neighbouring Rows on one side of the cross aisle within one block".
    - **The Block_Aisle floor and signs.** The decoration floor splits tiles only along the rectangles of `decoration.temperatureAisles` (`renderer/decoration-layer.ts`). Every tile of a Block_Aisle is therefore the plain floor tile, without a tint and without perforation (criteria 2 and 3), and the Block_Marks of design choice 29 lie over it. Aisle signs are made only for each `TemperatureAisle`, so no sign hangs over a Block_Aisle (criterion 4).
    - **Cooling_Units.** They stand at the outer end of each Row within its Row band (hall-view design choice 30), so they never reach into a Block_Aisle. Property 11 now covers the Block_Aisles (criterion 8).
    - **Light_Fixtures.** hall-view's `placeDecoration` places one fixture of `LightedAisleKind` `block` along the centre line of each Block_Aisle on each side of the cross aisle, from the side wall inset to the cross aisle, and no front, rear, or outer fixture along a face aisle of kind `block` (Requirement 6, criterion 1). `lightFixtureBoxes` draws them with the others in the emissive material, without a change. They follow the same treatments as every other fixture: unlit strips in the Reduced_Detail_Mode, and left out while the Overhead_View is active. `lighting.ts` builds the pools of light from every entry of `decoration.lightFixtures`, so the pool of each Block_Aisle fixture lies on the centre line between the two outlines (decisions item 60). Property 46 checks the fixtures.

34. **The block in the Position_Readout, the Guided_Walk captions, and the Legend** (Requirement 10, criteria 14, 19, and 20; Requirement 12, criteria 2 and 4; Requirement 20, criterion 6; decisions item 57).
    - **`blockAt`.** `blockAt(geometry, p)` in `overlays/position-readout-model.ts` returns, for a floor point inside the bounds:
      - a Block_Aisle where p lies in a `blockAisles[i].rect`, with `crossing` true where p also lies in that Block_Aisle's `crossing` rectangle;
      - otherwise the block of the Row nearest to p along the hall, the Row with the least max(0, footprint.minZ − p.z, p.z − footprint.maxZ), with ties going to the lower block index and then the lower `indexInBlock`;
      - null outside the bounds or in a Data_Hall without Rows.

      Outside the Block_Aisles, p.z lies within one block's `rowsSpan` or in the outer aisle at a wall, so the nearest Row always belongs to that block or to the first or the last block (decisions item 57). The rule measures along the hall, so the Rows across the hall, which can stand far into a wide end aisle, do not decide it.
    - **Block names in text.** `blockText(block)` gives `Zone <name>` for a Zone_Block and `No Availability Zone` for the Regional_Block. The word "Zone" keeps a name such as `sim-region-1-az1` from reading as a Row or a Region in the line. The name itself is unchanged, as criterion 14 asks.
    - **The readout.** `PositionReadout` gains `block: string | null` and the place kind `block-aisle`. `placeOf` checks the Block_Aisles first and keeps its other checks in their order, over the Rows of one side in hall order as hall-view's table states. In a side part of a Block_Aisle, the Rows beside the camera are those whose face looks onto that part and whose x extent with its Cooling_Unit holds p.x. In the crossing there are none. The wording, with Region `us-east-1`:

      | Where the camera's floor point lies | `positionReadoutText` | `positionAnnouncement` |
      |---|---|---|
      | A Cold_Aisle of zone us-east-1a | `us-east-1 · Zone us-east-1a · Cold aisle between row-1 and row-2` | `Position: us-east-1, Zone us-east-1a, Cold aisle between row-1 and row-2.` |
      | The outer aisle of the Regional_Block | `us-east-1 · No Availability Zone · Outer aisle beside row-7` | `Position: us-east-1, No Availability Zone, Outer aisle beside row-7.` |
      | Above a Row in the Overhead_View | `us-east-1 · Zone us-east-1b · Above row-4` | `Position: us-east-1, Zone us-east-1b, Above row-4.` |
      | A side part of a Block_Aisle | `us-east-1 · Block aisle between Zone us-east-1a and Zone us-east-1b, by row-3 and row-6` | `Position: us-east-1, Block aisle between Zone us-east-1a and Zone us-east-1b, by row-3 and row-6.` |
      | The crossing of a Block_Aisle and the cross aisle | `us-east-1 · Block aisle between Zone us-east-1a and No Availability Zone, in the cross aisle` | `Position: us-east-1, Block aisle between Zone us-east-1a and No Availability Zone, in the cross aisle.` |
      | Outside the bounds | `us-east-1` | `Position: us-east-1.` |

      The block nearer the Hall_Entrance comes first, from `BlockAisle.between` (criterion 19). The readout keeps its update within 250 ms of each camera move, because `blockAt` scans at most the blocks, the Block_Aisles, and the Rows of one side.
    - **The Guided_Walk captions** (Requirement 20, criterion 6). `walkLegs(walk, geometry)` takes the geometry and splits each walk segment where it crosses an edge of a Block_Aisle rectangle along the hall. The block that `blockAt` gives changes only there: outside the Block_Aisles, it is constant over each block's band. So each leg lies within one block or one Block_Aisle. The cross-aisle leg through every block becomes one leg per block and per Block_Aisle, and the return along the near side's end aisle does the same. `WalkLegCaption` gains `block`, the readout's block part at the leg's start, and the caption is `${block}. ${legCaption(segment, row)}`, such as `Zone us-east-1a. Cross aisle beside row-1: the aisle between the ends of the rows, under the cross cable tray that carries cables between rows.` Under reduced motion, the Guided_Walk steps through the start of each of these legs every 6 seconds (Requirement 20, criterion 8). The path itself is hall-view's Benchmark_Walk (hall-view design choice 26).
    - **The Legend** (Requirement 12, criteria 2 and 4). `LEGEND_GROUPS` gains `block` after `aisle`, and `legendModel` gains an optional `blocks` argument, the blocks of the open Data_Hall in hall order. Each block gives one entry, `block:<BlockId>`, whose sample is `{ kind: "block-mark", tint, outlineWidth: BLOCK_OUTLINE_WIDTH, floor }`, taken from `blockTintOf`: the same table that the floor, the Rack tops, and the map draw from. Its name is `Zone us-east-1a: outline and name on the floor in this tint, and the tops of its racks seen from above`, or for the Regional_Block `No Availability Zone: outline and name on the floor in neutral grey, and the tops of its racks seen from above`. `Legend.tsx` draws the sample as a floor-coloured square with a border in the `outline` tone and the letters "Aa" in the `name` tone, and keeps those colours under `forced-colors: active` like the other samples (Requirement 23, criterion 3). The Cold_Aisle and Hot_Aisle entries are unchanged.

35. **The Reduced_Detail_Mode, the frame budget, and what follows the block geometry** (Requirement 27, the table and criteria 5 and 6; decisions items 61 and 62).
    - **Kept in the Reduced_Detail_Mode.** The three new rows of the Requirement 27 table are all Kept: the Block_Marks, the Block_Tint on the Rack tops with the Row and zone names, and the Links dimmed in the Overhead_View. None of them becomes a `ReducedDetailRow` of `render-model/draw-set.ts`, and the block-mark layer and `linkDimTint` read no `reducedDetail` flag. The strips take the floor's `LIGHTING` terms, which the mode sets to 0, so they keep their Base_Lighting contrast in the mode. The Client_Benchmark measures them in every run, as it measures the other Kept rows (task 34.2).
    - **Draw calls and instances.** The marks add three draw calls in every frame (the strips, the floor names, and the Rack-top names, the last only while the Overhead_View is active), whatever the number of blocks and Rows. The Rack-top tint adds an attribute and no call. At the scale target the strips are four per block. The floor names are three per block, at most a few hundred glyph instances. The Rack-top texts are two per Row of up to 55 Rows, about 3,300 glyph instances. All of it stays within the 200 draw calls of Requirement 27, criterion 5.
    - **What follows the geometry without a change** (decisions item 61):
      - The door. `placeDecoration` puts it at `entrance.position.x`, which hall-view keeps on the spine.
      - The Arrival_Transition, which starts behind the door.
      - The walls, ceiling, and floor, which cover the new `bounds`.
      - The pools of light and the contact shadows, which `lighting.ts` builds from the fixtures and the footprints.
      - The Guided_Walk path, which is the Benchmark_Walk of the new geometry.
      - The Floor_Guide, the animated camera moves, and the click on the floor. They search the obstacles and the Walkable_Area of the new geometry, and a click passes through the Block_Marks.
      - The Overhead_View clamp, which reads `bounds`.
      - The beacon sight lines. The Block_Marks lie on the floor and the Rack-top texts on the top faces at 2.0 m, so Property 5 needs no new blocker.

## Components and Interfaces

New modules and types are marked **new**; the rest are the existing modules this spec extends. Pure modules take and return plain data and import neither `three` nor the DOM (hall-view design choice 3).

### Shading and colour (pure, **new**)

```ts
// render-model/shading.ts (new)
export type CubeFace = "px" | "nx" | "py" | "ny" | "pz" | "nz";
/** A box face, or "emissive" for the light sources, which take no face shade. */
export type ShadedFace = CubeFace | "emissive";
export const BASE_FACE_SHADES: Readonly<Record<CubeFace, number>>;   // py 1.9; pz, nz 1.0; px, nx 0.25; ny 0.2
export function onScreenColour(surfaceHex: string, face: ShadedFace): string;     // sRGB under Base_Lighting
export function onScreenContrast(aHex: string, aFace: ShadedFace, bHex: string, bFace: ShadedFace): number;
export function applyFog(surfaceHex: string, distanceMetres: number, half: boolean): string;  // Req 5.10, 5.11
export function dimFactor(surfaceLuminance: number, frameLuminance: number): number;          // Req 14.2, decisions item 52
// a11y/colour.ts (new)
export interface Lab { L: number; a: number; b: number; }
export function labOf(hex: string): Lab;
export function ciede2000(a: Lab, b: Lab): number;    // Req 1.8, 2.11, 3.8, 4.11, 4.12
export function cielabChroma(hex: string): number;    // Req 5.3, 6.1
```

`a11y/contrast.ts` is unchanged and reused; `onScreenContrast` composes it with `onScreenColour`.

### Hall geometry (pure, extended)

```ts
// geometry/place-hall.ts (extended)
export interface RackFrame { posts: Box3[]; sidePanels: Box3[]; topCap: Box3; plinth: Box3; }
export interface RearFittings { powerStrip: Box3; cableManager: Box3; }   // one in each rear fitting channel
export interface RackPlacement { /* ...existing... */
  frontFace: PlaneRect; rearFace: PlaneRect;   // unchanged: the posts' outer plane (Blanking_Panels, Rack_Slot numbers)
  frame: RackFrame; rearFittings: readonly [RearFittings, RearFittings];
  blankingSlots: readonly number[];     // the empty Rack_Slots (Req 2.7)
  cableManagerLanes: { across: number; layers: number };   // 2 across, 10 deep (design choice 11; Req 8.2)
}
export interface EquipmentGeometry { /* ...existing... */
  box: Box3;                            // between the posts, 16 mm behind their outer plane (Req 2.2)
  frontFace: PlaneRect; rearFace: PlaneRect;   // on the box's own front and rear planes, 0.480 m wide
}
export const RACK_FRAME: {               // design choice 11
  sidePanel: 0.010; fittingChannel: 0.020; post: 0.028; postDepth: 0.015; postGap: 0.002;
  faceWidth: 0.480; setBack: 0.016; slotGap: 0.004; plinth: 0.08; topCap: 0.12; topCapLabelWidth: 0.56;
};
export interface Decoration { floorTiles: TileField; walls: Box3[]; ceiling: Box3;
  door: Box3; lightFixtures: Box3[]; coolingUnits: Box3[]; }   // Req 1 glossary, Req 5, 6
export interface HallGeometry { /* ...existing... */ decoration: Decoration; }
export function placeHall(dataHall: DataHall, options?: Partial<GeometryOptions>): HallGeometry;  // unchanged signature
// geometry/link-route.ts (extended)
export function laneOf(linkKey: LinkKey, lanesAcross: number, layers: number): { across: number; layer: number };
```

`GeometryOptions` gains no required field; the Cooling_Units and the frame come from fixed constants (design choice 11). The Equipment `box`, `frontFace`, and `rearFace` keep their types and are recomputed for the set-back, the 0.480 m width, and the shrunk Rack_Slots, with each face on its own box's plane instead of a copy of the Rack's face. `component-position.ts`, `face-panel.ts`, `link-route.ts`, and `highlight-instances.ts` read the Equipment faces and need no change beyond that; `pick.ts` continues the ray from the Rack's face to the Equipment face plane behind it before it tests the face rectangle (Architecture, "Shared geometry"). `laneOf` is the one lane function for the Cable_Trays (30 across, 3 layers) and the cable managers (2 across, 10 layers).

### Quantity, Color_By, and the Filter (pure, **new**)

```ts
// contract/src/settings.ts (extended)
export const COLOR_BY_MODES = ["none", "vm-size", "host-cpu", "host-memory",
  "availability-zone", "vm-cpu-activity"] as const;                    // Req 4.4, 4.5, 17.7
export type ColorByModeId = (typeof COLOR_BY_MODES)[number];
// render-model/appearances.ts (extended): what an Extension's client part registers
export type QuantityScale =
  | { kind: "pips-log2"; maxPips: number }                              // 1 pip at 1, one more per doubling (Req 4.1)
  | { kind: "log2-range"; min: number; max: number; steps: number }     // equal steps of log2 (Req 4.1)
  | { kind: "percent"; stepPoints: number }                             // rounded down to a step (Req 4.2, 26.17)
  | { kind: "decade"; min: number; max: number; marks: number };        // powers of ten (Req 26.10, 26.17)
export interface QuantityGauge { readonly field: string; readonly label: string; readonly form: "bar" | "pips";
  readonly scale: QuantityScale; readonly zeroIsNoValue?: boolean; readonly activity?: boolean; }
export interface EquipmentAppearance { /* ...existing... */ readonly gauges?: readonly QuantityGauge[]; }
export interface ComponentAppearance { /* ...existing... */
  readonly trafficMark?: { readonly inField: string; readonly outField: string; readonly scale: QuantityScale }; }
export interface ColorByModeRegistration {
  readonly id: Exclude<ColorByModeId, "none" | "availability-zone">;
  readonly label: string;                       // "VM size"
  readonly appearances: readonly string[];      // the Equipment appearance identifiers it applies to
  readonly field: string;
  readonly scale: QuantityScale;
  readonly requiresFeature?: string;            // a Capability_Set feature, such as "vm-activity" (Req 4.5)
}
export interface ClientExtensionPart { /* ...existing... */ readonly colorByModes?: readonly ColorByModeRegistration[]; }
export interface ClientAppearanceRegistry { /* ...existing... */
  colorByModes(): readonly { readonly mode: ColorByModeRegistration; readonly extension: string }[]; }
export type AppearanceConflict = /* ...existing... */
  | { readonly type: "unknown-color-by-mode"; readonly id: string; readonly extension: string }
  | { readonly type: "duplicate-color-by-mode"; readonly id: string; readonly extension: string; readonly registeredBy: string };
// render-model/quantity.ts (new): kind-free
export type Step = { step: number; steps: number } | "no-value";
export function stepOf(scale: QuantityScale, value: FieldValue | undefined, zeroIsNoValue: boolean): Step;
export interface GaugeLayout { gauge: QuantityGauge; rect: FaceRect; step: Step; stale: boolean; }  // "no-value" or stale -> outline + "?"
export function layoutGauges(appearance: EquipmentAppearance, fields: EntityFields, face: FaceRect,
  activityStale: boolean): GaugeLayout[];                                // Req 4.1-3, 26.17, 26.18
// render-model/color-by.ts (new): kind-free
export function stepPalette(steps: number): readonly string[];           // luminance strictly rising (Req 4.8)
export const AVAILABILITY_ZONE_TINTS: readonly string[];                // >= 12, pairwise CIEDE2000 >= 15 (Req 4.12)
export type ResolvedColorBy = { kind: "none" } | { kind: "availability-zone" }
  | { kind: "quantity"; mode: ColorByModeRegistration };
export function resolveColorBy(stored: ColorByModeId, registry: ClientAppearanceRegistry,
  enabledExtensions: ReadonlySet<string>, capabilitySet: ReadonlySet<string>): ResolvedColorBy;  // not offered -> none (Req 4.13)
export function offeredColorByModes(registry: ClientAppearanceRegistry, enabledExtensions: ReadonlySet<string>,
  capabilitySet: ReadonlySet<string>): ColorByModeId[];                  // Req 4.4, 4.5; decisions item 49
export function faceColourFor(mode: ResolvedColorBy, appearanceId: string | null, fields: EntityFields,
  zone: string | null, zoneIndex: number): string | null;                // null -> the neutral face colour (Req 4.6)
// selection/filter.ts (new)
export interface Filter { equipmentKinds: Set<KindName>; health: Set<HealthState>; power: Set<PowerState>;
  zones: Set<string>; providerTypes: Set<string>; tags: Set<string>; }
export function filterMatches(state: DisplayedState, key: EntityKey, filter: Filter): boolean;  // Req 14.1
export function dimmedItems(state: DisplayedState, filter: Filter): Set<EntityKey>;              // Req 14.4
export function filterActive(filter: Filter): boolean;
```

### Off_Screen_Cues, Floor_Guide, and the Change_Pulse (pure + shell)

```ts
// navigation/off-screen.ts (new)
export interface SelectedCue { kind: "selected"; sectorDeg: number; nearestKey: ItemKey; label: string; distanceM: number; }
export interface SectorCue { kind: "sector"; sectorDeg: number;          // one per 45° sector
  associatedCount: number; criticalCount: number;                        // each possibly 0
  nearestAssociatedKey?: ItemKey; nearestCriticalKey?: ItemKey; nearestKey: ItemKey; }
export type OffScreenCue = SelectedCue | SectorCue;
export function offScreenCues(state: DisplayedState, geom: HallGeometry, cam: Camera,
  selection: Selection, assoc: AssociationResult): OffScreenCue[];       // Req 13.1-4, 6 (<= 1 + 8 cues)
// navigation/floor-guide.ts (new)
export function floorGuide(geom: HallGeometry, from: Vec2, panelPose: Pose): Vec2[];   // Req 13.7, 8
// render-model/change-pulse.ts (new)
export function pulseTargets(changed: HallChangeSet, geom: HallGeometry, cam: Camera, max: number): EntityKey[];  // Req 16.1, 4
```

`floorGuide` reuses the Walkable_Area of `place-hall.ts` (`isWalkable`, `clampToWalkable`) and a shortest-path search over the aisle rectangles; the shell draws the path as floor marks and the cues as an overlay.

### The Legend model (pure, **new**)

```ts
// overlays/legend-model.ts (new)
export interface LegendEntry { group: string; sampleId: string; name: string; }  // Req 12.2, 6
export function legendModel(decls: readonly ExtensionDeclarationPublic[], registry: ClientAppearanceRegistry,
  colorBy: ResolvedColorBy): LegendEntry[];                                        // Req 4.14, 12.3-5
```

`legendModel` reads the same tables as the renderer (the appearance registry with its registered Quantity_Gauges, traffic marks, and Color_By_Modes, `HEALTH_ICON`, `LINK_HEALTH_PATTERNS`, the state-cue table, the Power_Indicator table, the highlight style table, and `stepPalette` with `AVAILABILITY_ZONE_TINTS`). The palette of the active mode lists each step with its value, taken from the registered mode's `QuantityScale` (Requirement 4, criterion 14), so Property 20 can compare the entries against the cues those tables yield, and a mode or gauge that a new client part registers adds its Legend entries with no Legend change.

### View_Link codec (pure, **new**)

```ts
// overlays/view-link.ts (new)
export interface ViewLinkState { dataHall: DataHallId; pose: Pose; selection?: ItemKey; }
export function encodeViewLink(current: URLSearchParams, state: ViewLinkState, maxLength: number): URLSearchParams;  // Req 18.1, 2, 8
export function decodeViewLink(params: URLSearchParams): { state: Partial<ViewLinkState>; ignored: string[] };       // Req 18.4, 7
```

The pose encodes position in centimetres and heading and pitch in tenths of a degree; decoding clamps the pose into the Walkable_Area in the shell. The codec never emits markup (Requirement 18, criterion 11): the shell looks up the decoded keys in the displayed state only.

### The frame-need accumulator (pure, **new**)

```ts
// perf/frame-need.ts (new)
export type Animation = "camera-move" | "animated-move" | "zoom" | "arrival" | "guided-walk" | "change-pulse";
export interface Refresh { wanted: boolean; continuous: boolean; }
export class FrameNeed {
  markDirty(): void;                         // an input of Req 21.1 changed, the Overhead_View included
  setAnimating(animation: Animation, on: boolean): void;   // the running animations of Req 21.4
  refresh(blinkPhaseChanged: boolean): Refresh;   // once per requestAnimationFrame callback (Req 21.1-4)
  tookFrame(): void;                         // clears the dirty flag after a drawn frame
}
// perf/detector-feed.ts (new): the combined hidden state of the low-frame-rate detector
export class DetectorFeed {
  constructor(monitor: FpsMonitor);
  tabHidden(t: number, hidden: boolean): void;      // the page's visibility changed
  refresh(t: number, refresh: Refresh, drawn: boolean): boolean;   // true once, when the offer triggers
}
```

`refresh` reports a frame as wanted when the dirty flag is set, an animation runs, or the blink phase changed, and as continuous when an animation runs or the dirty flag was set at this refresh and at the one before. `renderer/hall-renderer.ts` holds one `FrameNeed` and one `DetectorFeed`. `DetectorFeed` keeps the two causes of hidden time, a hidden tab and the absence of continuous drawing, calls `monitor.hide(t)` when the first begins and `monitor.show(t)` when both have ended, and calls `monitor.frame(t)` only for a frame drawn at a continuous refresh in a visible tab (Architecture, "The frame loop becomes on-demand"). `fpsTrigger` and `FpsMonitor` are unchanged.

### Blocks: tints, marks, Overhead_View dim, and names (pure, **new** and extended)

These modules read the block geometry of hall-view (`BlockPlacement`, `BlockAisle`, `AisleSegment.kind`, `RowPlacement.block`, `side`, `indexInBlock`, `indexOnSide`, and `blockOfRow`) and define none of it (design choices 28 to 34).

```ts
// a11y/colour.ts (extended)
export function hueAngle(lab: Lab): number;              // CIELAB hue in degrees, [0, 360); 0 without chroma
export function labToHex(lab: Lab): string | null;       // 8-bit sRGB `#rrggbb`; null outside the sRGB gamut
// render-model/block-tint.ts (new)
export interface BlockTint {
  readonly outline: string;   // the floor outlines, drawn as a top face (Req 28.2, 28.3)
  readonly rackTop: string;   // the Rack tops of the Overhead_View, drawn as a top face (Req 28.11)
  readonly name: string;      // every name, and the outline on the Overview_Map (Req 28.5, 28.12, 28.20)
}
export const BLOCK_TINT_CHROMA = 6;
export const ZONE_BLOCK_TINTS: readonly BlockTint[];      // index-aligned with AVAILABILITY_ZONE_TINTS
export const REGIONAL_BLOCK_TINT: BlockTint;
export function deriveBlockTint(zoneTint: string | null, frameTints: readonly string[]): BlockTint;  // null: Regional
export function blockTintOf(block: Pick<BlockPlacement, "kind" | "availabilityZone">,
  zoneTints: ReadonlyMap<string, string>): BlockTint;     // zoneTints: availabilityZoneTints of the Rows
// render-model/block-marks.ts (new)
export const BLOCK_OUTLINE_WIDTH = 0.1;       // Req 28.2
export const BLOCK_NAME_EM = 0.3;             // Req 28.5
export const RACK_TOP_NAME_EM = 0.28;         // Req 28.12
export const NAME_END_MARGIN = 0.1;           // Req 28.6
export const NAME_MIN_WIDTH_SCALE = 0.6;      // Req 28.6
export interface OutlineStrip { readonly block: BlockId; readonly rect: Rect; readonly colour: string; }
export interface BlockName { readonly block: BlockId; readonly place: "cross" | "near-wall" | "far-wall";
  readonly label: TextLabel; }                // frame on the floor, normal +y, Bold
export interface BlockMarkLayout { readonly strips: readonly OutlineStrip[]; readonly names: readonly BlockName[]; }
export function fitName(width: number, available: number, em: number): { em: number; widthScale: number };
export function blockMarkLayout(geometry: HallGeometry, tints: ReadonlyMap<BlockId, BlockTint>,
  measure: TextMeasure): BlockMarkLayout;                 // Req 28.1, 28.2, 28.4 to 28.6
export interface RackTopText { readonly row: RowId; readonly side: -1 | 1; readonly label: TextLabel; }
export function rackTopLayout(geometry: HallGeometry, tints: ReadonlyMap<BlockId, BlockTint>,
  measure: TextMeasure): RackTopText[];                   // Req 28.12
export function rackTopColours(geometry: HallGeometry,
  tints: ReadonlyMap<BlockId, BlockTint>): ReadonlyMap<RackId, string>;   // Req 28.11
export function blockTints(geometry: Pick<HallGeometry, "blocks" | "rows">): ReadonlyMap<BlockId, BlockTint>;
// render-model/overhead-dim.ts (new)
export interface OverheadContext {
  readonly selection: Selection;
  readonly highlighted: ReadonlySet<LinkKey>;  // Selected_Item, Association, Health_Summary, Hover, Focus, See_Through
}
export function overheadKeptLinks(state: DisplayedState, context: OverheadContext): ReadonlySet<LinkKey>;  // Req 28.16
export interface OverheadDim {
  readonly active: boolean;                    // the Overhead_View is active
  readonly kept: ReadonlySet<LinkKey>;
  frameTintOf(entityKey: EntityKey): string;   // as DimSource.frameTintOf, also without a Filter
}
// render-model/link-instances.ts (extended)
export function linkDimTint(instance: LinkInstance, dim: DimSource | undefined,
  overhead?: OverheadDim): string | undefined;           // the Filter's tint first; one tint at most (Req 28.15, 28.17)
// render-model/text-size.ts (extended)
export function projectedEmPixels(camera: Camera, viewportHeightPixels: number, centre: Vec3, up: Vec3,
  emMetres: number): number;                              // the em segment's length on screen (Req 28.7, 28.8, 28.13)
// renderer/glyph-layout.ts (extended)
export interface TextLabel { /* ...existing... */ widthScale?: number; }   // 0.6 to 1 on the right axis (Req 28.6)
// geometry/place-hall.ts (extended)
export function temperatureAisleKind(aisle: Pick<AisleSegment, "kind" | "face">): TemperatureAisleKind | null;  // Req 5.14
// overlays/position-readout-model.ts (extended)
export type BlockAt =
  | { readonly kind: "block"; readonly block: BlockPlacement }
  | { readonly kind: "block-aisle"; readonly aisle: BlockAisle; readonly crossing: boolean };
export function blockAt(geometry: HallGeometry, p: Vec2): BlockAt | null;     // Req 10.14, 10.19, 10.20
export function blockText(block: Pick<BlockPlacement, "kind" | "availabilityZone">): string;
export type PositionPlaceKind = /* ...existing... */ | "block-aisle";
export interface PositionReadout { /* ...existing... */ block: string | null; crossing: boolean; }
// overlays/legend-model.ts (extended)
// LEGEND_GROUPS gains "block" after "aisle"; LegendSample gains
//   { kind: "block-mark"; tint: BlockTint; outlineWidth: number; floor: string }
export function legendModel(decls: readonly ExtensionDeclarationPublic[], registry: AppearanceRegistry,
  colorBy: ResolvedColorBy, rows?: Iterable<LegendRow>,
  blocks?: readonly Pick<BlockPlacement, "id" | "kind" | "availabilityZone">[]): LegendEntry[];  // Req 12.2, 12.4
// bench/benchmark-walk.ts (extended)
export interface WalkLegCaption { /* ...existing... */ block: string; }
export function walkLegs(walk: BenchmarkWalk, geometry: HallGeometry): WalkLegCaption[];   // Req 20.6
```

`blockTints` maps each block of the geometry to `blockTintOf(block, availabilityZoneTints(rows))`, where `rows` are the Row placements, so every module that needs a block's tones derives them from one place. `rackTopColours` gives each Rack the `rackTop` tone of the block of its Row. `projectedEmPixels` projects through the same `Camera` that the draw set and picking use, so the zoom of Requirement 15, criterion 8 applies to it too.

### Renderer layers (impure, extended / **new**)

- `renderer/static-hall.ts` (extended): draws the Rack_Frame, set-back boxes, Blanking_Panels, Rack_Look band, Rack_Slot numbers, and rear fittings, from the extended `render-model/static-hall.ts`. The opaque box and label strip are replaced.
- `renderer/decoration-layer.ts` (**new**): the floor tiles, walls, ceiling, door, Light_Fixtures, and Cooling_Units, all instanced, with the aisle signs and Row signs as text quads. The Light_Fixtures use an emissive material without face shades. While the Overhead_View is active, the ceiling and Light_Fixture meshes are not drawn (Requirement 5, criterion 12), and the floor keeps its pools of light and sheen (design choice 7).
- `renderer/glyph-atlas.ts` (extended): the bundled IBM Plex Sans, loaded before the atlas is built, two atlases (Medium and Bold), and the four mip levels on an 8-texel grid (design choice 10).
- `renderer/lighting.ts` (**new**): the `LIGHTING` uniform block and the fragment-shader terms for the pools, sheen, contact shadows, unit shadows, and glow (design choice 8); shared by the floor, decoration, equipment, and static-hall materials.
- `renderer/equipment-layer.ts` (extended): the Quantity_Gauges that the appearances register, the Color_By face colour from `faceColourFor`, the Filter's dim factor as a per-instance attribute, and the enriched shape features; the gauges are extra instances in the existing meshes.
- `renderer/link-layer.ts` and `render-model/link-instances.ts` (extended): the cable lanes and risers, the per-Link brightness, the width from speed, and the tier cue (the Network client part provides the width and tier; the lane and brightness are in `link-route.ts` and the instance data).
- `renderer/highlight-layer.ts` (extended) and `render-model/change-pulse.ts` (**new**): the Hover_Outline, Focus_Outline, the See_Through_Outline pass (depth function `GreaterDepth`, depth writes off, drawn after the opaque layers, design choice 13), and the Change_Pulse.
- `renderer/overview-map` (`overlays/overview-map-model.ts`, extended): the Filter match marks, the Change_Pulse Rack marks, and the Rack_Look cell already present.
- `renderer/block-mark-layer.ts` (**new**): the outline strips (one instanced quad mesh with a coverage shader and the floor's lighting terms), the floor names (one Bold `TextQuads`), and the Rack-top texts (one Bold `TextQuads`, visible only while the Overhead_View is active), built from `blockMarkLayout` and `rackTopLayout` when the geometry is placed and faded through `projectedEmPixels` when the camera has moved more than `SIZE_LAW_SLACK`. No mesh takes a pick (design choices 29, 30).
- `renderer/static-hall.ts` (extended): the per-instance `topColour` of the frame boxes and the `overheadTops` uniform (design choice 30).
- `renderer/link-layer.ts` (extended): the `OverheadDim` from `overheadView()`, `overheadKeptLinks`, and the highlighted Link keys, and the rewrite of the segment ranges of the Links whose dim changed (design choice 31).
- `renderer/decoration-layer.ts` (unchanged code): the `block` Light_Fixtures are drawn with the others, and the Block_Aisle floor is plain tile because no `TemperatureAisle` covers it (design choice 33).
- `audio/sound.ts` (**new**): the Web Audio Ambient_Sound and Critical_Chime.

### Overlay components (impure, extended / **new**)

- `overlays/Legend.tsx`, `overlays/FilterPanel.tsx`, `overlays/SettingsPanel.tsx`, `overlays/ArrivalCard.tsx`, `overlays/StartView.tsx`, `overlays/OffScreenCues.tsx`, `overlays/PositionReadout.tsx` (**new**), built from the pure models above.
- `overlays/NotificationCenter.tsx` (extended): the plain reason from the Health_Rule summary, the Short_Row_Name and Short_Rack_Name, the toast with a Go_To_Control, and the details with the Health_Rule identifier and inputs (Requirement 11, criteria 8 to 13).
- `overlays/PositionReadout.tsx` and `overlays/position-readout-model.ts` (extended): the block part and the Block_Aisle place of design choice 34.
- `overlays/Legend.tsx` and `overlays/legend-model.ts` (extended): the `block` group with one Block_Mark entry per block of the open Data_Hall (design choice 34).
- `overlays/OverviewMap.tsx` (extended): the block outline stroke in the block's `name` tone (design choice 32).
- `app/Shell.tsx` (extended): the pinned controls of Requirement 11, criterion 1 kept in view, the folded controls of criterion 2, and the administration panels in one Overlay_Panel (criterion 7). The `#overlay-root` column of `index.html` becomes a top bar plus one side panel within the viewport-coverage limits of criterion 5.

### Backend (extended)

```ts
// contract/src/extension.ts (extended)
export interface DefaultHealthRuleDecl { /* ...existing... */ summary?: string; }   // 1..80 chars (Req 11.14)
export interface ExtensionDeclarationPublic { /* ...existing... */
  healthRuleSummaries?: Record<string, string>; }                                   // Req 11.15
export interface ProviderSupport<Client> { /* ...existing... */
  consoleLink?(target: ConsoleLinkTarget): string | undefined; }                     // Req 19.5, 7-9
// contract/src/wire.ts (extended)
export const HALL_DATA_ROUTES = { /* ...existing... */ consoleLink: "/api/console-link" };   // Req 19.5
export interface CloudConnectionStatus { /* ...existing... */ lastActivityRead?: number | null; }  // Req 26.14
// packages/backend/src/layout/middle-out.ts (new, pure)
export function middleOutOrder(slotCount: number, height: number): number[];        // Req 24 (design choice 24)
// packages/backend/src/sync/activity-queue.ts (new, pure)
export class ActivityQueue {                // one per Data_Hall (decisions item 50, option A)
  offer(changes: ReadonlyMap<ItemKey, ActivityValues>, lastSent: (key: ItemKey) => ActivityValues | undefined): void;
  take(max: number): Map<ItemKey, ActivityValues>;   // up to `max` pending items from the rotating cursor
  get pending(): number;
}
```

- `packages/backend/src/layout/map-layout.ts` (extended): `firstFreeRun` scans in `middleOutOrder` from `layout/middle-out.ts`; a new `rePlaceWithinRack` does the one-time re-placement, guarded by the per-Data_Hall marker of design choice 24 and recorded for Administrators (`administration/records.ts` gains a `re-placed` record).
- `packages/backend/src/sync/scheduler.ts` (extended): once per second, takes at most 1,000 items from each Data_Hall's `ActivityQueue` into that Data_Hall's update (design choice 26).
- `packages/backend/src/extensions/compute.ts` (extended): the `tags` field, the `cpuUtilization`/`memoryUtilization`/`networkInBitsPerSecond`/`networkOutBitsPerSecond` fields under a new `vm-activity` feature, and a `summary` on each default Health_Rule.
- `packages/extension-network/src/declaration.ts` (extended): `trafficInBitsPerSecond`/`trafficOutBitsPerSecond` on Virtual_Interface and Network_Port under a new `interface-activity` feature, and a `summary` on each default Health_Rule; `packages/extension-generic/src/declaration.ts` a `summary` on each.
- `packages/backend/src/adapters/*` (extended): the Console_Link builders, the activity readers (`aws/client.ts` CloudWatch `GetMetricData`, `azure/client.ts` `metrics:getBatch`, `simulated/generate.ts` and `simulated/schedule.ts` the random walk), and the VM/Host tags in the AWS and Azure compute providers and the Simulated_Adapter generator.
- `packages/backend/src/inventory/inventory-service.ts` (extended): the Activity_Interval timer and the fold of Activity_Values; `packages/backend/src/server/hall-routes.ts` (extended): the Console_Link route.

## Data Models

The wire types and the displayed state are those of hall-view and hall-model, used unchanged except for the additive fields above. The client's own new types are the pure interfaces of "Components and Interfaces". The notable data models this spec adds or extends:

- **`RackwalkSettings`** gains `lookSensitivity`, `invertedLook`, `fieldOfView`, `sound`, and `colorByMode` (design choice 18). `colorByMode` is a string identifier that `rackwalkSettingsSchema` checks against `COLOR_BY_MODES`, the modes of Requirement 4, criteria 4 and 5; the contract knows the identifiers, and the client parts provide what each one draws (design choice 6). The stored row keeps `STORED_SETTINGS_SCHEMA_VERSION` 1; the backend reader provides a missing field at its default (the migration rule, Requirement 17, criteria 11 to 14).
- **Quantity_Gauges, traffic marks, and Color_By_Modes** are client-only registrations of the Extension client parts (design choice 6), not wire data: they name the declared fields whose values the wire already carries.
- **The Health_Rule summary** is a field of `DefaultHealthRuleDecl` and of the configured Health_Rules of the Backend_Configuration, 1 to 80 characters, carried to the client with the public declarations as `ExtensionDeclarationPublic.healthRuleSummaries` (Requirement 11, criteria 14, 15).
- **The activity fields** are declared fields of VM (under `vm-activity`) and of Virtual_Interface and Network_Port (under `interface-activity`), stepped as Requirement 26, criterion 10 states, carried in the entity and Component `fields` of the wire unchanged.
- **The `tags` field** is a `string-list` search field of Host and VM, carried in the entity `fields` as the Generic_Extension carries its `tags`.
- **The View_Link** is a set of query parameters, not a stored model (design choice 19).
- **The Filter** is a client-only `UiState` field, cleared on opening another Data_Hall (Requirement 14, criterion 9); it is not stored.
- **`CloudConnectionStatus.lastActivityRead`** is epoch milliseconds of the last successful activity read, or null (Requirement 26, criterion 14).
- **The Block_Tint** of each block is client-only render data: the three `#rrggbb` tones of `BlockTint`, looked up from the constant table of design choice 28 by the index of the zone's Color_By tint. It is not stored and not on the wire. The blocks themselves are hall-view's geometry, so no stored Layout and no contract type changes for this amendment.
- **The marks** (`OutlineStrip`, `BlockName`, `RackTopText`) and the Overhead_View's kept Links are derived per placed geometry and per selection. They are rebuilt with the geometry, after a Layout change or a change of Racks_Per_Row, and never stored.
- **`PositionReadout`** gains `block` (the text of `blockText`, the Block_Aisle text, or null) and `crossing`, and `WalkLegCaption` gains `block`. Both are view data of the overlays.

All new scalar types are JSON-serialisable (the contract's `IsJson` compile-time checks cover the extended types), times are integer epoch milliseconds, and keys stay the branded `EntityKey`, `ComponentKey`, `LinkKey`, `DataHallId` of the contract.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system, essentially a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

These properties test the pure client core and the pure backend helpers this spec adds. WebGL drawing on a real GPU, the light and shadow gradients of Requirement 6, the sub-pixel steadiness of Requirement 9, animation, sound, screen-reader phrasing, and the measured frame-rate, load-time, draw-call, and change bounds of Requirement 27 are covered by the example, browser, integration, and benchmark tests of the Testing Strategy. Several criteria of `requirements.md` are already universally quantified (Requirement 1, criterion 5; Requirement 8, criterion 3; Requirement 12, criterion 5; Requirement 13, criteria 6, 8; Requirement 14, criterion 4; Requirement 16, criterion 4; Requirement 17, criteria 13, 14; Requirement 18, criterion 10; Requirement 19, criterion 12; Requirement 21, criterion 6; Requirement 24, criteria 3, 4; Requirement 25, criterion 6; Requirement 26, criterion 9; and, from the zone-block amendment, Requirement 5, criterion 14, and Requirement 28, criteria 10 and 19); the properties below carry them over. Properties 39 to 47 cover the zone-block amendment of 2026-12-02. The amendment also extends Properties 2, 11, and 20. Each property is one fast-check property test of at least 100 iterations, tagged `Feature: hall-polish, Property {number}: {property text}`.

### Property 1: Geometry agreement when units gain depth

*For all* Data_Hall Layouts and geometry options, each Equipment item's `frontFace` and `rearFace` lie on the front and rear planes of its own box, at least 15 mm behind the outer plane of the posts on that face (the Rack's `frontFace` or `rearFace`) and within the opening between the posts, with at least 2 mm between the boxes of neighbouring Rack_Slots; the centre of each drawn Equipment face picks that Equipment item through `pickRay`; each resolved Component's position lies on its Equipment face within that face's Component_Area; and each resolved Link's route begins at the position of its first connected Component and ends at the position of its second, with the Rack_Frame, set-back box, and rear fittings read from the one `placeHall` geometry.

**Validates: Requirements 1.4, 1.5, 2.2**

### Property 2: Decoration pick-through, clearance, and difference

*For all* Data_Hall geometries and pointer rays, a pick never returns a Decoration surface, and a ray that meets only Decoration returns the Hall_Item or floor point behind it; every Decoration box keeps at least 1.5 metres from every Equipment face into the aisle in front of it; and every Decoration colour has a CIEDE2000 colour difference of at least 20 from each Health_State colour. *For all* zoned Data_Halls and pointer rays, with the Overhead_View active or inactive, a ray that meets a Block_Mark strip, a floor name, or a Rack-top text gives the same pick as with no marks drawn (design choice 29).

**Validates: Requirements 1.6, 1.7, 1.8, 28.9**

### Property 3: Rack_Frame, unit, and Blanking_Panel contrasts

*For all* Rack_Looks that the Rackwalk_Client provides and the plain frame, the On_Screen_Contrast of the Rack_Frame front against its side is at least 1.35, of its top against its front at least 1.29, of each provided Equipment appearance's face and the plain unit's face against the frame front at least 1.35, of the two alternating unit shades between 1.05 and 1.2, and of a Blanking_Panel against the frame front between 1.1 and 1.3 with the Blanking_Panel darker; and each Rack holds a Blanking_Panel, on the Rack's own front and rear faces, in exactly its empty Rack_Slots.

**Validates: Requirements 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**

### Property 4: Rack_Look tints are distinct and still meet the contrasts

*For all* pairs of frame tints among the Rack_Looks that the Rackwalk_Client provides and the plain frame tint, the CIEDE2000 colour difference between the two tints is at least 6, and criteria 3 to 5 of Requirement 2 hold for each frame tint.

**Validates: Requirements 2.10, 2.11**

### Property 5: Beacon sight lines hold with the new Rack geometry

*For all* Data_Hall Layouts, sets of Links, and geometry options, every part of a Rack other than its Rack_Beacon lies at or below 2.0 metres, and from each of the four viewpoints of every Row some part of each Rack_Beacon's light band is reached by a sight line that no Rack box, no other beacon mast, no Cable_Tray, and no rise of a Link from a top cap into a Cable_Tray (design choice 9; decisions item 51) blocks (hall-view Property 2 over the new geometry).

**Validates: Requirements 2.13**

### Property 6: Equipment appearances differ by a shape feature without colour

*For all* pairs of the Equipment appearances of Requirement 3, criteria 1 to 5, the two appearances differ in at least one shape feature that is at least 20 millimetres wide and that differs from the face around it by an On_Screen_Contrast of at least 1.2, and every shape feature of each appearance lies within the Equipment box and is reserved from the face's Component_Area.

**Validates: Requirements 3.8, 3.9, 3.10**

### Property 7: Resource_Category mapping is total

*For all* provider types, the Generic client part maps the provider type to exactly one Resource_Category, and a provider type that the mapping does not name maps to the Resource_Category other.

**Validates: Requirements 3.6**

### Property 8: Registered Quantity_Gauges map values to steps and mark missing values

*For all* Quantity_Gauges and traffic marks that the client parts register, and all field values, `stepOf` gives the step of the gauge's `QuantityScale`: for `pips-log2`, one pip per power of two up to the value, from 1 pip at 1 to the maximum number of pips at 2^(maxPips − 1) or more; for `log2-range`, a filled length proportional to the base-2 logarithm of the value within the range, in the scale's number of equal steps; for `percent`, the value rounded down to a multiple of the step; and for `decade`, the power of ten at or below the value. A gauge whose field is absent or not a number, whose value is 0 where the gauge counts 0 as no value, or whose Activity_Values are stale is laid out as an empty outline with a question mark. With the Compute client part registered, this gives the vCPU gauge of 1 to 8 pips, the memory gauge of 12 steps from 0.5 GiB to 2 TiB, and the CPU and memory gauges in steps of 10 percentage points.

**Validates: Requirements 4.1, 4.2, 4.3, 26.17, 26.18**

### Property 9: Registered Color_By_Modes read without hue, avoid the Health_State colours, and resolve safely

*For all* Color_By_Modes that the client parts register, the relative luminance of the face colour rises strictly with the step of the mode's quantity; *for all* face colours of every palette that `stepPalette` gives and of `AVAILABILITY_ZONE_TINTS`, the CIEDE2000 colour difference from each Health_State colour is at least 15; the Availability_Zone mode has at least 12 tints with a pairwise CIEDE2000 colour difference of at least 15; *for all* Equipment items and modes, an item whose resolved appearance the mode does not list gets the neutral face colour, and each Status_LED and each Rack_Beacon keeps its Health_State colour; and *for all* stored mode identifiers, registries, sets of enabled Extensions, and Capability_Sets, `resolveColorBy` gives a mode exactly when `offeredColorByModes` offers it, and None otherwise: a mode that no registered client part provides, whose Extension is not enabled (decisions item 49), or whose required feature the Capability_Set lacks resolves to None; and a mode registered under an identifier outside `COLOR_BY_MODES`, under a core identifier, or twice is left out of the registry as a conflict.

**Validates: Requirements 4.6, 4.7, 4.8, 4.11, 4.12, 4.13**

### Property 10: Fog keeps colour fractions and the Critical beacon contrast

*For all* surface colours and camera distances within a Data_Hall, `applyFog` leaves between 45 and 90 percent of the surface's own colour at 30 metres and at least 45 percent at 60 metres toward the fog colour, fogs a Status_LED or Rack_Beacon band at no more than half that strength, and keeps the On_Screen_Contrast of a Critical Rack_Beacon band against the clear colour at least 3 at every distance within the Data_Hall.

**Validates: Requirements 5.10, 5.11**

### Property 11: Cooling_Units keep the aisles, and low-chroma tints

*For all* Data_Hall geometries, zoned ones included, every front, rear, outer, and end aisle and every Block_Aisle keeps its width clear of Cooling_Units and stays reachable from the Hall_Entrance, the Navigation_Controller keeps the camera out of each Cooling_Unit, and the CIELAB chroma of each Cold_Aisle and Hot_Aisle floor tint is at most 12 and of each Light_Fixture colour at most 4.

**Validates: Requirements 5.3, 5.8, 5.9, 6.1**

### Property 12: Visual hierarchy and rear-fitting contrasts

*For all* Data_Hall palettes, with each box face under its `BASE_FACE_SHADES` shade and the light sources emissive, every part of the Cable_Trays and every Rack_Beacon mast has a relative luminance no higher than the front of the darkest-tinted Rack_Frame, the Cable_Trays keep an On_Screen_Contrast of at least 1.15 against the ceiling, each Status_LED keeps at least 3:1 against the face around it in every Health_State and every Color_By_Mode, no Decoration other than the Light_Fixtures is brighter than the lightest Equipment face, and the power strips and cable managers keep at most 1.3 against the rear frame and carry no Health_State colour.

**Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.6**

### Property 13: Cable lanes are keyed, stable, and contained

*For all* Link keys and lane counts, `laneOf(linkKey, lanesAcross, layers)` gives a lane within the counts that depends on the key and the counts only, and every Link's route keeps its tray lane, one of 30 across and 3 layers, along the whole length of each Cable_Tray it runs in, and its cable-manager lane, one of 2 across and 10 layers, along the whole cable manager; *for all* sets of Links, adding or removing one Link leaves the route of every other Link unchanged; and *for all* Links, every point of the route lies in a Cable_Tray, in a vertical cable manager, on the run along the face between a Component and the cable manager, or on the run across the top cap and the rise below the Cable_Tray's width between the top of the cable manager and the tray (design choice 9; decisions item 51), and no point of a run along a face crosses the face of another Equipment item.

**Validates: Requirements 8.1, 8.2, 8.3, 8.4**

### Property 14: Link brightness stays within its Health_State colour

*For all* Links, the brightness of the Link's colour is varied by a factor between 0.85 and 1.15 chosen from the Link's key with the hue kept, and the resulting colour stays nearer, by CIEDE2000, to the colour of its own Health_State than to the colour of any other Health_State.

**Validates: Requirements 8.5**

### Property 15: Network_Cable width, tier cue, and dash length

*For all* Network_Cables, the cable width follows the `speedMbps` thresholds of Requirement 8, criterion 7 and is never thinner than 1.5 pixels; a cable has the tier cue exactly when it connects two Switch_Equipment items; and each dash and each gap of a Link pattern is at least 3 pixels long, the whole pattern lengthened in proportion where its length in metres would give less.

**Validates: Requirements 8.7, 8.8, 8.10**

### Property 16: Text and icon sizes follow the fade and minimum laws

*For all* label em heights on screen, the label is at full opacity at 7 pixels or more, fades to transparent from 7 to 4 pixels, and is left out below 4 pixels; each Status_LED and VM_Marker is at least 2 pixels; the Health_State icon beside a Status_LED is at least 6 pixels where its Equipment item is at least 6 pixels tall, is the Equipment item's height from 4 to 6 pixels, and is left out below 4 pixels; the Rack_Beacon icon is at least 10 pixels; the Rack_Slot number is 60 percent of the Rack_Slot height and at most 20 millimetres; and the gauge outline of an active quantity Color_By_Mode is at least 2 pixels.

**Validates: Requirements 2.12, 4.9, 9.5, 9.6, 9.7, 9.8**

### Property 17: Short_Rack_Name fits the top cap

*For all* Rack identifiers that the Layout_Mapper gives to Rows and Racks at positions up to 999 in any Data_Hall, the Short_Rack_Name, measured with the advance widths of IBM Plex Sans Bold (the larger of the kerned and the unkerned width) at an em height of 56 millimetres, is at most the top-cap label width of 0.560 metres (design choice 11).

**Validates: Requirements 9.3**

### Property 18: Every label meets the label contrast

*For all* labels of the Hall_View and the Overlay_Panels drawn over the hall palette or the overlay palette, the On_Screen_Contrast of the label against the surface behind it is at least 4.5, and the outlines of Requirement 10 (Hover_Outline, Focus_Outline, Selected_Item highlight, See_Through_Outline) keep at least 3 against the face and Rack_Frame around them.

*Dark backing (user decision, task 10.7).* The `stepPalette` colours stay as they are. White face labels over the lighter step colours (up to `#7c94ea`) fell to 2.88, and the Association_Highlight `#4fd8ff` to 1.72. So every face label gets a dark plate (`LABEL_BACKING`, `#14171a`, no Health_State colour) between the face plate and the text while the face takes a Color_By face colour, and every highlight line gets a dark rim (`OUTLINE_RIM`, `#14171a`) of at least 1 pixel on each side. That rim follows the line's pattern and lies on both edges of each Link rail. Property 18 measures each label against the surface that `faceInstances` draws behind it: the backing on a Color_By face (white at 18.0), the plate on a face in its unit shade. It measures each outline against the rim (at least 10.79).

**Validates: Requirements 9.11, 10.3, 13.10**

### Property 19: Animated camera moves ease within the Walkable_Area

*For all* camera moves while the Overhead_View is inactive, the path lies in the Walkable_Area, eases in at the start and out at the end, and lasts 0.4 seconds plus 1 second for each 15 metres of the path, at most 1 second.

**Validates: Requirements 10.5**

### Property 20: The Legend equals the drawable cues

*For all* appearance registries, with the Quantity_Gauges, traffic marks, and Color_By_Modes their client parts register, public Extension_Declarations, and resolved Color_By_Modes, the entries of the Legend equal the cues that the Hall_Renderer can draw for those declarations, one entry for each cue, listing only the kinds of the enabled Extensions and the plain fallbacks in use, the palette of the active mode with the value of each step, and, *for all* sets of blocks of the open Data_Hall, exactly one Block_Mark entry per block in hall order whose sample tint is `blockTintOf` of that block and whose name contains the block's name; each entry is drawn from the same table the Hall_Renderer draws the cue from and carries a text name.

**Validates: Requirements 4.14, 12.2, 12.3, 12.4, 12.5, 12.6**

### Property 21: Off_Screen_Cues are the out-of-view items of interest

*For all* Data_Halls, camera poses, and selections, the items that Requirement 13, criteria 1 to 3 give a cue are exactly the Selected_Item, Associated_Items and group members, and Critical Equipment items that lie outside the camera's field of view, grouped by 45-degree sector as those criteria state: the `selected` cue plus at most one sector cue per sector, whose associated and Critical counts are exactly the out-of-view items of criteria 2 and 3 in that sector, so at most 9 cues and no item left out.

**Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.6**

### Property 22: The Floor_Guide is the shortest walkable path

*For all* Data_Halls, camera positions, and Selected_Items, every point of the Floor_Guide lies in the Walkable_Area and the length of the Floor_Guide is within 0.1 metres of the shortest path in the Walkable_Area between its ends.

**Validates: Requirements 13.8**

### Property 23: The Filter dims exactly the non-matching Equipment

*For all* Inventories and Filters, an Equipment item matches when it matches at least one chosen value of every Filter group that has a chosen value, the set of Equipment items drawn as Dimmed_Items equals the Equipment items of the current Data_Hall that the Filter does not match, and the order of Tab and of the Next_Issue_Control is independent of the Filter; and *for all* colours that a Dimmed_Item draws (faces, Status_LEDs, Components, and Links) and frame tints, the dimmed colour, computed in floating point with `dimFactor` before the 8-bit output, has a luminance difference from the frame front of at most 35 percent of the usual one, so that the On_Screen_Contrast's excess over 1 falls to at most 35 percent of its usual value (decisions item 52), on every face; and, on the front and rear faces (`pz` and `nz`), which are what a User reads, for every colour with a CIELAB chroma of at least 2, the same CIELAB hue angle within 0.5 degrees. The hue clause leaves out the side, top, and bottom faces, because the Equipment box sides sit recessed inside the Rack and the dark shades there reach the linear segment of CIELAB near black, where a common factor on the linear channels moves the hue angle (decisions item 52, user decision).

**Validates: Requirements 14.1, 14.2, 14.4, 14.5**

### Property 24: No two commands share a key event

*For all* key events of the key map, at most one Hall_View command matches, except that the escape command and the Clear_Selection_Control both match Escape.

Matching follows a fixed precedence (user decision, task 19.6): the Focus_Switch_Key first, then the `code` bindings (movement and Turn_Keys), then the `key` bindings. Where the event's `code` is code-bound, that command is the event's only command and its `key` is not matched, so a key in the W position that produces "," on Dvorak walks forward and does not also face the other panel. Design choice 16 states the same rule.

**Validates: Requirements 15.16**

### Property 25: Viewpoint_History is a bounded stack

*For all* sequences of camera moves that record a pose and Back presses, the Back key returns the camera to the most recent recorded pose and removes it, and the Viewpoint_History keeps at most the 20 most recent poses.

**Validates: Requirements 15.11, 15.12**

### Property 26: Change_Pulse targets are the nearest visible changed Equipment

*For all* State_Sync change sets and camera poses, when the change set names more than 200 Equipment items whose Health_State or Power_State changed, `pulseTargets` returns the 200 of them nearest the camera that the camera's view can show, and otherwise returns exactly the changed Equipment items, each in white or grey only.

**Validates: Requirements 16.2, 16.4**

### Property 27: Rackwalk_Settings round-trip and migration

*For all* Rackwalk_Settings within their ranges, storing the settings and reading them back gives equal settings, and a body or stored row that holds an unknown key or a value outside the ranges of Requirement 17, criterion 7 is rejected; *for all* stored Rackwalk_Settings of the earlier shape within their ranges, reading them gives the stored value of every earlier field and the default of every field of criterion 7.

**Validates: Requirements 17.7, 17.11, 17.12, 17.13, 17.14**

### Property 28: View_Link round-trips through the query string

*For all* Data_Halls, poses in the Walkable_Area, and selections, writing a View_Link and reading it back gives the same Data_Hall and selection and a pose within 1 centimetre and 0.1 degree; the codec keeps every other query parameter unchanged, caps the path and query at 2,048 characters by leaving out the selection key, and writes no parameter into the page as markup.

**Validates: Requirements 18.2, 18.8, 18.10, 18.11**

### Property 29: Console_Links are allowlisted or absent

*For all* strings that a Provider_Support returns as an address, the Rackwalk_Backend returns either an address whose scheme is `https`, that holds no user name, password, or port, and whose host is `console.aws.amazon.com` or `<Region>.console.aws.amazon.com` for AWS or `portal.azure.com` for Azure, or no Console_Link, and records for Administrators each address returned outside these rules.

**Validates: Requirements 19.6, 19.12**

### Property 30: On-demand drawing never starves the blink nor the idle view

*For all* sequences of refreshes with timestamps, input changes of Requirement 21, criterion 1 (the Overhead_View included), starts and ends of the running animations of criterion 4 (a camera move by the movement, turn, or look keys or Pointer_Look_Mode, an animated camera move, a change of the zoom, the Arrival_Transition, the Guided_Walk, and a Change_Pulse), Critical blink phases, tab visibility changes, and drawn frames, `FrameNeed` wants a frame at a refresh exactly when an input changed since the last drawn frame, one of those animations runs, or a Critical indicator's blink phase changed; `DetectorFeed` feeds `FpsMonitor` exactly the frames drawn at continuous refreshes in a visible tab, with `hide` called when the first of the two hidden causes begins and `show` only when both have ended; a sequence without continuous drawing, such as an idle view, a view whose only frames are blink-phase frames, or isolated single input changes, never triggers the low-frame-rate offer; and the offer triggers exactly where `fpsTrigger` triggers over the frames drawn at continuous refreshes with every span without continuous drawing or with a hidden tab as a hidden interval, so ten consecutive seconds of continuous drawing with fewer than 20 drawn frames in each second trigger it once.

**Validates: Requirements 21.1, 21.2, 21.3, 21.4, 21.5, 21.6**

### Property 31: Increased-contrast overlay text meets 7:1

*For all* overlay text styles of the increased-contrast palette, the contrast ratio between the text and its opaque background is at least 7:1, and every style of `OVERLAY_TEXT_STYLES` keeps at least 4.5:1 as hall-view Property 23 checks.

**Validates: Requirements 11.20, 23.5**

### Property 32: Health_Rule summary length

*For all* strings given as the summary of a default Health_Rule of an Extension_Declaration or of a configured Health_Rule of the Backend_Configuration, the Rackwalk_Backend accepts a summary of 1 to 80 characters and aborts startup on a summary outside that length, through the declaration validator and the Backend_Configuration schema. This is the backend half of Requirement 11's summary criteria; Property 38 is the client half.

**Validates: Requirements 11.14**

### Property 33: Middle_Out_Order fills from the middle and keeps the invariants

*For all* Inventories mapped with an empty Previous_Layout and no Layout_Definition, in each Rack whose Equipment items all have height 1 the occupied Rack_Slots form one run of consecutive Rack_Slots whose middle lies within one Rack_Slot of the Rack's middle; and *for all* Inventories, Layout_Definitions, and Previous_Layouts that carry the Middle_Out_Order marker of design choice 24, being empty or the result of a mapping in the Middle_Out_Order, hall-model Requirement 3, criteria 10, 11, 12, 24, and 25 hold with the Middle_Out_Order. A Previous_Layout without the marker is re-placed once, which is the exception of decisions item 12 to criterion 12, and Property 34 covers that mapping.

**Validates: Requirements 24.1, 24.2, 24.3, 24.4**

### Property 34: The one-time re-placement keeps Racks and Rows

*For all* stored Layouts placed before the Middle_Out_Order, the re-placement keeps every Equipment item that no Layout_Definition entry places in its Rack and every Rack in its Row and position, places those items within each Rack in the free run first in the Middle_Out_Order in the order of their previous first Rack_Slots, and mapping the resulting Layout again changes nothing.

**Validates: Requirements 24.5, 24.6**

### Property 35: Tags are deterministic and ordered

*For all* seeds and Simulated_Adapter settings, generating the Inventory twice gives the same tags for each Host and VM, from zero to three per entity; and *for all* tag sets, the Cloud_Adapter reports the tags as `name=value` entries in the order of the tag names by UTF-16 code units.

**Validates: Requirements 25.2, 25.5, 25.6**

### Property 36: Activity values step, hold, and stay deterministic

*For all* seeds, Simulated_Adapter settings, and read times, the Simulated_Adapter gives the same Activity_Values for the same read time and changes each percentage by at most 20 percentage points per interval; *for all* measured value sequences, the Cloud_Adapter reports each percentage down to a multiple of 10 and each traffic value as the power of ten at or below the measured value, and changes a reported value only when the measured value passes the reported step boundary by at least 2 percentage points for a percentage or 20 percent for traffic; and *for all* sets of M items with Activity_Values and sequences of reads offered to an `ActivityQueue` with one `take(1000)` per second, every update holds at most 1,000 items, an item's sent value is always its value in the latest read offered before the update, an item pending at a second is sent within ceil(M / 1,000) seconds of it, so that every change is sent within the Activity_Interval of T seconds wherever M is at most 1,000 × T, and once no read has been offered for ceil(M / 1,000) seconds the last sent value of every item equals its value in the latest read (decisions item 50).

**Validates: Requirements 26.8, 26.9, 26.10, 26.11**

### Property 37: The Activity_Interval range is checked

*For all* Activity_Interval values, the Rackwalk_Backend accepts 0 and the in-range values that the glossary gives for the adapter type and aborts startup, or refuses the save, naming the Cloud_Connection, for a value outside them.

**Validates: Requirements 26.1, 26.2**

### Property 38: The plain reason and the notification body

*For all* per-item Critical notifications and public declarations, the plain reason is the summary of the notification's Health_Rule where the declarations give one, and otherwise each input Health_Signal value of the recorded reason written as "&lt;signal&gt; is &lt;value&gt;"; the notification body carries the Health_State badge, the kind and name of the entity, the Short_Row_Name, the Short_Rack_Name, the Rack_Slot, the plain reason, and the time since arrival; and the details carry the Health_Rule identifier and the input values. This is the client half of Requirement 11's summary criteria; Property 32 is the backend half.

**Validates: Requirements 11.8, 11.9, 11.10**

### Property 39: Block_Tints keep the zone's hue at a low chroma

*For all* Data_Halls, with Rows in any number of Availability_Zones (more than twelve included) and Rows without one, the three tones that `blockTintOf` gives each block are checked as given and, for `outline` and `rackTop`, also as drawn under the top shade. For a Zone_Block, each has a CIELAB chroma of at least 4 and less than 12 and a hue angle within 5 degrees of the hue angle of the tint that `availabilityZoneTints` gives the block's Availability_Zone in that Data_Hall. For the Regional_Block, each has a chroma of at most 2. Two blocks whose zones take the same Color_By tint take the same Block_Tint. *For all* indices i, `ZONE_BLOCK_TINTS[i]` equals `deriveBlockTint(AVAILABILITY_ZONE_TINTS[i], frameTints)`, and `REGIONAL_BLOCK_TINT` equals `deriveBlockTint(null, frameTints)`, over the frame tints of the Rack_Looks that the Rackwalk_Client provides and the plain frame tint.

**Validates: Requirements 28.1, 28.5, 28.11, 28.12, 28.20**

### Property 40: Block_Tint colours stay apart from the Health_State colours

*For all* Data_Halls, every colour that the Hall_Renderer draws from a Block_Tint at full coverage, and every colour that the Overview_Map draws from one, has a CIEDE2000 colour difference of at least 20 from each Health_State colour. The colours are the `outline` and `rackTop` tones under the top shade, the `name` tone as drawn on the floor and on the Rack tops, and the `name` tone as the outline stroke of the Overview_Map. The coverage edges and the fade of Requirement 9, criterion 5 are left out, as Property 2 leaves them out for Decoration (design choice 28).

**Validates: Requirements 28.10**

### Property 41: Block_Tint contrasts

*For all* Block_Tints of `ZONE_BLOCK_TINTS` and `REGIONAL_BLOCK_TINT`, and all frame tints of the Rack_Looks that the Rackwalk_Client provides together with the plain frame tint, the following On_Screen_Contrasts hold under Base_Lighting:
- the `outline` tone under the top shade against the floor tile under the top shade: at least 1.5;
- the `name` tone against the floor tile under the top shade: at least 4.5;
- the `rackTop` tone under the top shade against the front of each frame tint: at least 1.29;
- the `name` tone against the `rackTop` tone under the top shade: at least 4.5.

The contrast ratio of the `name` tone against the Overview_Map background `SURFACES.panel` is at least 3.

**Validates: Requirements 28.3, 28.5, 28.11, 28.12, 28.20**

### Property 42: The floor marks and the Rack-top texts are laid out as the criteria place them

*For all* zoned Data_Halls and geometry options, `blockMarkLayout` and `rackTopLayout` give the following:
- **Strips.** Exactly four outline strips per block, each 0.1 metres wide and centred on one edge of the block's `outline`. No point of a strip lies in a Row footprint, a Cooling_Unit, a Cold_Aisle, or a Hot_Aisle.
- **Floor names.** Exactly three names per block, each of whose text is the block's Availability_Zone name or `NO_AVAILABILITY_ZONE_TEXT`:
  - one centred on the spine, the near edge of its em box at `outline.minZ` plus the aisle width, with its up vector +z;
  - one in the end aisle at each side wall, centred along the hall on the outline, inside the outline, with its up vector toward that wall.
- **Rack-top texts.** Exactly two texts for each Row that holds Racks, with the text `Short_Row_Name · zone` or `Short_Row_Name · No Availability Zone`. They lie on the Rack tops on the two sides of the Cable_Tray, outside its width and inside the footprint, run along the Row, and have up vectors toward the Row's centre line. No other label lies on a top face.
- **Fit.** Every name and Rack-top text is Bold, has a `widthScale` from 0.6 to 1, and has a drawn extent within its place less 0.1 metres at each end. Its em height is 0.3 metres for a name and 0.28 metres for a Rack-top text, and is lower only where its `widthScale` is 0.6.

**Validates: Requirements 28.1, 28.2, 28.4, 28.5, 28.6, 28.12, 28.14**

### Property 43: The names read from the Hall_Entrance and from above

All em heights below are taken with `projectedEmPixels` at the Reference_Resolution, at the default aisle width of 2.0 metres and the field of view of 60 degrees:
- *For all* zoned Data_Halls, from the pose of the Hall_Entrance, pitched by `ENTRANCE_PITCH` (design choice 51; waiting for decisions item 113), every glyph of the cross-aisle name of the block nearest the Hall_Entrance lies inside the camera's field of view, and the name's em height on screen is at least 7 pixels.
- *For all* zoned Data_Halls and Overhead_View poses at the height of 30 metres (every heading and every floor position within the walls), every name drawn at the em height of 0.3 metres whose glyph centres lie in the lower half of the view has an em height on screen of at least 7 pixels.
- For each Row whose Racks lie in the lower half of the view, at least one of its two Rack-top texts has every glyph centre reached by a ray from the camera that no Cable_Tray box blocks, and, where drawn at 0.28 metres, an em height on screen of at least 7 pixels.

**Validates: Requirements 28.7, 28.8, 28.13**

### Property 44: The Overhead_View tints only the Rack tops

*For all* zoned Data_Halls, Color_By_Modes, Filters, and states of the Overhead_View, the static-hall frame instances draw the top face of every frame box at the Rack height in the `rackTop` tone of the block of the Rack's Row while the Overhead_View is active, and in the Rack_Look frame tint while it is inactive. Every other face of every Rack_Frame keeps the frame tint in both states. Every Equipment face colour and every line of each Rack label on the front and rear faces of the top cap are equal in both states, the zone line of the Availability_Zone Color_By_Mode included. No Rack-top text is drawn while the Overhead_View is inactive.

**Validates: Requirements 28.11, 28.14**

### Property 45: The Links dimmed in the Overhead_View

*For all* Data_Halls, selections, sets of highlighted Links, hover and focus targets, Filters, and states of the Overhead_View:
- **The dimmed set.** While the Overhead_View is active, the set of Links that `linkDimTint` dims equals the Links not in `overheadKeptLinks`, together with the Links that the Filter makes Dimmed_Items. While it is inactive, the set is the Filter's Dimmed_Items alone.
- **The kept set.** It is the Link that is the Selected_Item, each Link with an end at a Component that is the Selected_Item or belongs to it, each highlighted Link, and each Link whose Health_State is Degraded or Critical.
- **One dim.** Each dimmed Link's colour equals the colour that the Filter's dim gives that Link: one factor of `dimFactorOfLinear`, never applied twice. For a colour of a CIELAB chroma of at least 2, the hue angle stays within 0.5 degrees.
- **Unchanged parts.** The Cable_Tray and Rack_Beacon instance colours and dim factors are equal with the Overhead_View active and inactive.

**Validates: Requirements 28.15, 28.16, 28.17, 28.18, 28.19**

### Property 46: Cold_Aisles and Hot_Aisles lie within one side of one block, and Block_Aisles are plain and lit

*For all* zoned Data_Hall Layouts and geometry options, `temperatureAisleKind` gives a kind exactly for the aisles of kind `shared`: `cold` where both Rows face the aisle with their front faces and `hot` where both face it with their rear faces. The Decoration then has the following:
- **Temperature aisles.** Every `TemperatureAisle` lies between two Rows of the same block and side whose `indexOnSide` differ by 1, and is of that kind. No point of any Block_Aisle rectangle lies in a `TemperatureAisle`.
- **Signs.** Every `TemperatureAisle` has exactly two aisle signs, and no aisle sign's plate lies above a Block_Aisle.
- **Floor.** Every floor piece inside a Block_Aisle takes the plain floor tile, without a tint and without perforation.
- **Light_Fixtures.** Each Block_Aisle has exactly one Light_Fixture of kind `block` on each side of the cross aisle, along its centre line and at least 2.7 metres high. No fixture of kind `front`, `rear`, or `outer` lies inside a Block_Aisle.

**Validates: Requirements 5.2, 5.3, 5.4, 5.14, 6.1**

### Property 47: The Position_Readout and the Guided_Walk name the block

*For all* zoned Data_Halls and floor points within the bounds, the Position_Readout names the following:
- **In a Block_Aisle:** that Block_Aisle and its two blocks, the block nearer the Hall_Entrance first, and, where the point lies in the Block_Aisle's crossing, the cross aisle.
- **Elsewhere:** the block of the Row nearest the point along the hall. A plain reference computes that Row as the least distance along z to a Row footprint, with ties going to the lower block index and then the lower `indexInBlock`.
- **The name:** a Zone_Block is named by its Availability_Zone name and the Regional_Block by `NO_AVAILABILITY_ZONE_TEXT`.

*For all* zoned Data_Halls, each leg of `walkLegs(benchmarkWalk(geometry, state), geometry)` lies within one block or one Block_Aisle. Its caption begins with the block part that the Position_Readout gives at every sampled point of the leg.

**Validates: Requirements 10.14, 10.19, 10.20, 20.6**

## Error Handling

The client must never mislead a User about the state of their cloud (hall-view Requirement 7), and the polish must not break the hall when data is missing. The faults this spec adds fall into rendering faults, settings and link faults, and the new backend read faults.

### Rendering and geometry faults

- **A kind with no appearance** draws as the plain fallback, now including the plain unit's shape contrast (Requirement 2, criterion 5) and the plain Rack_Look (grey frame, dotted band, Requirement 2, criterion 10); it never fails a frame (hall-view Property 3, extended).
- **A field a Quantity_Gauge reads is absent, not a number, or zero where the gauge counts 0 as no value** draws the gauge as an empty outline with a question mark (Requirement 4, criterion 3); the Color_By face colour falls back to the neutral face colour for an Equipment item whose resolved appearance the mode does not list, or whose field has no value (criterion 6).
- **A Color_By_Mode not offered in the opened Data_Hall** applies as None (Requirement 4, criterion 13): a stored mode that no registered client part provides, a mode of an Extension that is not enabled, such as `vm-size` while the Compute_Extension is disabled (decisions item 49), or a mode whose required feature the Capability_Set lacks, such as `vm-cpu-activity` without `vm-activity`. The stored mode is kept for the next Data_Hall that offers it.
- **A client part that registers a Color_By_Mode outside `COLOR_BY_MODES`, a core mode, or a mode another part already registered** has that mode left out with a conflict, which the registry reports as it reports the other appearance conflicts; the part's other registrations stay.
- **A bundled font weight that fails to load** leaves the atlas built with the fallback stack `system-ui, sans-serif`, recorded once in the client log; the labels then keep drawing, the layout widths of the bundled font no longer hold exactly, and the label fits of Requirement 9, criterion 3 are no longer guaranteed (design choice 10).
- **A Link whose endpoint is unresolved** has no route and is not drawn (as `routeLink` returns undefined today); its lane is never computed, so the stability property holds over resolved Links.
- **A Layout change that moves the camera out of the Walkable_Area or the walls** is clamped by the Navigation_Controller (hall-view Property 5), and the Overhead_View clamp keeps the camera within the walls at 6 to 30 m (Requirement 15, criterion 3).
- **A stale activity read** (older than three Activity_Intervals) draws the activity gauges and traffic marks as empty outlines with the last-read time in the tooltip (Requirement 26, criterion 18), without hiding the Equipment.

### Block faults

- **More than twelve Availability_Zones.** `availabilityZoneTints` reuses the tints in order, so two zones share a hue on the floor, on the Rack tops, and on the map, as they share it in the Color_By_Mode. The names on the floor, on the Rack tops, and on the map tell them apart (Requirement 4, criterion 12).
- **A zone tint that is not in `AVAILABILITY_ZONE_TINTS`.** This cannot happen while `availabilityZoneTints` takes its tints from that table. `blockTintOf` throws a `RangeError` in that case, so a change of one table without the other fails the tests instead of drawing an unchecked colour.
- **A name too long for its place.** The letters narrow to 60 percent, and then the em height falls (design choice 29). A name whose em height has fallen reads only from nearer, and Property 43 holds only for names drawn at the full em height.
- **A Row without Racks.** It gets no Rack-top text and no tint, because it has no Rack top. Its block keeps its outline and its names, so the floor shows every block that the Overview_Map shows.
- **A Data_Hall without Rows.** It has no blocks, so no Block_Mark, no Legend block entry, and no block part in the Position_Readout. The readout names the Region and the place.
- **A bundled font weight that fails to load.** The floor and Rack-top names fall back with every label to `system-ui, sans-serif` (design choice 10). The fit rule measures with the atlas actually built, so a name still fits its place.
- **A Layout change during the Overhead_View.** The geometry is placed again, which rebuilds the marks, the `topColour` attribute, and the kept Links. Until then the previous marks stay, as the previous Racks do.

### Settings, links, and sound faults

- **A malformed or missing settings field** drops to its default field by field in the client (`sanitizeSettings`), and the backend fills a missing field from the stored value or the default and rejects an unknown key (Requirement 17, criteria 11, 12). A stored row of the earlier shape reads with the new fields at their defaults (Property 27).
- **A malformed View_Link parameter** is ignored, the other parameters apply, and a message names the ignored parameter (Requirement 18, criterion 7). A View_Link for a missing Data_Hall opens the Hall_Selector with a message (criterion 5); for a missing item, the Data_Hall opens at the pose with a message (criterion 6). A View_Link that would exceed 2,048 characters drops the selection key (criterion 8). Every parameter is treated as data and looked up in the displayed state, never written as markup (criterion 11).
- **A Console_Link outside the allowlist** is never returned: the backend returns "no Console_Link" and records the out-of-rule address for Administrators (Requirement 19, criteria 6, 12), and the client checks the address again before opening it (criterion 11). A clipboard refusal selects the identifier text instead (criterion 3).
- **The browser not yet allowing sound** holds the Ambient_Sound and Critical_Chime until the first user input and states so beside the sound control (Requirement 22, criterion 8); the page hiding silences every sound within 0.5 s (criterion 6). No sound is fetched from another origin (Requirement 1, criterion 1).

### Backend read faults

- **A failed activity read** keeps the last Activity_Values, records the failure for Administrators with the Cloud_Connection, and leaves the Unavailable mark and the failing-reads state untouched, because activity is not Inventory (Requirement 26, criterion 13). The Cloud_Connection_Status keeps the earlier `lastActivityRead` (criterion 14).
- **A read whose changes exceed what the batches carry within the Activity_Interval** leaves the unsent changes pending; the next read replaces each pending value with its own, and the rotating cursor sends every pending item within ceil(M / 1,000) seconds, so no update exceeds 1,000 items and no item is starved (design choice 26; decisions item 50).
- **An Activity_Interval outside its range** aborts startup for a Backend_Configuration Cloud_Connection, or refuses the save for an Administrator-entered one, naming the Cloud_Connection (Requirement 26, criterion 2; Property 37).
- **A Health_Rule summary outside 1 to 80 characters** aborts startup (Requirement 11, criterion 14; Property 32), through the declaration validator (`extensions/validate-declarations.ts`) and the Backend_Configuration schema.
- **A stored Layout placed before the Middle_Out_Order** is re-placed once per Data_Hall, keeping every Equipment item in its Rack and every Rack in its Row, recorded for Administrators; a mapping failure here would leave the stored Layout unchanged rather than lose it (Requirement 24, criteria 5, 6; Property 34).

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run` (never watch mode), Biome 2 with `noUndeclaredDependencies`, and `tsc` for types. New pure modules and property tests sit beside the code in `src/`; integration and browser tests go in `test/`; shared fast-check arbitraries and fixtures go in `test/support/`. A `src/` file that is not a test imports neither `vitest` nor `fast-check`, and a pure-core file also imports neither `three` nor the DOM, so it compiles into the production bundle and passes `noUndeclaredDependencies`. The property-based tests apply because most of this spec is pure functions over large input spaces (colours, geometries, Layouts, settings, query strings, value sequences); the parts that are not (WebGL output, light gradients, animation, sound, the measured bounds) use the example, browser, integration, and benchmark tests below.

### Property-based tests

Each of the 47 correctness properties is one fast-check property test, at least 100 iterations, tagged `Feature: hall-polish, Property {number}: {property text}`. They exercise the pure core and the pure backend helpers directly and start no WebGL and no socket. The client properties (1 to 28, 30, 31, and 38 to 47) live in `packages/client/src` beside their modules; the backend properties (29, 32, 33, 34, 35, 36, and 37) live in `packages/backend/src` and `packages/extension-*/src` beside the Console_Link route, the declaration validator and the Backend_Configuration schema, the Layout_Mapper, the adapters, the activity queue, and the declarations, because the client cannot import the backend. The summary criteria of Requirement 11 are split for this reason: Property 32 checks the backend's length rule and Property 38 the client's notification text. Shared arbitraries (in each package's `test/support`):

- `arbHallPalette` and `arbSurfaceColour` for the contrast and difference properties (3, 4, 9, 10, 12, 18, 23, 31), drawing from `HALL_COLOURS`, the Rack_Looks of the client parts, the `stepPalette` palettes, and the Availability_Zone tints, with the pure `onScreenColour`, `onScreenContrast`, `applyFog`, `dimFactor`, and `ciede2000` as the oracles.
- `arbClientPart` for the registration properties (8, 9, 20): generated client parts with Equipment appearances, Quantity_Gauges of every `QuantityScale` kind, traffic marks, and Color_By_Modes, including identifiers outside `COLOR_BY_MODES`, core identifiers, and duplicates, together with the real Compute, Network, and Generic client parts.
- `arbFrameEvents` for the on-demand drawing property (30): timestamped refreshes with input changes, animation starts and ends of each `Animation` kind, blink phases, tab visibility changes, and per-refresh frame durations, with `fpsTrigger` over the continuous frames as the reference.
- `arbNotification` for the notification property (38), with and without a Health_Rule summary, and `arbSummary` for the summary-length property (32), with lengths from 0 to 200 characters.
- `arbDisplayedState` and `arbGeometryOptions` (reused from hall-view, parameterised by declarations) for the geometry, pick, Component-position, Link-route, Off_Screen_Cue, Floor_Guide, Filter, and Change_Pulse properties (1, 2, 5, 13, 21, 22, 23, 26), including Data_Halls with empty Rack_Slots and Links across Rows.
- `arbLinkKey` and `arbLinkSet` for the lane, stability, and brightness properties (13, 14).
- `arbValueSequence`, `arbSeed`, and `arbActivityReads` (item sets of up to a few thousand items and sequences of reads offered at generated times) for the activity stepping, determinism, and queue property (36), and `arbSimSettings` for the tag determinism property (35).
- `arbSettings` and `arbStoredRow` for the settings round-trip and migration property (27), reusing the contract schema.
- `arbViewLinkState` and `arbQuery` for the View_Link round-trip property (28).
- `arbProviderAddress` for the Console_Link allowlist property (29), including addresses on other hosts, with ports, and with user info.
- `arbInventory`, `arbLayoutDefinition`, and `arbPreviousLayout` (reused from the Layout_Mapper tests) for the Middle_Out_Order and re-placement properties (33, 34).
- `arbZonedDataHall` for the zone-block properties (2, 11, 20, and 39 to 47). It draws Rows whose `availabilityZone` comes from a pool of up to 14 zone names, so the tints wrap, plus null for the Regional_Block, at any positions, so the blocks interleave. Zone names run from 1 to 40 characters, including `regional`, names of the forms that `simulatedZoneName` and AWS give, and names long enough to need the narrowing and the lowered em height. Row lengths run from 0 to Racks_Per_Row Racks. If hall-view's block properties add a generator of their own to `packages/client/test/support/`, this one reuses it instead.
- `arbOverheadPose` (any heading, any floor position within the walls, the height of 30 metres, pitch −60 degrees) and `arbFloorPoint` (points inside the bounds, weighted toward the Block_Aisles, their crossings, and the outer and end aisles) for Properties 43 and 47.
- `arbLinkHighlightContext` for Property 45: a Selected_Item that is a Link, a Component, an Equipment item, or nothing; random sets of highlighted Links; a hover and a focus target; Link Health_States; and a Filter over the Equipment.

The model-based properties (20 Legend, 21 Off_Screen_Cues, 22 Floor_Guide, 23 Filter, 26 Change_Pulse, 33 Middle_Out_Order, 45 Overhead_View Link dim, 47 block naming) compare the implementation against a plain reference. The round-trip properties (27 settings, 28 View_Link, 34 re-placement idempotence, 35 tag determinism, 36 activity determinism) compose an operation with its inverse or its repeat. The size-law properties (16 sizes, 17 top-cap fit, 15 dash length) check pure functions of em-height-on-screen and world size. Property 17 runs in Node without a canvas, so it reads the advance widths and kerning pairs of IBM Plex Sans Bold from a committed table, `render-model/font-metrics.ts`, which a one-off script generates from the bundled font file with `opentype.js` (a devDependency of `@rackwalk/client`, used by the script only); a browser test checks that the table matches `measureText` with the loaded font.

### The zone-block tests

The colour properties of the zone-block amendment (39, 40, and 41) import the real modules: `labOf`, `ciede2000`, `cielabChroma`, and the new `hueAngle` and `labToHex` of `a11y/colour.ts`; `contrastRatio` of `a11y/contrast.ts`; `onScreenColour` and `BASE_FACE_SHADES` of `render-model/shading.ts`; `AVAILABILITY_ZONE_TINTS` and `availabilityZoneTints` of `render-model/color-by.ts`; `HALL_COLOURS.floorTile`, `HEALTH_COLOURS`, and `SURFACES.panel` of `overlays/palette.ts`; and the Rack_Looks that the Compute, Network, and Generic client parts register. decisions items 54, 55, and 58 ran their checks on copies of these functions outside the repository, and the table of design choice 28 came from such a copy. The tests replace both. A unit test checks the round trip `labOf(labToHex(lab))` within the 8-bit rounding, and another checks that the constant table equals `deriveBlockTint` (Property 39).

Example tests:
- the Block_Mark sample in `Legend.tsx`;
- the stroke colour of each block outline in `OverviewMap.tsx` under happy-dom;
- the block-mark layer's three meshes with an empty `raycast` and `userData.rwBlockMark`;
- the layer's visibility while the Overhead_View is active and inactive;
- the Reduced_Detail_Mode, which leaves the instance data of the strips, the names, the Rack-top tint, and the Link dims unchanged (Requirement 27, the three new rows).

The browser suite adds two read-backs: the coverage of an outline strip at distances where it is narrower than a pixel (Requirement 28, criterion 3, with Requirement 9, criterion 9), and a floor name that the depth test hides behind a Cooling_Unit.

**Existing tests that hold today's arrangement or classing.** A search of `packages/client/src`, `packages/client/test`, and `packages/client/bench` for `column`, `indexInColumn`, `temperatureAisles`, `aisleSigns`, the `cold` and `hot` kinds, `AISLE_ENTRIES`, `walkLegs`, and the readout texts found the tests below. The column fields belong to hall-view task 25.1, which updates those tests with the geometry. The rest change with this amendment:
- `geometry/place-hall.test.ts` (the expected bounds, cross aisle, `column`, and footprints near lines 85 to 91), `geometry/place-hall.validity.property.test.ts` (the `column` and `indexInColumn` order, lines 215 to 226), and `test/low-equipment-visible.preservation.property.test.ts` (`column` and `indexInColumn`, lines 743 and 744): to `block`, `side`, `indexInBlock`, and `indexOnSide` (hall-view task 25.1).
- `geometry/place-hall.room.test.ts`: the Cooling_Unit end from `placement.column` (line 134) becomes the end from `side`. The expected Cold_Aisles, Hot_Aisles, and aisle signs (lines 152 to 170) are computed again for the blocks, and an example with two zones adds a Block_Aisle that has neither.
- `geometry/place-hall.decoration.property.test.ts` (the Decoration boxes of `temperatureAisles` and `aisleSigns`, lines 154 to 161, and the empty Decoration fixture, lines 197 to 199) and `geometry/beacons.decoration.test.ts` (lines 77 to 81 and 185): over zoned halls, with the `block` Light_Fixtures among the Decoration items.
- `renderer/decoration-layer.test.ts` (the Decoration fixture with a cold and a hot aisle, lines 45 to 58): a Block_Aisle piece is added that stays plain.
- `overlays/position-readout-model.test.ts` (lines 39 to 78) and `overlays/PositionReadout.test.ts` (lines 112 to 120): the expected texts gain the block part, such as `region-1 · Zone zone-a · Cold aisle between row-1 and row-2`, and new cases cover the Block_Aisle and its crossing.
- `bench/benchmark-walk.test.ts` (lines 388 to 429), `app/Shell.test.ts` (line 548), and `navigation/navigation-controller.test.ts` (line 1054): `walkLegs(walk)` becomes `walkLegs(walk, geometry)`. The expected legs gain the split at each Block_Aisle, and the captions gain the block prefix.
- `overlays/legend-model.test.ts` (line 148) and `overlays/legend-model.property.test.ts` (lines 443 to 454 and the reference near line 526): the `block` group after `aisle`.
- `render-model/link-instances.test.ts`: `linkDimTint` gains the `OverheadDim` cases. The Filter cases keep their results with no `OverheadDim`.
- The baseline `packages/client/test/support/low-equipment-baseline.json` holds SHA-256 digests of the outputs over generated halls, poses among them, so the new arrangement changes it. It is recorded again with `RACKWALK_RECORD_BASELINE=1` once hall-view task 25.1 lands, and this amendment adds nothing to it. The face-layout constants of bugfix `component-labels-and-marker-overlap` are per face and do not change.

### Unit and example tests

For behaviour that does not vary meaningfully with input, in the Node environment (pure) or under happy-dom for DOM (each such file opts in with a `// @vitest-environment happy-dom` docblock): the appearance presence of Requirement 2, criteria 1, 9, 10 and Requirement 3, criteria 1 to 5, 11; the one allowed kind-name comparison in `faceContentOf` (Requirement 1, criterion 3), and no kind or field name in `render-model/quantity.ts` and `render-model/color-by.ts`; the Compute client part's registered gauges and modes and the Network client part's traffic marks (Requirement 4, criteria 1, 2; Requirement 26, criterion 17); the Color_By menu, with the modes of a disabled Extension left out as decisions item 49 proposes, and the stored-mode application (Requirement 4, criteria 4, 5, 10, 13); the aisle signs, walls, ceiling, door, and Cooling_Unit placement, and the ceiling and Light_Fixtures left out with the pools and sheen kept while the Overhead_View is active (Requirement 5, criterion 12); the font loading order, in which the atlas is built only after every bundled weight has loaded, and the fallback when a weight fails (design choice 10); the Reduced_Detail branches (Requirement 3, criterion 11; Requirement 6, criterion 9; Requirement 7, criterion 7; Requirement 8, criterion 11; Requirement 27, criterion 6); the interaction feedback and clear states (Requirement 10, criteria 1, 2, 4, 6 to 18); the overlay hierarchy and the notification body, toast, and unread count (Requirement 11); the Legend control (Requirement 12, criterion 1); the Off_Screen_Cue activation and the See_Through_Outline style (Requirement 13, criteria 5, 9, 11); the Filter panel, marks, and clear-on-change (Requirement 14, criteria 3, 6 to 9); the Overhead_View, zoom, run, click-to-walk, and Keyboard_Help listing (Requirement 15); the Change_Pulse draw, no-pulse-on-load, and Health_Summary mark (Requirement 16); the Settings_Panel controls and the Focus_Switch rebinding (Requirement 17, criteria 1 to 6, 8 to 10); the copy, select-on-refusal, and open-with-noopener controls and the per-Extension Console_Link builders (Requirement 19, criteria 1 to 4, 7 to 11); the presentation aids (Requirement 20); the sound controls and chime throttle with a mock audio context (Requirement 22); and the forced-colors and prefers-contrast styling (Requirement 23, criteria 1 to 4, 7). The activity field declarations, feature coverage, adapter reads with faked provider clients, and the activity gauges and staleness (Requirement 26, criteria 3 to 7, 12, 15 to 20) are example and integration tests with faked clients.

### Browser and accessibility tests

A `@vitest/browser-playwright` suite (`vitest.browser.config.ts`, run on demand, not in the default `vitest run`) reads back canvas pixels for the facts the pure shading model cannot assert alone: that the fragment shaders compute the same On_Screen_Color as `onScreenColour` for a sample of surfaces (design choice 1), the light and shadow gradients of Requirement 6, criteria 2 to 5, 7, the shading across a Link of Requirement 8, criterion 6, the pattern coverage of Requirement 9, criterion 9, the sub-pixel steadiness of Requirement 9, criterion 10, that the See_Through_Outline pass draws on the hidden part of a highlighted Link behind a Rack and not on its visible part (design choice 13), that small labels drawn from mip levels 1 to 3 show no ink of neighbouring glyphs (design choice 10), and that `render-model/font-metrics.ts` matches `measureText` with the loaded font. Component tests under happy-dom assert the ARIA structure, the live-region announcements (Requirement 10, criteria 9, 15; Requirement 18, criterion 3; Requirement 19, criterion 2; Requirement 20, criterion 6), the focus order of the pinned-then-folded panels (Requirement 11, criterion 19), and run `axe-core` over the overlays in the `forced-colors: active`, `prefers-contrast: more`, and plain states at 1366×768 and 1920×1080 (Requirement 23, criterion 6). The viewport-coverage limits of Requirement 11, criterion 5 are a browser-mode layout check.

### Performance: the benchmark

Requirement 27's frame-rate, load-time, change, and draw-call bounds are measured, not property-tested. The Client_Benchmark (`npm run bench:client`, `packages/backend/bench/client/benchmark-walk.walk.ts`) gains a profile that enables the Compute_Extension, the Network_Extension, and the Generic_Extension together at the full scale target of Assumption 7, drawn in their real appearances with every effect of this spec on (Requirement 27, criterion 1); this is the all-three profile that `decisions.md` item 47 notes is missing. It reports the average of each 60-second window and the slowest window with the Reduced_Detail_Mode inactive, active, and with each row of the Requirement 27 table turned off one at a time (criterion 7), the navigable-within-15-seconds time (criterion 3), the 1,000-change update time (criterion 4), and the per-frame draw-call count, which must stay at most 200 and independent of the Racks, Equipment, Components, and Links (criterion 5). The frame-rate bound (criterion 2) is measured on the Reference_Hardware with the field of view at its default of 60 degrees (decisions item 11). The benchmark closes the "Not Yet Measured" items of `rendering-spike.md` that this spec's scale and effects add. The `all` profile places five Zone_Blocks and the Regional_Block (decisions item 47). Its runs therefore include the Block_Marks, the Block_Aisle Light_Fixtures, and the deeper floor of hall-view design choice 30. The Benchmark_Walk stays at eye height, so it draws no Rack-top text and dims no Link for the Overhead_View. Their cost is one draw call and one rewrite of the Link segments when the Overhead_View starts or ends (design choices 31 and 35), and Requirement 27 adds no measurement for them.

### Why not property-based everywhere

The 3D output, the light and shadow gradients, the animation, the sound, and the screen-reader phrasing are visual, temporal, or textual and have no universal input-output relation to assert; they are example-tested, browser-tested, or verified by `axe-core` and by eye. The frame-rate, load-time, change, and draw-call bounds are measured on real hardware. The properties concentrate on the pure logic, where generated input reveals edge cases: the shading and colour model, the geometry and its agreement, the cable lanes, the Filter and Legend models, the Off_Screen_Cues and Floor_Guide, the size laws, the settings and View_Link codecs, the Console_Link allowlist, the Middle_Out_Order and re-placement, the tag and activity determinism and stepping, and the activity send queue.

## The additions of 2026-12-03

This section covers Requirements 29 to 46, the in-place amendments that `requirements.md` lists under "The additions of 2026-12-03", and decisions items 63 to 110. It keeps every design choice and correctness property above and adds design choices 36 to 50 and Properties 48 to 62 below; design choice 11 and the depth passages above are amended in place and marked. The amendment follows the four ideas of the Overview (measurement is pure; one geometry; everything instanced and drawn once per frame; the frame loop draws only when something changed) and the architecture rules of `requirements.md`: the core stays pure, every look belongs to an Extension client part, and the browser talks only to the Rackwalk_Backend.

Every criterion that `requirements.md` marks as waiting for an open decisions item is designed as written and flagged here. The open items are 87 (VM_Slots_Per_Rack default 30 in the product context), 88 (hall-view Requirement 11, criteria 20 to 22, for the side width), 89 (hall-view Requirement 2, criterion 3, for the Camera_Body), and 90 (the `component-labels-and-marker-overlap` bugfix criteria 2.4 and 2.5). This design does not edit the other specs or `.kiro/steering/`; where it depends on an open item, the dependent passage says so. Requirement 44 depends on item 88, Requirement 45, criterion 1 on item 89, and Requirement 32, criterion 8 on item 90. The default aisle width of 2.0 m (design choice 51, at the end of this document) adds the open items 112 (the tilted view of the bugfix `low-equipment-not-visible`, criteria 2.1 and 2.2), 113 (the pitched Hall_Entrance for Requirement 28, criterion 7, with bugfix criterion 3.13), and 114 (hall-view Requirement 11, criterion 8, for the Block_Aisle of 3.0 m).

### Where the work lands (amendment)

Nothing in the package or process shape changes. The amendment touches the same folders:

```mermaid
flowchart TB
  subgraph contract["@rackwalk/contract (extended)"]
    SET2[settings: vmSlotsPerRack default 30]
  end
  subgraph core2["client pure core (no three, no DOM)"]
    FD[render-model/face-design.ts: zones, size table, Face_Design keys]
    TW[render-model/text-window.ts: cut, scroll step, backlight]
    PB[render-model/power-button.ts: Ring_Form, Activity_Step, press, offer]
    TC[render-model/type-code.ts: Type_Code, Name_Stem, FNV-1a accent]
    ZL[render-model/zone-label.ts: Zone_Label text and line fit]
    CS[render-model/camera-side.ts: Camera_Side_Face, one-outline rule]
    LAND[navigation/landing.ts: click reach, landing pose, Camera_Body]
    MO2[backend layout/middle-out: re-placement on slot-count change]
  end
  subgraph parts2["client Extension parts"]
    CP2[compute/network/generic appearances: Face_Designs,\nSealed_Unit patterns, Switch variants, Type_Codes, Power_Button]
  end
  subgraph shell2["client impure shell"]
    FP[renderer/face-paint.ts: paint each Face_Design once into a\ntexture-array layer; equipment-layer picks the layer per instance]
    RC[renderer: Rack_Core box, Relief_Highlight in the face shader]
    FR[renderer: Free_Rack_Position outlines, Landing_Mark]
  end
  contract --> core2
  core2 --> shell2
  CP2 --> FP
  FD --> FP
```

### The Face_Design is painted once and shared (design choice 36)

The user's preferred technique is adopted (decisions item 95). One Data_Hall holds up to 42,500 Equipment items, so no unit may own a texture. Instead each **Face_Design** — the painted front of one appearance, or of one variant of an appearance (a Sealed_Unit's Resource_Category pattern, a Switch's `represents` variant) — is painted once in the browser into one layer of a shared mipmapped **`DataArrayTexture`** (a `THREE.DataArrayTexture`, or an atlas of equal cells where the ABI lacks array textures), and every unit of that design draws it. The plate instance carries, as a per-instance attribute `faceLayer`, the index of its layer, which the face shader samples. The glyph atlas draws the names on top (the bundled IBM Plex Mono, below); the Status_LED, the Health_State icon, the Power_Button cap, ring, and symbol, the Quantity_Gauges, the Kind_Tag letters, and the Type_Accent stay instanced marks as today (`equipment-layer.ts`), so the painted texture holds only what every unit of the design shares: the rack ears and screw, the zone backgrounds and gradient, the Pattern_Zone pattern and its painted relief, the bezel, handles, bays, ports, vents, or the flat Resource_Category pattern, and the Kind_Tag plate.

- **`renderer/face-paint.ts`** (new, impure) builds the array texture. For each registered appearance and each of its variants it paints one layer with a 2D canvas, mipmaps it (the atlas builder of `glyph-atlas.ts` already box-filters levels; this reuses that), and records the layer index under a **Face_Design key** that `render-model/face-design.ts` computes purely: `faceDesignKey(appearanceId, variant)`, the appearance identifier with the resolved variant name, so two units of one appearance and one variant share a key and a layer (Requirement 33, criterion 6). The layer count depends on the registered appearances and variants only (Requirement 29, criterion 14): the Compute, Network, and Generic parts give the host, VM, physical-switch, subnet-switch, virtual-network-switch, and ten Sealed_Unit patterns — about fifteen layers — whatever the Equipment count. One draw call draws every plate of one face style, as today.
- **`render-model/face-design.ts`** (new, pure) is the kind-free layout oracle. It defines the zones of Requirement 29, criterion 2 as shares of the 0.480 m face width, from the viewer's left: 6 mm margin, a 14 mm rack ear with one screw, the 140 mm **Name_Zone**, the 210 mm **Pattern_Zone**, the 90 mm **Control_Zone**, a 14 mm rack ear, 6 mm margin (6 + 14 + 140 + 210 + 90 + 14 + 6 = 480). It gives, for a face height h, the face-local rectangle of each part from the size table of Requirement 30 (below), and the vertical gradient (top lighter than bottom by an On_Screen_Contrast of 1.05 to 1.15, computed with `onScreenContrast` of `shading.ts`, below the 1.05-to-1.2 alternation of Requirement 2, criterion 6 so the alternation between neighbours still reads). `face-paint.ts` and the mark layout both read it, so the painted texture and the instanced marks agree.
- **The size table** is a pure `faceSize(part, h)` returning the part's size, `share × h` clamped between the table's smallest and largest size (Requirement 30, criterion 1):

  | Part | Share | Smallest | Largest |
  |---|---|---|---|
  | Name em | 0.42 | 12 mm | 24 mm |
  | Sealed_Unit provider-type label em | 0.30 | 9 mm | 18 mm |
  | Resource_Category_Icon side | 0.30 | 9 mm | 18 mm |
  | Quantity_Gauge height | 0.12 | 3 mm | 8 mm |
  | Kind_Tag plate height | 0.50 | 12 mm | 28 mm |
  | Kind_Tag letters em | 0.36 | 9 mm | 20 mm |
  | Status_LED and icon side | 0.30 | 8 mm | 20 mm |
  | Power_Button cap diameter | 0.41 | 13 mm | 26 mm |
  | Power_Button ring outer diameter | 0.51 | 16 mm | 32 mm |
  | Power_State symbol height | 0.27 | 9 mm | 17 mm |
  | Type_Accent width | 0.25 | 10 mm | 14 mm |
  | Type_Accent height | 0.80 | 26 mm | 80 mm |
  | Rack-ear screw diameter | 0.14 | 4 mm | 8 mm |
  | Drive-bay height | 0.70 | 23 mm | 70 mm |
  | Drive-bay handle-bar height | 0.08 | 2 mm | 6 mm |
  | Drive-bay / port light side | 0.06 | 2 mm | 5 mm |
  | Vent-slit width (pitch twice the width) | 0.054 | 2 mm | 4 mm |
  | Switch port side | 0.17 | 6 mm | 8 mm |

  The zone widths stay at every face height (Requirement 30, criterion 2). The Control_Zone holds, with 2 mm margins and 6 mm gaps, the Status_LED, its icon, and on a VM_Server the Power_Button: 2 + 16.8 + 6 + 16.8 + 6 + 28.6 + 2 = 78.2 mm on the 56 mm face and 88 mm at the largest sizes, within the 90 mm zone (decisions item 95). On the 56 mm VM_Server face (VM_Rack of 30 Rack_Slots) the name is 23.5 mm and the Power_State symbol 15.1 mm, which Requirement 30, criterion 3 states with a margin. `faceGivesWay(h)` returns the leave-out order of Requirement 30, criterion 4 (Pattern_Zone details, then gauges, then Type_Accent, then Kind_Tag letters, then name, keeping the Status_LED with its icon, the Power_Button, the Pattern_Zone's average tone, and the Kind_Tag plate); Property 49 checks that at every face height from 33.5 mm to 1.796 m nothing is left out, so the order matters only for a later appearance with larger parts.
- **The font.** The names on faces are drawn in **IBM Plex Mono**, under the SIL Open Font License 1.1 like IBM Plex Sans, bundled from `@fontsource/ibm-plex-mono` (version 5.3.0, OFL-1.1, confirmed on the registry) and loaded before its atlas as the three Plex Sans weights are (design choice 10). Every Plex Mono glyph is 0.600 em wide, so 9 code points fit the 134 mm Text_Window of the name at 23.5 mm and 12 at 17.2 mm (decisions item 95). `renderer/fonts.ts` gains the Mono asset URL and one more `FontFace`; `glyph-atlas.ts` builds a fourth atlas (Mono), its own `TextQuads` mesh, one draw call. The size laws of `text-size.ts` (design choice 10) apply to these names, so a name of 23.5 mm fades out beyond about 5.5 m and only the near units need glyph instances.
- **The Component_Area of a front face** moves into the Pattern_Zone right of the Kind_Tag, and of a rear face grows by the 80 mm the marker band gave up (design choice 46). `face-furniture.ts` reserves every zone and mark from it, as it reserves the furniture today.

### Text_Windows (design choice 37)

`render-model/text-window.ts` (new, pure) is the one text-fitting function for the faces (Requirement 31). Each text has a **Text_Window** of its own: the name on the upper Name_Zone line, the provider-type label right of the Resource_Category_Icon on the lower Name_Zone line of a Sealed_Unit, and the Kind_Tag letters within the Kind_Tag plate. Each is drawn at the one em height the size table gives, whatever its length (Requirement 31, criterion 2), which replaces the former shrink-to-fit of face labels (`faceLabelHeight` is no longer applied to a face name; it stays only for the rear Component labels the bugfix uses).

- **`fitText(text, window, em, measure)`** returns the whole text where it fits, else the text cut with a leading ellipsis so the end stays (Requirement 31, criterion 4), measured with the Mono atlas measure (`TextMeasure` of `glyph-layout.ts`). A field label already keeps its end (`GENERIC_LABEL.keep === "end"`); this makes the rule one for every face text.
- **`scrollStep(text, window, em, elapsedMs, measure)`** returns, while a text is cut and scrolling is on, the whole-code-point slice to show: the start for 1.0 s, then one code point every 250 ms until the last code point reaches the window's end, a 1.5 s pause, then the start again (Requirement 31, criteria 6, 7). It shows whole code points only, never an ellipsis while scrolling. The scroll runs only while the Equipment item is under the pointer, has keyboard focus, or is the Selected_Item, and not under reduced motion (Requirement 31, criteria 6, 8, 9), which meets WCAG 2.1 success criterion 2.2.2 because it starts on the User's action, stops when the item leaves those states, and the tooltip holds the full value. At most three units are lit at once (Requirement 31, criterion 15; decisions item 70), so at most three units scroll, each one step of the frame need per 250 ms — the frame loop draws a frame only at a scroll step (Requirement 46, criterion 6), fed to the monitor as hidden time like the Pending pulse (design choice 38, "the frame loop").
- **The backlight.** While a unit is lit, its Text_Windows draw on a neutral backlight at about CIELAB L\* 48 (relative luminance ≈ 0.17): white text keeps ≈ 4.8:1 against it (Requirement 31, criterion 13), it is ≈ 16 in CIEDE2000 from the Unknown grey (Requirement 31, criterion 12), and its luminance stays below the Critical colour's (≈ 0.30, the lowest Health_State colour). The unlit window is the Name_Zone tone, and the backlight is at least 1.3:1 against it (Requirement 31, criterion 12). The contrasts of Requirement 2 are measured on unlit units (Requirement 31, criterion 14; the Measurement conventions). These figures are checked with `labOf`, `ciede2000`, and `onScreenContrast`. The backlight is a per-instance flag on the plate mesh, so lighting three units writes no texture; `Requirement 31, criterion 16` keeps the lit windows and the scroll as hover/focus/selection feedback in the Reduced_Detail_Mode.

### The Power_Button (design choice 38)

The **Power_Button** is the VM_Server's Power_Indicator, a second control for the existing Power_On and Power_Off; it adds no Operation and makes the same request to the Operation_Service as the Front_Panel (Requirement 36). `render-model/power-button.ts` (new, pure) holds the logic; the Control_Zone instance mark draws the cap, ring, and symbol; `input/input-controller.ts` routes the press.

- **The pick target.** A rectangle at least 40 mm wide and the full face height, centred on the button, clipped to the face, covering no part of the face but the Power_Button and the right rack ear (Requirement 36, criterion 2). `pick.ts` tests it before the general face pick for a VM_Server front face, so a press on the ring hits the button, a press elsewhere on the face selects the unit.
- **The offer rule.** `powerButtonAction(state, vmKey, context, withinInteraction)` returns, purely, what a press does: `power-on` where the camera is within Interaction_Distance, the displayed Power_State is Stopped, Power_On is offered (`offerOperation` of `panel-model.ts`), and the Operation_Permission for Power_On is Permitted and was determined within the last 5 minutes (Requirement 36, criterion 3; vm-operations Requirement 6, criteria 4, 6); `power-off` likewise for Running and Power_Off, which goes through the Confirmation_Dialog (Requirement 36, criterion 4); `open-panel` where the camera is within Interaction_Distance but neither applies — no Cloud_Identity, permission Refused/Unknown/stale, or a Power_State other than Running and Stopped — which puts the Front_Panel in Interactive_Mode that explains the case (Requirement 36, criterion 5; decisions item 64); and `select` (a press on the face) where the camera is beyond Interaction_Distance (Requirement 36, criterion 6; decisions item 63). The Unknown permission is left to the Front_Panel, which still offers the Operation with its statement, so the button and the panel agree (decisions item 64). Because permissions are asked only when a panel enters Interactive_Mode or the details show (vm-operations Requirement 6, criterion 5), the first press on a VM opens the panel, which asks, and a press within the next 5 minutes acts; the optional earlier ask of decisions item 91 is not adopted.
- **The press does not change the selection** (Requirement 36, criterion 7; decisions item 77), so an Operator who selected a Host can power its VMs one by one and keep the Association_Highlights. A press shows the press form — the cap darker at 85 % diameter for 200 ms, or darker at full diameter under reduced motion (Requirement 36, criterion 8) — announces the action it took through the live region, and shows progress and result in the Notification_Center (Requirement 36, criterion 11). The keyboard path puts the Power_Button first among the Front_Panel's Operation controls, and Enter presses it as a pointer press within Interaction_Distance does (Requirement 36, criterion 10). The tooltip line names the action a press would now take ("Power on web-01", "Power off web-01", "Open the front panel of web-01"), with the activity statement of Requirement 37, criterion 8 where it applies (Requirement 36, criterion 9).
- **The Ring_Form is a pure function of the displayed Power_State** (Requirement 37; `ringForm(powerState, activityStep)`): **Lit** at the Activity_Step brightness for Running, **Dim** for Stopped, Suspended, and Unknown, and the **Pending pulse** for Pending. The displayed Power_State is the one the panel and the optimistic overlay already compute (`withPendingOverlay`, `pendingValue` = `PENDING` of `extensions/compute.ts`): the ring shows Pending exactly when vm-operations Requirement 5 makes the displayed Power_State Pending (Requirement 36, criterion 12). So the Power_Button needs no new state — it reads the same `powerState` field, overlaid by the same accepted-Operation overlay that the Front_Panel reads (Requirement 36, criteria 13 to 15), and the ring returns to the provider-reported Power_State when the dialog is open or the request is refused (Requirement 36, criterion 14). The brightness changes only at a State_Sync update that changes the Activity_Step or Power_State (Requirement 37, criterion 9), so the Lit steps need no animation.
- **The Activity_Step** splits the stepped `cpuUtilization` of Requirement 26, criterion 10 into three (`activityStep`): step 1 for 0–30 %, step 2 for 40–60 %, step 3 for 70–100 % (Requirement 37, criterion 7). The ring draws step 1 where no activity is read or the last read is stale (Requirement 37, criterion 8). The four ring brightnesses (Dim, step 1, step 2, step 3) rise strictly in relative luminance, neighbours ≥ 1.25:1 and Dim-to-step-1 ≥ 1.4:1 (Requirement 37, criterion 10), all neutral (CIELAB chroma ≤ 4), each ≥ 20 in CIEDE2000 from every Health_State colour and dimmer than the Critical colour, without glow, so a lit Status_LED stays the brightest mark and keeps ≥ 3:1 against the face (Requirement 37, criterion 11). Scratch values to check with `labOf`/`ciede2000`/`onScreenContrast`: Dim ≈ L\* 18, step 1 ≈ 30, step 2 ≈ 37, step 3 ≈ 44 (decisions item 103).
- **The Pending pulse** has four 250 ms levels — Dim, mid, step 1, mid — repeated, drawing a frame only at each level (Requirement 37, criterion 5; Requirement 21, criterion 3), so it never goes fully dark (unlike the Critical blink) and differs by its four levels. Under reduced motion it is a still ring of eight lit segments with gaps, differing by shape (Requirement 37, criterion 6).
- **The frame loop.** The Pending pulse and the Text_Window scroll are added to the frame need as animations that draw a frame only at each step, and those seconds are not counted toward the low-frame-rate offer (Requirement 46, criterion 6), exactly as the Change_Pulse is handled (Architecture, "The frame loop becomes on-demand"): `FrameNeed.setAnimating` gains `"power-pulse"` and `"text-scroll"`, each stepping its own timer, and `DetectorFeed` treats a span whose only frames are pulse or scroll steps as hidden time.
- The symbol on the cap is the one Power_Indicator symbol table the face, panels, tooltips, and Legend share (`POWER_INDICATORS`/`POWER_SYMBOL_SHAPES`): triangle, square, two bars, ring, and "?" for Unknown (Requirement 37, criterion 1); it fades out from 7 to 4 px like a label, and below that the Ring_Form carries the Power_State because the button keeps its size at every distance (Requirement 37, criteria 2, 4; decisions item 72). No Power_Button on Host_Servers, Switch_Equipment, or Sealed_Units (Requirement 36, criterion 16).

### Rack depth 1.0 m (design choice 39)

The Rack is 1.0 m deep, 0.6 m wide, 2.0 m tall (Requirement 39, criterion 1); `RACK_DEPTH` in `geometry/place-hall.ts` changes from 1.2 to 1.0. The width and the height stay; the default aisle width changes later from 3.0 to 2.0 m (design choice 51, amended in the figures below). What follows (decisions items 93 and 111):

- The Equipment box is 1.0 − 2 × 0.016 = 0.968 m deep (design choice 11, amended); the Rack_Core (design choice 41) fills between the boxes' planes; the rear fittings (cable manager 0.10 m, power strip 0.06 m) fit as before.
- The Row pitch on one side of one block is D + a = 1.0 + 2.0 = 3.0 m (4.0 m at the former 3.0 m default, 4.2 m before the 1.0 m Rack); `placeHall` already reads `D = RACK_DEPTH`, so the span arithmetic follows.
- **Beacon sight lines.** A viewpoint 0.5 m beyond the end Rack stands a/2 + D/2 from the Row centre line and D/2 from the footprint edge. For the narrowest 1.2 m aisle the line to the 2.45 m band bottom crosses the edge at 1.6 + (0.6/1.1) × 0.85 = 2.06 m; for the default 2.0 m aisle 1.6 + (1.0/1.5) × 0.85 = 2.17 m (2.24 m at 3.0 m); for a Block_Aisle at the default 3.0 m 2.24 m (2.30 m at 4.5 m), at the narrowest 2.15 m — every crossing above the 2.0 m Rack top, so Property 5 above and hall-view Property 2 still hold.
- The rear channels lie 0.5 m from the Row centre line (was 0.6), so the Link run across the top cap to below the tray edge (0.2 m from the centre line) is 0.3 m (was 0.4); design choice 9's route is unchanged in kind, shorter in length.
- The Rack-top text strips (design choice 30) are each 0.3 m wide (was 0.4), so a text at 0.28 m leaves 10 mm at each edge; the tray hides the whole far strip at the 60° pitch, and the near strip stays in view (Requirement 28, criterion 13; Requirement 39, criterion 6).
- The Cooling_Unit is 1.0 m across the Row, so the 1.0 m Row sign plate fills its end face (Requirement 39, criterion 4). `COOLING_UNIT_LENGTH` is the length along the Row and is unchanged; the depth across the Row follows `RACK_DEPTH`.

Property 58 checks the invariants (Requirement 39, criterion 5) with the 1.0 m Rack.

### Thirty Rack_Slots in a VM_Rack (design choice 40)

`CORE_SETTING_RANGES.vmSlotsPerRack.default` in `packages/contract/src/schemas/backend-config.ts` changes from 40 to 30 (Requirement 40, criterion 1); the range stays 1 to 48. Host_Racks keep 20, and Network_Racks, Generic_Racks, and Storage_Racks keep 40 (Requirement 40, criterion 2; decisions item 75). This is the only contract change of the amendment. It depends on open decisions item 87, which proposes the matching product-context wording; the criterion is designed as written and flagged.

- A VM_Rack Rack_Slot is 1.80 / 30 = 0.060 m and a VM_Server face 0.056 m (was 0.045 and 0.041); Host faces stay 0.086 m, 40-slot Racks 0.041 m, and the smallest face (48 slots) 1.80/48 − 0.004 = 0.0335 m (decisions item 94). About 667 VM_Racks at the scale target, about 1,280 Racks in about 64 Rows (decisions item 87).
- **The one-time re-placement on a slot-count change.** `map-layout.ts` already re-places within a Rack once where the stored Layout predates the Middle_Out_Order marker (design choice 24). Requirement 40 and decisions item 74 add the second trigger of Requirement 24, criteria 5 and 6: a Rack whose Rack_Slot count in the Previous_Layout differs from the count in effect for its Rack_Kind. `map-layout.ts` compares each kept Rack's stored slot count with the in-effect count; where they differ it re-places that Rack's non-Layout_Definition Equipment within the Rack in the Middle_Out_Order of the new count, keeping every item in its Rack and every Rack in its Row, recording a `re-placed` record, at most once per slot-count change. The order follows hall-model Requirement 3: criterion 23 first re-places each VM_Server in a Rack_Slot above the new count, criterion 31 skips and records each Layout_Definition entry above it, then Requirement 24, criterion 5 re-places the rest around the middle. This stays within the exception that hall-model Requirement 3, criteria 12, 13, 30, 35 already make for Requirement 24, criterion 5, so no hall-model criterion changes. Property 59 checks the 40→30 case (Requirement 40, criterion 4).
- **The benchmark.** The `all` profile of `scale-hall.ts` runs at the new default of 30 (Requirement 40, criterion 5); it already reads the default, so the Rack counts it reports change. Requirement 40, criterion 6 and Requirement 46, criterion 4 restate Requirement 27, criteria 2 to 5 at 30 slots.

### The Rack_Core and the Relief_Highlight (design choice 41)

Each Rack reads as solid (Requirement 38). Two parts:

- **The Rack_Core** is a dark Decoration box inside the Rack_Frame, across the width between the posts and the height of the Rack_Slots, from the front faces to the rear faces of the Rack's Equipment boxes and Blanking_Panels (Requirement 38, criterion 1). `place-hall.ts` adds `RackPlacement.core` (a `Box3`), and `static-hall.ts` draws it as one more instance of the frame box mesh, so it adds no draw call (Requirement 38, criterion 3). It is darker than every Equipment face and Blanking_Panel (`HALL_COLOURS` gains `rackCore`, luminance below the Blanking_Panel's 0.0201, ≥ 20 in CIEDE2000 from each Health_State colour). Any ray entering the opening between the posts ends at a part of the Rack (Property 57; Requirement 38, criterion 2): `pick.ts` already hits the Rack where the ray crosses a post, side panel, top cap, plinth, or Blanking_Panel, and now a ray through the slot gap that misses every Equipment face hits the Rack_Core, which picks nothing and hides what is behind (Requirement 38, criterion 4; Requirement 1, criterion 6, amended). The glossary's Decoration list and the Base_Lighting entry are amended in `requirements.md`; this design carries them.
- **The Relief_Highlight** is a highlight on the bezels and edges of a Face_Design, computed in the face shader from the Light_Fixture positions and a normal map painted into the Face_Design, without a shadow map and without a second draw (Requirement 38, criteria 5 to 7; Requirement 6, criterion 8). `face-paint.ts` paints a normal map into a second layer (or the alpha/extra channels) of the same array texture, and the face shader adds, at each edge point, a highlight strongest where the point's normal bisects the directions to the camera and to a Light_Fixture, so it moves with the camera (Requirement 38, criterion 7). It is full to 3 m and fades to none by 6 m (Requirement 38, criterion 8; decisions item 104), so an edge of ~1 px at 3 m does not shimmer under Requirement 9, criterion 10. It is part of the `LIGHTING` uniform block of design choice 8, so Base_Lighting and the Reduced_Detail_Mode drop it (Requirement 38, criterion 9), and it keeps the Status_LED's ≥ 3:1 (Requirement 7, criterion 3). The glossary's Base_Lighting now also excludes it.

### Sealed_Unit faces and the ten patterns (design choice 42)

A **Sealed_Unit** is every Generic_Equipment and Storage_Equipment item: a closed front without a handle, bay, sled, vent, port, or Power_Button, with the flat pattern of the Resource_Category of its provider type right of the Kind_Tag (Requirement 33, criteria 1, 2). The former flat-tray-with-badge and the disk-shelf variant (Requirement 3, criteria 4, 5 before the amendment) give way:

- **The ten patterns** (Requirement 33 table) are painted layers keyed by Resource_Category: four vertical bars (compute), three stacked bands (storage), two rows of discs (database), a row of chevrons (network), a diamond lattice (security and identity), five box outlines (containers), three rows of dashes (messaging and integration), six rising bars (analytics), a dot grid (management), one band at mid-height (other). None has a handle, bay, vent, or port, so none matches a server or Switch Pattern_Zone; the storage pattern continues the former stacked-bar marker and the management pattern the former dot grid (decisions item 99). Each pattern's features are at least 20 mm wide or set in ≥ 20 mm regions, so Requirement 3, criterion 8 holds at 6 m (Property 51). `generic/appearances.ts` drops `GENERIC_MARKER`/`GENERIC_STORAGE_MARKER` as bands and `DISK_SHELF_VARIANT`, and declares, per Resource_Category, the Face_Design pattern and its painted layer; `resource-categories.ts` already maps provider types to the ten categories.
- **Storage_Equipment** keeps a cue without colour: its Kind_Tag plate has a double border, Generic_Equipment's a single border, on both faces (Requirement 33, criterion 5; generic-resources Requirement 12, criterion 2; decisions item 99). The former disk-shelf provider types are all Storage_Types, so the sealed storage face now covers them (Requirement 3, criterion 5, amended). A Generic_Resource of Resource_Category storage that is no Storage_Type (a snapshot, a backup vault) shows the storage pattern with a single border.
- The Resource_Category_Icon and the provider-type label sit on the lower Name_Zone line (Requirement 33, criterion 3), the label in its Text_Window (design choice 37). Two Sealed_Units of one appearance and one Resource_Category share a Face_Design apart from their names, Type_Codes, labels, and Type_Accents (Requirement 33, criterion 6; Property 51).

### Switch variants keyed on `represents` (design choice 43)

network-topology already declares the `represents` field and the Virtual_Switch marker (`VIRTUAL_SWITCH_MARKER_VARIANT`, built). Requirement 34 states three Face_Designs as conditions on that field, so they hold for every Switch whether or not a Cloud_Adapter reports Virtual_Switches (decisions item 67):

- No `represents`: the physical Switch face — two rows of sixteen solid ports with link lights and two uplink slots, Kind_Tag SW (Requirement 34, criterion 1).
- `represents` = subnet: the two rows as dashed outlines without link lights and one uplink slot, Kind_Tag VSW (the Virtual_Switch marker letters) with the text SUBNET beside it (Requirement 34, criterion 2); a subnet stands as a leaf with one uplink (network-topology Requirement 14, criterion 5).
- `represents` = virtual network: one row of eight wide dashed uplink slots and no access ports, Kind_Tag VSW with VNET (Requirement 34, criterion 3); a virtual network stands as a spine.

`network/appearances.ts` adds the two variants as `shapeVariants`/`faceVariant` on `SWITCH_APPEARANCE`, each with its own Face_Design key and painted layer, so `face-paint.ts` paints three Switch layers. The three differ by a region of the Pattern_Zone holding no text (Requirement 34, criterion 4; Property 53). No Power_Button on any Switch_Equipment (Requirement 34, criterion 5). The uplink Network_Cable between two Virtual_Switches has the tier cue, because both ends are Switch_Equipment (Requirement 34, criterion 6; design choice 5); the Virtual_Link look stays with network-topology.

### Type_Code and Type_Accent (design choice 44)

`render-model/type-code.ts` (new, pure) gives both, from the names and provider-type fields the displayed state already holds (Requirement 35, criterion 14):

- **`typeCode(providerType)`** returns the table entry of Requirement 35 (compared without regard to letter case), else derives one (Requirement 35, criterion 3): for `service:resource` without a slash before the colon, the first four letters/digits of the service; for a `Microsoft.…/…` type, up to four initials of the words of the part after the last slash (a word starts at the start and at each upper-case letter after a lower-case letter or digit); otherwise up to four initials of the words split on spaces, hyphens, underscores, dots, colons, slashes; in upper case, with the first three letters/digits where fewer than two initials result. A derived VM, SW, or VSW gets an X appended (Requirement 35, criterion 4). The result is one to four of A–Z and 0–9 and never VM/SW/VSW (Property 54). It replaces RES on Generic_Equipment and STO on Storage_Equipment, falling back to RES/STO where the type gives no character (Requirement 35, criterion 1; decisions item 78).
- **`nameStem(name)`** returns the name lower-cased with the trailing ASCII digit run removed and then the trailing run of hyphens/underscores/dots/spaces removed, or the whole lower-cased name where nothing is left (Requirement 35, criterion 9): `web-01`→`web`, `db-01`→`db`, `web01`→`web`, `web-01a`→`web-01a`, `2024`→`2024`.
- **`typeAccentIndex(key)`** is the 32-bit FNV-1a hash of the UTF-8 bytes of the key (offset basis 2166136261, prime 16777619) modulo the palette size (Requirement 35, criterion 7). The key is the provider type lower-cased for a Sealed_Unit and the Name_Stem for a VM. Lower casing is the Unicode default (Requirement 35, criterion 8). The palette is the 12 colours of `AVAILABILITY_ZONE_TINTS` (`color-by.ts`), which already meet Requirement 4, criteria 11, 12 (decisions item 102); the Legend says a colour on the accent means a provider type or a Name_Stem, and on a face in the Availability_Zone mode a zone. The Type_Accent is a per-instance mark on the left rack ear of the front and the left edge of the rear, at the size-table size, outside the Pattern_Zone, every Text_Window, and the Component_Area, drawn from its pixel coverage with no minimum pixel size so it fades into its average colour (Requirement 35, criterion 12). No Type_Accent on Host_Servers, Switch_Equipment, or Sealed_Units without a provider type (Requirement 35, criterion 6). Property 55 checks stability (two VMs with one Name_Stem, two Sealed_Units of one type, share a colour) and the palette distance.

### The Zone before the Row number (design choice 45)

`render-model/zone-label.ts` (new, pure) forms the **Zone_Label**: for an Availability_Zone whose name is ASCII digits only (Azure), the Region name + " zone " + the name ("westeurope zone 2"); otherwise the name (Requirement 41, criterion 1). The Row/Rack identifiers, Short_Row_Names, Short_Rack_Names, Rack labels, search, stored Layout, and Layout_Definition files are unchanged (Requirement 41, criterion 9).

- **Row signs** (`static-hall.ts`): the Zone_Label is now the large line and the Short_Row_Name the small line (Requirement 9, criterion 4, amended), reversing `ROW_SIGN_TITLE_EM_HEIGHT` and `ROW_SIGN_ZONE_EM_HEIGHT`. A Zone_Label wider than the plate (less 20 mm each side) at 150 mm breaks over two lines at the space or hyphen nearest the middle, each line at the largest em height up to 120 mm and at least 90 mm, cut at the start at 90 mm where it still does not fit (Requirement 41, criteria 2, 3; decisions items 68, 105). The two-line sign needs a ~0.46 m plate (was 0.36); centred at eye height its top is ~1.83 m, below the 1.9 m Cooling_Unit. `ROW_SIGN_HEIGHT` grows accordingly.
- **Aisle signs** (`decoration-layer.ts`): a line of the Zone_Label at 70 mm below the "Cold aisle"/"Hot aisle" title, and the Short_Row_Names below it at 70 mm (Requirement 5, criterion 4, amended; Requirement 41, criteria 4, 5); both Rows of a Cold/Hot_Aisle lie in one block, so one Zone_Label. The plate grows to ~0.40 m, top ~3.1 m, below the ceiling.
- **The Position_Readout** (`position-readout-model.ts`) shows the Zone_Label beside each Row's Short_Row_Name (Requirement 10, criterion 14, amended; Requirement 41, criterion 6). `blockText` already writes `Zone <name>`; to avoid "Zone westeurope zone 2" it writes the Zone_Label alone where the label already holds "zone" (decisions item 105).
- **Notifications** (`NotificationCenter.tsx`): the Zone_Label beside the Short_Row_Name (Requirement 11, criterion 8, amended; Requirement 41, criterion 6).
- Requirement 41, criterion 7 routes every person-facing zone name through the Zone_Label (the top cap of Requirement 4, criterion 10, the block names of Requirement 10 and Requirement 28, the Legend, and the Guided_Walk captions); the top cap and block names already draw the zone name, now via `zoneLabel`. The optional Overview_Map renaming of decisions item 91 is not adopted.

### The Kind_Tag replaces the marker band (design choice 46)

The face marker is no longer an 80 mm band with letters beside it; it is the Pattern_Zone with a small **Kind_Tag** at its left end (Requirement 32). `face-layout.ts` drops `MARKER_BAND_WIDTH`, `MARKER_HEIGHT_SHARE`, `MARKER_TEXT_MAX_HEIGHT`, and the `bandU`/`markerTextU` positions, and adds the Kind_Tag plate at the left of the Pattern_Zone with the Kind_Tag letters in their Text_Window.

- The VM_Marker is the vent-slit Pattern_Zone with the Kind_Tag VM on the front, and the Kind_Tag plate with VM on the rear (Requirement 32, criterion 1); the Switch marker is the port Pattern_Zone with SW, VSW on the variants (Requirement 32, criterion 2; design choice 43). Every VM_Server shows the VM_Marker and no Host_Server shows the vent Pattern_Zone or a Kind_Tag (Requirement 32, criterion 3; hall-view Requirement 1, criterion 4, the one allowed kind-name comparison, stays in `faceContentOf`).
- At a distance a Pattern_Zone shows as its average tone, which carries the kind: the four groups (VM_Server, Host_Server, Switch, Sealed_Unit) differ by an On_Screen_Contrast ≥ 1.25 (Requirement 32, criterion 4; decisions item 98), checked with `onScreenContrast`. Four tones of luminance ≈ 0.02/0.05/0.09/0.15 differ by ≈ 1.4 between neighbours; the ten Sealed_Unit patterns share one tone, the three Switch variants share the Switch tone (Property 51). On the rear, the Kind_Tag plate is within 1.1:1 of its front Pattern_Zone tone and carries the marker alone (Requirement 32, criterion 7; decisions item 69). The Reduced_Detail_Mode keeps each Pattern_Zone's average tone and the Kind_Tag (Requirement 32, criterion 6; Requirement 3, criterion 11, amended).
- **The bugfix.** The reserved areas of `component-labels-and-marker-overlap` are recomputed from the Face_Designs: the front Component_Area is the Pattern_Zone right of the Kind_Tag, the rear grows by the 80 mm the band gave up (Requirement 29, criterion 13). The bugfix's criteria 2.4 and 2.5 are reworded by decisions item 90 (open): criterion 2.4 narrows "no marker or label over the VM_Marker" to "over the Kind_Tag of the VM_Marker", and 2.5 lists the new face parts. The design is written to that wording and flagged as depending on item 90; `face-layout.ts`, `face-furniture.ts`, and the bugfix property tests (`face-layout.area.property.test.ts`, `component-labels-and-markers.*.property.test.ts`) keep their meaning with the new reserved areas (Requirement 32, criterion 8; Property 48).

### Highlights on the camera side, one outline per unit (design choice 47)

`render-model/camera-side.ts` (new, pure) and the highlight builders draw an Equipment item's highlight on its **Camera_Side_Face** only (Requirement 42): the front face where the camera lies on the front side of the plane halfway between the item's faces, else the rear, chosen per frame from the camera position (Requirement 42, criteria 1, 2), so there is one face in the aisles, at the Row ends, and in the Overhead_View, with no jump at the plane. `highlight-instances.ts` already takes an `only: "front" | "rear"` for a face set; the builders pass the Camera_Side_Face.

- The highlight draws in-view on the parts of that face's outline that are in view, and as the See_Through_Outline on the parts a part of the Data_Hall **other than the item's own Rack** hides, where the own Rack includes its Rack_Frame, Rack_Core, Blanking_Panels, and other Equipment items (Requirement 42, criteria 3, 4; Requirement 13, criterion 9, amended; decisions items 73, 106). So a unit in plain view shows no dashed line, and the former dashed rectangle of a unit's own back is gone. The See_Through_Outline of a Component or Link still shows through its Rack (Requirement 42, criterion 5). `pick.ts`/the depth pass give the own-Rack test: the outline lies 3 mm outside a face 16 mm behind the posts, so the posts, Blanking_Panels, and neighbours of the same Rack hide parts drawn in-view, every other part counts.
- **One outline per unit** (Requirement 43). `render-model/camera-side.ts` also gives `Keyboard_Focus_Visible`: set by Tab, Shift+Tab, Enter, Space, the face-the-other-panel key, and the Focus_Switch_Key into the Hall_View; cleared by a pointer press over the Hall_View (Requirement 43, criterion 1), as `:focus-visible` works. `outlineFor(item, pointer, focus, keyboardFocusVisible, selected)` returns at most one of: the heavier Selected_Item highlight (Selected and focused with the flag set), the Selected_Item highlight (Selected otherwise, also under the pointer), the Focus_Outline (focused with the flag set, not Selected, also under the pointer), the Hover_Outline (under the pointer, none of the above) (Requirement 43, criterion 2; Property 60). The heavier Selected_Item highlight is the Selected_Item highlight with lines ≥ 5 px, telling apart from every style without colour (Requirement 43, criterion 3; decisions item 76). A click moves keyboard focus to the face but draws the Focus_Outline or heavier highlight only at the next key of criterion 1 (Requirement 43, criterion 4). The Association_Highlights, Selected_Group_Entity member highlights, Health_Summary highlight, and Change_Pulse still draw beside the one outline (Requirement 43, criterion 5; decisions item 107). Requirement 10, criteria 1 and 2 are amended to defer to this rule.
- **Pixel-sized dashes and coverage lines** (Requirement 42, criteria 6 to 8). Every highlight dash and gap is ≥ 3 px on screen, the whole pattern lengthened in proportion where the metres give less, as `linkPatternScale` does for Links (design choice 9); `highlight-instances.ts` gains the same per-segment scale. Every highlight line is ≥ 1.5 px wide and drawn from its pixel coverage at the line edge, the rim edge, the dash ends, and the corners (corners joined without a notch or overlap), whether or not the Reduced_Detail_Mode is active (Requirement 42, criterion 8). Property 60 and the existing highlight properties carry Requirement 42, criterion 9.

### A hall that fits its longest Row (design choice 48)

Each side of the cross aisle is sized for the longest Row, not Racks_Per_Row (Requirement 44; decisions items 80, 81, 108). This depends on open decisions item 88, which proposes the hall-view wording; the design is written to it and flagged.

- `placeHall` computes `W = max(5, ceil(longestRow / 5) × 5)` and the side width `S = a + COOLING_UNIT_LENGTH + W × RACK_WIDTH` (Requirement 44, criterion 1). Today `S` uses `R = max(racksPerRow, longest)`; the amendment replaces `R` with `W`. The cross aisle, the two side walls, the Hall_Entrance, the door, the Light_Fixtures, the Cable_Trays, the block outlines, the Overview_Map, and the Benchmark_Walk all read `S`/`W` from the one geometry (Requirement 44, criterion 7). At the scale target the longest Row holds 20 Racks, so W = 20 and each side is 2.0 + 0.6 + 12.0 = 14.6 m, the hall 31.6 m; a Data_Hall whose longest Row is 2 Racks gets W = 5, sides 5.6 m, the hall 13.6 m, at the default aisle width of 2.0 m (design choice 51; at the former 3.0 m, 15.6 m and 33.6 m, and 6.6 m and 15.6 m). For a fixed W the cross aisle and walls stand at the same positions whatever the Rows hold (Property 61; Requirement 44, criterion 3), and adding a Rack that leaves W unchanged changes only that Row's outer end (Requirement 44, criterion 4).
- **Free_Rack_Positions.** `placeHall` adds, per Row that holds Racks, the outlines of each Rack position from the outer face of the Row's Cooling_Unit outward up to `min(W, Racks_Per_Row)` (Requirement 44, criterion 5; decisions item 108): the Cooling_Unit stands at the outer end and moves out by one Rack width per added Rack. They are Decoration outlines drawn from pixel coverage at 1.1–1.3:1 against the floor, quieter than the block outlines (1.5) and the Blanking_Panels, with no pick (Requirement 44, criterion 6). `decoration-layer.ts` draws them as one instanced floor-outline mesh.
- **A change of W** moves every Row, the cross aisle, and the far wall by 0.6 m per Rack of change, the near wall fixed. `Requirement 44, criterion 8` moves the camera and each Viewpoint_History pose across the hall by the distance the cross aisle moves, then keeps the Camera_Body, so the camera keeps its place among the Racks; `re-place-hall.ts` already reports `frameMoved`, and the navigation controller shifts the poses on that signal. A View_Link written before the change still opens the Data_Hall and clamps its pose (Requirement 18, criterion 4).

### A click that lands well (design choice 49)

`navigation/landing.ts` (new, pure) and `pick.ts` give the landing rule (Requirement 45; decisions items 82 to 86, 109). The **Camera_Body** is 0.3 m, kept between the camera's floor position and every Rack footprint, Cooling_Unit, and wall in every walk, turn, animated move, clamp, Guided_Walk, View_Link pose, and the pose after leaving the Overhead_View (Requirement 45, criterion 1). This depends on open decisions item 89 (the hall-view Requirement 2, criterion 3 wording); designed as written and flagged. `clampToWalkable`/`isWalkable` gain the 0.3 m inset against footprints, Cooling_Units, and walls; every aisle is ≥ 1.2 m, so a corridor of ≥ 0.6 m stays open, and the camera sees from 0.05 m (`CAMERA_NEAR`), so a Rack face stays beyond the near plane.

- **Reach and pick rules.** A click walks only to a floor point within 20 m along the floor (Requirement 45, criterion 2; decisions item 84) that is the first surface the ray meets, counting the floor and the marks on it (tiles, aisle tints and perforation, Block_Marks, Floor_Guide, Free_Rack_Position outlines, Landing_Mark) as floor (Requirement 45, criterion 3). Where the first surface is Decoration other than the floor, a Rack_Frame, a Rack_Core, or a Blanking_Panel, or the point is beyond 20 m, the click walks nowhere and records no Viewpoint_History pose, while a pick still passes through Decoration to a Hall_Item behind it (Requirement 45, criterion 4; Requirement 1, criterion 6, amended; decisions item 86). `pick.ts`'s `pickFloor` already returns the floor point behind a Rack as none; it now also stops the floor test at any non-floor Decoration, a Rack_Frame, a Rack_Core, or a Blanking_Panel, while `pickRay` keeps passing a pick through Decoration to a Hall_Item.
- **The landing pose.** `landingPose(geometry, clicked)` returns the point of the Walkable_Area nearest the clicked point whose distance from every Rack footprint, Cooling_Unit, and wall is at least the lesser of 1.0 m and half the width of the aisle it lies in, taking the wider of two aisles where they meet, with a deterministic tie-break (Requirement 45, criterion 5; decisions items 82, 109), level with the heading kept (Requirement 45, criterion 6). Property 62 checks that the pose lies in the Walkable_Area, keeps those distances and the Camera_Body, is level with the heading kept, and equals what the Landing_Mark showed (Requirement 45, criterion 9).
- **The Landing_Mark** is drawn on the floor at the end point (not the clicked point) while the pointer rests on a walkable floor point and no button is held, from the next frame, removed when the pointer leaves such a point (Requirement 45, criterion 7); it is Decoration with no pick, no animation under reduced motion, kept in the Reduced_Detail_Mode (Requirement 45, criterion 8). `input-controller.ts`'s `walkToFloorPoint` passes the clicked point through `landingPose`; the zoom of Requirement 15 keeps the camera position (Requirement 45, criterion 10), which it already does.

### Legend, performance, and the Reduced_Detail_Mode (design choice 50)

- **The Legend** (`legend-model.ts`, `Legend.tsx`) lists the new cues from the same tables the renderer draws from (Requirement 46, criteria 1, 2): each face marker as its Pattern_Zone with its Kind_Tag; the ten flat patterns with their Resource_Category names; the single and double Kind_Tag borders of Generic and Storage; the Switch variants; the Power_State symbols with the Ring_Forms and the three Activity_Steps; the Type_Accent palette with one line that a colour means a provider type or a Name_Stem (not each type); the heavier Selected_Item highlight; the Free_Rack_Position outline; and the Landing_Mark. `legendModel` reads the Face_Design keys, the pattern table, the Power_Button table, the palette, and the highlight styles, so a new appearance adds its entries with no Legend change.
- **The Reduced_Detail_Mode** (Requirement 46, criterion 3, the table): the Face_Designs, gradient, painted relief, names, flat patterns, Switch variants, Kind_Tags, Type_Codes, Type_Accents, Text_Windows, Power_Button, Rack_Core, Zone_Labels, camera-side highlights, Free_Rack_Position outlines, and Landing_Mark are **Kept**; the lights and details of the server and Switch Pattern_Zones are drawn as the Pattern_Zone's average tone; the Relief_Highlight is **Left out**. None of the Kept effects reads a `reducedDetail` flag; the Pattern_Zone detail and the Relief_Highlight are shader branches in the `LIGHTING`/face material, already toggled by the mode.
- **The benchmark** meets Requirement 27, criteria 2 to 5 with every new effect drawn (Requirement 46, criterion 4) and reports the slowest window with each new table row turned off one at a time (Requirement 46, criterion 5; Requirement 27, criterion 7). The new effects add no per-item draw call: the Face_Design array texture is one draw call per face style, the Rack_Core and Free_Rack_Position outlines ride existing instanced meshes, and the Power_Button, Kind_Tag, and Type_Accent are instanced marks, so the draw-call count stays ≤ 200 and independent of the Equipment, Component, and Link counts (Requirement 29, criterion 14; Requirement 27, criterion 5).

## Correctness Properties (the additions of 2026-12-03)

These continue the properties above. Each is one fast-check property test of at least 100 iterations, tagged `Feature: hall-polish, Property {number}: {property text}`, in `packages/client/src` beside its module, except the backend re-placement property (59), which lives in `packages/backend/src`. They test the pure core: `face-design.ts`, `text-window.ts`, `power-button.ts`, `type-code.ts`, `zone-label.ts`, `camera-side.ts`, `landing.ts`, the amended `place-hall.ts`, and the backend `middle-out`/`map-layout`.

### Property 48: Face_Design zones hold at every face height

*For all* Face_Designs and all face heights from 33.5 mm to 1.796 m, each part of Requirement 29, criteria 4 to 13 lies within its zone, the zones lie in their places of criterion 2, no two of those parts overlap, and the front Component_Area lies in the Pattern_Zone right of the Kind_Tag and the rear Component_Area in the part of the rear face the other parts leave free, so no Component marker or label covers a Text_Window, the Kind_Tag, the Status_LED with its icon, the Power_Button, a Quantity_Gauge, or the Type_Accent.

**Validates: Requirements 29.13, 29.15, 32.8**

### Property 49: The size table holds every part between its bounds

*For all* Face_Designs and all face heights from 33.5 mm to 1.796 m, each part the size table of Requirement 30 names takes `share × h` clamped between the table's smallest and largest size, the zone widths of Requirement 29, criterion 2 are unchanged, every part fits its zone so nothing of Requirement 30, criterion 4 is left out, and on a 56 mm VM_Server face the name is at least 23 mm and the Power_State symbol at least 15 mm.

**Validates: Requirements 30.1, 30.2, 30.3, 30.5**

### Property 50: Every face text stays in its Text_Window

*For all* names, field values, Type_Codes, and face heights from 33.5 mm to 1.796 m, each drawn text lies inside its Text_Window at the one em height the size table gives it, a text that fits is drawn whole, a longer text is cut with a leading ellipsis that keeps its end, a scrolling text shows only whole code points without an ellipsis, no Text_Window overlaps the Resource_Category_Icon, the Status_LED with its icon, another Kind_Tag plate, a Quantity_Gauge, the Power_Button, or the Type_Accent, and at most three Equipment items have lit Text_Windows at once.

**Validates: Requirements 31.5, 31.7, 31.15**

### Property 51: Pattern-zone tones and Face_Design differences

*For all* pairs of a VM_Server, a Host_Server, a Switch, and a Sealed_Unit Face_Design that belong to two of those four groups, the average On_Screen_Colours of the two Pattern_Zones, each with its Kind_Tag, differ by an On_Screen_Contrast of at least 1.25; and *for all* pairs among the Face_Designs of Requirement 3, criteria 1 to 4, the ten Resource_Category patterns, and the three Switch variants, the two differ, each drawn at 6 m under Base_Lighting, in a region at least 3 px wide and 3 px tall where each pixel differs from the other's by an On_Screen_Contrast of at least 1.2.

**Validates: Requirements 3.8, 32.4, 33.4**

### Property 52: Sealed_Units share a Face_Design and keep the storage border

*For all* Sealed_Units, the Face_Design is the one the unit's appearance and the Resource_Category of its provider type give, so two Sealed_Units of one appearance and one Resource_Category have the same Face_Design apart from their names, Type_Codes, provider-type labels, and Type_Accents; and every Storage_Equipment Kind_Tag plate has a double border and every Generic_Equipment Kind_Tag plate a single border, on the front and the rear.

**Validates: Requirements 33.5, 33.6**

### Property 53: The Switch variants differ beyond text

*For all* pairs of the physical Switch Face_Design, the subnet variant, and the virtual-network variant, the two differ, each drawn at 6 m under Base_Lighting, in a region of the Pattern_Zone that holds no text, by an On_Screen_Contrast of at least 1.2 in a region at least 3 px wide and 3 px tall.

**Validates: Requirements 34.4**

### Property 54: The Type_Code is a short safe code

*For all* strings given as a provider type, the Type_Code consists of one to four characters from A to Z and 0 to 9, is none of VM, SW, and VSW, and is the same on every call; and every provider type the table of Requirement 35 names gives that table's Type_Code, compared without regard to letter case.

**Validates: Requirements 35.5**

### Property 55: The Type_Accent is stable and keeps its distance

*For all* names and provider types, the Type_Accent colour is the palette entry at the FNV-1a hash of the key modulo the palette size and is the same on every call; two VMs whose names have one Name_Stem share a colour, and two Sealed_Units whose provider types are equal letter case aside share a colour; and every palette colour keeps a CIEDE2000 difference of at least 15 from each Health_State colour and from each other palette colour.

**Validates: Requirements 35.7, 35.10, 35.11**

### Property 56: The Power_Button Ring_Form follows the displayed Power_State

*For all* displayed states and Activity_Values, the Ring_Form of a VM_Server's Power_Button is the Ring_Form that Requirement 37 gives the VM's displayed Power_State and Activity_Step, so the ring shows the Pending pulse exactly when the displayed Power_State is Pending, Dim for Stopped, Suspended, and Unknown, and Lit at the Activity_Step brightness for Running; two VMs with the same displayed Power_State other than Running have the same Ring_Form, and a Running VM's Ring_Form depends on its Activity_Step only; and the four ring brightnesses rise strictly in relative luminance with neighbours at least 1.25:1 and Dim to step 1 at least 1.4:1.

**Validates: Requirements 36.12, 37.10, 37.12**

### Property 57: A Rack reads as solid

*For all* Data_Halls and camera poses, every ray from the camera that enters a Rack through the opening between its posts ends at a part of that Rack — a post, side panel, top cap, plinth, Blanking_Panel, Equipment face, or the Rack_Core — so a pick on the gap around a unit returns that Rack and never a Hall_Item or floor point behind the Rack, and the Rack_Core is drawn darker than every Equipment face and Blanking_Panel.

**Validates: Requirements 38.2, 38.4**

### Property 58: The invariants hold with the 1.0 m Rack

*For all* Layouts, sets of Links, and geometry options with the 1.0 m Rack depth, each Equipment face lies on its own box within the opening (Requirement 1, criterion 5), every part of a Rack but the Rack_Beacon lies at or below 2.0 m with the beacon sight lines of Property 5 reaching each light band, the ceiling, walls, door, aisle signs, Light_Fixtures, and Cooling_Units stay out of those sight lines, and every Link route lies in the places of Requirement 8, criterion 4.

**Validates: Requirements 39.5**

### Property 59: The re-placement at 30 Rack_Slots keeps Racks and Rows

*For all* stored Layouts mapped at 40 Rack_Slots per VM_Rack and mapped again at 30, in each VM_Rack whose Equipment items all have height 1 and no Layout_Definition entry places, the occupied Rack_Slots form one run of consecutive Rack_Slots whose middle lies within one Rack_Slot of the Rack's middle, every such item keeps its Rack and every Rack its Row and position, the re-placement happens at most once per slot-count change, and mapping the result again changes nothing.

**Validates: Requirements 40.4, 24.5, 24.6**

### Property 60: One camera-side outline, see-through only where truly hidden

*For all* Data_Halls, camera poses, highlighted Equipment items, and states of the pointer, the keyboard focus, Keyboard_Focus_Visible, and the selection, each Equipment item carries at most one of the Selected_Item highlight (heavier when focused with the flag set), the Focus_Outline, and the Hover_Outline, and that one is the one Requirement 43, criterion 2 gives; the highlight is drawn on the item's Camera_Side_Face only; and the points drawn as the See_Through_Outline are exactly the points of that face's outline that a part of the Data_Hall other than the item's own Rack hides, with no highlight on the other face, so an item in plain view shows no dashed line.

**Validates: Requirements 42.4, 43.6**

### Property 61: The hall side fits the longest Row in steps of five

*For all* Layouts, each side of the cross aisle is as wide as W Racks with a Cooling_Unit and an end aisle, where W is the longest Row's Rack count rounded up to a multiple of 5 and at least 5; for all Layouts of a Data_Hall with the same W the cross aisle and the two side walls stand at the same positions across the hall; and for all Racks added to a Row that leave W unchanged, the geometry differs from the geometry without the added Rack only at that Row's outer end — its footprint, Cooling_Unit, Row sign, Cable_Tray end, aisle signs and contact shadows there, and its Free_Rack_Position outlines.

**Validates: Requirements 44.3, 44.4**

### Property 62: A click lands at a safe pose

*For all* Data_Halls, camera poses, and clicked floor points that Requirement 45, criteria 2 and 3 let a click walk to, the pose at the end of the walk lies in the Walkable_Area, keeps from every Rack footprint, Cooling_Unit, and wall the lesser of 1.0 m and half the width of its aisle and the Camera_Body of 0.3 m, is level with the heading kept, and equals the pose the Landing_Mark showed for that point.

**Validates: Requirements 45.9**

## Error Handling (the additions of 2026-12-03)

- **A Face_Design layer that fails to paint** (a canvas or texture error) falls back to the plain unit face for that design, recorded once in the client log; the Status_LED, Kind_Tag, and Power_Button still draw as instanced marks, so the unit stays identifiable.
- **IBM Plex Mono fails to load**: the name atlas is built with `FALLBACK_FONT_STACK`, recorded once, as the Plex Sans weights are (design choice 10); the fit rule measures with the atlas actually built, so a name still fits its Text_Window, though the 9-code-point count no longer holds exactly.
- **A provider type with no letters or digits** gives no Type_Code characters, so the Kind_Tag shows RES or STO (Requirement 35, criterion 1); a type the table does not name is derived, and a derived VM/SW/VSW gets an X (Requirement 35, criterion 4), so no derived code reads as a kind marker.
- **A VM whose name is all digits** has the Name_Stem the whole name (Requirement 35, criterion 9), so its Type_Accent is still stable.
- **A press of the Power_Button where the Operation is not offered** opens the Front_Panel in Interactive_Mode, which explains the case (Requirement 36, criterion 5); a press beyond Interaction_Distance selects the unit (Requirement 36, criterion 6).
- **A VM with no Activity_Values or a stale read** draws the ring at step 1 and the tooltip states no activity or the last-read time (Requirement 37, criterion 8).
- **A Zone_Label too long for its sign** breaks over two lines and then cuts at the start (Requirement 41, criteria 2, 3, 5); the Position_Readout and notifications show it in full beside the Short_Row_Name.
- **A click on Decoration, a Rack_Frame, a Rack_Core, or a Blanking_Panel, or beyond 20 m** walks nowhere and records no pose (Requirement 45, criterion 4); a pick still passes through Decoration to a Hall_Item behind it.
- **A Data_Hall whose longest Row is empty** gives W = 5 (the minimum), so the hall is never narrower than five Racks a side; a Row without Racks gets no Free_Rack_Position outline.
- **A stored Layout whose VM_Rack slot count is unchanged** triggers no re-placement; the slot-count re-placement runs at most once per change and keeps every item in its Rack (Requirement 40, criterion 3; Requirement 24, criterion 6), and a mapping failure leaves the stored Layout unchanged rather than lose it.

## Testing Strategy (the additions of 2026-12-03)

The property tests above test the pure core directly, with the shared arbitraries of the Testing Strategy above plus new ones in each package's `test/support`: `arbFaceHeight` (33.5 mm to 1.796 m), `arbProviderType` and `arbEntityName` (the table types, derived forms, digit-only and symbol-only strings), `arbDisplayedPowerState` with `arbActivityValues`, `arbZoneName` (ASCII-digit and ordinary), `arbClickTarget` (floor points, Decoration, Racks, beyond 20 m), and `arbSlotCountChange` (40→30 and other changes). The colour properties (51, 55, 56) import the real `shading.ts`, `a11y/colour.ts`, `a11y/contrast.ts`, `overlays/palette.ts`, and the client parts. Example and browser tests (`@vitest/browser-playwright`) cover what the pure core cannot assert: that a Face_Design array-texture layer draws the painted design within one 8-bit step of `face-design.ts`'s layout, that the Relief_Highlight moves with the camera and is dropped by Base_Lighting and the Reduced_Detail_Mode, that the Rack_Core hides what is behind a Rack, that the Power_Button press form and Pending pulse draw at their steps, that small names drawn from mip levels 1 to 3 show no bleed, and that `render-model/font-metrics.ts` gains a Plex Mono table matching `measureText`. The `all` benchmark profile runs at VM_Slots_Per_Rack 30 and reports the Rack counts and the slowest windows with each new Reduced_Detail row off (Requirement 40, criterion 5; Requirement 46, criterion 5).

### Tests and baselines that hold the old numbers

The later tasks update each of these, found by searching `packages/client` and `packages/backend` for the old constants. They fail until updated, so they name exactly what the amendment changes.

**The 1.2 m Rack depth → 1.0 m** (`RACK_DEPTH` and depth arithmetic):
- `packages/client/src/geometry/place-hall.ts` `RACK_DEPTH = 1.2` → 1.0, and the sight-line header comment of `render-model/static-hall.ts` (the 2.03/2.21 m crossings → 2.06/2.24 m).
- `packages/client/src/geometry/place-hall.test.ts` (footprints such as `[14.4, 3, 15.6, 4.2]` with D = 1.2, obstacle `[6, 1.2, 7.2, 2.4]`, the row-pitch and depth expectations), `place-hall.validity.property.test.ts` (`rectDepthZ(fp) === RACK_DEPTH`), `place-hall.scale.test.ts` (`expectedDepth` uses `RACK_DEPTH + a`; the "at most 129.3 m deep" bound), `place-hall.room.test.ts`, `navigation/pick.test.ts`, `navigation/floor-guide.test.ts` (`o.maxZ - o.minZ ≈ RACK_DEPTH`), `geometry/beacons.test.ts` and `beacons.decoration.test.ts` (the rear-face z = 4.2 and viewpoint arithmetic), and `test/low-equipment-visible.preservation.property.test.ts` (`RACK_DEPTH` in the standoff). The `low-equipment-baseline.json` and `component-labels-baseline.json` digests are recorded again once with `RACKWALK_RECORD_BASELINE=1`, because the depth moves Equipment positions.

**The 40-slot VM_Rack → 30**:
- `packages/contract/src/schemas/backend-config.ts` default 40 → 30, and `backend-config.test.ts` (the `vmSlotsPerRack: 40` fixtures and the range row).
- `packages/backend/config/example.simulated.json` keeps the explicit `"vmSlotsPerRack": 40` (it would otherwise change behaviour when the default changes); the comment is updated to note 30 is the new default.
- `packages/client/test/support/fixed-hall.ts` and the browser fixtures (`hall-patterns.browser.ts`, `keyboard-focus.browser.ts`), `overview-map-model.test.ts`, `announcements.test.ts`, and the many `slotCount: 40` test halls stay valid as data but the VM_Server face-height expectations (0.041 m) are recomputed to 0.056 m where a test asserts them; `low-equipment-baseline.json` covers the geometry.
- The backend layout-option arbitraries (`test/support/arb/*.ts`) default from `CORE_SETTING_RANGES`, so they follow automatically; `arb-layout.test.ts`'s `vmSlotsPerRack <= 2` sampling stays valid.

**The 15.6 m / 33.6 m fixed side width → W in steps of 5**:
- `packages/client/src/geometry/place-hall.ts` (`R = max(racksPerRow, longest)` → `W`), `place-hall.test.ts` (`[0, 0, 33.6, …]`, `crossAisle [15.6, …]`, the W = 5 case already present), `place-hall.scale.test.ts` (`width(g) ≈ 33.6`, `side ≈ 33.6`), `re-place-hall.test.ts` (the side-narrowing case), and `geometry/beacons.test.ts` (the "S = 3 + 0.6 + 0.6 × 20 = 15.6" comment and arithmetic).

**The 80 mm marker band → Kind_Tag**:
- `packages/client/src/geometry/face-layout.ts` drops `MARKER_BAND_WIDTH`, `MARKER_HEIGHT_SHARE`, `MARKER_TEXT_MAX_HEIGHT`, `bandU`, `markerTextU`, and `LABEL_CENTRE_SHARE`/`LABEL_FULL_SIZE_LENGTH` for face names (kept only for rear Component labels); `face-layout.test.ts` (the `bandU ± 0.04` and `markerTextU` expectations), `face-furniture.test.ts`, `equipment-instances.ts`/`.test.ts` (the `MARKER_BAND_WIDTH` band quad and `MARKER_COLOUR`), and the bugfix property tests (`face-layout.area.property.test.ts`, `component-labels-and-markers.property.test.ts` and its preservation baseline) are recomputed for the Kind_Tag reserved areas. `appearances.ts` drops the band markers of the Compute, Network, and Generic parts (`appearances.test.ts` of each).

**The old Row sign lines (Short_Row_Name large, zone small) → Zone_Label large**:
- `packages/client/src/render-model/static-hall.ts` swaps `ROW_SIGN_TITLE_EM_HEIGHT`/`ROW_SIGN_ZONE_EM_HEIGHT` roles and grows `ROW_SIGN_HEIGHT`; `static-hall.labels.test.ts` (the `title.text === shortRowName`, `title.height === ROW_SIGN_TITLE_EM_HEIGHT` expectations) and `decoration-layer.ts`'s aisle-sign em heights and `renderer/decoration-layer.test.ts`. `position-readout-model.ts`/`.test.ts` and `PositionReadout.test.ts` gain the Zone_Label beside the Short_Row_Name, and `NotificationCenter` likewise.

**The disk-shelf and the former generic/storage band markers**:
- `packages/client/src/extensions/generic/appearances.ts` drops `DISK_SHELF_VARIANT`, `DISK_SHELF_BADGE`, `DISK_SHELF_SLEDS`, `GENERIC_BADGE`, and the band markers; `appearances.test.ts`, `three-appearances.test.ts`, and the generic-resources example tests move to the ten Sealed_Unit patterns and the single/double Kind_Tag border.

Each later task cites the specific test and baseline from this list with the change it makes.

## The default aisle width of 2.0 m (2026-12-03)

This section covers decisions items 111 to 115: the default aisle width falls from 3.0 to 2.0 m (Requirement 39, criterion 2), and Requirement 28, criterion 7 is restated for it. It adds design choice 51, amends Property 43, and amends the figures of design choices 29, 39, and 48 in place, each marked. It depends on the open items 112 and 113, which choose how the two guarantees that a level view gave at 3.0 m hold at 2.0 m, and on item 114 for the hall-view wording; the passages that depend on them say so.

### Default aisle width 2.0 m (design choice 51)

- **The constant.** `DEFAULT_AISLE_WIDTH` in `geometry/place-hall.ts` changes from 3.0 to 2.0; `MIN_AISLE_WIDTH` stays 1.2, `DEFAULT_GEOMETRY_OPTIONS.crossAisleWidth` stays 2.4, and `BLOCK_AISLE_FACTOR` stays 1.5 (decisions item 111). Its doc comment states the user decision of 2026-12-03 and the tilted view of item 112 in place of the 2.77 m reason; the header comment states the 2.0 m default.
- **What follows** (decisions item 111), all read from `a` by `placeHall` without a further change: the Row pitch D + a = 3.0 m; a block of n Rows on one side n × 1.0 + (n − 1) × 2.0 m; each Block_Aisle 3.0 m, adding 1.0 m along the hall; each side 2.0 + 0.6 + 0.6 W m (14.6 m at W = 20, 5.6 m at W = 5) and the hall 2 S + 2.4 m; the end aisle at least 2.0 m; the Hall_Entrance 1.0 m from the near wall; the `facePanel` standoff `min(a / 2, PANEL_STANDOFF_MAX)` = 1.0 m, with its aim at Rack_Slot 1 about −56 degrees and the eye about 1.8 m from that panel; the Benchmark_Walk's front-aisle line 1.0 m from the footprints; the landing rule 1.0 m in every default aisle, the centre line of a 2.0 m aisle. The scale hall of `place-hall.scale.test.ts` is at most 29 × 3.0 + 2.0 + 3 × 1.0 = 92.0 m deep.
- **Sight lines.** The beacon crossings are 2.17 m at the default aisle and 2.24 m at the default Block_Aisle, with 2.06 m and 2.15 m at the narrowest widths (design choice 39, amended). Every crossing lies above the 2.0 m Rack top, so Property 5, Property 58, and hall-view Property 2 hold unchanged. The header of `render-model/static-hall.ts` states the new figures.
- **The low Equipment (waiting for decisions item 112, option A).** At 2.0 m no level view of an aisle reaches the floor at the Rack face, so the guarantee of bugfix criterion 2.2 is restated with the view tilted down by 15 degrees: from every point 1.6 to 2.0 m from a face, a view pitched −15 degrees shows the face from 0 to 2.0 m. The look keys and `facePanel` already give that view; no code of the client changes for it. The bugfix's exploration test part (a) checks `dMax ≥ 1.6` in place of 2.8, and the whole face in the view pitched −15 degrees from `dMax` in place of the level view.
- **The pitched Hall_Entrance (waiting for decisions item 113, option A).** `placeHall` builds the entrance with `pitch: ENTRANCE_PITCH`, a new constant of −12 degrees (−π / 15) in `geometry/place-hall.ts`, in place of 0. `re-place-hall.ts` reuses the entrance as before, the Arrival_Transition (`app/bootstrap.ts`) ends at it, and opening a Data_Hall from the Hall_Selector or a search result puts the camera there; End levels the view. The Benchmark_Walk and the pose after leaving the Overhead_View stay level. Property 43 checks criterion 7 from that pose.

### Tests and baselines that hold the 3.0 m figures

Found by searching `packages/client` for `DEFAULT_AISLE_WIDTH` and for 3.0, 4.0, 4.5, 1.5, 1.8, 6.6, 15.6, and 33.6 next to an aisle, a pitch, a side, or a depth. Each restates its expectation from the new default, never weakening an assertion:
- **Geometry:** `geometry/place-hall.test.ts` (`expect(DEFAULT_AISLE_WIDTH).toBe(3)`, the end aisle `3 + 0.6 × (5 − r)`, the aisle depths 4.5 and 3, S = 3.0 + 0.6 + 5 × 0.6 = 6.6 and 9.6, and the z spans of the default-option case); `geometry/place-hall.scale.test.ts` (the header's 123.5 m becomes 92.0 m; `expectedDepth` reads `a`); `test/support/arb/geometry.ts` (`arbWidth(DEFAULT_AISLE_WIDTH, 3)` keeps drawing widths up to 3).
- **Beacons:** `geometry/beacons.test.ts` (the default-aisle comments and the footprint, aisle, and Block_Aisle z ranges of its two fixed halls, and the viewpoint at 0.5 + 0.75 a); `geometry/beacons.decoration.test.ts` keeps its explicit `aisleWidth: 4.5`.
- **Block_Marks:** `render-model/block-marks.test.ts` (the Rack-top text z of 4.5 and the outline positions) and `render-model/block-marks.reading.property.test.ts` (its header's 3.0 m, and the Hall_Entrance pose with `ENTRANCE_PITCH`).
- **Navigation:** `navigation/landing.test.ts` (the default-aisle case of 3.0 m), `navigation/pick.test.ts` (the camera positions at z = 3.0 that stand in a default aisle), `navigation/face-panel.test.ts` and the comments of `navigation/face-panel.ts` (the standoff of 1.5 m and the aim of −46.5 degrees become 1.0 m and about −56 degrees), `navigation/floor-guide.test.ts`, `navigation/navigation-controller.test.ts` (the Hall_Entrance pose), and `test/camera-body.test.ts` (`[1.2, 3]` gains the default 2.0).
- **Benchmark_Walk:** `bench/benchmark-walk.test.ts`, `bench/benchmark-walk.blocks.test.ts` (`describe.each([3, 1.2])` runs at the default 2.0 and the minimum 1.2), and the comment of `bench/benchmark-walk.ts` (1.5 m becomes 1.0 m).
- **Position_Readout:** `overlays/position-readout-model.test.ts` and `position-readout-model.blocks.property.test.ts`, where a floor point fixed in metres no longer lies in the place it names.
- **Bugfix tests:** `test/low-equipment-visible.property.test.ts` part (a), `MIN_FARTHEST_DISTANCE` 2.8 becomes 1.6, and the level check `lowestVisible(d, 0) ≤ 0` becomes the check at −15 degrees with the Rack top in view (item 112); `test/low-equipment-visible.preservation.property.test.ts`, the Hall_Entrance pitch of case 5 becomes `ENTRANCE_PITCH` (item 113) and the arbitrary `constantFrom(MIN_AISLE_WIDTH, 3, 0.6)` gains 2.
- **Baselines:** `test/support/low-equipment-baseline.json` and `component-labels-baseline.json` are recorded again once, because the narrower aisles move every Row, under the "Baselines" procedure of `tasks.md`.
