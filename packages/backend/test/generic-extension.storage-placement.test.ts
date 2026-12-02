// Unit tests of storage placement (generic-resources tasks.md, task 16.11; design choice 24;
// Req 11.2, 11.4, 11.5, 11.8), with the Compute, Generic, and Network modules of the default
// EXTENSION_MODULES:
// - the new Racks of one Row stand in the order Generic_Rack, Network_Rack, Storage_Rack (Req 11.4);
// - a Layout_Definition entry that names Generic_Equipment for a Storage_Resource is recorded as
//   unmatched, and the entity stands in a Storage_Rack (Req 11.8);
// - `rackKindSlots.Storage_Rack` from the Backend_Configuration and from a Layout_Definition sets
//   the Storage_Rack slot count, 40 applies without either, a value outside 1 to 48 stops startup,
//   and the administration export writes the value (Req 11.5);
// - a Storage_Resource without an Availability_Zone stands in a Row without one (Req 11.2).
import type {
  AvailabilityZone,
  ConnectionId,
  DataHall,
  Entity,
  Inventory,
  KindName,
  Layout,
  LayoutDefinition,
  ProviderId,
} from "@rackwalk/contract";
import { GENERIC_EXTENSION_NAME, GENERIC_KINDS } from "@rackwalk/extension-generic";
import { NETWORK_KINDS } from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { layoutDefinitionOfDataHall } from "../src/administration/administration-service.js";
import { entityKey } from "../src/core/keys.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type ExtensionRegistryResult,
  type RegistryConfig,
} from "../src/extensions/registry.js";
import { type MapLayoutResult, mapLayout } from "../src/layout/map-layout.js";
import { resolveLayoutOptions, withLayoutDefinitionOptions } from "../src/layout/options.js";

const CONNECTION = "conn-1" as ConnectionId;
const REGION = "region-1";
const KEY_PREFIX = `${CONNECTION}:`;
const STORAGE_RACK = GENERIC_KINDS.storageRack;

function registryOf(result: ExtensionRegistryResult): ExtensionRegistry {
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

/** The default modules: Compute, Generic, and Network. */
const REGISTRY = registryOf(buildExtensionRegistry({}));

function entity(kind: KindName, providerId: string, availabilityZone: string): Entity {
  return {
    key: entityKey(CONNECTION, providerId as ProviderId),
    providerId: providerId as ProviderId,
    kind,
    name: providerId,
    region: REGION,
    availabilityZone,
    healthSignals: [],
    fields: {},
  };
}

const generic = (id: string, zone = "none"): Entity => entity(GENERIC_KINDS.resource, id, zone);
const storage = (id: string, zone = "none"): Entity =>
  entity(GENERIC_KINDS.storageResource, id, zone);
const networkSwitch = (id: string): Entity => entity(NETWORK_KINDS.switch, id, "none");

function inventoryOf(entities: readonly Entity[]): Inventory {
  const zones = new Map<string, AvailabilityZone>();
  for (const { region, availabilityZone } of entities) {
    if (availabilityZone !== undefined && availabilityZone !== "none") {
      zones.set(availabilityZone, { name: availabilityZone, region });
    }
  }
  return {
    connectionId: CONNECTION,
    regions: [{ name: REGION }],
    availabilityZones: [...zones.values()],
    entities: [...entities],
    components: [],
    links: [],
  };
}

function mapWith(
  entities: readonly Entity[],
  params: { registry?: ExtensionRegistry; definition?: LayoutDefinition } = {},
): MapLayoutResult {
  const registry = params.registry ?? REGISTRY;
  return mapLayout({
    inventory: inventoryOf(entities),
    layoutDefinitions: params.definition === undefined ? [] : [params.definition],
    previousLayout: { dataHalls: [] },
    options: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
    declarations: registry.declarations,
    hostsAbsent: true,
  });
}

function hallOf(layout: Layout): DataHall {
  const hall = layout.dataHalls.find(({ regionName }) => regionName === REGION);
  if (hall === undefined) {
    throw new Error(`no Data_Hall of ${REGION}`);
  }
  return hall;
}

/** Each Row as `zone: Rack_Kind[providerId ...] ...`, with `-` for a Row of no zone. */
function summary(layout: Layout): string[] {
  return hallOf(layout).rows.map((row) => {
    const racks = row.racks.map((rack) => {
      const ids = rack.placements.map(({ entityKey: key }) => key.slice(KEY_PREFIX.length));
      return `${rack.rackKind}[${ids.join(" ")}]`;
    });
    return `${row.availabilityZone ?? "-"}: ${racks.join(" ")}`;
  });
}

/** The slot count of every Storage_Rack of the Data_Hall. */
function storageSlotCounts(layout: Layout): number[] {
  return hallOf(layout).rows.flatMap(({ racks }) =>
    racks.filter(({ rackKind }) => rackKind === STORAGE_RACK).map(({ slotCount }) => slotCount),
  );
}

function definitionOf(parts: Partial<LayoutDefinition>): LayoutDefinition {
  return {
    connectionId: CONNECTION,
    regionName: REGION,
    rows: [],
    racks: [],
    entries: [],
    ...parts,
  };
}

describe("storage placement with the Compute, Generic, and Network modules", () => {
  it("places the new Racks of one Row in the order Generic_Rack, Network_Rack, Storage_Rack (Req 11.4)", () => {
    const { layout, skipped } = mapWith([storage("s1"), networkSwitch("sw1"), generic("g1")]);

    expect(skipped).toEqual([]);
    expect(summary(layout)).toEqual(["-: Generic_Rack[g1] Network_Rack[sw1] Storage_Rack[s1]"]);
  });

  it("places a Storage_Resource without an Availability_Zone in a Row without one (Req 11.2)", () => {
    const { layout } = mapWith([storage("s1"), storage("s2", "az-a"), generic("g1", "az-a")]);

    expect(summary(layout)).toEqual([
      "az-a: Generic_Rack[g1] Storage_Rack[s2]",
      "-: Storage_Rack[s1]",
    ]);
  });

  it("records an entry that names Generic_Equipment for a Storage_Resource as unmatched and places the entity in a Storage_Rack (Req 11.8)", () => {
    const entry = {
      providerId: "s1" as ProviderId,
      equipmentKind: GENERIC_KINDS.equipment,
      rowPosition: 1,
      rackPosition: 1,
      firstSlot: 1,
    };
    const definition = definitionOf({
      rows: [{ position: 1, availabilityZone: null }],
      racks: [{ rowPosition: 1, position: 1, rackKind: GENERIC_KINDS.rack }],
      entries: [entry],
    });
    const { layout, skipped } = mapWith([storage("s1")], { definition });

    expect(skipped).toEqual([
      expect.objectContaining({ kind: "layout-identifier-unmatched", entry }),
    ]);
    // The listed Generic_Rack stays at its position without Equipment.
    expect(summary(layout)).toEqual(["-: Generic_Rack[] Storage_Rack[s1]"]);
  });
});

describe("Storage_Slots_Per_Rack (Req 11.5)", () => {
  it("is 40 without a Backend_Configuration value and without a Layout_Definition value", () => {
    expect(REGISTRY.rackKindSlots(STORAGE_RACK)).toBe(40);
    expect(storageSlotCounts(mapWith([storage("s1")]).layout)).toEqual([40]);
  });

  it("follows rackKindSlots.Storage_Rack of the Backend_Configuration", () => {
    const config: RegistryConfig = { rackKindSlots: { [STORAGE_RACK]: 12 } };
    const registry = registryOf(buildExtensionRegistry(config));

    expect(registry.rackKindSlots(STORAGE_RACK)).toBe(12);
    expect(registry.rackKindSlots(GENERIC_KINDS.rack)).toBe(40);
    expect(storageSlotCounts(mapWith([storage("s1")], { registry }).layout)).toEqual([12]);
  });

  it("follows rackKindSlots.Storage_Rack of a Layout_Definition over the Backend_Configuration", () => {
    const registry = registryOf(buildExtensionRegistry({ rackKindSlots: { [STORAGE_RACK]: 12 } }));
    const definition = definitionOf({ options: { rackKindSlots: { [STORAGE_RACK]: 6 } } });
    const { layout, skipped } = mapWith([storage("s1")], { registry, definition });

    expect(skipped).toEqual([]);
    expect(storageSlotCounts(layout)).toEqual([6]);
  });

  it.each([0, 49])("stops startup on rackKindSlots.Storage_Rack = %i", (slots) => {
    const result = buildExtensionRegistry({ rackKindSlots: { [STORAGE_RACK]: slots } });

    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.faults).toEqual([
      expect.objectContaining({
        type: "configured-slot-count",
        extensions: [GENERIC_EXTENSION_NAME],
        kinds: [STORAGE_RACK],
      }),
    ]);
  });

  it("is written by the administration export", () => {
    const registry = registryOf(buildExtensionRegistry({ rackKindSlots: { [STORAGE_RACK]: 12 } }));
    const base = resolveLayoutOptions({ registry, config: {}, layoutDefinition: null });
    const hall = hallOf(mapWith([storage("s1")], { registry }).layout);

    const exported = layoutDefinitionOfDataHall(hall, base, registry.declarations);
    expect(exported.options?.rackKindSlots?.[STORAGE_RACK]).toBe(12);

    const definition = definitionOf({ options: { rackKindSlots: { [STORAGE_RACK]: 6 } } });
    const applied = withLayoutDefinitionOptions(base, definition, registry.declarations);
    const withDefinition = hallOf(mapWith([storage("s1")], { registry, definition }).layout);
    expect(
      layoutDefinitionOfDataHall(withDefinition, applied, registry.declarations).options
        ?.rackKindSlots?.[STORAGE_RACK],
    ).toBe(6);
  });
});
