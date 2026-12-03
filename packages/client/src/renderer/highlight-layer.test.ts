import type {
  EntityKey,
  ExtensionDeclarationPublic,
  HealthEntry,
  KindName,
  RackId,
} from "@rackwalk/contract";
import {
  GreaterDepth,
  Group,
  type InstancedBufferGeometry,
  LessEqualDepth,
  type ShaderMaterial,
} from "three";
import { afterEach, describe, expect, it } from "vitest";
import { cameraAt } from "../../test/support/arb/geometry.js";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import {
  HOST_A,
  HOST_B,
  labHallUpdate,
  overlayHallResponse,
  overlayStore,
} from "../../test/support/overlay-dom.js";
import { receiveHall, receiveUpdate } from "../../test/support/store-feed.js";
import type { AppStore } from "../app/store.js";
import { type HallGeometry, placeHall } from "../geometry/place-hall.js";
import { vec3 } from "../geometry/vec.js";
import type { SummaryPick } from "../health/summary.js";
import {
  CHANGE_MARK_MS,
  CHANGE_PULSE_MS,
  ChangeBaseline,
  pulseFrame,
} from "../render-model/change-pulse.js";
import {
  HIGHLIGHT_SEGMENT_STRIDE,
  type InteractionOutlines,
  NO_OUTLINES,
} from "../render-model/highlight-instances.js";
import { resolveAssociations } from "../selection/associations.js";
import type { Selection } from "../selection/types.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import type { FrameContext } from "./hall-renderer.js";
import {
  HIGHLIGHT_RENDER_ORDER,
  HighlightLayer,
  type HighlightSource,
  SEE_THROUGH_RENDER_ORDER,
  storeHighlightSource,
} from "./highlight-layer.js";

const host = "c1:host-1" as EntityKey;
const vm1 = "c1:vm-1" as EntityKey;
const vm2 = "c1:vm-2" as EntityKey;
const HOSTING = "Hosting" as KindName;
const DECLS: ExtensionDeclarationPublic[] = [
  {
    name: "compute",
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [{ name: HOSTING, features: [] }],
    operations: [],
  },
];
const LAYERS: ReadonlySet<string> = new Set();
/** Every Equipment item of the hall, which has no health data. */
const PICK_ALL: SummaryPick = {
  kind: "Server" as KindName,
  category: "equipment",
  state: "Unknown",
};

function source(
  selection: Selection,
  pick: SummaryPick | null,
  outlines: InteractionOutlines,
): HighlightSource {
  const response = fixedHallResponse([
    {
      id: "row-1",
      racks: [
        {
          id: "rack-1",
          position: 1,
          slotCount: 20,
          placements: [
            [host, 1, 1],
            [vm1, 3, 1],
            [vm2, 5, 1],
          ],
        },
      ],
    },
  ]);
  response.associations = [
    { associationKind: HOSTING, keys: [vm1, host] },
    { associationKind: HOSTING, keys: [vm2, host] },
  ];
  const state = fromLayoutAndState(response);
  return {
    state,
    geometry: placeHall(state.layout),
    declarations: DECLS,
    layersOn: LAYERS,
    selection,
    associations: resolveAssociations(state, selection, LAYERS, DECLS),
    pick,
    drawDistance: 10,
    outlines,
  };
}

const FRAME: FrameContext = {
  camera: cameraAt(vec3(1.5, 1.6, 0.2), 0),
  time: 0,
  delta: 16,
  reducedDetail: false,
};

function layerWith(src: HighlightSource): HighlightLayer {
  const layer = new HighlightLayer({ parent: new Group(), source: () => src });
  layer.update(FRAME);
  return layer;
}

const segmentsOf = (layer: HighlightLayer, role: string) =>
  (layer.model?.instances ?? [])
    .filter((i) => i.role === role)
    .reduce((n, i) => n + i.segments.length / HIGHLIGHT_SEGMENT_STRIDE, 0);

describe("the See_Through_Outline pass (hall-polish task 15.2, Req 13.9, 13.10)", () => {
  it("is a second mesh over the same instance buffer, GreaterDepth, no depth writes, after opaque", () => {
    const layer = layerWith(source({ kind: "item", key: host }, null, NO_OUTLINES));
    const inView = layer.mesh.material as ShaderMaterial;
    const seeThrough = layer.seeThroughMesh.material as ShaderMaterial;
    expect(layer.object.children).toContain(layer.seeThroughMesh);
    expect(layer.seeThroughMesh.geometry).toBe(layer.mesh.geometry);
    expect(inView.depthFunc).toBe(LessEqualDepth);
    expect(seeThrough.depthFunc).toBe(GreaterDepth);
    expect(seeThrough.depthWrite).toBe(false);
    expect(seeThrough.depthTest).toBe(true);
    // Blended, as every highlight pass: each line is drawn from its pixel coverage (Req 42.8),
    // which puts it after every opaque layer.
    expect(seeThrough.transparent).toBe(true);
    expect(inView.transparent).toBe(true);
    expect(seeThrough.defines?.SEE_THROUGH).toBeDefined();
    expect(seeThrough.defines?.OWN_RACK).toBeUndefined();
    // The Equipment pass with the own-Rack test (hall-polish task 63.3, Req 42.3): the same
    // buffer and depth test, against the depth that its fragment shader writes.
    const ownRack = layer.ownRackSeeThroughMesh.material as ShaderMaterial;
    expect(layer.object.children).toContain(layer.ownRackSeeThroughMesh);
    expect(layer.ownRackSeeThroughMesh.geometry).toBe(layer.mesh.geometry);
    expect(ownRack.depthFunc).toBe(GreaterDepth);
    expect(ownRack.depthWrite).toBe(false);
    expect(ownRack.defines?.SEE_THROUGH).toBeDefined();
    expect(ownRack.defines?.OWN_RACK).toBeDefined();
    expect(ownRack.fragmentShader).toContain("gl_FragDepth");
    expect(layer.ownRackSeeThroughMesh.renderOrder).toBe(SEE_THROUGH_RENDER_ORDER);
    // The opaque layers draw at render order 3 or less; the in-view highlights at 3.
    expect(layer.mesh.renderOrder).toBe(HIGHLIGHT_RENDER_ORDER);
    expect(layer.seeThroughMesh.renderOrder).toBeGreaterThan(HIGHLIGHT_RENDER_ORDER);
    expect(SEE_THROUGH_RENDER_ORDER).toBe(4);
  });

  it("draws the selection and association range only, not the summary or the outlines", () => {
    const outlines: InteractionOutlines = {
      hover: { key: vm2, face: "front" },
      focus: { key: vm1, face: "front" },
    };
    const layer = layerWith(source({ kind: "item", key: host }, PICK_ALL, outlines));
    const summary = segmentsOf(layer, "summary");
    const selected = segmentsOf(layer, "selected");
    const association = segmentsOf(layer, "association");
    const interaction = segmentsOf(layer, "hover") + segmentsOf(layer, "focus");
    expect(summary).toBeGreaterThan(0);
    expect(selected).toBeGreaterThan(0);
    expect(association).toBeGreaterThan(0);
    expect(interaction).toBeGreaterThan(0);
    expect(layer.seeThroughRange).toEqual({ from: summary, to: summary + association + selected });
    expect(layer.model?.segmentCount).toBe(summary + association + selected + interaction);
  });

  it("keeps the range when only the outlines change, and draws nothing without a selection", () => {
    const sel: Selection = { kind: "item", key: host };
    let src = source(sel, null, NO_OUTLINES);
    const layer = new HighlightLayer({ parent: new Group(), source: () => src });
    layer.update(FRAME);
    const range = layer.seeThroughRange;
    expect(range.to).toBeGreaterThan(range.from);
    src = { ...src, outlines: { hover: { key: vm1, face: "front" }, focus: null } };
    layer.update(FRAME);
    expect(layer.seeThroughRange).toEqual(range);

    const none = layerWith(source({ kind: "none" }, null, { hover: { key: vm1 }, focus: null }));
    expect(none.seeThroughRange.to - none.seeThroughRange.from).toBe(0);
  });
});

const frameAt = (time: number): FrameContext => ({ ...FRAME, time });
const healthEntry = (state: "Critical" | "Healthy"): HealthEntry =>
  state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
const instanceCount = (layer: HighlightLayer) =>
  (layer.mesh.geometry as InstancedBufferGeometry).instanceCount;

describe("the Hover_Outline and the Focus_Outline (hall-polish task 15.1, Req 10.1, 10.2)", () => {
  it("draws the Hover_Outline on the hovered item in the next frame", () => {
    let src = source({ kind: "none" }, null, NO_OUTLINES);
    const layer = new HighlightLayer({ parent: new Group(), source: () => src });
    layer.update(frameAt(0));
    expect(segmentsOf(layer, "hover")).toBe(0);

    src = { ...src, outlines: { hover: { key: vm2, face: "front" }, focus: null } };
    layer.update(frameAt(16));
    const hover = layer.model?.instances.filter((i) => i.role === "hover") ?? [];
    expect(hover.map((i) => i.key)).toEqual([vm2]);
    expect(segmentsOf(layer, "hover")).toBeGreaterThan(0);
    expect(instanceCount(layer)).toBe(layer.model?.segmentCount);

    src = { ...src, outlines: NO_OUTLINES };
    layer.update(frameAt(32));
    expect(segmentsOf(layer, "hover")).toBe(0);
  });

  it("draws the Focus_Outline on the focused item only", () => {
    // The Focus_Outline shows while Keyboard_Focus_Visible holds (hall-polish Req 43.1).
    const layer = layerWith(
      source({ kind: "none" }, null, {
        hover: null,
        focus: { key: vm1, face: "front" },
        keyboardFocusVisible: true,
      }),
    );
    const focus = layer.model?.instances.filter((i) => i.role === "focus") ?? [];
    expect(focus.map((i) => i.key)).toEqual([vm1]);
    expect(segmentsOf(layer, "focus")).toBeGreaterThan(0);
    expect(segmentsOf(layer, "hover")).toBe(0);
  });
});

describe("the Change_Pulse (hall-polish task 15.5, Req 16.1, 16.3, 16.5)", () => {
  const stores: AppStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.dispose();
  });

  /** The fixture store with `LAB_HALL` open, and a layer over it with a switchable reduced motion. */
  function storeLayer() {
    const { store } = overlayStore();
    stores.push(store);
    let placed: { state: unknown; geometry: HallGeometry } | null = null;
    const geometry = (): HallGeometry | null => {
      const state = store.displayed.value;
      if (state === null) return null;
      if (placed?.state !== state) placed = { state, geometry: placeHall(state.layout) };
      return placed.geometry;
    };
    const motion = { reduced: false };
    const layer = new HighlightLayer({
      parent: new Group(),
      source: storeHighlightSource(store, geometry, () => 10, undefined, {
        reducedMotion: () => motion.reduced,
      }),
    });
    const healthOf = (key: EntityKey, state: "Critical" | "Healthy") =>
      receiveUpdate(
        store,
        labHallUpdate([{ change: "equipment-health", entityKey: key, health: healthEntry(state) }]),
      );
    return { store, layer, motion, healthOf };
  }

  const pulseSegments = (layer: HighlightLayer) => layer.pulseRange.to - layer.pulseRange.from;

  it("pulses a Health_State change, and nothing on a load or a reconnection", () => {
    const { store, layer, healthOf } = storeLayer();
    // Opening the Data_Hall loads its Layout and state: no pulse.
    layer.update(frameAt(0));
    expect(layer.pulse).toBeNull();
    expect(pulseSegments(layer)).toBe(0);

    healthOf(HOST_B, "Critical");
    layer.update(frameAt(100));
    expect(layer.pulse).not.toBeNull();
    expect(pulseSegments(layer)).toBeGreaterThan(0);

    // A reconnection loads a new Layout and state whose health differs: the pulse is dropped.
    const reloaded = overlayHallResponse();
    reloaded.health.equipment[HOST_A] = { state: "Healthy" };
    expect(receiveHall(store, reloaded)).toBe(true);
    expect(store.equipmentChanges.value).toBeNull();
    layer.update(frameAt(200));
    expect(layer.pulse).toBeNull();
    expect(pulseSegments(layer)).toBe(0);
    layer.update(frameAt(300));
    expect(pulseSegments(layer)).toBe(0);
  });

  it("grows and fades over 1.5 s, or under reduced motion stays static for 3 s", () => {
    const { layer, motion, healthOf } = storeLayer();
    layer.update(frameAt(0));
    healthOf(HOST_B, "Critical");
    layer.update(frameAt(1_000));
    const start = layer.pulse;
    layer.update(frameAt(1_000 + CHANGE_PULSE_MS / 2));
    const half = layer.pulse;
    expect(start?.alpha).toBe(1);
    expect(half?.alpha).toBeCloseTo(0.5);
    expect(half?.margin ?? 0).toBeGreaterThan(start?.margin ?? 0);
    layer.update(frameAt(1_000 + CHANGE_PULSE_MS));
    expect(layer.pulse).toBeNull();
    expect(pulseSegments(layer)).toBe(0);

    motion.reduced = true;
    healthOf(HOST_A, "Healthy");
    layer.update(frameAt(5_000));
    const still = pulseFrame(0, true);
    expect(layer.pulse).toEqual(still);
    layer.update(frameAt(5_000 + CHANGE_MARK_MS - 1));
    expect(layer.pulse).toEqual(still);
    expect(pulseSegments(layer)).toBeGreaterThan(0);
    layer.update(frameAt(5_000 + CHANGE_MARK_MS));
    expect(layer.pulse).toBeNull();
    expect(pulseSegments(layer)).toBe(0);
  });

  it("gives no pulse to an Equipment item that only moved", () => {
    const { store, layer } = storeLayer();
    layer.update(frameAt(0));
    receiveUpdate(
      store,
      labHallUpdate([
        {
          change: "placement",
          placement: {
            entityKey: HOST_A,
            equipmentKind: "Server" as KindName,
            firstSlot: 3,
            slotSpan: 1,
            rack: "rack-1" as RackId,
          },
        },
      ]),
    );
    expect(store.displayed.value?.placements.get(HOST_A)?.firstSlot).toBe(3);
    expect(store.equipmentChanges.value).toBeNull();
    layer.update(frameAt(100));
    expect(layer.pulse).toBeNull();
    expect(pulseSegments(layer)).toBe(0);
  });

  it("ChangeBaseline.narrow keeps only Health_State or Power_State changes", () => {
    const state = fromLayoutAndState(overlayHallResponse());
    const baseline = new ChangeBaseline();
    baseline.reset(state);
    // Named by the change set, but unchanged: a move or a re-placement.
    expect(baseline.narrow(state, { equipment: new Set([HOST_A, HOST_B]) })).toEqual([]);
    state.health.equipment[HOST_B] = { state: "Healthy" };
    expect(baseline.narrow(state, { equipment: new Set([HOST_A, HOST_B]) })).toEqual([HOST_B]);
    // Remembered: the same values again are no change.
    expect(baseline.narrow(state, { equipment: new Set([HOST_B]) })).toEqual([]);
  });
});
