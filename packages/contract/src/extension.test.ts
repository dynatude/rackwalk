import { describe, expect, it } from "vitest";
import {
  DEFAULT_RACK_POSITION,
  DEFAULT_ROW_PLACEMENT,
  type ExtensionDeclaration,
  type ExtensionDeclarationPublic,
  type ExtensionModule,
  RACK_POSITIONS,
  type RawExtensionItems,
  ROW_PLACEMENTS,
  zoneOrRegion,
} from "./extension.js";
import type { FeatureId, HealthRuleId, KindName, OperationName } from "./keys.js";

const kind = (name: string) => name as KindName;
const feature = (id: string) => id as FeatureId;
const operation = (name: string) => name as OperationName;
const rule = (id: string) => id as HealthRuleId;

// A sample declaration that uses every shape that an Extension_Declaration can hold.
const declaration = {
  name: "sample",
  enabledByDefault: false,
  entityKinds: [
    {
      name: kind("Switch"),
      fields: [
        { name: "model", label: "Model", valueType: "string", forDisplay: true },
        { name: "managementAddress", label: "Management address", valueType: "string" },
      ],
      healthSignals: [{ name: "status", valueType: "string" }],
      healthInputs: { componentKinds: [kind("Port")], linkKinds: [kind("Cable")] },
    },
    {
      name: kind("Segment"),
      fields: [],
      healthSignals: [{ name: "status", valueType: "string" }],
      healthInputs: { members: true },
    },
    { name: kind("Resource"), fields: [], healthSignals: [] },
  ],
  equipmentKinds: [
    {
      name: kind("Switch_Unit"),
      entityKind: kind("Switch"),
      height: 2,
      rackKinds: [kind("Switch_Rack")],
      appearanceId: "sample-switch",
    },
    {
      name: kind("Resource_Unit"),
      entityKind: kind("Resource"),
      height: 1,
      rackKinds: [kind("Resource_Rack")],
      appearanceId: "sample-resource",
      rowPlacement: "rows-of-availability-zones",
      noDataOptOut: true,
    },
  ],
  rackKinds: [
    {
      name: kind("Switch_Rack"),
      declaredSlotCount: 40,
      equipmentKinds: [kind("Switch_Unit")],
      position: "first",
      overviewAppearanceId: "sample-switch-rack",
    },
    {
      name: kind("Resource_Rack"),
      declaredSlotCount: 40,
      equipmentKinds: [kind("Resource_Unit")],
      overviewAppearanceId: "sample-resource-rack",
    },
  ],
  componentKinds: [
    {
      name: kind("Port"),
      equipmentKinds: [kind("Host_Server"), kind("Switch_Unit")],
      panelFace: "rear",
      countsTowardEquipment: true,
      noDataOptOut: true,
      fields: [
        { name: "mac", label: "MAC address", valueType: "string", searchField: true },
        { name: "state", label: "State", valueType: "string", forDisplay: true },
      ],
      healthSignals: [
        { name: "linkState", valueType: "string" },
        { name: "errorRate", valueType: "number" },
      ],
      healthInputs: { linkKinds: [kind("Cable")], associationKinds: [kind("Segment_Membership")] },
      appearanceId: "sample-port",
    },
  ],
  linkKinds: [
    {
      name: kind("Cable"),
      componentKinds: [kind("Port")],
      route: "overhead-trays",
      fields: [{ name: "speed", label: "Speed", valueType: "number" }],
      healthSignals: [],
      healthInputs: { connectedComponents: true },
      appearanceId: "sample-cable",
    },
  ],
  associationKinds: [
    {
      name: kind("Segment_Membership"),
      membershipGroupEntityKind: kind("Segment"),
      memberKinds: [kind("Port")],
    },
    {
      name: kind("Uplink"),
      holderKinds: [kind("Switch_Unit")],
      otherEndKinds: [kind("Switch_Unit"), kind("Host_Server")],
      feature: feature("sample-cabling"),
    },
  ],
  healthRules: [
    {
      id: rule("sample-port-errors"),
      kinds: [kind("Port")],
      condition: "portErrorsAboveThreshold",
      result: "Degraded",
      settings: ["errorThreshold"],
    },
  ],
  settings: [{ name: "errorThreshold", min: 0, max: 100, default: 0.1 }],
  operations: [
    {
      name: operation("Disable_Port"),
      targetKind: kind("Port"),
      validity: {
        stateField: "state",
        validFrom: ["enabled"],
        expectedResult: "disabled",
        entityState: { field: "powerState", validFrom: ["Running", "Stopped"] },
      },
      pendingValue: "pending",
      feature: feature("sample-port-operations"),
      disruptive: true,
      requiresTypedName: true,
      impactStatement: "Port {target.mac} stops passing traffic on {groupEntities}.",
      conflictsWith: [operation("Power_Off")],
    },
    {
      name: operation("Enable_Port"),
      targetKind: kind("Port"),
      validity: { stateField: "state", validFrom: ["disabled"], expectedResult: "enabled" },
      pendingValue: "pending",
      feature: feature("sample-port-operations"),
      disruptive: false,
    },
  ],
  capabilityFeatures: [
    {
      id: feature("sample-cabling"),
      kinds: [kind("Switch"), kind("Port"), kind("Cable"), kind("Uplink")],
      operations: [],
    },
    {
      id: feature("sample-segments"),
      kinds: [kind("Segment"), kind("Segment_Membership")],
      operations: [],
    },
    {
      id: feature("sample-port-operations"),
      kinds: [],
      operations: [operation("Disable_Port"), operation("Enable_Port")],
    },
    { id: feature("sample-resources"), kinds: [kind("Resource")], operations: [] },
  ],
  topologyEntries: [
    { kind: kind("Switch"), fields: [{ name: "model" }, { name: "managementAddress" }] },
    { kind: kind("Cable"), fields: [{ name: "speed", required: true }] },
    { kind: kind("Segment_Membership"), fields: [] },
  ],
  fallbackKind: kind("Resource"),
  simulation: {
    counts: [{ name: "switchesPerZone", min: 0, max: 50, default: 2 }],
    faults: [
      { kind: kind("Port"), degraded: { errorRate: 5 }, critical: { linkState: "Down" } },
      { kind: kind("Switch"), critical: { status: "fault" } },
    ],
  },
  viewLayer: "Sample",
} satisfies ExtensionDeclaration;

// The module holds the code that the declaration names.
const sampleModule = {
  declaration,
  conditions: {
    portErrorsAboveThreshold: ({ own, settings }) =>
      typeof own.errorRate === "number" && own.errorRate > (settings.errorThreshold ?? 0),
  },
  simulation: {
    generate: ({ compute, counts, random }) => ({
      entities: compute.availabilityZones.flatMap((zone) =>
        Array.from({ length: counts.switchesPerZone ?? 0 }, (_, index) => ({
          providerId: `${zone.name}-switch-${index}`,
          kind: kind("Switch"),
          name: `switch-${random.integer(1, 999)}`,
          region: zone.region,
          availabilityZone: zone.name,
          healthSignals: [{ name: "status", value: "ok" }],
          fields: {},
        })),
      ),
    }),
    operationChanges: [
      { operation: operation("Disable_Port"), apply: () => ({ fields: { state: "disabled" } }) },
      { operation: operation("Enable_Port"), apply: () => ({ fields: { state: "enabled" } }) },
    ],
  },
  providerSupports: {
    aws: {
      readers: [{ kinds: [kind("Resource")], read: async () => ({ fallbackResources: [] }) }],
      operations: [],
    },
  },
} satisfies ExtensionModule;

// The public parts of the sample declaration, as the Extension_Registry projects them.
const publicParts = {
  name: "sample",
  entityKinds: [
    {
      name: kind("Switch"),
      fields: [
        { name: "model", label: "Model", forDisplay: true },
        { name: "managementAddress", label: "Management address" },
      ],
      features: [feature("sample-cabling")],
    },
  ],
  equipmentKinds: [{ name: kind("Switch_Unit"), height: 2, appearanceId: "sample-switch" }],
  rackKinds: [{ name: kind("Switch_Rack"), overviewAppearanceId: "sample-switch-rack" }],
  componentKinds: [
    {
      name: kind("Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "sample-port",
      fields: [{ name: "mac", label: "MAC address", searchField: true }],
      features: [feature("sample-cabling")],
    },
  ],
  linkKinds: [
    {
      name: kind("Cable"),
      route: "overhead-trays",
      appearanceId: "sample-cable",
      fields: [{ name: "speed", label: "Speed" }],
      features: [feature("sample-cabling")],
    },
  ],
  associationKinds: [
    {
      name: kind("Segment_Membership"),
      membershipGroupEntityKind: kind("Segment"),
      features: [feature("sample-segments")],
    },
    { name: kind("Uplink"), features: [feature("sample-cabling")] },
  ],
  viewLayer: "Sample",
  operations: [
    {
      name: operation("Enable_Port"),
      targetKind: kind("Port"),
      validity: { stateField: "state", validFrom: ["disabled"], expectedResult: "enabled" },
      pendingValue: "pending",
      feature: feature("sample-port-operations"),
      disruptive: false,
    },
  ],
} satisfies ExtensionDeclarationPublic;

function holdsFunction(value: unknown): boolean {
  if (typeof value === "function") {
    return true;
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some(holdsFunction);
  }
  return false;
}

describe("zoneOrRegion", () => {
  it("gives the provider's zone, or one zone named after the Region (administration Req 2.5)", () => {
    expect(zoneOrRegion("eu-west-1", "eu-west-1a")).toBe("eu-west-1a");
    expect(zoneOrRegion("westeurope", undefined)).toBe("westeurope");
    expect(zoneOrRegion("westeurope", null)).toBe("westeurope");
    expect(zoneOrRegion("westeurope", "")).toBe("westeurope");
  });
});

describe("Rack positions and row placements", () => {
  it("allow only first, middle, and last, with last as the default", () => {
    expect(RACK_POSITIONS).toEqual(["first", "middle", "last"]);
    expect(DEFAULT_RACK_POSITION).toBe("last");
  });

  it("default to the Rows without an Availability_Zone", () => {
    expect(ROW_PLACEMENTS).toEqual([
      "rows-without-availability-zone",
      "rows-of-availability-zones",
    ]);
    expect(DEFAULT_ROW_PLACEMENT).toBe("rows-without-availability-zone");
  });
});

describe("ExtensionDeclaration", () => {
  it("is data that a JSON round trip keeps unchanged", () => {
    expect(holdsFunction(declaration)).toBe(false);
    expect(JSON.parse(JSON.stringify(declaration))).toEqual(declaration);
  });

  it("names code that only the module holds", () => {
    expect(holdsFunction(sampleModule)).toBe(true);
    for (const healthRule of declaration.healthRules) {
      expect(sampleModule.conditions).toHaveProperty(healthRule.condition);
    }
    expect(sampleModule.simulation.operationChanges.map((change) => change.operation)).toEqual(
      declaration.operations.map((op) => op.name),
    );
  });
});

describe("criticalSpreadsAlong and the impactStatement of a non-disruptive Operation", () => {
  // The sample declaration with a Port fault whose critical values spread along Cables
  // (network-topology Req 11.16) and an Enable_Port Operation with an impact statement (Req 8.3).
  const spreading = {
    ...declaration,
    operations: declaration.operations.map((op) =>
      op.disruptive
        ? op
        : { ...op, impactStatement: "Port {target.mac} passes traffic again on {groupEntities}." },
    ),
    simulation: {
      ...declaration.simulation,
      faults: declaration.simulation.faults.map((fault) =>
        fault.kind === kind("Port") ? { ...fault, criticalSpreadsAlong: [kind("Cable")] } : fault,
      ),
    },
  } satisfies ExtensionDeclaration;

  it("type-check as an ExtensionDeclaration and survive a JSON round trip unchanged", () => {
    expect(holdsFunction(spreading)).toBe(false);
    const roundTripped = JSON.parse(JSON.stringify(spreading)) as ExtensionDeclaration;
    expect(roundTripped).toEqual(spreading);
    expect(roundTripped.simulation?.faults[0]?.criticalSpreadsAlong).toEqual([kind("Cable")]);
    const enablePort = roundTripped.operations[1];
    expect(enablePort?.disruptive).toBe(false);
    expect(enablePort?.impactStatement).toBe(
      "Port {target.mac} passes traffic again on {groupEntities}.",
    );
  });

  it("stay optional: a fault and a non-disruptive Operation without them keep no such field", () => {
    const roundTripped = JSON.parse(JSON.stringify(declaration)) as ExtensionDeclaration;
    expect(roundTripped.simulation?.faults[0]).not.toHaveProperty("criticalSpreadsAlong");
    expect(roundTripped.operations[1]).not.toHaveProperty("impactStatement");
  });
});

describe("ExtensionDeclarationPublic", () => {
  it("holds no function and survives a JSON round trip unchanged", () => {
    expect(holdsFunction(publicParts)).toBe(false);
    expect(JSON.parse(JSON.stringify(publicParts))).toEqual(publicParts);
  });
});

describe("RawExtensionItems.incompleteReads", () => {
  it("holds records with and without a Region and serializes as JSON (generic-resources Req 4.6, 4.7)", () => {
    const items: RawExtensionItems = {
      fallbackResources: [
        {
          providerId: "arn:aws:s3:::logs",
          providerType: "s3:bucket",
          name: "logs",
          region: "eu-west-1",
          healthSignals: [],
          fields: {},
        },
      ],
      incompleteReads: [
        {
          kind: kind("Generic_Resource"),
          region: "eu-west-1",
          problem: "The resource list of eu-west-1 is incomplete: the provider refused a page.",
        },
        {
          kind: kind("Generic_Resource"),
          problem: "The provider gave no zones for the resources of this subscription.",
        },
      ],
    };

    const roundTripped = JSON.parse(JSON.stringify(items)) as RawExtensionItems;
    expect(roundTripped).toEqual(items);
    expect(roundTripped.incompleteReads?.[0]?.region).toBe("eu-west-1");
    expect(roundTripped.incompleteReads?.[1]).not.toHaveProperty("region");
  });
});
