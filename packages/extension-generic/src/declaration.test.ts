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

describe("GENERIC_DECLARATION", () => {
  it("is the Generic_Extension, enabled by default, with one feature and the fallback kind (Req 1.1, 1.2, 1.4)", () => {
    expect(decl.name).toBe("Generic");
    expect(GENERIC_EXTENSION_NAME).toBe("Generic");
    expect(decl.enabledByDefault).toBe(true);
    expect(GENERIC_FEATURE).toBe("generic-resources");
    expect(decl.capabilityFeatures).toEqual([
      { id: "generic-resources", kinds: ["Generic_Resource"], operations: [] },
    ]);
    expect(decl.fallbackKind).toBe("Generic_Resource");
    expect(decl.entityKinds.map((k) => k.name)).toEqual(["Generic_Resource"]);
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
    expect(decl.equipmentKinds).toHaveLength(1);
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
    expect(decl.rackKinds).toHaveLength(1);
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
      { kinds: ["Generic_Resource"], condition: "statusFault", result: "Critical" },
      { kinds: ["Generic_Resource"], condition: "statusWarning", result: "Degraded" },
      { kinds: ["Generic_Resource"], condition: "statusOk", result: "Healthy" },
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
    ]);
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
