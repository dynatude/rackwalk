// Unit tests of the allowed Rows of an entity (tasks.md, task 6.1; hall-model Introduction;
// Req 3.4, 3.5, 3.26 to 3.28; design choice 10) with the Compute_Extension and the test-only fixture
// Extension. Fixture_Appliance_Unit takes the default row placement, and Fixture_Resource_Unit
// `rows-of-availability-zones`.
import { COMPUTE_KINDS, type ExtensionModule, type KindName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { computeExtension } from "../extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type RegistryConfig,
} from "../extensions/registry.js";
import {
  allowedRows,
  allowedRowsRuleOf,
  dataHallAvailabilityZones,
  equipmentKindOf,
  type HallRows,
  isAllowedRow,
  isRowAllowedBy,
  newRowAvailabilityZone,
  type PlacedEntity,
} from "./allowed-rows.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function registryOf(
  config: RegistryConfig,
  modules: readonly ExtensionModule[],
): ExtensionRegistry {
  const result = buildExtensionRegistry(config, modules);
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

const FIXTURE_REGISTRY = registryOf(
  { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } },
  [computeExtension, fixtureExtension],
);
const COMPUTE_REGISTRY = registryOf({}, [computeExtension]);

const REGION = "region-1";

interface TestRow {
  readonly position: number;
  readonly availabilityZone: string | null;
}

const row = (position: number, availabilityZone: string | null): TestRow => ({
  position,
  availabilityZone,
});

/**
 * A Data_Hall with Rows of az-a, az-b, no Availability_Zone, az-a again, and az-gone, an
 * Availability_Zone that the Inventory no longer lists. The Availability_Zones are out of order on
 * purpose.
 */
const HALL: HallRows<TestRow> = {
  regionName: REGION,
  availabilityZones: ["az-b", "az-a"],
  rows: [row(1, "az-a"), row(2, "az-b"), row(3, null), row(4, "az-a"), row(5, "az-gone")],
};

/** A Data_Hall whose Region has no Availability_Zone, with a Row left from an earlier one. */
const HALL_WITHOUT_ZONES: HallRows<TestRow> = {
  regionName: REGION,
  availabilityZones: [],
  rows: [row(1, null), row(2, "az-gone"), row(3, null)],
};

/** An entity of the Data_Hall's Region; `zone` absent leaves `availabilityZone` out. */
function entity(kind: KindName, zone?: string, region = REGION): PlacedEntity {
  return { kind, region, ...(zone !== undefined ? { availabilityZone: zone } : {}) };
}

function positions(rows: readonly TestRow[]): number[] {
  return rows.map(({ position }) => position);
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("allowedRows", () => {
  it("gives a Host and a VM the Rows of their Availability_Zone (Req 3.4, 3.5)", () => {
    expect(
      positions(allowedRows(entity(COMPUTE_KINDS.host, "az-a"), FIXTURE_REGISTRY, HALL)),
    ).toEqual([1, 4]);
    expect(
      positions(allowedRows(entity(COMPUTE_KINDS.vm, "az-b"), FIXTURE_REGISTRY, HALL)),
    ).toEqual([2]);
    expect(
      positions(allowedRows(entity(COMPUTE_KINDS.vm, "az-a"), COMPUTE_REGISTRY, HALL)),
    ).toEqual([1, 4]);
  });

  it("gives an Extension entity of one Availability_Zone the Rows of that Availability_Zone, whatever its row placement (Req 3.26)", () => {
    expect(
      positions(allowedRows(entity(FIXTURE_KINDS.appliance, "az-b"), FIXTURE_REGISTRY, HALL)),
    ).toEqual([2]);
    expect(
      positions(allowedRows(entity(FIXTURE_KINDS.resource, "az-a"), FIXTURE_REGISTRY, HALL)),
    ).toEqual([1, 4]);
  });

  it("gives Equipment of no single Availability_Zone the Rows that hold none by default (Req 3.28; design choice 10)", () => {
    expect(
      positions(allowedRows(entity(FIXTURE_KINDS.appliance, "none"), FIXTURE_REGISTRY, HALL)),
    ).toEqual([3]);
    expect(positions(allowedRows(entity(FIXTURE_KINDS.appliance), FIXTURE_REGISTRY, HALL))).toEqual(
      [3],
    );
  });

  it("gives rows-of-availability-zones Equipment of no single Availability_Zone the Rows of the Data_Hall's Availability_Zones (Req 3.27)", () => {
    // Row 5 holds an Availability_Zone that the Inventory no longer lists.
    expect(
      positions(allowedRows(entity(FIXTURE_KINDS.resource, "none"), FIXTURE_REGISTRY, HALL)),
    ).toEqual([1, 2, 4]);
    expect(positions(allowedRows(entity(FIXTURE_KINDS.resource), FIXTURE_REGISTRY, HALL))).toEqual([
      1, 2, 4,
    ]);
  });

  it("gives rows-of-availability-zones Equipment the Rows that hold no Availability_Zone in a Data_Hall without Availability_Zones", () => {
    const resource = entity(FIXTURE_KINDS.resource, "none");

    expect(positions(allowedRows(resource, FIXTURE_REGISTRY, HALL_WITHOUT_ZONES))).toEqual([1, 3]);
    expect(allowedRowsRuleOf(resource, FIXTURE_REGISTRY, [])).toEqual({
      type: "rows-without-availability-zone",
    });
  });

  it("gives an entity without Equipment no allowed Row", () => {
    const withoutEquipment = [
      // A group entity kind that no Equipment_Kind represents.
      [entity(FIXTURE_KINDS.segment), FIXTURE_REGISTRY],
      // A kind that no enabled declaration declares.
      [entity(FIXTURE_KINDS.appliance, "none"), COMPUTE_REGISTRY],
      [entity("Undeclared" as KindName, "az-a"), FIXTURE_REGISTRY],
      // A Component_Kind or Rack_Kind is no entity kind.
      [entity(FIXTURE_KINDS.port, "az-a"), FIXTURE_REGISTRY],
      [entity(COMPUTE_KINDS.hostRack, "az-a"), FIXTURE_REGISTRY],
    ] as const;

    for (const [item, registry] of withoutEquipment) {
      expect(allowedRowsRuleOf(item, registry, HALL.availabilityZones), item.kind).toBeUndefined();
      expect(allowedRows(item, registry, HALL), item.kind).toEqual([]);
      for (const candidate of HALL.rows) {
        expect(isAllowedRow(item, registry, HALL, candidate), item.kind).toBe(false);
      }
    }
  });

  it("gives no allowed Row in the Data_Hall of another Region", () => {
    const host = entity(COMPUTE_KINDS.host, "az-a", "region-2");

    expect(allowedRows(host, FIXTURE_REGISTRY, HALL)).toEqual([]);
    expect(isAllowedRow(host, FIXTURE_REGISTRY, HALL, row(1, "az-a"))).toBe(false);
  });
});

describe("isAllowedRow", () => {
  it("holds exactly for the Rows that allowedRows gives", () => {
    const entities = [
      entity(COMPUTE_KINDS.host, "az-a"),
      entity(COMPUTE_KINDS.vm, "az-b"),
      entity(FIXTURE_KINDS.appliance, "none"),
      entity(FIXTURE_KINDS.appliance, "az-gone"),
      entity(FIXTURE_KINDS.resource, "none"),
      entity(FIXTURE_KINDS.segment),
    ];

    for (const hall of [HALL, HALL_WITHOUT_ZONES]) {
      for (const item of entities) {
        const allowed = allowedRows(item, FIXTURE_REGISTRY, hall);
        for (const candidate of hall.rows) {
          expect(isAllowedRow(item, FIXTURE_REGISTRY, hall, candidate)).toBe(
            allowed.includes(candidate),
          );
        }
      }
    }
  });
});

describe("newRowAvailabilityZone", () => {
  it("gives a new Row the entity's Availability_Zone, none, or the Data_Hall's first Availability_Zone", () => {
    const zones = HALL.availabilityZones;
    const cases = [
      [entity(COMPUTE_KINDS.host, "az-b"), "az-b"],
      [entity(FIXTURE_KINDS.resource, "az-b"), "az-b"],
      [entity(FIXTURE_KINDS.appliance, "none"), null],
      // The first in code-unit order, though the Inventory lists az-b first.
      [entity(FIXTURE_KINDS.resource, "none"), "az-a"],
    ] as const;

    for (const [item, expected] of cases) {
      const rule = allowedRowsRuleOf(item, FIXTURE_REGISTRY, zones);
      if (rule === undefined) {
        throw new Error(`${item.kind} has Equipment`);
      }
      const zone = newRowAvailabilityZone(rule);

      expect(zone, item.kind).toBe(expected);
      // The new Row is an allowed Row of the entity.
      expect(isRowAllowedBy(rule, { availabilityZone: zone }), item.kind).toBe(true);
    }
  });

  it("gives a new Row for rows-of-availability-zones Equipment no Availability_Zone in a Data_Hall without one", () => {
    const rule = allowedRowsRuleOf(entity(FIXTURE_KINDS.resource, "none"), FIXTURE_REGISTRY, []);
    if (rule === undefined) {
      throw new Error("Fixture_Resource has Equipment");
    }

    expect(newRowAvailabilityZone(rule)).toBeNull();
  });
});

describe("dataHallAvailabilityZones", () => {
  it("lists the Availability_Zones of the Region once each, in code-unit order", () => {
    const inventory = {
      availabilityZones: [
        { name: "az-b", region: REGION },
        { name: "az-a", region: REGION },
        { name: "az-c", region: "region-2" },
        { name: "az-a", region: "region-2" },
        { name: "az-B", region: REGION },
        { name: "az-a", region: REGION },
      ],
    };

    expect(dataHallAvailabilityZones(inventory, REGION)).toEqual(["az-B", "az-a", "az-b"]);
    expect(dataHallAvailabilityZones(inventory, "region-2")).toEqual(["az-a", "az-c"]);
    expect(dataHallAvailabilityZones(inventory, "region-3")).toEqual([]);
  });
});

describe("equipmentKindOf", () => {
  it("gives the Equipment_Kind of each entity kind with Equipment, with its row placement", () => {
    expect(equipmentKindOf(entity(COMPUTE_KINDS.host), FIXTURE_REGISTRY)?.name).toBe(
      COMPUTE_KINDS.hostServer,
    );
    expect(equipmentKindOf(entity(COMPUTE_KINDS.vm), COMPUTE_REGISTRY)?.name).toBe(
      COMPUTE_KINDS.vmServer,
    );
    expect(equipmentKindOf(entity(FIXTURE_KINDS.appliance), FIXTURE_REGISTRY)).toMatchObject({
      name: FIXTURE_KINDS.applianceUnit,
      rowPlacement: "rows-without-availability-zone",
    });
    expect(equipmentKindOf(entity(FIXTURE_KINDS.resource), FIXTURE_REGISTRY)).toMatchObject({
      name: FIXTURE_KINDS.resourceUnit,
      rowPlacement: "rows-of-availability-zones",
    });
    expect(equipmentKindOf(entity(FIXTURE_KINDS.segment), FIXTURE_REGISTRY)).toBeUndefined();
    expect(equipmentKindOf(entity(FIXTURE_KINDS.appliance), COMPUTE_REGISTRY)).toBeUndefined();
  });
});
