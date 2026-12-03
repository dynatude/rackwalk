import type { HallHealth, HealthState, RackId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedHall, fixedHallResponse } from "../../test/support/fixed-hall.js";
import { relativeLuminance } from "../a11y/contrast.js";
import {
  placeHall,
  RACK_FRAME,
  RACK_HEIGHT,
  RACK_WIDTH,
  ROW_SIGN_WIDTH,
  type TraySegment,
} from "../geometry/place-hall.js";
import { transformPoint, vec3 } from "../geometry/vec.js";
import type { HealthSource } from "../health/displayed-health.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { PLAIN_RACK_LOOK } from "./appearances.js";
import { rackTopColours } from "./block-marks.js";
import { blockTints } from "./block-tint.js";
import { HEALTH_ICON, HEALTH_ICON_SHAPE, HEALTH_ICON_SHAPES } from "./health-icons.js";
import {
  AISLE_STRIP_INSET,
  BLINK_PERIOD_MS,
  type BoxInstance,
  beaconArrays,
  blinkLit,
  boxMatrices,
  buildStaticHall,
  fitTextHeight,
  floorBoxes,
  NO_AVAILABILITY_ZONE_TEXT,
  plexBoldMeasure,
  RACK_BAND_BOTTOM,
  RACK_KIND_EM_HEIGHT,
  RACK_LABEL_MARGIN,
  RACK_NAME_EM_HEIGHT,
  ROW_SIGN_SIDE_MARGIN,
  rackBoxes,
  rackCoreBox,
  rackLabelLines,
  STATIC_HALL_COLOURS,
  type TextMeasure,
  TRAY_RUNG_PITCH,
  trayBoxes,
  updateBeaconHealth,
} from "./static-hall.js";
import { breakZoneLabel } from "./zone-label.js";

/** A monospaced measure: every character is 0.6 em wide. */
const measure: TextMeasure = (text, height) => text.length * 0.6 * height;

const EPS = 1e-9;

function rack(id: string, position: number) {
  return { id, position, slotCount: 20, placements: [] };
}

/** Four Rows of two Racks each: two Rows per column. */
function hall() {
  return fixedHall([
    { id: "row-1", racks: [rack("r1a", 1), rack("r1b", 2)] },
    { id: "row-2", racks: [rack("r2a", 1), rack("r2b", 2)] },
    { id: "row-3", racks: [rack("r3a", 1), rack("r3b", 2)] },
    { id: "row-4", racks: [rack("r4a", 1), rack("r4b", 2)] },
  ]);
}

function withRackHealth(states: Record<string, HealthState>): HealthSource {
  const racks: HallHealth["racks"] = {};
  for (const [id, state] of Object.entries(states)) {
    racks[id as RackId] = state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
  }
  return {
    health: { dataHall: { state: "Healthy" }, rows: {}, racks, equipment: {}, items: {} },
  };
}

function boxMin(b: BoxInstance) {
  return vec3(b.center.x - b.size.x / 2, b.center.y - b.size.y / 2, b.center.z - b.size.z / 2);
}

function boxMax(b: BoxInstance) {
  return vec3(b.center.x + b.size.x / 2, b.center.y + b.size.y / 2, b.center.z + b.size.z / 2);
}

describe("buildStaticHall", () => {
  it("draws the Rack_Frame of each Rack at the placed box, with Blanking_Panels in its empty Rack_Slots", () => {
    const { state, geometry } = hall();
    const model = buildStaticHall(geometry, state, measure);
    const tops = rackTopColours(geometry, blockTints(geometry));
    for (const placed of geometry.racks.values()) {
      const boxes = rackBoxes(placed, undefined, tops.get(placed.id));
      // Two side panels, four posts, the top cap, and the plinth; then a Blanking_Panel on the
      // front and the rear of each of the 20 empty Rack_Slots (hall-polish, decisions item 16).
      expect(boxes).toHaveLength(8 + 2 * 20);
      for (const b of boxes) expect(model.boxes).toContainEqual(b);
      const frame = boxes.slice(0, 8);
      for (const b of frame) expect(b.color).toBe(PLAIN_RACK_LOOK.frameTint);
      const mins = frame.map(boxMin);
      const maxs = frame.map(boxMax);
      expect(Math.min(...mins.map((p) => p.x))).toBeCloseTo(placed.box.min.x);
      expect(Math.max(...maxs.map((p) => p.x))).toBeCloseTo(placed.box.max.x);
      expect(Math.min(...mins.map((p) => p.z))).toBeCloseTo(placed.box.min.z);
      expect(Math.max(...maxs.map((p) => p.z))).toBeCloseTo(placed.box.max.z);
      expect(Math.min(...mins.map((p) => p.y))).toBeCloseTo(0);
      expect(Math.max(...maxs.map((p) => p.y))).toBeCloseTo(RACK_HEIGHT);
    }
  });

  it("draws one Rack_Core per Rack among the Rack boxes, at RackPlacement.core, darker than the Blanking_Panels", () => {
    const { state, geometry } = hall();
    const model = buildStaticHall(geometry, state, measure);
    const cores = model.boxes.filter((b) => b.color === STATIC_HALL_COLOURS.rackCore);
    expect(cores).toHaveLength(geometry.racks.size);
    for (const placed of geometry.racks.values()) {
      const core = rackCoreBox(placed);
      expect(model.boxes).toContainEqual(core);
      expect(boxMin(core).x).toBeCloseTo(placed.core.min.x, 9);
      expect(boxMax(core).y).toBeCloseTo(placed.core.max.y, 9);
      expect(boxMin(core).z).toBeCloseTo(placed.core.min.z, 9);
      expect(boxMax(core).z).toBeCloseTo(placed.core.max.z, 9);
    }
    expect(model.rearFittings.some((b) => b.color === STATIC_HALL_COLOURS.rackCore)).toBe(false);
    expect(relativeLuminance(STATIC_HALL_COLOURS.rackCore)).toBeLessThan(
      relativeLuminance(STATIC_HALL_COLOURS.blankingPanel),
    );
  });

  it("labels each Rack on the front and rear of its top cap with its identifier and Rack_Kind, fitted to the cap", () => {
    const { state, geometry } = hall();
    const model = buildStaticHall(geometry, state, measure);
    for (const placed of geometry.racks.values()) {
      const { name, second } = rackLabelLines(placed, geometry.dataHallId);
      expect(name).toBe(placed.id);
      expect(second).toBe("Rack");
      const names = model.labels.filter((l) => l.text === name);
      const onThisRack = (l: { frame: { center: { x: number; z: number } } }) =>
        l.frame.center.x >= placed.footprint.minX &&
        l.frame.center.x <= placed.footprint.maxX &&
        l.frame.center.z >= placed.footprint.minZ - 0.01 &&
        l.frame.center.z <= placed.footprint.maxZ + 0.01;
      const kinds = model.labels.filter((l) => l.text === second && onThisRack(l));
      expect(names.map((l) => l.frame.normal)).toEqual([
        placed.frontFace.normal,
        placed.rearFace.normal,
      ]);
      expect(kinds.map((l) => l.frame.normal)).toEqual([
        placed.frontFace.normal,
        placed.rearFace.normal,
      ]);
      for (const label of names) {
        expect(label.height).toBe(RACK_NAME_EM_HEIGHT);
        expect(label.weight).toBe("bold");
      }
      for (const label of kinds) expect(label.height).toBe(RACK_KIND_EM_HEIGHT);
      for (const label of [...names, ...kinds]) {
        // In the top cap, below the Rack_Look band; nothing but the beacon rises above 2.0 m.
        expect(label.frame.center.y - label.height / 2).toBeGreaterThanOrEqual(
          RACK_FRAME.slotsTop - EPS,
        );
        expect(label.frame.center.y + label.height / 2).toBeLessThanOrEqual(RACK_BAND_BOTTOM + EPS);
        expect(measure(label.text, label.height)).toBeLessThanOrEqual(
          RACK_WIDTH - 2 * RACK_LABEL_MARGIN + EPS,
        );
      }
      // The name stands above the Rack_Kind line without overlapping it.
      const [name0, kind0] = [names[0], kinds[0]];
      expect(name0 && kind0).toBeTruthy();
      if (name0 && kind0) {
        expect(name0.frame.center.y - name0.height / 2).toBeGreaterThanOrEqual(
          kind0.frame.center.y + kind0.height / 2,
        );
      }
    }
  });

  it("puts a sign with the Row identifier and Availability_Zone, or the no-zone statement, at both Row ends", () => {
    const response = fixedHallResponse([
      { id: "row-1", racks: [rack("a", 1)] },
      { id: "row-2", racks: [rack("b", 1)] },
    ]);
    const second = response.dataHall.rows[1];
    if (second !== undefined) second.availabilityZone = null;
    const state = fromLayoutAndState(response);
    const geometry = placeHall(state.layout);
    const model = buildStaticHall(geometry, state, measure);
    const plates = model.boxes.filter((b) => b.color === STATIC_HALL_COLOURS.signPlate);
    expect(plates).toHaveLength(4);
    const texts = model.labels.map((l) => l.text);
    expect(texts.filter((t) => t === "row-1")).toHaveLength(2);
    expect(texts.filter((t) => t === "az-1")).toHaveLength(2);
    expect(texts.filter((t) => t === "row-2")).toHaveLength(2);
    // The statement takes the place of the Zone_Label, so it breaks as a long Zone_Label does
    // (hall-polish Requirement 41, criteria 2 and 8).
    const statement = breakZoneLabel(
      NO_AVAILABILITY_ZONE_TEXT,
      plexBoldMeasure,
      ROW_SIGN_WIDTH - 2 * ROW_SIGN_SIDE_MARGIN,
    ).map((l) => l.text);
    expect(statement).toEqual(["No Availability", "Zone"]);
    for (const line of statement) expect(texts.filter((t) => t === line)).toHaveLength(2);
    const row2 = geometry.rows.get(state.layout.rows[1]?.id ?? ("" as never));
    const signNormals = model.labels
      .filter((l) => l.text === statement[0])
      .map((l) => l.frame.normal);
    expect(signNormals).toEqual(row2?.signs.map((s) => s.face.normal));
  });

  it("gives every Rack one beacon in its Health_State colour and icon, Unknown when none is known", () => {
    const { geometry } = hall();
    const model = buildStaticHall(
      geometry,
      withRackHealth({ r1a: "Critical", r1b: "Degraded", r2a: "Healthy" }),
      measure,
    );
    expect(model.beacons).toHaveLength(geometry.racks.size);
    const byRack = new Map(model.beacons.map((b) => [b.rack as string, b]));
    expect(byRack.get("r1a")).toMatchObject({
      health: "Critical",
      color: HEALTH_COLOURS.Critical,
      icon: HEALTH_ICON.Critical,
      blinks: true,
    });
    expect(byRack.get("r1b")).toMatchObject({ health: "Degraded", blinks: false });
    expect(byRack.get("r2a")).toMatchObject({ color: HEALTH_COLOURS.Healthy });
    expect(byRack.get("r3a")).toMatchObject({ health: "Unknown", icon: HEALTH_ICON.Unknown });
    expect(byRack.get("r1a")?.base).toEqual(geometry.racks.get("r1a" as RackId)?.beacon);
    // The beacon icons are the shapes beside the Status_LEDs: a diamond for Unknown.
    expect(HEALTH_ICON_SHAPES[byRack.get("r3a")?.icon ?? -1]).toBe(HEALTH_ICON_SHAPE.Unknown);
    expect(HEALTH_ICON_SHAPES[byRack.get("r1a")?.icon ?? -1]).toBe("cross");
  });
});

describe("floorBoxes", () => {
  it("draws the floor and each shared aisle once, plus the cross aisle", () => {
    const { geometry } = hall();
    // Four Rows in two columns: each column has two outer aisles and one shared aisle.
    expect(geometry.aisles).toHaveLength(8);
    const boxes = floorBoxes(geometry);
    expect(boxes.filter((b) => b.color === STATIC_HALL_COLOURS.floor)).toHaveLength(1);
    expect(boxes.filter((b) => b.color === STATIC_HALL_COLOURS.aisle)).toHaveLength(7);
  });

  it("draws a strip on the near and the far part of each Block_Aisle, none on its crossing", () => {
    const response = fixedHallResponse([
      { id: "row-1", racks: [rack("a", 1)] },
      { id: "row-2", racks: [rack("b", 1)] },
      { id: "row-3", racks: [rack("c", 1)] },
    ]);
    const zones = ["az-1", "az-2", "az-3"];
    for (const [i, row] of response.dataHall.rows.entries())
      row.availabilityZone = zones[i] ?? null;
    const geometry = placeHall(fromLayoutAndState(response).layout);
    expect(geometry.blockAisles.length).toBeGreaterThan(0);
    const strips = floorBoxes(geometry).filter((b) => b.color === STATIC_HALL_COLOURS.aisle);
    const inside = (
      b: BoxInstance,
      r: { minX: number; maxX: number; minZ: number; maxZ: number },
    ) =>
      boxMin(b).x >= r.minX - EPS &&
      boxMax(b).x <= r.maxX + EPS &&
      boxMin(b).z >= r.minZ - EPS &&
      boxMax(b).z <= r.maxZ + EPS;
    const fills = (r: { minX: number; maxX: number; minZ: number; maxZ: number }) =>
      strips.some(
        (b) =>
          inside(b, r) &&
          Math.abs(b.size.x - (r.maxX - r.minX - 2 * AISLE_STRIP_INSET)) < EPS &&
          Math.abs(b.size.z - (r.maxZ - r.minZ - 2 * AISLE_STRIP_INSET)) < EPS,
      );
    for (const aisle of geometry.blockAisles) {
      expect(fills(aisle.near)).toBe(true);
      expect(fills(aisle.far)).toBe(true);
      // The crossing lies in the cross aisle, whose strip covers it: no strip of its own.
      expect(strips.filter((b) => inside(b, aisle.crossing))).toHaveLength(0);
    }
  });
});

describe("trayBoxes", () => {
  it("draws every Cable_Tray as rails and rungs inside its box, with no rung gap over the pitch", () => {
    const { geometry } = hall();
    expect(geometry.cableTrays.filter((t) => t.kind === "cross")).toHaveLength(1);
    for (const tray of geometry.cableTrays) {
      const boxes = trayBoxes(tray);
      expect(boxes.length).toBeGreaterThanOrEqual(4);
      for (const b of boxes) {
        const min = boxMin(b);
        const max = boxMax(b);
        expect(min.x).toBeGreaterThanOrEqual(tray.box.min.x - EPS);
        expect(min.y).toBeGreaterThanOrEqual(tray.box.min.y - EPS);
        expect(min.z).toBeGreaterThanOrEqual(tray.box.min.z - EPS);
        expect(max.x).toBeLessThanOrEqual(tray.box.max.x + EPS);
        expect(max.y).toBeLessThanOrEqual(tray.box.max.y + EPS);
        expect(max.z).toBeLessThanOrEqual(tray.box.max.z + EPS);
      }
      const along = (t: TraySegment) => (t.kind === "row" ? "x" : "z");
      const axis = along(tray);
      const rungStarts = boxes
        .slice(2)
        .map((b) => boxMin(b)[axis])
        .sort((p, q) => p - q);
      expect(rungStarts[0]).toBeCloseTo(tray.box.min[axis]);
      for (let i = 1; i < rungStarts.length; i += 1) {
        expect((rungStarts[i] ?? 0) - (rungStarts[i - 1] ?? 0)).toBeLessThanOrEqual(
          TRAY_RUNG_PITCH + EPS,
        );
      }
    }
  });
});

describe("updateBeaconHealth", () => {
  it("changes only the named Racks whose Health_State changed", () => {
    const { geometry } = hall();
    const before = withRackHealth({ r1a: "Healthy", r1b: "Healthy", r2a: "Healthy" });
    const model = buildStaticHall(geometry, before, measure);
    const untouched = model.beacons.map((b) => ({ ...b }));
    const after = withRackHealth({ r1a: "Critical", r1b: "Healthy", r2a: "Degraded" });
    const changed = updateBeaconHealth(model, after, ["r1a", "r1b", "unknown-rack"] as RackId[]);
    const i = model.beaconIndex.get("r1a" as RackId) ?? -1;
    expect(changed).toEqual([i]);
    expect(model.beacons[i]).toMatchObject({ health: "Critical", blinks: true });
    model.beacons.forEach((b, k) => {
      if (k !== i) expect(b).toEqual(untouched[k]);
    });
  });
});

describe("blinkLit", () => {
  it("blinks once per second, and stays lit while reduced motion is requested", () => {
    expect(blinkLit(0, false)).toBe(true);
    expect(blinkLit(BLINK_PERIOD_MS * 0.6, false)).toBe(false);
    expect(blinkLit(BLINK_PERIOD_MS * 1.2, false)).toBe(true);
    expect(blinkLit(BLINK_PERIOD_MS * 0.6, true)).toBe(true);
  });
});

describe("instance arrays", () => {
  it("maps the unit box onto each box", () => {
    const box: BoxInstance = { center: vec3(1, 2, 3), size: vec3(0.6, 2, 1.2), color: "#000000" };
    const m = Array.from(boxMatrices([box]).subarray(0, 16)) as unknown as Parameters<
      typeof transformPoint
    >[0];
    const corner = transformPoint(m, vec3(0.5, 0.5, 0.5));
    expect(corner.x).toBeCloseTo(1.3);
    expect(corner.y).toBeCloseTo(3);
    expect(corner.z).toBeCloseTo(3.6);
  });

  it("writes one base, colour, blink flag, and icon per beacon", () => {
    const { geometry } = hall();
    const model = buildStaticHall(geometry, withRackHealth({ r1a: "Critical" }), measure);
    const arrays = beaconArrays(model.beacons);
    const i = model.beaconIndex.get("r1a" as RackId) ?? -1;
    expect(arrays.count).toBe(8);
    expect(arrays.bases).toHaveLength(24);
    expect(arrays.blinks[i]).toBe(1);
    expect(arrays.icons[i]).toBe(HEALTH_ICON.Critical);
    expect(Array.from(arrays.blinks).filter((b) => b === 1)).toHaveLength(1);
  });
});

describe("fitTextHeight", () => {
  it("keeps the largest height when the text fits and shrinks it to the width otherwise", () => {
    expect(fitTextHeight(measure, "ab", 0.1, 1)).toBe(0.1);
    const height = fitTextHeight(measure, "a".repeat(50), 0.1, 1);
    expect(measure("a".repeat(50), height)).toBeCloseTo(1);
  });
});
