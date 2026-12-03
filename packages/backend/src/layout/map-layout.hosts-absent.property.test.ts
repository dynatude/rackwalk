// Feature: hall-model, Property 37: Host_Racks are left out while no Host is reported.
// For all inputs with `hostsAbsent` set, the Layout holds no Host_Rack and no Row that would hold
// only Host_Racks, and every other Rack and Equipment item keeps its position from the
// Previous_Layout.
//
// **Validates: Requirements 3.35**
//
// (tasks.md, task 6.15; design.md, "Layout_Mapper (pure)" and design choice 5.)
//
// The inputs come from the Layout arbitraries (task 6.4) with the Previous_Layout built by earlier
// mappings with `mapLayout` with Hosts present, three times in four kept to the cases whose
// Previous_Layout holds a Host_Rack, so that Host_Racks exist before the flag is set. The current
// mapping sets `hostsAbsent`. Three times in four its Inventory
// is that of the case without its Hosts, removed with their Components, the Links of those
// Components, and the relationships that name them, as the full refresh that sets the flag reports
// them (`withoutEntities`). One time in four the Hosts stay in the Inventory: the mapper is a pure
// function of the flag, whatever the State_Sync would set (as in Property 11), and Host_Servers
// then have no Rack_Kind that can hold them.
//
// 1. Without a Layout_Definition. The Layout holds no Host_Rack, no Host_Server, and no Row without
//    a Rack. For each Data_Hall of the Previous_Layout whose Region the Inventory lists, the test
//    works out from the input which Rows, Racks, and placements stay:
//    - The Racks of a Row that stay are those of a declared Rack_Kind other than Host_Rack, at a
//      position within the Racks_Per_Row in effect (Req 3.23; Req 9.19). A Row without such a Rack,
//      as a Row that held only Host_Racks, is not in the Layout. Every other Row keeps its
//      identifier, position, and Availability_Zone, and each of its staying Racks keeps its
//      identifier, Row, position, and Rack_Kind.
//    - A placement in a staying Rack keeps its Rack and Rack_Slots where the Inventory holds its
//      entity in the Data_Hall's Region with the same Equipment_Kind and height, the Rack_Kind holds
//      the Equipment_Kind, the Equipment lies within the number of Rack_Slots in effect (Req 3.23),
//      and the Row is an allowed Row of the entity (Req 3.12, 3.14).
// 2. With a Layout_Definition two times in three (`arbLayoutInput`). The Layout holds no Host_Rack,
//    including the Host_Racks that the Layout_Definition lists, and no Row without a Rack other than
//    a listed Row that lists no Rack, which stays (administration Requirement 3, criterion 20). The
//    Data_Halls that the Layout_Definition does not name keep their Rows, Racks, and placements as
//    in 1. In the named Data_Hall, criteria 21, 27, and 28 of the exceptions apply, so there the
//    test checks only that each Row or Rack identifier of the Previous_Layout that the Layout holds
//    still names a Row at the same position, or a Rack at the same position of the same Row with
//    the same Rack_Kind; Property 12 (task 6.9) checks the rest of those exceptions.
import {
  COMPUTE_KINDS,
  type DataHall,
  type DataHallId,
  type Entity,
  type EntityKey,
  type EquipmentPlacement,
  type Layout,
  type Rack,
  type Row,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { COMPUTE_REGISTRY, FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  arbPreviousLayout,
  type LayoutDefinitionCase,
  type LayoutMapperInput,
  placementsIn,
  withoutEntities,
} from "../../test/support/arb/layout.js";
import { dataHallId } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { dataHallAvailabilityZones, equipmentKindOf, isAllowedRow } from "./allowed-rows.js";
import { mapLayout } from "./map-layout.js";
import { slotCountIn } from "./options.js";

const NUM_RUNS = 200;

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

/** Both registries declare Host_Rack; the fixture one adds Rack_Kinds that stand first and last. */
const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: fc.constant(COMPUTE_REGISTRY), weight: 1 },
);

/** Whether the Hosts stay in the Inventory while the flag is set: one time in four. */
const arbKeepHosts: fc.Arbitrary<boolean> = fc.oneof(
  { arbitrary: fc.constant(false), weight: 3 },
  { arbitrary: fc.constant(true), weight: 1 },
);

interface HostsAbsentCase {
  readonly registry: ExtensionRegistry;
  /** The input of the current mapping, with `hostsAbsent` set. */
  readonly input: LayoutMapperInput;
  readonly definition: LayoutDefinitionCase | undefined;
}

/** The input with `hostsAbsent` set and, unless `keepHosts`, without the Inventory's Hosts. */
function withHostsAbsent(input: LayoutMapperInput, keepHosts: boolean): LayoutMapperInput {
  const hosts = new Set<EntityKey>(
    input.inventory.entities
      .filter(({ kind }) => kind === COMPUTE_KINDS.host)
      .map(({ key }) => key),
  );
  return {
    ...input,
    inventory: keepHosts ? input.inventory : withoutEntities(input.inventory, hosts),
    hostsAbsent: true,
  };
}

/** Whether a Layout holds a Host_Rack. */
function holdsHostRack(layout: Layout): boolean {
  return layout.dataHalls.some(({ rows }) =>
    rows.some(({ racks }) => racks.some(({ rackKind }) => rackKind === COMPUTE_KINDS.hostRack)),
  );
}

/**
 * Cases of `arb` whose Previous_Layout holds a Host_Rack three times in four, and any case
 * otherwise, since the arbitraries alone give a Host_Rack in about one Previous_Layout in five.
 */
function mostlyWithHostRacks<T extends { readonly input: LayoutMapperInput }>(
  arb: fc.Arbitrary<T>,
): fc.Arbitrary<T> {
  return fc.oneof(
    { arbitrary: arb.filter(({ input }) => holdsHostRack(input.previousLayout)), weight: 3 },
    { arbitrary: arb, weight: 1 },
  );
}

/** Inputs without a Layout_Definition. */
const arbCaseWithoutDefinition: fc.Arbitrary<HostsAbsentCase> = arbRegistry.chain((registry) =>
  fc
    .record({
      previous: mostlyWithHostRacks(arbPreviousLayout(mapLayout, { registry })),
      keepHosts: arbKeepHosts,
    })
    .map(
      ({ previous, keepHosts }): HostsAbsentCase => ({
        registry,
        input: withHostsAbsent(previous.input, keepHosts),
        definition: undefined,
      }),
    ),
);

/** Inputs with a Layout_Definition of one Data_Hall two times in three. */
const arbCaseWithDefinition: fc.Arbitrary<HostsAbsentCase> = arbRegistry.chain((registry) =>
  fc
    .record({
      layoutCase: mostlyWithHostRacks(arbLayoutInput({ mapper: mapLayout, registry })),
      keepHosts: arbKeepHosts,
    })
    .map(
      ({ layoutCase, keepHosts }): HostsAbsentCase => ({
        registry,
        input: withHostsAbsent(layoutCase.input, keepHosts),
        definition: layoutCase.definition,
      }),
    ),
);

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/** How often a run met the situations that the property is about, so it is not vacuous. */
interface Coverage {
  /** Cases whose Previous_Layout holds a Host_Rack in a Data_Hall that the test checks fully. */
  hostRackCases: number;
  /** Rows of the Previous_Layout that held only Host_Racks and are left out. */
  hostOnlyRows: number;
  /** Rows of the Previous_Layout that held Host_Racks and other Racks, and stay. */
  mixedRows: number;
  /** Racks other than Host_Racks that kept their positions. */
  keptRacks: number;
  /** Placements that kept their Rack_Slots. */
  keptPlacements: number;
}

function emptyCoverage(): Coverage {
  return { hostRackCases: 0, hostOnlyRows: 0, mixedRows: 0, keptRacks: 0, keptPlacements: 0 };
}

/** The Data_Hall that the Layout_Definition names, where it is of the input's Cloud_Connection. */
function definedHallOf(c: HostsAbsentCase): DataHallId | undefined {
  const definition = c.definition?.layoutDefinition;
  return definition === undefined || definition.connectionId !== c.input.inventory.connectionId
    ? undefined
    : dataHallId(definition.connectionId, definition.regionName);
}

/**
 * The Layout holds no Host_Rack, no Host_Server, and no Row without a Rack, other than a Row for
 * which `listedWithoutRacks` holds.
 */
function expectNoHostRack(
  layout: Layout,
  listedWithoutRacks: (hall: DataHall, row: Row) => boolean,
): void {
  for (const hall of layout.dataHalls) {
    for (const row of hall.rows) {
      expect(
        row.racks.length > 0 || listedWithoutRacks(hall, row),
        `Row ${row.id} holds a Rack`,
      ).toBe(true);
      for (const rack of row.racks) {
        expect(rack.rackKind, `the Rack_Kind of Rack ${rack.id}`).not.toBe(COMPUTE_KINDS.hostRack);
        for (const placement of rack.placements) {
          expect(placement.equipmentKind, `the Equipment of ${placement.entityKey}`).not.toBe(
            COMPUTE_KINDS.hostServer,
          );
        }
      }
    }
  }
}

/** Whether a placement in a staying Rack must keep its Rack_Slots (Req 3.12, 3.14, 3.23). */
function mustKeep(
  registry: ExtensionRegistry,
  placement: EquipmentPlacement,
  entity: Entity | undefined,
  hall: { readonly regionName: string; readonly availabilityZones: readonly string[] },
  row: Row,
  rack: Rack,
  slotCount: number,
): boolean {
  if (entity === undefined || entity.region !== hall.regionName) {
    return false;
  }
  const equipment = equipmentKindOf(entity, registry);
  const rackKind = registry.kind(rack.rackKind);
  if (
    equipment === undefined ||
    rackKind?.category !== "rack" ||
    equipment.name !== placement.equipmentKind ||
    equipment.decl.height !== placement.slotSpan ||
    !equipment.decl.rackKinds.includes(rack.rackKind) ||
    !rackKind.decl.equipmentKinds.includes(equipment.name)
  ) {
    return false;
  }
  if (placement.firstSlot < 1 || placement.firstSlot + placement.slotSpan - 1 > slotCount) {
    return false;
  }
  return isAllowedRow(entity, registry, hall, row);
}

/**
 * Checks that every Row and Rack identifier of the Previous_Layout that the Layout holds names the
 * same position, and, in every Data_Hall but `definedHall`, that the Rows, Racks, and placements
 * that the file header lists stay in place and the Rows without a staying Rack go.
 */
function expectOthersKept(
  c: HostsAbsentCase,
  layout: Layout,
  definedHall: DataHallId | undefined,
  coverage: Coverage,
): void {
  const { registry, input } = c;
  const regionNames = new Set(input.inventory.regions.map(({ name }) => name));
  const entities = new Map<EntityKey, Entity>();
  for (const entity of input.inventory.entities) {
    if (!entities.has(entity.key)) {
      entities.set(entity.key, entity);
    }
  }
  const declaredRackKinds = new Set(
    registry.declarations.flatMap(({ rackKinds }) => rackKinds.map(({ name }) => name)),
  );

  const rowsById = new Map<string, { readonly hall: DataHall; readonly row: Row }>();
  const racksById = new Map<string, { readonly hall: DataHall; readonly row: Row; rack: Rack }>();
  for (const hall of layout.dataHalls) {
    for (const row of hall.rows) {
      rowsById.set(row.id, { hall, row });
      for (const rack of row.racks) {
        racksById.set(rack.id, { hall, row, rack });
      }
    }
  }
  const placed = new Map(placementsIn(layout).map((item) => [item.placement.entityKey, item]));

  let hostRackChecked = false;
  for (const hall of input.previousLayout.dataHalls) {
    // Every identifier that stays names the same Row or Rack.
    for (const row of hall.rows) {
      const rowNow = rowsById.get(row.id);
      if (rowNow !== undefined) {
        expect(rowNow.hall.id).toBe(hall.id);
        expect(rowNow.row.position).toBe(row.position);
      }
      for (const rack of row.racks) {
        const rackNow = racksById.get(rack.id);
        if (rackNow !== undefined) {
          expect(rackNow.row.id).toBe(row.id);
          expect(rackNow.rack.position).toBe(rack.position);
          expect(rackNow.rack.rackKind).toBe(rack.rackKind);
        }
      }
    }

    if (!regionNames.has(hall.regionName) || hall.id === definedHall) {
      continue;
    }
    const hallZones = {
      regionName: hall.regionName,
      availabilityZones: dataHallAvailabilityZones(input.inventory, hall.regionName),
    };
    for (const row of hall.rows) {
      const hasHostRack = row.racks.some(({ rackKind }) => rackKind === COMPUTE_KINDS.hostRack);
      hostRackChecked ||= hasHostRack;
      const staying = row.racks.filter(
        (rack) =>
          declaredRackKinds.has(rack.rackKind) &&
          rack.rackKind !== COMPUTE_KINDS.hostRack &&
          rack.position <= input.options.racksPerRow,
      );
      if (staying.length === 0) {
        // A Row that would hold only Host_Racks, or only Racks that go for other reasons, goes.
        expect(rowsById.get(row.id), `Row ${row.id} without a staying Rack`).toBeUndefined();
        if (hasHostRack && row.racks.every(({ rackKind }) => rackKind === COMPUTE_KINDS.hostRack)) {
          coverage.hostOnlyRows += 1;
        }
        continue;
      }
      if (hasHostRack) {
        coverage.mixedRows += 1;
      }
      const rowNow = rowsById.get(row.id);
      expect(rowNow, `Row ${row.id} of the Previous_Layout`).toBeDefined();
      expect({
        dataHall: rowNow?.hall.id,
        position: rowNow?.row.position,
        availabilityZone: rowNow?.row.availabilityZone,
      }).toEqual({
        dataHall: hall.id,
        position: row.position,
        availabilityZone: row.availabilityZone,
      });

      for (const rack of staying) {
        const rackNow = racksById.get(rack.id);
        expect(rackNow, `Rack ${rack.id} of the Previous_Layout`).toBeDefined();
        expect({
          row: rackNow?.row.id,
          position: rackNow?.rack.position,
          rackKind: rackNow?.rack.rackKind,
        }).toEqual({ row: row.id, position: rack.position, rackKind: rack.rackKind });
        coverage.keptRacks += 1;

        const rackKind = registry.kind(rack.rackKind);
        const slotCount =
          slotCountIn(input.options, rack.rackKind) ??
          (rackKind?.category === "rack" ? rackKind.slotCount : 0);
        for (const placement of rack.placements) {
          const entity = entities.get(placement.entityKey);
          if (!mustKeep(registry, placement, entity, hallZones, row, rack, slotCount)) {
            continue;
          }
          const now = placed.get(placement.entityKey);
          expect(now, `the Equipment of ${placement.entityKey}`).toBeDefined();
          // A Rack whose Rack_Slot count changed is re-placed within itself once (hall-polish
          // Req 24.5, 40.3), so its Equipment keeps the Rack but not always its Rack_Slots.
          const countChanged = rack.slotCount !== slotCount;
          expect({
            rack: now?.rack.id,
            firstSlot: countChanged ? undefined : now?.placement.firstSlot,
            slotSpan: now?.placement.slotSpan,
          }).toEqual({
            rack: rack.id,
            firstSlot: countChanged ? undefined : placement.firstSlot,
            slotSpan: placement.slotSpan,
          });
          coverage.keptPlacements += 1;
        }
      }
    }
  }
  if (hostRackChecked) {
    coverage.hostRackCases += 1;
  }
}

// ---------------------------------------------------------------------------------------------
// The properties
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 37: Host_Racks are left out while no Host is reported", () => {
  it("leaves out every Host_Rack and each Row of only Host_Racks, and keeps every other Rack and Equipment item in place", () => {
    const coverage = emptyCoverage();
    fc.assert(
      fc.property(arbCaseWithoutDefinition, (c) => {
        const { layout } = mapLayout(c.input);
        expectNoHostRack(layout, () => false);
        expectOthersKept(c, layout, undefined, coverage);
      }),
      { numRuns: NUM_RUNS },
    );
    // The Previous_Layouts hold Host_Racks, in Rows of their own and beside other Racks.
    expect(coverage.hostRackCases).toBeGreaterThanOrEqual(NUM_RUNS / 2);
    expect(coverage.hostOnlyRows).toBeGreaterThan(0);
    expect(coverage.mixedRows).toBeGreaterThan(0);
    expect(coverage.keptRacks).toBeGreaterThan(0);
    expect(coverage.keptPlacements).toBeGreaterThan(0);
  });

  it("leaves out the Host_Racks that a Layout_Definition lists, and keeps the other Data_Halls in place", () => {
    const coverage = emptyCoverage();
    let listedHostRacks = 0;
    fc.assert(
      fc.property(arbCaseWithDefinition, (c) => {
        const { layout } = mapLayout(c.input);
        const definedHall = definedHallOf(c);
        const definition = c.definition?.layoutDefinition;
        if (
          definedHall !== undefined &&
          definition?.racks.some(({ rackKind }) => rackKind === COMPUTE_KINDS.hostRack)
        ) {
          listedHostRacks += 1;
        }
        // A listed Row that lists no Rack stays without one (administration Req 3.20).
        const listedWithoutRacks = (hall: DataHall, row: Row): boolean =>
          definition !== undefined &&
          hall.id === definedHall &&
          definition.rows.some(({ position }) => position === row.position) &&
          !definition.racks.some(({ rowPosition }) => rowPosition === row.position);
        expectNoHostRack(layout, listedWithoutRacks);
        expectOthersKept(c, layout, definedHall, coverage);
      }),
      { numRuns: NUM_RUNS },
    );
    // Layout_Definitions list Host_Racks, and the other Data_Halls hold Host_Racks before.
    expect(listedHostRacks).toBeGreaterThan(0);
    expect(coverage.hostRackCases).toBeGreaterThan(0);
  });
});
