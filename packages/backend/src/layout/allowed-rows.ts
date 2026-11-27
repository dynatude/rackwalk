// The allowed Rows of an entity (hall-model Introduction; Req 3.4, 3.5, 3.26 to 3.28; design
// choice 10; decisions.md items 22 and 23). Pure functions, no I/O.
//
// The allowed Rows of an entity are the Rows of its Data_Hall assigned to the entity's
// Availability_Zone (Req 3.4, 3.5, 3.26) or, for an entity that belongs to no single
// Availability_Zone, the Rows that the row placement of its Equipment_Kind gives:
// `rows-without-availability-zone`, the default, gives the Rows that hold no Availability_Zone
// (Req 3.28), and `rows-of-availability-zones` gives the Rows assigned to any of the Data_Hall's
// Availability_Zones (Req 3.27). The rule depends on the entity's kind, Region, and
// Availability_Zone only, so a changed relationship or Link never changes it (decisions.md item 22).
// An entity without Equipment, of a kind that no Equipment_Kind represents or that no enabled
// declaration declares, has no place in the Layout and no allowed Row.
//
// The Layout_Mapper (tasks 6.2 and 6.3) and the property tests share `isAllowedRow` and
// `isRowAllowedBy`, so both read one definition. When the mapper must add a Row for an entity,
// `newRowAvailabilityZone` gives the Availability_Zone of that Row, or null for a Row that holds
// none; the new Row is then an allowed Row of the entity.
//
// Choices where the requirements are silent:
// - The Data_Hall's Availability_Zones are those that the Inventory lists for the Data_Hall's
//   Region, which include the Availability_Zone of every entity (Req 2.10). A Row that a
//   Previous_Layout assigns to an Availability_Zone that the Inventory no longer lists is not a Row
//   of the Data_Hall's Availability_Zones, so `rows-of-availability-zones` Equipment there moves to
//   an allowed Row (Req 3.14).
// - In a Data_Hall whose Region has no Availability_Zone, no Row of an Availability_Zone can exist,
//   and Req 3.10 still needs a place for every Equipment item. `rows-of-availability-zones`
//   Equipment there takes the Rows that hold no Availability_Zone, as the default placement does.
// - A new Row for `rows-of-availability-zones` Equipment is assigned to the first of the
//   Data_Hall's Availability_Zones in code-unit order of their names, so the choice does not depend
//   on the order of the Inventory (Req 3.11).
// - An entity of a kind with Equipment whose `availabilityZone` is absent counts as belonging to no
//   single Availability_Zone, as `"none"` does. The contract gives such an entity `"none"` or an
//   Availability_Zone (Req 9.12), so this only makes the rule total.
import type { Entity, Inventory, Row } from "@rackwalk/contract";
import type { ExtensionRegistry, ResolvedEquipmentKind } from "../extensions/registry.js";

/** The value of `availabilityZone` for an entity that belongs to no single Availability_Zone. */
const NO_ZONE = "none";

/** Ascending order of UTF-16 code units, which does not depend on the locale. */
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

/** The parts of an entity that its allowed Rows depend on. */
export type PlacedEntity = Pick<Entity, "kind" | "region" | "availabilityZone">;

/** The part of a Row that decides whether it is an allowed Row: its Availability_Zone or none. */
export type RowZone = Pick<Row, "availabilityZone">;

/** The parts of a Data_Hall that the allowed Rows of its entities depend on. */
export interface HallRows<R extends RowZone = RowZone> {
  /** The Region of the Data_Hall. */
  readonly regionName: string;
  /**
   * The names of the Availability_Zones of the Data_Hall, as `dataHallAvailabilityZones` gives
   * them from the Inventory. The order has no effect.
   */
  readonly availabilityZones: readonly string[];
  /** The Rows of the Data_Hall, each assigned to one Availability_Zone or to none. */
  readonly rows: readonly R[];
}

/** The rule that gives the allowed Rows of one entity within its Data_Hall. */
export type AllowedRowsRule =
  /** The Rows assigned to the entity's Availability_Zone (Req 3.4, 3.5, 3.26). */
  | { readonly type: "availability-zone"; readonly availabilityZone: string }
  /** The Rows assigned to one of the Data_Hall's Availability_Zones, one or more (Req 3.27). */
  | {
      readonly type: "rows-of-availability-zones";
      readonly availabilityZones: readonly [string, ...string[]];
    }
  /** The Rows that hold no Availability_Zone (Req 3.28). */
  | { readonly type: "rows-without-availability-zone" };

// ---------------------------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------------------------

/**
 * The names of the Availability_Zones that the Inventory lists for a Region, each once, in
 * code-unit order. The Inventory lists the Availability_Zone of every entity (Req 2.10).
 */
export function dataHallAvailabilityZones(
  inventory: Pick<Inventory, "availabilityZones">,
  regionName: string,
): string[] {
  const names = new Set<string>();
  for (const zone of inventory.availabilityZones) {
    if (zone.region === regionName) {
      names.add(zone.name);
    }
  }
  return [...names].sort(compareCodeUnits);
}

/**
 * The Equipment_Kind that represents the entity's kind, or undefined for an entity without
 * Equipment: of a kind that no Equipment_Kind represents or that no enabled declaration declares.
 */
export function equipmentKindOf(
  entity: Pick<Entity, "kind">,
  registry: Pick<ExtensionRegistry, "kind">,
): ResolvedEquipmentKind | undefined {
  const entityKind = registry.kind(entity.kind);
  if (entityKind?.category !== "entity" || entityKind.equipmentKind === undefined) {
    return undefined;
  }
  const equipmentKind = registry.kind(entityKind.equipmentKind);
  return equipmentKind?.category === "equipment" ? equipmentKind : undefined;
}

/**
 * The rule that gives the allowed Rows of an entity in its Data_Hall, or undefined for an entity
 * without Equipment, which has no place in the Layout.
 *
 * @param availabilityZones The Availability_Zones of the entity's Data_Hall, as
 *   `dataHallAvailabilityZones` gives them; the rule keeps a reference, not a copy.
 */
export function allowedRowsRuleOf(
  entity: Pick<Entity, "kind" | "availabilityZone">,
  registry: Pick<ExtensionRegistry, "kind">,
  availabilityZones: readonly string[],
): AllowedRowsRule | undefined {
  const equipmentKind = equipmentKindOf(entity, registry);
  if (equipmentKind === undefined) {
    return undefined;
  }
  const zone = entity.availabilityZone;
  if (zone !== undefined && zone !== NO_ZONE) {
    return { type: "availability-zone", availabilityZone: zone };
  }
  if (equipmentKind.rowPlacement === "rows-of-availability-zones" && availabilityZones.length > 0) {
    return {
      type: "rows-of-availability-zones",
      availabilityZones: availabilityZones as readonly [string, ...string[]],
    };
  }
  return { type: "rows-without-availability-zone" };
}

/** Whether a Row is an allowed Row under the rule. */
export function isRowAllowedBy(rule: AllowedRowsRule, row: RowZone): boolean {
  switch (rule.type) {
    case "availability-zone":
      return row.availabilityZone === rule.availabilityZone;
    case "rows-of-availability-zones":
      return row.availabilityZone !== null && rule.availabilityZones.includes(row.availabilityZone);
    case "rows-without-availability-zone":
      return row.availabilityZone === null;
  }
}

/**
 * The Availability_Zone of a Row that the Layout_Mapper adds for an entity under the rule, or null
 * for a Row that holds no Availability_Zone. The Row is an allowed Row under the rule.
 */
export function newRowAvailabilityZone(rule: AllowedRowsRule): string | null {
  switch (rule.type) {
    case "availability-zone":
      return rule.availabilityZone;
    case "rows-of-availability-zones": {
      const [first, ...rest] = rule.availabilityZones;
      return rest.reduce(
        (least, zone) => (compareCodeUnits(zone, least) < 0 ? zone : least),
        first,
      );
    }
    case "rows-without-availability-zone":
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Allowed Rows of an entity in a Data_Hall
// ---------------------------------------------------------------------------------------------

/**
 * The allowed Rows of an entity among the Rows of a Data_Hall, in the order of `hall.rows`. Empty
 * for an entity without Equipment and for a Data_Hall of another Region. The caller passes a
 * Data_Hall of the entity's Cloud_Connection.
 */
export function allowedRows<R extends RowZone>(
  entity: PlacedEntity,
  registry: Pick<ExtensionRegistry, "kind">,
  hall: HallRows<R>,
): R[] {
  if (entity.region !== hall.regionName) {
    return [];
  }
  const rule = allowedRowsRuleOf(entity, registry, hall.availabilityZones);
  return rule === undefined ? [] : hall.rows.filter((row) => isRowAllowedBy(rule, row));
}

/**
 * Whether a Row of a Data_Hall is an allowed Row of an entity: false for an entity without
 * Equipment and for a Data_Hall of another Region. The caller passes a Data_Hall of the entity's
 * Cloud_Connection.
 */
export function isAllowedRow(
  entity: PlacedEntity,
  registry: Pick<ExtensionRegistry, "kind">,
  hall: Omit<HallRows, "rows">,
  row: RowZone,
): boolean {
  if (entity.region !== hall.regionName) {
    return false;
  }
  const rule = allowedRowsRuleOf(entity, registry, hall.availabilityZones);
  return rule !== undefined && isRowAllowedBy(rule, row);
}
