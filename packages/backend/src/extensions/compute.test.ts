import {
  COMPUTE_FEATURE_IDS,
  COMPUTE_FEATURES,
  COMPUTE_KIND_NAMES,
  COMPUTE_KINDS,
  type FieldValue,
  type FieldValues,
  type HealthConditionInput,
  type HealthState,
  type HostFields,
  type KindName,
  type RandomSource,
  STATUS_SIGNAL,
  type VmFields,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "./compute.js";

const { declaration } = computeExtension;

function input(own: Record<string, FieldValue>, fields: FieldValues = {}): HealthConditionInput {
  return { own, fields, related: [], settings: {} };
}

function condition(name: string) {
  const found = computeExtension.conditions[name];
  if (found === undefined) {
    throw new Error(`No condition function named ${name}`);
  }
  return found;
}

/** The result of the first default Health_Rule of the kind that matches, in declaration order. */
function firstMatch(kind: KindName, conditionInput: HealthConditionInput): HealthState | undefined {
  const rule = declaration.healthRules.find(
    (candidate) => candidate.kinds.includes(kind) && condition(candidate.condition)(conditionInput),
  );
  return rule?.result;
}

function entityKind(name: KindName) {
  const found = declaration.entityKinds.find((kind) => kind.name === name);
  if (found === undefined) {
    throw new Error(`No entity kind named ${name}`);
  }
  return found;
}

describe("the Compute_Extension module", () => {
  it("is named Compute and is enabled by default (Req 9.33)", () => {
    expect(COMPUTE_EXTENSION_NAME).toBe("Compute");
    expect(declaration.name).toBe("Compute");
    expect(declaration.enabledByDefault).toBe(true);
  });

  it("declares exactly the kinds of COMPUTE_KINDS", () => {
    const declared = [
      ...declaration.entityKinds,
      ...declaration.equipmentKinds,
      ...declaration.rackKinds,
      ...declaration.componentKinds,
      ...declaration.linkKinds,
      ...declaration.associationKinds,
    ].map((kind) => kind.name);
    expect(declared.toSorted()).toEqual([...COMPUTE_KIND_NAMES].sort());
    expect(declaration.fallbackKind).toBeUndefined();
    expect(declaration.viewLayer).toBeUndefined();
    expect(declaration.settings).toEqual([]);
    expect(declaration.operations).toEqual([]);
    expect(declaration.topologyEntries).toEqual([]);
  });

  it("declares Host_Server and VM_Server one Rack_Slot high, each in its own Rack_Kind (Req 3.3)", () => {
    expect(declaration.equipmentKinds).toEqual([
      expect.objectContaining({
        name: COMPUTE_KINDS.hostServer,
        entityKind: COMPUTE_KINDS.host,
        height: 1,
        rackKinds: [COMPUTE_KINDS.hostRack],
      }),
      expect.objectContaining({
        name: COMPUTE_KINDS.vmServer,
        entityKind: COMPUTE_KINDS.vm,
        height: 1,
        rackKinds: [COMPUTE_KINDS.vmRack],
      }),
    ]);
  });

  it("declares Host_Rack with 20 and VM_Rack with 40 Rack_Slots, both in the middle of a Row (Req 3.36)", () => {
    expect(declaration.rackKinds).toEqual([
      expect.objectContaining({
        name: COMPUTE_KINDS.hostRack,
        declaredSlotCount: 20,
        equipmentKinds: [COMPUTE_KINDS.hostServer],
        position: "middle",
      }),
      expect.objectContaining({
        name: COMPUTE_KINDS.vmRack,
        declaredSlotCount: 40,
        equipmentKinds: [COMPUTE_KINDS.vmServer],
        position: "middle",
      }),
    ]);
  });

  it("declares the Hosting_Association from VM_Server to at most one Host_Server under hosts", () => {
    expect(declaration.associationKinds).toEqual([
      {
        name: COMPUTE_KINDS.hostingAssociation,
        holderKinds: [COMPUTE_KINDS.vmServer],
        otherEndKinds: [COMPUTE_KINDS.hostServer],
        feature: COMPUTE_FEATURES.hosts,
        atMostOneOtherEnd: true,
      },
    ]);
  });

  it("declares the fields of HostFields and VmFields with labels and no search-field mark (Req 2.2, 2.5, 2.6)", () => {
    const hostFields = ["maintenanceMode", "cpuUtilization", "memoryUtilization"] satisfies Array<
      keyof HostFields
    >;
    const vmFields = [
      "powerState",
      "vcpuCount",
      "memoryBytes",
      "ipAddresses",
      "lastPowerChange",
      "canSuspend",
    ] satisfies Array<keyof VmFields>;
    const host = entityKind(COMPUTE_KINDS.host);
    const vm = entityKind(COMPUTE_KINDS.vm);

    expect(host.fields.map((field) => field.name)).toEqual(hostFields);
    expect(vm.fields.map((field) => field.name)).toEqual(vmFields);
    for (const field of [...host.fields, ...vm.fields]) {
      expect(field.label).not.toBe("");
      expect(field.searchField).toBeUndefined();
    }
    expect(vm.fields.find((field) => field.name === "ipAddresses")?.valueType).toBe("string-list");
    expect(host.fields.find((field) => field.name === "maintenanceMode")?.valueType).toBe(
      "boolean",
    );
  });

  it("declares the Health_Signal status of Hosts and VMs (Req 2.9)", () => {
    for (const name of [COMPUTE_KINDS.host, COMPUTE_KINDS.vm]) {
      expect(entityKind(name).healthSignals).toEqual([
        { name: STATUS_SIGNAL, valueType: "string" },
      ]);
    }
  });

  it("is data that a JSON round trip keeps unchanged", () => {
    expect(JSON.parse(JSON.stringify(declaration))).toEqual(declaration);
  });

  it("has an AWS and an Azure Provider_Support that read VMs only, with no Operation and no claimed feature", () => {
    expect(Object.keys(computeExtension.providerSupports).sort()).toEqual(["aws", "azure"]);
    for (const support of Object.values(computeExtension.providerSupports)) {
      expect(support?.readers.map((reader) => reader.kinds)).toEqual([[COMPUTE_KINDS.vm]]);
      expect(support?.operations).toEqual([]);
      expect(support?.features).toBeUndefined();
    }
  });
});

describe("the Capability_Set features of the Compute_Extension", () => {
  const featureById = (id: string) =>
    declaration.capabilityFeatures.find((candidate) => candidate.id === id);

  it("declares each feature of COMPUTE_FEATURES once", () => {
    expect(declaration.capabilityFeatures.map((feature) => feature.id)).toEqual(
      COMPUTE_FEATURE_IDS,
    );
  });

  it("reports VM under virtual-machines and Host and the Hosting_Association under hosts only", () => {
    expect(featureById(COMPUTE_FEATURES.virtualMachines)?.kinds).toEqual([COMPUTE_KINDS.vm]);
    expect(featureById(COMPUTE_FEATURES.hosts)?.kinds).toEqual([
      COMPUTE_KINDS.host,
      COMPUTE_KINDS.hostingAssociation,
    ]);
    const featuresWithHost = declaration.capabilityFeatures
      .filter((feature) => feature.kinds.includes(COMPUTE_KINDS.host))
      .map((feature) => feature.id);
    expect(featuresWithHost).toEqual([COMPUTE_FEATURES.hosts]);
  });

  it("lists no Operation and no other kind until vm-operations declares the Operations", () => {
    for (const feature of declaration.capabilityFeatures) {
      expect(feature.operations).toEqual([]);
      if (
        feature.id !== COMPUTE_FEATURES.virtualMachines &&
        feature.id !== COMPUTE_FEATURES.hosts
      ) {
        expect(feature.kinds).toEqual([]);
      }
    }
  });
});

describe("the default Health_Rules of Hosts and VMs", () => {
  it("are fault, warning, ok, then the Stopped VM, each naming a condition of the module (Req 4.3, 4.23)", () => {
    expect(
      declaration.healthRules.map((rule) => [rule.condition, rule.result, rule.kinds]),
    ).toEqual([
      ["statusFault", "Critical", [COMPUTE_KINDS.host, COMPUTE_KINDS.vm]],
      ["statusWarning", "Degraded", [COMPUTE_KINDS.host, COMPUTE_KINDS.vm]],
      ["statusOk", "Healthy", [COMPUTE_KINDS.host, COMPUTE_KINDS.vm]],
      ["stoppedVmWithoutFault", "Healthy", [COMPUTE_KINDS.vm]],
    ]);
    expect(Object.keys(computeExtension.conditions).toSorted()).toEqual(
      declaration.healthRules.map((rule) => rule.condition).toSorted(),
    );
    expect(new Set(declaration.healthRules.map((rule) => rule.id)).size).toBe(4);
  });

  it("match the status value that each one names", () => {
    expect(condition("statusFault")(input({ status: "fault" }))).toBe(true);
    expect(condition("statusFault")(input({ status: "warning" }))).toBe(false);
    expect(condition("statusWarning")(input({ status: "warning" }))).toBe(true);
    expect(condition("statusWarning")(input({ status: "ok" }))).toBe(false);
    expect(condition("statusOk")(input({ status: "ok" }))).toBe(true);
    expect(condition("statusOk")(input({}))).toBe(false);
  });

  it("rate a VM whose powerState field is Stopped Healthy unless its status is fault", () => {
    const stoppedVm = condition("stoppedVmWithoutFault");
    expect(stoppedVm(input({}, { powerState: "Stopped" }))).toBe(true);
    expect(stoppedVm(input({ status: "unreadable" }, { powerState: "Stopped" }))).toBe(true);
    expect(stoppedVm(input({ status: "fault" }, { powerState: "Stopped" }))).toBe(false);
    expect(stoppedVm(input({ status: "unreadable" }, { powerState: "Running" }))).toBe(false);
  });

  it("read powerState from the fields and not from the Health_Signals", () => {
    const stoppedVm = condition("stoppedVmWithoutFault");
    expect(stoppedVm(input({ powerState: "Stopped" }, {}))).toBe(false);
    expect(stoppedVm(input({ powerState: "Running" }, { powerState: "Stopped" }))).toBe(true);
  });

  it("give the first matching result in declaration order", () => {
    const stopped = { powerState: "Stopped" };
    expect(firstMatch(COMPUTE_KINDS.vm, input({ status: "fault" }, stopped))).toBe("Critical");
    expect(firstMatch(COMPUTE_KINDS.vm, input({ status: "warning" }, stopped))).toBe("Degraded");
    expect(firstMatch(COMPUTE_KINDS.vm, input({ status: "other" }, stopped))).toBe("Healthy");
    expect(
      firstMatch(COMPUTE_KINDS.vm, input({ status: "other" }, { powerState: "Running" })),
    ).toBe(undefined);
    expect(firstMatch(COMPUTE_KINDS.host, input({ status: "ok" }))).toBe("Healthy");
    // The Stopped-VM rule applies to VMs only.
    expect(firstMatch(COMPUTE_KINDS.host, input({ status: "other" }, stopped))).toBe(undefined);
  });
});

describe("the simulation definition of the Compute_Extension", () => {
  it("has no counts and the status faults of Hosts and VMs", () => {
    expect(declaration.simulation).toEqual({
      counts: [],
      faults: [
        {
          kind: COMPUTE_KINDS.host,
          degraded: { status: "warning" },
          critical: { status: "fault" },
        },
        { kind: COMPUTE_KINDS.vm, degraded: { status: "warning" }, critical: { status: "fault" } },
      ],
    });
  });

  it("uses fault values that the default Health_Rules rate Degraded and Critical", () => {
    for (const fault of declaration.simulation?.faults ?? []) {
      expect(firstMatch(fault.kind, input(fault.degraded ?? {}))).toBe("Degraded");
      expect(firstMatch(fault.kind, input(fault.critical ?? {}))).toBe("Critical");
    }
  });

  it("generates no items and draws no random numbers", () => {
    const random: RandomSource = {
      integer: () => {
        throw new Error("integer drawn");
      },
      fraction: () => {
        throw new Error("fraction drawn");
      },
      fork: () => random,
    };
    const items = computeExtension.simulation?.generate({
      compute: {
        regions: [{ name: "region-a" }],
        availabilityZones: [{ name: "zone-a", region: "region-a" }],
        entities: [],
      },
      counts: {},
      random,
    });
    expect(items).toEqual({});
    expect(computeExtension.simulation?.operationChanges).toEqual([]);
  });
});
