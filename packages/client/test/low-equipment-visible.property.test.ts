// Feature: low-equipment-not-visible, Property 1: Bug Condition - Every Rack_Slot can be brought into view.
// For any hall laid out with the default geometry options, including low-equipment halls of every
// Rack_Kind and Rack_Slot count and the reported hall, and for any Rack face, (a) `dMax ≥ 1.6 m`
// and the farthest walkable pose of that face, with the view tilted down by 15 degrees, has the
// whole face (0 to the Rack top at 2.0 m) in view, so every resolved Equipment item of the Rack
// shows its Status_LED (and VM_Marker on a VM_Server) on that face; and (b) for any hall laid out with the default options or an explicit aisle width,
// any Equipment item, and any face, `facePanel` gives a walkable pose within Interaction_Distance
// of the panel, pitched within ±60°, from which the panel is in view and its Status_LED is shown.
//
// **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6**
//
// The exploration test of bugfix task 2 (design.md, "Exploratory Bug Condition Checking"), which
// replaces the AWS-shaped test of task 1. It is provider-neutral: the halls come from
// `test/support/fixed-hall.ts` (the reported case) and `test/support/arb/geometry.ts`
// (low-equipment halls and generated halls). The view tests use the reference camera of
// `arb/geometry.ts`, which reads the pose's pitch through `pitchOf` (0 when absent), and the
// Hall_Renderer's lens (`hallCamera`). `dMax` is computed from the geometry under test: the
// largest distance, at most Interaction_Distance, at which the floor point on the face's normal
// through the face centre is walkable and lies in that face's aisle.
//
// Part (a) is restated for the 2.0 m default aisle (hall-polish task 70.4, design choice 51,
// decisions item 112, option A): it checked `dMax ≥ 2.8 m` with a level view, which a 2.0 m aisle
// cannot give; it now checks `dMax ≥ 1.6 m` with the view pitched −15 degrees, from which the
// lens shows the face from the floor up to the Rack top at every distance from 1.6 to 2.0 m.
//
// For the reported case (2 VM_Servers in Rack_Slots 1 and 2 of one VM_Rack in one Row), the draw
// path of the Hall_Renderer runs without WebGL, from the (a) pose and the (b) poses, front and
// rear: the store's hall event goes through the real `HallSync` (renderer/hall-renderer.ts) to a
// real `EquipmentLayer` in a three.js `Scene`, and each case asserts the steps in order:
//   1. state and geometry: the VM_Server is resolved and placed, and its box and panel lie in the
//      camera's view;
//   2. instances: `EquipmentLayer.instances` holds it;
//   3. indicators and batches: its `FaceIndicator` on that face draws the Status_LED and the
//      VM_Marker, and `equipmentFrameBatches` holds its plate, Status_LED, icon, Kind_Tag plate, and,
//      on the front, its Power_Indicator;
//   4. meshes: every batch is the instance data of a mesh of the layer that is in the scene graph,
//      visible, counted, with an unlimited draw range, instance colours, and an update range.
// The same hall with its VM_Servers raised to Rack_Slots 30 and 31, seen level from the aisle
// centre, guards the draw path: it passes before and after the fix.
import { signal } from "@preact/signals";
import {
  COMPUTE_KINDS,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type LayoutAndState,
  type PanelFace,
} from "@rackwalk/contract";
import fc from "fast-check";
import { type BufferAttribute, DataTexture, InstancedMesh, type Object3D, Scene } from "three";
import { describe, expect, it } from "vitest";
import type { HallEvent, HallEventListener } from "../src/app/store.js";
import { COMPUTE_CLIENT_PART } from "../src/extensions/compute/appearances.js";
import { COMPUTE_THREE_PART } from "../src/extensions/compute/three-appearances.js";
import { GENERIC_CLIENT_PART } from "../src/extensions/generic/appearances.js";
import { GENERIC_THREE_PART } from "../src/extensions/generic/three-appearances.js";
import {
  type EquipmentGeometry,
  EYE_HEIGHT,
  type GeometryOptions,
  type HallGeometry,
  isWalkable,
  type Pose,
  placeHall,
  RACK_HEIGHT,
  type RackPlacement,
} from "../src/geometry/place-hall.js";
import {
  distanceToPlaneRect,
  dot3,
  headingOf,
  type PlaneRect,
  type Rect,
  rectContains,
  sub3,
  type Vec2,
  vec2,
  vec3,
} from "../src/geometry/vec.js";
import { facePanel, INTERACTION_DISTANCE } from "../src/navigation/face-panel.js";
import { buildAppearanceRegistry } from "../src/render-model/appearances.js";
import { type Camera, type FaceIndicator, faceIndicators } from "../src/render-model/draw-set.js";
import {
  type EquipmentFrameBatches,
  equipmentFrameBatches,
  type QuadInstance,
  sizeLawView,
} from "../src/render-model/equipment-instances.js";
import { HALL_FOV_Y, hallCamera } from "../src/renderer/camera.js";
import { EquipmentLayer } from "../src/renderer/equipment-layer.js";
import type { GlyphAtlas } from "../src/renderer/glyph-atlas.js";
import { srgbHexToLinear } from "../src/renderer/glyph-layout.js";
import type { FrameContext } from "../src/renderer/hall-renderer.js";
import { HallSync } from "../src/renderer/hall-renderer.js";
import {
  type DisplayedState,
  fromLayoutAndState,
  isEquipmentResolved,
} from "../src/state/displayed-state.js";
import { COMPUTE_PUBLIC_DECLARATION } from "./support/arb/declarations.js";
import {
  arbDataHallLayout,
  arbGeometryOptions,
  arbLowEquipmentHall,
  canShowFace,
  isBoxInView,
  isPointInView,
  pitchOf,
  poseOf,
  rackFace,
  standaloneLayoutAndState,
} from "./support/arb/geometry.js";
import {
  REPORTED_RACK_ID,
  REPORTED_VM_KEYS,
  reportedLowVmHallResponse,
} from "./support/fixed-hall.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 300_000;
/** The aspect ratio of a 1920 × 1080 view. */
const ASPECT = 16 / 9;
/**
 * The farthest walkable pose must stand at least this far from the face (design.md, Property 1a,
 * restated by hall-polish decisions item 112 for the 2.0 m default aisle).
 */
const MIN_FARTHEST_DISTANCE = 1.6;
/** The pitch of the part (a) view: tilted down by 15 degrees (hall-polish decisions item 112). */
const FARTHEST_VIEW_PITCH = -Math.PI / 12;
/** The pitch range of a `facePanel` pose, a constant of this test (design.md, PITCH_LIMIT). */
const MAX_PITCH = Math.PI / 3;
const FACES: readonly PanelFace[] = ["front", "rear"];

/** The public declarations of `demo.json`: the Compute_Extension only. */
const DECLARATIONS: readonly ExtensionDeclarationPublic[] = [COMPUTE_PUBLIC_DECLARATION];

// ---- Geometry under test ----------------------------------------------------------------------

/** The aisle along the face of the Rack: its Row's front aisle or rear aisle. */
function aisleOf(geometry: HallGeometry, rack: RackPlacement, face: PanelFace): Rect {
  const row = geometry.rows.get(rack.row);
  if (row === undefined) throw new Error(`The Row of ${rack.id} is placed.`);
  return (face === "front" ? row.frontAisle : row.rearAisle).rect;
}

/** The floor point `d` metres out from the face centre along the face's normal. */
function floorOut(face: PlaneRect, d: number): Vec2 {
  return vec2(face.center.x + face.normal.x * d, face.center.z + face.normal.z * d);
}

/** How far the floor ray from `origin` along `normal` (horizontal) runs inside `r`; 0 if outside. */
function exitDistance(r: Rect, origin: Vec2, normal: Vec2): number {
  let t = Number.POSITIVE_INFINITY;
  for (const [o, n, min, max] of [
    [origin.x, normal.x, r.minX, r.maxX],
    [origin.z, normal.z, r.minZ, r.maxZ],
  ] as const) {
    if (n === 0) {
      if (o < min || o > max) return 0;
    } else {
      t = Math.min(t, ((n > 0 ? max : min) - o) / n);
    }
  }
  return Math.max(0, t);
}

/**
 * dMax(g, rack, face) of design.md: the largest d in (0, Interaction_Distance] such that the floor
 * point d metres out from the face centre lies in the Walkable_Area and in that face's aisle. The
 * ray's exit from the aisle gives the candidate; it steps back past any floating-point edge.
 */
function dMax(geometry: HallGeometry, rack: RackPlacement, face: PanelFace): number {
  const plane = rackFace(rack, face);
  const aisle = aisleOf(geometry, rack, face);
  const ok = (d: number) => {
    const p = floorOut(plane, d);
    return isWalkable(geometry, p) && rectContains(aisle, p);
  };
  const exit = exitDistance(aisle, floorOut(plane, 0), vec2(plane.normal.x, plane.normal.z));
  let d = Math.min(INTERACTION_DISTANCE, exit);
  let step = 1e-9;
  while (d > 0 && !ok(d)) {
    d -= step;
    step *= 2;
  }
  return Math.max(0, d);
}

/** The pose at eye height `d` metres out from the face centre, facing the face, with the pitch. */
function poseFacing(face: PlaneRect, d: number, pitch: number): Pose {
  const p = floorOut(face, d);
  return poseOf(
    vec3(p.x, EYE_HEIGHT, p.z),
    headingOf({ x: -face.normal.x, z: -face.normal.z }),
    pitch,
  );
}

/** The level pose at eye height `d` metres out from the face centre, facing the face. */
function levelPoseFacing(face: PlaneRect, d: number): Pose {
  return poseFacing(face, d, 0);
}

/** The part (a) pose: `d` metres out from the face, tilted down by FARTHEST_VIEW_PITCH. */
function farthestPoseFacing(face: PlaneRect, d: number): Pose {
  return poseFacing(face, d, FARTHEST_VIEW_PITCH);
}

/** The Hall_Renderer's camera at the pose. */
function cameraFor(geometry: HallGeometry, pose: Pose): Camera {
  return hallCamera(pose, ASPECT, geometry.bounds);
}

/** The lowest height on a face that a camera with the pitch sees from horizontal distance `d`. */
function lowestVisible(d: number, pitch: number): number {
  return EYE_HEIGHT + d * Math.tan(pitch - HALL_FOV_Y / 2);
}

/** The highest height on a face that a camera with the pitch sees from horizontal distance `d`. */
function highestVisible(d: number, pitch: number): number {
  return EYE_HEIGHT + d * Math.tan(pitch + HALL_FOV_Y / 2);
}

/** The Equipment items of each Rack. */
function equipmentByRack(geometry: HallGeometry): Map<string, EquipmentGeometry[]> {
  const out = new Map<string, EquipmentGeometry[]>();
  for (const e of geometry.equipment.values()) {
    const list = out.get(e.rack) ?? [];
    list.push(e);
    out.set(e.rack, list);
  }
  return out;
}

function panelOf(e: EquipmentGeometry, face: PanelFace): PlaneRect {
  return face === "front" ? e.frontFace : e.rearFace;
}

function indicatorOf(
  indicators: readonly FaceIndicator[],
  key: EntityKey,
  face: PanelFace,
): FaceIndicator | undefined {
  return indicators.find((i) => i.entityKey === key && i.face === face);
}

const m = (v: number) => `${v.toFixed(3)} m`;

// ---- Part (a): the farthest walkable pose ---------------------------------------------------

/** `dMax ≥ 1.6 m` for every face of every Rack. */
function assertFarEnough(geometry: HallGeometry): void {
  for (const rack of geometry.racks.values()) {
    for (const face of FACES) {
      const d = dMax(geometry, rack, face);
      expect(
        d,
        `(a) dMax of the ${face} face of ${rack.id} is ${m(d)}, below ${MIN_FARTHEST_DISTANCE} m ` +
          `(aisle width ${geometry.options.aisleWidth} m)`,
      ).toBeGreaterThanOrEqual(MIN_FARTHEST_DISTANCE);
    }
  }
}

/** Part (a) for every face of every Rack: the whole face and every Equipment item in view. */
function assertFarthestPoseShowsAll(state: DisplayedState, geometry: HallGeometry): void {
  const byRack = equipmentByRack(geometry);
  for (const rack of geometry.racks.values()) {
    for (const face of FACES) {
      const plane = rackFace(rack, face);
      const d = dMax(geometry, rack, face);
      expect(
        d,
        `(a) dMax of the ${face} face of ${rack.id} is ${m(d)}, below ${MIN_FARTHEST_DISTANCE} m`,
      ).toBeGreaterThanOrEqual(MIN_FARTHEST_DISTANCE);
      const lowest = lowestVisible(d, FARTHEST_VIEW_PITCH);
      expect(
        lowest,
        `(a) the lowest height in the view pitched −15° ${m(d)} from the ${face} face of ` +
          `${rack.id} is ${m(lowest)}, above the floor`,
      ).toBeLessThanOrEqual(0);
      const highest = highestVisible(d, FARTHEST_VIEW_PITCH);
      expect(
        highest,
        `(a) the highest height in the view pitched −15° ${m(d)} from the ${face} face of ` +
          `${rack.id} is ${m(highest)}, below the Rack top at ${m(RACK_HEIGHT)}`,
      ).toBeGreaterThanOrEqual(RACK_HEIGHT);
      const pose = farthestPoseFacing(plane, d);
      const camera = cameraFor(geometry, pose);
      for (const y of [0, RACK_HEIGHT]) {
        expect(
          isPointInView(camera, vec3(plane.center.x, y, plane.center.z)),
          `(a) the ${face} face centre of ${rack.id} at ${m(y)} lies in the view ${m(d)} away`,
        ).toBe(true);
      }
      const indicators = faceIndicators(state, geometry, camera);
      for (const e of byRack.get(rack.id) ?? []) {
        const where =
          `${e.entityKey} in Rack_Slot ${e.firstSlot} of ${rack.slotCount} ` +
          `(${m(e.box.min.y)} to ${m(e.box.max.y)}), ${face}, camera ${m(d)} from the face`;
        expect(isBoxInView(camera, e.box), `(a) the box of ${where} lies in the view`).toBe(true);
        expect(canShowFace(camera, panelOf(e, face)), `(a) the panel of ${where} is shown`).toBe(
          true,
        );
        const indicator = indicatorOf(indicators, e.entityKey, face);
        expect(indicator?.statusLed, `(a) faceIndicators: Status_LED of ${where}`).toBe(true);
        if (e.equipmentKind === COMPUTE_KINDS.vmServer) {
          expect(indicator?.vmMarker, `(a) faceIndicators: VM_Marker of ${where}`).toBe(true);
        }
      }
    }
  }
}

// ---- Part (b): facePanel poses --------------------------------------------------------------

/** The `facePanel` pose of the Equipment item's panel on the face, which must exist. */
function panelPose(geometry: HallGeometry, key: EntityKey, face: PanelFace): Pose {
  const pose = facePanel(geometry, key, face);
  if (pose === undefined) throw new Error(`facePanel places ${key}.`);
  return pose;
}

/** Part (b) for every Equipment item and both faces. */
function assertFacePanelShowsPanel(state: DisplayedState, geometry: HallGeometry): void {
  for (const e of geometry.equipment.values()) {
    if (!isEquipmentResolved(state, e.entityKey)) continue;
    for (const face of FACES) {
      const panel = panelOf(e, face);
      const pose = panelPose(geometry, e.entityKey, face);
      const pitch = pitchOf(pose);
      const standoff = dot3(sub3(pose.position, panel.center), panel.normal);
      const where =
        `facePanel for ${e.entityKey} (${face}, Rack_Slot ${e.firstSlot}, panel ` +
        `${m(e.box.min.y)} to ${m(e.box.max.y)}) stands ${m(standoff)} from the face with pitch ` +
        `${pitch.toFixed(4)} (lowest height in view ${m(lowestVisible(standoff, pitch))}; aisle ` +
        `width ${geometry.options.aisleWidth} m)`;
      expect(
        isWalkable(geometry, vec2(pose.position.x, pose.position.z)),
        `(b) ${where}: the floor point is walkable`,
      ).toBe(true);
      const distance = distanceToPlaneRect(pose.position, panel);
      expect(distance, `(b) ${where}: within Interaction_Distance`).toBeLessThanOrEqual(
        INTERACTION_DISTANCE,
      );
      expect(Math.abs(pitch), `(b) ${where}: pitch within ±60°`).toBeLessThanOrEqual(MAX_PITCH);
      const camera = cameraFor(geometry, pose);
      expect(
        isPointInView(camera, panel.center) && canShowFace(camera, panel),
        `(b) ${where}: the panel lies in the view`,
      ).toBe(true);
      const indicator = indicatorOf(faceIndicators(state, geometry, camera), e.entityKey, face);
      expect(indicator?.statusLed, `(b) ${where}: faceIndicators shows the Status_LED`).toBe(true);
    }
  }
}

// ---- The draw path ----------------------------------------------------------------------------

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

/** The layers of `HallSync` that draw no Equipment. */
const idle = { setHall: () => undefined, rebuild: () => [] };

interface DrawnHall {
  state: DisplayedState;
  geometry: HallGeometry;
  layer: EquipmentLayer;
  scene: Scene;
  camera: Camera;
  dispose(): void;
}

function frame(camera: Camera): FrameContext {
  return { camera, time: 0, delta: 16, reducedDetail: false };
}

/**
 * Opens the hall through `HallSync` and a real `EquipmentLayer`, with the camera that `cameraOf`
 * gives for the hall's geometry, and draws one frame before and one after the hall loads.
 */
function drawHall(
  response: LayoutAndState,
  cameraOf: (geometry: HallGeometry) => Camera,
): DrawnHall {
  const camera = cameraOf(placeHall(fromLayoutAndState(response).layout));
  const scene = new Scene();
  const layer = new EquipmentLayer({
    scene,
    glyphs: emptyAtlas(),
    registry: buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART]).registry,
    threeParts: [COMPUTE_THREE_PART, GENERIC_THREE_PART],
    reducedMotion: () => false,
  });
  const listeners = new Set<HallEventListener>();
  const emit = (event: HallEvent) => {
    for (const listener of listeners) listener(event);
  };
  let geometry: HallGeometry | null = null;
  const sync = new HallSync({
    store: {
      onHallEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      declarations: signal(DECLARATIONS),
    },
    layers: { staticHall: idle, equipment: layer, components: idle, links: idle, highlights: idle },
    onGeometry: (next) => {
      geometry = next;
    },
  });

  // The frame loop draws the layer while no Data_Hall is open yet.
  layer.update(frame(camera));
  const state = fromLayoutAndState(response);
  emit({ kind: "loaded", state });
  layer.update(frame(camera));
  const placed = sync.geometry ?? geometry;
  if (placed === null) throw new Error("HallSync placed no geometry.");
  return {
    state,
    geometry: placed,
    layer,
    scene,
    camera,
    dispose: () => {
      sync.dispose();
      layer.dispose();
    },
  };
}

function instancedMeshes(root: Object3D): InstancedMesh[] {
  const out: InstancedMesh[] = [];
  root.traverse((o) => {
    if (o instanceof InstancedMesh) out.push(o);
  });
  return out;
}

/** Whether the object and all its ancestors are visible and its root is the scene. */
function shownInScene(object: Object3D, scene: Scene): boolean {
  let o: Object3D | null = object;
  while (o !== null) {
    if (!o.visible) return false;
    if (o === scene) return true;
    o = o.parent;
  }
  return false;
}

function sameInstanceData(mesh: InstancedMesh, quads: readonly QuadInstance[]): boolean {
  const matrices = mesh.instanceMatrix.array;
  const colours = mesh.instanceColor?.array;
  if (colours === undefined) return false;
  return quads.every((quad, i) => {
    const matrixOk = quad.matrix.every((v, j) => matrices[i * 16 + j] === Math.fround(v));
    const colourOk = srgbHexToLinear(quad.color).every(
      (v, j) => colours[i * 3 + j] === Math.fround(v),
    );
    return matrixOk && colourOk;
  });
}

function coversUpdate(attribute: BufferAttribute, count: number): boolean {
  return (
    attribute.version > 0 &&
    attribute.updateRanges.some((r) => r.start === 0 && r.count >= count * attribute.itemSize)
  );
}

/** Every non-empty instance list of the batches, with a name for the messages. */
function batchLists(batches: EquipmentFrameBatches): [string, readonly QuadInstance[]][] {
  const lists: [string, readonly QuadInstance[]][] = [
    ...[...batches.plates].map(([style, l]): [string, QuadInstance[]] => [`plates ${style}`, l]),
    ["bezels", batches.bezels],
    ["leds", batches.leds],
    ["blinking leds", batches.blinkingLeds],
    ...batches.icons.map((l, i): [string, QuadInstance[]] => [`icons ${i}`, l]),
    ...[...batches.markerBands].map(([p, l]): [string, QuadInstance[]] => [`marker ${p}`, l]),
    ...batches.powerSymbols.map((l, i): [string, QuadInstance[]] => [`power symbols ${i}`, l]),
  ];
  return lists.filter(([, l]) => l.length > 0);
}

/** Asserts the steps of the draw path for the VM_Servers `keys` on the face, in order. */
function assertDrawn(hall: DrawnHall, keys: readonly EntityKey[], face: PanelFace): void {
  const { state, geometry, layer, scene, camera } = hall;
  const pose = camera.pose;
  // Step 1: state and geometry.
  for (const key of keys) {
    expect(isEquipmentResolved(state, key), `step 1 (state): ${key} is resolved`).toBe(true);
    const placed = geometry.equipment.get(key);
    expect(placed, `step 1 (geometry): ${key} is placed`).toBeDefined();
    if (placed === undefined) continue;
    expect(placed.equipmentKind).toBe(COMPUTE_KINDS.vmServer);
    const panel = panelOf(placed, face);
    const standoff = dot3(sub3(pose.position, panel.center), panel.normal);
    expect(
      isBoxInView(camera, placed.box) && canShowFace(camera, panel),
      `step 1 (view): the box and ${face} panel of ${key} in Rack_Slot ${placed.firstSlot} ` +
        `(${m(placed.box.min.y)} to ${m(placed.box.max.y)}) lie in the view of the camera ` +
        `${m(standoff)} from the face, ${EYE_HEIGHT} m high, pitch ${pitchOf(pose).toFixed(4)} ` +
        `(lowest height in view ${m(lowestVisible(standoff, pitchOf(pose)))})`,
    ).toBe(true);
  }
  // Step 2: instances.
  for (const key of keys) {
    expect(layer.instances.has(key), `step 2 (instances): ${key} has an instance`).toBe(true);
  }
  // Step 3: indicators and batches.
  const indicators = faceIndicators(state, geometry, camera);
  for (const key of keys) {
    const shown = indicatorOf(indicators, key, face);
    expect(shown?.statusLed, `step 3 (indicators): ${face} Status_LED of ${key}`).toBe(true);
    expect(shown?.vmMarker, `step 3 (indicators): ${face} VM_Marker of ${key}`).toBe(true);
  }
  const batches = equipmentFrameBatches(layer.instances, indicators);
  for (const key of keys) {
    const instance = layer.instances.get(key);
    const faceInstances = face === "front" ? instance?.front : instance?.rear;
    if (faceInstances === undefined) continue;
    expect(
      batches.plates.get(faceInstances.plate.style)?.includes(faceInstances.plate),
      `step 3 (batches): ${face} plate of ${key}`,
    ).toBe(true);
    expect(
      [...batches.leds, ...batches.blinkingLeds].includes(faceInstances.led),
      `step 3 (batches): ${face} Status_LED of ${key}`,
    ).toBe(true);
    expect(
      batches.icons[faceInstances.icon.icon]?.includes(faceInstances.icon),
      `step 3 (batches): ${face} icon of ${key}`,
    ).toBe(true);
    expect(
      faceInstances.marker !== undefined &&
        batches.markerBands
          .get(faceInstances.marker.pattern)
          ?.includes(faceInstances.marker.plate) === true,
      `step 3 (batches): ${face} VM_Marker Kind_Tag plate of ${key}`,
    ).toBe(true);
    if (face === "front") {
      const power = faceInstances.power;
      expect(power, `step 3 (batches): Power_Indicator of ${key}`).toBeDefined();
      if (power?.symbol !== undefined) {
        expect(
          batches.powerSymbols[power.symbol]?.includes(power.quad),
          `step 3 (batches): Power_Indicator symbol of ${key}`,
        ).toBe(true);
      } else if (power !== undefined) {
        expect(power.label !== undefined && batches.labels.includes(power.label)).toBe(true);
      }
    }
  }
  // Step 4: meshes. The layer writes the batches under the size laws of the frame's view
  // (hall-polish task 14.2, decisions item 3), which may grow the Status_LEDs, icons, and Kind_Tag plates
  // of far faces, so the meshes are compared with the batches of that view.
  const meshes = instancedMeshes(layer.object);
  const written = equipmentFrameBatches(layer.instances, indicators, sizeLawView(camera));
  for (const [name, quads] of batchLists(written)) {
    const mesh = meshes.find((x) => x.count === quads.length && sameInstanceData(x, quads));
    expect(
      mesh,
      `step 4 (meshes): a mesh holds the ${quads.length} ${name} instances`,
    ).toBeDefined();
    if (mesh === undefined) continue;
    expect(shownInScene(mesh, scene), `step 4 (meshes): the ${name} mesh is shown`).toBe(true);
    expect(mesh.geometry.drawRange.count, `step 4 (meshes): ${name} draw range`).toBe(Infinity);
    expect(mesh.instanceColor, `step 4 (meshes): ${name} instance colours`).not.toBeNull();
    expect(
      coversUpdate(mesh.instanceMatrix, quads.length),
      `step 4 (meshes): ${name} matrices marked for upload`,
    ).toBe(true);
    if (mesh.instanceColor !== null) {
      expect(
        coversUpdate(mesh.instanceColor, quads.length),
        `step 4 (meshes): ${name} colours marked for upload`,
      ).toBe(true);
    }
  }
}

function reportedRack(geometry: HallGeometry): RackPlacement {
  const rack = geometry.racks.get(REPORTED_RACK_ID);
  if (rack === undefined) throw new Error("The reported hall has its VM_Rack.");
  return rack;
}

/** Draws the hall with the camera of `cameraOf` and asserts the draw path for `keys`. */
function drawAndAssert(
  response: LayoutAndState,
  keys: readonly EntityKey[],
  face: PanelFace,
  cameraOf: (geometry: HallGeometry) => Camera,
): void {
  const hall = drawHall(response, cameraOf);
  try {
    assertDrawn(hall, keys, face);
  } finally {
    hall.dispose();
  }
}

// ---- The reported case ------------------------------------------------------------------------

describe("Property 1 (reported case): 2 VM_Servers in Rack_Slots 1 and 2 of one VM_Rack", () => {
  const response = reportedLowVmHallResponse();
  const state = fromLayoutAndState(response);
  const geometry = placeHall(state.layout);

  it("(a) shows the whole VM_Rack, front and rear, from the farthest walkable pose pitched −15°", () => {
    assertFarthestPoseShowsAll(state, geometry);
  });

  it("(b) faces both panels of both VM_Servers from a walkable pose that shows them", () => {
    assertFacePanelShowsPanel(state, geometry);
  });

  for (const face of FACES) {
    it(`(a) draws both VM_Servers on the ${face} from the farthest walkable pose pitched −15°`, () => {
      drawAndAssert(response, REPORTED_VM_KEYS, face, (g) => {
        const rack = reportedRack(g);
        return cameraFor(g, farthestPoseFacing(rackFace(rack, face), dMax(g, rack, face)));
      });
    });

    for (const key of REPORTED_VM_KEYS) {
      it(`(b) draws ${key} on the ${face} from its facePanel pose`, () => {
        drawAndAssert(response, [key], face, (g) => cameraFor(g, panelPose(g, key, face)));
      });
    }
  }
});

describe("Property 1 (reported hall, VM_Servers raised into the view): the draw path", () => {
  const raised = reportedLowVmHallResponse(30);
  for (const face of FACES) {
    it(`draws both VM_Servers in Rack_Slots 30 and 31 on the ${face}, level, from the aisle centre`, () => {
      drawAndAssert(raised, REPORTED_VM_KEYS, face, (g) => {
        const rack = reportedRack(g);
        const plane = rackFace(rack, face);
        const aisle = aisleOf(g, rack, face);
        const depth = exitDistance(aisle, floorOut(plane, 0), vec2(plane.normal.x, plane.normal.z));
        return cameraFor(g, levelPoseFacing(plane, depth / 2));
      });
    });
  }
});

// ---- The properties ---------------------------------------------------------------------------

/** The Layout and state and the default geometry of a hall. */
function stateAndGeometry(
  hall: Parameters<typeof standaloneLayoutAndState>[0],
  options: Partial<GeometryOptions> = {},
): { state: DisplayedState; geometry: HallGeometry } {
  const state = fromLayoutAndState(standaloneLayoutAndState(hall));
  return { state, geometry: placeHall(state.layout, options) };
}

/** Sizes that keep the per-item `facePanel` checks quick. */
const SMALL_HALLS = { maxRows: 4, maxRacksPerRow: 8 } as const;

describe("Property 1: every Rack_Slot can be brought into view", () => {
  it(
    "(a) low-equipment halls of every Rack_Kind: the farthest walkable pose shows every item",
    () => {
      fc.assert(
        fc.property(arbLowEquipmentHall(SMALL_HALLS), (hall) => {
          const { state, geometry } = stateAndGeometry(hall);
          assertFarthestPoseShowsAll(state, geometry);
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "(b) low-equipment halls of every Rack_Kind: every facePanel pose shows its panel",
    () => {
      fc.assert(
        fc.property(arbLowEquipmentHall(SMALL_HALLS), (hall) => {
          const { state, geometry } = stateAndGeometry(hall);
          assertFacePanelShowsPanel(state, geometry);
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "(a) generated halls with the default options: dMax ≥ 1.6 m for every Rack face",
    () => {
      fc.assert(
        fc.property(arbDataHallLayout(), (hall) => {
          assertFarEnough(placeHall(hall));
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "(b) generated halls with any aisle width: every facePanel pose shows its panel",
    () => {
      fc.assert(
        fc.property(arbDataHallLayout(SMALL_HALLS), arbGeometryOptions(), (hall, options) => {
          const { state, geometry } = stateAndGeometry(hall, options);
          assertFacePanelShowsPanel(state, geometry);
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );
});
