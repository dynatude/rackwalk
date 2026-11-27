// The test-only fixture Extension (tasks.md, task 3.5).
//
// An ordinary `ExtensionModule` that the unit, property, and integration tests and the Requirement 7
// benchmark enable beside the Compute_Extension. It is never listed in `src/extensions/modules.ts`,
// and the package build compiles `src/` only, so it never reaches the build output.
//
// It declares one item of each shape that the core criteria treat generically:
// - Fixture_Appliance, an entity kind whose Equipment_Kind Fixture_Appliance_Unit is 2 Rack_Slots
//   high (Req 3.24) and sits in Fixture_Appliance_Rack, which stands first in a Row (Req 3.32);
// - Fixture_Resource, the fallback kind (Req 9.29), whose Equipment_Kind Fixture_Resource_Unit
//   declares the no-data opt-out (Req 4.22) and the `rows-of-availability-zones` placement
//   (Req 3.27; design choice 10) and sits in Fixture_Resource_Rack, which states no position and so
//   stands last (Req 3.33);
// - Fixture_Segment, a group entity kind without Equipment;
// - Fixture_Port, a rear Component_Kind on Host_Server and Fixture_Appliance_Unit that counts toward
//   its Equipment and declares the no-data opt-out (Req 4.21), and Fixture_Interface, a front
//   Component_Kind on VM_Server that does not count;
// - Fixture_Cable, a Link_Kind between Fixture_Ports;
// - Fixture_Segment_Membership, a membership Association_Kind (Req 9.21), and Fixture_Dependency, a
//   pair Association_Kind whose holders include VM_Server and Fixture_Interface and whose other
//   ends include Fixture_Port, so a Host's Fixture_Ports can be related to the Fixture_Interfaces
//   of the Host's own VMs, which Req 4.6 and 4.18 leave out of their inputs (Req 9.32; design
//   choice 14). The simulation generates Fixture_Dependency for Fixture_Appliances and VMs only;
//   the arbitraries generate every allowed form;
// - fields marked for display and as search fields (Req 9.22), one setting that a default
//   Health_Rule names (Req 9.25, 9.27), derived health inputs of every form (Req 4.17 to 4.20), and
//   one disruptive Operation, Fixture_Isolate, on Fixture_Interface.
//
// Its simulation definition reaches the scale target of the hall-model Introduction in one
// Data_Hall (`FIXTURE_SCALE_COUNTS`), and its generator draws every random choice from the seeded
// random source it receives, never from `Math.random`, so the same seed gives the same items
// (Req 1.6). Its fake Provider_Support for `aws` covers only some of its features (Req 9.28).
import {
  type AvailabilityZone,
  COMPUTE_KINDS,
  type ComputeEntity,
  type ExtensionDeclaration,
  type ExtensionModule,
  type FeatureDecl,
  type FeatureId,
  type FieldDecl,
  type FieldValue,
  type HealthCondition,
  type HealthRuleId,
  type HealthStatus,
  type KindName,
  type OperationName,
  type ProviderId,
  type ProviderSupport,
  type RandomSource,
  type RawComponent,
  type RawComputeRelationships,
  type RawEntity,
  type RawExtensionItems,
  type RawFallbackResource,
  type RawHealthSignal,
  type RawLink,
  type SimulationCountDecl,
  type SimulationInput,
  STATUS_SIGNAL,
} from "@rackwalk/contract";

/** The name of the fixture Extension, under which the Backend_Configuration enables it. */
export const FIXTURE_EXTENSION_NAME = "Fixture";

/** Each value of `T` branded as `B`, keeping its literal type, as `COMPUTE_KINDS` does. */
type Branded<T extends Readonly<Record<string, string>>, B> = { readonly [K in keyof T]: T[K] & B };

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

const FIXTURE_KIND_LITERALS = {
  /** The entity kind with height-2 Equipment. */
  appliance: "Fixture_Appliance",
  applianceUnit: "Fixture_Appliance_Unit",
  /** Stands first in a Row. */
  applianceRack: "Fixture_Appliance_Rack",
  /** The fallback kind. */
  resource: "Fixture_Resource",
  resourceUnit: "Fixture_Resource_Unit",
  /** States no position, so it stands last. */
  resourceRack: "Fixture_Resource_Rack",
  /** The group entity kind of the membership Association_Kind; it has no Equipment. */
  segment: "Fixture_Segment",
  /** The rear Component_Kind on Host_Server and Fixture_Appliance_Unit. */
  port: "Fixture_Port",
  /** The front Component_Kind on VM_Server. */
  interface: "Fixture_Interface",
  /** The Link_Kind between Fixture_Ports. */
  cable: "Fixture_Cable",
  /** The membership Association_Kind. */
  segmentMembership: "Fixture_Segment_Membership",
  /** The pair Association_Kind. */
  dependency: "Fixture_Dependency",
} as const;

/** The kind names of the fixture Extension. None repeats a kind of the Compute_Extension (Req 9.3). */
export const FIXTURE_KINDS = FIXTURE_KIND_LITERALS as Branded<
  typeof FIXTURE_KIND_LITERALS,
  KindName
>;

const FIXTURE_FEATURE_LITERALS = {
  /** Fixture_Appliance, Fixture_Port, and Fixture_Cable. */
  appliances: "fixture-appliances",
  /** Fixture_Interface. */
  interfaces: "fixture-interfaces",
  /** Fixture_Segment and Fixture_Segment_Membership. */
  segments: "fixture-segments",
  /** Fixture_Dependency, the feature of the pair Association_Kind. */
  dependencies: "fixture-dependencies",
  /** Fixture_Resource, the fallback kind. */
  resources: "fixture-resources",
  /** The Operation Fixture_Isolate. */
  isolate: "fixture-isolate",
} as const;

/** The Capability_Set features of the fixture Extension. */
export const FIXTURE_FEATURES = FIXTURE_FEATURE_LITERALS as Branded<
  typeof FIXTURE_FEATURE_LITERALS,
  FeatureId
>;

const FIXTURE_OPERATION_LITERALS = {
  /** Isolates one Fixture_Interface; a Disruptive_Operation. */
  isolate: "Fixture_Isolate",
} as const;

/** The Operations of the fixture Extension. */
export const FIXTURE_OPERATIONS = FIXTURE_OPERATION_LITERALS as Branded<
  typeof FIXTURE_OPERATION_LITERALS,
  OperationName
>;

/** The settings of the fixture Extension, by their keys in the Backend_Configuration. */
export const FIXTURE_SETTINGS = {
  /**
   * The error rate of a Fixture_Port, in percent, above which the default Health_Rule
   * `fixture-port-errors` rates the Fixture_Port Degraded.
   */
  errorThresholdPercent: "errorThresholdPercent",
} as const;

const FIXTURE_HEALTH_RULE_LITERALS = {
  statusFault: "fixture-status-fault",
  portDown: "fixture-port-down",
  cableEndDown: "fixture-cable-end-down",
  cableLossCritical: "fixture-cable-loss-critical",
  /** Names the setting `errorThresholdPercent`. */
  portErrors: "fixture-port-errors",
  relatedPortDown: "fixture-related-port-down",
  cableLossDegraded: "fixture-cable-loss-degraded",
  statusWarning: "fixture-status-warning",
  statusOk: "fixture-status-ok",
  portUp: "fixture-port-up",
  cableOk: "fixture-cable-ok",
} as const;

/** The identifiers of the default Health_Rules of the fixture Extension. */
export const FIXTURE_HEALTH_RULES = FIXTURE_HEALTH_RULE_LITERALS as Branded<
  typeof FIXTURE_HEALTH_RULE_LITERALS,
  HealthRuleId
>;

/** The Health_Signals of the fixture kinds, by name. */
export const FIXTURE_SIGNALS = {
  /** A `HealthStatus` of Fixture_Appliance, Fixture_Resource, Fixture_Segment, and Fixture_Interface. */
  status: STATUS_SIGNAL,
  /** `up` or `down`, of Fixture_Port. */
  linkState: "linkState",
  /** The percentage of frames with errors, of Fixture_Port. */
  errorRate: "errorRate",
  /** The signal loss in decibels, of Fixture_Cable. */
  signalLoss: "signalLoss",
} as const;

/** The values of the field `connection` of a Fixture_Interface, which Fixture_Isolate changes. */
export const FIXTURE_INTERFACE_STATES = {
  connected: "connected",
  isolated: "isolated",
  /** The pending value while Fixture_Isolate is Submitted or In_Progress. */
  pending: "pending",
} as const;

/** The provider types of the generated fallback-kind resources. */
export const FIXTURE_RESOURCE_TYPES = [
  "fixture::disk",
  "fixture::database",
  "fixture::load-balancer",
  "fixture::bucket",
] as const;

/**
 * The provider type under which the generator also lists every Fixture_Appliance among the
 * fallback-kind resources, as a provider's list of all resources would. The fallback-kind
 * classifier leaves those out while the appliances are reported as Fixture_Appliance entities
 * (Req 9.29).
 */
export const FIXTURE_APPLIANCE_RESOURCE_TYPE = "fixture::appliance";

// ---------------------------------------------------------------------------------------------
// Fields and Health_Signals
// ---------------------------------------------------------------------------------------------

const APPLIANCE_FIELDS: FieldDecl[] = [
  { name: "model", label: "Model", valueType: "string", forDisplay: true },
  { name: "serial", label: "Serial number", valueType: "string", searchField: true },
  {
    name: "managementAddress",
    label: "Management address",
    valueType: "string",
    forDisplay: true,
    searchField: true,
  },
];

const RESOURCE_FIELDS: FieldDecl[] = [
  {
    name: "resourceType",
    label: "Resource type",
    valueType: "string",
    forDisplay: true,
    searchField: true,
  },
];

const SEGMENT_FIELDS: FieldDecl[] = [
  { name: "segmentNumber", label: "Segment number", valueType: "number", searchField: true },
];

const PORT_FIELDS: FieldDecl[] = [
  { name: "mac", label: "MAC address", valueType: "string", searchField: true },
  { name: "portState", label: "Port state", valueType: "string", forDisplay: true },
];

const INTERFACE_STATE_FIELD = "connection";

const INTERFACE_FIELDS: FieldDecl[] = [
  { name: "address", label: "Address", valueType: "string", forDisplay: true, searchField: true },
  { name: INTERFACE_STATE_FIELD, label: "Connection", valueType: "string", forDisplay: true },
];

const CABLE_FIELDS: FieldDecl[] = [
  { name: "lengthMeters", label: "Length (m)", valueType: "number", forDisplay: true },
];

const STATUS_SIGNAL_DECL = { name: FIXTURE_SIGNALS.status, valueType: "string" } as const;

const FAULT: HealthStatus = "fault";
const WARNING: HealthStatus = "warning";
const OK: HealthStatus = "ok";
const LINK_UP = "up";
const LINK_DOWN = "down";
const PORT_IN_USE = "in-use";
const PORT_UNUSED = "unused";

/** Signal loss in decibels from which a Fixture_Cable is Critical, and above which it is Degraded. */
const CABLE_LOSS_CRITICAL_DB = 20;
const CABLE_LOSS_DEGRADED_DB = 3;

// ---------------------------------------------------------------------------------------------
// Default Health_Rules (Req 4.13, 4.17 to 4.20, 9.27)
// ---------------------------------------------------------------------------------------------

function statusIs(status: HealthStatus): HealthCondition {
  return ({ own }) => own[FIXTURE_SIGNALS.status] === status;
}

function isNumber(value: FieldValue | undefined): value is number {
  return typeof value === "number";
}

/**
 * The condition functions that the default Health_Rules name. `relatedPortDown` reads the related
 * inputs that the health inputs of each kind declare: for a Fixture_Port, the Fixture_Port at the
 * other end of its Fixture_Cable and the other members of its Fixture_Segments; for a Fixture_Cable,
 * its two Fixture_Ports; for a Fixture_Appliance, its Fixture_Ports and the Hall_Items related to
 * them; for a Fixture_Segment, its members.
 */
const CONDITIONS = {
  statusFault: statusIs(FAULT),
  statusWarning: statusIs(WARNING),
  statusOk: statusIs(OK),
  portDown: ({ own }) => own[FIXTURE_SIGNALS.linkState] === LINK_DOWN,
  portUp: ({ own }) => own[FIXTURE_SIGNALS.linkState] === LINK_UP,
  portErrorsAboveThreshold: ({ own, settings }) => {
    const errorRate = own[FIXTURE_SIGNALS.errorRate];
    const threshold = settings[FIXTURE_SETTINGS.errorThresholdPercent];
    return isNumber(errorRate) && threshold !== undefined && errorRate > threshold;
  },
  relatedPortDown: ({ related }) =>
    related.some(
      (item) =>
        item.kind === FIXTURE_KINDS.port && item.signals[FIXTURE_SIGNALS.linkState] === LINK_DOWN,
    ),
  cableLossCritical: ({ own }) => {
    const loss = own[FIXTURE_SIGNALS.signalLoss];
    return isNumber(loss) && loss >= CABLE_LOSS_CRITICAL_DB;
  },
  cableLossDegraded: ({ own }) => {
    const loss = own[FIXTURE_SIGNALS.signalLoss];
    return isNumber(loss) && loss > CABLE_LOSS_DEGRADED_DB;
  },
  cableLossOk: ({ own }) => {
    const loss = own[FIXTURE_SIGNALS.signalLoss];
    return isNumber(loss) && loss <= CABLE_LOSS_DEGRADED_DB;
  },
} satisfies Record<string, HealthCondition>;

type ConditionName = keyof typeof CONDITIONS;

/** The kinds whose Health_Signal `status` the status rules read. */
const STATUS_KINDS = [
  FIXTURE_KINDS.appliance,
  FIXTURE_KINDS.interface,
  FIXTURE_KINDS.segment,
  FIXTURE_KINDS.resource,
];

// ---------------------------------------------------------------------------------------------
// Capability_Set features and the simulation definition (data)
// ---------------------------------------------------------------------------------------------

const CAPABILITY_FEATURES: FeatureDecl[] = [
  {
    id: FIXTURE_FEATURES.appliances,
    kinds: [FIXTURE_KINDS.appliance, FIXTURE_KINDS.port, FIXTURE_KINDS.cable],
    operations: [],
  },
  { id: FIXTURE_FEATURES.interfaces, kinds: [FIXTURE_KINDS.interface], operations: [] },
  {
    id: FIXTURE_FEATURES.segments,
    kinds: [FIXTURE_KINDS.segment, FIXTURE_KINDS.segmentMembership],
    operations: [],
  },
  { id: FIXTURE_FEATURES.dependencies, kinds: [FIXTURE_KINDS.dependency], operations: [] },
  { id: FIXTURE_FEATURES.resources, kinds: [FIXTURE_KINDS.resource], operations: [] },
  { id: FIXTURE_FEATURES.isolate, kinds: [], operations: [FIXTURE_OPERATIONS.isolate] },
];

/**
 * The counts of the simulation definition, by their keys in the Simulated_Adapter settings
 * (Req 1.26, 1.28). Counts per Region apply to each Region, which is one Data_Hall; the other
 * counts apply per Host, Fixture_Appliance, or VM that the Region holds.
 * - `cablesPerRegion` is capped at half the Fixture_Ports of the Region, because each Fixture_Port
 *   takes at most one Fixture_Cable;
 * - `membershipsPerRegion` counts memberships of Fixture_Ports and Fixture_Interfaces in the
 *   Region's Fixture_Segments, spread evenly over the Components, at most one per Component and
 *   Fixture_Segment;
 * - `dependenciesPerAppliance` and `dependenciesPerVm` count the distinct other ends of each
 *   holder's Fixture_Dependency relationships, drawn from the Fixture_Appliances, the generated
 *   Fixture_Resources, the Hosts, and the VMs of the whole Cloud_Connection, never the holder itself.
 */
export const FIXTURE_COUNT_RANGES = {
  appliancesPerRegion: { min: 0, max: 500, default: 2 },
  resourcesPerRegion: { min: 0, max: 20_000, default: 6 },
  segmentsPerRegion: { min: 0, max: 4_000, default: 3 },
  portsPerHost: { min: 0, max: 20, default: 2 },
  portsPerAppliance: { min: 0, max: 20, default: 4 },
  interfacesPerVm: { min: 0, max: 4, default: 1 },
  cablesPerRegion: { min: 0, max: 25_000, default: 4 },
  membershipsPerRegion: { min: 0, max: 500_000, default: 8 },
  dependenciesPerAppliance: { min: 0, max: 8, default: 1 },
  dependenciesPerVm: { min: 0, max: 8, default: 1 },
} as const satisfies Record<string, Omit<SimulationCountDecl, "name">>;

/** The name of a count of the fixture's simulation definition. */
export type FixtureCountName = keyof typeof FIXTURE_COUNT_RANGES;

/**
 * The scale target of the hall-model Introduction for one Data_Hall: the Hosts and VMs of the
 * Compute_Extension and, for the Extensions together, the Extension Equipment items, the Extension
 * entities without Equipment, the Components, the Links, and the group memberships.
 */
export const SCALE_TARGET = {
  hosts: 2_000,
  vms: 20_000,
  extensionEquipment: 20_500,
  entitiesWithoutEquipment: 4_000,
  components: 130_000,
  links: 25_000,
  memberships: 500_000,
} as const;

/**
 * The counts with which one Region of `SCALE_TARGET.hosts` Hosts and `SCALE_TARGET.vms` VMs reaches
 * the scale target: 500 Fixture_Appliances and 20,000 Fixture_Resources (20,500 Equipment items),
 * 4,000 Fixture_Segments, 2,000 × 20 + 500 × 20 Fixture_Ports and 20,000 × 4 Fixture_Interfaces
 * (130,000 Components), 25,000 Fixture_Cables, and 500,000 memberships. The benchmark uses them.
 */
export const FIXTURE_SCALE_COUNTS: Readonly<Record<FixtureCountName, number>> = {
  appliancesPerRegion: 500,
  resourcesPerRegion: 20_000,
  segmentsPerRegion: 4_000,
  portsPerHost: 20,
  portsPerAppliance: 20,
  interfacesPerVm: 4,
  cablesPerRegion: 25_000,
  membershipsPerRegion: 500_000,
  dependenciesPerAppliance: 1,
  dependenciesPerVm: 1,
};

const COUNT_DECLS: SimulationCountDecl[] = Object.entries(FIXTURE_COUNT_RANGES).map(
  ([name, range]) => ({ name, ...range }),
);

/** Values that the default Health_Rules map to Degraded and to Critical (Req 1.8). */
const STATUS_FAULTS = {
  degraded: { [FIXTURE_SIGNALS.status]: WARNING },
  critical: { [FIXTURE_SIGNALS.status]: FAULT },
};

// ---------------------------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------------------------

const ERROR_THRESHOLD_DEFAULT = 1;

/** The fixture's Extension_Declaration. It is data only, so a JSON round trip keeps it unchanged. */
export const fixtureDeclaration: ExtensionDeclaration = {
  name: FIXTURE_EXTENSION_NAME,
  // Tests enable it in the Backend_Configuration, so it also covers an Extension that is
  // disabled unless the Backend_Configuration enables it (Req 9.33).
  enabledByDefault: false,
  entityKinds: [
    {
      name: FIXTURE_KINDS.appliance,
      fields: APPLIANCE_FIELDS,
      healthSignals: [STATUS_SIGNAL_DECL],
      // Req 4.19: its Fixture_Ports and the Hall_Items that Fixture_Cables and Fixture_Dependency
      // relate to them. Fixture_Segment_Membership may be no input (Req 9.37).
      healthInputs: {
        componentKinds: [FIXTURE_KINDS.port],
        linkKinds: [FIXTURE_KINDS.cable],
        associationKinds: [FIXTURE_KINDS.dependency],
      },
    },
    { name: FIXTURE_KINDS.resource, fields: RESOURCE_FIELDS, healthSignals: [STATUS_SIGNAL_DECL] },
    {
      name: FIXTURE_KINDS.segment,
      fields: SEGMENT_FIELDS,
      healthSignals: [STATUS_SIGNAL_DECL],
      // Req 4.20: the members of each Fixture_Segment.
      healthInputs: { members: true },
    },
  ],
  equipmentKinds: [
    {
      name: FIXTURE_KINDS.applianceUnit,
      entityKind: FIXTURE_KINDS.appliance,
      height: 2,
      rackKinds: [FIXTURE_KINDS.applianceRack],
      appearanceId: "fixture-appliance",
      // No rowPlacement: `rows-without-availability-zone`, the default (design choice 10).
    },
    {
      name: FIXTURE_KINDS.resourceUnit,
      entityKind: FIXTURE_KINDS.resource,
      height: 1,
      rackKinds: [FIXTURE_KINDS.resourceRack],
      appearanceId: "fixture-resource",
      rowPlacement: "rows-of-availability-zones",
      noDataOptOut: true,
    },
  ],
  rackKinds: [
    {
      name: FIXTURE_KINDS.applianceRack,
      declaredSlotCount: 40,
      equipmentKinds: [FIXTURE_KINDS.applianceUnit],
      position: "first",
      overviewAppearanceId: "fixture-appliance-rack",
    },
    {
      // No position: last (Req 3.33).
      name: FIXTURE_KINDS.resourceRack,
      declaredSlotCount: 40,
      equipmentKinds: [FIXTURE_KINDS.resourceUnit],
      overviewAppearanceId: "fixture-resource-rack",
    },
  ],
  componentKinds: [
    {
      name: FIXTURE_KINDS.port,
      equipmentKinds: [COMPUTE_KINDS.hostServer, FIXTURE_KINDS.applianceUnit],
      panelFace: "rear",
      countsTowardEquipment: true,
      noDataOptOut: true,
      fields: PORT_FIELDS,
      healthSignals: [
        { name: FIXTURE_SIGNALS.linkState, valueType: "string" },
        { name: FIXTURE_SIGNALS.errorRate, valueType: "number" },
      ],
      // Req 4.18: the Hall_Items that Fixture_Cables and Fixture_Dependency relate to each
      // Fixture_Port. Fixture_Segment_Membership may be no input (Req 9.37).
      healthInputs: {
        linkKinds: [FIXTURE_KINDS.cable],
        associationKinds: [FIXTURE_KINDS.dependency],
      },
      appearanceId: "fixture-port",
    },
    {
      name: FIXTURE_KINDS.interface,
      equipmentKinds: [COMPUTE_KINDS.vmServer],
      panelFace: "front",
      countsTowardEquipment: false,
      fields: INTERFACE_FIELDS,
      healthSignals: [STATUS_SIGNAL_DECL],
      appearanceId: "fixture-interface",
    },
  ],
  linkKinds: [
    {
      name: FIXTURE_KINDS.cable,
      componentKinds: [FIXTURE_KINDS.port],
      route: "overhead-trays",
      fields: CABLE_FIELDS,
      healthSignals: [{ name: FIXTURE_SIGNALS.signalLoss, valueType: "number" }],
      // Req 4.17: the two Fixture_Ports of each Fixture_Cable.
      healthInputs: { connectedComponents: true },
      appearanceId: "fixture-cable",
    },
  ],
  associationKinds: [
    {
      name: FIXTURE_KINDS.segmentMembership,
      membershipGroupEntityKind: FIXTURE_KINDS.segment,
      memberKinds: [FIXTURE_KINDS.port, FIXTURE_KINDS.interface, FIXTURE_KINDS.cable],
    },
    {
      name: FIXTURE_KINDS.dependency,
      // VM_Server holds it too: every entity carries `pairAssociations` (design choice 14). A
      // Fixture_Interface may hold it to a Fixture_Port (file header).
      holderKinds: [FIXTURE_KINDS.applianceUnit, COMPUTE_KINDS.vmServer, FIXTURE_KINDS.interface],
      otherEndKinds: [
        FIXTURE_KINDS.applianceUnit,
        FIXTURE_KINDS.resourceUnit,
        COMPUTE_KINDS.hostServer,
        COMPUTE_KINDS.vmServer,
        FIXTURE_KINDS.port,
      ],
      feature: FIXTURE_FEATURES.dependencies,
    },
  ],
  // Evaluated in this order, after the configured Health_Rules; each kind takes the first rule of
  // its kind whose condition holds (Req 4.12).
  healthRules: [
    {
      id: FIXTURE_HEALTH_RULES.statusFault,
      kinds: STATUS_KINDS,
      condition: "statusFault" satisfies ConditionName,
      result: "Critical",
    },
    {
      id: FIXTURE_HEALTH_RULES.portDown,
      kinds: [FIXTURE_KINDS.port],
      condition: "portDown" satisfies ConditionName,
      result: "Critical",
    },
    {
      id: FIXTURE_HEALTH_RULES.cableEndDown,
      kinds: [FIXTURE_KINDS.cable],
      condition: "relatedPortDown" satisfies ConditionName,
      result: "Critical",
    },
    {
      id: FIXTURE_HEALTH_RULES.cableLossCritical,
      kinds: [FIXTURE_KINDS.cable],
      condition: "cableLossCritical" satisfies ConditionName,
      result: "Critical",
    },
    {
      id: FIXTURE_HEALTH_RULES.portErrors,
      kinds: [FIXTURE_KINDS.port],
      condition: "portErrorsAboveThreshold" satisfies ConditionName,
      result: "Degraded",
      settings: [FIXTURE_SETTINGS.errorThresholdPercent],
    },
    {
      id: FIXTURE_HEALTH_RULES.relatedPortDown,
      kinds: [FIXTURE_KINDS.port, FIXTURE_KINDS.appliance, FIXTURE_KINDS.segment],
      condition: "relatedPortDown" satisfies ConditionName,
      result: "Degraded",
    },
    {
      id: FIXTURE_HEALTH_RULES.cableLossDegraded,
      kinds: [FIXTURE_KINDS.cable],
      condition: "cableLossDegraded" satisfies ConditionName,
      result: "Degraded",
    },
    {
      id: FIXTURE_HEALTH_RULES.statusWarning,
      kinds: STATUS_KINDS,
      condition: "statusWarning" satisfies ConditionName,
      result: "Degraded",
    },
    {
      id: FIXTURE_HEALTH_RULES.statusOk,
      kinds: STATUS_KINDS,
      condition: "statusOk" satisfies ConditionName,
      result: "Healthy",
    },
    {
      id: FIXTURE_HEALTH_RULES.portUp,
      kinds: [FIXTURE_KINDS.port],
      condition: "portUp" satisfies ConditionName,
      result: "Healthy",
    },
    {
      id: FIXTURE_HEALTH_RULES.cableOk,
      kinds: [FIXTURE_KINDS.cable],
      condition: "cableLossOk" satisfies ConditionName,
      result: "Healthy",
    },
  ],
  settings: [
    {
      name: FIXTURE_SETTINGS.errorThresholdPercent,
      min: 0,
      max: 100,
      default: ERROR_THRESHOLD_DEFAULT,
    },
  ],
  operations: [
    {
      name: FIXTURE_OPERATIONS.isolate,
      targetKind: FIXTURE_KINDS.interface,
      validity: {
        stateField: INTERFACE_STATE_FIELD,
        validFrom: [FIXTURE_INTERFACE_STATES.connected],
        expectedResult: FIXTURE_INTERFACE_STATES.isolated,
        entityState: { field: "powerState", validFrom: ["Running", "Stopped", "Suspended"] },
      },
      pendingValue: FIXTURE_INTERFACE_STATES.pending,
      feature: FIXTURE_FEATURES.isolate,
      disruptive: true,
      requiresTypedName: false,
      impactStatement: "Interface {target.address} passes no new traffic on {groupEntities}.",
    },
  ],
  capabilityFeatures: CAPABILITY_FEATURES,
  topologyEntries: [
    {
      kind: FIXTURE_KINDS.appliance,
      fields: [
        { name: "model" },
        { name: "serial", required: true },
        { name: "managementAddress" },
      ],
    },
    { kind: FIXTURE_KINDS.segment, fields: [{ name: "segmentNumber", required: true }] },
    // `portState` is cloud-adapter-only.
    { kind: FIXTURE_KINDS.port, fields: [{ name: "mac", required: true }] },
    { kind: FIXTURE_KINDS.cable, fields: [{ name: "lengthMeters" }] },
    { kind: FIXTURE_KINDS.segmentMembership, fields: [] },
  ],
  fallbackKind: FIXTURE_KINDS.resource,
  simulation: {
    counts: COUNT_DECLS,
    faults: [
      { kind: FIXTURE_KINDS.appliance, ...STATUS_FAULTS },
      { kind: FIXTURE_KINDS.resource, ...STATUS_FAULTS },
      { kind: FIXTURE_KINDS.segment, ...STATUS_FAULTS },
      { kind: FIXTURE_KINDS.interface, ...STATUS_FAULTS },
      {
        kind: FIXTURE_KINDS.port,
        // Above every threshold below the maximum of `errorThresholdPercent`.
        degraded: { [FIXTURE_SIGNALS.errorRate]: 100 },
        critical: { [FIXTURE_SIGNALS.linkState]: LINK_DOWN },
      },
      {
        kind: FIXTURE_KINDS.cable,
        degraded: { [FIXTURE_SIGNALS.signalLoss]: 10 },
        critical: { [FIXTURE_SIGNALS.signalLoss]: 30 },
      },
    ],
  },
  viewLayer: "Fixture",
};

// ---------------------------------------------------------------------------------------------
// The simulation generator (code)
// ---------------------------------------------------------------------------------------------

const NO_ZONE = "none";
const APPLIANCE_MODELS = ["FX-100", "FX-200", "FX-400"] as const;

/** One Region of the generation, with its own random source. */
interface RegionContext {
  readonly name: string;
  /** The Region's position in the `compute` Regions, which keeps generated addresses unique. */
  readonly index: number;
  readonly zones: readonly AvailabilityZone[];
  readonly random: RandomSource;
}

/** An entity that holds Fixture_Ports, with how many it holds. */
interface PortOwner {
  readonly providerId: ProviderId;
  readonly portCount: number;
}

function signal(name: string, value: FieldValue): RawHealthSignal {
  return { name, value };
}

/** The element at `index`; the callers only pass indexes inside the list. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new RangeError(`index ${index} is outside a list of ${items.length}`);
  }
  return item;
}

/** An element of a non-empty list, drawn uniformly. */
function pick<T>(random: RandomSource, items: readonly T[]): T {
  return at(items, random.integer(0, items.length - 1));
}

/**
 * The Availability_Zone of a generated entity with Equipment: one in four belongs to no single
 * Availability_Zone (Req 9.12), and so does every one of a Region without Availability_Zones.
 */
function zoneFor(random: RandomSource, zones: readonly AvailabilityZone[]): string {
  if (zones.length === 0 || random.integer(0, 3) === 0) {
    return NO_ZONE;
  }
  return pick(random, zones).name;
}

function hex(value: number, width = 1): string {
  return value.toString(16).padStart(width, "0");
}

/** A MAC address unique within the Cloud_Connection for fewer than 256 Regions. */
function macAddress(regionIndex: number, portIndex: number): string {
  const octets = [
    0x02,
    regionIndex & 0xff,
    (portIndex >>> 24) & 0xff,
    (portIndex >>> 16) & 0xff,
    (portIndex >>> 8) & 0xff,
    portIndex & 0xff,
  ];
  return octets.map((octet) => hex(octet, 2)).join(":");
}

/**
 * Appends `items` to `target` one at a time: `push(...items)` passes each item as an argument and
 * overflows the call stack at the scale target's 130,000 Components.
 */
function append<T>(target: T[], items: readonly T[]): void {
  for (const item of items) {
    target.push(item);
  }
}

function groupByRegion<T extends { readonly region: string }>(
  items: readonly T[],
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.region);
    if (group === undefined) {
      groups.set(item.region, [item]);
    } else {
      group.push(item);
    }
  }
  return groups;
}

/** Shuffles the first `count` positions of `items` in place with a partial Fisher-Yates shuffle. */
function shufflePrefix<T>(random: RandomSource, items: T[], count: number): void {
  for (let index = 0; index < count; index += 1) {
    const other = random.integer(index, items.length - 1);
    const item = at(items, index);
    items[index] = at(items, other);
    items[other] = item;
  }
}

/**
 * `wanted` distinct indexes below `size` other than `excluded`, fewer where fewer exist. It
 * shuffles the candidates where they are few, and otherwise draws and redraws repeats.
 */
function pickDistinct(
  random: RandomSource,
  size: number,
  wanted: number,
  excluded: number,
): number[] {
  const available = excluded >= 0 && excluded < size ? size - 1 : size;
  const count = Math.min(wanted, available);
  if (count <= 0) {
    return [];
  }
  if (available <= 4 * count) {
    const candidates = Array.from({ length: size }, (_, index) => index).filter(
      (index) => index !== excluded,
    );
    shufflePrefix(random, candidates, count);
    return candidates.slice(0, count);
  }
  const chosen = new Set<number>();
  while (chosen.size < count) {
    const index = random.integer(0, size - 1);
    if (index !== excluded) {
      chosen.add(index);
    }
  }
  return [...chosen];
}

/** The `pairAssociations` of a holder of Fixture_Dependency relationships to `otherEnds`. */
function dependencies(otherEnds: readonly ProviderId[]): Record<KindName, ProviderId[]> {
  const relationships: Record<KindName, ProviderId[]> = {};
  relationships[FIXTURE_KINDS.dependency] = [...otherEnds];
  return relationships;
}

function generateAppliances(region: RegionContext, count: number): RawEntity[] {
  const random = region.random.fork("appliances");
  return Array.from({ length: count }, (_, index) => ({
    providerId: `fixture:appliance:${region.name}:${index}`,
    kind: FIXTURE_KINDS.appliance,
    name: `appliance-${region.name}-${index}`,
    region: region.name,
    availabilityZone: zoneFor(random, region.zones),
    healthSignals: [signal(FIXTURE_SIGNALS.status, OK)],
    fields: {
      model: pick(random, APPLIANCE_MODELS),
      serial: `FX-${region.index}-${index}`,
      managementAddress: `fd01:${hex(region.index)}::${hex(index)}`,
    },
  }));
}

/**
 * The Region's fallback-kind resources: `count` resources of the types in
 * `FIXTURE_RESOURCE_TYPES`, one in five without a Health_Signal (Req 4.22), followed by one
 * resource for each Fixture_Appliance under `FIXTURE_APPLIANCE_RESOURCE_TYPE`.
 */
function generateResources(
  region: RegionContext,
  count: number,
  appliances: readonly RawEntity[],
): RawFallbackResource[] {
  const random = region.random.fork("resources");
  const resources = Array.from({ length: count }, (_, index): RawFallbackResource => {
    const providerType = pick(random, FIXTURE_RESOURCE_TYPES);
    return {
      providerId: `fixture:resource:${region.name}:${index}`,
      providerType,
      name: `${providerType.slice("fixture::".length)}-${region.name}-${index}`,
      region: region.name,
      availabilityZone: zoneFor(random, region.zones),
      healthSignals: random.integer(0, 4) === 0 ? [] : [signal(FIXTURE_SIGNALS.status, OK)],
      fields: { resourceType: providerType },
    };
  });
  const listedAppliances = appliances.map(
    (appliance): RawFallbackResource => ({
      providerId: appliance.providerId,
      providerType: FIXTURE_APPLIANCE_RESOURCE_TYPE,
      name: appliance.name,
      region: appliance.region,
      availabilityZone: appliance.availabilityZone ?? NO_ZONE,
      healthSignals: [],
      fields: { resourceType: FIXTURE_APPLIANCE_RESOURCE_TYPE },
    }),
  );
  return [...resources, ...listedAppliances];
}

function generateSegments(region: RegionContext, count: number): RawEntity[] {
  return Array.from({ length: count }, (_, index) => ({
    providerId: `fixture:segment:${region.name}:${index}`,
    kind: FIXTURE_KINDS.segment,
    name: `segment-${region.name}-${index}`,
    region: region.name,
    healthSignals: [signal(FIXTURE_SIGNALS.status, OK)],
    fields: { segmentNumber: 100 + index },
  }));
}

/**
 * The group entities of each of `memberCount` members: `count` memberships, capped at one per
 * member and segment, spread evenly over the members, each member's run of segments starting at a
 * random segment.
 */
function membershipsOf(
  random: RandomSource,
  memberCount: number,
  segments: readonly RawEntity[],
  count: number,
): ProviderId[][] {
  const total = Math.min(count, memberCount * segments.length);
  if (total === 0) {
    return Array.from({ length: memberCount }, () => []);
  }
  const perMember = Math.floor(total / memberCount);
  const extra = total % memberCount;
  return Array.from({ length: memberCount }, (_, member) => {
    const memberships = perMember + (member < extra ? 1 : 0);
    if (memberships === 0) {
      return [];
    }
    const first = random.integer(0, segments.length - 1);
    return Array.from(
      { length: memberships },
      (_, round) => at(segments, (first + round) % segments.length).providerId,
    );
  });
}

/** `groupEntities` where the item has memberships; absent otherwise. */
function withGroups(groups: readonly ProviderId[] | undefined): { groupEntities?: ProviderId[] } {
  return groups === undefined || groups.length === 0 ? {} : { groupEntities: [...groups] };
}

/** What one Region's Components and Links are generated from. */
interface ComponentPlan {
  readonly portOwners: readonly PortOwner[];
  readonly vms: readonly ComputeEntity[];
  readonly interfacesPerVm: number;
  readonly cableCount: number;
  readonly segments: readonly RawEntity[];
  readonly membershipCount: number;
}

/**
 * The Components and Links of one Region. Fixture_Cables pair Fixture_Ports drawn at random. A
 * cabled Fixture_Port is in use and reports `linkState` up and `errorRate` 0; every other one is
 * unused and reports no Health_Signal, so it shows Unknown and does not count toward its Equipment
 * (Req 4.21).
 */
function generateComponentsAndLinks(
  region: RegionContext,
  plan: ComponentPlan,
): { components: RawComponent[]; links: RawLink[] } {
  const { portOwners, vms, interfacesPerVm, cableCount, segments, membershipCount } = plan;
  const portSlots = portOwners.flatMap((owner) =>
    Array.from({ length: owner.portCount }, (_, slot) => ({ owner: owner.providerId, slot })),
  );
  const interfaceSlots = vms.flatMap((vm) =>
    Array.from({ length: interfacesPerVm }, (_, slot) => ({ owner: vm.providerId, slot })),
  );

  const cableRandom = region.random.fork("cables");
  const cables = Math.min(cableCount, Math.floor(portSlots.length / 2));
  const portOrder = Array.from({ length: portSlots.length }, (_, index) => index);
  shufflePrefix(cableRandom, portOrder, 2 * cables);
  const cabled = new Set(portOrder.slice(0, 2 * cables));

  // Members are the Fixture_Ports, then the Fixture_Interfaces, in generation order.
  const groups = membershipsOf(
    region.random.fork("memberships"),
    portSlots.length + interfaceSlots.length,
    segments,
    membershipCount,
  );

  const ports = portSlots.map(
    ({ owner, slot }, index): RawComponent => ({
      providerId: `fixture:port:${owner}:${slot}`,
      kind: FIXTURE_KINDS.port,
      name: `port${slot}`,
      entityProviderId: owner,
      healthSignals: cabled.has(index)
        ? [signal(FIXTURE_SIGNALS.linkState, LINK_UP), signal(FIXTURE_SIGNALS.errorRate, 0)]
        : [],
      fields: {
        mac: macAddress(region.index, index),
        portState: cabled.has(index) ? PORT_IN_USE : PORT_UNUSED,
      },
      ...withGroups(groups[index]),
    }),
  );
  const interfaces = interfaceSlots.map(
    ({ owner, slot }, index): RawComponent => ({
      providerId: `fixture:interface:${owner}:${slot}`,
      kind: FIXTURE_KINDS.interface,
      name: `eth${slot}`,
      entityProviderId: owner,
      healthSignals: [signal(FIXTURE_SIGNALS.status, OK)],
      fields: {
        address: `fd00:${hex(region.index)}::${hex(index)}`,
        [INTERFACE_STATE_FIELD]: FIXTURE_INTERFACE_STATES.connected,
      },
      ...withGroups(groups[ports.length + index]),
    }),
  );

  const links = Array.from(
    { length: cables },
    (_, index): RawLink => ({
      providerId: `fixture:cable:${region.name}:${index}`,
      kind: FIXTURE_KINDS.cable,
      endpoints: [
        at(ports, at(portOrder, 2 * index)).providerId,
        at(ports, at(portOrder, 2 * index + 1)).providerId,
      ],
      healthSignals: [signal(FIXTURE_SIGNALS.signalLoss, cableRandom.integer(0, 20) / 10)],
      fields: { lengthMeters: cableRandom.integer(1, 30) },
    }),
  );

  return { components: [...ports, ...interfaces], links };
}

/**
 * Generates the fixture's items for the `compute` items it receives (Req 1.26), with one random
 * source per Region and purpose, forked from `input.random`, so the same seed gives the same items
 * (Req 1.6). Fixture_Dependency relationships of Fixture_Appliances are on their `pairAssociations`;
 * those of VMs, whose VM_Servers hold them, are in `computeRelationships` (design choice 14).
 */
function generate(input: SimulationInput): RawExtensionItems {
  const count = (name: FixtureCountName): number =>
    input.counts[name] ?? FIXTURE_COUNT_RANGES[name].default;
  const zonesByRegion = groupByRegion(input.compute.availabilityZones);
  const computeByRegion = groupByRegion(input.compute.entities);

  const appliances: RawEntity[] = [];
  const segments: RawEntity[] = [];
  const components: RawComponent[] = [];
  const links: RawLink[] = [];
  const fallbackResources: RawFallbackResource[] = [];
  const resourceIds: ProviderId[] = [];

  for (const [index, computeRegion] of input.compute.regions.entries()) {
    const region: RegionContext = {
      name: computeRegion.name,
      index,
      zones: zonesByRegion.get(computeRegion.name) ?? [],
      random: input.random.fork(`region:${computeRegion.name}`),
    };
    const computeEntities = computeByRegion.get(region.name) ?? [];
    const hosts = computeEntities.filter((entity) => entity.kind === COMPUTE_KINDS.host);
    const vms = computeEntities.filter((entity) => entity.kind === COMPUTE_KINDS.vm);

    const regionAppliances = generateAppliances(region, count("appliancesPerRegion"));
    const regionSegments = generateSegments(region, count("segmentsPerRegion"));
    const resources = generateResources(region, count("resourcesPerRegion"), regionAppliances);
    const regionItems = generateComponentsAndLinks(region, {
      portOwners: [
        ...hosts.map((host) => ({ providerId: host.providerId, portCount: count("portsPerHost") })),
        ...regionAppliances.map((appliance) => ({
          providerId: appliance.providerId,
          portCount: count("portsPerAppliance"),
        })),
      ],
      vms,
      interfacesPerVm: count("interfacesPerVm"),
      cableCount: count("cablesPerRegion"),
      segments: regionSegments,
      membershipCount: count("membershipsPerRegion"),
    });

    append(appliances, regionAppliances);
    append(segments, regionSegments);
    append(fallbackResources, resources);
    append(
      resourceIds,
      resources
        .filter((resource) => resource.providerType !== FIXTURE_APPLIANCE_RESOURCE_TYPE)
        .map((resource) => resource.providerId),
    );
    append(components, regionItems.components);
    append(links, regionItems.links);
  }

  // The other ends of Fixture_Dependency: the appliances, then the resources, then the Hosts and
  // VMs, so the index of an appliance or a VM in this list is known.
  const otherEnds = [
    ...appliances.map((appliance) => appliance.providerId),
    ...resourceIds,
    ...input.compute.entities.map((entity) => entity.providerId),
  ];
  const computeOffset = appliances.length + resourceIds.length;
  const otherEndsAt = (positions: readonly number[]) =>
    dependencies(positions.map((position) => at(otherEnds, position)));

  const applianceRandom = input.random.fork("dependencies:appliances");
  const appliancesWithDependencies = appliances.map((appliance, index): RawEntity => {
    const picked = pickDistinct(
      applianceRandom,
      otherEnds.length,
      count("dependenciesPerAppliance"),
      index,
    );
    return picked.length === 0
      ? appliance
      : { ...appliance, pairAssociations: otherEndsAt(picked) };
  });

  const vmRandom = input.random.fork("dependencies:vms");
  const computeRelationships: RawComputeRelationships[] = [];
  for (const [index, entity] of input.compute.entities.entries()) {
    if (entity.kind !== COMPUTE_KINDS.vm) {
      continue;
    }
    const picked = pickDistinct(
      vmRandom,
      otherEnds.length,
      count("dependenciesPerVm"),
      computeOffset + index,
    );
    if (picked.length > 0) {
      computeRelationships.push({
        providerId: entity.providerId,
        pairAssociations: otherEndsAt(picked),
      });
    }
  }

  return {
    entities: [...appliancesWithDependencies, ...segments],
    components,
    links,
    fallbackResources,
    computeRelationships,
  };
}

// ---------------------------------------------------------------------------------------------
// The fake Provider_Support and the module
// ---------------------------------------------------------------------------------------------

/**
 * A fake Provider_Support for `aws` that talks to no provider. Its readers report no items, its
 * Operation request is accepted, and its permission check permits. It covers the features in
 * `FIXTURE_AWS_COVERED_FEATURES` only: it reads Fixture_Segment but not
 * Fixture_Segment_Membership, so it covers `fixture-segments` in part and does not cover it
 * (Req 9.28), and it reads neither Fixture_Interface nor Fixture_Dependency.
 */
const fixtureAwsSupport: ProviderSupport = {
  readers: [
    {
      kinds: [FIXTURE_KINDS.appliance, FIXTURE_KINDS.port, FIXTURE_KINDS.cable],
      read: () => Promise.resolve({ entities: [], components: [], links: [] }),
    },
    { kinds: [FIXTURE_KINDS.resource], read: () => Promise.resolve({ fallbackResources: [] }) },
    { kinds: [FIXTURE_KINDS.segment], read: () => Promise.resolve({ entities: [] }) },
  ],
  operations: [
    {
      operation: FIXTURE_OPERATIONS.isolate,
      run: () => Promise.resolve({ requestId: "fixture-request" }),
      checkPermission: () => Promise.resolve("Permitted"),
    },
  ],
};

/** The features that the fake `aws` Provider_Support covers in full. */
export const FIXTURE_AWS_COVERED_FEATURES: readonly FeatureId[] = [
  FIXTURE_FEATURES.appliances,
  FIXTURE_FEATURES.resources,
  FIXTURE_FEATURES.isolate,
];

/** The features that the fake `aws` Provider_Support covers in part or not at all. */
export const FIXTURE_AWS_UNCOVERED_FEATURES: readonly FeatureId[] = [
  FIXTURE_FEATURES.interfaces,
  FIXTURE_FEATURES.segments,
  FIXTURE_FEATURES.dependencies,
];

/** The fixture Extension module. Tests and the benchmark only; never in `src/extensions/modules.ts`. */
export const fixtureExtension: ExtensionModule = {
  declaration: fixtureDeclaration,
  conditions: CONDITIONS,
  simulation: {
    generate,
    operationChanges: [
      {
        operation: FIXTURE_OPERATIONS.isolate,
        apply: () => ({ fields: { [INTERFACE_STATE_FIELD]: FIXTURE_INTERFACE_STATES.isolated } }),
      },
    ],
  },
  providerSupports: { aws: fixtureAwsSupport },
};
