// The Cloud_Adapter boundary (design.md, Components and Interfaces, "Cloud_Adapter").
//
// A Cloud_Adapter translates between Rackwalk and one provider's API for one Cloud_Connection.
// Reads use the Cloud_Connection's credentials. Operations, which vm-operations adds to this
// interface, use the User's Cloud_Identity. Everything in this file except `CloudAdapter` is data:
// the raw report, Change_Events, read results, and the results that tell failures apart. A failure
// carries its category and a problem text, never a credential value.
//
// Raw shapes use provider identifiers where the normalized Inventory uses keys, and carry no
// receipt times. The Inventory_Service keys them, stamps each Health_Signal with its receipt time,
// and validates their structure. The raw Extension item shapes come from extension.ts, which
// imports only the type `IncompleteRead` from this file (generic-resources design choice 4).
import type { CapabilitySet } from "./capability.js";
import type {
  ComputeEntity,
  ConsoleLinkTarget,
  OperationPermission,
  OperationTarget,
  RawComponent,
  RawEntity,
  RawFallbackResource,
  RawLink,
} from "./extension.js";
import type {
  AvailabilityZone,
  HostFields,
  HostKind,
  Region,
  VmFields,
  VmKind,
} from "./inventory.js";
import type { ExpectTrue, IsJson } from "./json.js";
import type { FeatureId, ItemKey, KindName, OperationName, ProviderId } from "./keys.js";
import type { ErrorCategory } from "./operations.js";

// ---------------------------------------------------------------------------------------------
// Provider order
// ---------------------------------------------------------------------------------------------

/**
 * The place of a reported value in the provider's order of changes: the provider's timestamp in
 * epoch milliseconds, or a sequence number that the provider increases with each change. One
 * Cloud_Adapter uses one basis for all its reports, so that the orders of one Cloud_Connection
 * compare. The State_Sync discards a value whose order is not newer than that of the displayed
 * value (Req 5.3; design choice 13).
 */
export type ProviderOrder =
  | { basis: "timestamp"; value: number }
  | { basis: "sequence"; value: number };

// ---------------------------------------------------------------------------------------------
// Raw Hosts, VMs, and the raw Inventory
// ---------------------------------------------------------------------------------------------
// A Host or VM is reported as a RawEntity of its kind, as every other Extension entity is reported
// as a RawEntity of its declared kind (design choice 14). The typed views below fix the kind, the
// Availability_Zone, and the fields, so that a Cloud_Adapter that builds a Host or VM through them
// cannot leave out a value that Requirement 2 lists. Each reports the Health_Signal `status` among
// its `healthSignals` (Req 2.9; `STATUS_SIGNAL`).

/** A Host as reported (Req 2.4 to 2.6, 2.9). Only a provider that exposes Hosts reports any. */
export interface RawHost extends RawEntity<HostFields> {
  kind: HostKind;
  availabilityZone: string;
}

/**
 * A VM as reported (Req 2.2, 2.3, 2.9). Its Hosting_Association is the one provider identifier in
 * `pairAssociations.Hosting_Association`: absent where no Host is reported for the VM, and always
 * absent where the provider exposes no Hosts or the hide-Hosts setting is on (Req 1.14).
 */
export interface RawVm extends RawEntity<VmFields> {
  kind: VmKind;
  availabilityZone: string;
}

/**
 * A record that a Cloud_Adapter makes for Administrators: data that a full read gives is or may be
 * incomplete (administration Req 1.18; design choice 17). A Production_Adapter makes one where the
 * provider refuses a read for lack of permission (administration Req 2.25) or the provider's list
 * of resources is incomplete or lacks values, such as zones, that the provider could not give
 * (generic-resources Requirement 4, criteria 6 and 7). Such a read does not fail the retrieval, so
 * the record travels with the report and not as an `AdapterFailure`. A Provider_Support reader
 * reports such records in `RawExtensionItems.incompleteReads` (generic-resources design choice 4).
 */
export interface IncompleteRead {
  /** The kind whose items may be incomplete. Absent where the record names no kind. */
  kind?: KindName;
  /**
   * The Region whose items may be incomplete. Absent where the record covers the whole
   * Cloud_Connection, as for the zones that a whole subscription lacks (generic-resources
   * Requirement 4, criterion 7), and not one Region (criterion 6).
   */
  region?: string;
  /** What is or may be missing and why, for Administrators, without any credential value. */
  problem: string;
}

/**
 * Everything that one full read of a Cloud_Connection reports, before keying and structure
 * validation (Req 2.1 to 2.6, 2.9, 2.10, 9.9, 9.12, 9.20, 9.29, 9.31). Extension items appear only
 * for the features that the Capability_Set includes (Req 9.9).
 *
 * Memberships travel per member, in each member's `groupEntities`, never as pairs (Req 9.21). Pair
 * Association_Kind relationships, the Hosting_Association among them, travel on their holders, in
 * `pairAssociations` (Req 9.32). The Cloud_Adapter folds the `computeRelationships` that the code
 * of other Extensions reports into the `groupEntities` and `pairAssociations` of its Hosts and VMs.
 */
export interface RawInventory {
  /** The provider order as of which the report gives the state of every item it holds. */
  order: ProviderOrder;
  /**
   * The Regions that the Cloud_Adapter reports. The Inventory_Service adds the Region of every
   * entity, so a Region needs no entry here to get a Data_Hall (Req 2.10). The Simulated_Adapter
   * lists its configured Regions, also those that hold no entity.
   */
  regions: Region[];
  /** The Availability_Zones that the Cloud_Adapter reports; the Inventory_Service adds those of the entities (Req 2.10). */
  availabilityZones: AvailabilityZone[];
  /**
   * Hosts, VMs, and Extension entities alike, each with its kind. Holds no Host where the provider
   * exposes no Hosts or the hide-Hosts setting is on (Req 1.14), and no VM where the account has
   * none. Holds neither while the Compute_Extension is disabled (Req 9.34).
   */
  entities: RawEntity[];
  components: RawComponent[];
  links: RawLink[];
  /**
   * The resources that the Cloud_Adapter reports as entities of the fallback kind, each with the
   * provider's name for its type: what the fallback-kind classifier keeps of the resources read for
   * that kind, which leaves out each resource reported as anything else and each resource of an
   * excluded type (Req 9.29, 9.31). Empty while no enabled Extension declares a fallback kind.
   */
  fallbackResources: RawFallbackResource[];
  /**
   * The records that the Cloud_Adapter makes for Administrators about data that this read gives
   * incompletely or may give incompletely. Empty where the read is complete, and always empty for
   * the Simulated_Adapter. The Inventory_Service records each as an `incomplete-data` problem, and
   * the records of one full read replace those of the full read before (design choice 17).
   */
  incompleteReads: IncompleteRead[];
}

/** One reported item of any category, as a Change_Event or a read on request gives it. */
export type RawItem =
  | (RawEntity & { category: "entity" })
  | (RawComponent & { category: "component" })
  | (RawLink & { category: "link" })
  | (RawFallbackResource & { category: "fallback-resource" });

export type RawItemCategory = RawItem["category"];

// ---------------------------------------------------------------------------------------------
// Topology_Definition items
// ---------------------------------------------------------------------------------------------
// Administration parses Topology_Definition files (administration Req 5) and hands the items of
// the Topology_Definitions in effect for a Cloud_Connection to normalization, which merges them
// with the full read. The list is empty until administration supplies it.

/**
 * A membership that a Topology_Definition adds (administration Req 5.2): the member is a member of
 * the group entity through the membership Association_Kind. The member may be an item that the
 * Cloud_Adapter reports or one that a Topology_Definition adds; an Equipment item is given by the
 * identifier of its entity.
 */
export interface TopologyMembership {
  category: "membership";
  /** A membership Association_Kind (Req 9.21). */
  associationKind: KindName;
  memberProviderId: ProviderId;
  groupEntityProviderId: ProviderId;
}

/**
 * One item that a Topology_Definition in effect adds to the Inventory of a Cloud_Connection
 * (administration Req 5.2, 5.12, 5.13; Req 9.10): an entity, a Component, or a Link in the raw shape
 * that a Cloud_Adapter reports, or a membership. Normalization keys each as it keys reported items
 * (Req 2.7). A reported entity, Component, or Link with the same key supersedes the item, and
 * reported memberships of the member in the Association_Kind of a membership supersede it
 * (administration Req 5.13).
 */
export type TopologyItem = Exclude<RawItem, { category: "fallback-resource" }> | TopologyMembership;

// ---------------------------------------------------------------------------------------------
// Change_Events and reads on request
// ---------------------------------------------------------------------------------------------

/** What every Change_Event carries. */
export interface ChangeEventBase {
  /** The key of the Host, VM, Extension entity, Component, or Link that changed. */
  key: ItemKey;
  order: ProviderOrder;
}

/**
 * A Change_Event that gives the new values of one item, which the State_Sync adds when the
 * displayed state does not hold it (Req 5.2). The values are complete and replace those that the
 * displayed state holds, including the relationships that the item holds: its `pairAssociations`,
 * a VM's Hosting_Association among them, and its `groupEntities`. A relationship that the values
 * leave out is removed (Req 5.6).
 */
export interface ChangeEventValues extends ChangeEventBase {
  change: "values";
  /** The item's new values; `key` is the key of `item.providerId` in this Cloud_Connection. */
  item: RawItem;
}

/** A Change_Event that removes one item together with its dependents (Req 5.7). */
export interface ChangeEventRemoval extends ChangeEventBase {
  change: "removal";
}

/** A provider notification that one item changed (Req 1.13, 5.2, 5.3). */
export type ChangeEvent = ChangeEventValues | ChangeEventRemoval;

/** Receives each Change_Event of a subscription. */
export type ChangeEventSink = (event: ChangeEvent) => void;

/** Ends a subscription. */
export type Unsubscribe = () => void;

/**
 * The current state of one item, read on request (Req 8.16). The State_Sync applies it as it
 * applies a Change_Event with the same values (Req 8.18).
 */
export interface ReadFound {
  result: "found";
  key: ItemKey;
  order: ProviderOrder;
  /**
   * The item's current values with the relationships that it holds, complete as in a Change_Event.
   * A relationship in which the item is the other end comes with its holder's report, because the
   * holder's newest report decides each relationship (design.md, State_Sync).
   */
  item: RawItem;
}

/** The provider no longer reports the item (Req 8.17); the State_Sync applies it as a removal. */
export interface ReadNotFound {
  result: "not-found";
  key: ItemKey;
  order: ProviderOrder;
}

/** The result of reading one item on request: its current state, or not-found. */
export type ReadResult = ReadFound | ReadNotFound;

// ---------------------------------------------------------------------------------------------
// Results that tell failures apart
// ---------------------------------------------------------------------------------------------

/** The provider rejected the Cloud_Connection's credentials (Req 1.4, 1.25). */
export interface AuthenticationFailure {
  outcome: "authentication-error";
  /** What went wrong, for Administrators, without any credential value. */
  problem: string;
}

/** The provider answered with an error or did not answer (Req 1.10, 6.1). */
export interface ProviderFailure {
  outcome: "provider-error";
  /** What went wrong, for Administrators, without any credential value. */
  problem: string;
}

/** The provider answered with a rate-limit response (Req 1.11, 6.2). */
export interface RateLimitFailure {
  outcome: "rate-limited";
  /** What went wrong, for Administrators, without any credential value. */
  problem: string;
  /**
   * The whole milliseconds that the provider asks Rackwalk to wait. Absent where the provider
   * indicates no retry period; the read requests then pause for 10 seconds (Req 6.2).
   */
  retryPeriod?: number;
}

/** A failed request to the provider, by category. */
export type AdapterFailure = AuthenticationFailure | ProviderFailure | RateLimitFailure;

/** A request to the provider that succeeded, with its value. */
export interface AdapterSuccess<T> {
  outcome: "ok";
  value: T;
}

/** The result of a read request to the provider. */
export type AdapterResult<T> = AdapterSuccess<T> | AdapterFailure;

/** The result of an authentication attempt. */
export type AuthResult = { outcome: "ok" } | AdapterFailure;

// ---------------------------------------------------------------------------------------------
// Cloud_Sign_In
// ---------------------------------------------------------------------------------------------

/**
 * The Cloud_Sign_In that a Cloud_Adapter offers, through which a User connects a Cloud_Identity.
 * access-and-audit runs the sign-in; this descriptor states which one the Cloud_Adapter offers. It
 * holds no credential and no secret of the Cloud_Sign_In settings (access-and-audit Req 3.12).
 */
export interface CloudSignInDescriptor {
  /**
   * `simulated`: the Simulated_Adapter gives each User a simulated Cloud_Identity without asking
   * for anything (vm-operations Req 1.2). `provider`: the User signs in at the provider, such as
   * AWS IAM Identity Center or Microsoft Entra ID (administration Req 2), and enters no provider
   * password, key, or token into Rackwalk.
   */
  method: "simulated" | "provider";
  /** The name of the sign-in that Rackwalk_Clients show, such as "Microsoft Entra ID". */
  displayName: string;
}

// ---------------------------------------------------------------------------------------------
// Operations (vm-operations design, "adapter.ts")
// ---------------------------------------------------------------------------------------------

/**
 * The credentials of one User's Cloud_Identity, opaque to the Operation_Service. `CloudCredentials`
 * fits structurally.
 */
export interface OpaqueCredentials {
  reveal(): unknown;
}

/** One Operation that the Operation_Service submits to the provider. */
export interface AdapterOperationRequest {
  operation: OperationName;
  /** The provider-reported fields of the target, not overlaid with pending values. */
  target: OperationTarget;
  /** The requesting User's Cloud_Identity only, never the Cloud_Connection's (vm-operations Req 6.1). */
  credentials: OpaqueCredentials;
}

/**
 * How a submitted Operation ended at the provider: `completed` where the provider reported
 * completion, `accepted` where it reported only acceptance (vm-operations Req 5.19).
 */
export type CompletionReport =
  | { outcome: "completed" | "accepted" }
  | { outcome: "failed"; category: ErrorCategory; message: string };

/** The provider's answer to one submission; `completion` settles when the Operation ends. */
export type SubmitResult =
  | { outcome: "accepted"; requestId?: string; completion: Promise<CompletionReport> }
  | { outcome: "failed"; category: ErrorCategory; message: string };

/**
 * The Operations of one Cloud_Adapter. Neither method rejects: a failure resolves with its
 * category. Operations do not pass through the read pause after a rate-limit response
 * (vm-operations Req 7.9).
 */
export interface AdapterOperations {
  submit(request: AdapterOperationRequest): Promise<SubmitResult>;
  /** One answer per Operation; changes no resource at the provider (vm-operations Req 6.4, 6.7). */
  checkPermissions(
    target: OperationTarget,
    operations: readonly OperationName[],
    credentials: OpaqueCredentials,
  ): Promise<ReadonlyMap<OperationName, OperationPermission>>;
}

// ---------------------------------------------------------------------------------------------
// Measured activity (hall-polish Requirement 26; design choice 26)
// ---------------------------------------------------------------------------------------------

const ACTIVITY_FEATURE_LITERALS = {
  /**
   * The Cloud_Adapter reads the Activity_Values of VMs: `cpuUtilization`, `memoryUtilization`,
   * `networkInBitsPerSecond`, and `networkOutBitsPerSecond` (Req 26.3). The Compute_Extension
   * declares it.
   */
  vmActivity: "vm-activity",
  /**
   * The Cloud_Adapter reads the Activity_Values of Virtual_Interfaces and Network_Ports:
   * `trafficInBitsPerSecond` and `trafficOutBitsPerSecond` (Req 26.4). The Network_Extension
   * declares it.
   */
  interfaceActivity: "interface-activity",
} as const;

type ActivityFeatures = {
  readonly [K in keyof typeof ACTIVITY_FEATURE_LITERALS]: (typeof ACTIVITY_FEATURE_LITERALS)[K] &
    FeatureId;
};

/**
 * The Capability_Set features of measured activity, each as a FeatureId that keeps its literal
 * value. A Cloud_Adapter includes each only where its Provider_Support covers it and the
 * Activity_Interval of the Cloud_Connection is above 0 (Req 26.5).
 */
export const ACTIVITY_FEATURES = ACTIVITY_FEATURE_LITERALS as ActivityFeatures;

/** The identifier of a feature of measured activity. */
export type ActivityFeatureId = ActivityFeatures[keyof ActivityFeatures];

/** Both features of measured activity, in the order of `ACTIVITY_FEATURES`. */
export const ACTIVITY_FEATURE_IDS: readonly ActivityFeatureId[] = Object.values(ACTIVITY_FEATURES);

/**
 * The stepped Activity_Values of one entity or Component (Req 26.3, 26.4, 26.10). Each value is
 * already stepped by the Cloud_Adapter: a percentage is a multiple of 10 from 0 to 100, and a
 * traffic value is 0 or a power of ten of bits per second from 1,000 to 100,000,000,000. A value
 * that the provider does not measure is absent, such as `memoryUtilization` on AWS (Req 26.6).
 * The names are those of the declared fields, so the values fold into the item's `fields`.
 */
export interface ActivityValues {
  /** Percent of CPU in use, of a VM or a Host. */
  cpuUtilization?: number;
  /** Percent of memory in use, of a VM or a Host. */
  memoryUtilization?: number;
  /** Bits per second that a VM receives. */
  networkInBitsPerSecond?: number;
  /** Bits per second that a VM sends. */
  networkOutBitsPerSecond?: number;
  /** Bits per second that a Virtual_Interface or Network_Port receives. */
  trafficInBitsPerSecond?: number;
  /** Bits per second that a Virtual_Interface or Network_Port sends. */
  trafficOutBitsPerSecond?: number;
}

/** The field name of each Activity_Value, in the order of `ActivityValues`. */
export const ACTIVITY_VALUE_FIELDS = [
  "cpuUtilization",
  "memoryUtilization",
  "networkInBitsPerSecond",
  "networkOutBitsPerSecond",
  "trafficInBitsPerSecond",
  "trafficOutBitsPerSecond",
] as const satisfies readonly (keyof ActivityValues)[];

/** The field name of one Activity_Value. */
export type ActivityValueField = (typeof ACTIVITY_VALUE_FIELDS)[number];

/** The Activity_Value fields that hold a percentage; the others hold bits per second. */
export const ACTIVITY_PERCENT_FIELDS = [
  "cpuUtilization",
  "memoryUtilization",
] as const satisfies readonly ActivityValueField[];

/**
 * The Activity_Values of one entity or Component as reported, by the provider identifier and the
 * kind, as the raw report gives items; the Inventory_Service keys them (Req 2.7).
 */
export interface RawActivity {
  category: "entity" | "component";
  kind: KindName;
  providerId: ProviderId;
  values: ActivityValues;
}

/**
 * One read of the Activity_Values of a Cloud_Connection (Req 26.5): the items that report at least
 * one Activity_Value, each once. An item that the read leaves out keeps its last values.
 */
export interface ActivityRead {
  items: RawActivity[];
}

// ---------------------------------------------------------------------------------------------
// The Cloud_Adapter
// ---------------------------------------------------------------------------------------------

/**
 * The provider boundary for one Cloud_Connection. A failed request resolves to an
 * `AdapterFailure` and does not reject.
 */
export interface CloudAdapter {
  /**
   * What the provider can do for this Cloud_Connection, which the Inventory_Service records when it
   * loads or saves the Cloud_Connection (Req 1.2, 1.3, 1.12, 9.28). Fixed for the adapter's life.
   */
  readonly capabilitySet: CapabilitySet;
  /**
   * Authenticates with the Cloud_Connection's credentials (Req 1.4, 1.15, 1.16). The
   * Simulated_Adapter answers with an authentication error during the Authentication_Failure_Period
   * (Req 1.25).
   */
  authenticate(): Promise<AuthResult>;
  /** Reads the full Inventory with the Cloud_Connection's credentials (Req 2.1). */
  retrieveInventory(): Promise<AdapterResult<RawInventory>>;
  /**
   * Reads the current state of one Host, VM, Extension entity, Component, or Link that the
   * Cloud_Adapter reports (Req 8.16, 8.17). An item that only a Topology_Definition adds is never
   * read this way (decisions.md item 39).
   */
  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>>;
  /**
   * Present exactly where the Capability_Set includes Change_Events: sends each Change_Event to
   * `sink` until the returned function is called (Req 1.13, 5.2).
   */
  subscribeChangeEvents?(sink: ChangeEventSink): Unsubscribe;
  /**
   * The Cloud_Sign_In of the provider, used by access-and-audit, or `null` for a Cloud_Adapter that
   * offers no Cloud_Sign_In (access-and-audit decisions item 35, Req 3.1). The Simulated_Adapter
   * offers the simulated one.
   */
  readonly cloudSignIn: CloudSignInDescriptor | null;
  /** Present exactly where the Capability_Set holds an Operation (vm-operations design). */
  readonly operations?: AdapterOperations;
  /**
   * The address that the Provider_Support of the target's kind builds for the target at the
   * provider's console, or undefined where it builds none (hall-polish Req 19.5). Makes no
   * provider request. Only a Production_Adapter has it; the Simulated_Adapter builds no
   * Console_Link (Req 19.10). The caller returns the address only where `allowedConsoleLink`
   * accepts it (Req 19.6).
   */
  consoleLink?(target: ConsoleLinkTarget): string | undefined;
  /**
   * Reads the stepped Activity_Values of the Cloud_Connection with the Cloud_Connection's
   * credentials (hall-polish Req 26.5, 26.10). Present exactly where the Capability_Set includes
   * an activity feature of `ACTIVITY_FEATURES`; the Inventory_Service calls it once per
   * Activity_Interval while that is above 0. A failure resolves to an `AdapterFailure`, after
   * which the Inventory_Service keeps the last values (Req 26.13).
   */
  readActivity?(): Promise<AdapterResult<ActivityRead>>;
}

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

// The typed views are raw entities, so a raw report holds them without conversion, and each fits
// the ComputeItems view that Extension code reads.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type RawHostIsRawEntity = ExpectTrue<RawHost extends RawEntity ? true : false>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type RawVmIsRawEntity = ExpectTrue<RawVm extends RawEntity ? true : false>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type RawEntityFitsComputeEntity = ExpectTrue<RawEntity extends ComputeEntity ? true : false>;
// The reports, events, and results are data.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type InventoryResultIsJson = ExpectTrue<IsJson<AdapterResult<RawInventory>>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ChangeEventIsJson = ExpectTrue<IsJson<ChangeEvent>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type TopologyItemIsJson = ExpectTrue<IsJson<TopologyItem>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ReadResultIsJson = ExpectTrue<IsJson<AdapterResult<ReadResult>>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type AuthResultIsJson = ExpectTrue<IsJson<AuthResult>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SignInDescriptorIsJson = ExpectTrue<IsJson<CloudSignInDescriptor>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ActivityReadIsJson = ExpectTrue<IsJson<AdapterResult<ActivityRead>>>;
// Every Activity_Value field is named in ACTIVITY_VALUE_FIELDS.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ActivityFieldsComplete = ExpectTrue<
  keyof ActivityValues extends ActivityValueField ? true : false
>;
