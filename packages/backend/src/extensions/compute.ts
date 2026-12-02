// The Compute_Extension (design choice 16): the Extension that declares Hosts and VMs.
//
// Rackwalk has no kinds of its own, so the kinds Host, VM, Host_Server, VM_Server, Host_Rack,
// VM_Rack, and Hosting_Association come from this ordinary `ExtensionModule`, which is enabled
// unless the Backend_Configuration disables it (Req 9.33). The contract's `COMPUTE_KINDS` and
// `COMPUTE_FEATURES` name its kinds and features for every package.
//
// The Simulated_Adapter generates the Hosts and VMs itself from its settings (task 10.1), so the
// generator here returns no items. The simulation definition exists so that the fault pool of
// design choice 12 holds the `status` faults of Hosts and VMs like those of every other Extension.
// The Provider_Supports for AWS and Azure read VMs only (administration) and carry out the six VM
// Operations; the declaration holds the eight Operations of vm-operations, each under the feature
// of its name. The rules that vm-operations states for named Compute Operations, such as the
// Suspend rule, live in the contract's `compute-operation-rules.ts`, not in this declaration.
import {
  ACTIVITY_FEATURES,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  CORE_SETTING_RANGES,
  type ExtensionDeclaration,
  type ExtensionModule,
  type FeatureDecl,
  type FeatureId,
  type FieldDecl,
  type HealthCondition,
  type HealthRuleId,
  type HealthStatus,
  type HostFields,
  type OperationConfirmation,
  type OperationDecl,
  type OperationName,
  type PowerState,
  type ProviderSupport,
  type SimulatedOperationChange,
  STATUS_SIGNAL,
  type VmFields,
} from "@rackwalk/contract";
import {
  AWS_VM_OPERATION_ENTRIES,
  type AwsOperationClient,
  type AwsVmReadClient,
  awsVmConsoleLink,
  readAwsVms,
} from "../adapters/aws/compute-provider.js";
import {
  AZURE_VM_OPERATION_ENTRIES,
  type AzureOperationClient,
  type AzureVmReadClient,
  azureVmConsoleLink,
  readAzureVms,
} from "../adapters/azure/compute-provider.js";

import { COMPUTE_EXTENSION_NAME } from "./compute-name.js";

export { COMPUTE_EXTENSION_NAME };

// ---------------------------------------------------------------------------------------------
// Fields of Host and VM (Req 2.2, 2.5, 2.6; design choice 14)
// ---------------------------------------------------------------------------------------------

/** The declared value type that the TypeScript type of a field's value gives. */
type FieldValueTypeOf<T> = T extends readonly string[]
  ? "string-list"
  : T extends readonly number[]
    ? "number-list"
    : T extends readonly boolean[]
      ? "boolean-list"
      : T extends string
        ? "string"
        : T extends number
          ? "number"
          : T extends boolean
            ? "boolean"
            : never;

/**
 * One declaration for every field of `F`, optional fields included, by field name, with the value
 * type that the field's TypeScript type gives. A field that `F` lacks, a missing field, or a wrong
 * value type fails to compile, so the declared fields follow `HostFields` and `VmFields`.
 */
type FieldDeclsOf<F> = {
  readonly [K in keyof F]-?: Omit<FieldDecl, "name" | "valueType"> & {
    valueType: FieldValueTypeOf<NonNullable<F[K]>>;
  };
};

/**
 * The tags of a Host or VM, as `name=value` entries, declared last for both kinds and marked as a
 * search field, not for display, as the Generic_Extension declares its `tags` (hall-polish
 * Req 25.1, 25.7; design choice 25; decisions item 13). It is the only Compute field with the
 * search-field mark: the Search_Service otherwise finds Hosts and VMs by name and identifier
 * (Req 8.15).
 */
const TAGS_DECL = { label: "Tags", valueType: "string-list", searchField: true } as const;

/** A VM Activity_Value, a number field declared under the feature `vm-activity` (Req 26.3). */
function vmActivityDecl(label: string) {
  return { label, valueType: "number", feature: ACTIVITY_FEATURES.vmActivity } as const;
}

const HOST_FIELDS = {
  maintenanceMode: { label: "Maintenance mode", valueType: "boolean" },
  cpuUtilization: { label: "CPU utilization", valueType: "number" },
  memoryUtilization: { label: "Memory utilization", valueType: "number" },
  tags: TAGS_DECL,
} satisfies FieldDeclsOf<HostFields>;

const VM_FIELDS = {
  powerState: { label: "Power state", valueType: "string" },
  vcpuCount: { label: "vCPU count", valueType: "number" },
  memoryBytes: { label: "Memory size", valueType: "number" },
  ipAddresses: { label: "IP addresses", valueType: "string-list" },
  lastPowerChange: { label: "Last power change", valueType: "number" },
  canSuspend: { label: "Can be suspended", valueType: "boolean" },
  // The Activity_Values of a VM, declared under `vm-activity` (hall-polish Req 26.3). No default
  // Health_Rule reads them (Req 26.15).
  cpuUtilization: vmActivityDecl("CPU utilization"),
  memoryUtilization: vmActivityDecl("Memory utilization"),
  networkInBitsPerSecond: vmActivityDecl("Network in (bit/s)"),
  networkOutBitsPerSecond: vmActivityDecl("Network out (bit/s)"),
  tags: TAGS_DECL,
} satisfies FieldDeclsOf<VmFields>;

/** The field declarations of one kind, in the order of the record. */
function fieldList(decls: Readonly<Record<string, Omit<FieldDecl, "name">>>): FieldDecl[] {
  return Object.entries(decls).map(([name, decl]) => ({ name, ...decl }));
}

/** The Health_Signal `status` that a Cloud_Adapter reports for each Host and VM (Req 2.9). */
const STATUS_SIGNAL_DECL = { name: STATUS_SIGNAL, valueType: "string" } as const;

// ---------------------------------------------------------------------------------------------
// Default Health_Rules (Req 4.3, 4.23)
// ---------------------------------------------------------------------------------------------

const FAULT: HealthStatus = "fault";
const WARNING: HealthStatus = "warning";
const OK: HealthStatus = "ok";
const STOPPED: PowerState = "Stopped";
const POWER_STATE_FIELD = "powerState" satisfies keyof VmFields;

/** A condition that holds when the item's own Health_Signal `status` has the given value. */
function statusIs(status: HealthStatus): HealthCondition {
  return ({ own }) => own[STATUS_SIGNAL] === status;
}

/**
 * The condition functions that the default Health_Rules name. `stoppedVmWithoutFault` reads the
 * VM's Power_State from the item's `fields`, because a Power_State is a field and not a
 * Health_Signal (design choice 14).
 */
const CONDITIONS = {
  statusFault: statusIs(FAULT),
  statusWarning: statusIs(WARNING),
  statusOk: statusIs(OK),
  stoppedVmWithoutFault: ({ own, fields }) =>
    fields[POWER_STATE_FIELD] === STOPPED && own[STATUS_SIGNAL] !== FAULT,
} satisfies Record<string, HealthCondition>;

type ConditionName = keyof typeof CONDITIONS;

const ruleId = (id: string) => id as HealthRuleId;

const HOST_AND_VM = [COMPUTE_KINDS.host, COMPUTE_KINDS.vm];

// ---------------------------------------------------------------------------------------------
// Capability_Set features (Req 9.9, 9.10; design choice 16)
// ---------------------------------------------------------------------------------------------

/** The features of the Operations on VMs and Hosts, one per Operation of the same name. */
const OPERATION_FEATURES = [
  COMPUTE_FEATURES.powerOn,
  COMPUTE_FEATURES.powerOff,
  COMPUTE_FEATURES.forcePowerOff,
  COMPUTE_FEATURES.reboot,
  COMPUTE_FEATURES.suspend,
  COMPUTE_FEATURES.resume,
  COMPUTE_FEATURES.enterMaintenance,
  COMPUTE_FEATURES.exitMaintenance,
];

/** The Operation of the same name as an Operation feature: each Operation has its own feature. */
const operationOf = (feature: FeatureId) => feature as string as OperationName;

/**
 * VM is reported under `virtual-machines`, and Host and the Hosting_Association only under `hosts`,
 * so a Cloud_Adapter exposes Hosts exactly when its Capability_Set includes `hosts`. Host
 * maintenance gates the Maintenance_Mode field (Req 2.5) and holds no kind. Each Operation feature
 * holds the Operation of its name (vm-operations Req 3.26). `vm-activity` gates the Activity_Values
 * of VMs (hall-polish Req 26.3) and, like Host maintenance, holds no kind or Operation, so a
 * Provider_Support covers it only where its `features` names it (administration design choice 13).
 */
const CAPABILITY_FEATURES: FeatureDecl[] = [
  { id: COMPUTE_FEATURES.virtualMachines, kinds: [COMPUTE_KINDS.vm], operations: [] },
  {
    id: COMPUTE_FEATURES.hosts,
    kinds: [COMPUTE_KINDS.host, COMPUTE_KINDS.hostingAssociation],
    operations: [],
  },
  { id: COMPUTE_FEATURES.hostMaintenance, kinds: [], operations: [] },
  ...OPERATION_FEATURES.map((id) => ({ id, kinds: [], operations: [operationOf(id)] })),
  { id: ACTIVITY_FEATURES.vmActivity, kinds: [], operations: [] },
];

// ---------------------------------------------------------------------------------------------
// Operations (vm-operations design.md, "extensions/compute.ts"; Req 3.1 to 3.3, 3.11, 4.1, 4.5)
// ---------------------------------------------------------------------------------------------

const RUNNING: PowerState = "Running";
const SUSPENDED: PowerState = "Suspended";
const PENDING: PowerState = "Pending";
const MAINTENANCE_MODE_FIELD = "maintenanceMode" satisfies keyof HostFields;
const LAST_POWER_CHANGE_FIELD = "lastPowerChange" satisfies keyof VmFields;

/** A VM Operation: its state is the Power_State, which reads Pending while it runs (Req 5.15). */
function vmOperation(
  feature: FeatureId,
  validFrom: PowerState[],
  expectedResult: PowerState,
  confirmation: OperationConfirmation,
): OperationDecl {
  return {
    name: operationOf(feature),
    targetKind: COMPUTE_KINDS.vm,
    validity: { stateField: POWER_STATE_FIELD, validFrom, expectedResult },
    pendingValue: PENDING,
    feature,
    ...confirmation,
  };
}

/** A Host Operation: its state is the Maintenance_Mode status, with no pending value (design choice 2). */
function hostOperation(
  feature: FeatureId,
  validFrom: boolean,
  confirmation: OperationConfirmation,
): OperationDecl {
  return {
    name: operationOf(feature),
    targetKind: COMPUTE_KINDS.host,
    validity: {
      stateField: MAINTENANCE_MODE_FIELD,
      validFrom: [validFrom],
      expectedResult: !validFrom,
    },
    feature,
    ...confirmation,
  };
}

const NOT_DISRUPTIVE: OperationConfirmation = { disruptive: false };

/** A Disruptive_Operation with its fixed impact statement (Req 4.1) and typed-name flag (Req 4.5). */
function disruptive(requiresTypedName: boolean, impactStatement: string): OperationConfirmation {
  return { disruptive: true, requiresTypedName, impactStatement };
}

/** The eight Operations, in the order of the Operation_Validity_Table (Req 3.1, 3.2, 3.3). */
const OPERATIONS: OperationDecl[] = [
  vmOperation(COMPUTE_FEATURES.powerOn, [STOPPED], RUNNING, NOT_DISRUPTIVE),
  vmOperation(
    COMPUTE_FEATURES.powerOff,
    [RUNNING],
    STOPPED,
    disruptive(false, "The guest operating system shuts down and every workload on the VM stops."),
  ),
  vmOperation(
    COMPUTE_FEATURES.forcePowerOff,
    [RUNNING, SUSPENDED, PENDING],
    STOPPED,
    disruptive(
      true,
      "The VM stops at once without a guest shutdown; every workload on the VM stops and unsaved data is lost.",
    ),
  ),
  vmOperation(
    COMPUTE_FEATURES.reboot,
    [RUNNING],
    RUNNING,
    disruptive(
      false,
      "The guest operating system restarts and every workload on the VM stops until it is back.",
    ),
  ),
  vmOperation(
    COMPUTE_FEATURES.suspend,
    [RUNNING],
    SUSPENDED,
    disruptive(false, "The VM is suspended and every workload on the VM pauses until Resume."),
  ),
  vmOperation(COMPUTE_FEATURES.resume, [SUSPENDED], RUNNING, NOT_DISRUPTIVE),
  hostOperation(
    COMPUTE_FEATURES.enterMaintenance,
    false,
    disruptive(true, "The provider stops placing new VMs on the Host."),
  ),
  hostOperation(COMPUTE_FEATURES.exitMaintenance, true, NOT_DISRUPTIVE),
];

/**
 * The simulated change of each Operation: the expected result of its validity table, and for a VM
 * Operation the time of the power change (Req 1.27 of hall-model).
 */
const OPERATION_CHANGES: SimulatedOperationChange[] = OPERATIONS.map((operation) => ({
  operation: operation.name,
  apply: () => ({
    fields:
      operation.targetKind === COMPUTE_KINDS.vm
        ? {
            [operation.validity.stateField]: operation.validity.expectedResult,
            [LAST_POWER_CHANGE_FIELD]: Date.now(),
          }
        : { [operation.validity.stateField]: operation.validity.expectedResult },
  }),
}));

// ---------------------------------------------------------------------------------------------
// The declaration and the module
// ---------------------------------------------------------------------------------------------

const declaration: ExtensionDeclaration = {
  name: COMPUTE_EXTENSION_NAME,
  enabledByDefault: true,
  entityKinds: [
    {
      name: COMPUTE_KINDS.host,
      fields: fieldList(HOST_FIELDS),
      healthSignals: [STATUS_SIGNAL_DECL],
    },
    { name: COMPUTE_KINDS.vm, fields: fieldList(VM_FIELDS), healthSignals: [STATUS_SIGNAL_DECL] },
  ],
  equipmentKinds: [
    {
      name: COMPUTE_KINDS.hostServer,
      entityKind: COMPUTE_KINDS.host,
      height: 1,
      rackKinds: [COMPUTE_KINDS.hostRack],
      appearanceId: "compute-host-server",
    },
    {
      name: COMPUTE_KINDS.vmServer,
      entityKind: COMPUTE_KINDS.vm,
      height: 1,
      rackKinds: [COMPUTE_KINDS.vmRack],
      appearanceId: "compute-vm-server",
    },
  ],
  // The declared slot counts are the defaults of Host_Slots_Per_Rack and VM_Slots_Per_Rack, the
  // settings that take their place in the Backend_Configuration (design choice 16).
  rackKinds: [
    {
      name: COMPUTE_KINDS.hostRack,
      declaredSlotCount: CORE_SETTING_RANGES.hostSlotsPerRack.default,
      equipmentKinds: [COMPUTE_KINDS.hostServer],
      position: "middle",
      overviewAppearanceId: "compute-host-rack",
    },
    {
      name: COMPUTE_KINDS.vmRack,
      declaredSlotCount: CORE_SETTING_RANGES.vmSlotsPerRack.default,
      equipmentKinds: [COMPUTE_KINDS.vmServer],
      position: "middle",
      overviewAppearanceId: "compute-vm-rack",
    },
  ],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [
    {
      name: COMPUTE_KINDS.hostingAssociation,
      holderKinds: [COMPUTE_KINDS.vmServer],
      otherEndKinds: [COMPUTE_KINDS.hostServer],
      feature: COMPUTE_FEATURES.hosts,
      atMostOneOtherEnd: true,
    },
  ],
  // Evaluated in this order, after the configured Health_Rules (Req 4.12, 4.23).
  healthRules: [
    {
      id: ruleId("compute-status-fault"),
      kinds: HOST_AND_VM,
      condition: "statusFault" satisfies ConditionName,
      result: "Critical",
      summary: "Status check reports a fault",
    },
    {
      id: ruleId("compute-status-warning"),
      kinds: HOST_AND_VM,
      condition: "statusWarning" satisfies ConditionName,
      result: "Degraded",
      summary: "Status check reports a warning",
    },
    {
      id: ruleId("compute-status-ok"),
      kinds: HOST_AND_VM,
      condition: "statusOk" satisfies ConditionName,
      result: "Healthy",
      summary: "Status check reports no problem",
    },
    {
      id: ruleId("compute-stopped-vm"),
      kinds: [COMPUTE_KINDS.vm],
      condition: "stoppedVmWithoutFault" satisfies ConditionName,
      result: "Healthy",
      summary: "VM is stopped and reports no fault",
    },
  ],
  settings: [],
  operations: OPERATIONS,
  capabilityFeatures: CAPABILITY_FEATURES,
  topologyEntries: [],
  simulation: {
    counts: [],
    faults: [
      {
        kind: COMPUTE_KINDS.host,
        degraded: { [STATUS_SIGNAL]: WARNING },
        critical: { [STATUS_SIGNAL]: FAULT },
      },
      {
        kind: COMPUTE_KINDS.vm,
        degraded: { [STATUS_SIGNAL]: WARNING },
        critical: { [STATUS_SIGNAL]: FAULT },
      },
    ],
  },
};

// ---------------------------------------------------------------------------------------------
// Provider_Supports (administration design.md, "Compute_Extension Provider_Supports (backend)";
// administration design choices 13 and 16)
// ---------------------------------------------------------------------------------------------

// Each reader reports the VM kind only, which covers the `virtual-machines` feature; no reader
// reports Host, so `hosts` stays uncovered (administration Req 2.3, 2.4). `operations` holds the
// six VM Operations, which cover their features; no entry covers a Host Operation, because neither
// provider reports Hosts. `features` names no empty Compute feature, such as `host-maintenance`,
// so none enters the Capability_Set; each names `vm-activity`, which the AWS client reads through
// CloudWatch and the Azure client through `metrics:getBatch` while the Activity_Interval is above
// 0 (hall-polish Req 26.5, 26.6, 26.7).
// The readers use the Cloud_Connection's client and the Operations the User's Cloud_Identity
// client (administration Req 2.7, 2.8). `consoleLink` builds the Console_Link of each VM and of no
// Host (hall-polish Req 19.7, design choice 20).
const awsCompute: ProviderSupport<AwsVmReadClient & AwsOperationClient> = {
  readers: [{ kinds: [COMPUTE_KINDS.vm], read: readAwsVms }],
  operations: [...AWS_VM_OPERATION_ENTRIES],
  features: [ACTIVITY_FEATURES.vmActivity],
  consoleLink: awsVmConsoleLink,
};

const azureCompute: ProviderSupport<AzureVmReadClient & AzureOperationClient> = {
  readers: [{ kinds: [COMPUTE_KINDS.vm], read: readAzureVms }],
  operations: [...AZURE_VM_OPERATION_ENTRIES],
  features: [ACTIVITY_FEATURES.vmActivity],
  consoleLink: azureVmConsoleLink,
};

/** The Compute_Extension module, which `src/extensions/modules.ts` lists first (design choice 16). */
export const computeExtension: ExtensionModule = {
  declaration,
  conditions: CONDITIONS,
  simulation: {
    // The Simulated_Adapter generates the Hosts and VMs itself (Req 1.5, 1.7, 1.14).
    generate: () => ({}),
    operationChanges: OPERATION_CHANGES,
  },
  providerSupports: { aws: awsCompute, azure: azureCompute },
};
