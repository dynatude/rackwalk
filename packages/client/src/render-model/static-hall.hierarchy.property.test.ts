// Feature: hall-polish, Property 12: Visual hierarchy and rear-fitting contrasts.
// For all Data_Hall palettes, with each box face under its `BASE_FACE_SHADES` shade and the light
// sources emissive, every part of the Cable_Trays and every Rack_Beacon mast has a relative
// luminance no higher than the front of the darkest-tinted Rack_Frame, the Cable_Trays keep an
// On_Screen_Contrast of at least 1.15 against the ceiling, each Status_LED keeps at least 3:1
// against the face around it in every Health_State and every Color_By_Mode, no Decoration other
// than the Light_Fixtures is brighter than the lightest Equipment face, and the power strips and
// cable managers keep at most 1.3 against the rear frame and carry no Health_State colour.
//
// **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.6**
//
// The palette is `HALL_PALETTE` of `test/support/arb/hall-palette.ts`: the frame tints of the
// registered Rack_Looks, the face colours of the registered Color_By_Modes (`stepPalette`), the
// Availability_Zone tints, `HALL_COLOURS`, and the Health_State colours. Each entry is checked in
// its role:
// - a frame tint (`rackLook.*`, `hall.rackFrame`): every face of the trays and masts is no lighter
//   than its front, and the rear fittings keep at most 1.3 against its rear face (Req 7.1, 7.6);
// - an Equipment face colour (`stepPalette.*`, `availabilityZoneTint.*`, `hall.unitFace*`): the
//   Status_LED sits in the bezel window, so the face around the LED is the bezel whatever colour
//   the plate takes, and every Health_State keeps 3:1 against it (Req 7.3);
// - a Health_State colour: emissive, at least 3:1 against the bezel on a front or rear face;
// - a Decoration colour (every other `hall.*` entry and the floor and aisle colours of
//   `STATIC_HALL_COLOURS`, but not the Light_Fixtures): on every face it is drawn on, no lighter
//   than the lightest Equipment face (Req 7.4). The ceiling is seen from below only, so it is
//   measured on the bottom face; every other Decoration on every box face.
// A Cable_Tray hangs above the camera, so the ceiling stands behind its sides, ends, and bottom;
// its top is never seen against the ceiling. Equipment faces lie along z (front and rear) under
// shade 1.0. The colours of the drawn instances come from `trayBoxes`, `STATIC_HALL_COLOURS.mast`,
// and `rearFittingBoxes` over `placeHall` geometry of generated Layouts, so the checked colours are
// the drawn ones.
import { type HealthState, SEVERITY_ORDER } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbDataHallLayout, arbGeometryOptions } from "../../test/support/arb/geometry.js";
import {
  arbFrameTint,
  arbHallPalette,
  FRAME_TINTS,
  type FrameTint,
  HALL_PALETTE,
  type HallPaletteEntry,
  REGISTERED_STEP_PALETTES,
} from "../../test/support/arb/hall-palette.js";
import { relativeLuminance } from "../a11y/contrast.js";
import { placeHall } from "../geometry/place-hall.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../overlays/palette.js";
import { STATUS_LED_BEZEL_COLOUR } from "./equipment-instances.js";
import {
  CUBE_FACES,
  type CubeFace,
  onScreenColour,
  onScreenContrast,
  type ShadedFace,
} from "./shading.js";
import { rearFittingBoxes, STATIC_HALL_COLOURS, trayBoxes } from "./static-hall.js";

const NUM_RUNS = 300;
const GEOMETRY_RUNS = 100;
const TEST_TIMEOUT_MS = 120_000;

const FRONT: CubeFace = "pz";
const REAR: CubeFace = "nz";
const BOTTOM: CubeFace = "ny";
/** The faces of a Cable_Tray that a camera below it sees against the ceiling. */
const TRAY_FACES_AGAINST_CEILING: readonly CubeFace[] = ["px", "nx", "ny", "pz", "nz"];

const HEALTH_STATES: readonly HealthState[] = SEVERITY_ORDER;

function luminance(colour: string, face: ShadedFace): number {
  return relativeLuminance(onScreenColour(colour, face));
}

function contrast(a: string, aFace: ShadedFace, b: string, bFace: ShadedFace): number {
  return onScreenContrast({ colour: a, face: aFace }, { colour: b, face: bFace });
}

// ---- Roles of the palette entries ----------------------------------------------------------------

const FRAME_NAMES: ReadonlySet<string> = new Set(["hall.rackFrame"]);
const EQUIPMENT_FACE_NAMES: ReadonlySet<string> = new Set([
  "hall.unitFace",
  "hall.unitFaceAlternate",
  "hall.unitFacePlain",
  "hall.unitFacePlainAlternate",
]);
/** `hall.*` entries that are no Decoration: the trays, the bezel, the fog, and the light source. */
const NOT_DECORATION_NAMES: ReadonlySet<string> = new Set([
  "hall.cableTray",
  "hall.statusLedBezel",
  "hall.fog",
  "hall.lightFixture",
]);

type Role = "frame" | "equipmentFace" | "health" | "decoration" | "other";

function roleOf(entry: HallPaletteEntry): Role {
  const { name } = entry;
  if (name.startsWith("rackLook.") || FRAME_NAMES.has(name)) return "frame";
  if (
    name.startsWith("stepPalette.") ||
    name.startsWith("availabilityZoneTint.") ||
    EQUIPMENT_FACE_NAMES.has(name)
  ) {
    return "equipmentFace";
  }
  if (name.startsWith("health.")) return "health";
  if (name.startsWith("hall.") && !NOT_DECORATION_NAMES.has(name)) return "decoration";
  return "other";
}

/** The faces on which a Decoration colour is drawn: the ceiling from below, the rest as boxes. */
function decorationFaces(name: string): readonly CubeFace[] {
  return name === "hall.ceiling" ? [BOTTOM] : CUBE_FACES;
}

/** Every Decoration colour, the palette's and the static floor and aisle. */
const DECORATIONS: readonly { name: string; colour: string }[] = [
  ...HALL_PALETTE.filter((e) => roleOf(e) === "decoration"),
  { name: "static.floor", colour: STATIC_HALL_COLOURS.floor },
  { name: "static.aisle", colour: STATIC_HALL_COLOURS.aisle },
];

/** The lightest Equipment face that the Hall_View draws, a front or rear face under shade 1.0. */
const LIGHTEST_EQUIPMENT_FACE: number = Math.max(
  ...HALL_PALETTE.filter((e) => roleOf(e) === "equipmentFace").map((e) =>
    luminance(e.colour, FRONT),
  ),
);

/** The front of the darkest-tinted Rack_Frame among every frame tint. */
const DARKEST_FRAME_FRONT: number = Math.min(
  ...FRAME_TINTS.map((t) => luminance(t.colour, FRONT)),
  luminance(HALL_COLOURS.rackFrame, FRONT),
);

const TRAY_AND_MAST: readonly { name: string; colour: string }[] = [
  { name: "tray", colour: STATIC_HALL_COLOURS.tray },
  { name: "mast", colour: STATIC_HALL_COLOURS.mast },
];
const REAR_FITTINGS: readonly { name: string; colour: string }[] = [
  { name: "powerStrip", colour: STATIC_HALL_COLOURS.powerStrip },
  { name: "cableManager", colour: STATIC_HALL_COLOURS.cableManager },
];
const HEALTH_COLOUR_SET: ReadonlySet<string> = new Set(
  Object.values(HEALTH_COLOURS).map((c) => c.toLowerCase()),
);

// ---- The checks ----------------------------------------------------------------------------------

/** The claims for one palette entry, together with one frame tint and one Health_State. */
function checkEntry(entry: HallPaletteEntry, tint: FrameTint, health: HealthState): void {
  const at = `${entry.name} / ${tint.name} / ${health}`;
  const role = roleOf(entry);
  const frames = role === "frame" ? [tint.colour, entry.colour] : [tint.colour];

  // Req 7.1: every face of the trays and masts no lighter than the darkest frame front, and so no
  // lighter than the front of this frame.
  for (const part of TRAY_AND_MAST) {
    for (const face of CUBE_FACES) {
      const l = luminance(part.colour, face);
      expect(l, `${at} ${part.name} ${face} / darkest frame`).toBeLessThanOrEqual(
        DARKEST_FRAME_FRONT,
      );
      for (const frame of frames) {
        expect(l, `${at} ${part.name} ${face} / ${frame}`).toBeLessThanOrEqual(
          luminance(frame, FRONT),
        );
      }
    }
  }

  // Req 7.2: the tray against the ceiling behind it.
  for (const face of TRAY_FACES_AGAINST_CEILING) {
    expect(
      contrast(STATIC_HALL_COLOURS.tray, face, HALL_COLOURS.ceiling, BOTTOM),
      `${at} tray ${face} / ceiling`,
    ).toBeGreaterThanOrEqual(1.15);
  }

  // Req 7.3: the Status_LED, emissive, against the bezel window around it on a front or rear face,
  // whatever the plate colour (this entry where it is an Equipment face colour).
  const leds =
    role === "health" ? [entry.colour, HEALTH_COLOURS[health]] : [HEALTH_COLOURS[health]];
  for (const led of leds) {
    for (const face of [FRONT, REAR]) {
      expect(
        contrast(led, "emissive", STATUS_LED_BEZEL_COLOUR, face),
        `${at} LED ${led} / bezel ${face}`,
      ).toBeGreaterThanOrEqual(3);
    }
  }

  // Req 7.4: no Decoration lighter than the lightest Equipment face.
  if (role === "decoration") {
    for (const face of decorationFaces(entry.name)) {
      expect(luminance(entry.colour, face), `${at} decoration ${face}`).toBeLessThanOrEqual(
        LIGHTEST_EQUIPMENT_FACE,
      );
    }
  }

  // Req 7.6: the rear fittings against the rear face of each frame, in no Health_State colour.
  for (const fitting of REAR_FITTINGS) {
    expect(HEALTH_COLOUR_SET.has(fitting.colour.toLowerCase()), `${at} ${fitting.name}`).toBe(
      false,
    );
    for (const frame of frames) {
      expect(
        contrast(fitting.colour, REAR, frame, REAR),
        `${at} ${fitting.name} / ${frame} rear`,
      ).toBeLessThanOrEqual(1.3);
    }
  }
}

// ---- Properties ----------------------------------------------------------------------------------

describe("Feature: hall-polish, Property 12: Visual hierarchy and rear-fitting contrasts", () => {
  it("covers every frame tint, Equipment face colour, Color_By palette, and Health_State colour", () => {
    expect(FRAME_TINTS.length).toBeGreaterThan(1);
    expect(REGISTERED_STEP_PALETTES.length).toBeGreaterThan(0);
    const roles = HALL_PALETTE.map(roleOf);
    expect(roles.filter((r) => r === "health")).toHaveLength(HEALTH_STATES.length);
    expect(roles.filter((r) => r === "decoration").length).toBeGreaterThan(0);
    for (const palette of REGISTERED_STEP_PALETTES) {
      for (let step = 0; step < palette.colours.length; step++) {
        const name = `stepPalette.${palette.mode}.${step}`;
        const entry = HALL_PALETTE.find((e) => e.name === name);
        expect(entry && roleOf(entry), name).toBe("equipmentFace");
      }
    }
    // The Light_Fixture is the one Decoration that is brighter: emissive, and left out above.
    expect(luminance(HALL_COLOURS.lightFixture, "emissive")).toBeGreaterThan(
      LIGHTEST_EQUIPMENT_FACE,
    );
  });

  it("holds for random palette entries, frame tints, and Health_States", () => {
    fc.assert(
      fc.property(
        arbHallPalette(),
        arbFrameTint(),
        fc.constantFrom(...HEALTH_STATES),
        (entry, tint, health) => checkEntry(entry, tint, health),
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("holds for every palette entry with every frame tint and Health_State", () => {
    for (const entry of HALL_PALETTE)
      for (const tint of FRAME_TINTS)
        for (const health of HEALTH_STATES) checkEntry(entry, tint, health);
    for (const decoration of DECORATIONS) {
      for (const face of decorationFaces(decoration.name)) {
        expect(
          luminance(decoration.colour, face),
          `${decoration.name} ${face}`,
        ).toBeLessThanOrEqual(LIGHTEST_EQUIPMENT_FACE);
      }
    }
  });

  it(
    "draws the trays, masts, and rear fittings of generated halls in those colours",
    () => {
      fc.assert(
        fc.property(arbDataHallLayout(), arbGeometryOptions(), (hall, options) => {
          const geometry = placeHall(hall, options);
          for (const tray of geometry.cableTrays) {
            for (const box of trayBoxes(tray)) expect(box.color).toBe(STATIC_HALL_COLOURS.tray);
          }
          for (const rack of geometry.racks.values()) {
            const boxes = rearFittingBoxes(rack);
            expect(boxes.map((b) => b.color)).toEqual([
              STATIC_HALL_COLOURS.powerStrip,
              STATIC_HALL_COLOURS.powerStrip,
              STATIC_HALL_COLOURS.cableManager,
              STATIC_HALL_COLOURS.cableManager,
            ]);
            for (const box of boxes) {
              expect(HEALTH_COLOUR_SET.has(box.color.toLowerCase())).toBe(false);
            }
          }
        }),
        { numRuns: GEOMETRY_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );
});
