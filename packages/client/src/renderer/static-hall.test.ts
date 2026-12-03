// @vitest-environment happy-dom
//
// Unit tests of the Rack tops of the Overhead_View in the static hall (hall-polish tasks.md, task
// 42.7; Requirement 28, criteria 11 and 12): `overheadTops` follows `overheadView()` at each frame,
// and the Rack tops of a Row of the Regional_Block carry the neutral `rackTop` tone of
// `REGIONAL_BLOCK_TINT`. The glyph atlases are atlases without glyphs, so no canvas is needed.
import { DataTexture, InstancedMesh, type Object3D, Scene } from "three";
import { describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { vec3 } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { REGIONAL_BLOCK_TINT } from "../render-model/block-tint.js";
import { hallCamera } from "./camera.js";
import type { GlyphAtlas } from "./glyph-atlas.js";
import { srgbHexToLinear } from "./glyph-layout.js";
import type { FrameContext } from "./hall-renderer.js";
import { StaticHallLayer } from "./static-hall.js";

function emptyAtlas(): GlyphAtlas {
  const texture = new DataTexture(new Uint8Array(1), 1, 1);
  return {
    layout: { fontSize: 32, width: 1, height: 1, glyphs: new Map() },
    texture,
    edge: 0.75,
    dispose: () => texture.dispose(),
  };
}

function setup() {
  let overhead = false;
  const layer = new StaticHallLayer({
    scene: new Scene(),
    glyphs: { medium: emptyAtlas(), bold: emptyAtlas(), mono: emptyAtlas() },
    reducedMotion: () => false,
    registry: buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry,
    declarations: () => [],
    overheadView: () => overhead,
  });
  const { state, geometry } = fixedHall([
    {
      id: "c1:region-1/row-7",
      availabilityZone: null,
      racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [] }],
    },
  ]);
  layer.setHall(geometry, state);
  const frame: FrameContext = {
    camera: hallCamera({ position: vec3(0, 30, 0), heading: 0, pitch: -Math.PI / 3 }, 16 / 9, null),
    time: 0,
    delta: 16,
    reducedDetail: false,
  };
  return {
    layer,
    update: (on: boolean) => {
      overhead = on;
      layer.update(frame);
    },
  };
}

describe("StaticHallLayer Rack tops (task 42.7)", () => {
  it("sets overheadTops from overheadView() at each frame", () => {
    const { layer, update } = setup();
    update(false);
    expect(layer.overheadTops).toBe(false);
    update(true);
    expect(layer.overheadTops).toBe(true);
    update(false);
    expect(layer.overheadTops).toBe(false);
  });

  it("gives the Rack tops of a Regional_Block Row the rackTop tone of REGIONAL_BLOCK_TINT", () => {
    const { layer } = setup();
    const meshes: InstancedMesh[] = [];
    layer.object.traverse((o: Object3D) => {
      if (o instanceof InstancedMesh && o.geometry.getAttribute("topColour") !== undefined) {
        meshes.push(o);
      }
    });
    expect(meshes.length).toBeGreaterThan(0);
    const [r, g, b] = srgbHexToLinear(REGIONAL_BLOCK_TINT.rackTop);
    let toned = 0;
    for (const mesh of meshes) {
      const tops = mesh.geometry.getAttribute("topColour");
      for (let i = 0; i < mesh.count; i += 1) {
        const top = [tops.getX(i), tops.getY(i), tops.getZ(i)];
        const own = mesh.instanceColor;
        const isTone =
          Math.abs((top[0] ?? 0) - r) < 1e-6 &&
          Math.abs((top[1] ?? 0) - g) < 1e-6 &&
          Math.abs((top[2] ?? 0) - b) < 1e-6;
        if (isTone) toned += 1;
        // Every other box keeps its own frame tint.
        else if (own !== null) expect(top).toEqual([own.getX(i), own.getY(i), own.getZ(i)]);
      }
    }
    // The top cap of the one Rack, the only box whose top face lies at the Rack height (the side
    // panels end under it).
    expect(toned).toBe(1);
  });
});
