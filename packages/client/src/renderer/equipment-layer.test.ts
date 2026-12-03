import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type KindName,
  type OperationId,
  type RackId,
} from "@rackwalk/contract";
import {
  Box3,
  type BufferAttribute,
  DataTexture,
  InstancedMesh,
  type MeshBasicMaterial,
  Scene,
  type ShaderMaterial,
} from "three";
import { describe, expect, it } from "vitest";
import { cameraAt } from "../../test/support/arb/geometry.js";
import { fixedHall } from "../../test/support/fixed-hall.js";
import {
  COMPUTE_CLIENT_PART,
  HOST_SERVER_APPEARANCE,
  VM_SERVER_APPEARANCE,
} from "../extensions/compute/appearances.js";
import { COMPUTE_THREE_PART } from "../extensions/compute/three-appearances.js";
import { vec3 } from "../geometry/vec.js";
import type { PendingOverlay } from "../operations/operations-api.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { AVAILABILITY_ZONE_TINTS, type ResolvedColorBy } from "../render-model/color-by.js";
import { CRITICAL_BLINK_PERIOD_MS } from "../render-model/equipment-instances.js";
import { faceDesignKey } from "../render-model/face-design.js";
import { HEALTH_ICON_SHAPES } from "../render-model/health-icons.js";
import { RING_COLOURS } from "../render-model/power-button.js";
import {
  createHealthIconGeometry,
  createRingSegmentsGeometry,
  EquipmentLayer,
  type EquipmentLayerOptions,
  INSTANCE_DIM_ATTRIBUTE,
  type PowerPress,
} from "./equipment-layer.js";
import { ACCENT_RECT_ATTRIBUTE, FACE_LAYER_ATTRIBUTE } from "./face-material.js";
import { buildFacePaint, type FacePaint, faceDesignsOf } from "./face-paint.js";
import { FACE_DETAIL_UNIFORMS } from "./face-shapes.js";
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

const ROWS: Parameters<typeof fixedHall>[0] = [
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
];

/** The camera: in the front aisle, 1.8 m to the -x side of the Rack, facing its front faces. */
const CAMERA_X = (() => {
  const rack = fixedHall(ROWS).geometry.racks.get("rack-1" as RackId);
  if (rack === undefined) throw new Error("rack-1 is not placed");
  return rack.frontFace.center.x - 1.8;
})();

function setup(
  reducedMotion = false,
  settings: { colorBy?: ResolvedColorBy } = {},
  facePaint?: FacePaint,
  extra: Partial<EquipmentLayerOptions> = {},
) {
  const { state, geometry } = fixedHall(ROWS);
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
    cullSettings: () => settings,
    ...(facePaint === undefined ? {} : { facePaint }),
    ...extra,
  });
  layer.setHall({ state, geometry, declarations: DECLARATIONS });
  return { layer, scene, state, settings };
}

/** Every instanced mesh of the layer. */
function meshes(layer: EquipmentLayer): InstancedMesh[] {
  const out: InstancedMesh[] = [];
  layer.object.traverse((o) => {
    if (o instanceof InstancedMesh) out.push(o);
  });
  return out;
}

function frame(time: number): FrameContext {
  return { camera: cameraAt(vec3(CAMERA_X, 1.6, 0.2), 0), time, delta: 16, reducedDetail: false };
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
    // Two front plates, two Status_LED bezel windows, one steady and one blinking Status_LED, two
    // icons, one hatch band, and a glow around each of the two Status_LEDs (hall-polish task 13.3);
    // the VM reports no Power_State, so its Power_Indicator is the text "?", not a shape. The
    // Quantity_Gauges (task 14.2) add the four outline bars of each gauge without a value to the
    // flat mesh: two on the Host_Server and four on the VM_Server, so 24 quads. The VM_Server's
    // Power_Button (task 62.4) adds its cap and its Dim ring.
    expect(counts(layer).reduce((a, b) => a + b, 0)).toBe(11 + 24 + 2);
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

  it("draws every plate of a face style in one mesh, each from its Face_Design layer (task 60.2)", () => {
    // Without a 2D canvas each design falls back to the plain face but keeps its own layers.
    const warnings: unknown[] = [];
    const paint = buildFacePaint(faceDesignsOf([COMPUTE_CLIENT_PART]), {
      logger: { warn: (message) => warnings.push(message) },
      createContext: () => null,
    });
    expect(warnings).toHaveLength(paint.layers.size);
    const { layer } = setup(false, {}, paint);
    expect(layer.facePaint).toBe(paint);
    layer.update(frame(0));
    // The drawn plate meshes: those that sample the shared Face_Design texture.
    const plates = meshes(layer).filter((m) => {
      const uniforms = (m.material as Partial<ShaderMaterial>).uniforms;
      return m.count > 0 && uniforms?.rwFaceMap?.value === paint.texture;
    });
    // The Host_Server and the VM_Server fronts share the `server` style: one mesh, one draw call.
    expect(plates).toHaveLength(1);
    const plate = plates[0] as InstancedMesh;
    expect(plate.count).toBe(2);
    const layers = plate.geometry.getAttribute(FACE_LAYER_ATTRIBUTE) as BufferAttribute;
    const expected = [HOST_SERVER_APPEARANCE.id, VM_SERVER_APPEARANCE.id].map(
      (id) => paint.layersOf(faceDesignKey(id)).colour,
    );
    expect([layers.getX(0), layers.getX(1)].sort()).toEqual([...expected].sort());
    expect(new Set(expected).size).toBe(2);
    // Only the VM_Server carries a Type_Accent, from the Name_Stem of its name (Req 35.6).
    const accents = plate.geometry.getAttribute(ACCENT_RECT_ATTRIBUTE) as BufferAttribute;
    const widths = [0, 1].map((i) => accents.getZ(i) - accents.getX(i));
    expect(widths.filter((w) => w > 0)).toHaveLength(1);
    // The Reduced_Detail branch follows the frame.
    layer.update({ ...frame(16), reducedDetail: true });
    expect(FACE_DETAIL_UNIFORMS.rwReducedDetail.value).toBe(1);
    layer.update(frame(32));
    expect(FACE_DETAIL_UNIFORMS.rwReducedDetail.value).toBe(0);
    layer.dispose();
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

  it("colours the plates by the Color_By render setting and keeps the Status_LEDs (task 14.2)", () => {
    const { layer, settings } = setup();
    layer.update(frame(0));
    const before = layer.instances.get(host);
    expect(before?.front.labelBacking).toBeUndefined();
    settings.colorBy = { kind: "availability-zone" };
    layer.update(frame(16));
    const after = layer.instances.get(host);
    // The fixed hall's Row holds an Availability_Zone, so its items take the first tint.
    expect(after?.front.plate.color).toBe(AVAILABILITY_ZONE_TINTS[0]);
    expect(after?.front.led.color).toBe(before?.front.led.color);
    settings.colorBy = { kind: "none" };
    layer.update(frame(32));
    expect(layer.instances.get(host)?.front.plate.color).toBe(before?.front.plate.color);
    layer.dispose();
  });

  it("gives every instanced shape mesh a per-instance dim factor of 1 (task 14.2)", () => {
    const { layer } = setup();
    layer.update(frame(0));
    // The shape meshes; the glyph quads of the text set carry `glyphUv` and no dim factor.
    const shapes = meshes(layer).filter((m) => m.geometry.getAttribute("glyphUv") === undefined);
    expect(shapes.length).toBeGreaterThan(0);
    for (const mesh of shapes) {
      const dim = mesh.geometry.getAttribute(INSTANCE_DIM_ATTRIBUTE) as BufferAttribute;
      expect(dim.count).toBeGreaterThanOrEqual(mesh.count);
      for (let i = 0; i < mesh.count; i++) expect(dim.getX(i)).toBe(1);
    }
    layer.dispose();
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

describe("EquipmentLayer Power_Button (task 62.4)", () => {
  /** The shown instanced meshes whose material colour is `hex`, with at least one instance. */
  const byMaterialColour = (layer: EquipmentLayer, hex: string) =>
    meshes(layer).filter((m) => {
      const material = m.material as { color?: { getHexString(): string } };
      return m.count > 0 && `#${material.color?.getHexString()}` === hex;
    });

  it("pulses a Pending ring of the overlay in four 250 ms levels, a frame only at each (Req 37.5)", () => {
    let pending: PendingOverlay = new Map();
    let reduced = false;
    const { layer } = setup(false, {}, undefined, {
      pending: () => pending,
      reducedMotion: () => reduced,
    });
    layer.update(frame(0));
    expect(layer.nextPulseStepAt()).toBeNull();
    // An accepted Operation's overlay makes the displayed Power_State Pending (Req 36.12, 36.13).
    pending = new Map([
      [
        "op-1" as OperationId,
        {
          operationId: "op-1" as OperationId,
          target: vm,
          stateField: "powerState",
          value: "Pending",
        },
      ],
    ]);
    layer.update(frame(10));
    expect(layer.instances.get(vm)?.front.power?.ringForm).toEqual({ form: "Pending" });
    const [pulse] = byMaterialColour(layer, RING_COLOURS.dim);
    if (pulse === undefined) throw new Error("no pulsing ring");
    expect(pulse.count).toBe(1);
    expect(layer.nextPulseStepAt()).toBe(250);
    const colourAt = (time: number) => {
      layer.update(frame(time));
      return `#${(pulse.material as MeshBasicMaterial).color.getHexString()}`;
    };
    expect([colourAt(250), colourAt(500), colourAt(750), colourAt(1_000)]).toEqual([
      RING_COLOURS.mid,
      RING_COLOURS.step1,
      RING_COLOURS.mid,
      RING_COLOURS.dim,
    ]);
    expect(layer.nextPulseStepAt()).toBe(1_250);
    // Under reduced motion: the still ring of eight segments, and no pulse frames (Req 37.6).
    reduced = true;
    layer.update(frame(1_100));
    expect(pulse.count).toBe(0);
    expect(byMaterialColour(layer, RING_COLOURS.mid).map((m) => m.count)).toEqual([1]);
    expect(layer.nextPulseStepAt()).toBeNull();
    // The overlay dropped: the ring returns to the reported Power_State (Req 36.14, 36.15).
    pending = new Map();
    layer.update(frame(1_200));
    expect(layer.instances.get(vm)?.front.power?.ringForm).toEqual({ form: "Dim" });
    expect(byMaterialColour(layer, RING_COLOURS.mid)).toEqual([]);
    layer.dispose();
  });

  it("shows the press form for 200 ms from the frame that reads the press (Req 36.8)", () => {
    let press: PowerPress | null = null;
    const { layer } = setup(false, {}, undefined, { powerPress: () => press });
    layer.update(frame(0));
    press = { key: vm, seq: 1 };
    layer.update(frame(1_000));
    expect(layer.nextPulseStepAt()).toBe(1_200);
    layer.update(frame(1_199));
    expect(layer.nextPulseStepAt()).toBe(1_200);
    layer.update(frame(1_200));
    expect(layer.nextPulseStepAt()).toBeNull();
    // A second press of the same VM starts it again.
    press = { key: vm, seq: 2 };
    layer.update(frame(2_000));
    expect(layer.nextPulseStepAt()).toBe(2_200);
    layer.dispose();
  });

  it("builds the still Pending ring of eight segments within the unit disc (Req 37.6)", () => {
    const geometry = createRingSegmentsGeometry();
    const position = geometry.getAttribute("position") as BufferAttribute;
    const box = new Box3().setFromBufferAttribute(position);
    expect(Math.max(-box.min.x, box.max.x, -box.min.y, box.max.y)).toBeLessThanOrEqual(0.5 + 1e-9);
    // Eight separate segments: no vertex lies in a gap centred between two segments.
    for (let i = 0; i < position.count; i++) {
      const angle = Math.atan2(position.getY(i), position.getX(i)) - Math.PI / 2;
      const offset = (((angle / (Math.PI / 4)) % 1) + 1) % 1;
      expect(Math.abs(offset - 0.5)).toBeGreaterThan(0.1);
    }
    geometry.dispose();
  });
});
