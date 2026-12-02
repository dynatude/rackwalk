// The Extension_Declaration of the Network_Extension (design.md, "The Extension_Declaration",
// "The Operations", and "The simulation definition").
//
// The declaration is data with no functions, so the Extension_Registry validates it and tests can
// generate variations of it. It declares the entity kinds Switch and Network, the Equipment_Kind
// Switch_Equipment, the Rack_Kind Network_Rack, the Component_Kinds Network_Port and
// Virtual_Interface, the Link_Kind Network_Cable, the Association_Kind Network_Membership, the
// Port_Error_Threshold setting, the Operations Connect_Interface and Disconnect_Interface, the three
// Capability_Set features and the activity feature `interface-activity`, the Topology_Definition
// entries, the Network_Layer, and the simulation definition. It declares no fallback kind, so the Generic_Extension keeps the one fallback kind
// (design choice 6). The conditions that `healthRules` names are in `health.ts`.
//
// Field keys follow design choice 2 and state values design choice 3, through the contract's
// `NETWORK_STATE`, so no value is spelled twice.
import {
  ACTIVITY_FEATURES,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ExtensionDeclaration,
  type FeatureDecl,
  type FeatureId,
  type FieldDecl,
  type HealthRuleId,
  type HealthState,
  type KindName,
  NETWORK_STATE,
  type OperationDecl,
  type OperationName,
  type PowerState,
  type SimulationCountDecl,
  type SimulationFaultDecl,
  type TopologyEntryDecl,
  type VmFields,
} from "@rackwalk/contract";
import type { NetworkConditionName } from "./health.js";

/** The name of the Network_Extension, under which the Backend_Configuration enables or disables it (Req 1.1). */
export const NETWORK_EXTENSION_NAME = "Network";

/** The name of the Network_Layer, the View_Layer of the Network_Extension (Req 1.7; design choice 6). */
export const NETWORK_VIEW_LAYER = "Network";

// ---------------------------------------------------------------------------------------------
// Names: features, kinds, Operations, fields, Health_Signals, settings, and counts
// ---------------------------------------------------------------------------------------------

const NETWORK_FEATURE_LITERALS = {
  /** Network_Ports, Virtual_Interfaces, Networks, and Network_Membership (Req 1.4). */
  interfaces: "network-interfaces",
  /** Switches, Network_Ports, and Network_Cables (Req 1.5). */
  cabling: "network-cabling",
  /** Connect_Interface and Disconnect_Interface (Req 1.6). */
  operations: "interface-operations",
  /** Virtual_Switches, their ports and uplinks, Virtual_Links, and Network_Representation (Req 1.8). */
  virtualSwitches: "virtual-switches",
} as const;

/** Each Capability_Set feature of the Network_Extension as a FeatureId that keeps its literal value. */
type NetworkFeatures = {
  readonly [K in keyof typeof NETWORK_FEATURE_LITERALS]: (typeof NETWORK_FEATURE_LITERALS)[K] &
    FeatureId;
};

/** The three Capability_Set features of the Network_Extension (Req 1.3). */
export const NETWORK_FEATURES = NETWORK_FEATURE_LITERALS as NetworkFeatures;

const NETWORK_KIND_LITERALS = {
  switch: "Switch",
  switchEquipment: "Switch_Equipment",
  networkRack: "Network_Rack",
  network: "Network",
  networkPort: "Network_Port",
  virtualInterface: "Virtual_Interface",
  networkCable: "Network_Cable",
  networkMembership: "Network_Membership",
  virtualLink: "Virtual_Link",
  networkRepresentation: "Network_Representation",
} as const;

/** Each kind of the Network_Extension as a KindName that keeps its literal value. */
type NetworkKinds = {
  readonly [K in keyof typeof NETWORK_KIND_LITERALS]: (typeof NETWORK_KIND_LITERALS)[K] & KindName;
};

/**
 * The kinds of the Network_Extension: the entity kinds Switch and Network, the Equipment_Kind
 * Switch_Equipment, the Rack_Kind Network_Rack, the Component_Kinds Network_Port and
 * Virtual_Interface, the Link_Kind Network_Cable, and the Association_Kind Network_Membership.
 */
export const NETWORK_KINDS = NETWORK_KIND_LITERALS as NetworkKinds;

const NETWORK_OPERATION_LITERALS = {
  connect: "Connect_Interface",
  disconnect: "Disconnect_Interface",
} as const;

/** Each Operation of the Network_Extension as an OperationName that keeps its literal value. */
type NetworkOperations = {
  readonly [K in keyof typeof NETWORK_OPERATION_LITERALS]: (typeof NETWORK_OPERATION_LITERALS)[K] &
    OperationName;
};

/** The two Operations of the Network_Extension (Req 8.1, 8.5). */
export const NETWORK_OPERATIONS = NETWORK_OPERATION_LITERALS as NetworkOperations;

/**
 * The keys of the declared fields (design choice 2). `mac` and `speedMbps` are shared by the kinds
 * that declare them: `mac` by Network_Port and Virtual_Interface, `speedMbps` by Network_Port and
 * Network_Cable.
 */
export const NETWORK_FIELDS = {
  /** Switch. */
  model: "model",
  managementAddress: "managementAddress",
  /** Switch: the kind of Network that a Virtual_Switch represents, `subnet` or `virtual network` (Req 2.9). */
  represents: "represents",
  /** Network. */
  networkKind: "networkKind",
  vlanId: "vlanId",
  /** Network_Port and Virtual_Interface. */
  mac: "mac",
  /** Network_Port and Network_Cable. */
  speedMbps: "speedMbps",
  /** Network_Port. */
  linkState: "linkState",
  administrativeState: "administrativeState",
  /** Virtual_Interface. */
  ipAddresses: "ipAddresses",
  connectionState: "connectionState",
  disconnectMethod: "disconnectMethod",
  /** Network_Port and Virtual_Interface: the Activity_Values under `interface-activity` (hall-polish Req 26.4). */
  trafficInBitsPerSecond: "trafficInBitsPerSecond",
  trafficOutBitsPerSecond: "trafficOutBitsPerSecond",
} as const;

/**
 * The names of the declared Health_Signals (design choice 2). `linkState`, `administrativeState`,
 * and `connectionState` are also declared fields, reported with the same value in both places;
 * `speed` is the Network_Port Health_Signal that the cable rules read, beside the display field
 * `speedMbps`. `faultStatus`, `errorRate`, and `speed` are Health_Signals only.
 */
export const NETWORK_SIGNALS = {
  /** Switch, Network, and Virtual_Interface. */
  faultStatus: "faultStatus",
  /** Network_Port. */
  linkState: "linkState",
  administrativeState: "administrativeState",
  speed: "speed",
  errorRate: "errorRate",
  /** Virtual_Interface. */
  connectionState: "connectionState",
} as const;

/** The settings of the Network_Extension (Req 6.8). */
export const NETWORK_SETTINGS = {
  portErrorThreshold: "portErrorThreshold",
} as const;

/** The range and default of the Port_Error_Threshold, in percent of frames with errors (Req 6.8). */
export const PORT_ERROR_THRESHOLD = { min: 0, max: 100, default: 0.1 } as const;

/** The names of the simulation counts (Req 11.1; design.md, "The simulation definition"). */
export const NETWORK_COUNTS = {
  leafSwitchesPerZone: "leafSwitchesPerZone",
  spineSwitchesPerDataHall: "spineSwitchesPerDataHall",
  networkPortsPerHost: "networkPortsPerHost",
  virtualInterfacesPerVm: "virtualInterfacesPerVm",
  networksPerZone: "networksPerZone",
  percentBlock: "percentBlock",
  percentDetach: "percentDetach",
  /** Since 2026-12-02 (Req 11.1, 11.25, 11.26; decisions item 61). */
  virtualNetworksPerDataHall: "virtualNetworksPerDataHall",
  subnetsPerZone: "subnetsPerZone",
} as const;

/**
 * The speed, in megabits per second, that the simulated cable fault sets on one Network_Port
 * (Req 11.17). The generator gives every Network_Cable a speed above it, so the faulted port
 * reports a lower speed than the port at the other end of its cable.
 */
export const FAULT_SPEED_MBPS = 100;

// ---------------------------------------------------------------------------------------------
// Fields and Health_Signals (Req 2.5 to 2.8, 4.2, 4.3, 4.5 to 4.7, 10.8 to 10.11)
// ---------------------------------------------------------------------------------------------

// Display marks: Link_State and speed of a Network_Port (Req 10.8), Connection_State and IP
// addresses of a Virtual_Interface (Req 10.9). Search marks: the MAC addresses, the IP addresses,
// the management address, and the VLAN identifier (Req 10.10). The address fields carry their text
// form (Req 10.11). The fields of Switches and Networks carry no display mark (decisions item 30).

const SWITCH_FIELDS: FieldDecl[] = [
  { name: NETWORK_FIELDS.model, label: "Model", valueType: "string" },
  {
    name: NETWORK_FIELDS.managementAddress,
    label: "Management address",
    valueType: "string",
    searchField: true,
    textForm: "ip-address",
  },
  // Marked for display and not for search (Req 10.16; decisions item 58). The Switch topology
  // entry does not list it, so the Topology_Parser rejects an entry that gives it (Req 9.8).
  { name: NETWORK_FIELDS.represents, label: "Represents", valueType: "string", forDisplay: true },
];

const NETWORK_ENTITY_FIELDS: FieldDecl[] = [
  { name: NETWORK_FIELDS.networkKind, label: "Kind", valueType: "string" },
  { name: NETWORK_FIELDS.vlanId, label: "VLAN identifier", valueType: "number", searchField: true },
];

const MAC_FIELD: FieldDecl = {
  name: NETWORK_FIELDS.mac,
  label: "MAC address",
  valueType: "string",
  searchField: true,
  textForm: "mac-address",
};

/**
 * The Activity_Values of a Network_Port or Virtual_Interface, reported under `interface-activity`
 * and declared last for both kinds (hall-polish Req 26.4). They carry no display or search mark,
 * no Topology_Definition entry gives them, and no default Health_Rule reads them (Req 26.16).
 */
const TRAFFIC_FIELDS: FieldDecl[] = [
  {
    name: NETWORK_FIELDS.trafficInBitsPerSecond,
    label: "Traffic in (bit/s)",
    valueType: "number",
    feature: ACTIVITY_FEATURES.interfaceActivity,
  },
  {
    name: NETWORK_FIELDS.trafficOutBitsPerSecond,
    label: "Traffic out (bit/s)",
    valueType: "number",
    feature: ACTIVITY_FEATURES.interfaceActivity,
  },
];

const NETWORK_PORT_FIELDS: FieldDecl[] = [
  MAC_FIELD,
  {
    name: NETWORK_FIELDS.speedMbps,
    label: "Speed (Mbit/s)",
    valueType: "number",
    forDisplay: true,
  },
  { name: NETWORK_FIELDS.linkState, label: "Link state", valueType: "string", forDisplay: true },
  { name: NETWORK_FIELDS.administrativeState, label: "Administrative state", valueType: "string" },
  ...TRAFFIC_FIELDS,
];

const VIRTUAL_INTERFACE_FIELDS: FieldDecl[] = [
  MAC_FIELD,
  {
    name: NETWORK_FIELDS.ipAddresses,
    label: "IP addresses",
    valueType: "string-list",
    forDisplay: true,
    searchField: true,
    textForm: "ip-address",
  },
  {
    name: NETWORK_FIELDS.connectionState,
    label: "Connection state",
    valueType: "string",
    forDisplay: true,
  },
  { name: NETWORK_FIELDS.disconnectMethod, label: "Disconnect method", valueType: "string" },
  ...TRAFFIC_FIELDS,
];

const NETWORK_CABLE_FIELDS: FieldDecl[] = [
  { name: NETWORK_FIELDS.speedMbps, label: "Speed (Mbit/s)", valueType: "number" },
];

const FAULT_STATUS_SIGNAL = { name: NETWORK_SIGNALS.faultStatus, valueType: "string" } as const;

// ---------------------------------------------------------------------------------------------
// Default Health_Rules (Req 6.2 to 6.16, 7.2 to 7.15; design.md, "The Health_Rule conditions")
// ---------------------------------------------------------------------------------------------

/**
 * A default Health_Rule of one kind: its identifier, the condition in `health.ts`, its result, and
 * the plain summary of at most 80 characters that a notification shows as its reason
 * (hall-polish Req 11.14, 11.17).
 */
function rule(
  kind: KindName,
  id: string,
  condition: NetworkConditionName,
  result: HealthState,
  summary: string,
  settings?: string[],
): ExtensionDeclaration["healthRules"][number] {
  return {
    id: id as HealthRuleId,
    kinds: [kind],
    condition,
    result,
    ...(settings === undefined ? {} : { settings }),
    summary,
  };
}

const THRESHOLD = [NETWORK_SETTINGS.portErrorThreshold];

// The conditions of each kind exclude one another, so the order does not change the result
// (design choice 5). The condition names are the keys of `NETWORK_CONDITIONS` in `health.ts`,
// which the type of `rule` checks.
const HEALTH_RULES: ExtensionDeclaration["healthRules"] = [
  // Network_Port (Req 6.2 to 6.7).
  rule(
    NETWORK_KINDS.networkPort,
    "port-admin-down",
    "portAdminDown",
    "Healthy",
    "Port is disabled or set aside as unused",
  ),
  rule(
    NETWORK_KINDS.networkPort,
    "port-down",
    "portDown",
    "Critical",
    "Port is enabled but its link is down",
  ),
  rule(
    NETWORK_KINDS.networkPort,
    "port-link-unknown",
    "portLinkUnknown",
    "Unknown",
    "Port is enabled but its link state is unknown",
  ),
  rule(
    NETWORK_KINDS.networkPort,
    "port-errors",
    "portErrors",
    "Degraded",
    "Port error rate is above the threshold",
    THRESHOLD,
  ),
  rule(
    NETWORK_KINDS.networkPort,
    "port-up",
    "portUp",
    "Healthy",
    "Port link is up with errors within the threshold",
    THRESHOLD,
  ),
  rule(
    NETWORK_KINDS.networkPort,
    "port-derived-critical",
    "portDerivedCritical",
    "Critical",
    "Port at the other end of the cable is down",
  ),
  rule(
    NETWORK_KINDS.networkPort,
    "port-derived-unknown",
    "portDerivedUnknown",
    "Unknown",
    "Link state of the port at the other end of the cable is unknown",
  ),
  rule(
    NETWORK_KINDS.networkPort,
    "port-derived-healthy",
    "portDerivedHealthy",
    "Healthy",
    "Port at the other end of the cable is up",
  ),
  // Virtual_Interface (Req 6.9 to 6.11).
  rule(
    NETWORK_KINDS.virtualInterface,
    "interface-fault",
    "interfaceFault",
    "Critical",
    "Interface reports a fault",
  ),
  rule(
    NETWORK_KINDS.virtualInterface,
    "interface-healthy",
    "interfaceHealthy",
    "Healthy",
    "Interface reports its connection state and no fault",
  ),
  rule(
    NETWORK_KINDS.virtualInterface,
    "interface-unknown",
    "interfaceUnknown",
    "Unknown",
    "Interface connection state is unknown",
  ),
  // Network_Cable (Req 6.13 to 6.16).
  rule(
    NETWORK_KINDS.networkCable,
    "cable-port-down",
    "cablePortDown",
    "Critical",
    "A port of the cable is enabled but down",
  ),
  rule(
    NETWORK_KINDS.networkCable,
    "cable-speed-mismatch",
    "cableSpeedMismatch",
    "Degraded",
    "The two ports of the cable run at different speeds",
  ),
  rule(
    NETWORK_KINDS.networkCable,
    "cable-healthy",
    "cableHealthy",
    "Healthy",
    "Both ports of the cable are up or one is disabled",
  ),
  rule(
    NETWORK_KINDS.networkCable,
    "cable-unknown",
    "cableUnknown",
    "Unknown",
    "Link state of the cable's ports is unknown",
  ),
  // Virtual_Link (Req 6.18 to 6.21).
  rule(
    NETWORK_KINDS.virtualLink,
    "vlink-critical",
    "virtualLinkCritical",
    "Critical",
    "The interface reports a fault or the switch port is down",
  ),
  rule(
    NETWORK_KINDS.virtualLink,
    "vlink-healthy",
    "virtualLinkHealthy",
    "Healthy",
    "The interface reports its connection state and no fault",
  ),
  rule(
    NETWORK_KINDS.virtualLink,
    "vlink-unknown",
    "virtualLinkUnknown",
    "Unknown",
    "Connection state of the interface is unknown",
  ),
  // Switch (Req 7.2 to 7.7).
  rule(NETWORK_KINDS.switch, "switch-fault", "switchFault", "Critical", "Switch reports a fault"),
  rule(
    NETWORK_KINDS.switch,
    "switch-warning",
    "switchWarning",
    "Degraded",
    "Switch reports a warning",
  ),
  rule(
    NETWORK_KINDS.switch,
    "switch-no-fault",
    "switchNoFault",
    "Healthy",
    "Switch reports no fault",
  ),
  rule(NETWORK_KINDS.switch, "switch-up", "switchUp", "Healthy", "A port of the switch is up"),
  rule(
    NETWORK_KINDS.switch,
    "switch-down",
    "switchDown",
    "Critical",
    "No port of the switch is up and an enabled port is down",
  ),
  rule(
    NETWORK_KINDS.switch,
    "switch-unknown",
    "switchUnknown",
    "Unknown",
    "Link state of the switch's ports is unknown",
  ),
  // Network (Req 7.9 to 7.15).
  rule(
    NETWORK_KINDS.network,
    "network-fault",
    "networkFault",
    "Critical",
    "Network reports a fault",
  ),
  rule(
    NETWORK_KINDS.network,
    "network-warning",
    "networkWarning",
    "Degraded",
    "Network reports a warning",
  ),
  rule(
    NETWORK_KINDS.network,
    "network-no-fault",
    "networkNoFault",
    "Healthy",
    "Network reports no fault",
  ),
  rule(
    NETWORK_KINDS.network,
    "network-critical",
    "networkCritical",
    "Critical",
    "No member of the network is up and a member port is down",
  ),
  rule(
    NETWORK_KINDS.network,
    "network-degraded",
    "networkDegraded",
    "Degraded",
    "Some members of the network are up and a member port is down",
  ),
  rule(
    NETWORK_KINDS.network,
    "network-unknown",
    "networkUnknown",
    "Unknown",
    "No member of the network is up and a member's state is unknown",
  ),
  rule(
    NETWORK_KINDS.network,
    "network-healthy",
    "networkHealthy",
    "Healthy",
    "No member port of the network is down",
  ),
];

// ---------------------------------------------------------------------------------------------
// Operations (Req 8.1 to 8.8; design.md, "The Operations"; design choice 9)
// ---------------------------------------------------------------------------------------------

const RUNNING: PowerState = "Running";
const POWER_STATE_FIELD = "powerState" satisfies keyof VmFields;

/** An Operation of the Compute_Extension, whose feature has the Operation's name. */
const computeOperation = (feature: FeatureId) => feature as string as OperationName;

/**
 * The Operations on the target's VM with which each interface Operation conflicts (Req 8.4, 8.8).
 * Force_Power_Off is not among them, because no Extension Operation blocks it (decisions item 20).
 */
const CONFLICTS_WITH: OperationName[] = [
  computeOperation(COMPUTE_FEATURES.powerOn),
  computeOperation(COMPUTE_FEATURES.powerOff),
  computeOperation(COMPUTE_FEATURES.reboot),
  computeOperation(COMPUTE_FEATURES.suspend),
  computeOperation(COMPUTE_FEATURES.resume),
];

// The VM's and the interface's names are no declared fields, so the statements name them in prose
// and the Confirmation_Dialog shows them from the target and its entity (decisions item 22).

/** The statement of Connect_Interface, kept and validated though no dialog shows it (Req 8.3). */
const CONNECT_IMPACT =
  "Once the Operation succeeds, this VM can send and receive traffic through this interface on " +
  "the Networks {groupEntities}.";

/** The statement of Disconnect_Interface, with what each disconnect method does (Req 8.7, 4.12). */
const DISCONNECT_IMPACT =
  "This VM stops sending and receiving new traffic through this interface " +
  "({target.ipAddresses}) on the Networks {groupEntities} until the interface is connected " +
  "again. The disconnect method is {target.disconnectMethod}: with block, a connection that is " +
  "already open can continue until it ends or goes idle; with detach, the operating system of " +
  "the VM sees the interface removed and every connection through it ends; with disconnect, all " +
  "traffic of the interface stops and the interface stays on the VM.";

const CONNECTION = NETWORK_STATE.connectionState;

const OPERATIONS: OperationDecl[] = [
  {
    name: NETWORK_OPERATIONS.connect,
    targetKind: NETWORK_KINDS.virtualInterface,
    validity: {
      stateField: NETWORK_FIELDS.connectionState,
      validFrom: [CONNECTION.disconnected],
      expectedResult: CONNECTION.connected,
      entityState: { field: POWER_STATE_FIELD, validFrom: [RUNNING] },
    },
    pendingValue: CONNECTION.pending,
    feature: NETWORK_FEATURES.operations,
    disruptive: false,
    impactStatement: CONNECT_IMPACT,
    conflictsWith: CONFLICTS_WITH,
  },
  {
    name: NETWORK_OPERATIONS.disconnect,
    targetKind: NETWORK_KINDS.virtualInterface,
    validity: {
      stateField: NETWORK_FIELDS.connectionState,
      validFrom: [CONNECTION.connected],
      expectedResult: CONNECTION.disconnected,
      entityState: { field: POWER_STATE_FIELD, validFrom: [RUNNING] },
    },
    pendingValue: CONNECTION.pending,
    feature: NETWORK_FEATURES.operations,
    disruptive: true,
    requiresTypedName: false,
    impactStatement: DISCONNECT_IMPACT,
    conflictsWith: CONFLICTS_WITH,
  },
];

// ---------------------------------------------------------------------------------------------
// Capability_Set features (Req 1.3 to 1.6) and Topology_Definition entries (Req 9.1 to 9.6)
// ---------------------------------------------------------------------------------------------

// Network_Port belongs to both the interfaces and the cabling feature (decisions item 1).
// `interface-activity` gates the traffic fields of Network_Ports and Virtual_Interfaces
// (hall-polish Req 26.4) and holds no kind or Operation, so a Provider_Support covers it only where
// its `features` names it (administration design choice 13).
const CAPABILITY_FEATURES: FeatureDecl[] = [
  {
    id: NETWORK_FEATURES.interfaces,
    kinds: [
      NETWORK_KINDS.networkPort,
      NETWORK_KINDS.virtualInterface,
      NETWORK_KINDS.network,
      NETWORK_KINDS.networkMembership,
    ],
    operations: [],
  },
  {
    id: NETWORK_FEATURES.cabling,
    kinds: [NETWORK_KINDS.switch, NETWORK_KINDS.networkPort, NETWORK_KINDS.networkCable],
    operations: [],
  },
  {
    id: NETWORK_FEATURES.operations,
    kinds: [],
    operations: [NETWORK_OPERATIONS.connect, NETWORK_OPERATIONS.disconnect],
  },
  // Switch, Network_Port, and Network_Cable are also in the cabling feature (decisions item 50).
  {
    id: NETWORK_FEATURES.virtualSwitches,
    kinds: [
      NETWORK_KINDS.switch,
      NETWORK_KINDS.networkPort,
      NETWORK_KINDS.networkCable,
      NETWORK_KINDS.virtualLink,
      NETWORK_KINDS.networkRepresentation,
    ],
    operations: [],
  },
  { id: ACTIVITY_FEATURES.interfaceActivity, kinds: [], operations: [] },
];

// Every listed field is optional in an entry. `linkState` and `administrativeState` of a
// Network_Port are cloud-adapter-only, so they are left out and the Topology_Parser rejects an
// entry that gives them (Req 9.3). Neither Network nor Virtual_Interface is listed, so the parser
// rejects entries of those kinds (Req 9.6).
const TOPOLOGY_ENTRIES: TopologyEntryDecl[] = [
  {
    kind: NETWORK_KINDS.switch,
    fields: [{ name: NETWORK_FIELDS.model }, { name: NETWORK_FIELDS.managementAddress }],
  },
  {
    kind: NETWORK_KINDS.networkPort,
    fields: [{ name: NETWORK_FIELDS.mac }, { name: NETWORK_FIELDS.speedMbps }],
  },
  { kind: NETWORK_KINDS.networkCable, fields: [{ name: NETWORK_FIELDS.speedMbps }] },
  { kind: NETWORK_KINDS.networkMembership, fields: [] },
];

// ---------------------------------------------------------------------------------------------
// Simulation definition (Req 11.1, 11.16 to 11.18; design choice 8)
// ---------------------------------------------------------------------------------------------

const COUNTS: SimulationCountDecl[] = [
  { name: NETWORK_COUNTS.leafSwitchesPerZone, min: 1, max: 100, default: 2 },
  { name: NETWORK_COUNTS.spineSwitchesPerDataHall, min: 0, max: 16, default: 2 },
  { name: NETWORK_COUNTS.networkPortsPerHost, min: 0, max: 8, default: 2 },
  { name: NETWORK_COUNTS.virtualInterfacesPerVm, min: 0, max: 8, default: 1 },
  { name: NETWORK_COUNTS.networksPerZone, min: 1, max: 1_000, default: 4 },
  { name: NETWORK_COUNTS.percentBlock, min: 0, max: 100, default: 0 },
  { name: NETWORK_COUNTS.percentDetach, min: 0, max: 100, default: 0 },
  { name: NETWORK_COUNTS.virtualNetworksPerDataHall, min: 0, max: 100, default: 1 },
  { name: NETWORK_COUNTS.subnetsPerZone, min: 0, max: 1_000, default: 2 },
];

// A port-down fault takes the cabled ports down too (Req 11.16); the cable fault lowers one port's
// speed and does not spread (Req 11.17); an interface fault sets the fault status (Req 11.18).
// Switches, Networks, and Network_Cables declare no fault (decisions item 32).
const FAULTS: SimulationFaultDecl[] = [
  {
    kind: NETWORK_KINDS.networkPort,
    degraded: { [NETWORK_SIGNALS.speed]: FAULT_SPEED_MBPS },
    critical: { [NETWORK_SIGNALS.linkState]: NETWORK_STATE.linkState.down },
    criticalSpreadsAlong: [NETWORK_KINDS.networkCable],
  },
  {
    kind: NETWORK_KINDS.virtualInterface,
    critical: { [NETWORK_SIGNALS.faultStatus]: NETWORK_STATE.faultStatus.fault },
  },
];

// ---------------------------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------------------------

/** The Extension_Declaration of the Network_Extension. */
export const NETWORK_DECLARATION: ExtensionDeclaration = {
  name: NETWORK_EXTENSION_NAME,
  enabledByDefault: true,
  entityKinds: [
    {
      name: NETWORK_KINDS.switch,
      fields: SWITCH_FIELDS,
      healthSignals: [FAULT_STATUS_SIGNAL],
      // The Switch's own Network_Ports and the ports their cables reach (Req 7.1).
      healthInputs: {
        componentKinds: [NETWORK_KINDS.networkPort],
        linkKinds: [NETWORK_KINDS.networkCable],
      },
    },
    {
      // No Equipment_Kind represents a Network, so it is a Group_Entity with no place in the
      // Layout (Req 2.2).
      name: NETWORK_KINDS.network,
      fields: NETWORK_ENTITY_FIELDS,
      healthSignals: [FAULT_STATUS_SIGNAL],
      // Every member counts, including the Virtual_Switch that represents the Network through
      // Network_Representation, whose fault status is an input of the Network (hall-model
      // Req 4.20, Req 11.23, decisions item 54). The Network's own default Health_Rules
      // (Req 7.8, criteria 12-14) still read only its Network_Ports and Virtual_Interfaces.
      healthInputs: { members: true },
    },
  ],
  equipmentKinds: [
    {
      // No `rowPlacement`: a spine Switch, which belongs to no single Availability_Zone, stands
      // in a Row that holds no Availability_Zone (Req 3.2).
      name: NETWORK_KINDS.switchEquipment,
      entityKind: NETWORK_KINDS.switch,
      height: 1,
      rackKinds: [NETWORK_KINDS.networkRack],
      appearanceId: "network-switch",
    },
  ],
  rackKinds: [
    {
      name: NETWORK_KINDS.networkRack,
      declaredSlotCount: 40,
      equipmentKinds: [NETWORK_KINDS.switchEquipment],
      position: "last",
      overviewAppearanceId: "network-rack",
    },
  ],
  componentKinds: [
    {
      name: NETWORK_KINDS.networkPort,
      equipmentKinds: [COMPUTE_KINDS.hostServer, NETWORK_KINDS.switchEquipment],
      panelFace: "rear",
      countsTowardEquipment: true,
      noDataOptOut: true,
      fields: NETWORK_PORT_FIELDS,
      healthSignals: [
        { name: NETWORK_SIGNALS.linkState, valueType: "string" },
        { name: NETWORK_SIGNALS.administrativeState, valueType: "string" },
        { name: NETWORK_SIGNALS.speed, valueType: "number" },
        { name: NETWORK_SIGNALS.errorRate, valueType: "number" },
      ],
      // The ports that Network_Cables connect to each port (Req 6.1).
      healthInputs: { linkKinds: [NETWORK_KINDS.networkCable] },
      appearanceId: "network-port",
    },
    {
      name: NETWORK_KINDS.virtualInterface,
      equipmentKinds: [COMPUTE_KINDS.vmServer],
      panelFace: "rear",
      countsTowardEquipment: true,
      fields: VIRTUAL_INTERFACE_FIELDS,
      healthSignals: [
        { name: NETWORK_SIGNALS.connectionState, valueType: "string" },
        FAULT_STATUS_SIGNAL,
      ],
      appearanceId: "virtual-interface",
    },
  ],
  linkKinds: [
    {
      name: NETWORK_KINDS.networkCable,
      componentKinds: [NETWORK_KINDS.networkPort],
      route: "overhead-trays",
      fields: NETWORK_CABLE_FIELDS,
      healthSignals: [],
      // The two connected ports (Req 6.12).
      healthInputs: { connectedComponents: true },
      appearanceId: "network-cable",
    },
    {
      // A Virtual_Interface and the access port of its Virtual_Switch (Req 4.13, 4.14, 6.18).
      name: NETWORK_KINDS.virtualLink,
      componentKinds: [NETWORK_KINDS.virtualInterface, NETWORK_KINDS.networkPort],
      route: "overhead-trays",
      fields: [],
      healthSignals: [],
      healthInputs: { connectedComponents: true },
      appearanceId: "virtual-link",
    },
  ],
  associationKinds: [
    {
      name: NETWORK_KINDS.networkMembership,
      membershipGroupEntityKind: NETWORK_KINDS.network,
      memberKinds: [NETWORK_KINDS.networkPort, NETWORK_KINDS.virtualInterface],
    },
    {
      // The Virtual_Switch that represents a Network (Req 4.15).
      name: NETWORK_KINDS.networkRepresentation,
      membershipGroupEntityKind: NETWORK_KINDS.network,
      memberKinds: [NETWORK_KINDS.switchEquipment],
    },
  ],
  healthRules: HEALTH_RULES,
  settings: [
    {
      name: NETWORK_SETTINGS.portErrorThreshold,
      min: PORT_ERROR_THRESHOLD.min,
      max: PORT_ERROR_THRESHOLD.max,
      default: PORT_ERROR_THRESHOLD.default,
    },
  ],
  operations: OPERATIONS,
  capabilityFeatures: CAPABILITY_FEATURES,
  topologyEntries: TOPOLOGY_ENTRIES,
  simulation: { counts: COUNTS, faults: FAULTS },
  viewLayer: NETWORK_VIEW_LAYER,
};
