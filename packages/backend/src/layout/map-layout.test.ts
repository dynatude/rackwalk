// Unit tests of the Layout_Mapper (tasks.md, tasks 6.2, 6.3, and 6.14; design.md, "Layout_Mapper
// (pure)", design choices 5, 6, and 16; Req 3.1 to 3.17, 3.20 to 3.36, 9.17, 9.19, 9.36;
// administration Requirement 3, criteria 15, 16, 20, and 26 to 28), with the Compute_Extension and
// the test-only fixture Extension. The cases that task 6.14 lists are in the block "task 6.14", which
// names the test of each case. Properties 8 to 16 and 37 are the property tests of tasks 6.5 to
// 6.15; the smoke test at the end only runs the mapper over the generated inputs.
//
// The fixture's kinds: Fixture_Appliance has height-2 Equipment in Fixture_Appliance_Racks, which
// stand first, and takes the Rows without an Availability_Zone when it belongs to none;
// Fixture_Resource has height-1 Equipment in Fixture_Resource_Racks, which state no position and so
// stand last, and takes the Rows of the Availability_Zones when it belongs to none.
import {
  type AvailabilityZone,
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHall,
  type Entity,
  type Inventory,
  type KindName,
  type Layout,
  type LayoutDefinition,
  type LayoutDefinitionEntry,
  type LayoutOptions,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  COMPUTE_REGISTRY,
  EMPTY_REGISTRY,
  FIXTURE_REGISTRY,
} from "../../test/support/arb/inventory.js";
import { arbLayoutInput } from "../../test/support/arb/layout.js";
import { FIXTURE_KINDS, fixtureDeclaration } from "../../test/support/fixture-extension.js";
import { dataHallId, entityKey, rackId, rowId } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { type MapLayoutResult, mapLayout, type SkippedEntry } from "./map-layout.js";
import { resolveLayoutOptions } from "./options.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const CONNECTION = "conn-1" as ConnectionId;
const REGION = "region-1";
const HALL = dataHallId(CONNECTION, REGION);
const KEY_PREFIX = `${CONNECTION}:`;

function entity(kind: KindName, providerId: string, availabilityZone: string): Entity {
  return {
    key: entityKey(CONNECTION, providerId),
    providerId,
    kind,
    name: providerId,
    region: REGION,
    availabilityZone,
    healthSignals: [],
    fields: {},
  };
}

const host = (id: string, zone: string): Entity => entity(COMPUTE_KINDS.host, id, zone);
const vm = (id: string, zone: string): Entity => entity(COMPUTE_KINDS.vm, id, zone);
const appliance = (id: string, zone = "none"): Entity => entity(FIXTURE_KINDS.appliance, id, zone);
const resource = (id: string, zone = "none"): Entity => entity(FIXTURE_KINDS.resource, id, zone);

/** An Inventory of the entities, listing their Regions and Availability_Zones (Req 2.10). */
function inventoryOf(
  entities: readonly Entity[],
  regions: readonly string[] = [REGION],
): Inventory {
  const zones = new Map<string, AvailabilityZone>();
  for (const { region, availabilityZone } of entities) {
    if (availabilityZone !== undefined && availabilityZone !== "none") {
      zones.set(`${region}/${availabilityZone}`, { name: availabilityZone, region });
    }
  }
  const regionNames = new Set([...regions, ...entities.map(({ region }) => region)]);
  return {
    connectionId: CONNECTION,
    regions: [...regionNames].map((name) => ({ name })),
    availabilityZones: [...zones.values()],
    entities: [...entities],
    components: [],
    links: [],
  };
}

/** The registry's options without a Layout_Definition, with `changes` in place. */
function optionsOf(
  registry: ExtensionRegistry,
  changes: Partial<LayoutOptions> = {},
): LayoutOptions {
  const base = resolveLayoutOptions({ registry, config: {}, layoutDefinition: null });
  return {
    ...base,
    ...changes,
    rackKindSlots: { ...base.rackKindSlots, ...changes.rackKindSlots },
  };
}

interface MapParams {
  readonly registry?: ExtensionRegistry;
  readonly options?: LayoutOptions;
  readonly previous?: Layout;
  readonly hostsAbsent?: boolean;
}

function map(entities: readonly Entity[], params: MapParams = {}): Layout {
  const registry = params.registry ?? FIXTURE_REGISTRY;
  const result = mapLayout({
    inventory: inventoryOf(entities),
    layoutDefinitions: [],
    previousLayout: params.previous ?? { dataHalls: [] },
    options: params.options ?? optionsOf(registry),
    declarations: registry.declarations,
    hostsAbsent: params.hostsAbsent ?? false,
  });
  expect(result.skipped).toEqual([]);
  return result.layout;
}

function hallOf(layout: Layout, regionName = REGION): DataHall {
  const hall = layout.dataHalls.find((dataHall) => dataHall.regionName === regionName);
  if (hall === undefined) {
    throw new Error(`no Data_Hall of ${regionName}`);
  }
  return hall;
}

/**
 * Each Row of the Data_Hall as `position zone: rack rack ...`, with `-` for a Row of no
 * Availability_Zone, and each Rack as `position:Rack_Kind[providerId@firstSlot ...]`.
 */
function summary(layout: Layout, regionName = REGION): string[] {
  return hallOf(layout, regionName).rows.map((row) => {
    const racks = row.racks.map((rack) => {
      const placed = rack.placements.map(
        ({ entityKey: key, firstSlot }) => `${key.slice(KEY_PREFIX.length)}@${firstSlot}`,
      );
      return `${rack.position}:${rack.rackKind}[${placed.join(" ")}]`;
    });
    return `${row.position} ${row.availabilityZone ?? "-"}: ${racks.join(" ")}`;
  });
}

/** The Layout without the Racks of the Rack_Kinds and without each Row left with no Rack. */
function withoutRackKinds(layout: Layout, rackKinds: readonly KindName[]): Layout {
  return {
    dataHalls: layout.dataHalls.map((hall) => ({
      ...hall,
      rows: hall.rows
        .map((row) => ({
          ...row,
          racks: row.racks.filter(({ rackKind }) => !rackKinds.includes(rackKind)),
        }))
        .filter(({ racks }) => racks.length > 0),
    })),
  };
}

/** The Layout without the placements of the entities, with every Rack and Row in place. */
function withoutPlacementsOf(layout: Layout, providerIds: readonly string[]): Layout {
  const keys = new Set<string>(providerIds.map((providerId) => entityKey(CONNECTION, providerId)));
  return {
    dataHalls: layout.dataHalls.map((hall) => ({
      ...hall,
      rows: hall.rows.map((row) => ({
        ...row,
        racks: row.racks.map((rack) => ({
          ...rack,
          placements: rack.placements.filter(({ entityKey: key }) => !keys.has(key)),
        })),
      })),
    })),
  };
}

/** The identifier of each Row of the Data_Hall with the identifiers of its Racks. */
function idsOf(layout: Layout, regionName = REGION): [string, string[]][] {
  return hallOf(layout, regionName).rows.map(({ id, racks }): [string, string[]] => [
    id,
    racks.map((rack) => rack.id),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Without a Previous_Layout
// ---------------------------------------------------------------------------------------------

describe("mapLayout without a Previous_Layout", () => {
  it("maps one Data_Hall per Region, with the Servers of each Availability_Zone in Rows of their own (Req 3.1 to 3.5)", () => {
    const entities = [host("h1", "az-a"), host("h2", "az-a"), vm("v1", "az-a"), vm("v2", "az-a")];
    const layout = mapLayout({
      inventory: inventoryOf([...entities, vm("v3", "az-b")], [REGION, "region-2"]),
      layoutDefinitions: [],
      previousLayout: { dataHalls: [] },
      options: optionsOf(COMPUTE_REGISTRY),
      declarations: COMPUTE_REGISTRY.declarations,
      hostsAbsent: false,
    }).layout;

    expect(layout.dataHalls.map(({ id }) => id)).toEqual([
      HALL,
      dataHallId(CONNECTION, "region-2"),
    ]);
    expect(hallOf(layout, "region-2").rows).toEqual([]);
    // Each Rack fills middle-out (hall-polish Req 24.1): Host_Rack of 20 from 11, 10; VM_Rack of 30
    // from 16, 15.
    expect(summary(layout)).toEqual([
      "1 az-a: 1:Host_Rack[h2@10 h1@11] 2:VM_Rack[v2@15 v1@16]",
      "2 az-b: 1:VM_Rack[v3@16]",
    ]);
    const [first] = hallOf(layout).rows;
    expect(first?.id).toBe(rowId(HALL, 1));
    expect(first?.racks.map(({ id, slotCount }) => [id, slotCount])).toEqual([
      [rackId(rowId(HALL, 1), 1), 20],
      [rackId(rowId(HALL, 1), 2), 30],
    ]);
  });

  it("fills each Rack up to its Rack_Slots and each Row up to Racks_Per_Row before adding a Row (Req 3.6 to 3.8)", () => {
    const options = optionsOf(COMPUTE_REGISTRY, {
      hostSlotsPerRack: 2,
      vmSlotsPerRack: 1,
      racksPerRow: 2,
    });
    const entities = [
      host("h1", "az-a"),
      host("h2", "az-a"),
      host("h3", "az-a"),
      vm("v1", "az-a"),
      vm("v2", "az-a"),
    ];

    expect(summary(map(entities, { registry: COMPUTE_REGISTRY, options }))).toEqual([
      // The Middle_Out_Order of 2 Rack_Slots is 2, 1.
      "1 az-a: 1:Host_Rack[h2@1 h1@2] 2:Host_Rack[h3@2]",
      "2 az-a: 1:VM_Rack[v1@1] 2:VM_Rack[v2@1]",
    ]);
  });

  it("places Equipment of no single Availability_Zone in the Rows that its Equipment_Kind gives, in consecutive Rack_Slots of its height (Req 3.24, 3.27, 3.28)", () => {
    const layout = map([appliance("a1"), appliance("a2"), vm("v1", "az-a"), resource("r1")]);

    // Height 2 in 40 Rack_Slots: the runs from 20, 21, 19, 22 come first, and 21 and 19 overlap a1.
    expect(summary(layout)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a1@20 a2@22]",
      "2 az-a: 1:VM_Rack[v1@16] 2:Fixture_Resource_Rack[r1@21]",
    ]);
    const [applianceRow] = hallOf(layout).rows;
    expect(applianceRow?.racks[0]?.placements.map(({ slotSpan }) => slotSpan)).toEqual([2, 2]);
  });

  it("orders the new Racks of a Row first, middle, last, and by Rack_Kind name, whichever Racks the Row holds (Req 3.30, 3.32 to 3.34, 3.36)", () => {
    // One Rack_Slot per Equipment item, so each new item needs a new Rack.
    const options = optionsOf(FIXTURE_REGISTRY, {
      hostSlotsPerRack: 1,
      vmSlotsPerRack: 1,
      rackKindSlots: {
        [FIXTURE_KINDS.applianceRack]: 2,
        [FIXTURE_KINDS.resourceRack]: 1,
      },
    });
    // The entity keys sort in the opposite order of the Rack_Kinds.
    const first = map(
      [
        resource("a-res", "az-a"),
        vm("b-vm", "az-a"),
        host("c-host", "az-a"),
        appliance("d-app", "az-a"),
      ],
      { options },
    );

    expect(summary(first)).toEqual([
      "1 az-a: 1:Fixture_Appliance_Rack[d-app@1] 2:Host_Rack[c-host@1] 3:VM_Rack[b-vm@1] 4:Fixture_Resource_Rack[a-res@1]",
    ]);

    const second = map(
      [
        resource("a-res", "az-a"),
        vm("b-vm", "az-a"),
        host("c-host", "az-a"),
        appliance("d-app", "az-a"),
        resource("e-res", "az-a"),
        vm("f-vm", "az-a"),
        host("g-host", "az-a"),
        appliance("h-app", "az-a"),
      ],
      { options, previous: first },
    );

    expect(summary(second)).toEqual([
      "1 az-a: 1:Fixture_Appliance_Rack[d-app@1] 2:Host_Rack[c-host@1] 3:VM_Rack[b-vm@1] 4:Fixture_Resource_Rack[a-res@1] 5:Fixture_Appliance_Rack[h-app@1] 6:Host_Rack[g-host@1] 7:VM_Rack[f-vm@1] 8:Fixture_Resource_Rack[e-res@1]",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// With a Previous_Layout
// ---------------------------------------------------------------------------------------------

describe("mapLayout with a Previous_Layout", () => {
  it("moves no Equipment when only relationships, Power_States, and Health_Signals change (Req 3.12, 3.13)", () => {
    const entities = [host("h1", "az-a"), host("h2", "az-a"), vm("v1", "az-a"), appliance("a1")];
    const before = map(entities);
    const h2 = entityKey(CONNECTION, "h2");
    const changed = entities.map((item) =>
      item.kind === COMPUTE_KINDS.vm
        ? {
            ...item,
            fields: { powerState: "Stopped" },
            healthSignals: [{ name: "status", value: "fault", reportedAt: 5 }],
            pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: [h2] },
          }
        : item,
    );

    expect(map(changed, { previous: before })).toEqual(before);
  });

  it("keeps the Rack_Slots of kept Equipment and fills free Rack_Slots first (Req 3.12, 3.30)", () => {
    const before = map([host("h1", "az-a"), host("h2", "az-a"), host("h3", "az-a")]);
    const after = map(
      [host("h0", "az-a"), host("h1", "az-a"), host("h3", "az-a"), host("h4", "az-a")],
      {
        previous: before,
      },
    );

    // Before: h1@11, h2@10, h3@12. h0 takes h2's freed Rack_Slot 10, the first free one in the
    // Middle_Out_Order, and h4 the next one, 9.
    expect(summary(after)).toEqual(["1 az-a: 1:Host_Rack[h4@9 h0@10 h1@11 h3@12]"]);
    expect(hallOf(after).rows.map(({ id, racks }) => [id, racks.map((rack) => rack.id)])).toEqual(
      hallOf(before).rows.map(({ id, racks }) => [id, racks.map((rack) => rack.id)]),
    );
  });

  it("moves Equipment whose Availability_Zone changed to a Rack of the same Rack_Kind in an allowed Row and keeps the emptied Rack (Req 3.14; design choice 5)", () => {
    const before = map([vm("v1", "az-a"), vm("v2", "az-b")]);
    expect(summary(before)).toEqual(["1 az-a: 1:VM_Rack[v1@16]", "2 az-b: 1:VM_Rack[v2@16]"]);

    const after = map([vm("v1", "az-b"), vm("v2", "az-b")], { previous: before });

    expect(summary(after)).toEqual(["1 az-a: 1:VM_Rack[]", "2 az-b: 1:VM_Rack[v1@15 v2@16]"]);
  });

  it("drops the Racks of Rack_Kinds no longer declared and each Row that held only such Racks, keeping the other Racks in place (Req 9.19)", () => {
    const first = map([appliance("a1"), vm("v1", "az-a"), resource("r1", "az-a")]);
    // A Host added later stands after the Fixture_Resource_Rack.
    const entities = [
      appliance("a1"),
      vm("v1", "az-a"),
      resource("r1", "az-a"),
      host("h1", "az-a"),
    ];
    const enabled = map(entities, { previous: first });
    expect(summary(enabled)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a1@20]",
      "2 az-a: 1:VM_Rack[v1@16] 2:Fixture_Resource_Rack[r1@21] 3:Host_Rack[h1@11]",
    ]);

    const disabled = map(entities, { registry: COMPUTE_REGISTRY, previous: enabled });

    expect(summary(disabled)).toEqual(["2 az-a: 1:VM_Rack[v1@16] 3:Host_Rack[h1@11]"]);
    expect(disabled).toEqual(
      withoutRackKinds(enabled, [FIXTURE_KINDS.applianceRack, FIXTURE_KINDS.resourceRack]),
    );
  });

  it("gives a new Rack an identifier that the Previous_Layout does not hold", () => {
    const options = optionsOf(COMPUTE_REGISTRY, { vmSlotsPerRack: 1 });
    const params = { registry: COMPUTE_REGISTRY, options };
    const first = map([vm("v1", "az-a")], params);
    const second = map([vm("v1", "az-a"), host("h1", "az-a")], { ...params, previous: first });
    const row = rowId(HALL, 1);
    expect(hallOf(second).rows[0]?.racks.map(({ id }) => id)).toEqual([
      rackId(row, 1),
      rackId(row, 2),
    ]);

    // The Host_Rack at position 2 goes, and a new VM_Rack takes position 2.
    const third = map([vm("v1", "az-a"), vm("v2", "az-a")], {
      ...params,
      previous: second,
      hostsAbsent: true,
    });

    expect(summary(third)).toEqual(["1 az-a: 1:VM_Rack[v1@1] 2:VM_Rack[v2@1]"]);
    expect(hallOf(third).rows[0]?.racks.map(({ id }) => id)).toEqual([
      rackId(row, 1),
      rackId(row, 3),
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Enabled Extensions
// ---------------------------------------------------------------------------------------------

describe("mapLayout and the enabled Extensions", () => {
  const entities = [host("h1", "az-a"), vm("v1", "az-a"), appliance("a1"), resource("r1", "az-b")];

  it("holds only Host_Racks, VM_Racks, and Servers in Rows of one Availability_Zone with the Compute_Extension alone (Req 9.17)", () => {
    const layout = map(entities, { registry: COMPUTE_REGISTRY });

    expect(summary(layout)).toEqual(["1 az-a: 1:Host_Rack[h1@11] 2:VM_Rack[v1@16]"]);
  });

  it("holds no Rack while no Extension is enabled, even with a Previous_Layout (Req 9.36)", () => {
    const previous = map(entities);
    const layout = mapLayout({
      inventory: inventoryOf(entities, [REGION, "region-2"]),
      layoutDefinitions: [],
      previousLayout: previous,
      options: optionsOf(EMPTY_REGISTRY),
      declarations: EMPTY_REGISTRY.declarations,
      hostsAbsent: false,
    }).layout;

    expect(layout.dataHalls.map(({ regionName, rows }) => [regionName, rows])).toEqual([
      [REGION, []],
      ["region-2", []],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// With a Layout_Definition
// ---------------------------------------------------------------------------------------------

interface DefinitionParams extends MapParams {
  /** The Regions of the Inventory besides those of the entities. */
  readonly regions?: readonly string[];
}

function mapWith(
  entities: readonly Entity[],
  definition: LayoutDefinition | null,
  params: DefinitionParams = {},
): MapLayoutResult {
  const registry = params.registry ?? FIXTURE_REGISTRY;
  return mapLayout({
    inventory: inventoryOf(entities, params.regions ?? [REGION]),
    layoutDefinitions: definition === null ? [] : [definition],
    previousLayout: params.previous ?? { dataHalls: [] },
    options: params.options ?? optionsOf(registry),
    declarations: registry.declarations,
    hostsAbsent: params.hostsAbsent ?? false,
  });
}

/** A Layout_Definition of the Data_Hall of REGION. */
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

function placed(
  providerId: string,
  equipmentKind: KindName,
  rowPosition: number,
  rackPosition: number,
  firstSlot: number,
): LayoutDefinitionEntry {
  return { providerId, equipmentKind, rowPosition, rackPosition, firstSlot };
}

const VM_SERVER = COMPUTE_KINDS.vmServer;
const HOST_SERVER = COMPUTE_KINDS.hostServer;
const APPLIANCE_UNIT = FIXTURE_KINDS.applianceUnit;

/** Each skipped entry as `providerId reason`, with `unmatched` for an unmatched identifier. */
function reasons(skipped: readonly SkippedEntry[]): string[] {
  return skipped.map((record) =>
    record.kind === "layout-identifier-unmatched"
      ? `${record.entry.providerId} unmatched`
      : `${record.entry.providerId} ${record.reason}`,
  );
}

describe("mapLayout with a Layout_Definition", () => {
  it("places each valid entry in its Row, Rack, and consecutive Rack_Slots and creates every listed Row and Rack, also those without Equipment (Req 3.15; administration Req 3.20)", () => {
    const definition = definitionOf({
      rows: [
        { position: 1, availabilityZone: "az-a" },
        { position: 3, availabilityZone: null },
        { position: 4, availabilityZone: "az-b" },
        { position: 5, availabilityZone: "az-c" },
      ],
      racks: [
        { rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack },
        { rowPosition: 1, position: 3, rackKind: COMPUTE_KINDS.hostRack },
        { rowPosition: 3, position: 1, rackKind: FIXTURE_KINDS.applianceRack },
        { rowPosition: 3, position: 2, rackKind: FIXTURE_KINDS.applianceRack },
      ],
      entries: [
        placed("v1", VM_SERVER, 1, 1, 3),
        placed("h1", HOST_SERVER, 1, 3, 2),
        placed("a1", APPLIANCE_UNIT, 3, 1, 2),
      ],
    });
    const result = mapWith(
      [vm("v1", "az-a"), vm("v2", "az-a"), host("h1", "az-a"), appliance("a1"), vm("vb", "az-b")],
      definition,
    );

    expect(result.skipped).toEqual([]);
    expect(summary(result.layout)).toEqual([
      "1 az-a: 1:VM_Rack[v1@3 v2@16] 3:Host_Rack[h1@2]",
      "3 -: 1:Fixture_Appliance_Rack[a1@2] 2:Fixture_Appliance_Rack[]",
      "4 az-b: 1:VM_Rack[vb@16]",
      "5 az-c: ",
    ]);
    const [first] = hallOf(result.layout).rows;
    expect(first?.id).toBe(rowId(HALL, 1));
    expect(first?.racks.map(({ id }) => id)).toEqual([
      rackId(rowId(HALL, 1), 1),
      rackId(rowId(HALL, 1), 3),
    ]);
    expect(hallOf(result.layout).rows[1]?.racks[0]?.placements[0]?.slotSpan).toBe(2);
  });

  it("applies an entry in place of the Previous_Layout and places the Equipment that it displaces as if new (Req 3.21)", () => {
    const before = map([vm("v1", "az-a"), vm("v2", "az-a"), vm("v3", "az-a")]);
    expect(summary(before)).toEqual(["1 az-a: 1:VM_Rack[v2@15 v1@16 v3@17]"]);

    const definition = definitionOf({
      rows: [{ position: 1, availabilityZone: "az-a" }],
      racks: [{ rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack }],
      // v3 takes the Rack_Slot of v1, and v2 moves within the Rack.
      entries: [placed("v3", VM_SERVER, 1, 1, 16), placed("v2", VM_SERVER, 1, 1, 5)],
    });
    const after = mapWith([vm("v1", "az-a"), vm("v2", "az-a"), vm("v3", "az-a")], definition, {
      previous: before,
    });

    expect(after.skipped).toEqual([]);
    // v1 is placed as new: Rack_Slot 16 is v3's, so v1 takes 15, which v2 left.
    expect(summary(after.layout)).toEqual(["1 az-a: 1:VM_Rack[v2@5 v1@15 v3@16]"]);
    expect(hallOf(after.layout).rows[0]?.racks[0]?.id).toBe(hallOf(before).rows[0]?.racks[0]?.id);
  });

  it("uses the Layout_Definition's option values for the Data_Hall it names only, and none that leave Equipment without a Rack (Req 3.22)", () => {
    const other = (id: string): Entity => ({ ...vm(id, "az-x"), region: "region-2" });
    const entities = [
      vm("v1", "az-a"),
      vm("v2", "az-a"),
      vm("v3", "az-a"),
      appliance("a1"),
      other("v4"),
      other("v5"),
    ];
    const definition = definitionOf({
      options: {
        vmSlotsPerRack: 2,
        racksPerRow: 1,
        // Fixture_Appliance_Unit is two Rack_Slots high and only this Rack_Kind holds it.
        rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 1 },
      },
    });
    const { layout, skipped } = mapWith(entities, definition);

    expect(skipped).toEqual([]);
    expect(summary(layout)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a1@20]",
      "2 az-a: 1:VM_Rack[v2@1 v1@2]",
      "3 az-a: 1:VM_Rack[v3@2]",
    ]);
    const slotCounts = (regionName: string): number[] =>
      hallOf(layout, regionName).rows.flatMap(({ racks }) =>
        racks.map(({ slotCount }) => slotCount),
      );
    expect(slotCounts(REGION)).toEqual([40, 2, 2]);
    expect(summary(layout, "region-2")).toEqual(["1 az-x: 1:VM_Rack[v5@15 v4@16]"]);
    expect(slotCounts("region-2")).toEqual([30]);
  });

  it("skips and records each entry that it cannot honor and places its entity as if the entry were absent (Req 3.16, 3.17, 3.31)", () => {
    const entities = [
      vm("v1", "az-a"),
      vm("v2", "az-a"),
      vm("v3", "az-a"),
      host("h1", "az-a"),
      vm("vb", "az-b"),
      appliance("a1"),
    ];
    const valid = placed("h1", HOST_SERVER, 1, 2, 1);
    const invalid = {
      absent: placed("absent", VM_SERVER, 1, 1, 3),
      outOfZone: placed("vb", VM_SERVER, 1, 1, 4),
      wrongRackKind: placed("v1", VM_SERVER, 1, 2, 2),
      pastLastSlot: placed("a1", APPLIANCE_UNIT, 2, 1, 40),
    };
    const pair = [placed("v2", VM_SERVER, 1, 1, 6), placed("v3", VM_SERVER, 1, 1, 6)];
    const listed = {
      rows: [
        { position: 1, availabilityZone: "az-a" },
        { position: 2, availabilityZone: null },
      ],
      racks: [
        { rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack },
        { rowPosition: 1, position: 2, rackKind: COMPUTE_KINDS.hostRack },
        { rowPosition: 2, position: 1, rackKind: FIXTURE_KINDS.applianceRack },
      ],
    };
    const entries = [valid, ...Object.values(invalid), ...pair];
    const result = mapWith(entities, definitionOf({ ...listed, entries }));

    expect(reasons(result.skipped)).toEqual([
      "absent unmatched",
      "vb row-outside-allowed-rows",
      "v1 rack-kind-mismatch",
      "a1 slots-beyond-rack",
      "v2 overlaps-other-entry",
      "v3 overlaps-other-entry",
    ]);
    expect(result.skipped.map(({ entry }) => entry)).toEqual(entries.slice(1));
    expect(summary(result.layout)).toEqual([
      "1 az-a: 1:VM_Rack[v2@15 v1@16 v3@17] 2:Host_Rack[h1@1]",
      "2 -: 1:Fixture_Appliance_Rack[a1@20]",
      "3 az-b: 1:VM_Rack[vb@16]",
    ]);
    for (const left of [...Object.values(invalid).map((entry) => [entry]), pair]) {
      const without = entries.filter((entry) => !left.includes(entry));
      expect(
        mapWith(entities, definitionOf({ ...listed, entries: without })).layout,
        JSON.stringify(left),
      ).toEqual(result.layout);
    }
  });

  it("replaces a Rack of another Rack_Kind at a listed position and leaves out each unlisted Rack and Row without Equipment (administration Req 3.27, 3.28)", () => {
    const before = map([
      host("h1", "az-a"),
      vm("v1", "az-a"),
      resource("r1", "az-a"),
      vm("vb", "az-b"),
    ]);
    expect(summary(before)).toEqual([
      "1 az-a: 1:Host_Rack[h1@11] 2:VM_Rack[v1@16] 3:Fixture_Resource_Rack[r1@21]",
      "2 az-b: 1:VM_Rack[vb@16]",
    ]);

    const definition = definitionOf({
      rows: [{ position: 1, availabilityZone: "az-a" }],
      racks: [{ rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack }],
    });
    const { layout } = mapWith(
      [host("h1", "az-a"), vm("v1", "az-a"), resource("r1", "az-a")],
      definition,
      {
        previous: before,
      },
    );

    expect(summary(layout)).toEqual([
      "1 az-a: 1:VM_Rack[] 2:VM_Rack[v1@16] 3:Fixture_Resource_Rack[r1@21] 4:Host_Rack[h1@11]",
    ]);
    const row = rowId(HALL, 1);
    expect(hallOf(layout).rows[0]?.racks.map(({ id }) => id)).toEqual([
      rackId(row, 4),
      rackId(row, 2),
      rackId(row, 3),
      rackId(row, 5),
    ]);
  });

  it("gives a Row of the Previous_Layout at a listed position the listed Availability_Zone and moves the Equipment that it leaves outside the allowed Rows (administration Req 3.20; Req 3.14)", () => {
    const before = map([vm("v1", "az-a"), vm("v2", "az-b")]);
    const definition = definitionOf({
      rows: [{ position: 1, availabilityZone: "az-b" }],
      racks: [{ rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack }],
    });
    const { layout } = mapWith([vm("v1", "az-a"), vm("v2", "az-b")], definition, {
      previous: before,
    });

    expect(summary(layout)).toEqual([
      "1 az-b: 1:VM_Rack[]",
      "2 az-b: 1:VM_Rack[v2@16]",
      "3 az-a: 1:VM_Rack[v1@16]",
    ]);
    expect(hallOf(layout).rows[0]?.id).toBe(rowId(HALL, 1));
  });

  it("leaves out listed Racks of undeclared Rack_Kinds and listed Host_Racks while hostsAbsent is set, with each listed Row that keeps none of its listed Racks (Req 3.35; administration Req 3.26)", () => {
    const definition = definitionOf({
      rows: [
        { position: 1, availabilityZone: "az-a" },
        { position: 2, availabilityZone: "az-a" },
        { position: 3, availabilityZone: null },
      ],
      racks: [
        { rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.hostRack },
        { rowPosition: 1, position: 2, rackKind: COMPUTE_KINDS.vmRack },
        { rowPosition: 2, position: 1, rackKind: COMPUTE_KINDS.hostRack },
        { rowPosition: 3, position: 1, rackKind: "Undeclared_Rack" as KindName },
      ],
    });
    const { layout } = mapWith([vm("v1", "az-a")], definition, { hostsAbsent: true });

    expect(summary(layout)).toEqual(["1 az-a: 2:VM_Rack[v1@16]"]);
  });

  // The Property 12 counterexample of task 6.9: the listed Row gave the Row of the Previous_Layout
  // at its position no Availability_Zone, so the VM moved to a new Row 2 and Row 1 stayed empty.
  it.each([
    { name: "an undeclared Rack_Kind", rackKind: "Retired_Rack" as KindName, hostsAbsent: false },
    {
      name: "a Host_Rack while hostsAbsent is set",
      rackKind: COMPUTE_KINDS.hostRack,
      hostsAbsent: true,
    },
  ])(
    "keeps the Layout when mapped again with its output as the Previous_Layout, where the only listed Rack of a listed Row is of $name (Req 3.11, 3.12; administration Req 3.26)",
    ({ rackKind, hostsAbsent }) => {
      const definition = definitionOf({
        rows: [{ position: 1, availabilityZone: null }],
        racks: [{ rowPosition: 1, position: 1, rackKind }],
      });
      let previous: Layout = { dataHalls: [] };
      for (let mapping = 1; mapping <= 3; mapping += 1) {
        const { layout, skipped } = mapWith([vm("vm-1", "az-a")], definition, {
          registry: COMPUTE_REGISTRY,
          previous,
          hostsAbsent,
        });

        expect(skipped).toEqual([]);
        expect(summary(layout), `mapping ${mapping}`).toEqual(["1 az-a: 1:VM_Rack[vm-1@16]"]);
        expect(hallOf(layout).rows[0]?.id).toBe(rowId(HALL, 1));
        if (mapping > 1) {
          expect(layout, `mapping ${mapping}`).toEqual(previous);
        }
        previous = layout;
      }
    },
  );

  it("records the entries of a Data_Hall that holds none of their entities as unmatched, and ignores a Layout_Definition of another Cloud_Connection (Req 3.16)", () => {
    const entities = [vm("v1", "az-a"), { ...vm("v9", "az-x"), region: "region-2" }];
    const withoutDefinition = mapWith(entities, null).layout;
    const entry = placed("v9", VM_SERVER, 1, 1, 1);
    const listed = {
      rows: [{ position: 1, availabilityZone: "az-a" }],
      racks: [{ rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack }],
    };

    // v9 is in the Data_Hall of region-2, not in the one that the Layout_Definition names.
    const otherHall = mapWith(entities, definitionOf({ ...listed, entries: [entry] }));
    expect(otherHall.skipped).toEqual([expect.objectContaining({ dataHall: HALL, entry })]);
    expect(reasons(otherHall.skipped)).toEqual(["v9 unmatched"]);

    // No Data_Hall of region-9 exists.
    const missingHall = mapWith(
      entities,
      definitionOf({ ...listed, regionName: "region-9", entries: [entry] }),
    );
    expect(missingHall.layout).toEqual(withoutDefinition);
    expect(missingHall.skipped).toEqual([
      expect.objectContaining({
        kind: "layout-identifier-unmatched",
        dataHall: dataHallId(CONNECTION, "region-9"),
        entry,
      }),
    ]);

    const otherConnection = mapWith(
      entities,
      definitionOf({ ...listed, connectionId: "conn-2" as ConnectionId, entries: [entry] }),
    );
    expect(otherConnection).toEqual({ layout: withoutDefinition, skipped: [], rePlaced: [] });
  });
});

// ---------------------------------------------------------------------------------------------
// Task 6.14
// ---------------------------------------------------------------------------------------------

// The cases that task 6.14 lists, each with its test:
// - A Cloud_Connection without Hosts gets only VM_Racks among the Rack_Kinds of the
//   Compute_Extension (Req 3.9): "creates, of the Rack_Kinds of the Compute_Extension, only
//   VM_Racks ...". A Layout_Definition that lists a Host_Rack while hostsAbsent is set: "leaves out
//   listed Racks of undeclared Rack_Kinds and listed Host_Racks while hostsAbsent is set" in
//   "mapLayout with a Layout_Definition".
// - Previous_Layout placements past a shrunk slot count or Racks_Per_Row are placed as new
//   (Req 3.23): "places Equipment past a shrunk number of Rack_Slots ...".
// - A Rack that loses its last Equipment item keeps its position (design choice 5): "keeps a Rack
//   that loses its last Equipment item ...". A Rack that its Equipment leaves for another
//   Availability_Zone: "moves Equipment whose Availability_Zone changed ..." in "mapLayout with a
//   Previous_Layout".
// - A Cloud_Connection that had Hosts and then reports none loses its Host_Racks and each Row of
//   only Host_Racks, every other Rack keeps its position, and a later Host brings Host_Racks back
//   (Req 3.30, 3.35): "leaves out the Host_Racks and each Row of only Host_Racks ...".
// - A new Availability_Zone adds a Row after the last Row (design choice 6): "adds the Row of a new
//   Availability_Zone after the last Row ...".
// - A Rack_Kind with no stated position stands last (Req 3.33): "orders the new Racks of a Row
//   first, middle, last, and by Rack_Kind name, whichever Racks the Row holds" in "mapLayout without
//   a Previous_Layout" puts a Fixture_Resource_Rack after a Fixture_Appliance_Rack (first) and after
//   a Host_Rack and a VM_Rack (middle) in one Row, in a fresh mapping and with a Previous_Layout.
//   "states no position for the Fixture_Resource_Rack ..." below checks the fixture for it.
// - An enabled Extension keeps every Rack in place and adds its Racks after them (Req 3.30): "keeps
//   every Equipment item, Rack, and Row of the Previous_Layout when an Extension is enabled ...".
describe("task 6.14: Layout_Mapper cases (Req 3.9, 3.23, 3.30, 3.33, 3.35; design choices 5 and 6)", () => {
  it.each([{ hostsAbsent: true }, { hostsAbsent: false }])(
    "creates, of the Rack_Kinds of the Compute_Extension, only VM_Racks in every Data_Hall of a Cloud_Connection that reports no Host, with hostsAbsent $hostsAbsent (Req 3.9)",
    ({ hostsAbsent }) => {
      // Where the Capability_Set lacks `hosts`, the Inventory holds no Host (Req 9.10;
      // normalize.test.ts), and the State_Sync sets hostsAbsent from each such full refresh
      // (Req 3.35). The mapper gives VM_Racks only with the flag either way.
      const options = optionsOf(COMPUTE_REGISTRY, { vmSlotsPerRack: 2, racksPerRow: 2 });
      const inRegion2 = (id: string, zone: string): Entity => ({
        ...vm(id, zone),
        region: "region-2",
      });
      const regions = [REGION, "region-2", "region-3"];
      const refreshes = [
        [
          ...["v1", "v2", "v3", "v4", "v5"].map((id) => vm(id, "az-a")),
          vm("v6", "az-b"),
          ...["w1", "w2", "w3"].map((id) => inRegion2(id, "az-x")),
        ],
        // v2 goes, v3 moves to az-b, and v7 and w4 are new, w4 in a new Availability_Zone.
        [
          ...["v1", "v4", "v5"].map((id) => vm(id, "az-a")),
          ...["v3", "v6", "v7"].map((id) => vm(id, "az-b")),
          ...["w1", "w2", "w3"].map((id) => inRegion2(id, "az-x")),
          inRegion2("w4", "az-y"),
        ],
      ];

      let previous: Layout = { dataHalls: [] };
      for (const [index, entities] of refreshes.entries()) {
        const { layout, skipped } = mapWith(entities, null, {
          registry: COMPUTE_REGISTRY,
          options,
          previous,
          hostsAbsent,
          regions,
        });

        expect(skipped).toEqual([]);
        const rackKinds = layout.dataHalls.map(({ regionName, rows }) => [
          regionName,
          [...new Set(rows.flatMap(({ racks }) => racks.map(({ rackKind }) => rackKind)))],
        ]);
        expect(rackKinds, `refresh ${index + 1}`).toEqual([
          [REGION, [COMPUTE_KINDS.vmRack]],
          ["region-2", [COMPUTE_KINDS.vmRack]],
          ["region-3", []],
        ]);
        const placedKeys = layout.dataHalls.flatMap(({ rows }) =>
          rows.flatMap(({ racks }) => racks.flatMap(({ placements }) => placements)),
        );
        expect(placedKeys, `refresh ${index + 1}`).toHaveLength(entities.length);
        previous = layout;
      }
    },
  );

  it("places Equipment past a shrunk number of Rack_Slots or in a Rack past a shrunk Racks_Per_Row as if the Previous_Layout did not hold it (Req 3.23)", () => {
    const entities = [
      appliance("a1"),
      appliance("a2"),
      ...["h1", "h2", "h3"].map((id) => host(id, "az-a")),
      ...["v1", "v2", "v3", "v4"].map((id) => vm(id, "az-a")),
    ];
    // The Middle_Out_Order (hall-polish Req 24.1) of 4 Rack_Slots is 3, 2, 4, 1, of 2 Rack_Slots
    // 2, 1, and of height 2 in 5 Rack_Slots 3, 2, 4, 1.
    const wide = optionsOf(FIXTURE_REGISTRY, {
      hostSlotsPerRack: 4,
      vmSlotsPerRack: 2,
      racksPerRow: 3,
      rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 5 },
    });
    // h4 leaves after the first mapping, so Rack_Slot 1 of the Host_Rack is free.
    const first = map([host("h4", "az-a"), ...entities], { options: wide });
    const before = map(entities, { options: wide, previous: first });
    expect(summary(before)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a2@1 a1@3]",
      "2 az-a: 1:Host_Rack[h2@2 h1@3 h3@4] 2:VM_Rack[v2@1 v1@2] 3:VM_Rack[v4@1 v3@2]",
    ]);

    const narrow = optionsOf(FIXTURE_REGISTRY, {
      hostSlotsPerRack: 2,
      vmSlotsPerRack: 2,
      racksPerRow: 2,
      rackKindSlots: { [FIXTURE_KINDS.applianceRack]: 3 },
    });
    const after = map(entities, { options: narrow, previous: before });

    // a1 reaches Rack_Slot 4 of 3, h1 and h3 lie past Rack_Slot 2, and v3 and v4 are in Rack 3 of
    // a Row of 2 Racks. h1 takes the free Rack_Slot 1, and the others go to new Racks and a new Row.
    // The appliance Rack's count changed from 5 to 3, so a2 is re-placed within it around the
    // middle of 3 Rack_Slots, at 2 (hall-polish Req 24.5, 40.3); the Host_Rack's h2 stays at 2.
    expect(summary(after)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a2@2] 2:Fixture_Appliance_Rack[a1@2]",
      "2 az-a: 1:Host_Rack[h1@1 h2@2] 2:VM_Rack[v2@1 v1@2]",
      "3 az-a: 1:Host_Rack[h3@2] 2:VM_Rack[v4@1 v3@2]",
    ]);
    expect(hallOf(after).rows.map(({ racks }) => racks.map(({ slotCount }) => slotCount))).toEqual([
      [3, 3],
      [2, 2],
      [2, 2],
    ]);
    const displaced = ["a1", "h1", "h3", "v3", "v4"];
    expect(after).toEqual(
      map(entities, { options: narrow, previous: withoutPlacementsOf(before, displaced) }),
    );
  });

  it("keeps a Rack that loses its last Equipment item, and its Row, with their identifiers and positions, and fills the Rack again first (design choice 5)", () => {
    const options = optionsOf(FIXTURE_REGISTRY, { vmSlotsPerRack: 1 });
    const before = map([appliance("a1"), host("h1", "az-a"), vm("v1", "az-a"), vm("v2", "az-a")], {
      options,
    });
    expect(summary(before)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a1@20]",
      "2 az-a: 1:Host_Rack[h1@11] 2:VM_Rack[v1@1] 3:VM_Rack[v2@1]",
    ]);

    // a1 and v1 go: the only Rack of Row 1 and the middle VM_Rack of Row 2 lose their last item.
    const remaining = [host("h1", "az-a"), vm("v2", "az-a")];
    const emptied = map(remaining, { options, previous: before });

    expect(summary(emptied)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[]",
      "2 az-a: 1:Host_Rack[h1@11] 2:VM_Rack[] 3:VM_Rack[v2@1]",
    ]);
    expect(emptied).toEqual(withoutPlacementsOf(before, ["a1", "v1"]));
    expect(map(remaining, { options, previous: emptied })).toEqual(emptied);

    const refilled = map([appliance("a2"), ...remaining, vm("v3", "az-a")], {
      options,
      previous: emptied,
    });

    expect(summary(refilled)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a2@20]",
      "2 az-a: 1:Host_Rack[h1@11] 2:VM_Rack[v3@1] 3:VM_Rack[v2@1]",
    ]);
    expect(idsOf(refilled)).toEqual(idsOf(before));
  });

  it("leaves out the Host_Racks and each Row of only Host_Racks once no Host is reported, keeps every other Rack and Row in place, and adds Host_Racks after the last Rack or Row once a Host is reported again (Req 3.30, 3.35)", () => {
    const others = [appliance("a1"), vm("v1", "az-a"), resource("r1", "az-a"), vm("v2", "az-c")];
    const hosts = [host("h1", "az-a"), host("h2", "az-b")];
    const before = map([...hosts, ...others]);
    expect(summary(before)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a1@20]",
      "2 az-a: 1:Host_Rack[h1@11] 2:VM_Rack[v1@16] 3:Fixture_Resource_Rack[r1@21]",
      "3 az-b: 1:Host_Rack[h2@11]",
      "4 az-c: 1:VM_Rack[v2@16]",
    ]);

    // A full refresh reports no Host, and the State_Sync sets hostsAbsent.
    const absent = map(others, { previous: before, hostsAbsent: true });

    expect(summary(absent)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a1@20]",
      "2 az-a: 2:VM_Rack[v1@16] 3:Fixture_Resource_Rack[r1@21]",
      "4 az-c: 1:VM_Rack[v2@16]",
    ]);
    expect(absent).toEqual(withoutRackKinds(before, [COMPUTE_KINDS.hostRack]));
    // Until a Host is reported again, each mapping gives the same Layout.
    expect(map(others, { previous: absent, hostsAbsent: true })).toEqual(absent);

    // A full refresh reports Hosts again, and the State_Sync clears hostsAbsent.
    const back = map([...hosts, ...others], { previous: absent });

    expect(summary(back)).toEqual([
      "1 -: 1:Fixture_Appliance_Rack[a1@20]",
      "2 az-a: 2:VM_Rack[v1@16] 3:Fixture_Resource_Rack[r1@21] 4:Host_Rack[h1@11]",
      "4 az-c: 1:VM_Rack[v2@16]",
      "5 az-b: 1:Host_Rack[h2@11]",
    ]);
    expect(withoutRackKinds(back, [COMPUTE_KINDS.hostRack])).toEqual(absent);
    const hostRacks = hallOf(back).rows.flatMap(({ racks }) =>
      racks.filter(({ rackKind }) => rackKind === COMPUTE_KINDS.hostRack).map(({ id }) => id),
    );
    expect(hostRacks).toEqual([rackId(rowId(HALL, 2), 4), rackId(rowId(HALL, 5), 1)]);
    expect(hallOf(back).rows.at(-1)?.id).toBe(rowId(HALL, 5));
  });

  it("adds the Row of a new Availability_Zone after the last Row, with a new identifier, also where a lower Row position is free (design choice 6)", () => {
    const before = map([vm("v1", "az-b"), vm("v2", "az-c")]);
    const after = map([vm("v0", "az-a"), vm("v1", "az-b"), vm("v2", "az-c")], { previous: before });

    expect(summary(after)).toEqual([
      "1 az-b: 1:VM_Rack[v1@16]",
      "2 az-c: 1:VM_Rack[v2@16]",
      "3 az-a: 1:VM_Rack[v0@16]",
    ]);
    expect(hallOf(after).rows.slice(0, 2)).toEqual(hallOf(before).rows);
    expect(hallOf(after).rows[2]?.id).toBe(rowId(HALL, 3));
    expect(hallOf(before).rows.map(({ id }) => id)).not.toContain(rowId(HALL, 3));

    // Disabling the fixture Extension drops Row 1, which held only a Fixture_Appliance_Rack
    // (Req 9.19), so Row position 1 is free.
    const params = { registry: COMPUTE_REGISTRY };
    const withFixture = map([appliance("a1"), vm("v1", "az-b"), vm("v2", "az-c")]);
    const gap = map([vm("v1", "az-b"), vm("v2", "az-c")], { ...params, previous: withFixture });
    expect(summary(gap)).toEqual(["2 az-b: 1:VM_Rack[v1@16]", "3 az-c: 1:VM_Rack[v2@16]"]);

    const added = map([vm("v0", "az-a"), vm("v1", "az-b"), vm("v2", "az-c")], {
      ...params,
      previous: gap,
    });

    expect(summary(added)).toEqual([
      "2 az-b: 1:VM_Rack[v1@16]",
      "3 az-c: 1:VM_Rack[v2@16]",
      "4 az-a: 1:VM_Rack[v0@16]",
    ]);
    expect(hallOf(added).rows.map(({ id }) => id)).toEqual([
      rowId(HALL, 2),
      rowId(HALL, 3),
      rowId(HALL, 4),
    ]);
  });

  it("states no position for the Fixture_Resource_Rack, so the Rack ordering test covers a Rack_Kind without a stated position (Req 3.33)", () => {
    const rackKind = fixtureDeclaration.rackKinds.find(
      ({ name }) => name === FIXTURE_KINDS.resourceRack,
    );

    expect(rackKind).toBeDefined();
    expect(rackKind).not.toHaveProperty("position");
  });

  it("keeps every Equipment item, Rack, and Row of the Previous_Layout when an Extension is enabled, and adds its Racks after the last Rack of a Row or in a new Row after the last Row (Req 3.30)", () => {
    const compute = [host("h1", "az-a"), vm("v1", "az-a"), vm("v2", "az-b")];
    const before = map(compute, { registry: COMPUTE_REGISTRY });
    expect(summary(before)).toEqual([
      "1 az-a: 1:Host_Rack[h1@11] 2:VM_Rack[v1@16]",
      "2 az-b: 1:VM_Rack[v2@16]",
    ]);

    const enabled = map([...compute, appliance("a1"), resource("r1", "az-b")], {
      previous: before,
    });

    expect(summary(enabled)).toEqual([
      "1 az-a: 1:Host_Rack[h1@11] 2:VM_Rack[v1@16]",
      "2 az-b: 1:VM_Rack[v2@16] 2:Fixture_Resource_Rack[r1@21]",
      "3 -: 1:Fixture_Appliance_Rack[a1@20]",
    ]);
    expect(
      withoutRackKinds(enabled, [FIXTURE_KINDS.applianceRack, FIXTURE_KINDS.resourceRack]),
    ).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------
// Smoke test over the generated inputs
// ---------------------------------------------------------------------------------------------

describe("mapLayout over generated inputs", () => {
  it("maps every generated input without throwing and records only entries of its Layout_Definition", () => {
    for (const registry of [FIXTURE_REGISTRY, COMPUTE_REGISTRY, EMPTY_REGISTRY]) {
      for (const arb of [
        arbLayoutInput({ registry, mapper: mapLayout }),
        arbLayoutInput({ registry }),
      ]) {
        fc.assert(
          fc.property(arb, ({ input }) => {
            const entries = input.layoutDefinitions.flatMap(({ entries }) => entries);
            for (const { entry } of mapLayout(input).skipped) {
              expect(entries).toContain(entry);
            }
          }),
          { numRuns: 25, seed: 6_200 },
        );
      }
    }
  });
});
