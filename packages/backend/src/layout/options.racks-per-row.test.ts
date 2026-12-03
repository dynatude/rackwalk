// Unit tests of `racksPerRowOf` and `layoutDefinitionFor` (tasks.md, task 19.2; design choice 18;
// Req 3.22, 8.2): the Racks_Per_Row in effect for a Data_Hall comes from the Layout_Definition in
// effect there, else the Backend_Configuration, else the default 20, and agrees with the Rows that
// `mapLayout` builds.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  type LayoutDefinition,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_REGISTRY } from "../../test/support/arb/inventory.js";
import { dataHallId, entityKey } from "../core/keys.js";
import { layoutDefinitionFor, mapLayout } from "./map-layout.js";
import { type LayoutOptionsConfig, racksPerRowOf, resolveLayoutOptions } from "./options.js";

const CONNECTION = "conn-1" as ConnectionId;
const OTHER = "conn-2" as ConnectionId;
const HALL = dataHallId(CONNECTION, "region-1");

type LayoutDefinitionOptions = NonNullable<LayoutDefinition["options"]>;

function definitionOf(
  regionName: string,
  options: LayoutDefinitionOptions,
  connectionId: ConnectionId = CONNECTION,
): LayoutDefinition {
  return { connectionId, regionName, options, rows: [], racks: [], entries: [] };
}

function settingsOf(config: LayoutOptionsConfig, layoutDefinitions: readonly LayoutDefinition[]) {
  return {
    registry: COMPUTE_REGISTRY,
    layoutOptions: resolveLayoutOptions({
      registry: COMPUTE_REGISTRY,
      config,
      layoutDefinition: null,
    }),
    layoutDefinitions,
  };
}

describe("racksPerRowOf (design choice 18)", () => {
  it("gives 20 with no Backend_Configuration value and no Layout_Definition", () => {
    expect(racksPerRowOf(settingsOf({}, []), CONNECTION, HALL)).toBe(20);
  });

  it("gives the Backend_Configuration's value without a Layout_Definition", () => {
    expect(racksPerRowOf(settingsOf({ racksPerRow: 7 }, []), CONNECTION, HALL)).toBe(7);
  });

  it("gives the Layout_Definition's value over both", () => {
    const settings = settingsOf({ racksPerRow: 7 }, [definitionOf("region-1", { racksPerRow: 3 })]);
    expect(racksPerRowOf(settings, CONNECTION, HALL)).toBe(3);
    expect(racksPerRowOf(settingsOf({}, settings.layoutDefinitions), CONNECTION, HALL)).toBe(3);
  });

  it.each([0, 51])("counts a Layout_Definition value of %i as not set", (value) => {
    const settings = settingsOf({ racksPerRow: 7 }, [
      definitionOf("region-1", { racksPerRow: value }),
    ]);
    expect(racksPerRowOf(settings, CONNECTION, HALL)).toBe(7);
  });

  it("ignores a Layout_Definition of another Cloud_Connection and one of another Data_Hall", () => {
    const settings = settingsOf({ racksPerRow: 7 }, [
      definitionOf("region-1", { racksPerRow: 3 }, OTHER),
      definitionOf("region-2", { racksPerRow: 4 }),
    ]);
    expect(racksPerRowOf(settings, CONNECTION, HALL)).toBe(7);
    expect(layoutDefinitionFor(settings.layoutDefinitions, CONNECTION, HALL)).toBeNull();
  });

  it("takes the first of two Layout_Definitions that name the Data_Hall", () => {
    const first = definitionOf("region-1", { racksPerRow: 3 });
    const settings = settingsOf({}, [first, definitionOf("region-1", { racksPerRow: 9 })]);
    expect(layoutDefinitionFor(settings.layoutDefinitions, CONNECTION, HALL)).toBe(first);
    expect(racksPerRowOf(settings, CONNECTION, HALL)).toBe(3);
  });
});

describe("layoutDefinitionFor agrees with mapLayout", () => {
  it("gives the Racks_Per_Row of the mapped Rows of each Data_Hall", () => {
    const vm = (providerId: string, region: string): Entity => ({
      key: entityKey(CONNECTION, providerId),
      providerId,
      kind: COMPUTE_KINDS.vm,
      name: providerId,
      region,
      availabilityZone: `${region}-az`,
      healthSignals: [],
      fields: {},
    });
    const regions = ["region-1", "region-2"];
    // One Rack_Slot per VM_Rack, so each VM takes a Rack of its own.
    const settings = settingsOf({ racksPerRow: 3 }, [
      definitionOf("region-1", { racksPerRow: 50, vmSlotsPerRack: 1 }, OTHER),
      definitionOf("region-1", { racksPerRow: 2, vmSlotsPerRack: 1 }),
      definitionOf("region-1", { racksPerRow: 1, vmSlotsPerRack: 1 }),
      definitionOf("region-2", { vmSlotsPerRack: 1 }),
    ]);
    const { layout } = mapLayout({
      inventory: {
        connectionId: CONNECTION,
        regions: regions.map((name) => ({ name })),
        availabilityZones: regions.map((region) => ({ name: `${region}-az`, region })),
        entities: regions.flatMap((region) =>
          [1, 2, 3, 4, 5].map((n) => vm(`${region}-v${n}`, region)),
        ),
        components: [],
        links: [],
      },
      layoutDefinitions: settings.layoutDefinitions,
      previousLayout: { dataHalls: [] },
      options: settings.layoutOptions,
      declarations: COMPUTE_REGISTRY.declarations,
      hostsAbsent: false,
    });

    const widest = (regionName: string): number => {
      const hall = layout.dataHalls.find((dataHall) => dataHall.regionName === regionName);
      return Math.max(...(hall?.rows ?? []).map((row) => row.racks.length));
    };
    // Five VM_Racks of one Rack_Slot each fill every Row but the last to the Racks_Per_Row.
    expect(widest("region-1")).toBe(2);
    expect(widest("region-2")).toBe(3);
    for (const region of regions) {
      expect(racksPerRowOf(settings, CONNECTION, dataHallId(CONNECTION, region))).toBe(
        widest(region),
      );
    }
  });
});
