import {
  COMPUTE_KINDS,
  type ConnectionId,
  type KindName,
  type LayoutDefinition,
  type LayoutDefinitionEntry,
  type LayoutDefinitionRack,
  type ProviderId,
  type TopologyDefinitionFile,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { componentKey, entityKey } from "../core/keys.js";
import { resolveLayoutOptions } from "../layout/options.js";
import {
  checkDerivedReferences,
  checkLayoutFile,
  checkTopologyKeys,
  checkTopologyReferences,
  type ReportedHallItems,
} from "./records.js";

const CONNECTION = "conn-1" as ConnectionId;
const REGION = "region-a";

/** The options in effect without a Layout_Definition: 20 Host_Rack, 40 VM_Rack and fixture slots. */
const OPTIONS = resolveLayoutOptions({
  registry: FIXTURE_REGISTRY,
  config: {},
  layoutDefinition: null,
});

const id = (value: string) => value as ProviderId;

function entry(
  providerId: string,
  equipmentKind: KindName,
  rowPosition: number,
  rackPosition: number,
  firstSlot: number,
): LayoutDefinitionEntry {
  return { providerId: id(providerId), equipmentKind, rowPosition, rackPosition, firstSlot };
}

function rack(rowPosition: number, position: number, rackKind: KindName): LayoutDefinitionRack {
  return { rowPosition, position, rackKind };
}

function layout(parts: Partial<LayoutDefinition>): LayoutDefinition {
  return {
    connectionId: CONNECTION,
    regionName: REGION,
    rows: [{ position: 1, availabilityZone: "zone-a" }],
    racks: [],
    entries: [],
    ...parts,
  };
}

function check(definition: LayoutDefinition) {
  return checkLayoutFile(definition, FIXTURE_REGISTRY, OPTIONS);
}

const { hostServer, vmServer, hostRack } = COMPUTE_KINDS;
const { applianceUnit, applianceRack } = FIXTURE_KINDS;

describe("checkLayoutFile", () => {
  it("accepts a Layout_Definition without these errors", () => {
    const definition = layout({
      racks: [rack(1, 1, hostRack), rack(1, 2, applianceRack)],
      entries: [
        entry("host-1", hostServer, 1, 1, 1),
        entry("app-1", applianceUnit, 1, 2, 1),
        entry("app-2", applianceUnit, 1, 2, 3),
        // A Rack that the file does not list takes the one Rack_Kind that lists VM_Server.
        entry("vm-1", vmServer, 1, 3, 1),
      ],
    });
    expect(check(definition)).toEqual([]);
  });

  it("names the Rack, the shared Rack_Slots, and both entities of overlapping entries (Req 3.4)", () => {
    const definition = layout({
      racks: [rack(1, 1, applianceRack)],
      entries: [entry("app-1", applianceUnit, 1, 1, 1), entry("app-2", applianceUnit, 1, 1, 2)],
    });
    expect(check(definition)).toEqual([
      {
        reason:
          'The entries entries[0] and entries[1] share Rack_Slot 2 of the Rack at position 1 of Row 1: the entities "app-1" and "app-2"',
        path: ["entries", 1, "firstSlot"],
      },
    ]);
  });

  it("names the entity and the Rack_Slots of several entries for one entity (Req 3.5)", () => {
    const definition = layout({
      racks: [rack(1, 1, applianceRack)],
      entries: [entry("app-1", applianceUnit, 1, 1, 1), entry("app-1", applianceUnit, 1, 1, 5)],
    });
    expect(check(definition)).toEqual([
      {
        reason:
          'The entity "app-1" has 2 entries: Rack_Slots 1 to 2 of the Rack at position 1 of Row 1 (entries[0]); Rack_Slots 5 to 6 of the Rack at position 1 of Row 1 (entries[1])',
        path: ["entries", 1, "providerId"],
      },
    ]);
  });

  describe("an entry in a Rack without a fitting Rack_Kind (Req 3.6)", () => {
    it("names the Rack and the Equipment_Kind where the file gives the Rack no Rack_Kind", () => {
      // No Rack_Kind lists both Host_Server and VM_Server, so the unlisted Rack has none.
      const definition = layout({
        entries: [entry("host-1", hostServer, 1, 1, 1), entry("vm-1", vmServer, 1, 1, 2)],
      });
      expect(check(definition)).toEqual([
        {
          reason:
            'The entry entries[0] places Equipment of the Equipment_Kind "Host_Server" in the Rack at position 1 of Row 1, to which the Layout_Definition gives no Rack_Kind',
          path: ["entries", 0, "rackPosition"],
        },
        {
          reason:
            'The entry entries[1] places Equipment of the Equipment_Kind "VM_Server" in the Rack at position 1 of Row 1, to which the Layout_Definition gives no Rack_Kind',
          path: ["entries", 1, "rackPosition"],
        },
      ]);
    });

    it("names the Rack and the Equipment_Kind where the Rack_Kind does not list it", () => {
      const definition = layout({
        racks: [rack(1, 1, hostRack)],
        entries: [entry("vm-1", vmServer, 1, 1, 1)],
      });
      expect(check(definition)).toEqual([
        {
          reason:
            'The entry entries[0] places Equipment of the Equipment_Kind "VM_Server" in the Rack at position 1 of Row 1, whose Rack_Kind "Host_Rack" does not list that Equipment_Kind',
          path: ["entries", 0, "equipmentKind"],
        },
      ]);
    });
  });

  it("names the entity, the Rack, and the range beyond the file's number of Rack_Slots (Req 3.7)", () => {
    const definition = layout({
      options: { hostSlotsPerRack: 4 },
      racks: [rack(1, 1, hostRack), rack(1, 2, applianceRack)],
      entries: [entry("host-1", hostServer, 1, 1, 5), entry("app-1", applianceUnit, 1, 2, 40)],
    });
    expect(check(definition)).toEqual([
      {
        reason:
          'The entry entries[0] places the entity "host-1" in Rack_Slot 5 of the Rack at position 1 of Row 1, beyond the 4 Rack_Slots that the Layout_Definition gives its Rack_Kind "Host_Rack"',
        path: ["entries", 0, "firstSlot"],
      },
      {
        reason:
          'The entry entries[1] places the entity "app-1" in Rack_Slots 40 to 41 of the Rack at position 2 of Row 1, beyond the 40 Rack_Slots that the Layout_Definition gives its Rack_Kind "Fixture_Appliance_Rack"',
        path: ["entries", 1, "firstSlot"],
      },
    ]);
  });

  describe("a Row beyond Racks_Per_Row (Req 3.8)", () => {
    it("names the Row that holds more Racks than the file's Racks_Per_Row", () => {
      const definition = layout({
        options: { racksPerRow: 2 },
        racks: [rack(1, 1, hostRack), rack(1, 2, hostRack)],
        // An entry's Rack that the file does not list counts too.
        entries: [entry("host-1", hostServer, 1, 3, 1)],
      });
      expect(check(definition)).toEqual([
        {
          reason:
            "Row 1 holds 3 Racks, more than the Racks_Per_Row of 2 that the Layout_Definition gives",
          path: ["rows", 0],
        },
        {
          reason:
            "Row 1 has a Rack at position 3, beyond the Racks_Per_Row of 2 that the Layout_Definition gives",
          path: ["entries", 0, "rackPosition"],
        },
      ]);
    });

    it("names the Row of a listed Rack at a position beyond Racks_Per_Row", () => {
      const definition = layout({
        options: { racksPerRow: 2 },
        racks: [rack(1, 5, hostRack)],
      });
      expect(check(definition)).toEqual([
        {
          reason:
            "Row 1 has a Rack at position 5, beyond the Racks_Per_Row of 2 that the Layout_Definition gives",
          path: ["racks", 0, "position"],
        },
      ]);
    });
  });

  it("names the Equipment_Kind, its height, and the numbers of Rack_Slots that cannot hold it (Req 3.23)", () => {
    const definition = layout({ options: { rackKindSlots: { [applianceRack]: 1 } } });
    expect(check(definition)).toEqual([
      {
        reason:
          'The Equipment_Kind "Fixture_Appliance_Unit" has the height 2, more than the numbers of Rack_Slots that the Layout_Definition gives each Rack_Kind that lists it: 1 for "Fixture_Appliance_Rack"',
        path: ["options", "rackKindSlots", "Fixture_Appliance_Rack"],
      },
    ]);
  });

  describe("two Rows or two Racks at one position (Req 3.24)", () => {
    it("names the position and both Rows", () => {
      const definition = layout({
        rows: [
          { position: 1, availabilityZone: "zone-a" },
          { position: 1, availabilityZone: null },
        ],
      });
      expect(check(definition)).toEqual([
        {
          reason: "The Rows rows[0] and rows[1] are both at position 1 in the Data_Hall",
          path: ["rows", 1, "position"],
        },
      ]);
    });

    it("names the position and both Racks", () => {
      const definition = layout({ racks: [rack(1, 2, hostRack), rack(1, 2, applianceRack)] });
      expect(check(definition)).toEqual([
        {
          reason: "The Racks racks[0] and racks[1] are both at position 2 of Row 1",
          path: ["racks", 1, "position"],
        },
      ]);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Topology_Definition files
// ---------------------------------------------------------------------------------------------

function topology(parts: Partial<TopologyDefinitionFile>): TopologyDefinitionFile {
  return {
    connectionId: CONNECTION,
    regionName: REGION,
    entities: [],
    components: [],
    links: [],
    memberships: [],
    ...parts,
  };
}

const appliance = (providerId: string) => ({
  kind: FIXTURE_KINDS.appliance,
  id: id(providerId),
  name: providerId,
  region: REGION,
  availabilityZone: "none",
  fields: { serial: `S-${providerId}` },
});

const port = (providerId: string, entityId: string) => ({
  kind: FIXTURE_KINDS.port,
  id: id(providerId),
  name: providerId,
  entityId: id(entityId),
  fields: { mac: `mac-${providerId}` },
});

const cable = (providerId: string, a: string, b: string) => ({
  kind: FIXTURE_KINDS.cable,
  id: id(providerId),
  componentIds: [id(a), id(b)] as [ProviderId, ProviderId],
});

const membership = (memberId: string, groupEntityId: string) => ({
  associationKind: FIXTURE_KINDS.segmentMembership,
  memberId: id(memberId),
  groupEntityId: id(groupEntityId),
});

describe("checkTopologyKeys (Req 5.7)", () => {
  it("accepts entries with distinct keys", () => {
    const file = topology({
      entities: [appliance("app-1")],
      components: [port("p-1", "app-1"), port("p-2", "app-1")],
      links: [cable("c-1", "p-1", "p-2")],
    });
    expect(checkTopologyKeys(file)).toEqual([]);
  });

  it("names the key and the field paths of two entries of one list with the same key", () => {
    const file = topology({ entities: [appliance("app-1"), appliance("app-1")] });
    const key = entityKey(CONNECTION, id("app-1"));
    expect(checkTopologyKeys(file)).toEqual([
      {
        reason: `The entries entities[0] and entities[1] have the same key ${JSON.stringify(key)}`,
        path: ["entities", 1, "id"],
      },
    ]);
  });

  it("names an entity and a Component that share one key", () => {
    const file = topology({
      entities: [appliance("shared")],
      components: [port("shared", "shared")],
    });
    const key = componentKey(CONNECTION, id("shared"));
    expect(checkTopologyKeys(file)).toEqual([
      {
        reason: `The entries entities[0] and components[0] have the same key ${JSON.stringify(key)}`,
        path: ["components", 0, "id"],
      },
    ]);
  });
});

describe("checkTopologyReferences (Req 5.9)", () => {
  /** A reported Host in the file's Region with one Component, and a Host of another Region. */
  const reported: ReportedHallItems = {
    entities: [
      { key: entityKey(CONNECTION, id("host-1")), region: REGION },
      { key: entityKey(CONNECTION, id("host-9")), region: "region-b" },
    ],
    components: [
      {
        key: componentKey(CONNECTION, id("host-1-port")),
        entityKey: entityKey(CONNECTION, id("host-1")),
      },
    ],
    links: [],
  };

  it("accepts references that the file or the reported Inventory of the Data_Hall holds", () => {
    const file = topology({
      entities: [
        appliance("app-1"),
        { kind: FIXTURE_KINDS.segment, id: id("seg-1"), name: "seg-1", region: REGION },
      ],
      components: [port("p-1", "app-1"), port("p-2", "host-1")],
      links: [cable("c-1", "p-1", "host-1-port")],
      memberships: [membership("p-2", "seg-1"), membership("host-1-port", "seg-1")],
    });
    expect(checkTopologyReferences(file, reported)).toEqual([]);
  });

  it("names the entry and the missing entity of a Component, counting only the named Data_Hall", () => {
    const file = topology({ components: [port("p-1", "host-9")] });
    expect(checkTopologyReferences(file, reported)).toEqual([
      {
        reason:
          'The entry components[0], the Fixture_Port "p-1", names as its entity "host-9", which neither the Topology_Definition nor the reported Inventory of the Data_Hall holds',
        path: ["components", 0, "entityId"],
      },
    ]);
  });

  it("names the entry and the missing Component of a Link", () => {
    const file = topology({
      entities: [appliance("app-1")],
      components: [port("p-1", "app-1")],
      links: [cable("c-1", "p-1", "p-missing")],
    });
    expect(checkTopologyReferences(file, reported)).toEqual([
      {
        reason:
          'The entry links[0], the Fixture_Cable "c-1", names as one of its two Components "p-missing", which neither the Topology_Definition nor the reported Inventory of the Data_Hall holds',
        path: ["links", 0, "componentIds", 1],
      },
    ]);
  });

  it("names the entry and the missing member and Group_Entity of a membership", () => {
    const file = topology({ memberships: [membership("m-missing", "seg-missing")] });
    expect(checkTopologyReferences(file, reported)).toEqual([
      {
        reason:
          'The entry memberships[0], a membership of the Association_Kind Fixture_Segment_Membership, names as its member "m-missing", which neither the Topology_Definition nor the reported Inventory of the Data_Hall holds',
        path: ["memberships", 0, "memberId"],
      },
      {
        reason:
          'The entry memberships[0], a membership of the Association_Kind Fixture_Segment_Membership, names as its Group_Entity "seg-missing", which neither the Topology_Definition nor the reported Inventory of the Data_Hall holds',
        path: ["memberships", 0, "groupEntityId"],
      },
    ]);
  });
});

describe("checkDerivedReferences (network-topology design choice 23)", () => {
  const derived = "rackwalk-derived:virtual-switch:subnet-1";

  it("accepts a file without derived identifiers", () => {
    const file = topology({
      entities: [appliance("app-1"), appliance("seg-1")],
      components: [port("p-1", "app-1"), port("p-2", "app-1")],
      links: [cable("c-1", "p-1", "p-2")],
      memberships: [membership("p-1", "seg-1")],
    });
    expect(checkDerivedReferences(file)).toEqual([]);
  });

  it("gives one error at each path that holds a derived identifier", () => {
    const file = topology({
      entities: [appliance(derived)],
      components: [port("p-1", derived)],
      links: [cable("c-1", "p-1", derived)],
      memberships: [membership(derived, derived)],
    });
    const errors = checkDerivedReferences(file);
    expect(errors.map((error) => error.path)).toEqual([
      ["entities", 0, "id"],
      ["components", 0, "entityId"],
      ["links", 0, "componentIds", 1],
      ["memberships", 0, "memberId"],
      ["memberships", 0, "groupEntityId"],
    ]);
    for (const error of errors) {
      expect(error.reason).toContain(JSON.stringify(derived));
      expect(error.reason).toContain("a Cloud_Adapter derives");
    }
    expect(errors[1]?.reason).toContain("components[0], the");
  });

  it("gives an error at the own identifier of a Component entry and of a Link entry", () => {
    const file = topology({
      entities: [appliance("app-1")],
      components: [port(derived, "app-1"), port("p-2", "app-1")],
      links: [cable(`${derived}:cable`, "p-2", "p-2")],
      memberships: [],
    });
    expect(checkDerivedReferences(file).map((error) => error.path)).toEqual([
      ["components", 0, "id"],
      ["links", 0, "id"],
    ]);
  });
});
