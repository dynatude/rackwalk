// Feature: low-equipment-not-visible, Property 2: Preservation - Rack-local drawing, level views, and hall invariants are unchanged.
// For any generated hall, including simulated halls with Host_Racks, VM_Racks, Hosting_Associations,
// and Equipment of other Extensions, the Rack-local geometry, the Equipment instance data in
// Rack-local coordinates, the Rack order, the Row facing, and the cross aisle stay as the original
// gives them; for any level camera at the same pose relative to a Rack face and within 1.2 m of it,
// that Rack's Equipment gives the same `faceIndicators` and the same batch instances in Rack-local
// coordinates; `placeHall` with an explicit `aisleWidth` and every view result of a level camera
// equal the recorded outputs of the original; every Benchmark_Walk pose is level and the
// Hall_Entrance looks down by ENTRANCE_PITCH (hall-polish decisions item 113); the Overview_Map camera marker and the walking step do not depend on the pitch; every
// existing key binding gives the same command; and the hall invariants hold on the default geometry.
//
// **Validates: Requirements 3.1, 3.2, 3.3, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 3.15, 3.18**
//
// The preservation test of bugfix task 3 (design.md, "Preservation Checking"), written and first
// run on the unfixed code. Its parts:
// - Rack-local comparison. The fix changes only the default aisle width, so
//   `placeHall(layout, { aisleWidth: 1.2 })` gives the original default geometry before and after
//   the fix. The default geometry is compared with it after moving each Rack's contents into the
//   Rack's own coordinates (origin at the centre of its footprint on the floor; the axes stay the
//   world axes, as the Row facing is compared on its own). Before the fix both sides are equal;
//   after it, the comparison tests that only the Row positions changed.
// - Recorded baseline. Cases drawn from a fixed seed (`BASELINE_SEED`) with arbitraries that the
//   fix leaves alone: `arbDataHallLayout()`, `arbPublicDeclarations()`, and `arbDisplayedState` at
//   fixed options, and the width, lens, and camera arbitraries of this file. For each case the
//   test takes one SHA-256 digest of the canonical JSON of its outputs. Run with
//   `RACKWALK_RECORD_BASELINE=1`, it writes the digests to `test/support/low-equipment-baseline.json`;
//   every other run compares with that file, and a missing file fails. A digest covers only the
//   fields that the unfixed outputs have (for a pose its position and heading; for
//   `threeCameraParams` its fov, aspect, near, far, position, and yaw), so the `pitch` fields that
//   the fix adds leave it unchanged; the test asserts on its own that each such pitch is 0. Each
//   level-camera case has two digests: `level-camera` (every output but `visibleComponents` and
//   `visibleLinks`) and `level-camera-components` (those two only), which the bugfix
//   component-labels-and-marker-overlap records again, once, with
//   `RACKWALK_RECORD_BASELINE=components`. The canonical JSON (`test/support/digest.ts`) writes Maps and Sets as lists in their order, objects with sorted keys, and
//   numbers rounded to 1e-9, so that a change in the last bits of a float, which the fix may
//   bring to the camera basis, does not count as a change in behavior.
// - Level and heading-only poses, the key map, and the hall invariants on the default geometry,
//   checked directly. A level pose is built only through `levelPose`, the one place that bugfix
//   task 4.7 changes in this file, to add `pitch: 0`. A pitched pose comes from `poseOf`
//   (`test/support/arb/geometry.ts`), which builds it whether or not `Pose` has the field.
import type {
  DataHall,
  EntityKey,
  ExtensionDeclarationPublic,
  PanelFace,
  RackId,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { benchmarkWalk, walkPoseAt } from "../src/bench/benchmark-walk.js";
import { COMPUTE_CLIENT_PART } from "../src/extensions/compute/appearances.js";
import { GENERIC_CLIENT_PART } from "../src/extensions/generic/appearances.js";
import { checkBeaconSightLines } from "../src/geometry/beacons.js";
import {
  clampToWalkable,
  ENTRANCE_PITCH,
  EYE_HEIGHT,
  type GeometryOptions,
  type HallGeometry,
  isWalkable,
  MIN_AISLE_WIDTH,
  type Pose,
  placeHall,
  RACK_DEPTH,
  RACK_WIDTH,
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
  type Vec3,
  vec2,
  vec3,
} from "../src/geometry/vec.js";
import { cameraViewProjection, pointerRay, type Viewport } from "../src/input/input-controller.js";
import {
  HALL_KEY_BINDINGS,
  type HallCommand,
  type KeyBinding,
  type KeyInput,
  type Movement,
  matchKey,
} from "../src/input/key-map.js";
import { facePanel, INTERACTION_DISTANCE } from "../src/navigation/face-panel.js";
import { walkStep } from "../src/navigation/navigation-controller.js";
import { cameraMarkerPoints, overviewCells } from "../src/overlays/overview-map-model.js";
import { buildAppearanceRegistry } from "../src/render-model/appearances.js";
import {
  type Camera,
  drawnEquipment,
  faceIndicators,
  renderSettings,
  visibleComponents,
  visibleLinks,
} from "../src/render-model/draw-set.js";
import {
  buildEquipmentInstances,
  type EquipmentInstanceInput,
  equipmentFrameBatches,
} from "../src/render-model/equipment-instances.js";
import { CAMERA_NEAR, HALL_FOV_Y, hallCamera, threeCameraParams } from "../src/renderer/camera.js";
import { COMPONENT_DRAW_DISTANCE_RANGE } from "../src/settings/settings.js";
import {
  type DisplayedState,
  fromLayoutAndState,
  isEquipmentResolved,
} from "../src/state/displayed-state.js";
import { arbPublicDeclarations, COMPUTE_PUBLIC_DECLARATION } from "./support/arb/declarations.js";
import {
  arbDataHallLayout,
  pitchOf,
  poseOf,
  standaloneLayoutAndState,
} from "./support/arb/geometry.js";
import { arbDisplayedState } from "./support/arb/hall-state.js";
import { digestOf } from "./support/digest.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 300_000;
/** Float slack of the Rack-local comparison, in metres. */
const TOLERANCE = 1e-9;
/** The old default aisle width, which the Rack-local comparison passes explicitly. */
const ORIGINAL_DEFAULT_AISLE_WIDTH = 1.2;
const FACES: readonly PanelFace[] = ["front", "rear"];
const REGISTRY = buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART]).registry;

// ---- Poses ------------------------------------------------------------------------------------

/**
 * A level pose. Every level pose of this file is built here (bugfix task 4.7 adds `pitch: 0`, and
 * changes nothing else in this file).
 */
function levelPose(position: Vec3, heading: number): Pose {
  return { position, heading, pitch: 0 };
}

/** The pose with the given pitch, whether or not `Pose` has the field. */
function withPitch(pose: Pose, pitch: number): Pose {
  return poseOf(pose.position, pose.heading, pitch);
}

/** The `pitch` field of any output, 0 when it has none. */
function pitchField(value: object): number {
  const pitch: unknown = Reflect.get(value, "pitch");
  return typeof pitch === "number" ? pitch : 0;
}

/** The fields of a pose that the unfixed code has. */
function posePart(pose: Pose): { position: Vec3; heading: number } {
  return { position: pose.position, heading: pose.heading };
}

// ---- Arbitraries ------------------------------------------------------------------------------

/** A number from `min` to `max` in thousandths. */
const thousandths = (min: number, max: number): fc.Arbitrary<number> =>
  fc.integer({ min: Math.round(min * 1000), max: Math.round(max * 1000) }).map((n) => n / 1000);

const fraction = (): fc.Arbitrary<number> => thousandths(0, 1);

/** Headings: the axis directions often, and any angle from -4π to 4π. */
const arbAnyHeading = (): fc.Arbitrary<number> =>
  fc.oneof(
    fc.constantFrom(0, Math.PI / 2, Math.PI, -Math.PI / 2),
    fc.double({ min: -4 * Math.PI, max: 4 * Math.PI, noNaN: true, noDefaultInfinity: true }),
  );

/** Eye heights: 1.6 m often, and any from 0.1 m to 3 m. */
const arbEyeHeight = (): fc.Arbitrary<number> =>
  fc.oneof(
    { weight: 3, arbitrary: fc.constant(EYE_HEIGHT) },
    { weight: 1, arbitrary: thousandths(0.1, 3) },
  );

/** A lens of this file, or null for the Hall_Renderer's lens (`hallCamera`). */
type BaselineLens = Omit<Camera, "pose"> | null;

const arbLens = (): fc.Arbitrary<BaselineLens> =>
  fc.oneof(
    { weight: 1, arbitrary: fc.constant(null) },
    {
      weight: 2,
      arbitrary: fc
        .record({
          fovDegrees: fc.oneof(fc.constant(60), fc.integer({ min: 20, max: 110 })),
          aspect: fc.oneof(fc.constantFrom(16 / 9, 4 / 3, 1), thousandths(0.5, 3)),
          near: fc.oneof(fc.constant(CAMERA_NEAR), thousandths(0.01, 0.5)),
          far: fc.oneof(fc.constant(500), thousandths(0.5, 200)),
        })
        .map(({ fovDegrees, aspect, near, far }) => ({
          fovY: (fovDegrees * Math.PI) / 180,
          aspect,
          near,
          far: far === 500 ? far : near + far,
        })),
    },
  );

function cameraWith(geometry: HallGeometry, pose: Pose, lens: BaselineLens): Camera {
  return lens === null ? hallCamera(pose, 16 / 9, geometry.bounds) : { ...lens, pose };
}

/**
 * Explicit geometry options: `aisleWidth` always given, from 0 to 4 m with the old default, the
 * minimum, and the new default drawn often; `crossAisleWidth` given or omitted.
 */
const arbExplicitOptions = (): fc.Arbitrary<Partial<GeometryOptions>> =>
  fc.record(
    {
      aisleWidth: fc.oneof(
        { weight: 2, arbitrary: fc.constantFrom(MIN_AISLE_WIDTH, 3, 0.6) },
        { weight: 3, arbitrary: thousandths(MIN_AISLE_WIDTH, 4) },
        { weight: 1, arbitrary: thousandths(0, MIN_AISLE_WIDTH) },
      ),
      crossAisleWidth: fc.oneof(fc.constant(2.4), thousandths(0, 4)),
    },
    { requiredKeys: ["aisleWidth"] },
  );

/**
 * Level cameras in and around the hall: most stand in front of or behind a random Equipment face
 * and look roughly at it; the rest stand anywhere within 2 m of the walls, with any heading.
 */
function arbLevelCamera(geometry: HallGeometry): fc.Arbitrary<Camera> {
  const { bounds } = geometry;
  const anywhere = fc
    .record({
      u: fraction(),
      v: fraction(),
      y: arbEyeHeight(),
      heading: arbAnyHeading(),
      lens: arbLens(),
    })
    .map(({ u, v, y, heading, lens }) => {
      const x = bounds.minX - 2 + u * (bounds.maxX - bounds.minX + 4);
      const z = bounds.minZ - 2 + v * (bounds.maxZ - bounds.minZ + 4);
      return cameraWith(geometry, levelPose(vec3(x, y, z), heading), lens);
    });
  const faces: PlaneRect[] = [...geometry.equipment.values()].flatMap((e) => [
    e.frontFace,
    e.rearFace,
  ]);
  if (faces.length === 0) return anywhere;
  const near = fc
    .record({
      face: fc.constantFrom(...faces),
      out: fc.oneof(
        { weight: 5, arbitrary: thousandths(0.1, 8) },
        { weight: 1, arbitrary: thousandths(-2, -0.1) },
      ),
      lateral: thousandths(-3, 3),
      y: arbEyeHeight(),
      jitter: fc.oneof(fc.constant(0), thousandths(-0.8, 0.8)),
      lens: arbLens(),
    })
    .map(({ face, out, lateral, y, jitter, lens }) => {
      const x = face.center.x + face.normal.x * out + face.right.x * lateral;
      const z = face.center.z + face.normal.z * out + face.right.z * lateral;
      const heading = Math.atan2(face.center.x - x, face.center.z - z) + jitter;
      return cameraWith(geometry, levelPose(vec3(x, y, z), heading), lens);
    });
  return fc.oneof({ weight: 1, arbitrary: anywhere }, { weight: 3, arbitrary: near });
}

/** A displayed state over generated declarations, with or without references that do not resolve. */
const arbDeclaredState = (): fc.Arbitrary<{
  state: DisplayedState;
  decls: readonly ExtensionDeclarationPublic[];
}> =>
  arbPublicDeclarations().chain((set) =>
    fc.record({
      decls: fc.constant(set.declarations),
      state: fc.oneof(
        { weight: 3, arbitrary: arbDisplayedState(set, { maxComponentsPerEntity: 3 }) },
        { weight: 1, arbitrary: arbDisplayedState(set, { dangling: true }) },
      ),
    }),
  );

/** A displayed state of a generated Layout, with one resolved, Healthy entity per placement. */
const arbLayoutState = (layout: fc.Arbitrary<DataHall>) =>
  layout.map((hall) => ({
    state: fromLayoutAndState(standaloneLayoutAndState(hall)),
    decls: [COMPUTE_PUBLIC_DECLARATION] as readonly ExtensionDeclarationPublic[],
  }));

/**
 * The halls of the direct properties: simulated halls over generated declarations (Host_Racks,
 * VM_Racks, Hosting_Associations, Components, Links, Extension Equipment), and Layouts over every
 * Rack_Kind of `GEOMETRY_RACK_KINDS`, among them Switch_Equipment and Generic_Equipment.
 */
const arbHallState = () =>
  fc.oneof(
    { weight: 1, arbitrary: arbDeclaredState() },
    { weight: 1, arbitrary: arbLayoutState(arbDataHallLayout({ maxRows: 6, maxRacksPerRow: 12 })) },
  );

// ---- Rack-local coordinates -------------------------------------------------------------------

/** The Rack's origin: the centre of its footprint on the floor. */
function rackOrigin(rack: RackPlacement): Vec3 {
  const fp = rack.footprint;
  return vec3((fp.minX + fp.maxX) / 2, 0, (fp.minZ + fp.maxZ) / 2);
}

const POINT_KEYS = new Set(["center", "beacon", "min", "max"]);
const RECT_KEYS = new Set(["footprint"]);
const MATRIX_KEYS = new Set(["matrix", "transform"]);
/** World x and z of the cable manager channels (hall-polish, `RackPlacement.cableManagerLanes`). */
const X_KEYS = new Set(["acrossFrom", "acrossTo"]);
const Z_KEYS = new Set(["deepFrom", "deepTo"]);

/**
 * The value with every position moved by `-origin`: the points under `center`, `beacon`, `min`,
 * and `max`, the rectangles under `footprint`, the translation of the matrices under `matrix`
 * and `transform`, and the x and z of the cable channels. Directions are left as they are. Maps
 * and Sets become lists in their order.
 */
function localize(value: unknown, origin: Vec3, key = ""): unknown {
  if (typeof value === "number" && X_KEYS.has(key)) return value - origin.x;
  if (typeof value === "number" && Z_KEYS.has(key)) return value - origin.z;
  if (value instanceof Map) return [...value].map(([k, v]) => [k, localize(v, origin)]);
  if (value instanceof Set) return [...value].map((v) => localize(v, origin));
  if (Array.isArray(value)) {
    if (MATRIX_KEYS.has(key) && value.length === 16) {
      return value.map((v: number, i) =>
        i === 12 ? v - origin.x : i === 13 ? v - origin.y : i === 14 ? v - origin.z : v,
      );
    }
    return value.map((v) => localize(v, origin));
  }
  if (typeof value === "object" && value !== null) {
    if (POINT_KEYS.has(key)) {
      const p = value as Vec3;
      return { x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z };
    }
    if (RECT_KEYS.has(key)) {
      const r = value as Rect;
      return {
        minX: r.minX - origin.x,
        minZ: r.minZ - origin.z,
        maxX: r.maxX - origin.x,
        maxZ: r.maxZ - origin.z,
      };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = localize(v, origin, k);
    return out;
  }
  return value;
}

/** The first place where `a` and `b` differ by more than `TOLERANCE`, or undefined. */
function firstDifference(a: unknown, b: unknown, path = "$"): string | undefined {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= TOLERANCE ? undefined : `${path}: ${a} differs from ${b}`;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return `${path}: a list and a non-list`;
    if (a.length !== b.length) return `${path}: length ${a.length} differs from ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const d = firstDifference(a[i], b[i], `${path}[${i}]`);
      if (d !== undefined) return d;
    }
    return undefined;
  }
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (ka.join("|") !== kb.join("|")) return `${path}: keys ${ka} differ from ${kb}`;
    for (const k of ka) {
      const d = firstDifference(Reflect.get(a, k), Reflect.get(b, k), `${path}.${k}`);
      if (d !== undefined) return d;
    }
    return undefined;
  }
  return a === b ? undefined : `${path}: ${String(a)} differs from ${String(b)}`;
}

function expectSameLocal(a: unknown, b: unknown, what: string): void {
  expect(firstDifference(a, b), `${what}: Rack-local values are equal`).toBeUndefined();
}

function placedRack(geometry: HallGeometry, id: RackId): RackPlacement {
  const rack = geometry.racks.get(id);
  if (rack === undefined) throw new Error(`The geometry places ${id}.`);
  return rack;
}

function rackFace(rack: RackPlacement, face: PanelFace): PlaneRect {
  return face === "front" ? rack.frontFace : rack.rearFace;
}

/** The Rack ids of the Layout, sorted. */
function rackIds(state: DisplayedState): RackId[] {
  return state.layout.rows.flatMap((row) => row.racks.map((rack) => rack.id)).sort();
}

/** The entity keys of the Rack's placements. */
function rackEquipment(state: DisplayedState, id: RackId): EntityKey[] {
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      if (rack.id === id) return rack.placements.map((p) => p.entityKey);
    }
  }
  return [];
}

/** The default geometry and the original default geometry, `{ aisleWidth: 1.2 }`. */
function bothGeometries(state: DisplayedState): { fixed: HallGeometry; original: HallGeometry } {
  return {
    fixed: placeHall(state.layout),
    original: placeHall(state.layout, { aisleWidth: ORIGINAL_DEFAULT_AISLE_WIDTH }),
  };
}

// ---- The recorded baseline --------------------------------------------------------------------

const BASELINE_SEED = 20_261_127;
const BASELINE_CASES = 100;
const BASELINE_URL = new URL("./support/low-equipment-baseline.json", import.meta.url);
const BASELINE_PATH = "packages/client/test/support/low-equipment-baseline.json";

interface BaselineFile {
  about: string;
  seed: number;
  digests: Record<string, string>;
}

/** The part of `node:fs/promises` that the baseline uses; the client has no Node types. */
interface BaselineFs {
  readFile(path: URL, encoding: "utf8"): Promise<string>;
  writeFile(path: URL, data: string, encoding: "utf8"): Promise<void>;
}

async function nodeFs(): Promise<BaselineFs> {
  const specifier = "node:fs/promises";
  return (await import(/* @vite-ignore */ specifier)) as BaselineFs;
}

/** The value of an environment variable, read without Node types. */
function environmentVariable(name: string): string | undefined {
  const proc: unknown = Reflect.get(globalThis, "process");
  if (typeof proc !== "object" || proc === null) return undefined;
  const env: unknown = Reflect.get(proc, "env");
  if (typeof env !== "object" || env === null) return undefined;
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" ? value : undefined;
}

/**
 * The recording mode: `RACKWALK_RECORD_BASELINE=1` records every group,
 * `RACKWALK_RECORD_BASELINE=components` records only the `level-camera-components` group, and
 * `RACKWALK_RECORD_BASELINE=<group>` (`explicit-geometry`, `level-camera`, or
 * `level-camera-components`) records only that group; every group not recorded is compared with
 * the file.
 */
const RECORD_MODE = environmentVariable("RACKWALK_RECORD_BASELINE");
const COMPONENTS_GROUP = "level-camera-components";

function recordsGroup(group: string): boolean {
  return (
    RECORD_MODE === "1" ||
    RECORD_MODE === group ||
    (RECORD_MODE === "components" && group === COMPONENTS_GROUP)
  );
}

function parseBaseline(text: string): BaselineFile {
  const parsed: unknown = JSON.parse(text);
  const digests: unknown =
    typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "digests") : undefined;
  const seed: unknown =
    typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "seed") : undefined;
  if (typeof digests !== "object" || digests === null || typeof seed !== "number") {
    throw new Error(`${BASELINE_PATH} is not a baseline file.`);
  }
  const out: Record<string, string> = {};
  for (const [id, digest] of Object.entries(digests)) {
    if (typeof digest === "string") out[id] = digest;
  }
  return { about: "", seed, digests: out };
}

const BASELINE_ABOUT =
  "SHA-256 digests of the outputs of the unfixed code for the preservation cases of the bugfix " +
  "low-equipment-not-visible (test/low-equipment-visible.preservation.property.test.ts). " +
  "Recorded once with RACKWALK_RECORD_BASELINE=1 before the fix; never re-record after it. " +
  "The level-camera digests were split into level-camera and level-camera-components " +
  "(visibleComponents and visibleLinks only) before the bugfix " +
  "component-labels-and-marker-overlap, which moves Component positions on purpose; only the " +
  "level-camera-components entries are recorded again, once, with " +
  "RACKWALK_RECORD_BASELINE=components after that fix. The spec hall-polish re-recorded every " +
  "group once with RACKWALK_RECORD_BASELINE=1 for its Rack_Frame geometry (decisions item 16), " +
  "which moves Rack_Slots and Equipment faces on purpose, and once more for the Cooling_Units at " +
  "the outer Row ends and the Decoration of hall-polish task 8.2 (decisions item 28), which move " +
  "every Rack along x and grow the floor on purpose. Hall-polish task 9.1 re-recorded only the " +
  "level-camera-components group with RACKWALK_RECORD_BASELINE=components for the cable lanes " +
  "and risers of design choice 9 (decisions item 51), which move the Link routes on purpose. " +
  "Hall-polish task 10.4 re-recorded only the explicit-geometry group with " +
  "RACKWALK_RECORD_BASELINE=explicit-geometry for the wider Row sign plate (ROW_SIGN_WIDTH " +
  "0.8 to 1.0 m and ROW_SIGN_HEIGHT 0.3 to 0.36 m in geometry/place-hall.ts, hall-polish " +
  "Requirement 9, criterion 4), which changes the Row sign rectangles on purpose. Hall-view " +
  "task 28.6 re-recorded every group once with RACKWALK_RECORD_BASELINE=1 for the zone blocks " +
  "of Requirement 11 (design choices 29 to 31; decisions items 43 to 53), which move the Rows " +
  "along the hall and fix the side widths on purpose. Hall-polish task 51.2 re-recorded every " +
  "group once with RACKWALK_RECORD_BASELINE=1 for the 1.0 m Rack depth (RACK_DEPTH 1.2 to " +
  "1.0 m in geometry/place-hall.ts, Requirement 39, design choice 39, decisions item 93), " +
  "which shortens every Row band and Cooling_Unit and moves the Rows, Racks, faces, aisles, " +
  "and trays along the hall (z only) on purpose. Hall-polish task 52.1 re-recorded only the " +
  "explicit-geometry group with RACKWALK_RECORD_BASELINE=explicit-geometry for the Rack_Core " +
  "(RackPlacement.core in geometry/place-hall.ts, Requirement 38, design choice 41), which adds " +
  "one field to every Rack placement on purpose; with that field left out, every recorded " +
  "digest was unchanged. Hall-polish task 53.4 re-recorded every group once with " +
  "RACKWALK_RECORD_BASELINE=1 for the side width W of task 53.1 (the longest Row rounded up to " +
  "a multiple of 5, at least 5, in place of the larger of Racks_Per_Row and the longest Row; " +
  "Requirement 44, design choice 48, decisions item 88), which moves the cross aisle, the far " +
  "wall, and every Row along x in steps of 3.0 m on purpose and adds HallGeometry.sideRacks and " +
  "Decoration.freeRackPositions; with the earlier width and those two fields, every recorded " +
  "digest was unchanged. Hall-polish task 57.2 re-recorded only the level-camera-components " +
  "group with RACKWALK_RECORD_BASELINE=components for the Kind_Tag in place of the 80 mm " +
  "marker band (Requirement 29, criterion 13; Requirement 32; design choice 46; decisions item " +
  "90), whose Component_Area moves the Components of the front faces into the Pattern_Zone on " +
  "purpose; with the former area rule, every recorded digest was unchanged. Hall-polish task " +
  "64.1 re-recorded only the explicit-geometry group with " +
  "RACKWALK_RECORD_BASELINE=explicit-geometry for the Zone_Label on the signs (ROW_SIGN_HEIGHT " +
  "0.36 to 0.46 m and AISLE_SIGN_HEIGHT 0.3 to 0.4 m in geometry/place-hall.ts, and the new " +
  "RowSign.zoneLabel and AisleSign.zoneLabel; Requirement 41, design choice 45), which changes " +
  "the Row sign and aisle sign rectangles on purpose; with the earlier heights and those two " +
  "fields left out, every recorded digest was unchanged. Hall-polish task 64.2 re-recorded only " +
  "the explicit-geometry group with RACKWALK_RECORD_BASELINE=explicit-geometry for the new " +
  "RowPlacement.zoneLabel and BlockPlacement.zoneLabel in geometry/place-hall.ts (Requirement " +
  "41, criteria 6 and 7, design choice 45), which add one field to every Row and block on " +
  "purpose; with those two fields left out, every recorded digest was unchanged. Hall-polish " +
  "task 70.5 checked every group for the 2.0 m default aisle (DEFAULT_AISLE_WIDTH 3.0 to 2.0 m) " +
  "and the Hall_Entrance pitch (ENTRANCE_PITCH, decisions item 113) in geometry/place-hall.ts: " +
  "every case passes an explicit aisleWidth and a digest leaves out pitch, so every recorded " +
  "digest was unchanged and only this text was written again.";

/**
 * In record mode, writes the group's digests into the baseline file, keeping the other groups.
 * Otherwise compares them with the file, which must exist and hold exactly the group's cases.
 */
async function checkBaseline(group: string, digests: ReadonlyMap<string, string>): Promise<void> {
  const fs = await nodeFs();
  if (recordsGroup(group)) {
    let kept: Record<string, string> = {};
    try {
      kept = parseBaseline(await fs.readFile(BASELINE_URL, "utf8")).digests;
    } catch {
      kept = {};
    }
    const all = new Map(Object.entries(kept).filter(([id]) => !id.startsWith(`${group}/`)));
    for (const [id, digest] of digests) all.set(id, digest);
    const sorted = Object.fromEntries([...all].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    const file: BaselineFile = { about: BASELINE_ABOUT, seed: BASELINE_SEED, digests: sorted };
    await fs.writeFile(BASELINE_URL, `${JSON.stringify(file, null, 2)}\n`, "utf8");
    return;
  }
  let text: string;
  try {
    text = await fs.readFile(BASELINE_URL, "utf8");
  } catch (error) {
    throw new Error(
      `The recorded baseline ${BASELINE_PATH} is missing. Record it once on the unfixed code ` +
        `with RACKWALK_RECORD_BASELINE=1 (${String(error)}).`,
    );
  }
  const recorded = parseBaseline(text);
  expect(recorded.seed, "the baseline was recorded with this seed").toBe(BASELINE_SEED);
  const recordedIds = Object.keys(recorded.digests)
    .filter((id) => id.startsWith(`${group}/`))
    .sort();
  expect(recordedIds, `the baseline holds the cases of ${group}`).toEqual(
    [...digests.keys()].sort(),
  );
  const changed = [...digests]
    .filter(([id, digest]) => recorded.digests[id] !== digest)
    .map(([id]) => id);
  expect(changed, `the outputs of these ${group} cases differ from the recorded baseline`).toEqual(
    [],
  );
}

const caseId = (group: string, i: number) => `${group}/${String(i).padStart(3, "0")}`;

// ---- Level-camera outputs ---------------------------------------------------------------------

interface LevelCameraCase {
  state: DisplayedState;
  decls: readonly ExtensionDeclarationPublic[];
  geometry: HallGeometry;
  cameras: Camera[];
  stored: { componentDrawDistance: number; reducedDetailMode: boolean };
  layersOn: ReadonlySet<string>;
  viewport: Viewport;
  pixels: { u: number; v: number }[];
}

const arbLevelCameraCase: fc.Arbitrary<LevelCameraCase> = arbPublicDeclarations()
  .chain((set) =>
    fc.record({
      decls: fc.constant(set.declarations),
      state: fc.oneof(
        { weight: 3, arbitrary: arbDisplayedState(set, { maxComponentsPerEntity: 3 }) },
        { weight: 1, arbitrary: arbDisplayedState(set, { dangling: true }) },
      ),
      options: arbExplicitOptions(),
      stored: fc.record({
        componentDrawDistance: fc.oneof(
          fc.constantFrom(COMPONENT_DRAW_DISTANCE_RANGE.min, 10, COMPONENT_DRAW_DISTANCE_RANGE.max),
          thousandths(COMPONENT_DRAW_DISTANCE_RANGE.min, COMPONENT_DRAW_DISTANCE_RANGE.max),
        ),
        reducedDetailMode: fc.boolean(),
      }),
      layersOn: fc
        .subarray(set.declarations.map((d) => d.name))
        .map((names): ReadonlySet<string> => new Set(names)),
      viewport: fc.record({
        width: fc.integer({ min: 1, max: 2560 }),
        height: fc.integer({ min: 1, max: 1440 }),
      }),
      pixels: fc.array(fc.record({ u: fraction(), v: fraction() }), { minLength: 3, maxLength: 3 }),
    }),
  )
  .chain(({ options, ...rest }) => {
    const geometry = placeHall(rest.state.layout, options);
    return fc
      .array(arbLevelCamera(geometry), { minLength: 4, maxLength: 4 })
      .map((cameras) => ({ ...rest, geometry, cameras }));
  });

/** Every view result of the level cameras of the case, with only the fields of the unfixed code. */
function levelCameraOutputs(c: LevelCameraCase) {
  const settings = renderSettings(c.stored, c.layersOn, c.decls);
  return c.cameras.map((camera) => {
    const params = threeCameraParams(camera);
    return {
      pose: posePart(camera.pose),
      lens: { fovY: camera.fovY, aspect: camera.aspect, near: camera.near, far: camera.far },
      drawnEquipment: drawnEquipment(c.state, c.geometry, camera),
      faceIndicators: faceIndicators(c.state, c.geometry, camera),
      visibleComponents: visibleComponents(c.state, c.geometry, camera, settings),
      visibleLinks: visibleLinks(c.state, c.geometry, camera, settings),
      pointerRays: c.pixels.map(({ u, v }) => {
        const ray = pointerRay(camera, u * c.viewport.width, v * c.viewport.height, c.viewport);
        return { origin: ray.origin, direction: ray.direction };
      }),
      viewProjection: cameraViewProjection(camera),
      threeCamera: {
        fov: params.fov,
        aspect: params.aspect,
        near: params.near,
        far: params.far,
        position: params.position,
        yaw: params.yaw,
      },
    };
  });
}

/** The explicit-width geometry with only the fields of the unfixed code. */
function geometryOutputs(geometry: HallGeometry) {
  return { ...geometry, entrance: posePart(geometry.entrance) };
}

// ---- The unfixed key map ----------------------------------------------------------------------

/**
 * The bindings of `HALL_KEY_BINDINGS` on the unfixed code, in Keyboard_Help order. The Left and
 * Right arrows turn the camera since `.kiro/specs/turning-needs-right-button` (its Property 5:
 * every key other than the arrows keeps its command), so their rows follow the movement rows.
 */
const UNFIXED_BINDINGS: readonly KeyBinding[] = [
  { command: "moveForward", match: { by: "code", value: "KeyW" }, label: "W" },
  { command: "moveForward", match: { by: "code", value: "ArrowUp" }, label: "Up arrow" },
  { command: "moveLeft", match: { by: "code", value: "KeyA" }, label: "A" },
  { command: "moveBackward", match: { by: "code", value: "KeyS" }, label: "S" },
  { command: "moveBackward", match: { by: "code", value: "ArrowDown" }, label: "Down arrow" },
  { command: "moveRight", match: { by: "code", value: "KeyD" }, label: "D" },
  { command: "turnLeft", match: { by: "code", value: "ArrowLeft" }, label: "Left arrow" },
  { command: "turnRight", match: { by: "code", value: "ArrowRight" }, label: "Right arrow" },
  { command: "select", match: { by: "key", value: "Enter" }, label: "Enter" },
  { command: "toggleInteractive", match: { by: "key", value: " " }, label: "Space" },
  { command: "escape", match: { by: "key", value: "Escape" }, label: "Escape" },
  { command: "clearSelection", match: { by: "key", value: "c" }, label: "C" },
  { command: "clearSelection", match: { by: "key", value: "Escape" }, label: "Escape" },
  { command: "nextFocus", match: { by: "key", value: "Tab", shift: false }, label: "Tab" },
  { command: "previousFocus", match: { by: "key", value: "Tab", shift: true }, label: "Shift+Tab" },
  { command: "faceOtherPanel", match: { by: "key", value: "," }, label: "Comma (,)" },
  { command: "nextIssue", match: { by: "key", value: "n" }, label: "N" },
  { command: "overviewMap", match: { by: "key", value: "m" }, label: "M" },
];

/**
 * The command that each key press of the unfixed key map gives, by binding: a key bound twice
 * gives the command of its first binding (Escape gives `escape`, and the shell clears the
 * selection when no panel is interactive). The Left and Right arrows give `turnLeft` and
 * `turnRight` since `.kiro/specs/turning-needs-right-button` (its Property 5: every key other
 * than the arrows keeps its command).
 */
const UNFIXED_COMMANDS: readonly {
  press: Pick<KeyInput, "code" | "key">;
  shift?: boolean;
  command: HallCommand;
}[] = [
  { press: { code: "KeyW", key: "w" }, command: "moveForward" },
  { press: { code: "ArrowUp", key: "ArrowUp" }, command: "moveForward" },
  { press: { code: "KeyA", key: "a" }, command: "moveLeft" },
  { press: { code: "ArrowLeft", key: "ArrowLeft" }, command: "turnLeft" },
  { press: { code: "KeyS", key: "s" }, command: "moveBackward" },
  { press: { code: "ArrowDown", key: "ArrowDown" }, command: "moveBackward" },
  { press: { code: "KeyD", key: "d" }, command: "moveRight" },
  { press: { code: "ArrowRight", key: "ArrowRight" }, command: "turnRight" },
  { press: { code: "Enter", key: "Enter" }, command: "select" },
  { press: { code: "Space", key: " " }, command: "toggleInteractive" },
  { press: { code: "Escape", key: "Escape" }, command: "escape" },
  { press: { code: "KeyC", key: "c" }, command: "clearSelection" },
  { press: { code: "Tab", key: "Tab" }, shift: false, command: "nextFocus" },
  { press: { code: "Tab", key: "Tab" }, shift: true, command: "previousFocus" },
  { press: { code: "Comma", key: "," }, command: "faceOtherPanel" },
  { press: { code: "KeyN", key: "n" }, command: "nextIssue" },
  { press: { code: "KeyM", key: "m" }, command: "overviewMap" },
];

/** A layout that moves the letters: the movement keys keep their codes, the letters change. */
const OTHER_LAYOUT_LETTERS: Readonly<Record<string, string>> = { w: "z", a: "q", s: "s", d: "d" };

// ---- The properties ---------------------------------------------------------------------------

describe("Property 2 (Rack-local): the default geometry equals the 1.2 m geometry in each Rack's coordinates", () => {
  it(
    "keeps Rack size, Rack_Slot heights, Equipment boxes and faces, Rack order, Row facing, the blocks and sides, and the Hall_Entrance on the cross aisle",
    () => {
      let racks = 0;
      let equipment = 0;
      fc.assert(
        fc.property(arbHallState(), ({ state }) => {
          const { fixed, original } = bothGeometries(state);
          expect([...fixed.racks.keys()].sort()).toEqual([...original.racks.keys()].sort());
          expect([...fixed.equipment.keys()].sort()).toEqual([...original.equipment.keys()].sort());
          // The blocks are the same, in the same order, and the Hall_Entrance stands on the
          // cross aisle in both geometries (Requirement 11, criteria 1 and 6).
          expect(fixed.blocks.map((b) => [b.id, [...b.rows]])).toEqual(
            original.blocks.map((b) => [b.id, [...b.rows]]),
          );
          for (const g of [fixed, original]) {
            const entrance = vec2(g.entrance.position.x, g.entrance.position.z);
            expect(
              rectContains(g.crossAisle, entrance),
              "the Hall_Entrance is on the cross aisle",
            ).toBe(true);
          }
          for (const [id, rack] of original.racks) {
            const other = placedRack(fixed, id);
            expectSameLocal(
              localize(other, rackOrigin(other)),
              localize(rack, rackOrigin(rack)),
              `Rack ${id}`,
            );
            racks += 1;
          }
          for (const [key, item] of original.equipment) {
            const other = fixed.equipment.get(key);
            expect(other, `${key} is placed`).toBeDefined();
            if (other === undefined) continue;
            expectSameLocal(
              localize(other, rackOrigin(placedRack(fixed, other.rack))),
              localize(item, rackOrigin(placedRack(original, item.rack))),
              `Equipment ${key}`,
            );
            equipment += 1;
          }
          for (const [id, row] of original.rows) {
            const other = fixed.rows.get(id);
            expect(other, `Row ${id} is placed`).toBeDefined();
            if (other === undefined) continue;
            expect(other.racks, `the Rack order of ${id}`).toEqual(row.racks);
            expect(other.facing, `the facing of ${id}`).toBe(row.facing);
            expect(other.block, `the block of ${id}`).toBe(row.block);
            expect(other.side, `the side of ${id}`).toBe(row.side);
            expect(other.indexInBlock, `the index in block of ${id}`).toBe(row.indexInBlock);
            expect(other.indexOnSide, `the index on side of ${id}`).toBe(row.indexOnSide);
            expect(other.position).toBe(row.position);
            // Racks stand side by side along +x in Row order, in both geometries.
            for (const g of [fixed, original]) {
              const placed = (g.rows.get(id)?.racks ?? []).map(
                (r) => placedRack(g, r).footprint.minX,
              );
              for (let k = 1; k < placed.length; k++) {
                expect((placed[k] ?? 0) - (placed[k - 1] ?? 0)).toBeCloseTo(RACK_WIDTH, 9);
              }
            }
          }
        }),
        { numRuns: NUM_RUNS },
      );
      expect(racks).toBeGreaterThan(NUM_RUNS);
      expect(equipment).toBeGreaterThan(NUM_RUNS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "gives the same faceIndicators and batch instances, in Rack-local coordinates, for level cameras within 1.2 m of a face",
    () => {
      const seen = { shown: 0, hidden: 0, unresolved: 0 };
      const arbRelativeCamera = fc.record({
        rack: fc.nat(),
        face: fc.constantFrom<PanelFace>(...FACES),
        standoff: thousandths(0.05, ORIGINAL_DEFAULT_AISLE_WIDTH),
        lateral: thousandths(-1.5, 1.5),
        y: arbEyeHeight(),
        jitter: fc.oneof(fc.constant(0), thousandths(-1.2, 1.2)),
        lens: arbLens(),
      });
      fc.assert(
        fc.property(
          arbHallState(),
          fc.array(arbRelativeCamera, { minLength: 1, maxLength: 3 }),
          ({ state, decls }, relatives) => {
            const ids = rackIds(state);
            if (ids.length === 0) return;
            const geometries = bothGeometries(state);
            const instancesOf = (geometry: HallGeometry) => {
              const input: EquipmentInstanceInput = {
                state,
                geometry,
                registry: REGISTRY,
                declarations: decls,
              };
              return buildEquipmentInstances(input);
            };
            const instances = {
              fixed: instancesOf(geometries.fixed),
              original: instancesOf(geometries.original),
            };
            for (const relative of relatives) {
              const id = ids[relative.rack % ids.length] as RackId;
              const keys = new Set(rackEquipment(state, id));
              const view = (which: "fixed" | "original") => {
                const geometry = geometries[which];
                const rack = placedRack(geometry, id);
                const origin = rackOrigin(rack);
                const normal = rackFace(rack, relative.face).normal;
                const out = RACK_DEPTH / 2 + relative.standoff;
                const position = vec3(
                  origin.x + normal.x * out + relative.lateral,
                  relative.y,
                  origin.z + normal.z * out,
                );
                const heading = headingOf({ x: -normal.x, z: -normal.z }) + relative.jitter;
                // The same lens in both halls: the Hall_Renderer's far plane depends on the walls.
                const lens = relative.lens ?? {
                  fovY: HALL_FOV_Y,
                  aspect: 16 / 9,
                  near: CAMERA_NEAR,
                  far: 500,
                };
                const camera: Camera = { ...lens, pose: levelPose(position, heading) };
                const all = faceIndicators(state, geometry, camera);
                const indicators = all.filter((i) => keys.has(i.entityKey));
                const batches = equipmentFrameBatches(instances[which], indicators);
                return { geometry, origin, all, indicators, batches, instances: instances[which] };
              };
              const a = view("original");
              const b = view("fixed");
              expect(b.indicators, `faceIndicators of ${id}`).toEqual(a.indicators);
              expectSameLocal(
                localize(b.batches, b.origin),
                localize(a.batches, a.origin),
                `batches of ${id}`,
              );

              for (const v of [a, b]) {
                // Unresolved Equipment has no instance and no indicator.
                for (const key of v.geometry.equipment.keys()) {
                  if (isEquipmentResolved(state, key)) continue;
                  seen.unresolved += 1;
                  expect(v.instances.has(key), `unresolved ${key} has no instance`).toBe(false);
                  expect(
                    v.all.some((i) => i.entityKey === key),
                    `unresolved ${key} has no indicator`,
                  ).toBe(false);
                }
                // Out-of-view faces of the Rack's Equipment draw nothing.
                const plates = [...v.batches.plates.values()].flat();
                for (const key of keys) {
                  const instance = v.instances.get(key);
                  if (instance === undefined) continue;
                  for (const face of FACES) {
                    const shown = v.indicators.some(
                      (i) => i.entityKey === key && i.face === face && i.statusLed,
                    );
                    const plate = (face === "front" ? instance.front : instance.rear).plate;
                    if (shown) seen.shown += 1;
                    else seen.hidden += 1;
                    expect(
                      plates.includes(plate),
                      `${key} ${face} plate drawn exactly when shown`,
                    ).toBe(shown);
                  }
                }
              }
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
      expect(seen.shown).toBeGreaterThan(0);
      expect(seen.hidden).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});

describe("Property 2 (recorded baseline): explicit-width geometry and level-camera outputs", () => {
  it(
    `placeHall with an explicit aisleWidth gives the recorded geometry (${BASELINE_CASES} cases)`,
    async () => {
      const cases = fc.sample(fc.tuple(arbDataHallLayout(), arbExplicitOptions()), {
        seed: BASELINE_SEED,
        numRuns: BASELINE_CASES,
      });
      const digests = new Map<string, string>();
      for (const [i, [hall, options]] of cases.entries()) {
        const geometry = placeHall(hall, options);
        expect(
          pitchOf(geometry.entrance) === ENTRANCE_PITCH,
          "the Hall_Entrance looks down by ENTRANCE_PITCH (hall-polish decisions item 113)",
        ).toBe(true);
        digests.set(caseId("explicit-geometry", i), await digestOf(geometryOutputs(geometry)));
      }
      await checkBaseline("explicit-geometry", digests);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    `every view result of a level camera equals the recorded one (${BASELINE_CASES} cases)`,
    async () => {
      const cases = fc.sample(arbLevelCameraCase, {
        seed: BASELINE_SEED + 1,
        numRuns: BASELINE_CASES,
      });
      const seen = { drawn: 0, components: 0, links: 0 };
      const digests = new Map<string, string>();
      const componentDigests = new Map<string, string>();
      for (const [i, c] of cases.entries()) {
        for (const camera of c.cameras) {
          expect(pitchOf(camera.pose) === 0, "the camera is level").toBe(true);
          expect(pitchField(threeCameraParams(camera)) === 0, "the three.js camera is level").toBe(
            true,
          );
        }
        const outputs = levelCameraOutputs(c);
        for (const o of outputs) {
          seen.drawn += o.drawnEquipment.length;
          seen.components += o.visibleComponents.length;
          seen.links += o.visibleLinks.length;
        }
        const others = outputs.map(({ visibleComponents: _c, visibleLinks: _l, ...rest }) => rest);
        const components = outputs.map((o) => ({
          visibleComponents: o.visibleComponents,
          visibleLinks: o.visibleLinks,
        }));
        digests.set(caseId("level-camera", i), await digestOf(others));
        componentDigests.set(caseId(COMPONENTS_GROUP, i), await digestOf(components));
      }
      // The cases see Equipment, Components, and Links, so the digests cover non-empty draw sets.
      expect(seen.drawn).toBeGreaterThan(0);
      expect(seen.components).toBeGreaterThan(0);
      expect(seen.links).toBeGreaterThan(0);
      await checkBaseline("level-camera", digests);
      await checkBaseline(COMPONENTS_GROUP, componentDigests);
    },
    TEST_TIMEOUT_MS,
  );
});

describe("Property 2 (level and heading-only poses)", () => {
  it(
    "the Hall_Entrance looks down by ENTRANCE_PITCH and every Benchmark_Walk pose is level, with the default and explicit options",
    () => {
      fc.assert(
        fc.property(arbHallState(), arbExplicitOptions(), ({ state }, options) => {
          for (const geometry of [placeHall(state.layout), placeHall(state.layout, options)]) {
            expect(
              pitchOf(geometry.entrance) === ENTRANCE_PITCH,
              "the Hall_Entrance looks down by ENTRANCE_PITCH (hall-polish decisions item 113)",
            ).toBe(true);
            const walk = benchmarkWalk(geometry, state);
            const times = walk.segments.flatMap((s) => [s.start, s.start + s.duration / 2]);
            for (const t of [...times, walk.duration]) {
              expect(
                pitchOf(walkPoseAt(walk, t)) === 0,
                `the Benchmark_Walk pose at ${t} ms is level`,
              ).toBe(true);
            }
          }
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "cameraMarkerPoints and walkStep give the same result for a pose and for that pose with any pitch",
    () => {
      const movements: Movement[] = ["forward", "left", "backward", "right"];
      fc.assert(
        fc.property(
          arbDataHallLayout({ maxRows: 6, maxRacksPerRow: 12 }),
          fc.record({ u: fraction(), v: fraction(), heading: arbAnyHeading() }),
          fc.double({ min: -Math.PI / 3, max: Math.PI / 3, noNaN: true }),
          fc.subarray(movements),
          thousandths(0.5, 5),
          thousandths(0, 0.3),
          (hall, { u, v, heading }, pitch, held, speed, seconds) => {
            const geometry = placeHall(hall);
            const { bounds } = geometry;
            const x = bounds.minX - 1 + u * (bounds.maxX - bounds.minX + 2);
            const z = bounds.minZ - 1 + v * (bounds.maxZ - bounds.minZ + 2);
            const level = levelPose(vec3(x, EYE_HEIGHT, z), heading);
            const pitched = withPitch(level, pitch);
            expect(cameraMarkerPoints(pitched)).toEqual(cameraMarkerPoints(level));
            const heldSet = new Set(held);
            const fromLevel = walkStep(geometry, level, heldSet, speed, seconds);
            const fromPitched = walkStep(geometry, pitched, heldSet, speed, seconds);
            expect(posePart(fromPitched)).toEqual(posePart(fromLevel));
          },
        ),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );
});

describe("Property 2 (keys): every key of the unfixed key map keeps its command", () => {
  it("lists every unfixed binding in HALL_KEY_BINDINGS, in the same order", () => {
    const indices = UNFIXED_BINDINGS.map((binding) =>
      HALL_KEY_BINDINGS.findIndex(
        (b) =>
          b.command === binding.command &&
          b.label === binding.label &&
          JSON.stringify(b.match) === JSON.stringify(binding.match),
      ),
    );
    expect(
      indices.every((i) => i >= 0),
      "every unfixed binding is still bound",
    ).toBe(true);
    expect([...indices].sort((m, n) => m - n)).toEqual(indices);
  });

  it("gives the unfixed command for each key, on any layout, and none with Ctrl, Alt, or Meta", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...UNFIXED_COMMANDS),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.record({ ctrlKey: fc.boolean(), altKey: fc.boolean(), metaKey: fc.boolean() }),
        fc.constantFrom("F6", "F2", "F8", "Insert"),
        (entry, shift, upper, otherLayout, modifiers, focusSwitchKey) => {
          // Only the movement letters move on the other layout: they are matched by `code`.
          const base =
            (otherLayout ? OTHER_LAYOUT_LETTERS[entry.press.key] : undefined) ?? entry.press.key;
          const key = /^[a-z]$/.test(base) && upper ? base.toUpperCase() : base;
          const event: KeyInput = {
            code: entry.press.code,
            key,
            shiftKey: entry.shift ?? shift,
            ctrlKey: false,
            altKey: false,
            metaKey: false,
          };
          expect(matchKey(event, focusSwitchKey)).toBe(entry.command);
          if (modifiers.ctrlKey || modifiers.altKey || modifiers.metaKey) {
            expect(matchKey({ ...event, ...modifiers }, focusSwitchKey)).toBeUndefined();
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("gives focusSwitch for the Focus_Switch_Key, before every other binding", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("F6", "F2", "F8", ",", "n", "Enter"),
        fc.boolean(),
        (focusSwitchKey, shift) => {
          const event: KeyInput = {
            code: "Unidentified",
            key: focusSwitchKey,
            shiftKey: shift,
            ctrlKey: false,
            altKey: false,
            metaKey: false,
          };
          expect(matchKey(event, focusSwitchKey)).toBe("focusSwitch");
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

// ---- Hall invariants on the default geometry --------------------------------------------------

/** Whether every point of the floor segment from `a` to `b`, sampled every 5 cm, is walkable. */
function walkableSegment(geometry: HallGeometry, a: Vec2, b: Vec2): boolean {
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.05));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (!isWalkable(geometry, vec2(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t))) return false;
  }
  return true;
}

/** A walkable point nearest to `p` among the projections onto every wall and footprint edge, and their corners. */
function nearestCandidateDistance(geometry: HallGeometry, p: Vec2): number {
  let best = Number.POSITIVE_INFINITY;
  const clampTo = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  for (const r of [geometry.bounds, ...geometry.obstacles]) {
    const candidates: Vec2[] = [
      vec2(r.minX, clampTo(p.z, r.minZ, r.maxZ)),
      vec2(r.maxX, clampTo(p.z, r.minZ, r.maxZ)),
      vec2(clampTo(p.x, r.minX, r.maxX), r.minZ),
      vec2(clampTo(p.x, r.minX, r.maxX), r.maxZ),
      vec2(r.minX, r.minZ),
      vec2(r.maxX, r.minZ),
      vec2(r.minX, r.maxZ),
      vec2(r.maxX, r.maxZ),
    ];
    for (const q of candidates) {
      if (isWalkable(geometry, q)) best = Math.min(best, Math.hypot(q.x - p.x, q.z - p.z));
    }
  }
  return best;
}

describe("Property 2 (hall invariants): the default geometry keeps the hall-view invariants", () => {
  it(
    "keeps the Rack_Beacon sight lines, the Hall_Entrance on the cross aisle, and every aisle reachable",
    () => {
      fc.assert(
        fc.property(arbHallState(), ({ state }) => {
          const geometry = placeHall(state.layout);
          expect(checkBeaconSightLines(geometry).failures).toEqual([]);
          const entrance = vec2(geometry.entrance.position.x, geometry.entrance.position.z);
          expect(
            rectContains(geometry.crossAisle, entrance),
            "the Hall_Entrance is on the cross aisle",
          ).toBe(true);
          expect(isWalkable(geometry, entrance)).toBe(true);
          for (const aisle of geometry.aisles) {
            const r = aisle.rect;
            const centre = vec2((r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2);
            const turn = vec2(entrance.x, centre.z);
            expect(
              walkableSegment(geometry, entrance, turn) && walkableSegment(geometry, turn, centre),
              `the ${aisle.face} aisle of ${aisle.row} is reachable from the Hall_Entrance`,
            ).toBe(true);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "clamps to the nearest walkable point, faces panels from walkable poses on their normals, and keeps the Benchmark_Walk and the Overview_Map",
    () => {
      let clamped = 0;
      let rearChecks = 0;
      fc.assert(
        fc.property(
          arbHallState(),
          fc.array(
            fc.record({ u: fraction(), v: fraction(), obstacle: fc.nat(), inside: fc.boolean() }),
            {
              minLength: 8,
              maxLength: 8,
            },
          ),
          ({ state, decls }, points) => {
            const geometry = placeHall(state.layout);
            const { bounds, obstacles } = geometry;

            // clampToWalkable returns the nearest point of the Walkable_Area.
            for (const { u, v, obstacle, inside } of points) {
              const box =
                inside && obstacles.length > 0 ? obstacles[obstacle % obstacles.length] : undefined;
              const p =
                box === undefined
                  ? vec2(
                      bounds.minX - 2 + u * (bounds.maxX - bounds.minX + 4),
                      bounds.minZ - 2 + v * (bounds.maxZ - bounds.minZ + 4),
                    )
                  : vec2(
                      box.minX + u * (box.maxX - box.minX),
                      box.minZ + v * (box.maxZ - box.minZ),
                    );
              const result = clampToWalkable(geometry, p);
              expect(isWalkable(geometry, result)).toBe(true);
              if (isWalkable(geometry, p)) {
                expect(result).toEqual(p);
              } else {
                clamped += 1;
                expect(Math.hypot(result.x - p.x, result.z - p.z)).toBeLessThanOrEqual(
                  nearestCandidateDistance(geometry, p) + TOLERANCE,
                );
              }
            }

            // facePanel: walkable, within Interaction_Distance, on the panel's normal through the
            // centre of the Equipment item, facing the panel.
            for (const item of geometry.equipment.values()) {
              for (const face of FACES) {
                const panel = face === "front" ? item.frontFace : item.rearFace;
                const pose = facePanel(geometry, item.entityKey, face);
                expect(pose, `facePanel places ${item.entityKey}`).toBeDefined();
                if (pose === undefined) continue;
                const floor = vec2(pose.position.x, pose.position.z);
                expect(isWalkable(geometry, floor)).toBe(true);
                expect(distanceToPlaneRect(pose.position, panel)).toBeLessThanOrEqual(
                  INTERACTION_DISTANCE,
                );
                const offset = sub3(
                  vec3(pose.position.x, panel.center.y, pose.position.z),
                  panel.center,
                );
                expect(
                  Math.abs(dot3(offset, panel.right)),
                  "on the panel's normal",
                ).toBeLessThanOrEqual(TOLERANCE);
                expect(dot3(offset, panel.normal), "in front of the panel").toBeGreaterThan(0);
                const facing = headingOf({ x: -panel.normal.x, z: -panel.normal.z });
                expect(Math.cos(pose.heading - facing)).toBeCloseTo(1, 9);
              }
            }

            // The Benchmark_Walk's rear leg passes every Rack of its Row within Interaction_Distance
            // of the Rear_Panels.
            const walk = benchmarkWalk(geometry, state);
            const row = walk.row === null ? undefined : geometry.rows.get(walk.row);
            if (row !== undefined) {
              const rear = walk.segments.filter((s) => s.kind === "walk" && s.leg === "rear-aisle");
              for (const id of row.racks) {
                const rack = placedRack(geometry, id);
                const x = (rack.footprint.minX + rack.footprint.maxX) / 2;
                const leg = rear.find(
                  (s) =>
                    s.kind === "walk" &&
                    x >= Math.min(s.from.x, s.to.x) &&
                    x <= Math.max(s.from.x, s.to.x),
                );
                expect(leg, `the rear-aisle leg passes ${id}`).toBeDefined();
                if (leg === undefined || leg.kind !== "walk") continue;
                const eye = vec3(x, EYE_HEIGHT, leg.from.z);
                expect(distanceToPlaneRect(eye, rack.rearFace)).toBeLessThanOrEqual(
                  INTERACTION_DISTANCE,
                );
                rearChecks += 1;
              }
            }

            // The Overview_Map lists every Rack of the Data_Hall.
            const cells = overviewCells(state, geometry, decls, REGISTRY, new Set(), new Set());
            expect(cells.map((cell) => cell.rack).sort()).toEqual(rackIds(state));
            expect(cells).toHaveLength(geometry.racks.size);
          },
        ),
        { numRuns: NUM_RUNS },
      );
      expect(clamped).toBeGreaterThan(NUM_RUNS);
      expect(rearChecks).toBeGreaterThan(NUM_RUNS);
    },
    TEST_TIMEOUT_MS,
  );
});
