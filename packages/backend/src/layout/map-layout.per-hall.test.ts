// Unit tests of the Layout_Mapper with one Layout_Definition per Data_Hall (administration
// tasks.md, task 5.8; administration design choice 7; administration Req 3.13, 3.17): two Data_Halls
// of one Cloud_Connection, each with its own Layout_Definition and option values, and a third
// Data_Hall without one, which maps with the options as given.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHall,
  type Entity,
  type Inventory,
  type Layout,
  type LayoutDefinition,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_REGISTRY } from "../../test/support/arb/inventory.js";
import { entityKey } from "../core/keys.js";
import { mapLayout } from "./map-layout.js";
import { resolveLayoutOptions } from "./options.js";

const CONNECTION = "conn-1" as ConnectionId;
const KEY_PREFIX = `${CONNECTION}:`;
const ZONES: Record<string, string> = {
  "region-1": "az-a",
  "region-2": "az-b",
  "region-3": "az-c",
};

function vm(providerId: string, region: string): Entity {
  return {
    key: entityKey(CONNECTION, providerId),
    providerId,
    kind: COMPUTE_KINDS.vm,
    name: providerId,
    region,
    availabilityZone: ZONES[region] ?? "az-a",
    healthSignals: [],
    fields: {},
  };
}

function inventoryOf(entities: readonly Entity[]): Inventory {
  return {
    connectionId: CONNECTION,
    regions: Object.keys(ZONES).map((name) => ({ name })),
    availabilityZones: Object.entries(ZONES).map(([region, name]) => ({ name, region })),
    entities: [...entities],
    components: [],
    links: [],
  };
}

function definitionOf(regionName: string, parts: Partial<LayoutDefinition>): LayoutDefinition {
  return { connectionId: CONNECTION, regionName, rows: [], racks: [], entries: [], ...parts };
}

function hallOf(layout: Layout, regionName: string): DataHall {
  const hall = layout.dataHalls.find((dataHall) => dataHall.regionName === regionName);
  if (hall === undefined) {
    throw new Error(`no Data_Hall of ${regionName}`);
  }
  return hall;
}

/** Each Row as `position zone: rack ...`, each Rack as `position:slotCount[providerId@slot ...]`. */
function summary(layout: Layout, regionName: string): string[] {
  return hallOf(layout, regionName).rows.map((row) => {
    const racks = row.racks.map((rack) => {
      const placed = rack.placements.map(
        ({ entityKey: key, firstSlot }) => `${key.slice(KEY_PREFIX.length)}@${firstSlot}`,
      );
      return `${rack.position}:${rack.slotCount}[${placed.join(" ")}]`;
    });
    return `${row.position} ${row.availabilityZone ?? "-"}: ${racks.join(" ")}`;
  });
}

describe("mapLayout with one Layout_Definition per Data_Hall (administration design choice 7)", () => {
  it("applies each Data_Hall's own definition and option values, and maps a Data_Hall without one as given", () => {
    const entities = ["region-1", "region-2", "region-3"].flatMap((region, index) =>
      [1, 2, 3].map((n) => vm(`v${index * 3 + n}`, region)),
    );
    const first = definitionOf("region-1", {
      options: { vmSlotsPerRack: 2 },
      rows: [{ position: 1, availabilityZone: "az-a" }],
      racks: [{ rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack }],
      entries: [
        {
          providerId: "v3",
          equipmentKind: COMPUTE_KINDS.vmServer,
          rowPosition: 1,
          rackPosition: 1,
          firstSlot: 1,
        },
      ],
    });
    const second = definitionOf("region-2", { options: { vmSlotsPerRack: 1, racksPerRow: 2 } });

    const { layout, skipped } = mapLayout({
      inventory: inventoryOf(entities),
      layoutDefinitions: [first, second],
      previousLayout: { dataHalls: [] },
      options: resolveLayoutOptions({
        registry: COMPUTE_REGISTRY,
        config: {},
        layoutDefinition: null,
      }),
      declarations: COMPUTE_REGISTRY.declarations,
      hostsAbsent: false,
    });

    expect(skipped).toEqual([]);
    // New Equipment takes the Middle_Out_Order (hall-polish Req 24.1): 2, 1 for 2 Rack_Slots and
    // 16, 15, 17 for 30.
    expect(summary(layout, "region-1")).toEqual(["1 az-a: 1:2[v3@1 v1@2] 2:2[v2@2]"]);
    expect(summary(layout, "region-2")).toEqual([
      "1 az-b: 1:1[v4@1] 2:1[v5@1]",
      "2 az-b: 1:1[v6@1]",
    ]);
    expect(summary(layout, "region-3")).toEqual(["1 az-c: 1:30[v8@15 v7@16 v9@17]"]);
  });
});
