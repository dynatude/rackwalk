// Feature: generic-resources, Property 6: Disabling the Generic_Extension removes exactly its
// resources.
// For all data that Cloud_Adapters report, Layout_Definitions, and Previous_Layouts, the Layout
// computed with the Generic_Extension disabled equals the Layout computed with it enabled, used as
// the Previous_Layout, after removing the Generic_Equipment and the Storage_Equipment, the
// Generic_Racks and the Storage_Racks, and every Row that held only Generic_Racks and
// Storage_Racks; and with the Generic_Extension disabled no normalized Inventory contains a
// Generic_Resource or a Storage_Resource.
//
// **Validates: Requirements 8.1, 8.2**
//
// The setup is that of hall-model's Property 33 (`src/layout/map-layout.conservative.property.test.ts`)
// for the Generic_Extension. The registries come from the compiled modules (`EXTENSION_MODULES`):
// the Compute_Extension with the Generic_Extension enabled, and the same with the Generic_Extension
// disabled. Each case holds one whole `mapLayout` input of the enabled registry (`arbLayoutInput`,
// with a Previous_Layout from earlier mappings or hand-built and a Layout_Definition two times in
// three) and one raw report of one Cloud_Connection of the same registry (`arbRawInventory`).
//
// The Generic_Extension declares the entity kinds Generic_Resource and Storage_Resource and no
// Component_Kind, Link_Kind, or Association_Kind, so the Inventory with it disabled is the case's
// Inventory without the entities of those kinds. The enabled registry declares Storage_Resource, so
// the generated Inventories and raw reports hold Storage_Resources beside Generic_Resources, and
// the Previous_Layouts mapped from earlier Inventories hold Storage_Racks. The mapping with the
// remaining declarations and with the enabled Layout L1 as the Previous_Layout must equal L1
// without the Generic_Equipment and the Storage_Equipment, without the Generic_Racks and the
// Storage_Racks, and without each Row that held at least one Rack and only such Racks. A Row that the
// Layout_Definition lists without listing a Rack in it stays, as in Property 33: the Layout_Mapper
// creates it whichever Extensions are enabled (administration Requirement 3, criterion 20).
//
// For Req 8.2, the raw report normalized with the Generic_Extension disabled must hold no
// Generic_Resource, and the same entities, Components, and Links as the report normalized with it
// enabled after removing the Generic_Resources and the Storage_Resources. The cases must reach
// Storage_Resources, Storage_Equipment, Storage_Racks in Previous_Layouts, and removed Rows with a
// Storage_Rack, beside the Generic ones.
import type { DataHall, Inventory, Layout } from "@rackwalk/contract";
import { GENERIC_EXTENSION_NAME, GENERIC_KINDS } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dataHallId } from "../src/core/keys.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../src/extensions/registry.js";
import { type MapLayoutInput, mapLayout } from "../src/layout/map-layout.js";
import {
  arbRawInventory,
  normalizeConnection,
  type RawConnectionCase,
} from "./support/arb/inventory.js";
import {
  arbLayoutInput,
  type LayoutInputCase,
  soleLayoutDefinition,
} from "./support/arb/layout.js";

// ---------------------------------------------------------------------------------------------
// Registries
// ---------------------------------------------------------------------------------------------

function registryOf(genericEnabled: boolean): ExtensionRegistry {
  const result = buildExtensionRegistry(
    { extensions: { [GENERIC_EXTENSION_NAME]: { enabled: genericEnabled } } },
    EXTENSION_MODULES,
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("; "));
  }
  return result.registry;
}

const ENABLED = registryOf(true);
const DISABLED = registryOf(false);

// ---------------------------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------------------------

// The kinds of the Generic_Extension, the storage kinds included.
const ENTITY_KINDS: ReadonlySet<string> = new Set([
  GENERIC_KINDS.resource,
  GENERIC_KINDS.storageResource,
]);
const EQUIPMENT_KINDS: ReadonlySet<string> = new Set([
  GENERIC_KINDS.equipment,
  GENERIC_KINDS.storageEquipment,
]);
const RACK_KINDS: ReadonlySet<string> = new Set([GENERIC_KINDS.rack, GENERIC_KINDS.storageRack]);

function withoutGenericResources(inventory: Inventory): Inventory {
  return {
    ...inventory,
    entities: inventory.entities.filter(({ kind }) => !ENTITY_KINDS.has(kind)),
  };
}

/**
 * The positions of the Rows that the Layout_Definition lists without listing a Rack in them, by
 * Data_Hall identifier: the Layout_Mapper creates them whichever Extensions are enabled.
 */
function listedRowsWithoutRacks(input: MapLayoutInput): ReadonlyMap<string, ReadonlySet<number>> {
  const definition = soleLayoutDefinition(input);
  if (definition === null || definition.connectionId !== input.inventory.connectionId) {
    return new Map();
  }
  const rackRows = new Set(definition.racks.map(({ rowPosition }) => rowPosition));
  const positions = new Set(
    definition.rows
      .filter(({ position }) => !rackRows.has(position))
      .map(({ position }) => position),
  );
  return new Map([[dataHallId(definition.connectionId, definition.regionName), positions]]);
}

/** The Layout without Generic_Equipment, Generic_Racks, and Rows that held only Generic_Racks. */
function withoutGenericHallItems(
  layout: Layout,
  keptRows: ReadonlyMap<string, ReadonlySet<number>>,
): Layout {
  return {
    dataHalls: layout.dataHalls.map(
      (dataHall): DataHall => ({
        ...dataHall,
        rows: dataHall.rows.flatMap((row) => {
          const racks = row.racks
            .filter(({ rackKind }) => !RACK_KINDS.has(rackKind))
            .map((rack) => ({
              ...rack,
              placements: rack.placements.filter(
                ({ equipmentKind }) => !EQUIPMENT_KINDS.has(equipmentKind),
              ),
            }));
          const kept = keptRows.get(dataHall.id)?.has(row.position) === true;
          return !kept && row.racks.length > 0 && racks.length === 0 ? [] : [{ ...row, racks }];
        }),
      }),
    ),
  };
}

function itemsOf(inventory: Inventory): Pick<Inventory, "entities" | "components" | "links"> {
  return {
    entities: inventory.entities,
    components: inventory.components,
    links: inventory.links,
  };
}

function rackCount(layout: Layout, rackKind: string): number {
  return layout.dataHalls
    .flatMap(({ rows }) => rows)
    .flatMap(({ racks }) => racks)
    .filter((rack) => rack.rackKind === rackKind).length;
}

function placementCount(layout: Layout, equipmentKind: string): number {
  return layout.dataHalls
    .flatMap(({ rows }) => rows)
    .flatMap(({ racks }) => racks)
    .flatMap(({ placements }) => placements)
    .filter((placement) => placement.equipmentKind === equipmentKind).length;
}

/** The Rows of `layout` that `expected` drops and that hold at least one Rack of `rackKind`. */
function removedRowsWith(layout: Layout, expected: Layout, rackKind: string): number {
  let count = 0;
  for (const dataHall of layout.dataHalls) {
    const kept = new Set(
      expected.dataHalls
        .find(({ id }) => id === dataHall.id)
        ?.rows.map(({ position }) => position) ?? [],
    );
    count += dataHall.rows.filter(
      (row) => !kept.has(row.position) && row.racks.some((rack) => rack.rackKind === rackKind),
    ).length;
  }
  return count;
}

function entityCount(inventory: Inventory, kind: string): number {
  return inventory.entities.filter((entity) => entity.kind === kind).length;
}

/** What the cases reach, by kind: the property must remove Generic and Storage items alike. */
interface Reached {
  genericResources: number;
  storageResources: number;
  rawStorageResources: number;
  previousStorageRacks: number;
  genericRacks: number;
  storageRacks: number;
  storageEquipment: number;
  rowsWithGenericRack: number;
  rowsWithStorageRack: number;
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface GenericDisableCase {
  readonly layoutCase: LayoutInputCase;
  readonly raw: RawConnectionCase;
}

const arbGenericDisableCase: fc.Arbitrary<GenericDisableCase> = fc.boolean().chain((fromMapper) =>
  fc.record({
    layoutCase: arbLayoutInput(
      fromMapper ? { registry: ENABLED, mapper: mapLayout } : { registry: ENABLED },
    ),
    raw: arbRawInventory({ registry: ENABLED, minConnections: 1, maxConnections: 1 }).map(
      ({ connections }) => {
        const [connection] = connections;
        if (connection === undefined) {
          throw new Error("arbRawInventory gives at least one Cloud_Connection");
        }
        return connection;
      },
    ),
  }),
);

/** Each case maps one Layout twice and normalizes one report twice; slower under `npm test`. */
const TEST_TIMEOUT_MS = 180_000;

describe("Feature: generic-resources, Property 6: Disabling the Generic_Extension removes exactly its resources", () => {
  it(
    "maps the Inventory without Generic_Resources and Storage_Resources to the enabled Layout without their Equipment, their Racks, and Rows of only such Racks, and normalizes neither kind",
    () => {
      const reached: Reached = {
        genericResources: 0,
        storageResources: 0,
        rawStorageResources: 0,
        previousStorageRacks: 0,
        genericRacks: 0,
        storageRacks: 0,
        storageEquipment: 0,
        rowsWithGenericRack: 0,
        rowsWithStorageRack: 0,
      };
      fc.assert(
        fc.property(arbGenericDisableCase, ({ layoutCase, raw }) => {
          const { input } = layoutCase;

          // Req 8.1: the Layout with the Generic_Extension disabled.
          const enabled = mapLayout({ ...input, declarations: ENABLED.declarations }).layout;
          const actual = mapLayout({
            ...input,
            inventory: withoutGenericResources(input.inventory),
            previousLayout: enabled,
            declarations: DISABLED.declarations,
          }).layout;
          const expected = withoutGenericHallItems(enabled, listedRowsWithoutRacks(input));
          expect(actual).toStrictEqual(expected);

          // Req 8.2: no Generic_Resource and no Storage_Resource in the Inventory with the
          // Generic_Extension disabled.
          const rawEnabled = normalizeConnection(ENABLED, raw).inventory;
          const rawDisabled = normalizeConnection(DISABLED, raw).inventory;
          expect(rawDisabled.entities.filter(({ kind }) => ENTITY_KINDS.has(kind))).toStrictEqual(
            [],
          );
          expect(itemsOf(rawDisabled)).toStrictEqual(itemsOf(withoutGenericResources(rawEnabled)));

          reached.genericResources += entityCount(input.inventory, GENERIC_KINDS.resource);
          reached.storageResources += entityCount(input.inventory, GENERIC_KINDS.storageResource);
          reached.rawStorageResources += entityCount(rawEnabled, GENERIC_KINDS.storageResource);
          reached.previousStorageRacks += rackCount(
            input.previousLayout,
            GENERIC_KINDS.storageRack,
          );
          reached.genericRacks += rackCount(enabled, GENERIC_KINDS.rack);
          reached.storageRacks += rackCount(enabled, GENERIC_KINDS.storageRack);
          reached.storageEquipment += placementCount(enabled, GENERIC_KINDS.storageEquipment);
          reached.rowsWithGenericRack += removedRowsWith(enabled, expected, GENERIC_KINDS.rack);
          reached.rowsWithStorageRack += removedRowsWith(
            enabled,
            expected,
            GENERIC_KINDS.storageRack,
          );
        }),
        { numRuns: 100 },
      );
      // The cases reach what the property removes, for Generic_Resources and Storage_Resources
      // alike: Inventories and raw reports with Storage_Resources, Previous_Layouts with
      // Storage_Racks, and removed Rows that held Generic_Racks or Storage_Racks.
      for (const [name, count] of Object.entries(reached)) {
        expect(count, name).toBeGreaterThan(0);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
