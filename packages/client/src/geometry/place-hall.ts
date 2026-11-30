// Hall geometry: the pure mapping from a Data_Hall Layout to world coordinates (hall-view
// design.md, design choices 4, 11, and 12). Pure: no `three`, no DOM. The world frame and the
// heading convention are described in `vec.ts`.
//
// Arrangement (design choice 11):
// - Rows run along x. The Rows of the Data_Hall, in `position` order, fill two columns: the first
//   ceil(n / 2) Rows the near column (smaller x), the rest the far column. One cross aisle runs
//   along z between the two columns, from the near wall to the far wall.
// - Within a column, Row i (from 0) lies in the z band from a + i * (1.2 + a) to that plus 1.2,
//   where a is the aisle width (DEFAULT_AISLE_WIDTH, 3.0 m, unless the options set another width;
//   options below the 1.2 m minimum are raised to 1.2 m). An outer aisle of width a lies
//   between the first Row and the near wall, and after the column's last Row.
// - Rows alternate their facing: Row i faces its front toward -z when i is even and toward +z when
//   i is odd, so neighbouring Rows share a front-to-front or a back-to-back aisle.
// - Racks stand side by side along +x in `position` order, 0.6 m wide, 1.2 m deep, 2.0 m tall.
//   The Rows of the near column end at the cross aisle; the Rows of the far column start there.
//   An end aisle of width a lies between the outer end of each column and the side wall.
// - Rack_Slot 1 is at the bottom of a Rack; each Rack_Slot is 2.0 / slotCount m tall.
// - A Rack_Beacon is a mast of radius 0.075 m on the centre of the Rack top, from 2.0 m to 2.6 m,
//   with its light band from 2.45 m to 2.6 m.
// - Cable_Trays have their bottom at 2.8 m. One tray runs along each Row, over the Row's centre
//   line, from the Row's outer end to the centre of the cross aisle; one cross tray runs along the
//   centre of the cross aisle and joins the trays of every Row.
// - A Row sign hangs on each end face of a Row, centred at the eye height of 1.6 m.
//
// Walkable_Area: the floor inside `bounds` (the walls) and outside the footprints of the Rows
// (`obstacles`), edges included. placeHall keeps every footprint at least the aisle width away
// from every wall and from every other footprint, which is what makes `clampToWalkable` exact and
// keeps the Walkable_Area connected, so every aisle is reachable from the Hall_Entrance.
import type {
  DataHall,
  DataHallId,
  EntityKey,
  KindName,
  PanelFace,
  Rack,
  RackId,
  Row,
  RowId,
} from "@rackwalk/contract";
import type { FaceFurnitureTable } from "./face-layout.js";
import {
  type Box3,
  clampToRect,
  type Mat4,
  mat4FromBasis,
  nearestOnRectBoundary,
  type PlaneRect,
  type Rect,
  rect,
  rectContains,
  rectContainsStrict,
  type Vec2,
  type Vec3,
  vec3,
} from "./vec.js";

// ---- Dimensions (design choice 11) -----------------------------------------------------------

export const RACK_WIDTH = 0.6;
export const RACK_DEPTH = 1.2;
export const RACK_HEIGHT = 2.0;
/** The narrowest aisle that Requirement 1, criterion 9 allows. */
export const MIN_AISLE_WIDTH = 1.2;
/**
 * The default width of every front, rear, outer, and end aisle, in metres. With the eye height
 * of 1.6 m and the 60° vertical field of view, a level camera sees the floor at the foot of a
 * Rack face from 1.6 / tan 30° ≈ 2.77 m away, so a 3.0 m aisle lets the User step back far
 * enough to see the whole face, Rack_Slot 1 included, while staying within the 3 m
 * Interaction_Distance. The end aisles take the same width (user decision, bugfix
 * `low-equipment-not-visible`).
 */
export const DEFAULT_AISLE_WIDTH = 3.0;
/** The camera height of the Hall_Entrance and of the beacon viewpoints. */
export const EYE_HEIGHT = 1.6;
export const BEACON_RADIUS = 0.075;
export const BEACON_BASE_HEIGHT = RACK_HEIGHT;
export const BEACON_TOP_HEIGHT = 2.6;
export const BEACON_BAND_BOTTOM_HEIGHT = 2.45;
export const TRAY_BOTTOM_HEIGHT = 2.8;
export const TRAY_THICKNESS = 0.1;
export const TRAY_WIDTH = 0.4;
export const ROW_SIGN_WIDTH = 0.8;
export const ROW_SIGN_HEIGHT = 0.3;
/** How far a Row sign stands off the Row's end face. */
export const ROW_SIGN_OFFSET = 0.01;

const UP: Vec3 = { x: 0, y: 1, z: 0 };

// ---- Types (design, Components and Data Models) ----------------------------------------------

export interface GeometryOptions {
  /** The width of every front, rear, outer, and end aisle, in metres; at least 1.2. */
  aisleWidth: number;
  /** The width of the cross aisle between the two columns, in metres; at least 1.2. */
  crossAisleWidth: number;
  /**
   * The face furniture of each Equipment_Kind, from which the Component area of each face
   * follows (bugfix `component-labels-and-marker-overlap`). Without it, readers use
   * `DEFAULT_FACE_FURNITURE`. It moves no Row, Rack, or Equipment item.
   */
  faceFurniture?: FaceFurnitureTable;
}

export const DEFAULT_GEOMETRY_OPTIONS: GeometryOptions = {
  aisleWidth: DEFAULT_AISLE_WIDTH,
  crossAisleWidth: 2.4,
};

/** A camera pose: the eye position, the heading, and the pitch (see `vec.ts`, `viewBasis`). */
export interface Pose {
  position: Vec3;
  heading: number;
  /**
   * The tilt of the view, in radians: 0 is level, positive looks up, negative looks down. Always
   * within ±`PITCH_LIMIT` (user decision, bugfix `low-equipment-not-visible`).
   */
  pitch: number;
}

/**
 * The largest tilt of the view, up or down: 60 degrees. At -60 degrees the lower edge of the 60
 * degree view is straight down, so a steeper pitch would show nothing more; the forward direction
 * keeps a horizontal part of at least cos 60° = 0.5, so the heading stays defined.
 */
export const PITCH_LIMIT = Math.PI / 3;

/** `pitch` held within ±`PITCH_LIMIT`. */
export function clampPitch(pitch: number): number {
  return Math.min(Math.max(pitch, -PITCH_LIMIT), PITCH_LIMIT);
}

/** The z direction of a Row's or Rack's front normal: -1 faces the near wall, +1 the far wall. */
export type Facing = -1 | 1;

/** The aisle along one face of one Row. A shared aisle appears once for each of its two Rows. */
export interface AisleSegment {
  rect: Rect;
  row: RowId;
  face: PanelFace;
}

/** A Cable_Tray segment: along one Row (`row`), or along the cross aisle (`cross`). */
export interface TraySegment {
  kind: "row" | "cross";
  /** The Row that the tray runs along; null for the cross tray. */
  row: RowId | null;
  box: Box3;
  /** The ends of the tray's centre line, halfway up the tray. */
  from: Vec3;
  to: Vec3;
}

/** One Row sign on one end face of a Row (Requirement 1, criterion 3). */
export interface RowSign {
  /** `start` is the end at the smaller x, `end` the end at the larger x. */
  end: "start" | "end";
  face: PlaneRect;
}

export interface RackPlacement {
  id: RackId;
  row: RowId;
  position: number;
  rackKind: KindName;
  slotCount: number;
  /** The height of one Rack_Slot: 2.0 / slotCount. */
  slotHeight: number;
  facing: Facing;
  footprint: Rect;
  box: Box3;
  /** Rack-local to world: origin at the footprint centre on the floor, local +z the front normal. */
  transform: Mat4;
  frontFace: PlaneRect;
  rearFace: PlaneRect;
  /** The base of the Rack_Beacon mast, on the centre of the Rack top. */
  beacon: Vec3;
}

export interface RowPlacement {
  id: RowId;
  position: number;
  availabilityZone: string | null;
  /** 0 for the near column, 1 for the far column. */
  column: 0 | 1;
  /** The index of the Row within its column, from 0 at the near wall. */
  indexInColumn: number;
  facing: Facing;
  /** The floor area of the Row's Racks; zero length when the Row holds no Rack. */
  footprint: Rect;
  frontAisle: AisleSegment;
  rearAisle: AisleSegment;
  signs: readonly [RowSign, RowSign];
  tray: TraySegment;
  /** The Row's Racks in `position` order. */
  racks: RackId[];
}

/** The world placement of one Equipment item in its Rack_Slots. */
export interface EquipmentGeometry {
  entityKey: EntityKey;
  equipmentKind: KindName;
  rack: RackId;
  firstSlot: number;
  slotSpan: number;
  box: Box3;
  frontFace: PlaneRect;
  rearFace: PlaneRect;
}

export interface HallGeometry {
  dataHallId: DataHallId;
  options: GeometryOptions;
  /** The floor inside the walls. */
  bounds: Rect;
  /** The Hall_Entrance (design choice 12). */
  entrance: Pose;
  /** The front and rear aisle of every Row. */
  aisles: AisleSegment[];
  crossAisle: Rect;
  /** The footprints of the Rows that hold Racks; the Walkable_Area is `bounds` minus these. */
  obstacles: Rect[];
  racks: Map<RackId, RackPlacement>;
  rows: Map<RowId, RowPlacement>;
  equipment: Map<EntityKey, EquipmentGeometry>;
  cableTrays: TraySegment[];
}

// ---- placeHall --------------------------------------------------------------------------------

/**
 * Places the Rows, Racks, Equipment, aisles, Cable_Trays, Row signs, and the Hall_Entrance of one
 * Data_Hall. Pure and deterministic: the same Layout and options give the same geometry.
 */
export function placeHall(
  dataHall: DataHall,
  options: Partial<GeometryOptions> = {},
): HallGeometry {
  const opts = resolveOptions(options);
  const a = opts.aisleWidth;
  const rows = [...dataHall.rows].sort(byPositionThenId);
  const racksOf = new Map<RowId, Rack[]>(
    rows.map((row) => [row.id, [...row.racks].sort(byPositionThenId)]),
  );
  const lengthOf = (row: Row): number => (racksOf.get(row.id)?.length ?? 0) * RACK_WIDTH;

  const rowsPerColumn = Math.ceil(rows.length / 2);
  const columns: readonly [Row[], Row[]] = [
    rows.slice(0, rowsPerColumn),
    rows.slice(rowsPerColumn),
  ];
  const nearWidth = Math.max(0, ...columns[0].map(lengthOf));
  const farWidth = Math.max(0, ...columns[1].map(lengthOf));

  const nearColumnEnd = a + nearWidth;
  const crossEnd = nearColumnEnd + opts.crossAisleWidth;
  const maxX = crossEnd + farWidth + a;
  const depth = rowsPerColumn * RACK_DEPTH + (rowsPerColumn + 1) * a;
  const bounds = rect(0, 0, maxX, depth);
  const crossAisle = rect(nearColumnEnd, 0, crossEnd, depth);
  const spineX = (nearColumnEnd + crossEnd) / 2;
  const trayY = TRAY_BOTTOM_HEIGHT + TRAY_THICKNESS / 2;

  const aisles: AisleSegment[] = [];
  const obstacles: Rect[] = [];
  const racks = new Map<RackId, RackPlacement>();
  const rowPlacements = new Map<RowId, RowPlacement>();
  const equipment = new Map<EntityKey, EquipmentGeometry>();
  const cableTrays: TraySegment[] = [];

  for (const column of [0, 1] as const) {
    columns[column].forEach((row, indexInColumn) => {
      const rowRacks = racksOf.get(row.id) ?? [];
      const length = rowRacks.length * RACK_WIDTH;
      const minZ = a + indexInColumn * (RACK_DEPTH + a);
      const maxZ = minZ + RACK_DEPTH;
      const centreZ = minZ + RACK_DEPTH / 2;
      const facing: Facing = indexInColumn % 2 === 0 ? -1 : 1;
      const startX = column === 0 ? nearColumnEnd - length : crossEnd;
      const endX = startX + length;
      const footprint = rect(startX, minZ, endX, maxZ);
      if (rowRacks.length > 0) obstacles.push(footprint);

      // The aisles run from the side wall to the cross aisle, so they join it.
      const aisleMinX = column === 0 ? 0 : crossEnd;
      const aisleMaxX = column === 0 ? nearColumnEnd : maxX;
      const lowAisle = rect(aisleMinX, minZ - a, aisleMaxX, minZ);
      const highAisle = rect(aisleMinX, maxZ, aisleMaxX, maxZ + a);
      const frontAisle: AisleSegment = {
        rect: facing === -1 ? lowAisle : highAisle,
        row: row.id,
        face: "front",
      };
      const rearAisle: AisleSegment = {
        rect: facing === -1 ? highAisle : lowAisle,
        row: row.id,
        face: "rear",
      };
      aisles.push(frontAisle, rearAisle);

      const rackIds: RackId[] = [];
      rowRacks.forEach((rack, k) => {
        const placement = placeRack(
          rack,
          row.id,
          startX + k * RACK_WIDTH,
          startX + (k + 1) * RACK_WIDTH,
          minZ,
          maxZ,
          facing,
        );
        racks.set(rack.id, placement);
        rackIds.push(rack.id);
        for (const p of rack.placements) {
          equipment.set(
            p.entityKey,
            placeEquipment(placement, p.entityKey, p.equipmentKind, p.firstSlot, p.slotSpan),
          );
        }
      });

      const trayMinX = column === 0 ? startX : spineX;
      const trayMaxX = column === 0 ? spineX : endX;
      const tray: TraySegment = {
        kind: "row",
        row: row.id,
        box: {
          min: vec3(trayMinX, TRAY_BOTTOM_HEIGHT, centreZ - TRAY_WIDTH / 2),
          max: vec3(trayMaxX, TRAY_BOTTOM_HEIGHT + TRAY_THICKNESS, centreZ + TRAY_WIDTH / 2),
        },
        from: vec3(trayMinX, trayY, centreZ),
        to: vec3(trayMaxX, trayY, centreZ),
      };
      cableTrays.push(tray);

      const signs: readonly [RowSign, RowSign] = [
        {
          end: "start",
          face: verticalFace(
            vec3(startX - ROW_SIGN_OFFSET, EYE_HEIGHT, centreZ),
            vec3(-1, 0, 0),
            ROW_SIGN_WIDTH,
            ROW_SIGN_HEIGHT,
          ),
        },
        {
          end: "end",
          face: verticalFace(
            vec3(endX + ROW_SIGN_OFFSET, EYE_HEIGHT, centreZ),
            vec3(1, 0, 0),
            ROW_SIGN_WIDTH,
            ROW_SIGN_HEIGHT,
          ),
        },
      ];

      rowPlacements.set(row.id, {
        id: row.id,
        position: row.position,
        availabilityZone: row.availabilityZone,
        column,
        indexInColumn,
        facing,
        footprint,
        frontAisle,
        rearAisle,
        signs,
        tray,
        racks: rackIds,
      });
    });
  }

  if (rowsPerColumn > 0) {
    // The cross tray joins the trays of every Row, from the first Row band to the last.
    const firstZ = a + RACK_DEPTH / 2;
    const lastZ = firstZ + (rowsPerColumn - 1) * (RACK_DEPTH + a);
    cableTrays.push({
      kind: "cross",
      row: null,
      box: {
        min: vec3(spineX - TRAY_WIDTH / 2, TRAY_BOTTOM_HEIGHT, firstZ - TRAY_WIDTH / 2),
        max: vec3(
          spineX + TRAY_WIDTH / 2,
          TRAY_BOTTOM_HEIGHT + TRAY_THICKNESS,
          lastZ + TRAY_WIDTH / 2,
        ),
      },
      from: vec3(spineX, trayY, firstZ),
      to: vec3(spineX, trayY, lastZ),
    });
  }

  return {
    dataHallId: dataHall.id,
    options: opts,
    bounds,
    // On the cross aisle at the near end, facing along it toward the far wall, level
    // (design choice 12).
    entrance: { position: vec3(spineX, EYE_HEIGHT, a / 2), heading: 0, pitch: 0 },
    aisles,
    crossAisle,
    obstacles,
    racks,
    rows: rowPlacements,
    equipment,
    cableTrays,
  };
}

// ---- The Walkable_Area -------------------------------------------------------------------------

/** Whether the floor point `p` lies in the Walkable_Area, edges included. */
export function isWalkable(geometry: HallGeometry, p: Vec2): boolean {
  return (
    rectContains(geometry.bounds, p) && !geometry.obstacles.some((o) => rectContainsStrict(o, p))
  );
}

/**
 * Returns `p` when it lies in the Walkable_Area, and otherwise the nearest point of the
 * Walkable_Area to `p` (Requirement 2, criterion 3; Requirement 6, criterion 9). Exact because
 * every Row footprint keeps at least the aisle width from the walls and from every other
 * footprint: a point outside the walls is nearest to its clamp onto the walls, which no footprint
 * touches, and a point inside a footprint is nearest to that footprint's boundary.
 */
export function clampToWalkable(geometry: HallGeometry, p: Vec2): Vec2 {
  const inBounds = clampToRect(geometry.bounds, p);
  for (const obstacle of geometry.obstacles) {
    if (rectContainsStrict(obstacle, inBounds)) return nearestOnRectBoundary(obstacle, inBounds);
  }
  return inBounds;
}

// ---- Helpers ----------------------------------------------------------------------------------

function resolveOptions(options: Partial<GeometryOptions>): GeometryOptions {
  const resolved: GeometryOptions = {
    aisleWidth: atLeastMinimum(options.aisleWidth, DEFAULT_GEOMETRY_OPTIONS.aisleWidth),
    crossAisleWidth: atLeastMinimum(
      options.crossAisleWidth,
      DEFAULT_GEOMETRY_OPTIONS.crossAisleWidth,
    ),
  };
  // Copied only when given, so the options of callers without a table keep their two keys.
  if (options.faceFurniture !== undefined) resolved.faceFurniture = options.faceFurniture;
  return resolved;
}

function atLeastMinimum(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value)
    ? Math.max(MIN_AISLE_WIDTH, value)
    : fallback;
}

/** Orders Rows and Racks by `position`, then by identifier in code-unit order. */
function byPositionThenId(
  a: { position: number; id: string },
  b: { position: number; id: string },
): number {
  if (a.position !== b.position) return a.position - b.position;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * A vertical face with a horizontal `normal`, whose `right` is the right of a viewer looking at it
 * along `-normal`: (-normal) × up = (normal.z, 0, -normal.x), written without negative zeros.
 */
function verticalFace(center: Vec3, normal: Vec3, width: number, height: number): PlaneRect {
  return { center, normal, right: vec3(normal.z, 0, 0 - normal.x), up: UP, width, height };
}

function placeRack(
  rack: Rack,
  row: RowId,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  facing: Facing,
): RackPlacement {
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const slotCount = Math.max(1, rack.slotCount);
  const front = vec3(0, 0, facing);
  return {
    id: rack.id,
    row,
    position: rack.position,
    rackKind: rack.rackKind,
    slotCount: rack.slotCount,
    slotHeight: RACK_HEIGHT / slotCount,
    facing,
    footprint: rect(minX, minZ, maxX, maxZ),
    box: { min: vec3(minX, 0, minZ), max: vec3(maxX, RACK_HEIGHT, maxZ) },
    transform: mat4FromBasis(vec3(facing, 0, 0), UP, front, vec3(cx, 0, cz)),
    frontFace: verticalFace(
      vec3(cx, RACK_HEIGHT / 2, cz + (facing * RACK_DEPTH) / 2),
      front,
      RACK_WIDTH,
      RACK_HEIGHT,
    ),
    rearFace: verticalFace(
      vec3(cx, RACK_HEIGHT / 2, cz - (facing * RACK_DEPTH) / 2),
      vec3(0, 0, -facing),
      RACK_WIDTH,
      RACK_HEIGHT,
    ),
    beacon: vec3(cx, BEACON_BASE_HEIGHT, cz),
  };
}

function placeEquipment(
  rack: RackPlacement,
  entityKey: EntityKey,
  equipmentKind: KindName,
  firstSlot: number,
  slotSpan: number,
): EquipmentGeometry {
  const minY = (firstSlot - 1) * rack.slotHeight;
  const maxY = (firstSlot - 1 + slotSpan) * rack.slotHeight;
  const midY = (minY + maxY) / 2;
  const height = maxY - minY;
  const { box } = rack;
  return {
    entityKey,
    equipmentKind,
    rack: rack.id,
    firstSlot,
    slotSpan,
    box: { min: vec3(box.min.x, minY, box.min.z), max: vec3(box.max.x, maxY, box.max.z) },
    frontFace: { ...rack.frontFace, center: { ...rack.frontFace.center, y: midY }, height },
    rearFace: { ...rack.rearFace, center: { ...rack.rearFace.center, y: midY }, height },
  };
}
