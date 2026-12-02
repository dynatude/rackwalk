// The normalized Inventory of one Cloud_Connection (design.md, Data Models, "Inventory").
// Times are integer epoch milliseconds.
//
// Every entity has one shape, whatever its kind (design choice 14). Hosts and VMs are entities of
// the kinds Host and VM, which the Compute_Extension declares (design choice 16): their values are
// in `fields`, and the Hosting_Association is in `pairAssociations`, as every other Extension
// entity carries its declared fields and relationships. `VM` and `Host` are typed views of those
// entities for the code that works on one of the two kinds. An Inventory without any VM or Host
// is an ordinary Inventory (design choice 15).
import type {
  ComponentKey,
  ConnectionId,
  EntityKey,
  ItemKey,
  KindName,
  LinkKey,
  ProviderId,
} from "./keys.js";

/** One scalar value of a declared field or a Health_Signal. Numbers are finite. */
export type FieldScalar = string | number | boolean;

/** The value of a declared field or a Health_Signal: one scalar or a list of scalars. */
export type FieldValue = FieldScalar | FieldScalar[];

/** The values of the declared fields of one item, by field name. */
export type FieldValues = Record<string, FieldValue>;

/** The values of the Health_Signal `status` (Req 2.9, 4.23). */
export type HealthStatus = "ok" | "warning" | "fault";

/**
 * The name of the Health_Signal that a Cloud_Adapter reports for each Host and VM, with a
 * `HealthStatus` value (Req 2.9). The default Health_Rules of Hosts and VMs read it (Req 4.23).
 */
export const STATUS_SIGNAL = "status";

/** The power condition of a VM. */
export type PowerState = "Running" | "Stopped" | "Suspended" | "Pending" | "Unknown";

/** A raw status value reported for a Host, VM, Extension entity, Component, or Link. */
export interface HealthSignal {
  name: string;
  value: FieldValue;
  /** Epoch ms at which the Inventory_Service received the value. */
  reportedAt: number;
}

/**
 * For each pair Association_Kind that a holder holds, the keys of the related Hall_Items. An
 * Equipment item is given by the key of the entity it represents (Req 8.21). Memberships in group
 * entities are not here; they travel per member in `groupEntities` (Req 9.21).
 */
export type PairAssociations = Record<KindName, ItemKey[]>;

export interface Region {
  name: string;
}

export interface AvailabilityZone {
  name: string;
  /** The name of the Region that holds the Availability_Zone. */
  region: string;
}

// ---------------------------------------------------------------------------------------------
// The kinds of the Compute_Extension
// ---------------------------------------------------------------------------------------------

const COMPUTE_KIND_LITERALS = {
  host: "Host",
  vm: "VM",
  hostServer: "Host_Server",
  vmServer: "VM_Server",
  hostRack: "Host_Rack",
  vmRack: "VM_Rack",
  hostingAssociation: "Hosting_Association",
} as const;

/** Each kind of the Compute_Extension as a KindName that keeps its literal value. */
type ComputeKinds = {
  readonly [K in keyof typeof COMPUTE_KIND_LITERALS]: (typeof COMPUTE_KIND_LITERALS)[K] & KindName;
};

/**
 * The kinds of the Compute_Extension (hall-model Introduction): the entity kinds Host and VM, the
 * Equipment_Kinds Host_Server and VM_Server, the Rack_Kinds Host_Rack and VM_Rack, and the
 * Association_Kind Hosting_Association. The contract names them for the typed views below and for
 * the code that follows the criteria that name Hosts and VMs. No other enabled Extension may
 * declare a kind under one of these names (Req 9.3).
 */
export const COMPUTE_KINDS = COMPUTE_KIND_LITERALS as ComputeKinds;

/** The name of a kind of the Compute_Extension. */
export type ComputeKindName = ComputeKinds[keyof ComputeKinds];

/** Every kind name of the Compute_Extension, each once, in the order of `COMPUTE_KINDS`. */
export const COMPUTE_KIND_NAMES: readonly ComputeKindName[] = Object.values(COMPUTE_KINDS);

/** The kind of every VM. */
export type VmKind = ComputeKinds["vm"];

/** The kind of every Host. */
export type HostKind = ComputeKinds["host"];

// ---------------------------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------------------------

/**
 * A Host, a VM, or an Extension entity. The Extension_Declaration of the entity's kind, which is
 * the Compute_Extension's for Hosts and VMs, declares its fields and Health_Signals.
 */
export interface Entity<F extends FieldValues = FieldValues> {
  key: EntityKey;
  providerId: ProviderId;
  kind: KindName;
  name: string;
  region: string;
  /**
   * For an entity of a kind that an Equipment_Kind represents: its Availability_Zone, or "none"
   * when it belongs to no single Availability_Zone (Req 9.12). Always an Availability_Zone for a
   * Host or a VM (Req 2.2, 2.4). Absent for an entity without Equipment.
   */
  availabilityZone?: string | "none";
  /** The entity's own Health_Signals, with `status` among them for a Host or VM (Req 2.9). */
  healthSignals: HealthSignal[];
  /** The values of the fields that the declaration of the entity's kind declares. */
  fields: F;
  /** The group entities of which this entity's Equipment item, or this entity, is a member (Req 9.21). */
  groupEntities?: EntityKey[];
  /**
   * The pair Association_Kind relationships that this entity holds (Req 8.21, 9.32), the
   * Hosting_Association of a VM among them (Req 2.3).
   */
  pairAssociations?: PairAssociations;
}

/** The fields of a VM (Req 2.2). */
export type VmFields = {
  /** Provider-reported (decisions.md item 20). */
  powerState: PowerState;
  vcpuCount: number;
  memoryBytes: number;
  ipAddresses: string[];
  /** Epoch ms of the last Power_State change. */
  lastPowerChange: number;
  /** Whether the VM can be suspended; present where the Capability_Set includes Suspend (Req 2.2). */
  canSuspend?: boolean;
  /** The tags as `name=value` entries in tag-name order (hall-polish Req 25.1, 25.2). */
  tags?: string[];
  /**
   * The stepped Activity_Values of the VM, present where the Capability_Set includes
   * `vm-activity` and the Cloud_Adapter reports them (hall-polish Req 26.3, 26.10): percent of
   * CPU and memory in use, and bits per second received and sent.
   */
  cpuUtilization?: number;
  memoryUtilization?: number;
  networkInBitsPerSecond?: number;
  networkOutBitsPerSecond?: number;
};

/** The fields of a Host (Req 2.5, 2.6). */
export type HostFields = {
  /** Present where the Capability_Set includes Host maintenance (Req 2.5). */
  maintenanceMode?: boolean;
  /** Present where the provider reports utilization (Req 2.6). */
  cpuUtilization?: number;
  memoryUtilization?: number;
  /** The tags as `name=value` entries in tag-name order (hall-polish Req 25.1, 25.2). */
  tags?: string[];
};

/**
 * A VM: an entity of the kind VM. Its Hosting_Association is the one Host key in
 * `pairAssociations.Hosting_Association`, which `hostKeyOf` returns. It is absent where no Host is
 * reported for the VM or the provider exposes no Hosts (Req 2.3).
 */
export interface VM extends Entity<VmFields> {
  kind: VmKind;
  availabilityZone: string;
}

/** A Host: an entity of the kind Host (Req 2.4 to 2.6). */
export interface Host extends Entity<HostFields> {
  kind: HostKind;
  availabilityZone: string;
}

/**
 * Whether an entity is a VM. The guard trusts the kind: Cloud_Adapters build Hosts and VMs through
 * the typed raw views `RawHost` and `RawVm`, so an entity of the kind VM carries the VM fields.
 */
export function isVm(entity: Entity): entity is VM {
  return entity.kind === COMPUTE_KINDS.vm;
}

/** Whether an entity is a Host, trusting the kind as `isVm` does. */
export function isHost(entity: Entity): entity is Host {
  return entity.kind === COMPUTE_KINDS.host;
}

/**
 * The key of the Host in a VM's Hosting_Association, or undefined where none is reported. The
 * Hosting_Association relates a VM_Server to a Host_Server, and an Equipment item is given by the
 * key of its entity, so the other end is the Host's key. The Inventory_Service keeps at most one
 * (design choice 14).
 *
 * It reads `pairAssociations`, so it reads records of the normalized Inventory only. The entity
 * records of the wire leave `pairAssociations` out, so it returns undefined for every VM record of
 * the wire; for those, `hostKeyIn` in wire.ts reads the Host from the `associations` list.
 */
export function hostKeyOf(vm: VM): EntityKey | undefined {
  return vm.pairAssociations?.[COMPUTE_KINDS.hostingAssociation]?.[0] as EntityKey | undefined;
}

// ---------------------------------------------------------------------------------------------
// Components, Links, and the Inventory
// ---------------------------------------------------------------------------------------------

export interface Component {
  key: ComponentKey;
  providerId: ProviderId;
  kind: KindName;
  name: string;
  /** The one entity that the Component belongs to (Req 9.13). */
  entityKey: EntityKey;
  panelFace: "front" | "rear";
  healthSignals: HealthSignal[];
  fields: FieldValues;
  /** The group entities of which this Component is a member (Req 9.21). */
  groupEntities: EntityKey[];
  /** The pair Association_Kind relationships that this Component holds (Req 8.21, 9.32). */
  pairAssociations?: PairAssociations;
}

export interface Link {
  key: LinkKey;
  providerId: ProviderId;
  kind: KindName;
  /** Two different Components of the same Data_Hall (Req 9.14). */
  endpoints: [ComponentKey, ComponentKey];
  /** The Link's own Health_Signals, as its Link_Kind declares them (Req 4.2, 9.9). */
  healthSignals: HealthSignal[];
  fields: FieldValues;
  /** The group entities of which this Link is a member (Req 9.24). */
  groupEntities?: EntityKey[];
}

/**
 * The normalized Inventory of one Cloud_Connection. Group memberships are carried per member in
 * `groupEntities`, not as pairs (decisions.md item 48). Pair Association_Kind relationships,
 * the Hosting_Association among them, are carried on each holder in `pairAssociations`, not as a
 * top-level list (Req 8.21).
 */
export interface Inventory {
  connectionId: ConnectionId;
  /** The Regions that the Cloud_Adapter reports and the Region of every entity (Req 2.10). */
  regions: Region[];
  /**
   * The Availability_Zones that the Cloud_Adapter reports and the Availability_Zone of every
   * entity that belongs to one (Req 2.10).
   */
  availabilityZones: AvailabilityZone[];
  /** Hosts, VMs, and Extension entities alike. Any kind may be missing, such as VMs. */
  entities: Entity[];
  components: Component[];
  links: Link[];
}
