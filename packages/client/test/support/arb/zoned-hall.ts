// The zoned Data_Hall arbitrary of the zone-block properties (hall-polish tasks.md, task 38.5;
// design.md, Testing Strategy: Properties 2, 11, 20, and 39 to 47).
//
// `arbZonedDataHall` draws a Layout and a whole Racks_Per_Row, the `PlacementInput` of the
// hall-view zone-block properties (geometry.ts, task 23.2), built on that module's Rack_Kinds and
// Racks_Per_Row range. It differs from `arbDataHallLayout` where the block tints need it:
//
// - The Rows take their `availabilityZone` from a pool of up to 14 zone names, so that the
//   Block_Tints wrap, or null for the Regional_Block.
// - The Row positions are distinct whole numbers in any order, with gaps, so that the blocks
//   interleave; at times the zones are grouped by position instead.
// - Zone names run from 1 to 40 characters: `regional`, the `<region>-az<n>` form of
//   `simulatedZoneName`, the AWS form such as `us-east-1a`, the Azure zone numbers, and long names
//   that need the narrowing and the lowered em height of design choice 29.
// - A Row holds from 0 to Racks_Per_Row Racks, with Racks_Per_Row from 1 to 50.
import type {
  DataHall,
  DataHallId,
  EntityKey,
  EquipmentPlacement,
  Rack,
  RackId,
  Row,
  RowId,
} from "@rackwalk/contract";
import fc from "fast-check";
import {
  GEOMETRY_RACK_KINDS,
  type PlacementInput,
  RACKS_PER_ROW_DEFAULT,
  RACKS_PER_ROW_MAX,
  RACKS_PER_ROW_MIN,
  type ZoneOrder,
} from "./geometry.js";
import { CONNECTION_ID, REGION_NAME } from "./hall-state.js";

/** The most zone names in one hall's pool: one more than the Block_Tints, so the tints wrap. */
export const MAX_ZONE_POOL = 14;
/** The shortest and the longest zone name. */
export const ZONE_NAME_MIN_LENGTH = 1;
export const ZONE_NAME_MAX_LENGTH = 40;

const AWS_REGIONS = ["us-east-1", "us-west-2", "eu-west-2", "eu-central-1", "ap-southeast-1"];
const NAME_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789-WM";

/** A free-form zone name of `min` to `max` characters (default 1 to 40). */
function arbFreeName(min = ZONE_NAME_MIN_LENGTH, max = ZONE_NAME_MAX_LENGTH): fc.Arbitrary<string> {
  return fc
    .array(fc.constantFrom(...NAME_CHARS), { minLength: min, maxLength: max })
    .map((chars) => chars.join(""));
}

/** Zone names of 1 to 40 characters, in the forms that the providers and the simulation give. */
export function arbZoneName(): fc.Arbitrary<string> {
  return fc
    .oneof(
      { weight: 1, arbitrary: fc.constant("regional") },
      {
        // simulatedZoneName(region, index) = `${region}-az${index + 1}`
        weight: 3,
        arbitrary: fc
          .tuple(fc.constantFrom("sim-east", "sim-west", REGION_NAME), fc.nat({ max: 15 }))
          .map(([region, i]) => `${region}-az${i + 1}`),
      },
      {
        weight: 3,
        arbitrary: fc
          .tuple(fc.constantFrom(...AWS_REGIONS), fc.constantFrom(..."abcdef"))
          .map(([region, letter]) => `${region}${letter}`),
      },
      { weight: 1, arbitrary: fc.constantFrom("1", "2", "3") },
      // Long enough for the narrowing and, near 40 characters, the lowered em height.
      { weight: 2, arbitrary: arbFreeName(24, ZONE_NAME_MAX_LENGTH) },
      { weight: 2, arbitrary: arbFreeName() },
    )
    .filter((n) => n.length >= ZONE_NAME_MIN_LENGTH && n.length <= ZONE_NAME_MAX_LENGTH);
}

export interface ZonedDataHallOptions {
  /** The fewest Rows; default 0. */
  readonly minRows?: number;
  /** The most Rows; default 24. */
  readonly maxRows?: number;
  /** The most zone names in the pool, 0 to 14; default 14. */
  readonly maxZones?: number;
  /** A fixed Racks_Per_Row, 1 to 50; absent, drawn from 1 to 50 with 1, 20, and 50 often. */
  readonly racksPerRow?: number;
  /** The most Equipment items in one Rack; default 3. */
  readonly maxPlacementsPerRack?: number;
  /** The zone order; absent, both are drawn (interleaved more often). */
  readonly zoneOrder?: ZoneOrder;
}

interface RackSpec {
  kind: number;
  slotCount: number;
  placements: number;
}

interface RowSpec {
  /** The index into the zone pool, or null for a Row of the Regional_Block. */
  zone: number | null;
  racks: RackSpec[];
}

function buildRack(spec: RackSpec, r: number, k: number): Rack {
  const kind = GEOMETRY_RACK_KINDS[spec.kind % GEOMETRY_RACK_KINDS.length];
  if (kind === undefined) throw new Error("no Rack_Kinds");
  const count = Math.min(spec.placements, spec.slotCount);
  const placements: EquipmentPlacement[] = Array.from({ length: count }, (_, s) => ({
    entityKey: `${CONNECTION_ID}:zoned-${r + 1}-${k + 1}-${s + 1}` as EntityKey,
    equipmentKind: kind.equipmentKind,
    firstSlot: s + 1,
    slotSpan: 1,
  }));
  return {
    id: `rack-${r + 1}-${k + 1}` as RackId,
    position: k + 1,
    rackKind: kind.rackKind,
    slotCount: spec.slotCount,
    placements,
  };
}

/** The positions sorted so that the Rows of each zone are adjacent, in first-seen zone order. */
function groupedPositions(zones: readonly (string | null)[], positions: number[]): number[] {
  const sorted = [...positions].sort((a, b) => a - b);
  const first = new Map<string | null, number>();
  zones.forEach((z, i) => {
    if (!first.has(z)) first.set(z, i);
  });
  const order = zones
    .map((z, i) => ({ i, group: first.get(z) ?? 0 }))
    .sort((a, b) => a.group - b.group || a.i - b.i);
  const result = new Array<number>(zones.length);
  order.forEach(({ i }, rank) => {
    result[i] = sorted[rank] ?? rank + 1;
  });
  return result;
}

/**
 * A zoned Layout and a Racks_Per_Row that every Row fits within. Row, Rack, and entity identifiers
 * are unique; Row positions are distinct whole numbers from 1; Rack positions count from 1.
 */
export function arbZonedDataHall(options: ZonedDataHallOptions = {}): fc.Arbitrary<PlacementInput> {
  const minRows = options.minRows ?? 0;
  const maxRows = Math.max(minRows, options.maxRows ?? 24);
  const maxZones = Math.max(0, Math.min(MAX_ZONE_POOL, options.maxZones ?? MAX_ZONE_POOL));
  const racksPerRow =
    options.racksPerRow === undefined
      ? fc.oneof(
          fc.constantFrom(RACKS_PER_ROW_MIN, RACKS_PER_ROW_DEFAULT, RACKS_PER_ROW_MAX),
          fc.integer({ min: RACKS_PER_ROW_MIN, max: RACKS_PER_ROW_MAX }),
        )
      : fc.constant(
          Math.max(RACKS_PER_ROW_MIN, Math.min(RACKS_PER_ROW_MAX, Math.floor(options.racksPerRow))),
        );
  const rackSpec: fc.Arbitrary<RackSpec> = fc.record({
    kind: fc.nat({ max: GEOMETRY_RACK_KINDS.length - 1 }),
    slotCount: fc.oneof(fc.constantFrom(20, 40, 1, 48), fc.integer({ min: 1, max: 48 })),
    placements: fc.nat({ max: options.maxPlacementsPerRack ?? 3 }),
  });
  return fc
    .record({
      // `size: "max"` so that pools near 14 names, which make the tints wrap, are common.
      pool: fc.uniqueArray(arbZoneName(), { maxLength: maxZones, size: "max" }),
      racksPerRow,
      zoneOrder:
        options.zoneOrder === undefined
          ? fc.constantFrom<ZoneOrder>("interleaved", "interleaved", "grouped")
          : fc.constant(options.zoneOrder),
      rowCount: fc.integer({ min: minRows, max: maxRows }),
    })
    .chain(({ pool, racksPerRow, zoneOrder, rowCount }) => {
      const zone: fc.Arbitrary<number | null> =
        pool.length === 0
          ? fc.constant(null)
          : fc.option(fc.nat({ max: pool.length - 1 }), { freq: 4, nil: null });
      // Lengths 0 and Racks_Per_Row often, any length between otherwise.
      const length = fc.oneof(
        fc.constantFrom(0, racksPerRow),
        fc.integer({ min: 0, max: racksPerRow }),
      );
      const row: fc.Arbitrary<RowSpec> = length.chain((n) =>
        fc.record({
          zone,
          racks: fc.array(rackSpec, { minLength: n, maxLength: n }),
        }),
      );
      const candidates = Array.from({ length: rowCount * 2 }, (_, i) => i + 1);
      return fc
        .record({
          rows: fc.array(row, { minLength: rowCount, maxLength: rowCount }),
          positions: fc.shuffledSubarray(candidates, { minLength: rowCount, maxLength: rowCount }),
          // At times the zoned Rows cycle through the pool, so that every pool name is used and
          // a pool of 14 wraps the tints.
          cycle: fc.boolean(),
        })
        .map(({ rows, positions, cycle }): PlacementInput => {
          const zones = rows.map((r, i) =>
            r.zone === null ? null : (pool[cycle ? i % pool.length : r.zone] ?? null),
          );
          const order = zoneOrder === "grouped" ? groupedPositions(zones, positions) : positions;
          const built: Row[] = rows.map((spec, r) => ({
            id: `row-${r + 1}` as RowId,
            position: order[r] ?? r + 1,
            availabilityZone: zones[r] ?? null,
            racks: spec.racks.map((rack, k) => buildRack(rack, r, k)),
          }));
          const dataHall: DataHall = {
            id: `${CONNECTION_ID}:${REGION_NAME}` as DataHallId,
            connectionId: CONNECTION_ID,
            regionName: REGION_NAME,
            rows: built,
          };
          return { dataHall, racksPerRow };
        });
    });
}
