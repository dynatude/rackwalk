import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type KindName,
} from "@rackwalk/contract";
import { Box3, type BufferAttribute, DataTexture, Scene } from "three";
import { describe, expect, it } from "vitest";
import { cameraAt } from "../../test/support/arb/geometry.js";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { COMPUTE_THREE_PART } from "../extensions/compute/three-appearances.js";
import { vec3 } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { CRITICAL_BLINK_PERIOD_MS } from "../render-model/equipment-instances.js";
import { HEALTH_ICON_SHAPES } from "../render-model/health-icons.js";
import { createHealthIconGeometry, EquipmentLayer } from "./equipment-layer.js";
import type { GlyphAtlas } from "./glyph-atlas.js";
import type { FrameContext } from "./hall-renderer.js";

const host = "c1:host-1" as EntityKey;
const vm = "c1:vm-1" as EntityKey;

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

const DECLARATIONS: ExtensionDeclarationPublic[] = [
  {
    name: "Compute",
    entityKinds: [],
    equipmentKinds: [
      { name: COMPUTE_KINDS.hostServer, height: 1, appearanceId: "compute-host-server" },
      { name: COMPUTE_KINDS.vmServer, height: 1, appearanceId: "compute-vm-server" },
    ],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    operations: [],
  },
];

function setup(reducedMotion = false) {
  const { state, geometry } = fixedHall([
    {
      id: "row-1",
      racks: [
        {
          id: "rack-1",
          position: 1,
          slotCount: 20,
          placements: [
            [host, 16, 1],
            [vm, 17, 1],
          ],
        },
      ],
    },
  ]);
  for (const [key, kind] of [
    [host, COMPUTE_KINDS.hostServer],
    [vm, COMPUTE_KINDS.vmServer],
  ] as const) {
    const placement = state.placements.get(key);
    if (placement !== undefined) placement.equipmentKind = kind as KindName;
    const equipment = geometry.equipment.get(key);
    if (equipment !== undefined) equipment.equipmentKind = kind as KindName;
  }
  state.health.equipment = { [vm]: { state: "Critical", reason: { inputs: [] } } };
  const scene = new Scene();
  const layer = new EquipmentLayer({
    scene,
    glyphs: emptyAtlas(),
    registry: buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry,
    threeParts: [COMPUTE_THREE_PART],
    reducedMotion: () => reducedMotion,
  });
  layer.setHall({ state, geometry, declarations: DECLARATIONS });
  return { layer, scene, state };
}

function frame(time: number): FrameContext {
  return { camera: cameraAt(vec3(1.5, 1.6, 0.2), 0), time, delta: 16, reducedDetail: false };
}

/** The drawn instance counts of every mesh in the layer, by mesh order. */
function counts(layer: EquipmentLayer): number[] {
  const out: number[] = [];
  layer.object.traverse((o) => {
    if ("count" in o && typeof o.count === "number" && "isInstancedMesh" in o) out.push(o.count);
  });
  return out;
}

describe("EquipmentLayer", () => {
  it("adds itself to the scene and draws the shown faces of the open Data_Hall", () => {
    const { layer, scene } = setup();
    expect(scene.children).toContain(layer.object);
    expect(counts(layer).every((c) => c === 0)).toBe(true);
    layer.update(frame(0));
    // Two front plates, one steady and one blinking Status_LED, two icons, and one hatch band;
    // the VM reports no Power_State, so its Power_Indicator is the text "?", not a shape.
    expect(counts(layer).reduce((a, b) => a + b, 0)).toBe(7);
    layer.dispose();
    expect(scene.children).not.toContain(layer.object);
  });

  it("blinks the Critical Status_LEDs once per second unless reduced motion is requested", () => {
    const blinking = (layer: EquipmentLayer) => {
      const lit: boolean[] = [];
      for (const time of [0, CRITICAL_BLINK_PERIOD_MS / 2, CRITICAL_BLINK_PERIOD_MS]) {
        layer.update(frame(time));
        let visible = false;
        layer.object.traverse((o) => {
          if ("isInstancedMesh" in o && "count" in o && o.count === 1 && !o.visible) visible = true;
        });
        lit.push(!visible);
      }
      return lit;
    };
    expect(blinking(setup(false).layer)).toEqual([true, false, true]);
    expect(blinking(setup(true).layer)).toEqual([true, true, true]);
  });

  it("rebuilds only the named Equipment items of a change set", () => {
    const { layer, state } = setup();
    layer.update(frame(0));
    const vmBefore = layer.instances.get(vm);
    const hostBefore = layer.instances.get(host);
    state.health.equipment = {};
    expect(layer.rebuild([host])).toEqual([host]);
    expect(layer.instances.get(vm)).toBe(vmBefore);
    expect(layer.instances.get(host)).not.toBe(hostBefore);
  });
});

describe("createHealthIconGeometry", () => {
  it("gives each Health_State icon its own flat shape within the unit square", () => {
    const vertexCounts = new Set<number>();
    for (const shape of HEALTH_ICON_SHAPES) {
      const geometry = createHealthIconGeometry(shape);
      const position = geometry.getAttribute("position") as BufferAttribute;
      const box = new Box3().setFromBufferAttribute(position);
      expect(Math.max(-box.min.x, box.max.x, -box.min.y, box.max.y)).toBeLessThanOrEqual(0.52);
      vertexCounts.add(position.count);
      geometry.dispose();
    }
    expect(vertexCounts.size).toBe(HEALTH_ICON_SHAPES.length);
  });
});
