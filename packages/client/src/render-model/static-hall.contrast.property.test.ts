// Feature: hall-polish, Property 3: Rack_Frame, unit, and Blanking_Panel contrasts.
// For all Rack_Looks that the Rackwalk_Client provides and the plain frame, the On_Screen_Contrast
// of the Rack_Frame front against its side is at least 1.35, of its top against its front at
// least 1.29, of each provided Equipment appearance's face and the plain unit's face against the
// frame front at least 1.35, of the two alternating unit shades between 1.05 and 1.2, and of a
// Blanking_Panel against the frame front between 1.1 and 1.3 with the Blanking_Panel darker; and
// each Rack holds a Blanking_Panel, on the Rack's own front and rear faces, in exactly its empty
// Rack_Slots.
//
// **Validates: Requirements 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**
//
// The frame tints are `FRAME_TINTS` (the registered Rack_Looks and the plain one). The unit faces
// are the plate colours that `faceContentOf` gives for one Equipment_Kind per Equipment appearance
// of the real client parts and for a kind without an appearance (the plain unit). The faces are
// shaded by `BASE_FACE_SHADES`: a Rack front or rear is a face along z, its sides along x, its top
// +y. The Blanking_Panel placement is checked on `rackBoxes` over `placeHall` geometry of
// generated Layouts, against the empty Rack_Slots recounted from the Layout's own placements.
import type { KindName, RackId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { REAL_CLIENT_PARTS } from "../../test/support/arb/client-parts.js";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { arbDataHallLayout, arbGeometryOptions } from "../../test/support/arb/geometry.js";
import { arbFrameTint, FRAME_TINTS, type FrameTint } from "../../test/support/arb/hall-palette.js";
import { relativeLuminance } from "../a11y/contrast.js";
import {
  BETWEEN_POSTS_WIDTH,
  placeHall,
  RACK_FRAME,
  type RackPlacement,
} from "../geometry/place-hall.js";
import { dot3, type PlaneRect } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "./appearances.js";
import { faceContentOf } from "./face-furniture.js";
import { type CubeFace, onScreenColour, onScreenContrast } from "./shading.js";
import { type BoxInstance, rackBoxes, STATIC_HALL_COLOURS } from "./static-hall.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;
const EPS = 1e-9;

const FRONT: CubeFace = "pz";
const SIDE: CubeFace = "px";
const TOP: CubeFace = "py";

// ---- The unit faces ------------------------------------------------------------------------------

interface UnitFace {
  /** The Equipment appearance identifier, or `plain`. */
  readonly name: string;
  readonly plateColour: string;
  readonly plateColourAlternate: string;
}

const { registry } = buildAppearanceRegistry(REAL_CLIENT_PARTS);
const EQUIPMENT_APPEARANCE_IDS: readonly string[] = REAL_CLIENT_PARTS.flatMap((part) =>
  (part.appearances.equipment ?? []).map((appearance) => appearance.id),
);
const BASE_KIND = COMPUTE_PUBLIC_DECLARATION.equipmentKinds[0];
if (BASE_KIND === undefined) throw new Error("The Compute declaration declares no Equipment_Kind");
const PLAIN_KIND = "contrast-plain-unit" as KindName;
const UNIT_KINDS = [
  ...EQUIPMENT_APPEARANCE_IDS.map((id) => ({
    ...BASE_KIND,
    name: `contrast-${id}` as KindName,
    appearanceId: id,
  })),
  { ...BASE_KIND, name: PLAIN_KIND, appearanceId: "contrast-no-such-appearance" },
];
const DECLARATIONS = [{ ...COMPUTE_PUBLIC_DECLARATION, equipmentKinds: UNIT_KINDS }];

const UNIT_FACES: readonly UnitFace[] = UNIT_KINDS.map((kind) => {
  const content = faceContentOf(kind.name, DECLARATIONS, registry);
  const plain = kind.name === PLAIN_KIND;
  // Every provided appearance resolves, and the plain kind does not: the cases are what they say.
  expect(content.appearance.source).toBe(plain ? "plain" : "appearance");
  return {
    name: plain ? "plain" : kind.appearanceId,
    plateColour: content.plateColour,
    plateColourAlternate: content.plateColourAlternate,
  };
});

function contrast(a: string, aFace: CubeFace, b: string, bFace: CubeFace): number {
  return onScreenContrast({ colour: a, face: aFace }, { colour: b, face: bFace });
}

// ---- The Blanking_Panel placement ----------------------------------------------------------------

/** The coordinate along `face.normal` of the face's plane. */
function planeOf(face: PlaneRect): number {
  return dot3(face.center, face.normal);
}

/** The coordinate along `n` of the box's plane that faces `n`. */
function boxPlane(box: BoxInstance, n: PlaneRect["normal"]): number {
  return (
    dot3(box.center, n) +
    (Math.abs(n.x) * box.size.x + Math.abs(n.y) * box.size.y + Math.abs(n.z) * box.size.z) / 2
  );
}

/** The Rack_Slots of a Layout Rack that none of its placements occupies, recounted here. */
function emptySlots(
  slotCount: number,
  placements: readonly { firstSlot: number; slotSpan: number }[],
) {
  const count = Math.max(1, slotCount);
  const empty: number[] = [];
  for (let s = 1; s <= count; s++) {
    if (!placements.some((p) => s >= p.firstSlot && s < p.firstSlot + p.slotSpan)) empty.push(s);
  }
  return empty;
}

function checkBlanking(rack: RackPlacement, expected: readonly number[], tint: FrameTint): void {
  const boxes = rackBoxes(rack, { frameTint: tint.colour });
  const blanking = STATIC_HALL_COLOURS.blankingPanel;
  // The frame tints never equal the Blanking_Panel colour, so the colour tells the panels apart.
  expect(tint.colour.toLowerCase()).not.toBe(blanking.toLowerCase());
  const panels = boxes.filter((b) => b.color === blanking);
  expect(panels.length, `${rack.id} panel count`).toBe(2 * expected.length);
  const cx = (rack.footprint.minX + rack.footprint.maxX) / 2;
  for (const face of [rack.frontFace, rack.rearFace]) {
    const outer = planeOf(face);
    const onFace = panels.filter((p) => Math.abs(boxPlane(p, face.normal) - outer) < EPS);
    const slots = onFace
      .map((p) => {
        const y0 = p.center.y - p.size.y / 2;
        const y1 = p.center.y + p.size.y / 2;
        const slot = Math.round((y0 - RACK_FRAME.slotsBottom) / rack.slotHeight) + 1;
        expect(Math.abs(y0 - (RACK_FRAME.slotsBottom + (slot - 1) * rack.slotHeight))).toBeLessThan(
          EPS,
        );
        expect(Math.abs(y1 - y0 - rack.slotHeight)).toBeLessThan(EPS);
        expect(Math.abs(p.center.x - cx)).toBeLessThan(EPS);
        expect(Math.abs(p.size.x - BETWEEN_POSTS_WIDTH)).toBeLessThan(EPS);
        return slot;
      })
      .sort((a, b) => a - b);
    expect(slots, `${rack.id} slots on ${face.normal.z > 0 ? "+z" : "-z"}`).toEqual(expected);
  }
}

// ---- Properties ----------------------------------------------------------------------------------

describe("Feature: hall-polish, Property 3: Rack_Frame, unit, and Blanking_Panel contrasts", () => {
  it("covers every registered Rack_Look, Equipment appearance, and the plain ones", () => {
    expect(FRAME_TINTS.length).toBeGreaterThan(1);
    expect(EQUIPMENT_APPEARANCE_IDS.length).toBeGreaterThan(0);
    expect(UNIT_FACES.length).toBe(EQUIPMENT_APPEARANCE_IDS.length + 1);
  });

  it("gives every frame, unit face, and Blanking_Panel its contrast", () => {
    fc.assert(
      fc.property(arbFrameTint(), fc.constantFrom(...UNIT_FACES), (tint, unit) => {
        const frame = tint.colour;
        const at = `${tint.name} / ${unit.name}`;
        // Req 2.3, 2.4: the frame's front against its side, its top against its front.
        expect(contrast(frame, FRONT, frame, SIDE), `${at} front/side`).toBeGreaterThanOrEqual(
          1.35,
        );
        expect(contrast(frame, TOP, frame, FRONT), `${at} top/front`).toBeGreaterThanOrEqual(1.29);
        // Req 2.5: both shades of the unit face against the frame front.
        for (const face of [unit.plateColour, unit.plateColourAlternate]) {
          expect(contrast(face, FRONT, frame, FRONT), `${at} unit ${face}`).toBeGreaterThanOrEqual(
            1.35,
          );
        }
        // Req 2.6: the two alternating shades.
        const shades = contrast(unit.plateColour, FRONT, unit.plateColourAlternate, FRONT);
        expect(shades, `${at} shades`).toBeGreaterThanOrEqual(1.05);
        expect(shades, `${at} shades`).toBeLessThanOrEqual(1.2);
        // Req 2.8: the Blanking_Panel, darker than the frame front, 1.1 to 1.3 against it.
        const blanking = STATIC_HALL_COLOURS.blankingPanel;
        const panel = contrast(blanking, FRONT, frame, FRONT);
        expect(panel, `${at} blanking`).toBeGreaterThanOrEqual(1.1);
        expect(panel, `${at} blanking`).toBeLessThanOrEqual(1.3);
        expect(
          relativeLuminance(onScreenColour(blanking, FRONT)),
          `${at} blanking darker`,
        ).toBeLessThan(relativeLuminance(onScreenColour(frame, FRONT)));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it(
    "puts a Blanking_Panel on the front and the rear of exactly the empty Rack_Slots",
    () => {
      let racksWithEmpty = 0;
      fc.assert(
        fc.property(
          arbDataHallLayout(),
          arbGeometryOptions(),
          arbFrameTint(),
          (hall, options, tint) => {
            const geometry = placeHall(hall, options);
            const layoutRacks = new Map<RackId, (typeof hall.rows)[number]["racks"][number]>();
            for (const row of hall.rows)
              for (const rack of row.racks) layoutRacks.set(rack.id, rack);
            for (const rack of geometry.racks.values()) {
              const source = layoutRacks.get(rack.id);
              expect(source, `${rack.id} in the Layout`).toBeDefined();
              if (source === undefined) continue;
              const expected = emptySlots(source.slotCount, source.placements);
              if (expected.length > 0) racksWithEmpty += 1;
              checkBlanking(rack, expected, tint);
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
      expect(racksWithEmpty).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
