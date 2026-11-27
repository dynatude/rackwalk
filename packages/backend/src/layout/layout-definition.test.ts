// Unit tests of the Layout_Definition checks (tasks.md, task 6.3; Req 3.15 to 3.17, 3.31;
// administration Requirement 3, criteria 15, 16, 20, and 26). Property 14 is the property test of
// task 6.11; map-layout.test.ts tests the checks through `mapLayout`.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type KindName,
  type LayoutDefinition,
  type LayoutDefinitionEntry,
  type ProviderId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { dataHallId, entityKey } from "../core/keys.js";
import {
  checkLayoutEntries,
  type EntryEntity,
  listedLayoutOf,
  type RackKindLike,
  type SkippedEntry,
} from "./layout-definition.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const CONNECTION = "conn-1" as ConnectionId;
const HALL = dataHallId(CONNECTION, "region-1");
const UNDECLARED_RACK = "Undeclared_Rack" as KindName;

function rackKind(name: KindName, slotCount: number, equipmentKind: KindName): RackKindLike {
  return { name, slotCount, equipmentKinds: new Set([equipmentKind]) };
}

/** The Rack_Kinds in effect: four Rack_Slots each, and no Host_Rack, as while hosts are absent. */
const RACK_KINDS = new Map<KindName, RackKindLike>(
  [
    rackKind(COMPUTE_KINDS.vmRack, 4, COMPUTE_KINDS.vmServer),
    rackKind(FIXTURE_KINDS.applianceRack, 4, FIXTURE_KINDS.applianceUnit),
    rackKind(FIXTURE_KINDS.resourceRack, 4, FIXTURE_KINDS.resourceUnit),
  ].map((kind) => [kind.name, kind]),
);

function vm(providerId: string, availabilityZone: string): EntryEntity {
  return {
    key: entityKey(CONNECTION, providerId),
    equipmentKind: COMPUTE_KINDS.vmServer,
    height: 1,
    rule: { type: "availability-zone", availabilityZone },
  };
}

/** A Fixture_Appliance of no single Availability_Zone, with height-2 Equipment. */
function appliance(providerId: string): EntryEntity {
  return {
    key: entityKey(CONNECTION, providerId),
    equipmentKind: FIXTURE_KINDS.applianceUnit,
    height: 2,
    rule: { type: "rows-without-availability-zone" },
  };
}

/**
 * Row 1 of az-a with a VM_Rack at 1, a Fixture_Appliance_Rack at 2, and a Host_Rack at 3; Row 2
 * of no Availability_Zone with a Fixture_Appliance_Rack at 1 and a Rack of an undeclared
 * Rack_Kind at 2; Row 3 of az-b, which lists no Rack.
 */
const DEFINITION: Pick<LayoutDefinition, "rows" | "racks"> = {
  rows: [
    { position: 1, availabilityZone: "az-a" },
    { position: 2, availabilityZone: null },
    { position: 3, availabilityZone: "az-b" },
  ],
  racks: [
    { rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack },
    { rowPosition: 1, position: 2, rackKind: FIXTURE_KINDS.applianceRack },
    { rowPosition: 1, position: 3, rackKind: COMPUTE_KINDS.hostRack },
    { rowPosition: 2, position: 1, rackKind: FIXTURE_KINDS.applianceRack },
    { rowPosition: 2, position: 2, rackKind: UNDECLARED_RACK },
  ],
};

/** The entities with Equipment of the Data_Hall, by provider identifier. */
const ENTITIES = new Map<ProviderId, EntryEntity>([
  ["v1", vm("v1", "az-a")],
  ["v2", vm("v2", "az-a")],
  ["v3", vm("v3", "az-a")],
  ["vb", vm("vb", "az-b")],
  ["a1", appliance("a1")],
  ["a2", appliance("a2")],
]);

function entry(
  providerId: string,
  equipmentKind: KindName,
  rowPosition: number,
  rackPosition: number,
  firstSlot: number,
): LayoutDefinitionEntry {
  return { providerId, equipmentKind, rowPosition, rackPosition, firstSlot };
}

const vmEntry = (id: string, row: number, rack: number, slot: number): LayoutDefinitionEntry =>
  entry(id, COMPUTE_KINDS.vmServer, row, rack, slot);
const applianceEntry = (id: string, row: number, rack: number, slot: number) =>
  entry(id, FIXTURE_KINDS.applianceUnit, row, rack, slot);

function check(entries: readonly LayoutDefinitionEntry[]) {
  return checkLayoutEntries({
    connectionId: CONNECTION,
    dataHall: HALL,
    entries,
    listed: listedLayoutOf(DEFINITION, RACK_KINDS, 20),
    entities: ENTITIES,
  });
}

/** Each skipped entry as `providerId reason`, with `unmatched` for an unmatched identifier. */
function reasons(skipped: readonly SkippedEntry[]): string[] {
  return skipped.map((record) =>
    record.kind === "layout-identifier-unmatched"
      ? `${record.entry.providerId} unmatched`
      : `${record.entry.providerId} ${record.reason}`,
  );
}

function appliedIds(entries: readonly LayoutDefinitionEntry[]): string[] {
  return check(entries).applied.map(({ entry: { providerId } }) => providerId);
}

// ---------------------------------------------------------------------------------------------
// Listed Rows and Racks
// ---------------------------------------------------------------------------------------------

describe("listedLayoutOf", () => {
  it("reads every listed Row and Rack, with the Rack_Kind in effect of each Rack that stands (administration Req 3.20, 3.26)", () => {
    const listed = listedLayoutOf(DEFINITION, RACK_KINDS, 20);

    expect(
      [...listed.rows.values()].map(({ position, availabilityZone, racks }) => [
        position,
        availabilityZone,
        [...racks.values()].map((rack) => `${rack.position}:${rack.rackKind}:${rack.kind?.name}`),
      ]),
    ).toEqual([
      [
        1,
        "az-a",
        [
          "1:VM_Rack:VM_Rack",
          "2:Fixture_Appliance_Rack:Fixture_Appliance_Rack",
          "3:Host_Rack:undefined",
        ],
      ],
      [2, null, ["1:Fixture_Appliance_Rack:Fixture_Appliance_Rack", "2:Undeclared_Rack:undefined"]],
      [3, "az-b", []],
    ]);
  });

  it("leaves out each Rack past Racks_Per_Row, the second Row or Rack of a position, a Rack of an unlisted Row, and positions that are no whole number from 1", () => {
    const listed = listedLayoutOf(
      {
        rows: [
          { position: 1, availabilityZone: "az-a" },
          { position: 1, availabilityZone: "az-b" },
          { position: 0, availabilityZone: "az-c" },
          { position: 2.5, availabilityZone: "az-c" },
        ],
        racks: [
          { rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.vmRack },
          { rowPosition: 1, position: 1, rackKind: FIXTURE_KINDS.applianceRack },
          { rowPosition: 1, position: 3, rackKind: COMPUTE_KINDS.vmRack },
          { rowPosition: 1, position: -1, rackKind: COMPUTE_KINDS.vmRack },
          { rowPosition: 4, position: 1, rackKind: COMPUTE_KINDS.vmRack },
        ],
      },
      RACK_KINDS,
      2,
    );

    expect([...listed.rows.keys()]).toEqual([1]);
    const racks = listed.rows.get(1)?.racks;
    expect(listed.rows.get(1)?.availabilityZone).toBe("az-a");
    expect([...(racks?.keys() ?? [])]).toEqual([1, 3]);
    expect(racks?.get(1)?.kind?.name).toBe(COMPUTE_KINDS.vmRack);
    expect(racks?.get(3)?.kind).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------------

describe("checkLayoutEntries", () => {
  it("applies each valid entry with its entity and the listed Rack that it names (Req 3.15)", () => {
    const entries = [vmEntry("v1", 1, 1, 4), applianceEntry("a1", 2, 1, 3), vmEntry("v2", 1, 1, 1)];
    const { applied, skipped } = check(entries);

    expect(skipped).toEqual([]);
    expect(
      applied.map(({ entry: { providerId }, entity, rack, kind }) => [
        providerId,
        entity.key,
        `${rack.rowPosition}/${rack.position}`,
        kind.name,
      ]),
    ).toEqual([
      ["v1", entityKey(CONNECTION, "v1"), "1/1", COMPUTE_KINDS.vmRack],
      ["a1", entityKey(CONNECTION, "a1"), "2/1", FIXTURE_KINDS.applianceRack],
      ["v2", entityKey(CONNECTION, "v2"), "1/1", COMPUTE_KINDS.vmRack],
    ]);
    expect(applied.map((item) => item.entry)).toEqual(entries);
  });

  it("records an entry whose identifier or Equipment_Kind names no entity of the Data_Hall as unmatched (Req 3.16)", () => {
    const absent = vmEntry("absent", 1, 1, 1);
    const otherKind = entry("v1", COMPUTE_KINDS.hostServer, 1, 1, 1);
    const { applied, skipped } = check([absent, otherKind]);

    expect(applied).toEqual([]);
    expect(skipped).toEqual([
      expect.objectContaining({
        kind: "layout-identifier-unmatched",
        connectionId: CONNECTION,
        dataHall: HALL,
        entry: absent,
      }),
      expect.objectContaining({ kind: "layout-identifier-unmatched", entry: otherKind }),
    ]);
    expect(skipped[0]?.problem).toContain("absent");
  });

  it("skips an entry whose listed Row is outside the entity's allowed Rows (Req 3.17; administration Req 3.16)", () => {
    const { applied, skipped } = check([
      vmEntry("vb", 1, 1, 1),
      vmEntry("v1", 2, 1, 1),
      applianceEntry("a1", 1, 2, 1),
    ]);

    expect(applied).toEqual([]);
    expect(reasons(skipped)).toEqual([
      "vb row-outside-allowed-rows",
      "v1 row-outside-allowed-rows",
      "a1 row-outside-allowed-rows",
    ]);
    expect(skipped[0]).toMatchObject({
      kind: "layout-entry-skipped",
      entityKey: entityKey(CONNECTION, "vb"),
      dataHall: HALL,
    });
    expect(skipped[0]?.problem).toContain("az-a");
  });

  it("skips an entry whose Rack has no Rack_Kind that lists the Equipment_Kind (Req 3.31)", () => {
    const { applied, skipped } = check([
      // The Fixture_Appliance_Rack of Row 1 does not list VM_Server.
      vmEntry("v1", 1, 2, 1),
      // The Layout_Definition lists no Rack at position 4 of Row 1, nor at position 1 of Row 3.
      vmEntry("v2", 1, 4, 1),
      vmEntry("vb", 3, 1, 1),
      // The Rack of an undeclared Rack_Kind stays out of the Layout.
      applianceEntry("a1", 2, 2, 1),
    ]);

    expect(applied).toEqual([]);
    expect(reasons(skipped)).toEqual([
      "v1 rack-kind-mismatch",
      "v2 rack-kind-mismatch",
      "vb rack-kind-mismatch",
      "a1 rack-kind-mismatch",
    ]);
    expect(skipped.map(({ problem }) => problem)).toEqual([
      expect.stringContaining("does not list the Equipment_Kind VM_Server"),
      expect.stringContaining("lists no Rack"),
      expect.stringContaining("lists no Rack"),
      expect.stringContaining("is left out of the Layout"),
    ]);
  });

  it("skips an entry whose Rack_Slots pass the last Rack_Slot in effect or begin before Rack_Slot 1 (Req 3.31)", () => {
    const { applied, skipped } = check([
      // Height 2 from Rack_Slot 4 of a Rack of four Rack_Slots.
      applianceEntry("a1", 2, 1, 4),
      vmEntry("v1", 1, 1, 5),
      vmEntry("v2", 1, 1, 0),
      vmEntry("v3", 1, 1, 1.5),
      applianceEntry("a2", 2, 1, 3),
    ]);

    expect(reasons(skipped)).toEqual([
      "a1 slots-beyond-rack",
      "v1 slots-beyond-rack",
      "v2 slots-beyond-rack",
      "v3 slots-beyond-rack",
    ]);
    expect(skipped[0]?.problem).toContain("Rack_Slots 4 to 5 lie outside Rack_Slots 1 to 4");
    expect(applied.map(({ entry: { providerId } }) => providerId)).toEqual(["a2"]);
  });

  it("skips both entries that share a Rack_Slot and keeps the entries next to them (Req 3.31)", () => {
    const { applied, skipped } = check([
      applianceEntry("a1", 2, 1, 1),
      applianceEntry("a2", 2, 1, 2),
      vmEntry("v1", 1, 1, 1),
      vmEntry("v2", 1, 1, 2),
    ]);

    expect(reasons(skipped)).toEqual(["a1 overlaps-other-entry", "a2 overlaps-other-entry"]);
    expect(applied.map(({ entry: { providerId } }) => providerId)).toEqual(["v1", "v2"]);
  });

  it("lets an entry that fails another check block no other entry", () => {
    const { applied, skipped } = check([
      // vb is outside its allowed Rows, at the Rack_Slot that v1 takes.
      vmEntry("vb", 1, 1, 1),
      vmEntry("v1", 1, 1, 1),
      // a1 passes the last Rack_Slot from Rack_Slot 4, which a2 also takes.
      applianceEntry("a1", 2, 1, 4),
      applianceEntry("a2", 2, 1, 3),
    ]);

    expect(reasons(skipped)).toEqual(["vb row-outside-allowed-rows", "a1 slots-beyond-rack"]);
    expect(applied.map(({ entry: { providerId } }) => providerId)).toEqual(["v1", "a2"]);
  });

  it("skips every valid entry of an entity that more than one valid entry names, and keeps the valid one of an entity whose other entries fail", () => {
    expect(appliedIds([vmEntry("v1", 1, 1, 1), vmEntry("v1", 1, 1, 3)])).toEqual([]);
    expect(reasons(check([vmEntry("v1", 1, 1, 1), vmEntry("v1", 1, 1, 3)]).skipped)).toEqual([
      "v1 overlaps-other-entry",
      "v1 overlaps-other-entry",
    ]);
    expect(appliedIds([vmEntry("v1", 2, 1, 1), vmEntry("v1", 1, 1, 3)])).toEqual(["v1"]);
  });

  it("gives equal records for equal inputs, in the order of the entries", () => {
    const entries = [
      vmEntry("v3", 1, 1, 9),
      vmEntry("absent", 1, 1, 1),
      vmEntry("vb", 1, 1, 2),
      vmEntry("v1", 1, 2, 1),
    ];

    expect(check(entries)).toEqual(check(entries));
    expect(reasons(check(entries).skipped)).toEqual([
      "v3 slots-beyond-rack",
      "absent unmatched",
      "vb row-outside-allowed-rows",
      "v1 rack-kind-mismatch",
    ]);
  });
});
