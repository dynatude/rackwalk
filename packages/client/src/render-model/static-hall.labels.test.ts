// The em heights and positions of the Rack labels, the Row signs, and the Rack_Slot numbers, and
// the zone name on the top caps in the Availability_Zone mode (hall-polish tasks.md, task 10.8;
// Requirement 2, criterion 12; Requirement 4, criterion 10; Requirement 9, criteria 2 and 4).
import type { KindName, RackId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import {
  GENERIC_PUBLIC_DECLARATION,
  GENERIC_RACK_ID,
  STORAGE_RACK_ID,
  storageHallResponse,
} from "../../test/support/storage-hall.js";
import { GENERIC_CLIENT_PART } from "../extensions/generic/appearances.js";
import {
  BETWEEN_POSTS_WIDTH,
  type HallGeometry,
  placeHall,
  RACK_FRAME,
} from "../geometry/place-hall.js";
import type { PlaneRect, Vec3 } from "../geometry/vec.js";
import { kindLabel } from "../overlays/overlay-text.js";
import { overviewCells } from "../overlays/overview-map-model.js";
import type { TextLabel } from "../renderer/glyph-layout.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { buildAppearanceRegistry } from "./appearances.js";
import { shortRowName } from "./short-names.js";
import {
  buildStaticHall,
  NO_AVAILABILITY_ZONE_TEXT,
  plexBoldMeasure,
  RACK_BAND_BOTTOM,
  RACK_KIND_EM_HEIGHT,
  RACK_LABEL_WIDTH,
  RACK_NAME_EM_HEIGHT,
  ROW_SIGN_MARGIN,
  ROW_SIGN_TITLE_EM_HEIGHT,
  ROW_SIGN_ZONE_EM_HEIGHT,
  rackLabelLines,
  type StaticHallModel,
  type TextMeasure,
} from "./static-hall.js";
import { SLOT_NUMBER_FRACTION, SLOT_NUMBER_MAX_METRES } from "./text-size.js";

/**
 * The Medium lines measured with the IBM Plex Sans Bold metrics, which are at least as wide as the
 * Medium atlas that the renderer measures with.
 */
const measure: TextMeasure = plexBoldMeasure;
const EPS = 1e-9;

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/** Row 1 in zone az-1 with a 20-slot and a 48-slot Rack; row 2 in no zone with one Rack. */
function hall(): { geometry: HallGeometry; build: (zoneMode?: boolean) => StaticHallModel } {
  const response = fixedHallResponse([
    {
      id: "row-1",
      racks: [
        { id: "rack-a", position: 1, slotCount: 20, placements: [] },
        { id: "rack-b", position: 2, slotCount: 48, placements: [] },
      ],
    },
    { id: "row-2", racks: [{ id: "rack-c", position: 1, slotCount: 20, placements: [] }] },
  ]);
  const second = response.dataHall.rows[1];
  if (second !== undefined) second.availabilityZone = null;
  const state = fromLayoutAndState(response);
  const geometry = placeHall(state.layout);
  return {
    geometry,
    build: (zoneMode = false) =>
      buildStaticHall(geometry, state, measure, undefined, { availabilityZoneMode: zoneMode }),
  };
}

/** The four Rack labels of the i-th Rack: front name, front second line, rear name, rear second. */
function rackLabelsOf(model: StaticHallModel, i: number): TextLabel[] {
  return model.labels.slice(4 * i, 4 * i + 4);
}

/** `label` lies on `face`, just in front of it, at the face's horizontal centre. */
function expectOnFaceCentre(label: TextLabel, face: PlaneRect) {
  const offset = minus(label.frame.center, face.center);
  expect(label.frame.normal).toEqual(face.normal);
  expect(dot(offset, face.normal)).toBeGreaterThan(0);
  expect(dot(offset, face.normal)).toBeLessThanOrEqual(0.005);
  expect(Math.abs(dot(offset, face.right))).toBeLessThan(EPS);
}

describe("Rack label (hall-polish Requirement 9, criterion 2)", () => {
  it("puts the name in Bold at 56 mm above the Rack_Kind at 32 mm in each top-cap face", () => {
    const { geometry, build } = hall();
    const model = build();
    const racks = [...geometry.racks.values()];
    racks.forEach((rack, i) => {
      const { name, second } = rackLabelLines(rack, geometry.dataHallId);
      expect(second).toBe(rack.rackKind);
      const labels = rackLabelsOf(model, i);
      const faces = [rack.frontFace, rack.frontFace, rack.rearFace, rack.rearFace];
      labels.forEach((label, j) => {
        const isName = j % 2 === 0;
        expect(label.text).toBe(isName ? name : second);
        expect(label.height).toBeGreaterThanOrEqual(isName ? 0.056 - EPS : 0.032 - EPS);
        expect(label.height).toBe(isName ? RACK_NAME_EM_HEIGHT : RACK_KIND_EM_HEIGHT);
        expect(label.weight).toBe(isName ? "bold" : undefined);
        expectOnFaceCentre(label, faces[j] as PlaneRect);
        // In the top cap, below the Rack_Look band, within the 0.560 m label width.
        expect(label.frame.center.y - label.height / 2).toBeGreaterThanOrEqual(
          RACK_FRAME.slotsTop - EPS,
        );
        expect(label.frame.center.y + label.height / 2).toBeLessThanOrEqual(RACK_BAND_BOTTOM + EPS);
        const width = (isName ? plexBoldMeasure : measure)(label.text, label.height);
        expect(width).toBeLessThanOrEqual(RACK_LABEL_WIDTH + EPS);
      });
      for (const [nameLabel, secondLabel] of [
        [labels[0], labels[1]],
        [labels[2], labels[3]],
      ] as const) {
        if (nameLabel === undefined || secondLabel === undefined) throw new Error("missing label");
        expect(nameLabel.frame.center.y - nameLabel.height / 2).toBeGreaterThanOrEqual(
          secondLabel.frame.center.y + secondLabel.height / 2 - EPS,
        );
      }
    });
  });

  it("names the Availability_Zone of the Rack's Row, or the no-zone statement, in the zone mode (Req 4.10)", () => {
    const { geometry, build } = hall();
    const plain = build(false);
    const zoned = build(true);
    const racks = [...geometry.racks.values()];
    racks.forEach((rack, i) => {
      const zone = geometry.rows.get(rack.row)?.availabilityZone ?? null;
      const expected = zone ?? NO_AVAILABILITY_ZONE_TEXT;
      const before = rackLabelsOf(plain, i);
      const after = rackLabelsOf(zoned, i);
      expect(after.map((l) => l.text)).toEqual([
        before[0]?.text,
        expected,
        before[2]?.text,
        expected,
      ]);
      // The zone takes the place of the Rack_Kind line: same position, same em height.
      for (const j of [1, 3]) {
        expect(after[j]?.frame).toEqual(before[j]?.frame);
        expect(after[j]?.height).toBe(RACK_KIND_EM_HEIGHT);
      }
      expect(after[0]).toEqual(before[0]);
      expect(after[2]).toEqual(before[2]);
    });
    const texts = racks.map((_, i) => rackLabelsOf(zoned, i)[1]?.text);
    expect(texts).toContain("az-1");
    expect(texts).toContain(NO_AVAILABILITY_ZONE_TEXT);
    // Outside the zone mode no top cap names a zone.
    expect(plain.labels.slice(0, 4 * racks.length).map((l) => l.text)).not.toContain("az-1");
  });
});

describe("Storage_Rack labels (generic-resources Requirement 12, criterion 4)", () => {
  const state = fromLayoutAndState(storageHallResponse());
  const geometry = placeHall(state.layout);
  const racks = [...geometry.racks.values()];
  const storageIndex = racks.findIndex((rack) => rack.id === STORAGE_RACK_ID);

  it("reads Storage_Rack on the second line of the label on the front and the rear", () => {
    const model = buildStaticHall(geometry, state, measure);
    expect(storageIndex).toBeGreaterThanOrEqual(0);
    const labels = rackLabelsOf(model, storageIndex);
    expect([labels[1]?.text, labels[3]?.text]).toEqual(["Storage_Rack", "Storage_Rack"]);
    const generic = rackLabelsOf(
      model,
      racks.findIndex((rack) => rack.id === GENERIC_RACK_ID),
    );
    expect([generic[1]?.text, generic[3]?.text]).toEqual(["Generic_Rack", "Generic_Rack"]);
  });

  it("names the Overview_Map cell Storage Rack", () => {
    const registry = buildAppearanceRegistry([GENERIC_CLIENT_PART]).registry;
    const none = new Set<RackId>();
    const cells = overviewCells(
      state,
      geometry,
      [GENERIC_PUBLIC_DECLARATION],
      registry,
      none,
      none,
    );
    const cell = cells.find((c) => c.rack === STORAGE_RACK_ID);
    expect(cell?.rackKind).toBe("Storage_Rack");
    expect(kindLabel(cell?.rackKind ?? ("" as KindName))).toBe("Storage Rack");
    // The registered appearance draws the cell, so it carries no plain-cell label.
    expect(cell?.label).toBeUndefined();
  });
});

describe("Row sign (hall-polish Requirement 9, criterion 4)", () => {
  it("shows the Short_Row_Name in Bold at 150 mm above the zone line at 80 mm on a plate at least 1.0 m wide", () => {
    const { geometry, build } = hall();
    const model = build();
    const signLabels = model.labels.slice(4 * geometry.racks.size);
    let k = 0;
    for (const row of geometry.rows.values()) {
      expect(row.signs).toHaveLength(2);
      for (const sign of row.signs) {
        const { face } = sign;
        expect(face.width).toBeGreaterThanOrEqual(1.0);
        const [title, zone] = [signLabels[k], signLabels[k + 1]];
        k += 2;
        if (title === undefined || zone === undefined) throw new Error("missing sign label");
        expect(title.text).toBe(shortRowName(row.id, geometry.dataHallId));
        expect(zone.text).toBe(row.availabilityZone ?? NO_AVAILABILITY_ZONE_TEXT);
        expect(title.height).toBe(ROW_SIGN_TITLE_EM_HEIGHT);
        expect(title.height).toBeGreaterThanOrEqual(0.15);
        expect(title.weight).toBe("bold");
        expect(zone.height).toBe(ROW_SIGN_ZONE_EM_HEIGHT);
        expect(zone.height).toBeGreaterThanOrEqual(0.08);
        for (const label of [title, zone]) {
          expectOnFaceCentre(label, face);
          const rise = dot(minus(label.frame.center, face.center), face.up);
          expect(rise + label.height / 2).toBeLessThanOrEqual(
            face.height / 2 - ROW_SIGN_MARGIN + EPS,
          );
          expect(rise - label.height / 2).toBeGreaterThanOrEqual(
            -face.height / 2 + ROW_SIGN_MARGIN - EPS,
          );
        }
        const titleRise = dot(minus(title.frame.center, face.center), face.up);
        const zoneRise = dot(minus(zone.frame.center, face.center), face.up);
        expect(titleRise - title.height / 2).toBeGreaterThanOrEqual(zoneRise + zone.height / 2);
      }
    }
    expect(k).toBe(signLabels.length);
  });
});

describe("Rack_Slot numbers (hall-polish Requirement 2, criterion 12)", () => {
  it("numbers each Rack_Slot beside it on the viewer's-left post of the front and the rear, at 60 % of the slot height, at most 20 mm", () => {
    const { geometry, build } = hall();
    const model = build();
    let offset = 0;
    for (const rack of geometry.racks.values()) {
      const numbers = model.slotNumbers.slice(offset, offset + 2 * rack.slotCount);
      offset += 2 * rack.slotCount;
      const em = Math.min(SLOT_NUMBER_FRACTION * rack.slotHeight, SLOT_NUMBER_MAX_METRES);
      const faces = [rack.frontFace, rack.rearFace];
      faces.forEach((face, side) => {
        for (let slot = 1; slot <= rack.slotCount; slot += 1) {
          const label = numbers[side * rack.slotCount + slot - 1];
          if (label === undefined) throw new Error("missing slot number");
          expect(label.text).toBe(String(slot));
          expect(label.height).toBeCloseTo(em, 12);
          expect(label.height).toBeLessThanOrEqual(0.02 + EPS);
          // Beside its Rack_Slot: centred on the slot's height, inside it.
          const y0 = RACK_FRAME.slotsBottom + (slot - 1) * rack.slotHeight;
          expect(label.frame.center.y).toBeCloseTo(y0 + rack.slotHeight / 2, 9);
          expect(label.height).toBeLessThanOrEqual(rack.slotHeight);
          // On the post at the viewer's left of this face, outside the space between the posts.
          const rel = minus(label.frame.center, face.center);
          expect(dot(rel, face.right)).toBeLessThanOrEqual(-BETWEEN_POSTS_WIDTH / 2);
          expect(label.frame.normal).toEqual(face.normal);
          expect(dot(rel, face.normal)).toBeGreaterThan(0);
          expect(dot(rel, face.normal)).toBeLessThanOrEqual(0.005);
        }
      });
    }
    expect(offset).toBe(model.slotNumbers.length);
  });
});
