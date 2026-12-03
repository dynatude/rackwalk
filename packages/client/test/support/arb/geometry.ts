// fast-check arbitraries for the hall geometry and the camera, and a reference camera-view model
// (hall-view tasks.md, task 4.4; design.md, Testing Strategy and Properties 1, 2, 5, 18, 19).
//
// - `arbDataHallLayout` draws a contract `DataHall` for the geometry-only properties (1, 2, 5):
//   Rows with and without an Availability_Zone, Racks of several Rack_Kinds whose slot counts run
//   from 1 to 48, Equipment packed into consecutive Rack_Slots, and up to the Racks_Per_Row limit
//   of 20 Racks in a Row. Rows and Racks are listed out of `position` order at times, as nothing
//   in the contract promises that order. Some draws come from `arbLayoutAndState` (task 3.3), so
//   the Layouts that the draw-set properties see are covered too. The standalone Rows draw their
//   zones from up to five names, with the zones interleaved by position or grouped (task 23.2).
// - `arbGeometryOptions` draws the options of `placeHall`, including omitted fields, widths
//   below the 1.2 m minimum, which `placeHall` raises, and Racks_Per_Row values in and out of range.
// - `arbPlacementInput`, `arbAddedRow`, and `arbLayoutPair` draw the inputs of the zone-block
//   properties (design.md, Testing Strategy; Properties 29, 30, and 32).
// - `arbFloorSample` and `arbCamera` draw floor points and camera poses inside the Walkable_Area,
//   on its edges, inside a Rack footprint, and outside the walls, with any heading and a pitch
//   within ±60° (`arbPitch`, level often). The aisle samples lie in the aisle segments, the cross
//   aisle, and the Block_Aisles (task 24.3).
// - The reference camera-view model decides, slowly and simply, whether a point, a box, a face
//   rectangle, or a segment lies in the camera's view frustum, and whether a face is turned toward
//   the camera. It shares no code with the production draw set (task 9.1); it uses only the
//   arithmetic helpers of `vec.ts`.
//
// The `Camera` type is the one that design.md gives ("Appearance registry, geometry, camera, and
// draw set"): a `Pose` and a symmetric perspective lens. `fovY` is the full vertical field of
// view in radians; `aspect` is width over height; `near` and `far` are distances along the
// forward direction in metres. The reference model reads the pose's pitch `p` through `pitchOf`,
// which treats an absent pitch as 0 (level), so it models a pitched camera whether or not `Pose`
// has the field (bugfix `low-equipment-not-visible`, design.md, Exploratory Bug Condition
// Checking). With the heading `h`, the forward direction is (sin h cos p, sin p, cos h cos p),
// the right is (−cos h, 0, sin h), and the up is (−sin h sin p, cos p, −cos h sin p); at pitch 0
// they are the level vectors of `vec.ts`: forward (sin h, 0, cos h), up +y, right forward × up.
//
// - `arbLowEquipmentHall` draws standalone Layouts whose every Equipment item starts below 0.9 m,
//   and `standaloneLayoutAndState` gives a Layout and state for a Layout, with one resolved,
//   Healthy entity per placement, for the draw-set functions.
import {
  COMPUTE_KINDS,
  type DataHall,
  type DataHallId,
  type EntityKey,
  type EquipmentPlacement,
  type FieldValues,
  type KindName,
  type LayoutAndState,
  type PanelFace,
  type Rack,
  type RackId,
  type Row,
  type RowId,
} from "@rackwalk/contract";
import fc from "fast-check";
import {
  DEFAULT_AISLE_WIDTH,
  DEFAULT_GEOMETRY_OPTIONS,
  EYE_HEIGHT,
  type GeometryOptions,
  type HallGeometry,
  MIN_AISLE_WIDTH,
  PITCH_LIMIT,
  type Pose,
  placeHall,
  RACK_HEIGHT,
  type RackPlacement,
} from "../../../src/geometry/place-hall.js";
import {
  add3,
  type Box3,
  cross3,
  dot3,
  type PlaneRect,
  type Rect,
  scale3,
  sub3,
  type Vec2,
  type Vec3,
  vec3,
} from "../../../src/geometry/vec.js";
import {
  type FixedPlacement,
  type FixedRack,
  type FixedRow,
  fixedHallResponse,
  withHealthyHealth,
} from "../fixed-hall.js";
import { arbPublicDeclarations } from "./declarations.js";
import { arbLayoutAndState, CONNECTION_ID, MAX_RACKS_PER_ROW, REGION_NAME } from "./hall-state.js";

// ---------------------------------------------------------------------------------------------
// The camera
// ---------------------------------------------------------------------------------------------

/** The camera of the draw-set functions (design.md, Data Models). */
export interface Camera {
  pose: Pose;
  /** The full vertical field of view, in radians, between 0 and π. */
  fovY: number;
  /** The width of the view over its height. */
  aspect: number;
  /** The distance of the near plane along the forward direction, in metres, above 0. */
  near: number;
  /** The distance of the far plane along the forward direction, in metres, above `near`. */
  far: number;
}

/** A typical lens: 60 degrees vertical, 16:9, 5 cm to 500 m. */
export const DEFAULT_LENS: Omit<Camera, "pose"> = {
  fovY: Math.PI / 3,
  aspect: 16 / 9,
  near: 0.05,
  far: 500,
};

/**
 * A camera at `position` with `heading`, `pitch` (radians, 0 level, positive up; default 0), and
 * the default lens, or the given lens fields.
 */
export function cameraAt(
  position: Vec3,
  heading: number,
  lens: Partial<Omit<Camera, "pose">> = {},
  pitch = 0,
): Camera {
  return { ...DEFAULT_LENS, ...lens, pose: poseOf(position, heading, pitch) };
}

/**
 * A pose with the given pitch (default 0). Typed so that it builds a `Pose` whether or not `Pose`
 * has a `pitch` field: the source-level camera before the bugfix ignores the field.
 */
export function poseOf(position: Vec3, heading: number, pitch = 0): Pose {
  const pose: Pose & { pitch?: number } = { position, heading, pitch };
  return pose;
}

/** The pitch of the pose, in radians (0 level, positive up); 0 when the pose has none. */
export function pitchOf(pose: Pose): number {
  const pitch: unknown = Reflect.get(pose, "pitch");
  return typeof pitch === "number" ? pitch : 0;
}

// ---------------------------------------------------------------------------------------------
// Data_Hall Layouts
// ---------------------------------------------------------------------------------------------

export interface DataHallLayoutOptions {
  /** The fewest Rows; default 0. */
  readonly minRows?: number;
  /** The most Rows; default 8. */
  readonly maxRows?: number;
  /** The most Racks in one Row, 1 to 20 (the Racks_Per_Row limit); default 20. */
  readonly maxRacksPerRow?: number;
  /** The most Equipment items in one Rack; default 4. */
  readonly maxPlacementsPerRack?: number;
  /** Whether some draws come from `arbLayoutAndState` over generated declarations; default true. */
  readonly declared?: boolean;
  /**
   * The standalone Layouts place only Equipment items that start strictly below this height above
   * the floor, in metres (the bottom of their first Rack_Slot, at 2.0 / slotCount m per Rack_Slot);
   * absent, generation is unchanged. The draws from `arbLayoutAndState` ignore it.
   */
  readonly maxStartHeight?: number;
  /** The zone order of the standalone Layouts; absent, both are drawn. */
  readonly zoneOrder?: ZoneOrder;
}

/** The Rack_Kinds of the standalone Layouts, each with the one Equipment_Kind that it holds. */
export const GEOMETRY_RACK_KINDS: readonly { rackKind: KindName; equipmentKind: KindName }[] = [
  { rackKind: COMPUTE_KINDS.hostRack, equipmentKind: COMPUTE_KINDS.hostServer },
  { rackKind: COMPUTE_KINDS.vmRack, equipmentKind: COMPUTE_KINDS.vmServer },
  { rackKind: "Network_Rack" as KindName, equipmentKind: "Switch_Equipment" as KindName },
  { rackKind: "Generic_Rack" as KindName, equipmentKind: "Generic_Equipment" as KindName },
  { rackKind: "Fixture_Rack" as KindName, equipmentKind: "Fixture_Equipment" as KindName },
];

/** The Availability_Zone names of the standalone Layouts: up to five zones in one hall. */
export const ZONE_NAMES = ["zone-a", "zone-b", "zone-c", "zone-d", "zone-e"] as const;

/**
 * How the Rows of each zone are ordered by `position`: `interleaved`, where the Rows of one zone
 * need not have neighbouring positions (as the Layout_Mapper's added Rows are), or `grouped`, the
 * zones listed one after the other (as a Layout_Definition lists them).
 */
export type ZoneOrder = "interleaved" | "grouped";

interface RackSpec {
  kind: number;
  placements: { gap: number }[];
}

interface RowSpec {
  /** The index into the hall's zone names, or null for a Row without an Availability_Zone. */
  zone: number | null;
  racks: RackSpec[];
  rotation: number;
  reverse: boolean;
}

interface HallSpec {
  slotCounts: number[];
  heights: number[];
  /** How many of `ZONE_NAMES` the hall's Rows draw from, 0 to 5. */
  zoneCount: number;
  /** The rotation of `ZONE_NAMES` from which the hall takes its zone names. */
  zoneOffset: number;
  zoneOrder: ZoneOrder;
  rows: RowSpec[];
  rotation: number;
  reverse: boolean;
}

/** The zone name of a Row spec in a hall spec, or null. */
function zoneOf(spec: HallSpec, row: RowSpec): string | null {
  if (row.zone === null || spec.zoneCount === 0) return null;
  const index = (spec.zoneOffset + (row.zone % spec.zoneCount)) % ZONE_NAMES.length;
  return ZONE_NAMES[index] ?? null;
}

/** With `grouped`, the Row specs stably sorted so that each zone's Rows are adjacent. */
function orderRowSpecs(spec: HallSpec): RowSpec[] {
  if (spec.zoneOrder === "interleaved") return spec.rows;
  const first = new Map<string | null, number>();
  spec.rows.forEach((row, i) => {
    const zone = zoneOf(spec, row);
    if (!first.has(zone)) first.set(zone, i);
  });
  return spec.rows
    .map((row, i) => ({ row, i, group: first.get(zoneOf(spec, row)) ?? 0 }))
    .sort((a, b) => a.group - b.group || a.i - b.i)
    .map(({ row }) => row);
}

/** `items` rotated left by `rotation` places, then reversed when `reverse` is set. */
function reorder<T>(items: readonly T[], rotation: number, reverse: boolean): T[] {
  const n = items.length;
  const shift = n === 0 ? 0 : rotation % n;
  const rotated = [...items.slice(shift), ...items.slice(0, shift)];
  return reverse ? rotated.reverse() : rotated;
}

function buildDataHall(spec: HallSpec, maxStartHeight?: number): DataHall {
  const kinds = GEOMETRY_RACK_KINDS;
  let serial = 0;
  const rows: Row[] = orderRowSpecs(spec).map((rowSpec, r) => {
    const racks: Rack[] = rowSpec.racks.map((rackSpec, k) => {
      const kind = kinds[rackSpec.kind % kinds.length] ?? kinds[0];
      if (kind === undefined) throw new Error("no Rack_Kinds");
      const slotCount = spec.slotCounts[rackSpec.kind % kinds.length] ?? 1;
      const height = Math.min(spec.heights[rackSpec.kind % kinds.length] ?? 1, slotCount);
      const placements: EquipmentPlacement[] = [];
      let cursor = 1;
      for (const { gap } of rackSpec.placements) {
        const firstSlot = cursor + gap;
        if (firstSlot + height - 1 > slotCount) break;
        // The same arithmetic as `placeEquipment` (place-hall.ts) for the bottom of the item.
        const startHeight = (firstSlot - 1) * (RACK_HEIGHT / slotCount);
        if (maxStartHeight !== undefined && !(startHeight < maxStartHeight)) break;
        serial += 1;
        placements.push({
          entityKey: `${CONNECTION_ID}:geo-${serial}` as EntityKey,
          equipmentKind: kind.equipmentKind,
          firstSlot,
          slotSpan: height,
        });
        cursor = firstSlot + height;
      }
      return {
        id: `rack-${r + 1}-${k + 1}` as RackId,
        position: k + 1,
        rackKind: kind.rackKind,
        slotCount,
        placements,
      };
    });
    return {
      id: `row-${r + 1}` as RowId,
      position: r + 1,
      availabilityZone: zoneOf(spec, rowSpec),
      racks: reorder(racks, rowSpec.rotation, rowSpec.reverse),
    };
  });
  return {
    id: `${CONNECTION_ID}:${REGION_NAME}` as DataHallId,
    connectionId: CONNECTION_ID,
    regionName: REGION_NAME,
    rows: reorder(rows, spec.rotation, spec.reverse),
  };
}

/** The standalone Layouts: no declarations, only the shape that `placeHall` reads. */
function arbStandaloneLayout(options: DataHallLayoutOptions): fc.Arbitrary<DataHall> {
  const kindCount = GEOMETRY_RACK_KINDS.length;
  const maxRacks = Math.min(MAX_RACKS_PER_ROW, Math.max(1, options.maxRacksPerRow ?? 20));
  const rackSpec: fc.Arbitrary<RackSpec> = fc.record({
    kind: fc.nat({ max: kindCount - 1 }),
    placements: fc.array(fc.record({ gap: fc.nat({ max: 2 }) }), {
      maxLength: options.maxPlacementsPerRack ?? 4,
    }),
  });
  const rowSpec: fc.Arbitrary<RowSpec> = fc.record({
    zone: fc.option(fc.nat({ max: ZONE_NAMES.length - 1 }), { freq: 3, nil: null }),
    racks: fc.array(rackSpec, { minLength: 1, maxLength: maxRacks, size: "max" }),
    rotation: fc.nat({ max: 20 }),
    reverse: fc.boolean(),
  });
  const slotCount = fc.oneof(fc.constantFrom(20, 40, 1, 48), fc.integer({ min: 1, max: 48 }));
  return fc
    .record({
      slotCounts: fc.array(slotCount, { minLength: kindCount, maxLength: kindCount }),
      heights: fc.array(fc.integer({ min: 1, max: 4 }), {
        minLength: kindCount,
        maxLength: kindCount,
      }),
      zoneCount: fc.nat({ max: ZONE_NAMES.length }),
      zoneOffset: fc.nat({ max: ZONE_NAMES.length - 1 }),
      zoneOrder:
        options.zoneOrder === undefined
          ? fc.constantFrom<ZoneOrder>("interleaved", "grouped")
          : fc.constant(options.zoneOrder),
      rows: fc.array(rowSpec, {
        minLength: options.minRows ?? 0,
        maxLength: Math.max(options.minRows ?? 0, options.maxRows ?? 8),
        size: "max",
      }),
      rotation: fc.nat({ max: 20 }),
      reverse: fc.boolean(),
    })
    .map((spec) => buildDataHall(spec, options.maxStartHeight));
}

/**
 * Data_Hall Layouts for the geometry properties. Every Row has 1 to `maxRacksPerRow` Racks, Row
 * and Rack positions count from 1 without gaps, every Rack and Equipment entity key is unique, and
 * every Equipment item lies within its Rack's slots without overlapping another.
 */
export function arbDataHallLayout(options: DataHallLayoutOptions = {}): fc.Arbitrary<DataHall> {
  const standalone = arbStandaloneLayout(options);
  if (options.declared === false) return standalone;
  const maxRacksPerRow = Math.min(MAX_RACKS_PER_ROW, Math.max(1, options.maxRacksPerRow ?? 20));
  const declared = arbPublicDeclarations()
    .chain((set) => arbLayoutAndState(set, { maxRacksPerRow, maxSlotCount: 48 }))
    .map((state) => state.dataHall)
    .filter((hall) => hall.rows.length >= (options.minRows ?? 0));
  return fc.oneof({ weight: 4, arbitrary: standalone }, { weight: 1, arbitrary: declared });
}

/** The height below which every Equipment item of a low-equipment hall starts, in metres. */
export const LOW_EQUIPMENT_START_HEIGHT = 0.9;

/**
 * Low-equipment halls (bugfix `low-equipment-not-visible`, design.md, Glossary): standalone
 * Layouts over every Rack_Kind of `GEOMETRY_RACK_KINDS` with Rack_Slot counts from 1 to 48, at
 * least one Row, at least one Equipment item, and every Equipment item starting below 0.9 m.
 */
export function arbLowEquipmentHall(
  options: Omit<DataHallLayoutOptions, "declared" | "maxStartHeight"> = {},
): fc.Arbitrary<DataHall> {
  return arbDataHallLayout({
    minRows: 1,
    ...options,
    declared: false,
    maxStartHeight: LOW_EQUIPMENT_START_HEIGHT,
  }).filter((hall) => hall.rows.some((row) => row.racks.some((r) => r.placements.length > 0)));
}

/** The kind and fields of the entity that `standaloneLayoutAndState` gives an Equipment_Kind. */
function entityFor(equipmentKind: KindName): { kind: KindName; fields: FieldValues } {
  if (equipmentKind === COMPUTE_KINDS.vmServer) {
    return { kind: COMPUTE_KINDS.vm, fields: { powerState: "Running" } };
  }
  if (equipmentKind === COMPUTE_KINDS.hostServer) {
    return { kind: COMPUTE_KINDS.host, fields: { maintenanceMode: false } };
  }
  return { kind: equipmentKind, fields: {} };
}

/**
 * The Layout and state of a Layout, built on `fixedHallResponse`: the Rows in `position` order
 * with their Racks, Rack_Kinds, and placements, and one resolved entity per placement, with every
 * Row, Rack, Equipment item, and entity Healthy. The entity of a VM_Server is a running VM, that of
 * a Host_Server a Host, and any other an entity of a kind named as its Equipment_Kind.
 */
export function standaloneLayoutAndState(hall: DataHall): LayoutAndState {
  const rows: FixedRow[] = [...hall.rows]
    .sort((a, b) => a.position - b.position)
    .map((row) => ({
      id: row.id,
      racks: row.racks.map((rack): FixedRack => {
        const [first] = rack.placements;
        const equipmentKind = first?.equipmentKind ?? ("Server" as KindName);
        const fields: Partial<Record<EntityKey, FieldValues>> = {};
        for (const p of rack.placements) fields[p.entityKey] = entityFor(p.equipmentKind).fields;
        return {
          id: rack.id,
          position: rack.position,
          slotCount: rack.slotCount,
          placements: rack.placements.map(
            (p): FixedPlacement => [p.entityKey, p.firstSlot, p.slotSpan],
          ),
          rackKind: rack.rackKind,
          equipmentKind,
          entityKind: entityFor(equipmentKind).kind,
          fields,
        };
      }),
    }));
  const response = fixedHallResponse(rows);
  // A declared Rack_Kind can hold several Equipment_Kinds: give each placement and entity its own.
  const kinds = new Map<EntityKey, KindName>();
  for (const row of hall.rows) {
    for (const rack of row.racks) {
      for (const p of rack.placements) kinds.set(p.entityKey, p.equipmentKind);
    }
  }
  for (const row of response.dataHall.rows) {
    for (const rack of row.racks) {
      for (const p of rack.placements) p.equipmentKind = kinds.get(p.entityKey) ?? p.equipmentKind;
    }
  }
  for (const entity of response.entities) {
    const equipmentKind = kinds.get(entity.key);
    if (equipmentKind !== undefined) entity.kind = entityFor(equipmentKind).kind;
  }
  return withHealthyHealth(response);
}

// ---------------------------------------------------------------------------------------------
// Geometry options
// ---------------------------------------------------------------------------------------------

/** A width in whole millimetres from `min` to `max` metres. */
const millimetres = (min: number, max: number): fc.Arbitrary<number> =>
  fc.integer({ min: Math.round(min * 1000), max: Math.round(max * 1000) }).map((mm) => mm / 1000);

const arbWidth = (defaultWidth: number, max: number): fc.Arbitrary<number> =>
  fc.oneof(
    { weight: 2, arbitrary: fc.constantFrom(MIN_AISLE_WIDTH, defaultWidth) },
    { weight: 4, arbitrary: millimetres(MIN_AISLE_WIDTH, max) },
    // Below the minimum: `placeHall` raises these to 1.2 m.
    { weight: 1, arbitrary: millimetres(0, MIN_AISLE_WIDTH) },
  );

/** The Racks_Per_Row range (`CORE_SETTING_RANGES.racksPerRow`) and its default. */
export const RACKS_PER_ROW_MIN = 1;
export const RACKS_PER_ROW_MAX = 50;
export const RACKS_PER_ROW_DEFAULT = 20;

/**
 * Racks_Per_Row values: 1 to 50 with 20 and 50 often, and values below 1, above 50, and
 * fractional, which `resolveOptions` replaces by 20.
 */
export function arbRacksPerRowOption(): fc.Arbitrary<number> {
  return fc.oneof(
    {
      weight: 2,
      arbitrary: fc.constantFrom(RACKS_PER_ROW_DEFAULT, RACKS_PER_ROW_MAX, RACKS_PER_ROW_MIN),
    },
    { weight: 4, arbitrary: fc.integer({ min: RACKS_PER_ROW_MIN, max: RACKS_PER_ROW_MAX }) },
    { weight: 1, arbitrary: fc.integer({ min: -5, max: 0 }) },
    { weight: 1, arbitrary: fc.integer({ min: 51, max: 200 }) },
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.integer({ min: 0, max: 50 }), fc.integer({ min: 1, max: 99 }))
        .map(([n, f]) => n + f / 100),
    },
  );
}

/**
 * The options of `placeHall`, each field present or omitted, from 0 to 3 m for the aisles and from
 * 0 to 4 m for the cross aisle, with the minimum and the defaults drawn often, and a Racks_Per_Row
 * of `arbRacksPerRowOption`.
 */
export function arbGeometryOptions(): fc.Arbitrary<Partial<GeometryOptions>> {
  return fc.record(
    {
      aisleWidth: arbWidth(DEFAULT_AISLE_WIDTH, 3),
      crossAisleWidth: arbWidth(DEFAULT_GEOMETRY_OPTIONS.crossAisleWidth, 4),
      racksPerRow: arbRacksPerRowOption(),
    },
    { requiredKeys: [] },
  );
}

// ---------------------------------------------------------------------------------------------
// Placement inputs, added Rows, and Layout pairs (zone blocks, Properties 29, 30, and 32)
// ---------------------------------------------------------------------------------------------

/** A Layout and a whole Racks_Per_Row, from 1 to 50, that every Row of it fits within. */
export interface PlacementInput {
  dataHall: DataHall;
  racksPerRow: number;
}

/** The number of Racks in the longest Row of the Layout; 0 without Rows. */
export function longestRow(hall: DataHall): number {
  return hall.rows.reduce((max, row) => Math.max(max, row.racks.length), 0);
}

/**
 * A Layout and a Racks_Per_Row at least as large as its longest Row: that length, 20, and 50
 * often, and any whole value between.
 */
export function arbPlacementInput(
  options: DataHallLayoutOptions = {},
): fc.Arbitrary<PlacementInput> {
  return arbDataHallLayout(options).chain((dataHall) => {
    const min = Math.max(RACKS_PER_ROW_MIN, longestRow(dataHall));
    const often = [min, RACKS_PER_ROW_MAX, ...(min <= RACKS_PER_ROW_DEFAULT ? [20] : [])];
    return fc
      .oneof(fc.constantFrom(...often), fc.integer({ min, max: RACKS_PER_ROW_MAX }))
      .map((racksPerRow) => ({ dataHall, racksPerRow }));
  });
}

/**
 * `end-of-block`: the added Row takes a position above every Row of its block and shifts no other
 * position. `any`: it takes any position and shifts the Rows at and after it by one.
 */
export type AddedRowMode = "end-of-block" | "any";

export interface AddedRowCase {
  /** The Layout before the Row is added. */
  before: DataHall;
  /** The Layout with the Row added (listed last) and, in mode `any`, the later Rows shifted. */
  after: DataHall;
  /** The added Row. */
  row: Row;
}

function idsOf(hall: DataHall): Set<string> {
  const ids = new Set<string>();
  for (const row of hall.rows) {
    ids.add(row.id);
    for (const rack of row.racks) {
      ids.add(rack.id);
      for (const p of rack.placements) ids.add(p.entityKey);
    }
  }
  return ids;
}

/**
 * One Row to add to `layout`, with fresh Row, Rack, and entity identifiers, 1 to `racksPerRow`
 * Racks (default 20), and an Availability_Zone that is a zone of the Layout, a new zone, or none.
 * Both modes keep every position whole and distinct.
 */
export function arbAddedRow(
  layout: DataHall,
  mode: AddedRowMode,
  racksPerRow = RACKS_PER_ROW_DEFAULT,
): fc.Arbitrary<AddedRowCase> {
  const used = idsOf(layout);
  let nonce = 1;
  while (used.has(`row-added-${nonce}`)) nonce += 1;
  const tag = `added-${nonce}`;
  const zones = [
    ...new Set(
      layout.rows.flatMap((r) => (r.availabilityZone === null ? [] : [r.availabilityZone])),
    ),
  ];
  let fresh = 1;
  while (zones.includes(`zone-new-${fresh}`)) fresh += 1;
  const zoneChoices: fc.Arbitrary<string | null>[] = [
    fc.constant(`zone-new-${fresh}`),
    fc.constant(null),
  ];
  if (zones.length > 0) zoneChoices.push(fc.constantFrom(...zones), fc.constantFrom(...zones));
  const positions = layout.rows.map((r) => r.position);
  const maxPos = positions.reduce((m, p) => Math.max(m, p), 0);
  const kindCount = GEOMETRY_RACK_KINDS.length;
  const rackSpec = fc.record({
    kind: fc.nat({ max: kindCount - 1 }),
    slotCount: fc.oneof(fc.constantFrom(20, 40, 1, 48), fc.integer({ min: 1, max: 48 })),
    placements: fc.nat({ max: 3 }),
  });
  const maxRacks = Math.max(1, Math.min(RACKS_PER_ROW_MAX, Math.floor(racksPerRow)));
  return fc
    .record({
      zone: fc.oneof(...zoneChoices),
      racks: fc.array(rackSpec, { minLength: 1, maxLength: maxRacks }),
      pick: fc.nat(),
    })
    .map(({ zone, racks, pick }) => {
      let position: number;
      if (mode === "end-of-block") {
        const blockMax = layout.rows
          .filter((r) => r.availabilityZone === zone)
          .reduce((m, r) => Math.max(m, r.position), 0);
        const free: number[] = [];
        for (let p = blockMax + 1; p <= maxPos + 3; p++) if (!positions.includes(p)) free.push(p);
        position = free[pick % free.length] ?? maxPos + 1;
      } else {
        position = 1 + (pick % (maxPos + 1));
      }
      const row: Row = {
        id: `row-${tag}` as RowId,
        position,
        availabilityZone: zone,
        racks: racks.map((spec, k): Rack => {
          const kind = GEOMETRY_RACK_KINDS[spec.kind] ?? GEOMETRY_RACK_KINDS[0];
          if (kind === undefined) throw new Error("no Rack_Kinds");
          const count = Math.min(spec.placements, spec.slotCount);
          return {
            id: `rack-${tag}-${k + 1}` as RackId,
            position: k + 1,
            rackKind: kind.rackKind,
            slotCount: spec.slotCount,
            placements: Array.from({ length: count }, (_, s) => ({
              entityKey: `${CONNECTION_ID}:${tag}-${k + 1}-${s + 1}` as EntityKey,
              equipmentKind: kind.equipmentKind,
              firstSlot: s + 1,
              slotSpan: 1,
            })),
          };
        }),
      };
      const shifted =
        mode === "any"
          ? layout.rows.map((r) =>
              r.position >= position ? { ...r, position: r.position + 1 } : r,
            )
          : layout.rows;
      return { before: layout, after: { ...layout, rows: [...shifted, row] }, row };
    });
}

/** Two independent Layouts whose Rows each hold at most `racksPerRow` Racks (at most 20). */
export function arbLayoutPair(
  racksPerRow: number,
  options: Omit<DataHallLayoutOptions, "maxRacksPerRow"> = {},
): fc.Arbitrary<[DataHall, DataHall]> {
  const maxRacksPerRow = Math.max(1, Math.min(MAX_RACKS_PER_ROW, Math.floor(racksPerRow)));
  const layout = arbDataHallLayout({ ...options, maxRacksPerRow });
  return fc.tuple(layout, layout);
}

// ---------------------------------------------------------------------------------------------
// Floor points and cameras
// ---------------------------------------------------------------------------------------------

/**
 * Where a floor sample was drawn: in an aisle (walkable), on the edge of a Row footprint or of the
 * walls (walkable, as the Walkable_Area holds its edges), strictly inside a Row footprint (not
 * walkable), outside the walls (not walkable), or anywhere in and around the hall (either).
 */
export type FloorRegion = "aisle" | "edge" | "inside-rack" | "outside-walls" | "anywhere";

export interface FloorSample {
  point: Vec2;
  region: FloorRegion;
}

/** A fraction from 0 to 1 in thousandths; with `strict`, from 0.001 to 0.999. */
const fraction = (strict = false): fc.Arbitrary<number> =>
  fc.integer({ min: strict ? 1 : 0, max: strict ? 999 : 1000 }).map((n) => n / 1000);

function pointIn(r: Rect, u: number, v: number): Vec2 {
  return { x: r.minX + u * (r.maxX - r.minX), z: r.minZ + v * (r.maxZ - r.minZ) };
}

function pointOnBoundary(r: Rect, side: number, u: number): Vec2 {
  switch (side % 4) {
    case 0:
      return { x: r.minX, z: r.minZ + u * (r.maxZ - r.minZ) };
    case 1:
      return { x: r.maxX, z: r.minZ + u * (r.maxZ - r.minZ) };
    case 2:
      return { x: r.minX + u * (r.maxX - r.minX), z: r.minZ };
    default:
      return { x: r.minX + u * (r.maxX - r.minX), z: r.maxZ };
  }
}

/** Floor points in and around the Walkable_Area of `geometry`, tagged with where they lie. */
export function arbFloorSample(geometry: HallGeometry): fc.Arbitrary<FloorSample> {
  const { bounds } = geometry;
  const walkways: Rect[] = [
    ...geometry.aisles.map((a) => a.rect),
    geometry.crossAisle,
    ...geometry.blockAisles.map((b) => b.rect),
  ];
  const options: fc.WeightedArbitrary<FloorSample>[] = [
    {
      weight: 4,
      arbitrary: fc
        .tuple(fc.constantFrom(...walkways), fraction(), fraction())
        .map(([r, u, v]) => ({ point: pointIn(r, u, v), region: "aisle" as const })),
    },
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.constantFrom(bounds, ...geometry.obstacles), fc.nat({ max: 3 }), fraction())
        .map(([r, side, u]) => ({ point: pointOnBoundary(r, side, u), region: "edge" as const })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(fc.nat({ max: 3 }), fraction(), millimetres(0.001, 10))
        .map(([side, u, out]) => {
          const p = pointOnBoundary(bounds, side, u);
          const offset = [
            { x: -out, z: 0 },
            { x: out, z: 0 },
            { x: 0, z: -out },
            { x: 0, z: out },
          ][side] ?? { x: -out, z: 0 };
          return {
            point: { x: p.x + offset.x, z: p.z + offset.z },
            region: "outside-walls" as const,
          };
        }),
    },
    {
      weight: 1,
      arbitrary: fc.tuple(fraction(), fraction()).map(([u, v]) => ({
        point: pointIn(
          {
            minX: bounds.minX - 2,
            minZ: bounds.minZ - 2,
            maxX: bounds.maxX + 2,
            maxZ: bounds.maxZ + 2,
          },
          u,
          v,
        ),
        region: "anywhere" as const,
      })),
    },
  ];
  if (geometry.obstacles.length > 0) {
    options.push({
      weight: 2,
      arbitrary: fc
        .tuple(fc.constantFrom(...geometry.obstacles), fraction(true), fraction(true))
        .map(([r, u, v]) => ({ point: pointIn(r, u, v), region: "inside-rack" as const })),
    });
  }
  return fc.oneof(...options);
}

/** Headings of any size: the axis directions often, and any angle from -4π to 4π. */
export function arbHeading(): fc.Arbitrary<number> {
  return fc.oneof(
    fc.constantFrom(0, Math.PI / 2, Math.PI, -Math.PI / 2, -Math.PI, 2 * Math.PI),
    fc.double({ min: -4 * Math.PI, max: 4 * Math.PI, noNaN: true, noDefaultInfinity: true }),
  );
}

/**
 * Pitches within ±`PITCH_LIMIT` (60°): level often, the limits and a few common tilts sometimes,
 * and any angle between (bugfix `low-equipment-not-visible`, task 4.7).
 */
export function arbPitch(): fc.Arbitrary<number> {
  return fc.oneof(
    { weight: 3, arbitrary: fc.constant(0) },
    {
      weight: 1,
      arbitrary: fc.constantFrom(PITCH_LIMIT, -PITCH_LIMIT, Math.PI / 6, -Math.PI / 4),
    },
    {
      weight: 3,
      arbitrary: fc.double({
        min: -PITCH_LIMIT,
        max: PITCH_LIMIT,
        noNaN: true,
        noDefaultInfinity: true,
      }),
    },
  );
}

/** Lenses: 20 to 110 degrees vertical, aspect 0.5 to 3, near 1 cm to 0.5 m, far near + 0.5 m to 500 m. */
export function arbLens(): fc.Arbitrary<Omit<Camera, "pose">> {
  return fc
    .record({
      fovDegrees: fc.oneof(fc.constantFrom(60, 75), fc.integer({ min: 20, max: 110 })),
      aspect: fc.oneof(fc.constantFrom(16 / 9, 4 / 3, 1), millimetres(0.5, 3)),
      near: fc.oneof(fc.constantFrom(0.05, 0.1), millimetres(0.01, 0.5)),
      far: fc.oneof(fc.constant(500), millimetres(0.5, 200)),
    })
    .map(({ fovDegrees, aspect, near, far }) => ({
      fovY: (fovDegrees * Math.PI) / 180,
      aspect,
      near,
      far: far === 500 ? far : near + far,
    }));
}

/** Eye heights: the 1.6 m of the Navigation_Controller often, and any from 0.1 m to 3.5 m. */
const arbEyeHeight = (): fc.Arbitrary<number> =>
  fc.oneof(
    { weight: 3, arbitrary: fc.constant(EYE_HEIGHT) },
    { weight: 1, arbitrary: millimetres(0.1, 3.5) },
  );

/** The floor around an unknown hall, for `arbCamera` without a geometry. */
const DEFAULT_FLOOR: Rect = { minX: -10, minZ: -10, maxX: 70, maxZ: 70 };

/**
 * Cameras with any heading, pitch (`arbPitch`, within ±60°, level often), and lens. With a
 * geometry, the position is a floor sample of `arbFloorSample` (inside and outside the
 * Walkable_Area) at an eye height; without one, it lies anywhere on a floor from -10 m to 70 m on
 * both axes.
 */
export function arbCamera(geometry?: HallGeometry): fc.Arbitrary<Camera> {
  const floor =
    geometry === undefined
      ? fc.tuple(fraction(), fraction()).map(([u, v]) => pointIn(DEFAULT_FLOOR, u, v))
      : arbFloorSample(geometry).map((s) => s.point);
  return fc
    .record({
      floor,
      y: arbEyeHeight(),
      heading: arbHeading(),
      pitch: arbPitch(),
      lens: arbLens(),
    })
    .map(({ floor: p, y, heading, pitch, lens }) => ({
      ...lens,
      pose: { position: vec3(p.x, y, p.z), heading, pitch },
    }));
}

export interface HallGeometryCase {
  dataHall: DataHall;
  options: Partial<GeometryOptions>;
  geometry: HallGeometry;
  camera: Camera;
}

/** A Layout, geometry options, the geometry `placeHall` makes of them, and a camera in it. */
export function arbHallGeometryCase(
  options: DataHallLayoutOptions = {},
): fc.Arbitrary<HallGeometryCase> {
  return fc.tuple(arbDataHallLayout(options), arbGeometryOptions()).chain(([dataHall, opts]) => {
    const geometry = placeHall(dataHall, opts);
    return arbCamera(geometry).map((camera) => ({ dataHall, options: opts, geometry, camera }));
  });
}

// ---------------------------------------------------------------------------------------------
// The reference camera-view model
// ---------------------------------------------------------------------------------------------

const UP: Vec3 = { x: 0, y: 1, z: 0 };

/**
 * The depth by which a shape must reach into the view, on every separating axis, for the model to
 * count it as visible. It keeps floating-point noise at the frustum's boundary from making the
 * model report a shape that an exact or conservative draw set could leave out.
 */
export const VIEW_MARGIN = 1e-9;

/** The camera's unit forward, right, and up directions. */
export function cameraBasis(cam: Camera): { forward: Vec3; right: Vec3; up: Vec3 } {
  const h = cam.pose.heading;
  const p = pitchOf(cam.pose);
  if (p === 0) {
    const forward = vec3(Math.sin(h), 0, Math.cos(h));
    return { forward, right: cross3(forward, UP), up: UP };
  }
  const sinP = Math.sin(p);
  const cosP = Math.cos(p);
  return {
    forward: vec3(Math.sin(h) * cosP, sinP, Math.cos(h) * cosP),
    right: vec3(-Math.cos(h), 0, Math.sin(h)),
    up: vec3(-Math.sin(h) * sinP, cosP, -Math.cos(h) * sinP),
  };
}

/**
 * Whether `p` lies in the view frustum, boundary included: its depth along the forward direction
 * is from `near` to `far`, and its vertical and horizontal offsets are within the field of view.
 */
export function isPointInView(cam: Camera, p: Vec3): boolean {
  const { forward, right, up } = cameraBasis(cam);
  const d = sub3(p, cam.pose.position);
  const depth = dot3(d, forward);
  if (depth < cam.near || depth > cam.far) return false;
  const tanY = Math.tan(cam.fovY / 2);
  return (
    Math.abs(dot3(d, up)) <= depth * tanY && Math.abs(dot3(d, right)) <= depth * tanY * cam.aspect
  );
}

/** A convex shape for the separating-axis test: its vertices, face normals, and edge directions. */
interface Convex {
  vertices: Vec3[];
  normals: Vec3[];
  edges: Vec3[];
}

/** The eight corners of the view frustum: near then far, each bottom-left, bottom-right, top-right, top-left. */
export function frustumCorners(cam: Camera): Vec3[] {
  const { forward, right, up } = cameraBasis(cam);
  const tanY = Math.tan(cam.fovY / 2);
  const corners: Vec3[] = [];
  for (const depth of [cam.near, cam.far]) {
    const centre = add3(cam.pose.position, scale3(forward, depth));
    const halfH = depth * tanY;
    const halfW = halfH * cam.aspect;
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      corners.push(add3(centre, add3(scale3(right, sx * halfW), scale3(up, sy * halfH))));
    }
  }
  return corners;
}

function frustumConvex(cam: Camera): Convex {
  const { forward, right, up } = cameraBasis(cam);
  const tanY = Math.tan(cam.fovY / 2);
  const tanX = tanY * cam.aspect;
  const toLeft = sub3(forward, scale3(right, tanX));
  const toRight = add3(forward, scale3(right, tanX));
  const toBottom = sub3(forward, scale3(up, tanY));
  const toTop = add3(forward, scale3(up, tanY));
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx = 0, sy = 0]) => add3(forward, add3(scale3(right, sx * tanX), scale3(up, sy * tanY))));
  return {
    vertices: frustumCorners(cam),
    normals: [
      forward,
      cross3(up, toLeft),
      cross3(up, toRight),
      cross3(right, toBottom),
      cross3(right, toTop),
    ],
    edges: [right, up, ...corners],
  };
}

function boxConvex(box: Box3): Convex {
  const vertices: Vec3[] = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) vertices.push(vec3(x, y, z));
    }
  }
  const axes = [vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1)];
  return { vertices, normals: axes, edges: axes };
}

/** The four corners of a face rectangle: bottom-left, bottom-right, top-right, top-left as seen from in front. */
export function planeRectCorners(r: PlaneRect): Vec3[] {
  const hw = scale3(r.right, r.width / 2);
  const hh = scale3(r.up, r.height / 2);
  return [
    sub3(sub3(r.center, hw), hh),
    sub3(add3(r.center, hw), hh),
    add3(add3(r.center, hw), hh),
    add3(sub3(r.center, hw), hh),
  ];
}

function planeRectConvex(r: PlaneRect): Convex {
  // The in-plane edge normals are not needed for completeness, but they do no harm.
  return {
    vertices: planeRectCorners(r),
    normals: [r.normal, cross3(r.normal, r.right), cross3(r.normal, r.up)],
    edges: [r.right, r.up],
  };
}

function segmentConvex(a: Vec3, b: Vec3): Convex {
  return { vertices: [a, b], normals: [], edges: [sub3(b, a)] };
}

function unit(v: Vec3): Vec3 | undefined {
  const len = Math.hypot(v.x, v.y, v.z);
  return len < 1e-12 ? undefined : scale3(v, 1 / len);
}

function project(vertices: readonly Vec3[], axis: Vec3): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of vertices) {
    const t = dot3(v, axis);
    if (t < min) min = t;
    if (t > max) max = t;
  }
  return { min, max };
}

/**
 * The separating-axis test between two convex shapes: they intersect unless some face normal of
 * either, or the cross product of an edge of each, separates their projections. The candidate
 * axes are complete for convex polytopes, flat or not, so the test is exact up to `VIEW_MARGIN`.
 */
function convexIntersect(a: Convex, b: Convex): boolean {
  const axes: Vec3[] = [...a.normals, ...b.normals];
  for (const ea of a.edges) for (const eb of b.edges) axes.push(cross3(ea, eb));
  for (const raw of axes) {
    const axis = unit(raw);
    if (axis === undefined) continue;
    const pa = project(a.vertices, axis);
    const pb = project(b.vertices, axis);
    if (pa.max < pb.min + VIEW_MARGIN || pb.max < pa.min + VIEW_MARGIN) return false;
  }
  return true;
}

/** Whether some part of the axis-aligned box lies in the view frustum. */
export function isBoxInView(cam: Camera, box: Box3): boolean {
  return convexIntersect(frustumConvex(cam), boxConvex(box));
}

/** Whether some part of the face rectangle lies in the view frustum, whichever way it faces. */
export function isPlaneRectInView(cam: Camera, r: PlaneRect): boolean {
  return convexIntersect(frustumConvex(cam), planeRectConvex(r));
}

/** Whether some part of the segment from `a` to `b` lies in the view frustum. */
export function isSegmentInView(cam: Camera, a: Vec3, b: Vec3): boolean {
  return convexIntersect(frustumConvex(cam), segmentConvex(a, b));
}

/** Whether some part of the polyline lies in the view frustum; a single point is a polyline too. */
export function isPolylineInView(cam: Camera, points: readonly Vec3[]): boolean {
  const [first] = points;
  if (first === undefined) return false;
  if (points.length === 1) return isPointInView(cam, first);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a !== undefined && b !== undefined && isSegmentInView(cam, a, b)) return true;
  }
  return false;
}

/**
 * Whether the face is turned toward a camera at `eye`: the eye lies strictly on the face's outward
 * side, so a camera in the face's plane, seeing it edge-on, does not count.
 */
export function facesCamera(face: PlaneRect, eye: Vec3): boolean {
  return dot3(sub3(eye, face.center), face.normal) > 0;
}

/** The face of a Rack: its Front_Panel side or its Rear_Panel side. */
export function rackFace(rack: RackPlacement, face: PanelFace): PlaneRect {
  return face === "front" ? rack.frontFace : rack.rearFace;
}

/** Whether the camera can show the face rectangle: it is turned toward the camera and in view. */
export function canShowFace(cam: Camera, face: PlaneRect): boolean {
  return facesCamera(face, cam.pose.position) && isPlaneRectInView(cam, face);
}

/** Whether the camera can show the given face of the Rack. */
export function canShowRackFace(cam: Camera, rack: RackPlacement, face: PanelFace): boolean {
  return canShowFace(cam, rackFace(rack, face));
}
