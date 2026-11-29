// Feature: hall-view, Property 22: VM_Marker is drawn exactly when the Status_LED is.
// For all VM_Servers and camera distances, the VM_Marker on a face of the VM_Server is drawn in a
// frame exactly when the Status_LED on that face is drawn in that frame.
//
// **Validates: Requirements 1.6, 4.18**
//
// Each case draws a Layout and state over generated declarations (the Compute_Extension's first,
// so VM_Racks of VM_Servers are common), geometry options, and a camera. In about three cases of
// four the camera looks at the front or the rear face of a VM_Server from 0.3 m to 200 m along
// the face's normal, at the face's height or at eye height, with a heading turned up to 45 degrees
// off the face, so the face is near, far, beyond the Component_Draw_Distance, at the edge of the
// view, and out of it; the rest come from `arbCamera`. The VM_Servers are read from the Layout's
// placements, not from the geometry that `faceIndicators` reads.
//
// The check: `faceIndicators` lists both faces of each Equipment item of `drawnEquipment` and only
// those, so a VM_Server that is not drawn has neither its Status_LEDs nor its VM_Markers drawn; and
// on each listed face of a VM_Server, `vmMarker` equals `statusLed`. Counters check that the cases
// draw a VM_Server's Status_LED often, beyond 10 m (the default Component_Draw_Distance) and on the
// rear face too (Requirement 4, criterion 18), and also leave a drawn VM_Server's face undrawn.
import {
  COMPUTE_KINDS,
  type EntityKey,
  type LayoutAndState,
  type PanelFace,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import { arbCamera, arbGeometryOptions, arbLens } from "../../test/support/arb/geometry.js";
import { arbLayoutAndState } from "../../test/support/arb/hall-state.js";
import {
  EYE_HEIGHT,
  type GeometryOptions,
  type HallGeometry,
  placeHall,
} from "../geometry/place-hall.js";
import { add3, distance3, headingOf, scale3, vec3 } from "../geometry/vec.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { type Camera, drawnEquipment, faceIndicators } from "./draw-set.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;

interface Case {
  response: LayoutAndState;
  options: Partial<GeometryOptions>;
  /** Whether the camera looks at a VM_Server face, where the Data_Hall holds a VM_Server. */
  facing: boolean;
  /** Draws the camera once the geometry is placed. */
  cameraGen: fc.GeneratorValue;
}

const arbCase: fc.Arbitrary<Case> = arbPublicDeclarations().chain((set) =>
  fc.record({
    // The geometry and the camera are built inside the property from the response it receives.
    response: fc
      .boolean()
      .chain((dangling) => arbLayoutAndState(set, { dangling, maxPerKind: 6, maxSlotCount: 12 })),
    options: arbGeometryOptions(),
    facing: fc.oneof(
      { weight: 3, arbitrary: fc.constant(true) },
      { weight: 1, arbitrary: fc.constant(false) },
    ),
    cameraGen: fc.gen(),
  }),
);

/** Camera distances from a face, in metres: near, middle, and far. */
const arbDistance: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: 300, max: 3_000 }).map((mm) => mm / 1000),
  fc.integer({ min: 3_000, max: 30_000 }).map((mm) => mm / 1000),
  fc.integer({ min: 30_000, max: 200_000 }).map((mm) => mm / 1000),
);

/** A camera in front of a face of one of the VM_Servers, looking at it, possibly turned aside. */
function arbFacingCamera(geometry: HallGeometry, vms: readonly EntityKey[]): fc.Arbitrary<Camera> {
  return fc
    .record({
      key: fc.constantFrom(...vms),
      face: fc.constantFrom<PanelFace>("front", "rear"),
      distance: arbDistance,
      atEyeHeight: fc.boolean(),
      turn: fc.oneof(
        fc.constant(0),
        fc.double({ min: -Math.PI / 4, max: Math.PI / 4, noNaN: true }),
      ),
      lens: arbLens(),
    })
    .map(({ key, face, distance, atEyeHeight, turn, lens }) => {
      const equipment = geometry.equipment.get(key);
      if (equipment === undefined) throw new Error(`no geometry for ${key}`);
      const rect = face === "front" ? equipment.frontFace : equipment.rearFace;
      const at = add3(rect.center, scale3(rect.normal, distance));
      return {
        ...lens,
        pose: {
          position: vec3(at.x, atEyeHeight ? EYE_HEIGHT : at.y, at.z),
          heading: headingOf(scale3(rect.normal, -1)) + turn,
          pitch: 0,
        },
      };
    });
}

describe("Feature: hall-view, Property 22: VM_Marker is drawn exactly when the Status_LED is", () => {
  it(
    "draws the VM_Marker on a VM_Server face exactly when that face's Status_LED is drawn",
    () => {
      let ledDrawn = 0;
      let ledDrawnBeyond10m = 0;
      let rearLedDrawn = 0;
      let faceNotDrawn = 0;

      fc.assert(
        fc.property(arbCase, ({ response, options, facing, cameraGen }) => {
          const state = fromLayoutAndState(response);
          const geometry = placeHall(response.dataHall, options);
          const vmKeys = response.dataHall.rows.flatMap((row) =>
            row.racks.flatMap((rack) =>
              rack.placements
                .filter((p) => p.equipmentKind === COMPUTE_KINDS.vmServer)
                .map((p) => p.entityKey),
            ),
          );
          const vms = new Set(vmKeys);
          const camera: Camera =
            facing && vmKeys.length > 0
              ? cameraGen(arbFacingCamera, geometry, vmKeys)
              : cameraGen(arbCamera, geometry);

          const indicators = faceIndicators(state, geometry, camera);
          const drawn = drawnEquipment(state, geometry, camera);

          // Only drawn Equipment has drawn faces, both of them, so an undrawn VM_Server shows
          // neither its Status_LEDs nor its VM_Markers.
          expect(indicators.map((f) => `${f.entityKey}/${f.face}`)).toEqual(
            drawn.flatMap((k) => [`${k}/front`, `${k}/rear`]),
          );

          const mismatches = indicators.filter(
            (f) => vms.has(f.entityKey) && f.vmMarker !== f.statusLed,
          );
          expect(mismatches.map((f) => ({ ...f, camera }))).toEqual([]);

          // Counters.
          for (const f of indicators) {
            if (!vms.has(f.entityKey)) continue;
            if (!f.statusLed) {
              faceNotDrawn += 1;
              continue;
            }
            ledDrawn += 1;
            if (f.face === "rear") rearLedDrawn += 1;
            const equipment = geometry.equipment.get(f.entityKey);
            const rect = f.face === "front" ? equipment?.frontFace : equipment?.rearFace;
            if (rect !== undefined && distance3(camera.pose.position, rect.center) > 10) {
              ledDrawnBeyond10m += 1;
            }
          }
        }),
        { numRuns: NUM_RUNS },
      );

      expect(ledDrawn).toBeGreaterThan(NUM_RUNS / 2);
      expect(ledDrawnBeyond10m).toBeGreaterThan(0);
      expect(rearLedDrawn).toBeGreaterThan(0);
      expect(faceNotDrawn).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
