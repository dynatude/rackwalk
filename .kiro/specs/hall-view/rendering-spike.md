# Rendering Spike Results

This file records the results of a rendering spike that was run on 2026-11-25 to learn whether the frame-rate bounds of hall-view Requirement 8 can be met at the scale target of that date, before the generic scale was added. The spike was throwaway code in `spikes/hall-renderer/`, kept only until the hall-view design is written. This record stands on its own once that code is deleted. The hall-view `decisions.md`, items 34 to 36, states what changed in the requirements because of these results.

This record names no hardware model. The machine is described by class only.

## Question

hall-view Requirement 8, criterion 1 asks for an average of at least 30 frames per second at the scale target, with every View_Layer on. hall-view Requirement 10 asks that every Link is drawn at any distance from the camera and that every Component within the Component_Draw_Distance is drawn with the label and value of its fields marked for display. Before the spike, nobody knew whether a browser can do both on integrated graphics.

## What Was Measured

**Scene.** One Data_Hall at the scale target of that date, without generic units, generated in the browser with a fixed seed. It matches the scale configuration of network-topology Requirement 11, criterion 21.

| Item | Count |
|---|---|
| Availability_Zones | 4 |
| Rows | 33, in two columns of 16 with one centre aisle between them, plus one Row without an Availability_Zone |
| Racks | 613: 100 Host_Racks, 500 VM_Racks, 13 Network_Racks |
| Servers | 22,000: 2,000 Host_Servers, 20,000 VM_Servers |
| Switches | 416: 400 in the Rows of the Availability_Zones, 16 in one Rack of the Row without an Availability_Zone |
| Components | 124,800: 44,800 Network_Ports and 80,000 Virtual_Interfaces, all on rear faces |
| Links | 22,400 Network_Cables, routed through the Cable_Trays above the Rows and one Cable_Tray between the two columns |
| Floor | 30.4 by 53.2 meters |

**What was drawn.** Every Rack with labels and a Rack_Beacon; every Server and Switch with a Status_LED on the front and on the rear; the VM_Marker on every VM_Server; every Link, at any distance, as a ribbon 6 millimeters wide and never thinner than 1.5 pixels; every Component within 10 meters with a health icon and a text label of two fields. Critical lights blinked once per second.

**Settings.** 1920×1080 pixels, 4× multisample anti-aliasing, a vertical field of view of 60 degrees. Racks outside the camera's view were skipped, and so were Components on rear faces that face away from the camera. Links were never skipped. The Component_Draw_Distance was applied to whole Racks, so slightly more Components were drawn than the requirements ask for.

**Machine.** An integrated GPU of an older generation than the Reference_Hardware class, which benchmarks generally place well below that class. A 60 Hz display, which caps the frame rate at 60. The Chrome browser with hardware acceleration.

**Walk.** A fixed loop of 163 meters, walked at 1.5 meters per second in 109 seconds, with the camera facing along the path and sweeping slowly from side to side. The first 30 frames were a warm-up and were not counted.

## Results

### Runs

| Run | Part of the loop | Average | Median frame | 95th percentile frame | 99th percentile frame | Slowest second | Longest time below 20 frames per second |
|---|---|---|---|---|---|---|---|
| 1 | first 60 seconds (90 meters) | 48.1 frames per second | 16.8 ms | 33.7 ms | 50.2 ms | 20 frames | 0 seconds |
| 2 | whole loop | not counted | | | | | |
| 3 | whole loop, 110 seconds | 48.9 frames per second | 16.7 ms | 33.7 ms | 50.1 ms | 20 frames | 0 seconds |

Run 2 is not counted. The browser tab was hidden for 8 seconds during the run, and the spike at that time let its clock run on, so part of the loop was never drawn. The spike was then changed to pause its clock while the tab is hidden, and run 3 had no pause.

Further figures of run 3:

- 5,382 frames in 110.0 seconds.
- The slowest 60 consecutive seconds averaged about 43 frames per second. This figure is calculated from the stretch figures below and was not measured directly.
- The slowest 1 percent of frames averaged 59 ms, which is 17 frames per second. The longest single frame took 200 ms, in the first stretch.
- The script work for one frame took 0.35 ms on average and 0.7 ms at the 95th percentile. The rest of each frame was GPU work.
- The first complete frame appeared 0.46 seconds after the page began to load (0.44 seconds in run 1). The scene was generated in the browser, so this time holds no download and no decoding of hall data.

### Stretches of the Walk (Run 3)

| Stretch | Where | Seconds into the loop | Length | Average frames per second | 95th percentile frame | Slowest second |
|---|---|---|---|---|---|---|
| 1 | Front aisle of a Row, from the outer wall to the centre aisle | 0 to 9.5 | 14.2 m | 48.6 | 36.8 ms | 22 frames |
| 2 | Centre aisle, a short step under the Cable_Tray between the columns | 9.5 to 11.3 | 2.7 m | 50.1 | 34.2 ms | 24 frames |
| 3 | Rear aisle, 0.6 meters from the rear faces, from the centre aisle to the outer wall | 11.3 to 20.7 | 14.2 m | 60.0 | 17.1 ms | 60 frames |
| 4 | Outer aisle, across the Rows | 20.7 to 28.9 | 12.3 m | 56.4 | 33.0 ms | 42 frames |
| 5 | Rear aisle, from the outer wall to the centre aisle | 28.9 to 38.4 | 14.2 m | 27.6 | 50.4 ms | 20 frames |
| 6 | The same rear aisle, from the centre aisle to the far wall | 38.4 to 47.9 | 14.2 m | 45.5 | 33.5 ms | 26 frames |
| 7 | Outer aisle on the far side, across the Rows | 47.9 to 55.9 | 12.0 m | 57.8 | 17.8 ms | 43 frames |
| 8 | Rear aisle, from the far wall to the centre aisle | 55.9 to 65.3 | 14.2 m | 34.1 | 49.8 ms | 23 frames |
| 9 | Centre aisle under the Cable_Tray between the columns, ending 1 meter in front of the Rack with the most Components (6,400) | 65.3 to 73.2 | 11.8 m | 30.9 | 50.1 ms | 23 frames |
| 10 | Aisle of the last Row, from the centre aisle to the outer wall | 73.2 to 82.7 | 14.2 m | 52.2 | 33.3 ms | 39 frames |
| 11 | Outer aisle, across the Rows, back to the start | 82.7 to 108.5 | 38.8 m | 58.6 | 17.4 ms | 49 frames |

### Work per Frame (Run 3)

| Per frame | Average | Maximum |
|---|---|---|
| Draw calls | 34 | 65 |
| Vertices | 1.22 million | 1.96 million |
| Components drawn, each with a label | 3,435 | 11,040 |
| Label characters | 37,860 | 94,461 |
| Racks in the camera's view | 165 | 452 |

During the walk the spike loaded the Component data of Racks as they came within range: 820 loads, 33.6 megabytes in total.

## Findings

1. **The frame-rate bound can be met.** The whole loop averaged 48.9 frames per second and its slowest 60 seconds about 43, against the 30 that hall-view Requirement 8, criterion 1 asks for. The machine was below the Reference_Hardware class.
2. **The low-frame-rate trigger was not reached.** The frame rate never stayed below 20 frames per second, even for one second, against the 10 consecutive seconds of hall-view Requirement 8, criterion 4. The slowest second had exactly 20 frames, in stretch 5.
3. **The frame rate depends on where the camera is.** The stretches ranged from 27.6 to 60 frames per second. A bound that names no walk can pass or fail on the choice of walk. This is why hall-view Requirement 8, criterion 1 now measures over the Benchmark_Walk.
4. **Components and labels cost little.** Stretch 3 runs closest to the Components and carried the highest number of labels, and it held 60 frames per second throughout.
5. **Long views toward the centre aisle cost the most.** The three slowest stretches (5, 9, and 8) look along an aisle toward the Cable_Tray between the columns, where up to about 11,000 Links run side by side. The Links are the likely cost. This is an inference from which stretches were slow. No run isolated it.
6. **On this machine the slowest aisle has no margin.** Stretch 5 averaged under 30 frames per second, and its slowest second sat at the threshold of 20. The Reference_Hardware should do better, but that was not measured.
7. **Loading is not limited by drawing.** The first complete frame took under half a second without a download. The 15 seconds of hall-view Requirement 8, criterion 2 are therefore available for transferring and decoding the hall data.
8. **Labels are unreadable at most of the distance at which they are drawn.** At 1920×1080 with the field of view of the spike, label text 9 millimeters high is about 8 pixels high at 1 meter and under 1 pixel at 10 meters. hall-view Requirement 10, criterion 4 still asks for a label on every drawn Component. The cost is small (finding 4), so this is a question of readability for design, not of frame rate.
9. **The result relies on skipping what the camera cannot show.** Every run skipped the Racks outside the camera's view and the Components that face away. This is why the hall-view Introduction now defines drawing by what the camera's view can show, and why hall-view Requirement 10, criteria 20 and 21 compare what appears in a frame.

## Limits

- The machine was not the Reference_Hardware, and only one machine and one browser were used.
- The scene was static. Nothing changed health, Power_States, or Links during the walk, so hall-view Requirement 8, criterion 3 was not exercised.
- The spike had no selection, no Association_Highlights, no Front_Panels or Rear_Panels in Interactive_Mode, no Overlay_Panels, and no Overview_Map. A finished Rackwalk_Client does more work in each frame.
- Shading was flat color with fog, without textures or shadows.
- Link geometry was static and sorted so that the depth test rejects most of a bundle seen from below. Links that change during a session lose part of that benefit.
- The spike shows that the bounds can be met with this way of drawing. It does not show that a finished Rackwalk_Client meets them.

## Not Yet Measured

- The same walk on the Reference_Hardware.
- The same walk without skipping anything outside the camera's view.
- The same walk with Links drawn as simple lines, or without anti-aliasing. Either would confirm or refute finding 5 and would show what the Reduced_Detail_Mode gains.
- Edge, Firefox, and Safari, which Assumption 5 of the product context also names.
- A State_Sync update of 1,000 changed Hall_Items (hall-view Requirement 8, criterion 3).
- The same walk with the Generic_Racks of the generic-resources spec. The scale target rose by up to 20,000 Generic_Equipment items, about 500 more Racks, after this spike, and the spike drew none of them.
