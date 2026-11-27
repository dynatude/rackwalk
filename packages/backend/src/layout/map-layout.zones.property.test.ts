// Feature: hall-model, Property 10: Zone containment.
// For all Inventories and enabled Extension_Declarations, the Equipment of each entity is placed in
// one of the entity's allowed Rows (the Rows of the entity's Availability_Zone, or the
// Extension-declared Rows, or a Row holding no Availability_Zone for multi-zone Extension
// Equipment), and no Row holds the Equipment of more than one Availability_Zone.
//
// **Validates: Requirements 3.2, 3.4, 3.5, 3.26, 3.27, 3.28**
//
// The cases come from `arbLayoutInput` (task 6.4), for the fixture registry two times in three and
// otherwise for a registry of `arbInventoryRegistry`: the fixture registry again, the
// Compute_Extension alone, a generated declaration set, or no Extension. The fixture registry holds
// both row placements of design choice 10: Fixture_Appliance_Unit takes the default
// `rows-without-availability-zone` and Fixture_Resource_Unit declares `rows-of-availability-zones`.
// The Previous_Layout comes from earlier mappings with `mapLayout` or is hand-built. Between its
// states, entities move to another Availability_Zone, to `"none"`, or to a new Availability_Zone,
// and Availability_Zones stop being reported, so the Previous_Layout holds Equipment in Rows outside
// the entities' allowed Rows (`changes.outOfZone`). Some inputs carry a Layout_Definition, whose
// valid entries apply and whose other entries, `out-of-zone` entries among them, the mapper skips.
// The other inputs carry none.
//
// The oracle reads the allowed Rows from the requirements text (Introduction; Req 3.4, 3.5, 3.26
// to 3.28; design choice 10), not from allowed-rows.ts. It reads each entity's Equipment_Kind and
// that kind's row placement from the enabled Extension_Declarations themselves:
// - a Host's allowed Rows are the Rows assigned to its Availability_Zone (Req 3.4), a VM's likewise
//   (Req 3.5), and an Extension entity's that belongs to one Availability_Zone likewise (Req 3.26);
// - for an Extension entity of no single Availability_Zone whose Equipment_Kind declares
//   `rows-of-availability-zones`, they are the Rows assigned to one of the Data_Hall's
//   Availability_Zones (Req 3.27);
// - for one whose Equipment_Kind declares no Rows, they are the Rows that hold no
//   Availability_Zone (Req 3.28).
// It adopts the choices that allowed-rows.ts records where the requirements are silent: the
// Data_Hall's Availability_Zones are those that the Inventory lists for its Region; in a Data_Hall
// without Availability_Zones, `rows-of-availability-zones` Equipment takes the Rows that hold no
// Availability_Zone; and an entity with Equipment without `availabilityZone` counts as `"none"`.
//
// For every Data_Hall of the mapped Layout the test checks that
// (a) every placement names an entity of the Inventory, of the Data_Hall's Region, of a kind with a
//     declared Equipment_Kind, and lies in a Row that the oracle allows for that entity;
// (b) the Equipment of the entities that belong to one Availability_Zone in each Row is of one
//     Availability_Zone at most (Req 3.2); and
// (c) `isAllowedRow`, which the mapper and the arbitraries share, agrees with the oracle for every
//     entity with Equipment of the Data_Hall and every Row of it, so a divergence shows even where
//     no placement exercises it.
// Counters at the end show that each rule, Rows shared by zoned Equipment and
// `rows-of-availability-zones` Equipment, Equipment that left a Row outside its allowed Rows, and
// `out-of-zone` Layout_Definition entries occurred.
import {
  COMPUTE_KINDS,
  type DataHall,
  type Entity,
  type EntityKey,
  type KindName,
  type Layout,
  type Row,
  type RowPlacement,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbInventoryRegistry,
  COMPUTE_REGISTRY,
  EMPTY_REGISTRY,
  FIXTURE_REGISTRY,
} from "../../test/support/arb/inventory.js";
import { arbLayoutInput, type LayoutInputCase } from "../../test/support/arb/layout.js";
import type { ResolvedDeclaration } from "../extensions/registry.js";
import { isAllowedRow } from "./allowed-rows.js";
import { mapLayout } from "./map-layout.js";

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/** The value of `availabilityZone` for an entity that belongs to no single Availability_Zone. */
const NO_ZONE = "none";

/** The row placement of an Equipment_Kind that declares none (design choice 10). */
const NO_ROWS_DECLARED: RowPlacement = "rows-without-availability-zone";

/** An entity kind's Equipment_Kind as an Extension_Declaration declares it. */
interface DeclaredEquipment {
  readonly name: KindName;
  readonly rowPlacement: RowPlacement;
}

/** The criterion of Requirement 3 that gives an entity's allowed Rows, with what it depends on. */
type ExpectedRule =
  /** The Rows assigned to the entity's Availability_Zone: Hosts, VMs, and zoned Extension entities. */
  | { readonly criterion: "3.4" | "3.5" | "3.26"; readonly availabilityZone: string }
  /** The Rows of the Data_Hall's Availability_Zones, or of none where the Data_Hall has none. */
  | { readonly criterion: "3.27"; readonly hallZones: ReadonlySet<string> }
  /** The Rows that hold no Availability_Zone. */
  | { readonly criterion: "3.28" };

/** The Equipment_Kind of each entity kind, read from the declarations' own Equipment_Kinds. */
function declaredEquipmentOf(
  declarations: readonly ResolvedDeclaration[],
): Map<KindName, DeclaredEquipment> {
  const byEntityKind = new Map<KindName, DeclaredEquipment>();
  for (const { declaration } of declarations) {
    for (const equipment of declaration.equipmentKinds) {
      byEntityKind.set(equipment.entityKind, {
        name: equipment.name,
        rowPlacement: equipment.rowPlacement ?? NO_ROWS_DECLARED,
      });
    }
  }
  return byEntityKind;
}

/** The Availability_Zones that the Inventory lists for the Region (Req 2.10). */
function hallZonesOf(
  availabilityZones: readonly { readonly name: string; readonly region: string }[],
  regionName: string,
): Set<string> {
  return new Set(
    availabilityZones.filter(({ region }) => region === regionName).map(({ name }) => name),
  );
}

function expectedRule(
  entity: Entity,
  equipment: DeclaredEquipment,
  hallZones: ReadonlySet<string>,
): ExpectedRule {
  const zone = entity.availabilityZone;
  if (zone !== undefined && zone !== NO_ZONE) {
    const criterion =
      entity.kind === COMPUTE_KINDS.host
        ? "3.4"
        : entity.kind === COMPUTE_KINDS.vm
          ? "3.5"
          : "3.26";
    return { criterion, availabilityZone: zone };
  }
  return equipment.rowPlacement === "rows-of-availability-zones"
    ? { criterion: "3.27", hallZones }
    : { criterion: "3.28" };
}

function oracleAllows(rule: ExpectedRule, row: Pick<Row, "availabilityZone">): boolean {
  switch (rule.criterion) {
    case "3.4":
    case "3.5":
    case "3.26":
      return row.availabilityZone === rule.availabilityZone;
    case "3.27":
      return rule.hallZones.size === 0
        ? row.availabilityZone === null
        : row.availabilityZone !== null && rule.hallZones.has(row.availabilityZone);
    case "3.28":
      return row.availabilityZone === null;
  }
}

function describeRule(rule: ExpectedRule): string {
  switch (rule.criterion) {
    case "3.4":
    case "3.5":
    case "3.26":
      return `a Row of Availability_Zone ${rule.availabilityZone}`;
    case "3.27":
      return rule.hallZones.size === 0
        ? "a Row of no Availability_Zone, the Data_Hall having none"
        : `a Row of one of ${[...rule.hallZones].sort().join(", ")}`;
    case "3.28":
      return "a Row of no Availability_Zone";
  }
}

function zoneText(availabilityZone: string | null): string {
  return availabilityZone === null
    ? "no Availability_Zone"
    : `Availability_Zone ${availabilityZone}`;
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** What the generated cases held, so that the test can tell that its edge cases occurred. */
interface Seen {
  /** Placements by the criterion that gives their allowed Rows. */
  readonly placed: Record<ExpectedRule["criterion"], number>;
  /** `rows-of-availability-zones` placements in a Row of an Availability_Zone. */
  declaredRowsInZonedRow: number;
  /** Rows of an Availability_Zone holding zoned Equipment and `rows-of-availability-zones` Equipment. */
  sharedRows: number;
  /** Entities that the Previous_Layout holds outside their allowed Rows and the mapping places. */
  movedOutOfZone: number;
  /** `out-of-zone` entries of the Layout_Definitions. */
  outOfZoneEntries: number;
  /** Cases whose Previous_Layout comes from earlier mappings and holds Equipment. */
  mappedHistories: number;
  /** Cases of a generated declaration set with at least one placement. */
  generatedRegistryPlacements: number;
}

function newSeen(): Seen {
  return {
    placed: { "3.4": 0, "3.5": 0, "3.26": 0, "3.27": 0, "3.28": 0 },
    declaredRowsInZonedRow: 0,
    sharedRows: 0,
    movedOutOfZone: 0,
    outOfZoneEntries: 0,
    mappedHistories: 0,
    generatedRegistryPlacements: 0,
  };
}

/** Checks (a) and (b) for one Data_Hall and returns the placed entity keys. */
function checkPlacements(
  hall: DataHall,
  entities: ReadonlyMap<EntityKey, Entity>,
  equipmentOf: ReadonlyMap<KindName, DeclaredEquipment>,
  hallZones: ReadonlySet<string>,
  violations: string[],
  seen: Seen,
): EntityKey[] {
  const placedKeys: EntityKey[] = [];
  for (const row of hall.rows) {
    const zonesHeld = new Set<string>();
    let holdsDeclaredRows = false;
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        placedKeys.push(placement.entityKey);
        const where = `${placement.entityKey} in Row ${row.id} (${zoneText(row.availabilityZone)})`;
        const entity = entities.get(placement.entityKey);
        if (entity === undefined) {
          violations.push(`${where}: no entity of the Inventory`);
          continue;
        }
        if (entity.region !== hall.regionName) {
          violations.push(`${where}: an entity of Region ${entity.region}`);
          continue;
        }
        const equipment = equipmentOf.get(entity.kind);
        if (equipment === undefined) {
          violations.push(`${where}: ${entity.kind} has no declared Equipment_Kind`);
          continue;
        }
        const rule = expectedRule(entity, equipment, hallZones);
        // (a) The Row is one of the entity's allowed Rows.
        if (!oracleAllows(rule, row)) {
          violations.push(
            `${where}: ${entity.kind} of ${zoneText(entity.availabilityZone ?? null)} belongs in ` +
              `${describeRule(rule)} (Req ${rule.criterion})`,
          );
        }
        seen.placed[rule.criterion] += 1;
        if (rule.criterion === "3.27") {
          holdsDeclaredRows = true;
          if (row.availabilityZone !== null) {
            seen.declaredRowsInZonedRow += 1;
          }
        } else if (rule.criterion !== "3.28") {
          zonesHeld.add(rule.availabilityZone);
        }
      }
    }
    // (b) No Row holds the Equipment of more than one Availability_Zone (Req 3.2).
    if (zonesHeld.size > 1) {
      violations.push(
        `Row ${row.id} holds the Equipment of ${[...zonesHeld].sort().join(", ")} (Req 3.2)`,
      );
    }
    if (zonesHeld.size > 0 && holdsDeclaredRows) {
      seen.sharedRows += 1;
    }
  }
  return placedKeys;
}

/** Check (c): `isAllowedRow` agrees with the oracle for every entity with Equipment and every Row. */
function checkSharedRule(
  c: LayoutInputCase,
  hall: DataHall,
  entities: ReadonlyMap<EntityKey, Entity>,
  equipmentOf: ReadonlyMap<KindName, DeclaredEquipment>,
  hallZones: ReadonlySet<string>,
  violations: string[],
): void {
  const hallRows = { regionName: hall.regionName, availabilityZones: [...hallZones] };
  for (const entity of entities.values()) {
    const equipment = equipmentOf.get(entity.kind);
    if (entity.region !== hall.regionName || equipment === undefined) {
      continue;
    }
    const rule = expectedRule(entity, equipment, hallZones);
    for (const row of hall.rows) {
      const shared = isAllowedRow(entity, c.registry, hallRows, row);
      if (shared !== oracleAllows(rule, row)) {
        violations.push(
          `isAllowedRow(${entity.key}, Row ${row.id} of ${zoneText(row.availabilityZone)}) is ` +
            `${shared}, the requirements give ${!shared} (Req ${rule.criterion})`,
        );
      }
    }
  }
}

/** The violations of Property 10 in the Layout that `mapLayout` gave for the case. */
function zoneViolations(c: LayoutInputCase, layout: Layout, seen: Seen): string[] {
  const { inventory, declarations } = c.input;
  const equipmentOf = declaredEquipmentOf(declarations);
  // The first entity of a repeated key, as the mapper maps it.
  const entities = new Map<EntityKey, Entity>();
  for (const entity of inventory.entities) {
    if (!entities.has(entity.key)) {
      entities.set(entity.key, entity);
    }
  }

  const violations: string[] = [];
  const placed = new Set<EntityKey>();
  for (const hall of layout.dataHalls) {
    const hallZones = hallZonesOf(inventory.availabilityZones, hall.regionName);
    for (const key of checkPlacements(hall, entities, equipmentOf, hallZones, violations, seen)) {
      placed.add(key);
    }
    checkSharedRule(c, hall, entities, equipmentOf, hallZones, violations);
  }

  seen.movedOutOfZone += c.previous.changes.outOfZone.filter((key) => placed.has(key)).length;
  seen.outOfZoneEntries +=
    c.definition?.entries.filter(({ label }) => label === "out-of-zone").length ?? 0;
  if (c.previous.source === "mapper" && c.input.previousLayout.dataHalls.length > 0) {
    seen.mappedHistories += 1;
  }
  const generated =
    c.registry !== FIXTURE_REGISTRY &&
    c.registry !== COMPUTE_REGISTRY &&
    c.registry !== EMPTY_REGISTRY;
  if (generated && placed.size > 0) {
    seen.generatedRegistryPlacements += 1;
  }
  return violations;
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

/**
 * The input of one mapping: a registry, a Previous_Layout from earlier mappings with `mapLayout` or
 * hand-built, and a Layout_Definition or none. `arbLayoutInput` gives a Layout_Definition two times
 * in three where it may give one, so about four inputs in nine carry one.
 */
const arbCase: fc.Arbitrary<LayoutInputCase> = fc
  .record({
    registry: fc.oneof(
      { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 2 },
      { arbitrary: arbInventoryRegistry, weight: 1 },
    ),
    fromMappings: fc.boolean(),
    withDefinition: fc.oneof(
      { arbitrary: fc.constant(true), weight: 2 },
      { arbitrary: fc.constant(false), weight: 1 },
    ),
  })
  .chain(({ registry, fromMappings, withDefinition }) =>
    arbLayoutInput({
      registry,
      layoutDefinition: withDefinition,
      ...(fromMappings ? { mapper: mapLayout } : {}),
    }),
  );

describe("Feature: hall-model, Property 10: Zone containment", () => {
  it("places the Equipment of each entity in one of its allowed Rows, and no Row holds the Equipment of more than one Availability_Zone", () => {
    const seen = newSeen();
    fc.assert(
      fc.property(arbCase, (c) => {
        const { layout } = mapLayout(c.input);
        expect(zoneViolations(c, layout, seen)).toEqual([]);
      }),
      { numRuns: 200 },
    );

    // The edge cases occurred, so the checks above were not vacuous.
    expect(seen.placed["3.4"], "Host_Servers placed").toBeGreaterThan(0);
    expect(seen.placed["3.5"], "VM_Servers placed").toBeGreaterThan(0);
    expect(seen.placed["3.26"], "zoned Extension Equipment placed").toBeGreaterThan(0);
    expect(seen.placed["3.27"], "rows-of-availability-zones Equipment placed").toBeGreaterThan(0);
    expect(seen.placed["3.28"], "multi-zone Equipment of the default placed").toBeGreaterThan(0);
    expect(
      seen.declaredRowsInZonedRow,
      "rows-of-availability-zones Equipment in a Row of an Availability_Zone",
    ).toBeGreaterThan(0);
    expect(
      seen.sharedRows,
      "Rows shared with rows-of-availability-zones Equipment",
    ).toBeGreaterThan(0);
    expect(
      seen.movedOutOfZone,
      "Equipment that left a Row outside its allowed Rows",
    ).toBeGreaterThan(0);
    expect(seen.outOfZoneEntries, "out-of-zone Layout_Definition entries").toBeGreaterThan(0);
    expect(seen.mappedHistories, "Previous_Layouts from earlier mappings").toBeGreaterThan(0);
    expect(
      seen.generatedRegistryPlacements,
      "placements under generated declaration sets",
    ).toBeGreaterThan(0);
  });
});
