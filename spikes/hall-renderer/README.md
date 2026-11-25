# Rackwalk hall-renderer spike

A throwaway rendering-feasibility test. It answers one question: can a browser draw the
full-scale Rackwalk data hall at an average of 30 FPS or more for 60 seconds of continuous
walking, on an Intel Iris Xe class laptop at 1920x1080?

It is **not product code**. No libraries, no build step, no network: raw WebGL 2 and plain
JavaScript, opened straight from `file://` in Chrome or Edge. Nothing in Rackwalk is built on it.

The page builds the scene, walks a fixed path, times every frame and reports.

## Status

The spike was run on 2026-11-25, and the answer was yes, within the limits that the results record
states. That record is `.kiro/specs/hall-view/rendering-spike.md`, and it is the one to cite. In
short: the whole 110 s loop averaged 48.9 FPS, its slowest 60 seconds about 43 FPS, and its slowest
single second still had 20 frames. The machine had an integrated GPU below the Intel Iris Xe class,
so the result is on the cautious side.

The folder is kept because the record lists measurements that are still owed (see "Runs still owed"
below). Delete it once they are done and the hall-view design is written. The record stands on its
own without this code.

The requirements have changed in two ways since the run, and the spike does not reflect either:

- The frame-rate bound is now an average of at least 30 FPS over each 60 consecutive seconds of the
  walk (hall-view Requirement 8, criterion 1). The spike's `verdict` still tests the average of the
  whole run. The slowest 60 seconds have to be worked out from `legs`.
- The scale target now also holds up to 20,000 generic units in about 500 more racks (the
  generic-resources spec). The scene generator in `rw-scene.js` does not create them.

## Run the benchmark on the target laptop

1. Plug the laptop in, set Windows power mode to "Best performance", close other tabs and apps.
2. Use Chrome or Edge with hardware acceleration on. If the laptop also has a discrete GPU, make
   sure the browser runs on the Intel one (Windows Settings > Display > Graphics).
3. Open `index.html` from this folder in the browser and add this query to the end of the address:

   ```
   ?auto=1&duration=110&scale=1&fixedres=1
   ```

   `duration=110` walks the whole loop, as the recorded run did. The default of 60 stops after
   90 m and leaves out two of the three slowest legs. `fixedres=1` renders at exactly 1920x1080 whatever the
   window size or display scaling is. Press F11 for full screen so the picture is not scaled down
   for display.
4. Keep the tab visible and do not touch anything for about 112 seconds. A result panel appears, the
   same result is in the tab title, and the full JSON is in the box (button "Select JSON", then copy).

If the tab gets hidden during a run (another tab or window in front, a locked screen), the benchmark
clock pauses and the walk continues where it stopped. The pause is listed in `pauses` and left out of
the statistics. More than 10 s of pauses in total makes the run invalid.

Without `auto=1` the page starts in free-walk mode; press **G** or the button to start the benchmark.

### Numbers to write down

Save the whole JSON for each run. The JSON names the GPU model, and the results record describes
the machine by class only, so keep the JSON files out of the repository. The fields that decide the
question:

| JSON field | Meaning |
| --- | --- |
| `gpu` | Must name the GPU that the run is meant for. If it says SwiftShader, Basic Render Driver or another software renderer, the run does not count. A GPU below the Intel Iris Xe class gives a cautious result, one above it an optimistic result. |
| `canvas.width`, `canvas.height` | Must be 1920 x 1080. |
| `averageFps` | Frames divided by elapsed seconds, over the whole run. The requirement asks for at least 30 over each 60 consecutive seconds, so also work out the slowest 60 seconds from `legs`. |
| `longestStretchBelow20FpsSec` | Longest time the rolling 1-second FPS stayed under 20. Under 10 s stays clear of the low-frame-rate trigger of hall-view Requirement 8, criterion 4. |
| `medianFrameMs`, `p95FrameMs`, `p99FrameMs`, `onePercentLowFps` | How smooth it was. |
| `verdict`, `pass`, `fullSpecConfiguration`, `warnings` | PASS/FAIL against the two rules as the spike knows them (a whole-run average of 30 FPS, and never 10 s under 20 FPS), whether the run used the full spec scene, and anything that weakens the result. |
| `timeToNavigableMs` | Navigation start until the first complete frame, with every buffer built. |
| `perFrame`, `counts`, `settings` | What was actually drawn, generated and switched on. |
| `legs` | The same statistics for each leg of the route, with a description of the leg. In the recorded run the slowest legs were 5, 9 and 8, which look along an aisle toward the cable tray over the centre aisle. Legs 8 and 9 run from 56 s to 73 s into the loop, so a 60 s run misses most of them; use `duration=110` for the whole loop. |
| `pausedSec`, `pauses` | How long, and where on the route, the tab was hidden. |

A run that sits at the display refresh rate (for example exactly 60 FPS) is capped by vsync and hides
the headroom. Repeat it with `&sync=1`: `cpuFrameMs` then includes the GPU work for each frame and
`estimatedUncappedFps` is derived from it.

### Runs worth doing

Add these to the URL above, one at a time. `rerunQuery` in each result repeats that exact run.

| Add | Why |
| --- | --- |
| (nothing) | Baseline: ribbons, labels, 10 m, culling on, 4x MSAA. |
| `&aa=0` | Without MSAA. Thin cables alias, but fill cost drops. |
| `&cull=0` | Worst case: nothing is culled, in case the spec is read as forbidding culling. |
| `&cables=lines` | Cables as 1-pixel lines instead of ribbons. |
| `&reduced=1` | Fallback preset: line cables, components to 5 m, no labels. |
| `&dist=20`, `&dist=40` | How far the component distance can be pushed. |
| `&sync=1` | Real cost per frame when a run is vsync-capped. |

### Runs still owed

`rendering-spike.md` lists what has not been measured. With the spike as it is:

| Owed | How |
| --- | --- |
| The same walk on the reference hardware (Intel Iris Xe class) | The query above, on such a laptop. |
| The same walk without skipping anything outside the camera's view | Add `&cull=0`. |
| Cables as simple lines, and no anti-aliasing | Add `&cables=lines`, then `&aa=0` instead. |
| Edge, Firefox and Safari | The query above in each browser. Only Chrome was used, and the spike has not been tried in the others. |

Two owed measurements need work on the spike first: a walk with the generic racks, which the scene
generator does not create, and an update of 1,000 changed items during the walk, because the scene
is static after load.

## Controls

Walk with W A S D or the arrow keys at 1.5 m/s (Shift is four times faster), Q and E turn, drag the
mouse to look. The camera stays at 1.7 m eye height and cannot leave the aisles. Settings are frozen
while a benchmark runs; Esc aborts it.

| Control | Key | Query parameter | Meaning |
| --- | --- | --- | --- |
| Run benchmark | G | `auto=1`, `duration=60` | Walk the fixed path and report. |
| Cables | C | `cables=off` | Draw the 22,400 cables. Always all of them, at any distance. |
| Cable ribbons | V | `cables=lines` or `cables=ribbons` | Camera-facing ribbons 6 mm wide (never under 1.5 px), or 1-pixel lines. |
| Components | P | `components=0` | Port and virtual-interface markers on rear faces within the component distance. |
| Component labels | L | `labels=0` | The two-field text label next to every drawn component. |
| LED blink | B | `blink=0` | Critical LEDs and beacons blink once per second. |
| Cull off-screen | U | `cull=0` | On: racks outside the view are skipped, and components on rear faces turned away from the camera. Off: everything is submitted. |
| Reduced detail preset | R | `reduced=1` | Sets line cables, 5 m, labels off. Explicit parameters override it. |
| Component distance | [ and ] | `dist=10` | 5 to 40 m. |
| Render at exactly 1920x1080 | F | `fixedres=1` | Fixed canvas size, scaled to fit the window. Off: window size times `devicePixelRatio`. |
| GPU sync timing | Y | `sync=1` | One `readPixels` per frame so JavaScript time includes GPU time. Lowers the frame rate. |
| MSAA | M | `aa=0` | 4x multisampling. Changing it reloads the page. |
| Hide overlays | H | `hud=0` | Hides the readout and the panel. |
| | | `scale=1` | Multiplies host, VM and switch counts (0.01 to 4). `scale=0.1` for a quick look. |
| | | `seed=1337` | Seed of the scene generator. |
| | | `gpu=low` or `gpu=high` | WebGL `powerPreference` hint, for laptops with two GPUs. |

The readout shows current FPS, 1-second average, last frame time, JavaScript time, draw calls,
instances and vertices submitted, components and labels drawn, canvas size, device pixel ratio, MSAA
state, the GPU string and time to navigable. It refreshes four times a second.

## What is drawn at scale 1

613 racks in 33 rows (two columns of 16 rows plus the spine row), 22,000 servers, 416 switches,
44,832 status LEDs, 40,000 VM marker stripes, 22,400 cables (156,800 segments, 313,600 line
vertices), cable trays over every row and one cross tray down the centre aisle. 124,800 components
(44,800 ports and 80,000 virtual interfaces) exist; only those within the component distance are built
and drawn.

The benchmark walk is a fixed function of time: along a front aisle, round the row end, back along
the rear aisle 0.6 m from the ports, across four rows, through a rear aisle past the leaf-switch
racks in both columns, across more rows and back to the centre aisle. The heading follows the path
with a slow side-to-side sweep. 60 s covers about 90 m of the 163 m loop, and the whole loop takes
109 s.

## Simplifications that affect what is measured

- Labels are drawn per glyph (one instanced quad per character from a 512x512 atlas), not one quad
  per label. Text is plain alpha-blended bitmap text with mipmaps, not signed-distance-field text.
- The component distance is applied per rack, not per component: a rack is drawn in full if any part
  of its rear face is within the distance. Slightly more is drawn than the spec asks for.
- With culling on, racks are culled as whole racks in runs along each row, and components on a rear
  face turned away from the camera are skipped. Cables are never culled.
- Shading is flat colour with distance fog. No textures on racks, no shadows, no post-processing.
- Cable geometry is static and stored lowest tray level first, so the depth test rejects most of a
  bundle seen from below before shading. A product with cables that change would lose some of that.
- All data is static after load. Nothing updates health, labels or cables while walking, apart from
  building and uploading component data for racks coming into range.
- LEDs and VM markers are enlarged to at least 2 px so they never disappear with distance. Far racks
  therefore show a solid column of LED pixels.
- Spine and leaf switch port labels are tiny (2 to 4 mm text) because 400 and 56 ports share one
  switch face. They are drawn but only readable very close.
- A 30-frame warm-up at the start pose is not recorded, so one-off shader compilation is excluded
  from the frame statistics. It is included in `timeToNavigableMs`.
- No picking, selection, hover, minimap or UI beyond the overlay.
- At small `scale` values the walk path has U-turns, and there are never fewer than 8 leaf switches
  per zone or 2 spines, so counts do not shrink exactly in proportion. Use `scale=1` for results.

## Files

`index.html` (page, overlay, error box), `rw-scene.js` (seeded scene generator, cable routing),
`rw-gl.js` (shaders, glyph atlas), `rw-render.js` (buffers, component streaming, culling, drawing),
`rw-bench.js` (walk path, statistics), `rw-main.js` (settings, controls, frame loop, report).

Any JavaScript error, shader compile or link failure, or WebGL error is written into the red box at
the bottom of the page (element `#error`).
