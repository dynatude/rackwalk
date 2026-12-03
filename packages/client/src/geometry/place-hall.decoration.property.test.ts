// Feature: hall-polish, Property 2: Decoration pick-through, clearance, and difference.
// For all Data_Hall geometries and pointer rays, a pick never returns a Decoration surface, and a
// ray through Decoration returns the Hall_Item behind it and no floor point behind it (Requirement
// 1, criterion 6 as amended on 2026-12-03; Requirement 45, criterion 4); every Decoration
// box keeps at least 1.5 metres from every Equipment face into the aisle in front of it; and every
// Decoration colour has a CIEDE2000 colour difference of at least 20 from each Health_State colour.
//
// **Validates: Requirements 1.6, 1.7, 1.8, 28.9**
//
// Each case is a Layout of `arbDataHallLayout` (from zero Rows up, and with at least one Row),
// geometry options of `arbGeometryOptions`, the geometry `placeHall` makes of them, and the
// displayed state of the Layout. The Decoration solids are the floor, the ceiling, the walls, the
// door, the Light_Fixtures, the Cooling_Units and their end faces, the Cold_Aisle and Hot_Aisle
// floors, and the aisle sign plates of `HallGeometry.decoration`; a plane is a box of zero
// thickness.
//
// Picks (Req 1.6): pointer rays of four sorts: from a floor point at an eye height to a point of a
// Decoration solid; from beyond a Decoration point through it to the centre of an Equipment face;
// from beyond a Decoration point above the floor through it to a floor point of the aisles; and in
// a random direction from a floor point. For each ray, `pickPointer`:
// - returns the same Hall_Item as for the same geometry without Decoration, so Decoration changes
//   no Hall_Item pick; where that geometry gives a floor point, returns it only when no raised
//   Decoration solid (any but the floor, the aisle floors, and the ceiling, which lies above every
//   eye that looks down at the floor) meets the ray before it, and nothing otherwise;
// - returns no point strictly inside a Decoration solid, and a floor point only on the floor of the
//   Walkable_Area;
// - where no Rack box meets the ray, returns the walkable floor point that the ray meets when the
//   floor is the first surface on the ray, and nothing otherwise: a raised Decoration solid, a
//   Cable_Tray, a Rack_Beacon mast, or a Row sign before the floor stops the floor test
//   (Requirement 45, criteria 3 and 4);
// - for a ray through Decoration to an Equipment face centre whose Rack it enters first through
//   the opening of that face, returns that Equipment item on that face (the Hall_Item behind).
//
// Clearance (Req 1.7), as task 8.2 reads it (`DECORATION_CLEARANCE`): the space in front of an
// Equipment face is the face rectangle swept 1.5 m along its normal, within the aisle in front of
// it (the `AisleSegment` of its Row on that face). No Decoration solid meets the interior of that
// space; touching its boundary is allowed.
//
// Colours (Req 1.8): each Decoration colour of `DECORATION_COLOURS`, on screen on every face it is
// drawn on (the ceiling seen from below, the emissive Light_Fixtures as they are, every other one
// on every box face, which includes its base colour on the faces along z), keeps a CIEDE2000
// difference of at least 20 from each Health_State colour.
//
// Zoned halls and the marks (task 41.8; Req 28.9, design choice 29): half the halls are zoned
// Layouts of `arbZonedDataHall`, so that the blocks interleave and the `block` Light_Fixtures of the
// Block_Aisles are among the Decoration solids. Each such hall also lays out its Block_Mark strips,
// floor names, and Rack-top texts (`blockMarkLayout`, `rackTopLayout`), and a fifth sort of ray
// aims at a point of one mark, from a camera on the floor at eye height (Overhead_View inactive) or
// from 6 to 30 m above the floor (Overhead_View active). Such a ray passes every clause above, and
// gives the same pick as the same geometry with no marks drawn: the geometry without its blocks,
// of which no mark is laid out.
import type { EntityKey, HealthState, PanelFace } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbDataHallLayout,
  arbFloorSample,
  arbGeometryOptions,
  standaloneLayoutAndState,
} from "../../test/support/arb/geometry.js";
import {
  arbDecorationColour,
  DECORATION_COLOURS,
  type HallPaletteEntry,
} from "../../test/support/arb/hall-palette.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { perspectiveViewProjection } from "../../test/support/fixed-hall.js";
import { fixedAtlasLayout } from "../../test/support/glyph-atlas.js";
import { ciede2000, labOf } from "../a11y/colour.js";
import { OVERHEAD_MAX_HEIGHT, OVERHEAD_MIN_HEIGHT } from "../navigation/navigation-controller.js";
import {
  type DrawnItems,
  type PickScreen,
  type PointerPick,
  pickPointer,
} from "../navigation/pick.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { blockMarkLayout, rackTopLayout } from "../render-model/block-marks.js";
import { blockTints } from "../render-model/block-tint.js";
import { CUBE_FACES, onScreenColour, type ShadedFace } from "../render-model/shading.js";
import { atlasTextMeasure, type TextLabel } from "../renderer/glyph-layout.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import {
  BEACON_RADIUS,
  BEACON_TOP_HEIGHT,
  BETWEEN_POSTS_WIDTH,
  DECORATION_CLEARANCE,
  type Decoration,
  type HallGeometry,
  isWalkable,
  placeHall,
  RACK_FRAME,
  type RackPlacement,
} from "./place-hall.js";
import {
  add3,
  type Box3,
  box3,
  distance3,
  type PlaneRect,
  planeRectLocal,
  type Ray,
  type Rect,
  rayAt,
  rayBoxInterval,
  rayPlaneRect,
  scale3,
  sub3,
  type Vec3,
  vec3,
} from "./vec.js";

/** The tolerance for lengths and positions, in metres. */
const EPS = 1e-9;

const RUNS = { numRuns: 150 };

const HEALTH_STATES = Object.keys(HEALTH_COLOURS) as HealthState[];

// ---------------------------------------------------------------------------------------------
// The hall and its Decoration solids
// ---------------------------------------------------------------------------------------------

interface Solid {
  label: string;
  box: Box3;
}

/** Where a mark lies: a strip rectangle on the floor, or the em box of a floor or Rack-top text. */
type MarkKind = "strip" | "floor name" | "Rack-top text";

interface Mark {
  kind: MarkKind;
  label: string;
  /** The point of the mark at the fractions (u, v), each in [0, 1], of its rectangle. */
  at(u: number, v: number): Vec3;
}

interface Hall {
  geometry: HallGeometry;
  state: DisplayedState;
  solids: Solid[];
  marks: Mark[];
}

const measure = atlasTextMeasure(fixedAtlasLayout());

/** The lift of the marks above the surface they lie on, as the block-mark layer draws them. */
const STRIP_LIFT = 0.002;
const TEXT_LIFT = 0.003;

function textMark(kind: MarkKind, label: string, text: TextLabel): Mark {
  const extent = measure.extent(text.text, text.height, text.align ?? "center");
  const scale = text.widthScale ?? 1;
  const { center, right, up } = text.frame;
  return {
    kind,
    label,
    at: (u, v) =>
      add3(
        add3(center, vec3(0, TEXT_LIFT, 0)),
        add3(
          scale3(right, scale * (extent.left + u * (extent.right - extent.left))),
          scale3(up, (v - 0.5) * text.height),
        ),
      ),
  };
}

/** The Block_Mark strips, floor names, and Rack-top texts of the geometry. */
function marksOf(g: HallGeometry): Mark[] {
  const tints = blockTints(g);
  const layout = blockMarkLayout(g, tints, measure);
  return [
    ...layout.strips.map(
      (s, i): Mark => ({
        kind: "strip",
        label: `strip ${i} of ${s.block}`,
        at: (u, v) =>
          vec3(
            s.rect.minX + u * (s.rect.maxX - s.rect.minX),
            STRIP_LIFT,
            s.rect.minZ + v * (s.rect.maxZ - s.rect.minZ),
          ),
      }),
    ),
    ...layout.names.map((n) => textMark("floor name", `${n.place} name of ${n.block}`, n.label)),
    ...rackTopLayout(g, tints, measure).map((t) =>
      textMark("Rack-top text", `Rack-top text ${t.side} of ${t.row}`, t.label),
    ),
  ];
}

/** The same geometry with no marks drawn: without blocks, so that no mark is laid out. */
function withoutMarks(g: HallGeometry): HallGeometry {
  return { ...g, blocks: [] };
}

function boxOfPoints(points: readonly Vec3[]): Box3 {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const zs = points.map((p) => p.z);
  return box3(
    vec3(Math.min(...xs), Math.min(...ys), Math.min(...zs)),
    vec3(Math.max(...xs), Math.max(...ys), Math.max(...zs)),
  );
}

function corners(face: PlaneRect): Vec3[] {
  const result: Vec3[] = [];
  for (const su of [-0.5, 0.5]) {
    for (const sv of [-0.5, 0.5]) {
      result.push(
        add3(
          face.center,
          add3(scale3(face.right, su * face.width), scale3(face.up, sv * face.height)),
        ),
      );
    }
  }
  return result;
}

function flatBox(r: Rect, y: number): Box3 {
  return box3(vec3(r.minX, y, r.minZ), vec3(r.maxX, y, r.maxZ));
}

function decorationSolids(d: Decoration): Solid[] {
  return [
    { label: "floor", box: flatBox(d.floor.rect, 0) },
    { label: "ceiling", box: flatBox(d.ceiling.rect, d.ceiling.height) },
    ...d.walls.map((box, i) => ({ label: `wall ${i}`, box })),
    { label: "door", box: d.door.box },
    { label: "door face", box: boxOfPoints(corners(d.door.face)) },
    ...d.lightFixtures.map((f, i) => ({ label: `Light_Fixture ${i} (${f.aisle})`, box: f.box })),
    ...d.coolingUnits.map((u) => ({ label: `Cooling_Unit ${u.row} ${u.end}`, box: u.box })),
    ...d.coolingUnits.map((u) => ({
      label: `Cooling_Unit end face ${u.row} ${u.end}`,
      box: boxOfPoints(corners(u.endFace)),
    })),
    ...d.temperatureAisles.map((a, i) => ({
      label: `${a.kind} aisle ${i}`,
      box: flatBox(a.rect, 0),
    })),
    ...d.aisleSigns.map((s, i) => ({
      label: `aisle sign ${i} (${s.kind} ${s.end})`,
      box: boxOfPoints(corners(s.face)),
    })),
  ];
}

function hallOf(response: ReturnType<typeof standaloneLayoutAndState>, g: HallGeometry): Hall {
  return {
    geometry: g,
    state: fromLayoutAndState(response),
    solids: decorationSolids(g.decoration),
    marks: marksOf(g),
  };
}

const arbPlainHall: fc.Arbitrary<Hall> = fc
  .tuple(fc.oneof(arbDataHallLayout(), arbDataHallLayout({ minRows: 1 })), arbGeometryOptions())
  .map(([hall, options]) => {
    const response = standaloneLayoutAndState(hall);
    return hallOf(response, placeHall(response.dataHall, options));
  });

/**
 * A zoned hall: the entities and state of `standaloneLayoutAndState`, with the zoned Layout itself
 * (its Availability_Zones and Row positions), which that helper does not keep.
 */
const arbZonedHall: fc.Arbitrary<Hall> = fc
  .tuple(arbZonedDataHall({ maxRows: 12 }), arbGeometryOptions())
  .map(([{ dataHall, racksPerRow }, options]) => {
    const response = { ...standaloneLayoutAndState(dataHall), dataHall };
    return hallOf(response, placeHall(dataHall, { ...options, racksPerRow }));
  });

const arbHall: fc.Arbitrary<Hall> = fc.oneof(arbPlainHall, arbZonedHall);

/** The same geometry without any Decoration. */
function withoutDecoration(g: HallGeometry): HallGeometry {
  const zero = box3(vec3(0, 0, 0), vec3(0, 0, 0));
  const face: PlaneRect = {
    center: vec3(0, 0, 0),
    normal: vec3(0, 0, 1),
    right: vec3(1, 0, 0),
    up: vec3(0, 1, 0),
    width: 0,
    height: 0,
  };
  const none: Rect = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };
  return {
    ...g,
    decoration: {
      floor: { rect: none, tileSize: 0, jointWidth: 0 },
      ceiling: { rect: none, height: 0 },
      walls: [zero, zero, zero, zero],
      door: { box: zero, face },
      lightFixtures: [],
      coolingUnits: [],
      temperatureAisles: [],
      aisleSigns: [],
      freeRackPositions: [],
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Interior overlap of boxes, a box of zero thickness on an axis being a plane
// ---------------------------------------------------------------------------------------------

function axisMeets(a0: number, a1: number, b0: number, b1: number): boolean {
  const flatA = a1 - a0 <= EPS;
  const flatB = b1 - b0 <= EPS;
  if (flatA && flatB) return Math.abs(a0 - b0) <= EPS;
  if (flatB) return b0 > a0 + EPS && b0 < a1 - EPS;
  if (flatA) return a0 > b0 + EPS && a0 < b1 - EPS;
  return Math.min(a1, b1) - Math.max(a0, b0) > EPS;
}

function interiorsMeet(a: Box3, b: Box3): boolean {
  return (
    axisMeets(a.min.x, a.max.x, b.min.x, b.max.x) &&
    axisMeets(a.min.y, a.max.y, b.min.y, b.max.y) &&
    axisMeets(a.min.z, a.max.z, b.min.z, b.max.z)
  );
}

function strictlyInside(b: Box3, p: Vec3): boolean {
  return (
    p.x > b.min.x + EPS &&
    p.x < b.max.x - EPS &&
    p.y > b.min.y + EPS &&
    p.y < b.max.y - EPS &&
    p.z > b.min.z + EPS &&
    p.z < b.max.z - EPS
  );
}

// ---------------------------------------------------------------------------------------------
// Pointer rays
// ---------------------------------------------------------------------------------------------

type RayKind = "direct" | "through-equipment" | "through-floor" | "random" | "mark";

interface FaceTarget {
  entityKey: EntityKey;
  face: PanelFace;
  rack: RackPlacement;
  plane: PlaneRect;
}

interface RayCase {
  kind: RayKind;
  ray: Ray;
  solid?: Solid;
  target?: FaceTarget;
  mark?: { mark: Mark; overhead: boolean };
}

const fraction = fc.integer({ min: 1, max: 999 }).map((n) => n / 1000);
const along = fc.integer({ min: 0, max: 1000 }).map((n) => n / 1000);
const height = fc.oneof(
  fc.constant(1.6),
  fc.integer({ min: 100, max: 3300 }).map((mm) => mm / 1000),
);

function pointInBox(b: Box3, u: number, v: number, w: number): Vec3 {
  return vec3(
    b.min.x + u * (b.max.x - b.min.x),
    b.min.y + v * (b.max.y - b.min.y),
    b.min.z + w * (b.max.z - b.min.z),
  );
}

function arbSolidPoint(solids: readonly Solid[]): fc.Arbitrary<{ solid: Solid; point: Vec3 }> {
  return fc
    .tuple(fc.constantFrom(...solids), fraction, fraction, fraction)
    .map(([solid, u, v, w]) => ({ solid, point: pointInBox(solid.box, u, v, w) }));
}

function faceTargets(g: HallGeometry): FaceTarget[] {
  const targets: FaceTarget[] = [];
  for (const [entityKey, equipment] of g.equipment) {
    const rack = g.racks.get(equipment.rack);
    if (rack === undefined) continue;
    targets.push({ entityKey, face: "front", rack, plane: equipment.frontFace });
    targets.push({ entityKey, face: "rear", rack, plane: equipment.rearFace });
  }
  return targets;
}

/** A ray from `origin` toward `to`, or straight down where the two coincide. */
function rayTo(origin: Vec3, to: Vec3): Ray {
  const direction = sub3(to, origin);
  const length = Math.hypot(direction.x, direction.y, direction.z);
  return { origin, direction: length > 1e-6 ? direction : vec3(0, -1, 0) };
}

/** The ray from beyond `through`, by `s` times its distance from `to`, through it to `to`. */
function rayThrough(through: Vec3, to: Vec3, s: number): Ray {
  return rayTo(add3(through, scale3(sub3(through, to), s)), to);
}

function arbRayCase(hall: Hall): fc.Arbitrary<RayCase> {
  const g = hall.geometry;
  const camera = fc
    .tuple(arbFloorSample(g), height)
    .map(([sample, y]) => vec3(sample.point.x, y, sample.point.z));
  const solidPoint = arbSolidPoint(hall.solids);
  const raised = hall.solids.filter((s) => s.box.max.y > EPS);
  const walkways: Rect[] = [
    ...g.aisles.map((a) => a.rect),
    ...g.blockAisles.map((a) => a.rect),
    g.crossAisle,
  ];
  const options: fc.Arbitrary<RayCase>[] = [
    fc.tuple(camera, solidPoint).map(([origin, { solid, point }]) => ({
      kind: "direct" as const,
      ray: rayTo(origin, point),
      solid,
    })),
    fc
      .tuple(
        camera,
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
      )
      .map(([origin, x, y, z]) => ({
        kind: "random" as const,
        ray: rayTo(origin, add3(origin, vec3(x, y, z))),
      })),
  ];
  if (raised.length > 0) {
    options.push(
      fc
        .tuple(arbSolidPoint(raised), fc.constantFrom(...walkways), fraction, fraction, along)
        .map(([{ solid, point }, r, u, v, s]) => ({
          kind: "through-floor" as const,
          ray: rayThrough(
            point,
            vec3(r.minX + u * (r.maxX - r.minX), 0, r.minZ + v * (r.maxZ - r.minZ)),
            s,
          ),
          solid,
        })),
    );
  }
  if (hall.marks.length > 0) {
    // The Overhead_View inactive (a camera at eye height) or active (6 to 30 m above the floor).
    const overheadCamera = fc
      .tuple(
        arbFloorSample(g),
        fc.integer({ min: OVERHEAD_MIN_HEIGHT * 100, max: OVERHEAD_MAX_HEIGHT * 100 }),
      )
      .map(([sample, cm]) => vec3(sample.point.x, cm / 100, sample.point.z));
    options.push(
      fc
        .tuple(
          fc.boolean(),
          camera,
          overheadCamera,
          fc.constantFrom(...hall.marks),
          fraction,
          fraction,
        )
        .map(([overhead, eye, above, mark, u, v]) => ({
          kind: "mark" as const,
          ray: rayTo(overhead ? above : eye, mark.at(u, v)),
          mark: { mark, overhead },
        })),
    );
  }
  const targets = faceTargets(g);
  if (targets.length > 0) {
    options.push(
      fc
        .tuple(solidPoint, fc.constantFrom(...targets), along)
        .map(([{ solid, point }, target, s]) => ({
          kind: "through-equipment" as const,
          ray: rayThrough(point, target.plane.center, s),
          solid,
          target,
        })),
    );
  }
  return fc.oneof(...options);
}

/**
 * A hall with rays drawn for that same hall. The hall is closed over by `map`, not passed through
 * `fc.constant`: a Layout drawn through `fc.gen()` (the declared draws of `arbDataHallLayout`)
 * makes the hall cloneable, `fc.constant` hands the predicate a clone, and the clone of an
 * `fc.gen()` value draws again from the random stream as it stands later, so it can be another
 * hall than the one whose Equipment faces the rays aim at.
 */
const arbPickCase = arbHall.chain((hall) =>
  fc.array(arbRayCase(hall), { minLength: 1, maxLength: 8 }).map((rays) => ({ hall, rays })),
);

const NONE_DRAWN: DrawnItems = { components: new Set(), links: new Map() };

function screenFor(ray: Ray): PickScreen {
  const h = Math.hypot(ray.direction.x, ray.direction.z);
  const forward = h > 1e-6 ? vec3(ray.direction.x / h, 0, ray.direction.z / h) : vec3(0, 0, 1);
  return {
    viewProjection: perspectiveViewProjection(ray.origin, forward),
    width: 1280,
    height: 720,
  };
}

function pick(g: HallGeometry, state: DisplayedState, ray: Ray): PointerPick | undefined {
  return pickPointer(g, state, ray, ray.origin, NONE_DRAWN, screenFor(ray));
}

/** The walkable floor point that the ray meets from above, if any. */
function walkableFloorPoint(g: HallGeometry, ray: Ray): Vec3 | undefined {
  if (ray.origin.y <= 0 || ray.direction.y >= 0) return undefined;
  const p = rayAt(ray, -ray.origin.y / ray.direction.y);
  return isWalkable(g, { x: p.x, z: p.z }) ? vec3(p.x, 0, p.z) : undefined;
}

/** The ray parameter at the floor point `floor` of the ray. */
function floorParameter(ray: Ray, floor: Vec3): number {
  return (floor.y - ray.origin.y) / ray.direction.y;
}

/** Whether the ray meets any of the boxes at a parameter before `t`. */
function meetsBefore(ray: Ray, boxes: readonly Box3[], t: number): boolean {
  return boxes.some((box) => {
    const interval = rayBoxInterval(ray, box);
    return interval !== null && interval.tNear < t;
  });
}

/**
 * The raised Decoration solids: every solid but the floor and the aisle floors, which lie on the
 * floor, and the ceiling, which lies above every eye that looks down at the floor.
 */
function raisedSolids(hall: Hall): Box3[] {
  return hall.solids.filter((s) => s.box.max.y > EPS && s.label !== "ceiling").map((s) => s.box);
}

/** Whether a raised Decoration solid meets the ray before its floor point `floor`. */
function raisedSolidBefore(hall: Hall, ray: Ray, floor: Vec3): boolean {
  return meetsBefore(ray, raisedSolids(hall), floorParameter(ray, floor));
}

/**
 * Whether a surface other than the floor and its marks meets the ray before its floor point
 * `floor`: a raised Decoration solid, a Cable_Tray, a Rack_Beacon mast, or a Row sign plate.
 */
function surfaceBeforeFloor(hall: Hall, ray: Ray, floor: Vec3): boolean {
  const g = hall.geometry;
  const boxes = [
    ...raisedSolids(hall),
    ...g.cableTrays.map((tray) => tray.box),
    ...[...g.racks.values()].map((rack) =>
      box3(
        vec3(rack.beacon.x - BEACON_RADIUS, rack.beacon.y, rack.beacon.z - BEACON_RADIUS),
        vec3(rack.beacon.x + BEACON_RADIUS, BEACON_TOP_HEIGHT, rack.beacon.z + BEACON_RADIUS),
      ),
    ),
    ...[...g.rows.values()].flatMap((row) =>
      row.signs.map((sign) => boxOfPoints(corners(sign.face))),
    ),
  ];
  return meetsBefore(ray, boxes, floorParameter(ray, floor));
}

/** The Rack whose box the ray enters first, with the entry parameter; ties to the smaller id. */
function firstRack(g: HallGeometry, ray: Ray): { rack: RackPlacement; t: number } | undefined {
  let best: { rack: RackPlacement; t: number } | undefined;
  for (const rack of g.racks.values()) {
    const interval = rayBoxInterval(ray, rack.box);
    if (interval === null) continue;
    if (
      best === undefined ||
      interval.tNear < best.t ||
      (interval.tNear === best.t && rack.id < best.rack.id)
    ) {
      best = { rack, t: interval.tNear };
    }
  }
  return best;
}

/**
 * Whether the ray enters the Rack of the target first, through the opening of the target's face:
 * on that face's outer plane, between the posts, between the plinth and the top cap, and outside
 * every Blanking_Panel. Then the Equipment item behind is the one hit.
 */
function entersTargetOpening(g: HallGeometry, ray: Ray, target: FaceTarget): boolean {
  const first = firstRack(g, ray);
  if (first === undefined || first.rack.id !== target.rack.id) return false;
  const outer = target.face === "front" ? target.rack.frontFace : target.rack.rearFace;
  const t = rayPlaneRect(ray, outer);
  if (t === null || Math.abs(t - first.t) > 1e-9 * Math.max(1, Math.abs(t))) return false;
  const entry = rayAt(ray, t);
  const local = planeRectLocal(outer, entry);
  if (Math.abs(local.u) >= BETWEEN_POSTS_WIDTH / 2 - 1e-6) return false;
  if (entry.y <= RACK_FRAME.slotsBottom + 1e-6 || entry.y >= RACK_FRAME.slotsTop - 1e-6) {
    return false;
  }
  const rack = target.rack;
  const slot = Math.min(
    rack.slotCount,
    Math.floor((entry.y - RACK_FRAME.slotsBottom) / rack.slotHeight) + 1,
  );
  // Stay off the slot edges, where the crossing could fall on the Blanking_Panel's border.
  const inSlot = (entry.y - RACK_FRAME.slotsBottom) / rack.slotHeight - (slot - 1);
  if (inSlot < 1e-6 || inSlot > 1 - 1e-6) return false;
  return !rack.blankingSlots.includes(slot);
}

interface Coverage {
  behindEquipment: number;
  /** Rays through Decoration whose walkable floor point the Decoration hides. */
  stoppedFloor: number;
  /** Rays that meet no Rack and reach a walkable floor point first. */
  reachedFloor: number;
  onlyDecoration: number;
  /** Rays through a `block` Light_Fixture. */
  blockFixtures: number;
  /** Mark rays by mark kind and Overhead_View, as `${kind} ${overhead}`. */
  marks: Map<string, number>;
}

function checkRay(hall: Hall, rc: RayCase, coverage: Coverage): void {
  const { geometry: g, state, solids } = hall;
  const { ray } = rc;
  const label = `${rc.kind} ray from ${JSON.stringify(ray.origin)} along ${JSON.stringify(ray.direction)}${rc.solid ? ` through ${rc.solid.label}` : ""}`;
  const result = pick(g, state, ray);

  // Decoration changes no Hall_Item pick, and stops the floor test where it comes first.
  const bare = pick(withoutDecoration(g), state, ray);
  if (bare?.kind === "floor" && raisedSolidBefore(hall, ray, bare.point)) {
    expect(result, `${label}: no floor point behind Decoration`).toBeUndefined();
  } else {
    expect(result, `${label}: same as without Decoration`).toEqual(bare);
  }
  if (rc.solid?.label.startsWith("Light_Fixture") && rc.solid.label.endsWith("(block)")) {
    coverage.blockFixtures += 1;
  }

  // A ray that meets a mark gives the same pick as with no marks drawn (Req 28.9).
  if (rc.mark !== undefined) {
    const { mark, overhead } = rc.mark;
    const markLabel = `${label} to ${mark.label}, Overhead_View ${overhead ? "active" : "inactive"}`;
    expect(result, `${markLabel}: same as with no marks drawn`).toEqual(
      pick(withoutMarks(g), state, ray),
    );
    const key = `${mark.kind} ${overhead}`;
    coverage.marks.set(key, (coverage.marks.get(key) ?? 0) + 1);
  }

  // No Decoration surface is returned.
  if (result !== undefined) {
    expect(["equipment", "component", "link", "floor"], label).toContain(result.kind);
    if (result.kind === "floor") {
      expect(result.point.y, `${label}: floor point height`).toBe(0);
      expect(isWalkable(g, { x: result.point.x, z: result.point.z }), `${label}: walkable`).toBe(
        true,
      );
    } else {
      const inside = solids.filter((s) => strictlyInside(s.box, result.point));
      expect(
        inside.map((s) => s.label),
        `${label}: hit point inside Decoration`,
      ).toEqual([]);
    }
  }

  // A ray that meets no Rack: the walkable floor point where the floor is the first surface on the
  // ray, else nothing.
  if (firstRack(g, ray) === undefined) {
    const floor = walkableFloorPoint(g, ray);
    if (floor === undefined) {
      expect(result, `${label}: meets no Hall_Item and no walkable floor`).toBeUndefined();
    } else if (surfaceBeforeFloor(hall, ray, floor)) {
      expect(result, `${label}: a surface before the floor stops the floor test`).toBeUndefined();
      if (rc.solid !== undefined) coverage.stoppedFloor += 1;
    } else {
      expect(result?.kind, `${label}: the floor point that the ray meets first`).toBe("floor");
      if (result !== undefined) {
        expect(distance3(result.point, floor), `${label}: floor point`).toBeLessThan(1e-9);
      }
      coverage.reachedFloor += 1;
    }
    if (rc.solid !== undefined) coverage.onlyDecoration += 1;
  }

  // A ray through Decoration to an Equipment face picks that Equipment item.
  if (rc.target !== undefined && entersTargetOpening(g, ray, rc.target)) {
    expect(result?.kind, `${label}: the Equipment item behind the Decoration`).toBe("equipment");
    if (result?.kind === "equipment") {
      expect(result.entityKey, label).toBe(rc.target.entityKey);
      expect(result.face, label).toBe(rc.target.face);
    }
    coverage.behindEquipment += 1;
  }
}

// ---------------------------------------------------------------------------------------------
// Clearance
// ---------------------------------------------------------------------------------------------

/** The face swept `DECORATION_CLEARANCE` along its normal, within the aisle in front of it. */
function clearanceBox(face: PlaneRect, aisle: Rect): Box3 | undefined {
  const near = corners(face);
  const swept = boxOfPoints([
    ...near,
    ...near.map((c) => add3(c, scale3(face.normal, DECORATION_CLEARANCE))),
  ]);
  const minX = Math.max(swept.min.x, aisle.minX);
  const maxX = Math.min(swept.max.x, aisle.maxX);
  const minZ = Math.max(swept.min.z, aisle.minZ);
  const maxZ = Math.min(swept.max.z, aisle.maxZ);
  if (maxX - minX <= EPS || maxZ - minZ <= EPS) return undefined;
  return box3(vec3(minX, swept.min.y, minZ), vec3(maxX, swept.max.y, maxZ));
}

function checkClearance(hall: Hall): number {
  const { geometry: g, solids } = hall;
  const problems: string[] = [];
  let checked = 0;
  for (const target of faceTargets(g)) {
    const aisle = g.aisles.find((a) => a.row === target.rack.row && a.face === target.face);
    if (aisle === undefined) {
      problems.push(`${target.entityKey} ${target.face}: no aisle in front`);
      continue;
    }
    const space = clearanceBox(target.plane, aisle.rect);
    if (space === undefined) {
      problems.push(`${target.entityKey} ${target.face}: the swept face misses its aisle`);
      continue;
    }
    checked += 1;
    for (const solid of solids) {
      if (interiorsMeet(space, solid.box)) {
        problems.push(
          `${solid.label} ${JSON.stringify(solid.box)} within ${DECORATION_CLEARANCE} m in front of ${target.entityKey} ${target.face} ${JSON.stringify(space)}`,
        );
      }
    }
  }
  expect(problems).toEqual([]);
  return checked;
}

// ---------------------------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------------------------

/** The faces on which a Decoration colour is drawn: the ceiling from below, the rest as boxes. */
function drawnFaces(entry: HallPaletteEntry): readonly ShadedFace[] {
  if (entry.emissive) return ["emissive"];
  return entry.name === "hall.ceiling" ? ["ny"] : CUBE_FACES;
}

function checkColour(entry: HallPaletteEntry, health: HealthState): void {
  for (const face of drawnFaces(entry)) {
    const drawn = onScreenColour(entry.colour, face);
    const difference = ciede2000(labOf(drawn), labOf(HEALTH_COLOURS[health]));
    expect(
      difference,
      `${entry.name} (${entry.colour}) on ${face} is ${drawn}, CIEDE2000 ${difference.toFixed(2)} from ${health}`,
    ).toBeGreaterThanOrEqual(20);
  }
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Property 2: Decoration pick-through, clearance, and difference", () => {
  it("passes every pointer pick through Decoration to the Hall_Item or the floor point behind", () => {
    const coverage: Coverage = {
      behindEquipment: 0,
      stoppedFloor: 0,
      reachedFloor: 0,
      onlyDecoration: 0,
      blockFixtures: 0,
      marks: new Map(),
    };
    fc.assert(
      fc.property(arbPickCase, ({ hall, rays }) => {
        // "No marks drawn" lays out no mark.
        const bare = withoutMarks(hall.geometry);
        expect(marksOf(bare), "marks of the geometry without blocks").toEqual([]);
        for (const rc of rays) {
          // The rays aim at the Equipment faces of this hall (see `arbPickCase`).
          if (rc.target !== undefined) {
            expect(hall.geometry.racks.get(rc.target.rack.id), "the target's Rack").toBe(
              rc.target.rack,
            );
          }
          checkRay(hall, rc, coverage);
        }
      }),
      RUNS,
    );
    // The clauses about what lies behind Decoration were exercised.
    expect(coverage.behindEquipment).toBeGreaterThan(0);
    expect(coverage.stoppedFloor).toBeGreaterThan(0);
    expect(coverage.reachedFloor).toBeGreaterThan(0);
    expect(coverage.onlyDecoration).toBeGreaterThan(0);
    expect(coverage.blockFixtures, "rays through block Light_Fixtures").toBeGreaterThan(0);
    for (const kind of ["strip", "floor name", "Rack-top text"] satisfies MarkKind[]) {
      for (const overhead of [false, true]) {
        expect(
          coverage.marks.get(`${kind} ${overhead}`) ?? 0,
          `${kind} rays, Overhead_View ${overhead ? "active" : "inactive"}`,
        ).toBeGreaterThan(0);
      }
    }
  }, 120_000);

  it("keeps every Decoration solid out of the 1.5 m in front of every Equipment face", () => {
    let checked = 0;
    fc.assert(
      fc.property(arbHall, (hall) => {
        checked += checkClearance(hall);
      }),
      RUNS,
    );
    expect(checked).toBeGreaterThan(0);
  }, 120_000);

  it("keeps every Decoration colour at CIEDE2000 20 or more from each Health_State colour", () => {
    expect(DECORATION_COLOURS.map((e) => e.name)).toEqual([
      "hall.coldAisle",
      "hall.hotAisle",
      "hall.wall",
      "hall.door",
      "hall.coolingUnit",
      "hall.aisleSign",
      "hall.floorTile",
      "hall.ceiling",
      "hall.lightFixture",
    ]);
    fc.assert(fc.property(arbDecorationColour(), fc.constantFrom(...HEALTH_STATES), checkColour), {
      numRuns: 100,
    });
    for (const entry of DECORATION_COLOURS) {
      for (const health of HEALTH_STATES) checkColour(entry, health);
    }
  });
});
