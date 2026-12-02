// The Extension_Declaration of the Generic_Extension (design.md, "The Extension_Declaration").
//
// The declaration is data with no functions, so the Extension_Registry validates it and tests can
// generate variations of it. It declares the entity kind Generic_Resource, which is also the
// fallback kind, with the Equipment_Kind Generic_Equipment and the Rack_Kind Generic_Rack, and the
// entity kind Storage_Resource with Storage_Equipment and Storage_Rack (design choice 21). It declares
// no Component_Kind, Link_Kind, Association_Kind, Operation, setting, or Topology_Definition entry,
// and no View_Layer (Req 1.5). The conditions that `healthRules` names are in `health.ts`.
import {
  type ExtensionDeclaration,
  type FeatureId,
  type FieldDecl,
  type HealthRuleId,
  type HealthStatus,
  type KindName,
  type SimulationCountDecl,
  STATUS_SIGNAL,
} from "@rackwalk/contract";

/** The name of the Generic_Extension, under which the Backend_Configuration enables or disables it. */
export const GENERIC_EXTENSION_NAME = "Generic";

/** The one Capability_Set feature of the Generic_Extension, spelled like `virtual-machines`. */
export const GENERIC_FEATURE = "generic-resources" as "generic-resources" & FeatureId;

const GENERIC_KIND_LITERALS = {
  resource: "Generic_Resource",
  equipment: "Generic_Equipment",
  rack: "Generic_Rack",
  storageResource: "Storage_Resource",
  storageEquipment: "Storage_Equipment",
  storageRack: "Storage_Rack",
} as const;

/** Each kind of the Generic_Extension as a KindName that keeps its literal value. */
type GenericKinds = {
  readonly [K in keyof typeof GENERIC_KIND_LITERALS]: (typeof GENERIC_KIND_LITERALS)[K] & KindName;
};

/** The kinds of the Generic_Extension: the entity kind, the Equipment_Kind, and the Rack_Kind. */
export const GENERIC_KINDS = GENERIC_KIND_LITERALS as GenericKinds;

/** The names of the declared fields of a Generic_Resource (design choice 5). */
export const GENERIC_FIELDS = {
  providerType: "providerType",
  tags: "tags",
} as const;

/** The names of the simulation counts (Req 6.1). */
export const GENERIC_COUNTS = {
  resourcesPerAvailabilityZone: "resourcesPerAvailabilityZone",
  resourcesPerDataHallWithoutZone: "resourcesPerDataHallWithoutZone",
  percentWithoutStatus: "percentWithoutStatus",
} as const;

const FIELDS: FieldDecl[] = [
  {
    name: GENERIC_FIELDS.providerType,
    label: "Provider type",
    valueType: "string",
    forDisplay: true,
    searchField: true,
  },
  { name: GENERIC_FIELDS.tags, label: "Tags", valueType: "string-list", searchField: true },
];

const COUNTS: SimulationCountDecl[] = [
  { name: GENERIC_COUNTS.resourcesPerAvailabilityZone, min: 0, max: 10_000, default: 20 },
  { name: GENERIC_COUNTS.resourcesPerDataHallWithoutZone, min: 0, max: 10_000, default: 10 },
  { name: GENERIC_COUNTS.percentWithoutStatus, min: 0, max: 100, default: 0 },
];

const FAULT: HealthStatus = "fault";
const WARNING: HealthStatus = "warning";

const ruleId = (id: string) => id as HealthRuleId;

/** The Extension_Declaration of the Generic_Extension. */
export const GENERIC_DECLARATION: ExtensionDeclaration = {
  name: GENERIC_EXTENSION_NAME,
  enabledByDefault: true,
  entityKinds: [
    {
      name: GENERIC_KINDS.resource,
      fields: FIELDS,
      healthSignals: [{ name: STATUS_SIGNAL, valueType: "string" }],
    },
    {
      name: GENERIC_KINDS.storageResource,
      fields: FIELDS,
      healthSignals: [{ name: STATUS_SIGNAL, valueType: "string" }],
    },
  ],
  equipmentKinds: [
    {
      name: GENERIC_KINDS.equipment,
      entityKind: GENERIC_KINDS.resource,
      height: 1,
      rackKinds: [GENERIC_KINDS.rack],
      appearanceId: "generic-unit",
      noDataOptOut: true,
    },
    {
      name: GENERIC_KINDS.storageEquipment,
      entityKind: GENERIC_KINDS.storageResource,
      height: 1,
      rackKinds: [GENERIC_KINDS.storageRack],
      appearanceId: "generic-storage-unit",
      noDataOptOut: true,
    },
  ],
  rackKinds: [
    {
      name: GENERIC_KINDS.rack,
      declaredSlotCount: 40,
      equipmentKinds: [GENERIC_KINDS.equipment],
      position: "last",
      overviewAppearanceId: "generic-rack",
    },
    {
      name: GENERIC_KINDS.storageRack,
      declaredSlotCount: 40,
      equipmentKinds: [GENERIC_KINDS.storageEquipment],
      position: "last",
      overviewAppearanceId: "generic-storage-rack",
    },
  ],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [],
  healthRules: [
    {
      id: ruleId("generic-status-fault"),
      kinds: [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
      condition: "statusFault",
      result: "Critical",
      summary: "Provider reports a fault",
    },
    {
      id: ruleId("generic-status-warning"),
      kinds: [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
      condition: "statusWarning",
      result: "Degraded",
      summary: "Provider reports a warning",
    },
    {
      id: ruleId("generic-status-ok"),
      kinds: [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
      condition: "statusOk",
      result: "Healthy",
      summary: "Provider reports no problem",
    },
  ],
  settings: [],
  operations: [],
  capabilityFeatures: [
    {
      id: GENERIC_FEATURE,
      kinds: [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
      operations: [],
    },
  ],
  topologyEntries: [],
  fallbackKind: GENERIC_KINDS.resource,
  simulation: {
    counts: COUNTS,
    faults: [
      {
        kind: GENERIC_KINDS.resource,
        degraded: { [STATUS_SIGNAL]: WARNING },
        critical: { [STATUS_SIGNAL]: FAULT },
      },
      {
        kind: GENERIC_KINDS.storageResource,
        degraded: { [STATUS_SIGNAL]: WARNING },
        critical: { [STATUS_SIGNAL]: FAULT },
      },
    ],
  },
};
