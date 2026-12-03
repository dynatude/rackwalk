// Unit tests of the Rack_Frame and the Rack_Look band of the static-hall draw model (hall-polish
// tasks.md, task 6.7; Requirement 2, criteria 1, 9, and 10).
import {
  COMPUTE_KINDS,
  type ExtensionDeclarationPublic,
  type KindName,
  type RackKindPublic,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import { type FixedRack, fixedHall } from "../../test/support/fixed-hall.js";
import { cielabChroma } from "../a11y/colour.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { GENERIC_APPEARANCE_IDS, GENERIC_CLIENT_PART } from "../extensions/generic/appearances.js";
import { NETWORK_APPEARANCE_IDS, NETWORK_CLIENT_PART } from "../extensions/network/appearances.js";
import {
  BETWEEN_POSTS_WIDTH,
  RACK_FRAME,
  RACK_HEIGHT,
  type RackPlacement,
} from "../geometry/place-hall.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../overlays/palette.js";
import { buildAppearanceRegistry } from "./appearances.js";
import { rackTopColours } from "./block-marks.js";
import { blockTints } from "./block-tint.js";
import {
  BAND_OUTLINE_CODE,
  BAND_PATTERN_CODE,
  type BoxInstance,
  bandArrays,
  boxBetween,
  buildStaticHall,
  RACK_BAND_MIN_FEATURE_LENGTH,
  rackBoxes,
  rackLookResolver,
  rearFittingBoxes,
  STATIC_HALL_COLOURS,
  type TextMeasure,
  trayBoxes,
} from "./static-hall.js";

const measure: TextMeasure = (text, height) => text.length * 0.6 * height;
const EPS = 1e-9;

const NETWORK_RACK = "Network_Rack" as KindName;
const GENERIC_RACK = "Generic_Rack" as KindName;
/** Declared with an Overview_Map appearance identifier that no client part registers. */
const MYSTERY_RACK = "Mystery_Rack" as KindName;
/** Declared by no Extension. */
const UNDECLARED_RACK = "Undeclared_Rack" as KindName;

const TEST_RACK_KINDS: RackKindPublic[] = [
  { name: NETWORK_RACK, overviewAppearanceId: NETWORK_APPEARANCE_IDS.networkRack },
  { name: GENERIC_RACK, overviewAppearanceId: GENERIC_APPEARANCE_IDS.rack },
  { name: MYSTERY_RACK, overviewAppearanceId: "unregistered-rack" },
];

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  COMPUTE_PUBLIC_DECLARATION,
  { ...COMPUTE_PUBLIC_DECLARATION, name: "Frame_Test", rackKinds: TEST_RACK_KINDS },
];

const { registry } = buildAppearanceRegistry([
  COMPUTE_CLIENT_PART,
  GENERIC_CLIENT_PART,
  NETWORK_CLIENT_PART,
]);
const lookOf = rackLookResolver(registry, DECLARATIONS);

/** The registered Rack_Looks with the outline and pattern of their Overview_Map cell (decisions 19). */
const REGISTERED = [
  { kind: COMPUTE_KINDS.hostRack, outline: "solid", pattern: "none", tint: "#283643" },
  { kind: COMPUTE_KINDS.vmRack, outline: "double", pattern: "none", tint: "#3b313f" },
  { kind: NETWORK_RACK, outline: "thick", pattern: "cross-hatch", tint: "#1f3938" },
  { kind: GENERIC_RACK, outline: "dashed", pattern: "dots", tint: "#3e3226" },
] as const;

function rack(id: string, position: number, rackKind: KindName): FixedRack {
  return { id, position, slotCount: 20, placements: [], rackKind };
}

/** One Row per Rack_Kind under test, two Racks each. */
function hall() {
  const kinds = [...REGISTERED.map((r) => r.kind), MYSTERY_RACK, UNDECLARED_RACK];
  return fixedHall(
    kinds.map((kind, i) => ({
      id: `row-${i + 1}`,
      racks: [rack(`${kind}-a`, 1, kind), rack(`${kind}-b`, 2, kind)],
    })),
  );
}

function lo(b: BoxInstance, axis: "x" | "y" | "z") {
  return b.center[axis] - b.size[axis] / 2;
}
function hi(b: BoxInstance, axis: "x" | "y" | "z") {
  return b.center[axis] + b.size[axis] / 2;
}

describe("Rack_Frame draw model (Requirement 2, criterion 1)", () => {
  it("draws two side panels, four posts, a top cap, and a plinth for every Rack", () => {
    const { state, geometry } = hall();
    const model = buildStaticHall(geometry, state, measure, lookOf);
    expect(geometry.racks.size).toBe(12);
    const tops = rackTopColours(geometry, blockTints(geometry));
    for (const placed of geometry.racks.values()) {
      const top = tops.get(placed.id);
      const boxes = rackBoxes(placed, lookOf(placed.rackKind), top);
      // Only the top cap's top face lies at the Rack height (the side panels end under it at
      // `slotsTop`), so only it takes the `rackTop` tone in the Overhead_View (task 42.2).
      expect(top).toBeDefined();
      const tint = lookOf(placed.rackKind).frameTint;
      expect(boxes.slice(0, 8).map((b) => b.topColour)).toEqual([
        tint,
        tint,
        tint,
        tint,
        tint,
        tint,
        top,
        tint,
      ]);
      const [sideA, sideB, ...rest] = boxes;
      const posts = rest.slice(0, 4);
      const [topCap, plinth] = rest.slice(4, 6);
      if (sideA === undefined || sideB === undefined || topCap === undefined || !plinth) {
        throw new Error("missing frame parts");
      }
      for (const b of boxes.slice(0, 8)) expect(model.boxes).toContainEqual(b);
      const { min, max } = placed.box;

      // The side panels: one at each x edge, full depth, from the floor.
      expect(lo(sideA, "x")).toBeCloseTo(min.x);
      expect(hi(sideB, "x")).toBeCloseTo(max.x);
      for (const side of [sideA, sideB]) {
        expect(lo(side, "y")).toBeCloseTo(0);
        expect(lo(side, "z")).toBeCloseTo(min.z);
        expect(hi(side, "z")).toBeCloseTo(max.z);
      }

      // The four posts: one at each front and rear corner, on the outer planes.
      expect(posts).toHaveLength(4);
      const corners = new Set(
        posts.map((p) => {
          const zFront = Math.abs(lo(p, "z") - min.z) < EPS ? "minZ" : "maxZ";
          if (zFront === "maxZ") expect(hi(p, "z")).toBeCloseTo(max.z);
          const xSide = p.center.x < (min.x + max.x) / 2 ? "minX" : "maxX";
          expect(lo(p, "y")).toBeCloseTo(RACK_FRAME.slotsBottom);
          expect(hi(p, "y")).toBeCloseTo(RACK_FRAME.slotsTop);
          return `${zFront}/${xSide}`;
        }),
      );
      expect(corners.size).toBe(4);

      // The top cap: full width and depth, 1.88 m to 2.0 m.
      expect(lo(topCap, "y")).toBeCloseTo(RACK_FRAME.slotsTop);
      expect(hi(topCap, "y")).toBeCloseTo(RACK_HEIGHT);
      expect(topCap.size.x).toBeCloseTo(max.x - min.x);
      expect(topCap.size.z).toBeCloseTo(max.z - min.z);

      // The plinth: between the side panels, from the floor to 0.08 m.
      expect(lo(plinth, "y")).toBeCloseTo(0);
      expect(hi(plinth, "y")).toBeCloseTo(RACK_FRAME.plinthHeight);
      expect(lo(plinth, "x")).toBeCloseTo(hi(sideA, "x"));
      expect(hi(plinth, "x")).toBeCloseTo(lo(sideB, "x"));
    }
  });
});

describe("Rack_Look band (Requirement 2, criteria 9 and 10)", () => {
  const { state, geometry } = hall();
  const model = buildStaticHall(geometry, state, measure, lookOf);
  const racksOf = (kind: KindName): RackPlacement[] =>
    [...geometry.racks.values()].filter((r) => r.rackKind === kind);

  function expectLook(kind: KindName, look: { outline: string; pattern: string; tint: string }) {
    const racks = racksOf(kind);
    expect(racks).toHaveLength(2);
    for (const placed of racks) {
      const bands = model.bands.filter((b) => b.rack === placed.id);
      expect(bands.map((b) => b.face)).toEqual(["front", "rear"]);
      for (const band of bands) {
        expect(band.outline).toBe(look.outline);
        expect(band.pattern).toBe(look.pattern);
        expect(band.featureLength).toBeGreaterThanOrEqual(RACK_BAND_MIN_FEATURE_LENGTH);
        expect(band.featureLength).toBeGreaterThanOrEqual(0.05);
        // The band is long enough to hold several features and gaps.
        expect(band.frame.width).toBeGreaterThan(4 * band.featureLength);
      }
      for (const b of rackBoxes(placed, lookOf(kind)).slice(0, 8)) expect(b.color).toBe(look.tint);
    }
  }

  it.each(REGISTERED)(
    "gives $kind the outline and pattern of its Overview_Map cell and its frame tint",
    (expected) => {
      const declared = DECLARATIONS.flatMap((d) => d.rackKinds).find(
        (k) => k.name === expected.kind,
      );
      const cell = registry.overview(declared?.overviewAppearanceId ?? "");
      expect(cell).toBeDefined();
      expect({ outline: cell?.outline, pattern: cell?.pattern }).toEqual({
        outline: expected.outline,
        pattern: expected.pattern,
      });
      expectLook(expected.kind, expected);
    },
  );

  it.each([MYSTERY_RACK, UNDECLARED_RACK])(
    "gives %s without a registered look the grey tint and the dotted band",
    (kind) => {
      expect(cielabChroma(HALL_COLOURS.rackFrame)).toBeLessThan(2);
      expectLook(kind, { outline: "dotted", pattern: "none", tint: HALL_COLOURS.rackFrame });
    },
  );

  it("packs every band for the band shader with distinct outline and pattern codes", () => {
    expect(new Set(Object.values(BAND_OUTLINE_CODE)).size).toBe(5);
    expect(new Set(Object.values(BAND_PATTERN_CODE)).size).toBe(5);
    expect(model.bands).toHaveLength(2 * geometry.racks.size);
    const arrays = bandArrays(model.bands);
    expect(arrays.count).toBe(model.bands.length);
    model.bands.forEach((band, i) => {
      const { center, right, up, width, height } = band.frame;
      expect([...arrays.centers.subarray(i * 3, i * 3 + 3)]).toEqual(
        [center.x, center.y, center.z].map(Math.fround),
      );
      expect([...arrays.rights.subarray(i * 3, i * 3 + 3)]).toEqual([right.x, right.y, right.z]);
      expect([...arrays.ups.subarray(i * 3, i * 3 + 3)]).toEqual([up.x, up.y, up.z]);
      expect([...arrays.sizes.subarray(i * 2, i * 2 + 2)]).toEqual(
        [width, height].map(Math.fround),
      );
      const [outline, pattern, featureLength] = arrays.styles.subarray(i * 3, i * 3 + 3);
      expect(outline).toBe(BAND_OUTLINE_CODE[band.outline]);
      expect(pattern).toBe(BAND_PATTERN_CODE[band.pattern]);
      expect(featureLength).toBeGreaterThanOrEqual(Math.fround(RACK_BAND_MIN_FEATURE_LENGTH));
    });
  });
});

describe("Rear fittings and receding trays (Requirement 7, criteria 1, 5, and 6)", () => {
  const { state, geometry } = hall();
  const model = buildStaticHall(geometry, state, measure, lookOf);
  const healthColours = new Set(Object.values(HEALTH_COLOURS).map((c) => c.toLowerCase()));

  it("draws two power strips and two cable managers per Rack from rearFittings, in plain dark colours", () => {
    expect(model.rearFittings).toHaveLength(4 * geometry.racks.size);
    for (const placed of geometry.racks.values()) {
      const fittings = rearFittingBoxes(placed);
      const { powerStrips, cableManagers } = placed.rearFittings;
      expect(fittings).toEqual([
        ...powerStrips.map((b) => boxBetween(b.min, b.max, HALL_COLOURS.powerStrip)),
        ...cableManagers.map((b) => boxBetween(b.min, b.max, HALL_COLOURS.cableManager)),
      ]);
      for (const f of fittings) {
        expect(model.rearFittings).toContainEqual(f);
        expect(model.boxes).not.toContainEqual(f);
        expect(healthColours.has(f.color.toLowerCase())).toBe(false);
      }
      // Each fitting stands outside the width of every Equipment box of its Rack.
      const cx = (placed.footprint.minX + placed.footprint.maxX) / 2;
      for (const f of fittings) {
        const outside =
          hi(f, "x") <= cx - BETWEEN_POSTS_WIDTH / 2 + EPS ||
          lo(f, "x") >= cx + BETWEEN_POSTS_WIDTH / 2 - EPS;
        expect(outside, `${placed.id} fitting at x ${f.center.x}`).toBe(true);
      }
      for (const e of geometry.equipment.values()) {
        if (e.rack !== placed.id) continue;
        for (const f of fittings) {
          expect(hi(f, "x") <= e.box.min.x + EPS || lo(f, "x") >= e.box.max.x - EPS).toBe(true);
        }
      }
    }
  });

  it("draws the Cable_Trays and the Rack_Beacon masts in the tray colour of the hall palette", () => {
    expect(STATIC_HALL_COLOURS.tray).toBe(HALL_COLOURS.cableTray);
    expect(STATIC_HALL_COLOURS.mast).toBe(HALL_COLOURS.cableTray);
    expect(geometry.cableTrays.length).toBeGreaterThan(0);
    for (const tray of geometry.cableTrays) {
      for (const b of trayBoxes(tray)) expect(b.color).toBe(HALL_COLOURS.cableTray);
    }
  });
});
