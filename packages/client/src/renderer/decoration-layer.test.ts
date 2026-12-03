// Unit tests of the decoration layer (hall-polish tasks.md, tasks 13.2 and 13.4; Requirement 1,
// criterion 6; Requirement 5, criteria 1 and 2): the floor tile pieces and their tints, the
// perforation switch, and that no Decoration mesh takes a pick.
import {
  DataTexture,
  type InstancedMesh,
  Raycaster,
  Scene,
  type ShaderMaterial,
  Vector3,
} from "three";
import { describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { AISLE_SIGN_HEIGHT, type Decoration } from "../geometry/place-hall.js";
import { rect } from "../geometry/vec.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import { plexBoldMeasure } from "../render-model/static-hall.js";
import {
  AISLE_SIGN_MARGIN,
  AISLE_SIGN_ROWS_EM_HEIGHT,
  AISLE_SIGN_TITLE_EM_HEIGHT,
  AISLE_SIGN_ZONE_EM_HEIGHT,
  aisleSignLabels,
  DecorationLayer,
  doorwayBoxes,
  floorTileInstances,
} from "./decoration-layer.js";
import type { GlyphAtlas } from "./glyph-atlas.js";

/** An atlas without glyphs: labels lay out to no quads, so no canvas is needed. */
function emptyAtlas(): GlyphAtlas {
  const texture = new DataTexture(new Uint8Array(1), 1, 1);
  return {
    layout: { fontSize: 32, width: 1, height: 1, glyphs: new Map() },
    texture,
    edge: 0.75,
    dispose: () => texture.dispose(),
  };
}

const rack = (id: string) => ({ id, position: 1, slotCount: 20, placements: [] });

/** Two Rows, so the hall has Cold_Aisles and Hot_Aisles between and beside them. */
function twoRowHall() {
  return fixedHall([
    { id: "row-1", racks: [rack("rack-1")] },
    { id: "row-2", racks: [rack("rack-2")] },
  ]);
}

describe("floorTileInstances", () => {
  const base = twoRowHall().geometry.decoration;
  const decoration: Decoration = {
    ...base,
    floor: { ...base.floor, rect: rect(0, 0, 1.2, 1.2), tileSize: 0.6 },
    temperatureAisles: [
      {
        ...(base.temperatureAisles[0] as Decoration["temperatureAisles"][number]),
        kind: "cold",
        pattern: "perforated",
        rect: rect(0, 0, 1.2, 0.3),
      },
      {
        ...(base.temperatureAisles[0] as Decoration["temperatureAisles"][number]),
        kind: "hot",
        pattern: "plain",
        rect: rect(0, 0.9, 1.2, 1.2),
      },
    ],
  };

  it("splits tiles at aisle edges and tints each piece by the aisle it lies in", () => {
    const tiles = floorTileInstances(decoration);
    // Four 0.6 m tiles, each cut once by an aisle edge at z = 0.3 or z = 0.9.
    expect(tiles).toHaveLength(8);
    const area = tiles.reduce(
      (sum, t) => sum + (t.rect.maxX - t.rect.minX) * (t.rect.maxZ - t.rect.minZ),
      0,
    );
    expect(area).toBeCloseTo(1.44, 9);
    const cold = tiles.filter((t) => t.color === HALL_COLOURS.coldAisle);
    const hot = tiles.filter((t) => t.color === HALL_COLOURS.hotAisle);
    const plain = tiles.filter((t) => t.color === HALL_COLOURS.floorTile);
    expect([cold.length, hot.length, plain.length]).toEqual([2, 2, 4]);
    expect(cold.every((t) => t.perforated && t.rect.maxZ <= 0.3)).toBe(true);
    expect(hot.every((t) => !t.perforated && t.rect.minZ >= 0.9)).toBe(true);
    expect(plain.every((t) => !t.perforated)).toBe(true);
  });

  // hall-polish task 47.4 (Requirement 5, criteria 2 and 3): the floor of a Block_Aisle is
  // neither a Cold_Aisle nor a Hot_Aisle, so it stays the plain tile.
  it("keeps each Block_Aisle floor piece the plain tile without a tint or perforation", () => {
    const zoned = fixedHall([
      { id: "row-1", availabilityZone: "az-1", racks: [rack("rack-1")] },
      { id: "row-2", availabilityZone: "az-1", racks: [rack("rack-2")] },
      { id: "row-3", availabilityZone: "az-2", racks: [rack("rack-3")] },
      { id: "row-4", availabilityZone: "az-2", racks: [rack("rack-4")] },
    ]).geometry;
    const blockAisle = zoned.blockAisles[0];
    if (blockAisle === undefined) throw new Error("no Block_Aisle");
    const tiles = floorTileInstances(zoned.decoration);
    const inBlockAisle = tiles.filter((t) => {
      const cx = (t.rect.minX + t.rect.maxX) / 2;
      const cz = (t.rect.minZ + t.rect.maxZ) / 2;
      const r = blockAisle.rect;
      return cx > r.minX && cx < r.maxX && cz > r.minZ && cz < r.maxZ;
    });
    expect(inBlockAisle.length).toBeGreaterThan(0);
    for (const t of inBlockAisle) {
      expect(t.color).toBe(HALL_COLOURS.floorTile);
      expect(t.perforated).toBe(false);
    }
  });

  it("gives no tiles for a floor without area", () => {
    const empty = { ...decoration, floor: { ...decoration.floor, rect: rect(0, 0, 0, 1) } };
    expect(floorTileInstances(empty)).toEqual([]);
  });
});

// hall-polish task 64.1 (Requirement 5, criterion 4; Requirement 41, criteria 4 and 5).
describe("aisleSignLabels", () => {
  const signs = fixedHall([
    { id: "row-1", availabilityZone: "2", racks: [rack("rack-1")] },
    { id: "row-2", availabilityZone: "2", racks: [rack("rack-2")] },
    { id: "row-3", availabilityZone: "2", racks: [rack("rack-3")] },
    { id: "row-4", availabilityZone: "2", racks: [rack("rack-4")] },
  ]).geometry.decoration.aisleSigns;

  it("writes the title, the Zone_Label once, and the Short_Row_Names, top to bottom, on the plate", () => {
    expect(signs.length).toBeGreaterThan(0);
    for (const sign of signs) {
      expect(sign.zoneLabel).toBe("region-1 zone 2");
      const { face } = sign;
      expect(face.height).toBeCloseTo(AISLE_SIGN_HEIGHT, 9);
      const labels = aisleSignLabels(sign, plexBoldMeasure);
      expect(labels.map((l) => l.text)).toEqual([
        sign.title,
        "region-1 zone 2",
        `${sign.rowNames[0]} / ${sign.rowNames[1]}`,
      ]);
      expect(labels.map((l) => l.height)).toEqual([
        AISLE_SIGN_TITLE_EM_HEIGHT,
        AISLE_SIGN_ZONE_EM_HEIGHT,
        AISLE_SIGN_ROWS_EM_HEIGHT,
      ]);
      expect(AISLE_SIGN_ZONE_EM_HEIGHT).toBe(0.07);
      expect(AISLE_SIGN_ROWS_EM_HEIGHT).toBe(0.07);
      const rises = labels.map((l) => l.frame.center.y - face.center.y);
      labels.forEach((label, i) => {
        const rise = rises[i] ?? 0;
        expect(rise + label.height / 2).toBeLessThanOrEqual(
          face.height / 2 - AISLE_SIGN_MARGIN + 1e-9,
        );
        expect(rise - label.height / 2).toBeGreaterThanOrEqual(
          -face.height / 2 + AISLE_SIGN_MARGIN - 1e-9,
        );
        const below = labels[i + 1];
        if (below !== undefined) {
          expect(rise - label.height / 2).toBeGreaterThan((rises[i + 1] ?? 0) + below.height / 2);
        }
      });
    }
  });

  it("shrinks a long Zone_Label down to 50 mm and then cuts it at its start", () => {
    const sign = signs[0];
    if (sign === undefined) throw new Error("no aisle sign");
    const long = { ...sign, zoneLabel: "x".repeat(200) };
    const zone = aisleSignLabels(long, plexBoldMeasure)[1];
    expect(zone?.height).toBe(0.05);
    expect(zone?.text.startsWith("\u2026")).toBe(true);
    expect(zone?.text.endsWith("x")).toBe(true);
  });
});

describe("DecorationLayer", () => {
  function setup() {
    const scene = new Scene();
    const layer = new DecorationLayer({
      scene,
      glyphs: { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() },
    });
    const { geometry } = twoRowHall();
    layer.setHall(geometry);
    return { scene, layer, geometry };
  }

  it("takes no pick: every mesh has an empty raycast and is marked as Decoration", () => {
    const { layer, geometry } = setup();
    // Floor, boxes, ceiling, Light_Fixtures, and the Free_Rack_Position outlines (task 53.3).
    expect(layer.meshes).toHaveLength(5);
    for (const mesh of layer.meshes) expect(mesh.userData.rwDecoration).toBe(true);
    // A ray straight down onto the middle of the floor, and one along the floor into a wall.
    const f = geometry.decoration.floor.rect;
    const cx = (f.minX + f.maxX) / 2;
    const cz = (f.minZ + f.maxZ) / 2;
    for (const [origin, direction] of [
      [new Vector3(cx, 2, cz), new Vector3(0, -1, 0)],
      [new Vector3(cx, 1, cz), new Vector3(1, 0, 0)],
      [new Vector3(cx, 1, cz), new Vector3(0, 1, 0)],
    ] as const) {
      const ray = new Raycaster(origin, direction);
      expect(ray.intersectObjects([...layer.meshes], false)).toEqual([]);
    }
  });

  it("switches the Cold_Aisle perforation on and off", () => {
    const { layer } = setup();
    const floor = layer.meshes[0];
    if (floor === undefined) throw new Error("no floor mesh");
    const material = floor.material as ShaderMaterial;
    const perforation = () => material.uniforms.perforation?.value;
    expect(perforation()).toBe(1);
    layer.setPerforation(false);
    expect(perforation()).toBe(0);
    layer.setPerforation(true);
    expect(perforation()).toBe(1);
  });

  // hall-polish task 19.13 (Requirement 5, criterion 12): the meshes are floor, boxes, ceiling,
  // and Light_Fixtures, in that order, then the Free_Rack_Position outlines (task 53.3).
  it("leaves out the ceiling and the Light_Fixtures in the Overhead_View, and keeps the rest", () => {
    const { layer, geometry } = setup();
    const visible = () => layer.meshes.map((mesh) => mesh.visible);
    expect(visible()).toEqual([true, true, true, true, true]);
    layer.setOverheadView(true);
    expect(visible()).toEqual([true, true, false, false, true]);
    // A new hall built while the Overhead_View is active is built without them too.
    layer.setHall(geometry);
    expect(visible()).toEqual([true, true, false, false, true]);
    layer.setOverheadView(false);
    expect(visible()).toEqual([true, true, true, true, true]);
  });

  // hall-polish task 21.3 (Requirement 10, criterion 6): the door opens during the
  // Arrival_Transition. The meshes are floor, boxes, ceiling, and Light_Fixtures.
  it("cuts the doorway and slides the door open with setDoorOpen, and closes it at 0", () => {
    const { layer } = setup();
    const boxes = layer.meshes[1] as InstancedMesh;
    const closed = boxes.count;
    const matrices = () => Array.from(boxes.instanceMatrix.array.slice(0, closed * 16));
    const before = matrices();
    layer.setDoorOpen(0.5);
    expect(layer.doorOpen).toBe(0.5);
    // The right part of the near wall and the lintel join the boxes.
    expect(boxes.count).toBe(closed + 2);
    expect(matrices()).not.toEqual(before);
    layer.setDoorOpen(0);
    expect(boxes.count).toBe(closed);
    expect(matrices()).toEqual(before);
    // An out-of-range amount is held to 0 to 1.
    layer.setDoorOpen(7);
    expect(layer.doorOpen).toBe(1);
  });

  it("leaves a doorway through the near wall as wide and as high as the door", () => {
    const { decoration } = twoRowHall().geometry;
    const { box } = decoration.door;
    const wall = decoration.walls[0];
    const cut = doorwayBoxes(decoration, 1);
    const right = (b: { center: { x: number }; size: { x: number } }) => b.center.x + b.size.x / 2;
    const left = (b: { center: { x: number }; size: { x: number } }) => b.center.x - b.size.x / 2;
    expect(right(cut.left)).toBeCloseTo(box.min.x, 9);
    expect(left(cut.right)).toBeCloseTo(box.max.x, 9);
    expect(cut.lintel.center.y - cut.lintel.size.y / 2).toBeCloseTo(box.max.y, 9);
    // Fully open, the door stands one door width aside and reaches through the whole wall.
    expect(left(cut.door)).toBeCloseTo(box.max.x, 9);
    expect(cut.door.center.z - cut.door.size.z / 2).toBeLessThan(wall.min.z);
    expect(cut.door.center.z + cut.door.size.z / 2).toBeGreaterThan(wall.max.z);
    // Closed, it fills the doorway.
    expect(left(doorwayBoxes(decoration, 0).door)).toBeCloseTo(box.min.x, 9);
  });

  it("clears its meshes for no Data_Hall and leaves the scene on dispose", () => {
    const { scene, layer } = setup();
    layer.setHall(null);
    expect(layer.meshes).toEqual([]);
    layer.dispose();
    expect(scene.children).not.toContain(layer.object);
  });
});
