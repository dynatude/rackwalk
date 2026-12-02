import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  KindName,
  LinkKey,
  RackId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedComponent, fixedHallResponse, fixedLink } from "../../test/support/fixed-hall.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { isWalkable, placeHall } from "../geometry/place-hall.js";
import { rectContainsRect } from "../geometry/vec.js";
import { buildAppearanceRegistry, EMPTY_APPEARANCE_REGISTRY } from "../render-model/appearances.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  associationChevronPath,
  associationRacks,
  CHANGE_MARK_DISTANCE,
  CHEVRON_FAR,
  cameraMarkerPoints,
  cellLabelLayout,
  changeMarkRacks,
  clientToFloor,
  FILTER_MARK_WIDTH,
  filterMarkPath,
  LABEL_CHAR_WIDTH,
  LABEL_MARGIN,
  MAP_PADDING,
  MARK_WIDTH,
  mapMoveTarget,
  mapPixelSize,
  mapView,
  moveMapCursor,
  outlineStrokes,
  overviewCells,
  rackKindIndex,
  rackKindLook,
  summaryBracketPath,
  viewBoxAttribute,
} from "./overview-map-model.js";

const ek = (name: string) => `c1:${name}` as EntityKey;
const ck = (name: string) => `c1:${name}` as ComponentKey;
const lk = (name: string) => `c1:${name}` as LinkKey;
const kind = (name: string) => name as KindName;
const rackId = (name: string) => name as RackId;

const HOST_RACK = kind("Host_Rack");
const VM_RACK = kind("VM_Rack");
const MYSTERY_RACK = kind("Mystery_Rack");

const decls: ExtensionDeclarationPublic[] = [
  {
    name: "Compute",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [
      { name: HOST_RACK, overviewAppearanceId: "compute-host-rack" },
      { name: VM_RACK, overviewAppearanceId: "compute-vm-rack" },
    ],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
  {
    name: "Mystery",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [{ name: MYSTERY_RACK, overviewAppearanceId: "mystery-rack" }],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
];

const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;

/** Row r1: Rack A (Host_Rack, h1) and Rack B (VM_Rack, v1); Row r2: Rack C (Mystery_Rack, s1). */
function hall() {
  const response = fixedHallResponse(
    [
      {
        id: "r1",
        racks: [
          { id: "A", position: 1, slotCount: 20, placements: [[ek("h1"), 1, 1]] },
          { id: "B", position: 2, slotCount: 40, placements: [[ek("v1"), 1, 1]] },
        ],
      },
      {
        id: "r2",
        racks: [{ id: "C", position: 1, slotCount: 40, placements: [[ek("s1"), 1, 1]] }],
      },
    ],
    {
      components: [
        fixedComponent(ck("h1-p"), ek("h1"), "rear"),
        fixedComponent(ck("s1-p"), ek("s1"), "rear"),
      ],
      links: [fixedLink(lk("l1"), ck("h1-p"), ck("s1-p"))],
    },
  );
  const kinds: Record<string, KindName> = { A: HOST_RACK, B: VM_RACK, C: MYSTERY_RACK };
  for (const row of response.dataHall.rows) {
    for (const rack of row.racks) rack.rackKind = kinds[rack.id] ?? MYSTERY_RACK;
  }
  response.health.racks = { [rackId("A")]: { state: "Critical", reason: { inputs: [] } } };
  const state = fromLayoutAndState(response);
  return { state, geometry: placeHall(state.layout) };
}

describe("map coordinates", () => {
  const { geometry } = hall();
  const view = mapView(geometry);

  it("spans the walls plus the padding, with SVG y as world z", () => {
    expect(view.minX).toBe(geometry.bounds.minX - MAP_PADDING);
    expect(view.minY).toBe(geometry.bounds.minZ - MAP_PADDING);
    expect(view.width).toBeCloseTo(geometry.bounds.maxX - geometry.bounds.minX + 2 * MAP_PADDING);
    expect(view.height).toBeCloseTo(geometry.bounds.maxZ - geometry.bounds.minZ + 2 * MAP_PADDING);
    expect(viewBoxAttribute(view)).toBe(`${view.minX} ${view.minY} ${view.width} ${view.height}`);
  });

  it("keeps the aspect ratio within the maximum size", () => {
    const size = mapPixelSize(view, 320, 260);
    expect(size.width).toBeLessThanOrEqual(320 + 1e-9);
    expect(size.height).toBeLessThanOrEqual(260 + 1e-9);
    expect(size.width / size.height).toBeCloseTo(view.width / view.height);
  });

  it("maps client positions back to the floor under letterboxing", () => {
    const v = { minX: -1, minY: -1, width: 20, height: 10 };
    // A 400 by 400 box: scale 20 px/m, the 200 px map centred with 100 px above and below.
    const box = { left: 50, top: 30, width: 400, height: 400 };
    expect(clientToFloor(v, box, 50, 130)).toEqual({ x: -1, z: -1 });
    expect(clientToFloor(v, box, 450, 330)).toEqual({ x: 19, z: 9 });
    expect(clientToFloor(v, box, 250, 230)).toEqual({ x: 9, z: 4 });
    expect(clientToFloor(v, { ...box, width: 0 }, 10, 10)).toBeUndefined();
  });

  it("moves to a walkable point as it is and to the nearest aisle point otherwise", () => {
    const rack = geometry.racks.get(rackId("A"));
    if (rack === undefined) throw new Error("Rack A is placed");
    const aisle = { x: geometry.entrance.position.x, z: geometry.entrance.position.z };
    expect(isWalkable(geometry, aisle)).toBe(true);
    expect(mapMoveTarget(geometry, aisle)).toEqual(aisle);

    const inside = {
      x: (rack.footprint.minX + rack.footprint.maxX) / 2,
      z: (rack.footprint.minZ + rack.footprint.maxZ) / 2,
    };
    expect(isWalkable(geometry, inside)).toBe(false);
    expect(isWalkable(geometry, mapMoveTarget(geometry, inside))).toBe(true);

    const beyond = { x: geometry.bounds.maxX + 5, z: geometry.bounds.minZ - 5 };
    const target = mapMoveTarget(geometry, beyond);
    expect(isWalkable(geometry, target)).toBe(true);
  });

  it("keeps the keyboard cursor inside the walls", () => {
    const start = { x: geometry.bounds.minX + 0.5, z: geometry.bounds.minZ + 0.5 };
    expect(moveMapCursor(geometry, start, 1, 2)).toEqual({ x: start.x + 1, z: start.z + 2 });
    expect(moveMapCursor(geometry, start, -5, -5)).toEqual({
      x: geometry.bounds.minX,
      z: geometry.bounds.minZ,
    });
  });

  it("points the camera marker's tip along the heading", () => {
    const position = { x: 3, y: 1.6, z: 4 };
    const [tipAhead] = cameraMarkerPoints({ position, heading: 0, pitch: 0 });
    expect(tipAhead?.x).toBeCloseTo(3);
    expect(tipAhead?.y).toBeGreaterThan(4);
    const [tipRight] = cameraMarkerPoints({ position, heading: Math.PI / 2, pitch: 0 });
    expect(tipRight?.x).toBeGreaterThan(3);
    expect(tipRight?.y).toBeCloseTo(4);
  });
});

describe("Rack cells", () => {
  it("uses the registered appearance, and the labelled plain cell where none is provided", () => {
    const index = rackKindIndex(decls);
    expect(rackKindLook(HOST_RACK, index, registry)).toEqual({
      look: { outline: "solid", pattern: "none" },
      label: undefined,
    });
    expect(rackKindLook(VM_RACK, index, registry).look.outline).toBe("double");
    expect(rackKindLook(MYSTERY_RACK, index, registry)).toEqual({
      look: { outline: "dotted", pattern: "none" },
      label: "Mystery_Rack",
    });
    expect(rackKindLook(HOST_RACK, index, EMPTY_APPEARANCE_REGISTRY).label).toBe("Host_Rack");
    expect(rackKindLook(kind("Undeclared"), index, registry).label).toBe("Undeclared");
  });

  it("colours each cell by its Rack's Health_State and carries the marks", () => {
    const { state, geometry } = hall();
    const cells = overviewCells(
      state,
      geometry,
      decls,
      registry,
      new Set([rackId("B")]),
      new Set([rackId("C")]),
    );
    expect(cells.map((c) => [c.rack, c.health, c.highlighted, c.associated])).toEqual([
      ["A", "Critical", false, false],
      ["B", "Unknown", true, false],
      ["C", "Unknown", false, true],
    ]);
    expect(cells.map((c) => c.label)).toEqual([undefined, undefined, "Mystery_Rack"]);
  });

  it("marks the Racks of highlighted Equipment, Components, and Link ends", () => {
    const { state, geometry } = hall();
    const of = (keys: string[]) =>
      [...associationRacks(state, geometry, { highlighted: new Set(keys as ItemKey[]) })].sort();
    expect(of([ek("v1")])).toEqual(["B"]);
    expect(of([ck("s1-p")])).toEqual(["C"]);
    expect(of([lk("l1")])).toEqual(["A", "C"]);
    expect(of([ek("absent")])).toEqual([]);
  });
});

describe("outlines, marks, and labels", () => {
  const { geometry } = hall();
  const rack = geometry.racks.get(rackId("A"));
  if (rack === undefined) throw new Error("Rack A is placed");
  const fp = rack.footprint;

  it("keeps every outline stroke inside the footprint", () => {
    for (const outline of ["solid", "double", "dashed", "dotted", "thick"] as const) {
      for (const s of outlineStrokes(outline, fp)) {
        const outer = {
          minX: s.x - s.strokeWidth / 2,
          minZ: s.y - s.strokeWidth / 2,
          maxX: s.x + s.width + s.strokeWidth / 2,
          maxZ: s.y + s.height + s.strokeWidth / 2,
        };
        // Allow floating-point rounding where a stroke's outer edge meets the footprint edge.
        const e = 1e-9;
        const within = {
          minX: fp.minX - e,
          minZ: fp.minZ - e,
          maxX: fp.maxX + e,
          maxZ: fp.maxZ + e,
        };
        expect(rectContainsRect(within, outer), outline).toBe(true);
      }
    }
  });

  it("draws the brackets and chevrons outside the footprint, within half the narrowest aisle", () => {
    const numbers = (path: string) => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    const zs = (path: string) => numbers(path).filter((_, i) => i % 2 === 1);
    for (const path of [summaryBracketPath(fp), associationChevronPath(fp)]) {
      for (const z of zs(path)) {
        expect(z < fp.minZ || z > fp.maxZ).toBe(true);
        expect(z).toBeGreaterThanOrEqual(fp.minZ - 0.6);
        expect(z).toBeLessThanOrEqual(fp.maxZ + 0.6);
      }
    }
    expect(CHEVRON_FAR).toBeLessThanOrEqual(0.6);
  });

  it("draws the Filter mark clear of the chevrons and the change mark (task 20.6)", () => {
    const numbers = (path: string) => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    const zs = numbers(filterMarkPath(fp)).filter((_, i) => i % 2 === 1);
    const half = FILTER_MARK_WIDTH / 2;
    for (const z of zs) {
      const d = z < fp.minZ ? fp.minZ - z : z - fp.maxZ;
      expect(d - half).toBeGreaterThan(CHEVRON_FAR + MARK_WIDTH / 2 - 1e-9);
      expect(d + half).toBeLessThan(CHANGE_MARK_DISTANCE - MARK_WIDTH / 2 + 1e-9);
    }
  });

  it("fits the label inside the footprint along its longer side", () => {
    const text = "Mystery_Rack";
    const label = cellLabelLayout(fp, text);
    const width = fp.maxX - fp.minX;
    const depth = fp.maxZ - fp.minZ;
    const along = Math.max(width, depth) - 2 * LABEL_MARGIN;
    expect(label.rotate).toBe(depth > width ? 90 : 0);
    expect(label.fontSize).toBeGreaterThan(0);
    expect(label.fontSize * LABEL_CHAR_WIDTH * text.length).toBeLessThanOrEqual(along + 1e-9);
    expect(label.fontSize).toBeLessThanOrEqual(Math.min(width, depth) - 2 * LABEL_MARGIN);
    expect(label.x).toBeCloseTo((fp.minX + fp.maxX) / 2);
    expect(label.y).toBeCloseTo((fp.minZ + fp.maxZ) / 2);
  });
});

describe("changeMarkRacks (hall-polish task 15.5, Req 16.4)", () => {
  // Six Racks of 40 Equipment items each: 240 items.
  const racks = Array.from({ length: 6 }, (_, r) => ({
    id: `rack-${r + 1}`,
    position: r + 1,
    slotCount: 40,
    placements: Array.from(
      { length: 40 },
      (_, s) => [ek(`host-${r}-${s}`), s + 1, 1] as [EntityKey, number, number],
    ),
  }));
  const state = fromLayoutAndState(fixedHallResponse([{ id: "row-1", racks }]));
  const geometry = placeHall(state.layout);
  /** The first `n` items, Rack by Rack. */
  const firstItems = (n: number) =>
    racks.flatMap((rack) => rack.placements.map(([key]) => key)).slice(0, n);

  it("marks no Rack for at most 200 changes, which all get the Change_Pulse", () => {
    expect(changeMarkRacks(state, geometry, firstItems(200)).size).toBe(0);
  });

  it("above 200 changes, marks each Rack that holds a changed item, and only those", () => {
    // 201 items fill Racks 1 to 5 and take one item of Rack 6.
    expect(changeMarkRacks(state, geometry, firstItems(201))).toEqual(
      new Set(["rack-1", "rack-2", "rack-3", "rack-4", "rack-5", "rack-6"] as RackId[]),
    );
    // 201 items from Racks 1 to 5 and one unplaced key: Rack 6 stays unmarked.
    const changed = [...firstItems(200), ek("not-placed")];
    expect(changeMarkRacks(state, geometry, changed)).toEqual(
      new Set(["rack-1", "rack-2", "rack-3", "rack-4", "rack-5"] as RackId[]),
    );
  });
});
