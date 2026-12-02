import {
  ACTIVITY_FEATURES,
  ACTIVITY_VALUE_FIELDS,
  type ActivityValueField,
  COMPUTE_FEATURE_IDS,
  COMPUTE_FEATURES,
  COMPUTE_KIND_NAMES,
  COMPUTE_KINDS,
  type FieldValue,
  type FieldValues,
  FORCE_POWER_OFF,
  type HealthConditionInput,
  type HealthState,
  HOST_OPERATIONS,
  type HostFields,
  type KindName,
  type ProviderId,
  type RandomSource,
  STATUS_SIGNAL,
  type VmFields,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { AWS_VM_OPERATION_ENTRIES } from "../adapters/aws/compute-provider.js";
import { AZURE_VM_OPERATION_ENTRIES } from "../adapters/azure/compute-provider.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "./compute.js";

const VM_OPERATIONS = ["Power_On", "Power_Off", "Force_Power_Off", "Reboot", "Suspend", "Resume"];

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

  it("declares the fields of HostFields and VmFields with labels and no mark, then tags (Req 2.2, 2.5, 2.6)", () => {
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
      "cpuUtilization",
      "memoryUtilization",
      "networkInBitsPerSecond",
      "networkOutBitsPerSecond",
    ] satisfies Array<keyof VmFields>;
    const host = entityKind(COMPUTE_KINDS.host);
    const vm = entityKind(COMPUTE_KINDS.vm);

    expect(host.fields.map((field) => field.name)).toEqual([...hostFields, "tags"]);
    expect(vm.fields.map((field) => field.name)).toEqual([...vmFields, "tags"]);
    for (const field of [...host.fields, ...vm.fields]) {
      expect(field.label).not.toBe("");
      if (field.name !== "tags") {
        expect(field.searchField).toBeUndefined();
      }
      expect(field.forDisplay).toBeUndefined();
    }
    expect(vm.fields.find((field) => field.name === "ipAddresses")?.valueType).toBe("string-list");
    expect(host.fields.find((field) => field.name === "maintenanceMode")?.valueType).toBe(
      "boolean",
    );
    // The VM Activity_Values are declared under vm-activity; no Host field names a feature
    // (hall-polish Req 26.3, 26.17).
    const activity = vmFields.slice(-4);
    for (const field of vm.fields) {
      expect(field.feature, field.name).toBe(
        (activity as string[]).includes(field.name) ? "vm-activity" : undefined,
      );
    }
    for (const field of host.fields) expect(field.feature, field.name).toBeUndefined();
  });

  it("declares the tags of Hosts and VMs as a string-list search field, not for display (hall-polish Req 25.1, 25.7)", () => {
    for (const name of [COMPUTE_KINDS.host, COMPUTE_KINDS.vm]) {
      expect(entityKind(name).fields.filter((field) => field.name === "tags")).toEqual([
        { name: "tags", label: "Tags", valueType: "string-list", searchField: true },
      ]);
    }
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

  it("has an AWS and an Azure Provider_Support that read VMs only and carry out the VM Operations, each claiming vm-activity alone", () => {
    expect(computeExtension.providerSupports.aws?.operations).toEqual([
      ...AWS_VM_OPERATION_ENTRIES,
    ]);
    expect(computeExtension.providerSupports.azure?.operations).toEqual([
      ...AZURE_VM_OPERATION_ENTRIES,
    ]);
    expect(Object.keys(computeExtension.providerSupports).sort()).toEqual(["aws", "azure"]);
    for (const support of Object.values(computeExtension.providerSupports)) {
      expect(support?.readers.map((reader) => reader.kinds)).toEqual([[COMPUTE_KINDS.vm]]);
      expect(support?.operations.map((entry) => entry.operation)).toEqual(VM_OPERATIONS);
    }
    // The AWS client reads vm-activity through CloudWatch, the Azure client through
    // metrics:getBatch (hall-polish Req 26.6, 26.7).
    expect(computeExtension.providerSupports.aws?.features).toEqual([ACTIVITY_FEATURES.vmActivity]);
    expect(computeExtension.providerSupports.azure?.features).toEqual([
      ACTIVITY_FEATURES.vmActivity,
    ]);
  });
});

describe("the Operations of the Compute_Extension (vm-operations Req 3.1 to 3.3, 3.11, 3.26, 4.1, 4.5)", () => {
  const byName = (name: string) => {
    const found = declaration.operations.find((operation) => operation.name === name);
    if (found === undefined) throw new Error(`No Operation named ${name}`);
    return found;
  };

  it("declares the Operation_Validity_Table of the design", () => {
    expect(
      declaration.operations.map((o) => [
        o.name,
        o.targetKind,
        o.validity.stateField,
        o.validity.validFrom,
        o.validity.expectedResult,
        o.pendingValue,
        o.disruptive,
        o.requiresTypedName,
      ]),
    ).toEqual([
      ["Power_On", "VM", "powerState", ["Stopped"], "Running", "Pending", false, undefined],
      ["Power_Off", "VM", "powerState", ["Running"], "Stopped", "Pending", true, false],
      [
        "Force_Power_Off",
        "VM",
        "powerState",
        ["Running", "Suspended", "Pending"],
        "Stopped",
        "Pending",
        true,
        true,
      ],
      ["Reboot", "VM", "powerState", ["Running"], "Running", "Pending", true, false],
      ["Suspend", "VM", "powerState", ["Running"], "Suspended", "Pending", true, false],
      ["Resume", "VM", "powerState", ["Suspended"], "Running", "Pending", false, undefined],
      ["Enter_Maintenance", "Host", "maintenanceMode", [false], true, undefined, true, true],
      ["Exit_Maintenance", "Host", "maintenanceMode", [true], false, undefined, false, undefined],
    ]);
    expect(byName(FORCE_POWER_OFF).requiresTypedName).toBe(true);
    for (const name of HOST_OPERATIONS) {
      expect(byName(name).targetKind).toBe(COMPUTE_KINDS.host);
      expect("pendingValue" in byName(name)).toBe(false);
    }
  });

  it("assigns each Operation to the feature of its name, which lists it", () => {
    for (const operation of declaration.operations) {
      expect(operation.feature as string).toBe(operation.name);
      expect(
        declaration.capabilityFeatures.find((feature) => feature.id === operation.feature)
          ?.operations,
      ).toEqual([operation.name]);
    }
  });

  it("gives each Disruptive_Operation a fixed impact statement and no other Operation one", () => {
    for (const operation of declaration.operations) {
      if (operation.disruptive) {
        expect(operation.impactStatement).not.toBe("");
        expect(operation.impactStatement).not.toMatch(/[{}]/);
      } else {
        expect(operation.impactStatement).toBeUndefined();
      }
    }
    expect(byName("Enter_Maintenance").impactStatement).toBe(
      "The provider stops placing new VMs on the Host.",
    );
  });
});

describe("the Capability_Set features of the Compute_Extension", () => {
  const featureById = (id: string) =>
    declaration.capabilityFeatures.find((candidate) => candidate.id === id);

  it("declares each feature of COMPUTE_FEATURES once, then vm-activity", () => {
    expect(declaration.capabilityFeatures.map((feature) => feature.id)).toEqual([
      ...COMPUTE_FEATURE_IDS,
      ACTIVITY_FEATURES.vmActivity,
    ]);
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

  it("lists only the kinds of virtual-machines and hosts and no Operation outside its own feature", () => {
    for (const feature of declaration.capabilityFeatures) {
      expect(feature.operations).toEqual(
        declaration.operations.filter((o) => o.feature === feature.id).map((o) => o.name),
      );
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
  });

  it("changes the target of each Operation to the expected result", () => {
    const changes = computeExtension.simulation?.operationChanges ?? [];
    expect(changes.map((change) => change.operation)).toEqual(
      declaration.operations.map((operation) => operation.name),
    );
    const before = Date.now();
    for (const change of changes) {
      const operation = declaration.operations.find((o) => o.name === change.operation);
      const isVm = operation?.targetKind === COMPUTE_KINDS.vm;
      const result = change.apply({
        providerId: "p-1" as ProviderId,
        kind: isVm ? COMPUTE_KINDS.vm : COMPUTE_KINDS.host,
        fields: isVm ? { powerState: "Running", lastPowerChange: 0 } : { maintenanceMode: false },
        healthSignals: [],
      });
      const stateField = operation?.validity.stateField ?? "";
      expect(result.fields?.[stateField]).toBe(operation?.validity.expectedResult);
      if (isVm) {
        expect(result.fields?.lastPowerChange).toBeGreaterThanOrEqual(before);
      } else {
        expect(Object.keys(result.fields ?? {})).toEqual(["maintenanceMode"]);
      }
      expect(result.healthSignals).toBeUndefined();
    }
  });
});

describe("the activity fields of the Compute_Extension (hall-polish Req 26.3, 26.15)", () => {
  const VM_ACTIVITY_FIELDS = [
    "cpuUtilization",
    "memoryUtilization",
    "networkInBitsPerSecond",
    "networkOutBitsPerSecond",
  ] satisfies Array<keyof VmFields & ActivityValueField>;

  it("declares the four VM Activity_Values as number fields with no mark, under vm-activity", () => {
    const vm = entityKind(COMPUTE_KINDS.vm);
    for (const name of VM_ACTIVITY_FIELDS) {
      const field = vm.fields.find((candidate) => candidate.name === name);
      expect(field?.valueType, name).toBe("number");
      expect(field?.forDisplay, name).toBeUndefined();
      expect(field?.searchField, name).toBeUndefined();
    }
    // Like host-maintenance, the feature gates fields and holds no kind or Operation, so only a
    // Provider_Support that names it in `features` covers it.
    expect(
      declaration.capabilityFeatures.find((f) => f.id === ACTIVITY_FEATURES.vmActivity),
    ).toEqual({ id: ACTIVITY_FEATURES.vmActivity, kinds: [], operations: [] });
    expect(declaration.operations.map((o) => o.feature)).not.toContain(
      ACTIVITY_FEATURES.vmActivity,
    );
  });

  it("declares no Health_Signal named as an Activity_Value", () => {
    const signals = declaration.entityKinds.flatMap((kind) =>
      kind.healthSignals.map((s) => s.name),
    );
    for (const name of ACTIVITY_VALUE_FIELDS) {
      expect(signals).not.toContain(name);
    }
  });

  it("declares no default Health_Rule whose result changes with an Activity_Value (Req 26.15)", () => {
    const statuses = [undefined, "ok", "warning", "fault", "unreadable"];
    const powerStates = [undefined, "Running", "Stopped", "Suspended", "Pending", "Unknown"];
    const activityVariants: FieldValues[] = [
      { cpuUtilization: 0, memoryUtilization: 0, networkInBitsPerSecond: 0 },
      { cpuUtilization: 100, memoryUtilization: 100 },
      {
        cpuUtilization: 50,
        memoryUtilization: 90,
        networkInBitsPerSecond: 1_000,
        networkOutBitsPerSecond: 100_000_000_000,
      },
    ];
    for (const rule of declaration.healthRules) {
      const evaluate = condition(rule.condition);
      for (const status of statuses) {
        for (const powerState of powerStates) {
          const own = status === undefined ? {} : { status };
          const base: FieldValues = powerState === undefined ? {} : { powerState };
          const without = evaluate(input(own, base));
          for (const activity of activityVariants) {
            // The Activity_Values as fields, where they arrive, and as signals of the same names.
            expect(evaluate(input(own, { ...base, ...activity })), rule.id).toBe(without);
            expect(evaluate(input({ ...own, ...activity }, base)), rule.id).toBe(without);
          }
        }
      }
      expect(rule.settings ?? []).toEqual([]);
    }
  });
});

describe("the Compute_Extension's Health_Rule summaries (hall-polish Req 11.16)", () => {
  it("declares a summary of 1 to 80 characters for every default Health_Rule", () => {
    expect(declaration.healthRules.length).toBeGreaterThan(0);
    for (const { id, summary } of declaration.healthRules) {
      expect(typeof summary, id).toBe("string");
      expect(summary?.length, id).toBeGreaterThanOrEqual(1);
      expect(summary?.length, id).toBeLessThanOrEqual(80);
    }
  });
});
