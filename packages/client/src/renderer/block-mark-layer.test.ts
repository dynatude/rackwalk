// Unit tests of the block-mark layer (hall-polish tasks.md, task 41.9; Requirement 28, criteria 2
// and 9): the strip and floor-name meshes take no pick, carry the depth and order settings of
// task 41.5, and are rebuilt when the geometry is placed again.
import {
  DataTexture,
  type Intersection,
  type Mesh,
  type Object3D,
  Raycaster,
  Scene,
  type ShaderMaterial,
  Vector3,
} from "three";
import { describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { RACK_HEIGHT } from "../geometry/place-hall.js";
import { NAME_MIN_WIDTH_SCALE, RACK_TOP_NAME_EM } from "../render-model/block-marks.js";
import { REGIONAL_BLOCK_TINT } from "../render-model/block-tint.js";
import {
  BLOCK_MARK_AA_MARGIN,
  BLOCK_MARK_LIFT,
  BLOCK_MARK_POLYGON_OFFSET,
  BLOCK_MARK_RENDER_ORDER,
  BLOCK_NAME_LIFT,
  BLOCK_NAME_POLYGON_OFFSET,
  BLOCK_NAME_RENDER_ORDER,
  BlockMarkLayer,
  RACK_TOP_TEXT_LIFT,
  RACK_TOP_TEXT_POLYGON_OFFSET,
  RACK_TOP_TEXT_RENDER_ORDER,
} from "./block-mark-layer.js";
import { hallCamera } from "./camera.js";
import type { GlyphAtlas } from "./glyph-atlas.js";
import type { FrameContext } from "./hall-renderer.js";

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

/** Rows in `zones.length` Availability_Zones, one Row each. */
function hall(zones: readonly string[]) {
  return fixedHall(
    zones.map((zone, i) => ({
      id: `row-${i + 1}`,
      availabilityZone: zone,
      racks: [rack(`rack-${i + 1}`)],
    })),
  ).geometry;
}

function setup() {
  const scene = new Scene();
  let dirty = 0;
  const layer = new BlockMarkLayer({
    scene,
    glyphs: { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() },
    markDirty: () => {
      dirty += 1;
    },
  });
  return { scene, layer, dirtyCount: () => dirty };
}

/** The object and every descendant. */
function tree(object: Object3D): Object3D[] {
  const all: Object3D[] = [];
  object.traverse((o) => all.push(o));
  return all;
}

describe("BlockMarkLayer", () => {
  it("takes no pick: every mesh has an empty raycast and is marked as a block mark", () => {
    const { layer } = setup();
    const geometry = hall(["az-1", "az-2"]);
    layer.setHall(geometry);
    const strips = layer.stripMesh;
    expect(strips).not.toBeNull();
    const objects = [...tree(strips as Object3D), ...tree(layer.nameObject)];
    const f = geometry.decoration.floor.rect;
    const centre = new Vector3((f.minX + f.maxX) / 2, 1, (f.minZ + f.maxZ) / 2);
    const raycaster = new Raycaster(centre, new Vector3(0, -1, 0));
    for (const object of objects) {
      expect(object.userData.rwBlockMark).toBe(true);
      const hits: Intersection[] = [];
      object.raycast(raycaster, hits);
      expect(hits).toEqual([]);
    }
    expect(raycaster.intersectObjects(objects, true)).toEqual([]);
  });

  it("lifts the strips and names and sets depth writes, polygon offsets, and render order", () => {
    const { layer } = setup();
    layer.setHall(hall(["az-1"]));
    const strips = layer.stripMesh;
    if (strips === null) throw new Error("no strips");
    const material = strips.material as ShaderMaterial;
    expect(material.depthWrite).toBe(false);
    expect(material.transparent).toBe(true);
    expect(material.polygonOffset).toBe(true);
    expect(material.polygonOffsetFactor).toBe(BLOCK_MARK_POLYGON_OFFSET);
    expect(material.polygonOffsetUnits).toBe(BLOCK_MARK_POLYGON_OFFSET);
    expect(BLOCK_MARK_POLYGON_OFFSET).toBe(-1);
    expect(strips.renderOrder).toBe(BLOCK_MARK_RENDER_ORDER);
    expect(BLOCK_MARK_RENDER_ORDER).toBeGreaterThan(0);

    // Every instance sits at the lift, widened by the margin over its strip rect.
    const matrices = strips.instanceMatrix.array;
    const rects = strips.geometry.getAttribute("stripRect");
    expect(rects.count).toBe(strips.count);
    for (let i = 0; i < strips.count; i += 1) {
      expect(matrices[i * 16 + 13]).toBeCloseTo(BLOCK_MARK_LIFT, 9);
      const width = rects.getZ(i) - rects.getX(i) + 2 * BLOCK_MARK_AA_MARGIN;
      const depth = rects.getW(i) - rects.getY(i) + 2 * BLOCK_MARK_AA_MARGIN;
      expect(matrices[i * 16]).toBeCloseTo(width, 5);
      expect(matrices[i * 16 + 10]).toBeCloseTo(depth, 5);
    }

    expect(layer.names.length).toBeGreaterThan(0);
    for (const name of layer.names) expect(name.label.frame.center.y).toBe(BLOCK_NAME_LIFT);
    expect(BLOCK_NAME_LIFT).toBeGreaterThan(BLOCK_MARK_LIFT);
    const nameMeshes = tree(layer.nameObject).filter((o): o is Mesh => (o as Mesh).isMesh === true);
    expect(nameMeshes.length).toBeGreaterThan(0);
    for (const object of tree(layer.nameObject)) {
      expect(object.renderOrder).toBe(BLOCK_NAME_RENDER_ORDER);
    }
    expect(BLOCK_NAME_RENDER_ORDER).toBeGreaterThan(BLOCK_MARK_RENDER_ORDER);
    for (const mesh of nameMeshes) {
      const m = mesh.material as ShaderMaterial;
      expect(m.depthWrite).toBe(false);
      expect(m.polygonOffset).toBe(true);
      expect(m.polygonOffsetFactor).toBe(-BLOCK_NAME_POLYGON_OFFSET);
      expect(m.polygonOffsetUnits).toBe(-BLOCK_NAME_POLYGON_OFFSET);
    }
  });

  it("rebuilds the instances when the geometry is placed again, and clears them for null", () => {
    const { scene, layer, dirtyCount } = setup();
    layer.setHall(hall(["az-1"]));
    const first = layer.stripMesh;
    if (first === null) throw new Error("no strips");
    const firstCount = first.count;
    const firstNames = layer.names.length;
    const before = dirtyCount();

    layer.setHall(hall(["az-1", "az-2", "az-3"]));
    const second = layer.stripMesh;
    if (second === null) throw new Error("no strips");
    expect(second).not.toBe(first);
    expect(scene.children).toContain(second);
    expect(scene.children).not.toContain(first);
    expect(second.count).toBeGreaterThan(firstCount);
    expect(layer.names.length).toBeGreaterThan(firstNames);
    expect(dirtyCount()).toBe(before + 1);

    layer.setHall(null);
    expect(layer.stripMesh).toBeNull();
    expect(layer.names).toEqual([]);
    expect(scene.children).not.toContain(second);
    expect(scene.children).toContain(layer.nameObject);
  });
});

describe("BlockMarkLayer Rack-top texts (task 42.3)", () => {
  function overheadSetup() {
    const scene = new Scene();
    let overhead = false;
    const layer = new BlockMarkLayer({
      scene,
      glyphs: { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() },
      overheadView: () => overhead,
    });
    const frame = (): FrameContext => ({
      camera: hallCamera(
        { position: { x: 0, y: 12, z: 0 }, heading: 0, pitch: -Math.PI / 2 },
        16 / 9,
        null,
      ),
      time: 0,
      delta: 0,
      reducedDetail: false,
    });
    return {
      scene,
      layer,
      frame,
      setOverhead: (on: boolean) => {
        overhead = on;
      },
    };
  }

  it("lifts two texts per Row above the top face and draws them only in the Overhead_View", () => {
    const { scene, layer, frame, setOverhead } = overheadSetup();
    layer.setHall(hall(["az-1", "az-2"]));
    expect(scene.children).toContain(layer.rackTopObject);
    expect(layer.rackTopTexts).toHaveLength(4);
    for (const { label } of layer.rackTopTexts) {
      expect(label.frame.center.y).toBeCloseTo(RACK_HEIGHT + RACK_TOP_TEXT_LIFT, 9);
      expect(label.weight).toBe("bold");
    }
    expect(RACK_TOP_TEXT_LIFT).toBe(0.002);

    layer.update(frame());
    expect(layer.rackTopObject.visible).toBe(false);
    setOverhead(true);
    layer.update(frame());
    expect(layer.rackTopObject.visible).toBe(true);
    setOverhead(false);
    layer.update(frame());
    expect(layer.rackTopObject.visible).toBe(false);
  });

  it("takes no pick and carries polygon offset 2 without depth writes", () => {
    const { layer } = overheadSetup();
    layer.setHall(hall(["az-1"]));
    layer.setOverheadView(true);
    const objects = tree(layer.rackTopObject);
    const raycaster = new Raycaster(new Vector3(0, 10, 0), new Vector3(0, -1, 0));
    for (const object of objects) {
      expect(object.userData.rwBlockMark).toBe(true);
      expect(object.renderOrder).toBe(RACK_TOP_TEXT_RENDER_ORDER);
      const hits: Intersection[] = [];
      object.raycast(raycaster, hits);
      expect(hits).toEqual([]);
    }
    const meshes = objects.filter((o): o is Mesh => (o as Mesh).isMesh === true);
    expect(meshes.length).toBeGreaterThan(0);
    for (const mesh of meshes) {
      const m = mesh.material as ShaderMaterial;
      expect(m.transparent).toBe(true);
      expect(m.depthWrite).toBe(false);
      expect(m.polygonOffset).toBe(true);
      expect(m.polygonOffsetFactor).toBe(-RACK_TOP_TEXT_POLYGON_OFFSET);
    }
    expect(RACK_TOP_TEXT_POLYGON_OFFSET).toBe(2);

    layer.setHall(null);
    expect(layer.rackTopTexts).toEqual([]);
  });
});

describe("BlockMarkLayer Rack-top texts of the Regional_Block and of short Rows (task 42.7)", () => {
  const TEXT = "row-7 · No Availability Zone";

  /** A Bold atlas whose every glyph of `TEXT` is 0.5 em wide with an advance of 0.6 em. */
  function measuredAtlas(): GlyphAtlas {
    const texture = new DataTexture(new Uint8Array(1), 1, 1);
    const glyphs = new Map(
      [...new Set(TEXT)].map((ch) => [
        ch,
        { x: 0, y: 0, width: 16, height: 24, left: 1, top: 20, advance: 19.2, empty: false },
      ]),
    );
    return {
      layout: { fontSize: 32, width: 32, height: 32, glyphs },
      texture,
      edge: 0.75,
      dispose: () => texture.dispose(),
    };
  }

  function regionalLayer(rackCount: number) {
    const layer = new BlockMarkLayer({
      scene: new Scene(),
      glyphs: { medium: emptyAtlas(), bold: measuredAtlas(), mono: emptyAtlas() },
    });
    const racks = Array.from({ length: rackCount }, (_, i) => ({
      ...rack(`rack-${i + 1}`),
      position: i + 1,
    }));
    layer.setHall(
      fixedHall([{ id: "c1:region-1/row-7", availabilityZone: null, racks }], {
        racksPerRow: Math.max(rackCount, 1),
      }).geometry,
    );
    return layer;
  }

  it("names a Row of the Regional_Block `row-7 · No Availability Zone` in its name tone", () => {
    const texts = regionalLayer(20).rackTopTexts;
    expect(texts).toHaveLength(2);
    for (const { label } of texts) {
      expect(label.text).toBe(TEXT);
      expect(label.color).toBe(REGIONAL_BLOCK_TINT.name);
      // The long Row leaves room for the full text.
      expect(label.widthScale ?? 1).toBe(1);
      expect(label.height).toBe(RACK_TOP_NAME_EM);
    }
  });

  it("narrows the text of a Row of one Rack to 0.6 and lowers its em height", () => {
    const texts = regionalLayer(1).rackTopTexts;
    expect(texts).toHaveLength(2);
    for (const { label } of texts) {
      expect(label.widthScale).toBe(NAME_MIN_WIDTH_SCALE);
      expect(NAME_MIN_WIDTH_SCALE).toBe(0.6);
      expect(label.height).toBeLessThan(RACK_TOP_NAME_EM);
      expect(label.height).toBeGreaterThan(0);
    }
  });
});
