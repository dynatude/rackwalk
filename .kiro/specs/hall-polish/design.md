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

11. **Concrete Rack_Frame geometry.** The Rack keeps its footprint of 0.6 m by 1.2 m and its height of 2.0 m (hall-view design choice 11). Across the width, from each side panel inward:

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
    - **Height.** The plinth is 0.08 m tall and the top cap 0.12 m tall; the Rack_Slots fill the 1.80 m between the plinth top (0.08 m) and the top cap bottom (1.88 m), so a 40-slot VM_Rack has slots of 0.045 m and a 20-slot Host_Rack slots of 0.090 m. The top cap holds the Rack_Look band and, on its front and rear faces, the Rack label: the Short_Rack_Name at 56 mm and the Rack_Kind's name at 32 mm below it (Requirement 9, criterion 2), 88 mm of em height in the 120 mm of the cap.
    - **Depth.** Each Equipment box sits 0.016 m behind the posts' outer plane at the front and at the rear (above the 15 mm minimum of Requirement 2, criterion 2), with 0.004 m between the boxes of neighbouring Rack_Slots (above the 2 mm minimum), and its `frontFace` and `rearFace` lie on its own front and rear planes (design choice 3). The Blanking_Panels lie on the posts' outer plane (Requirement 2, criterion 7) and span the 0.484 m between the posts.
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
    - **The outline.** `blockMarkLayout(geometry, tints, measure)` in the new `render-model/block-marks.ts` reads each `BlockPlacement.outline`, which hall-view sets a / 2 inside the side walls and a / 2 beyond the block's `rowsSpan` along the hall. It returns four `OutlineStrip`s per block, each `BLOCK_OUTLINE_WIDTH` = 0.1 m wide and centred on one edge of that rectangle. The two strips across the hall run from `outline.minX − 0.05` to `outline.maxX + 0.05`, so that the corners close, and the two along the hall run between them. The line across the hall therefore lies a / 2 beyond the outermost Row faces of the block. On a far side that holds one Row fewer, it lies beyond the open Row band, as the hall-view outline does. The strips of two neighbouring blocks lie a / 2 apart in the Block_Aisle between them, 1.5 m at the default aisle width (criterion 2). No strip crosses a Row footprint, a Cooling_Unit, a Cold_Aisle, or a Hot_Aisle: the lines across the hall lie in an outer aisle or a Block_Aisle, and the lines along the hall lie in the end aisles, at a / 2 from the side walls of end aisles that are at least a wide (hall-view Requirement 11, criterion 21). So the floor under every line is the plain tile, and its contrast is one number (Property 42).
    - **The names.** Each block gets three names (criterion 4; decisions item 53). The text is the block's Availability_Zone name, or `NO_AVAILABILITY_ZONE_TEXT` ("No Availability Zone") for the Regional_Block. Each name is a `TextLabel` lying on the floor (frame normal +y) in Bold at `BLOCK_NAME_EM` = 0.3 m, in the `name` tone:
      - **Cross aisle:** centred on the spine. The near edge of its em box lies at `outline.minZ + a` and its centre at `outline.minZ + a + em / 2`. Its up vector is +z and its right vector −x, so it reads upright for a User who faces away from the Hall_Entrance. Its place is the cross aisle's width c. Only the near side of the cross aisle gets a name, at the first of the two `crossEntries` (decisions item 53).
      - **Near-wall end aisle:** centred along the hall on the outline. Its up vector points to the wall at x = 0 (−x) and its right vector is −z, so it reads upright for a User who faces that wall. The wall side of its em box lies 0.15 m inside the outline's centre line (the half line width and a margin of 0.1 m), so its centre is a / 2 + 0.15 + em / 2 from the wall: 1.8 m at the default aisle width, and 0.9 m at the 1.2 m minimum, inside an end aisle at least a wide. Its place is the outline's length along the hall.
      - **Far-wall end aisle:** the mirror image at the far side wall, with its up vector +x and its right vector +z.
    - **The fit rule** (criterion 6). The pure `fitName(width, available, em)` takes the name's width W at its em height, measured with the Bold atlas (`atlasTextMeasure`), and the available length A, which is the place less `NAME_END_MARGIN` = 0.1 m at each end. Where W ≤ A, the name keeps its width. Where W > A and A / W ≥ `NAME_MIN_WIDTH_SCALE` = 0.6, the name keeps its em height and narrows its letters by s = A / W. Otherwise the letters narrow to 0.6, and the em height falls to em × A / (0.6 W). `TextLabel` gains an optional `widthScale`, from 0.6 to 1 and 1 by default, which `labelInstances` multiplies into the `right` axis of each glyph's offset and width. The em height, which the size laws read, is unchanged by narrowing. At the default cross aisle of 2.4 m, A is 2.2 m, so `sim-region-1-az1` (about 2.6 m at 0.3 m) narrows to about 84 percent and "No Availability Zone" (about 3.3 m) to about 67 percent, as decisions item 53 estimates.
    - **Drawing.** The new `renderer/block-mark-layer.ts` draws the marks:
      - **Strips:** one `InstancedMesh` of a horizontal unit quad, each instance a strip widened by `BLOCK_MARK_AA_MARGIN` = 0.05 m on each side. The fragment shader computes the line's coverage of each pixel from the distance to the strip's centre line over `fwidth`, as the floor joints are drawn (Requirement 9, criterion 9; criterion 3). It writes the `outline` tone under the top shade with that coverage as alpha, and applies the floor's `rwFloorLight` terms (pools, contact shadows, sheen) and the fog, so the line is lit like the floor around it and keeps its Base_Lighting contrast wherever it lies.
      - **Floor names:** one `TextQuads` on the Bold atlas.
      - **Rack-top names:** a second Bold `TextQuads`, described in design choice 30.

      Each mesh has an empty `raycast` and `userData.rwBlockMark`. `pickRay` never reads the marks, so a click on a name or a line picks or walks to what lies beneath (criterion 9; Requirement 15, criterion 10).
    - **Draw order and depth.** The decoration floor is opaque and writes depth. The strips lie `BLOCK_MARK_LIFT` = 0.002 m above it, with depth writes off, polygon offset factor and units −1, and a `renderOrder` after the floor. The floor names lie 0.003 m above it with `polygonOffset` 2, after the strips. The Cold_Aisle and Hot_Aisle tints are pieces of the floor mesh itself and never lie under a mark. The Floor_Guide marks stand 12 mm above the floor (`FLOOR_MARK_HEIGHT` in `renderer/floor-guide-layer.ts`), so they stay on top where the guide crosses a block's outline. Racks, Cooling_Units, and everything else that stands on the floor hide the marks through the depth test.
    - **Size law on the floor.** `labelOpacityAt` measures the em height of a label that faces the camera, which a text on the floor does not. The new pure `projectedEmPixels(camera, viewportHeightPixels, centre, up, emMetres)` in `render-model/text-size.ts` projects the em segment from `centre − up × em / 2` to `centre + up × em / 2` and returns its length on screen. `labelOpacity` of that length gives the fade of Requirement 9, criterion 5, and the layer blends the name's colour over the floor as drawn (`fadedLabel`'s rule in `equipment-instances.ts`). It recomputes the colours when the camera has moved more than `SIZE_LAW_SLACK`, as the Equipment layer does. From the Hall_Entrance at the defaults, the cross name of the first block lies from D = 3.0 m to D = 3.3 m ahead, 28.1 to 25.9 degrees below the horizon, inside the 30 degrees of the view and about 39 to 33 pixels of em height (criterion 7; decisions item 56). At the greatest height of the Overhead_View, every point in the lower half of the view has a depth along the camera's axis of at most 34.64 m. Its em along the screen's vertical is at least 0.9353 × 300 × sin 60° / 34.64 ≈ 7.0 pixels, which is the worst heading, and larger for every other heading (criterion 8). Property 43 checks both from the real camera with `projectedEmPixels`.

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

All em heights below are taken with `projectedEmPixels` at the Reference_Resolution, at the default aisle width of 3.0 metres and the field of view of 60 degrees:
- *For all* zoned Data_Halls, from the pose of the Hall_Entrance, every glyph of the cross-aisle name of the block nearest the Hall_Entrance lies inside the camera's field of view, and the name's em height on screen is at least 7 pixels.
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
