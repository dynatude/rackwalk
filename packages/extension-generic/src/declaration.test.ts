// Unit tests of the Generic_Extension's Extension_Declaration (generic-resources Req 1, 2, 3, 5, 6.1).
import { STATUS_SIGNAL } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  GENERIC_COUNTS,
  GENERIC_DECLARATION,
  GENERIC_EXTENSION_NAME,
  GENERIC_FEATURE,
  GENERIC_FIELDS,
  GENERIC_KINDS,
} from "./declaration.js";

const decl = GENERIC_DECLARATION;
const BOTH_KINDS = ["Generic_Resource", "Storage_Resource"];

describe("GENERIC_DECLARATION", () => {
  it("is the Generic_Extension, enabled by default, with one feature and the fallback kind (Req 1.1, 1.2, 1.4)", () => {
    expect(decl.name).toBe("Generic");
    expect(GENERIC_EXTENSION_NAME).toBe("Generic");
    expect(decl.enabledByDefault).toBe(true);
    expect(GENERIC_FEATURE).toBe("generic-resources");
    expect(decl.capabilityFeatures).toEqual([
      {
        id: "generic-resources",
        kinds: ["Generic_Resource", "Storage_Resource"],
        operations: [],
      },
    ]);
    expect(decl.fallbackKind).toBe("Generic_Resource");
    expect(decl.entityKinds.map((k) => k.name)).toEqual(["Generic_Resource", "Storage_Resource"]);
  });

  it("declares no Component, Link, Association, Operation, setting, or topology entry, and no View_Layer (Req 1.5)", () => {
    expect(decl.componentKinds).toEqual([]);
    expect(decl.linkKinds).toEqual([]);
    expect(decl.associationKinds).toEqual([]);
    expect(decl.operations).toEqual([]);
    expect(decl.settings).toEqual([]);
    expect(decl.topologyEntries).toEqual([]);
    expect(decl.viewLayer).toBeUndefined();
  });

  it("declares Generic_Equipment one slot high in Generic_Racks, with the no-data opt-out and default row placement (Req 1.3, 2.1, 3.5)", () => {
    expect(decl.equipmentKinds).toHaveLength(2);
    const equipment = decl.equipmentKinds[0];
    expect(equipment?.name).toBe(GENERIC_KINDS.equipment);
    expect(equipment?.entityKind).toBe("Generic_Resource");
    expect(equipment?.height).toBe(1);
    expect(equipment?.rackKinds).toEqual(["Generic_Rack"]);
    expect(equipment?.noDataOptOut).toBe(true);
    expect(equipment?.rowPlacement).toBeUndefined();
    expect(equipment?.appearanceId).toBe("generic-unit");
  });

  it("declares the Generic_Rack with 40 slots, placed last in its Row (Req 2.2, 2.3)", () => {
    expect(decl.rackKinds).toHaveLength(2);
    const rack = decl.rackKinds[0];
    expect(rack?.name).toBe("Generic_Rack");
    expect(rack?.declaredSlotCount).toBe(40);
    expect(rack?.equipmentKinds).toEqual(["Generic_Equipment"]);
    expect(rack?.position).toBe("last");
    expect(rack?.overviewAppearanceId).toBe("generic-rack");
  });

  it("declares the status Health_Signal and both fields with their labels, value types, and marks (Req 5.1, 5.4, 5.5)", () => {
    const entity = decl.entityKinds[0];
    expect(entity?.healthSignals).toEqual([{ name: STATUS_SIGNAL, valueType: "string" }]);
    expect(entity?.fields).toEqual([
      {
        name: GENERIC_FIELDS.providerType,
        label: "Provider type",
        valueType: "string",
        forDisplay: true,
        searchField: true,
      },
      { name: GENERIC_FIELDS.tags, label: "Tags", valueType: "string-list", searchField: true },
    ]);
  });

  it("declares the three default Health_Rules in the order fault, warning, ok (Req 3.1 to 3.4)", () => {
    expect(
      decl.healthRules.map((r) => ({ kinds: r.kinds, condition: r.condition, result: r.result })),
    ).toEqual([
      { kinds: BOTH_KINDS, condition: "statusFault", result: "Critical" },
      { kinds: BOTH_KINDS, condition: "statusWarning", result: "Degraded" },
      { kinds: BOTH_KINDS, condition: "statusOk", result: "Healthy" },
    ]);
  });

  it("declares the simulation counts with their defaults and ranges, and the fault values (Req 6.1)", () => {
    expect(decl.simulation?.counts).toEqual([
      { name: GENERIC_COUNTS.resourcesPerAvailabilityZone, min: 0, max: 10_000, default: 20 },
      { name: GENERIC_COUNTS.resourcesPerDataHallWithoutZone, min: 0, max: 10_000, default: 10 },
      { name: GENERIC_COUNTS.percentWithoutStatus, min: 0, max: 100, default: 0 },
    ]);
    expect(decl.simulation?.faults).toEqual([
      {
        kind: "Generic_Resource",
        degraded: { [STATUS_SIGNAL]: "warning" },
        critical: { [STATUS_SIGNAL]: "fault" },
      },
      {
        kind: "Storage_Resource",
        degraded: { [STATUS_SIGNAL]: "warning" },
        critical: { [STATUS_SIGNAL]: "fault" },
      },
    ]);
  });
});

// The storage kinds (design choice 21; Req 1.5, 1.6, 9.1 to 9.7, 11.1 to 11.3, 11.5, 12.1).
describe("GENERIC_DECLARATION storage kinds", () => {
  it("declares Storage_Resource with the same fields, marks, and status Health_Signal (Req 9.1, 11.1, 11.2)", () => {
    expect(GENERIC_KINDS.storageResource).toBe("Storage_Resource");
    const storage = decl.entityKinds.find((k) => k.name === "Storage_Resource");
    expect(storage?.healthSignals).toEqual([{ name: STATUS_SIGNAL, valueType: "string" }]);
    expect(storage?.fields).toEqual([
      {
        name: "providerType",
        label: "Provider type",
        valueType: "string",
        forDisplay: true,
        searchField: true,
      },
      { name: "tags", label: "Tags", valueType: "string-list", searchField: true },
    ]);
  });

  it("declares Storage_Equipment one slot high, only in Storage_Racks, with the opt-out and no row placement (Req 9.2, 9.3, 12.1)", () => {
    const equipment = decl.equipmentKinds.find((k) => k.name === "Storage_Equipment");
    expect(GENERIC_KINDS.storageEquipment).toBe("Storage_Equipment");
    expect(equipment?.entityKind).toBe("Storage_Resource");
    expect(equipment?.height).toBe(1);
    expect(equipment?.rackKinds).toEqual(["Storage_Rack"]);
    expect(equipment?.appearanceId).toBe("generic-storage-unit");
    expect(equipment?.rowPlacement).toBeUndefined();
    expect(equipment?.noDataOptOut).toBe(true);
  });

  it("declares the Storage_Rack with 40 slots, placed last, with its own overview appearance (Req 9.4, 9.5, 9.6)", () => {
    const rack = decl.rackKinds.find((k) => k.name === "Storage_Rack");
    expect(GENERIC_KINDS.storageRack).toBe("Storage_Rack");
    expect(rack?.declaredSlotCount).toBe(40);
    expect(rack?.equipmentKinds).toEqual(["Storage_Equipment"]);
    expect(rack?.position).toBe("last");
    expect(rack?.overviewAppearanceId).toBe("generic-storage-rack");
  });

  it("puts both kinds in the three Health_Rules and in generic-resources only (Req 11.3, 11.5, 1.6)", () => {
    expect(decl.healthRules.map((r) => r.id)).toEqual([
      "generic-status-fault",
      "generic-status-warning",
      "generic-status-ok",
    ]);
    for (const rule of decl.healthRules) {
      expect(rule.kinds).toEqual(BOTH_KINDS);
    }
    const withStorage = decl.capabilityFeatures.filter((f) =>
      f.kinds.includes(GENERIC_KINDS.storageResource),
    );
    expect(withStorage.map((f) => f.id)).toEqual([GENERIC_FEATURE]);
  });

  it("adds the Storage_Resource fault and keeps the fallback kind and the empty settings (Req 9.7, 1.5)", () => {
    expect(decl.simulation?.faults?.[1]).toEqual({
      kind: "Storage_Resource",
      degraded: { [STATUS_SIGNAL]: "warning" },
      critical: { [STATUS_SIGNAL]: "fault" },
    });
    expect(decl.fallbackKind).toBe("Generic_Resource");
    expect(decl.settings).toEqual([]);
  });
});

describe("the Generic_Extension's Health_Rule summaries (hall-polish Req 11.18)", () => {
  it("declares a summary of 1 to 80 characters for every default Health_Rule", () => {
    expect(decl.healthRules.length).toBeGreaterThan(0);
    for (const { id, summary } of decl.healthRules) {
      expect(typeof summary, id).toBe("string");
      expect(summary?.length, id).toBeGreaterThanOrEqual(1);
      expect(summary?.length, id).toBeLessThanOrEqual(80);
    }
  });
});
