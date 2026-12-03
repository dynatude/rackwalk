// The problems that hall-model records for Administrators; the administration spec shows them.
// Every record names the keys concerned and carries a problem text. The problem text and every
// other field never hold a credential value: a Secret_Reference is named, never resolved.
import type { SecretReference } from "./connection.js";
import type { ProductionAdapterType } from "./extension.js";
import type { HealthSignalInput } from "./health.js";
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  ItemKey,
  KindName,
  LinkKey,
  ProviderId,
  RackId,
} from "./keys.js";
import type { LayoutDefinitionEntry } from "./layout.js";

/** The fields that every recorded problem has. */
export interface RecordedProblemBase {
  connectionId: ConnectionId;
  /** A human-readable description of the problem, without any credential value. */
  problem: string;
}

/** A Layout_Definition entry that references an entity absent from the Inventory (Req 3.16). */
export interface LayoutIdentifierUnmatched extends RecordedProblemBase {
  kind: "layout-identifier-unmatched";
  dataHall: DataHallId;
  /** The entry, whose `providerId` and `equipmentKind` are the unmatched identifier. */
  entry: LayoutDefinitionEntry;
}

/** Why the Layout_Mapper skipped a Layout_Definition entry (Req 3.17, 3.31). */
export type LayoutEntrySkipReason =
  | "row-outside-allowed-rows"
  | "rack-kind-mismatch"
  | "slots-beyond-rack"
  | "overlaps-other-entry";

/** A Layout_Definition entry that the Layout_Mapper skipped (Req 3.17, 3.31). */
export interface LayoutEntrySkipped extends RecordedProblemBase {
  kind: "layout-entry-skipped";
  dataHall: DataHallId;
  /** The entity whose Equipment the entry places. */
  entityKey: EntityKey;
  entry: LayoutDefinitionEntry;
  reason: LayoutEntrySkipReason;
}

/** Why the Inventory_Service skipped a Component (Req 9.15). */
export type ComponentSkipReason =
  | "no-entity"
  | "more-than-one-entity"
  | "equipment-kind-not-listed";

/** A Component that a Cloud_Adapter reported or a Topology_Definition added, skipped (Req 9.15). */
export interface ComponentSkipped extends RecordedProblemBase {
  kind: "component-skipped";
  componentKey: ComponentKey;
  componentKind: KindName;
  /** The entities that the report names for the Component; empty when it names none. */
  entityKeys: EntityKey[];
  reason: ComponentSkipReason;
}

/** Why the Inventory_Service skipped a Link (Req 9.16). */
export type LinkSkipReason =
  | "component-absent"
  | "component-kind-not-listed"
  | "self-connection"
  | "different-data-halls";

/** A Link that a Cloud_Adapter reported or a Topology_Definition added, skipped (Req 9.16). */
export interface LinkSkipped extends RecordedProblemBase {
  kind: "link-skipped";
  linkKey: LinkKey;
  linkKind: KindName;
  /** The two Components that the report names. */
  endpoints: [ComponentKey, ComponentKey];
  reason: LinkSkipReason;
}

/**
 * Why the Inventory_Service skipped a membership in a group entity (Req 9.24).
 * `member-absent`: the Inventory does not hold the member, because the member was skipped or a
 * Topology_Definition membership names an item that the Inventory no longer holds.
 */
export type MembershipSkipReason =
  | "member-absent"
  | "member-kind-not-allowed"
  | "group-entity-absent"
  | "group-entity-kind-mismatch";

/** A membership that a Cloud_Adapter reported or a Topology_Definition added, skipped (Req 9.24). */
export interface MembershipSkipped extends RecordedProblemBase {
  kind: "membership-skipped";
  /** The member, an Equipment item given by its entity's key. */
  memberKey: ItemKey;
  groupEntityKey: EntityKey;
  reason: MembershipSkipReason;
}

/**
 * Why the Inventory_Service skipped a pair Association_Kind relationship (Req 9.32).
 * `more-than-one-other-end`: the holder reported more than one relationship of an Association_Kind
 * that allows at most one, such as a VM that names two Hosts; each of them is skipped (design
 * choice 14).
 */
export type PairAssociationSkipReason =
  | "holder-absent"
  | "holder-kind-not-allowed"
  | "other-end-absent"
  | "other-end-kind-not-allowed"
  | "more-than-one-other-end";

/** A pair Association_Kind relationship that a Cloud_Adapter reported, skipped (Req 9.32). */
export interface PairAssociationSkipped extends RecordedProblemBase {
  kind: "pair-association-skipped";
  associationKind: KindName;
  /** The holder's key first; an Equipment item is given by its entity's key. */
  keys: [ItemKey, ItemKey];
  reason: PairAssociationSkipReason;
}

/**
 * An item skipped because its provider identifier repeats one already in the Cloud_Connection's
 * Inventory, so a key never names two items (Req 2.7).
 */
export interface DuplicateProviderIdSkipped extends RecordedProblemBase {
  kind: "duplicate-provider-id-skipped";
  /** The key that the kept item and the skipped item share. */
  key: ItemKey;
  providerId: ProviderId;
  /** The kind of the skipped item. */
  itemKind: KindName;
}

/** An item whose input Health_Signals matched no Health_Rule, so it is Unknown (Req 4.10). */
export interface UnmatchedHealthSignals extends RecordedProblemBase {
  kind: "unmatched-health-signals";
  itemKey: ItemKey;
  itemKind: KindName;
  /** The unmatched input values, each with the key of the item for which it was reported. */
  values: HealthSignalInput[];
}

/** An error of a Cloud_Connection that marks it Unavailable (Req 1.4, 1.15, 1.16, 1.23). */
export interface CloudConnectionError extends RecordedProblemBase {
  kind: "connection-error";
  cause: "authentication" | "secret-reference";
  /**
   * For `secret-reference`: the Secret_Reference that could not be read, by the environment
   * variable or secret store entry it names, never the credential value.
   */
  secretReference?: SecretReference;
}

/**
 * Data of a Cloud_Connection that is or may be incomplete, as the Cloud_Adapter recorded it with
 * the most recent full read (administration Req 1.18, 2.25; generic-resources Req 4.6, 4.7; design
 * choice 17). The record stands until a full read no longer carries it.
 */
export interface IncompleteData extends RecordedProblemBase {
  kind: "incomplete-data";
  /** The kind whose items may be incomplete, where the Cloud_Adapter's record names one. */
  itemKind?: KindName;
  /** The Region whose items may be incomplete, where the Cloud_Adapter's record names one. */
  region?: string;
}

/**
 * A Topology_Definition entry in effect that the Cloud_Adapter's report superseded, as the most
 * recent full read found it (administration Req 5.13; administration design choice 15). An
 * entity, Component, or Link entry is superseded by a reported item with its key; a membership
 * entry by reported memberships of its member in its Association_Kind. The entry stays in the
 * Topology_Definition, and the record stands until a full read no longer supersedes it.
 */
export interface TopologyEntrySuperseded extends RecordedProblemBase {
  kind: "topology-entry-superseded";
  /** The Data_Hall whose Topology_Definition holds the entry. */
  dataHall: DataHallId;
  /** What the entry adds. */
  entryCategory: "entity" | "component" | "link" | "membership";
  /**
   * The key of the superseded entry; for a membership, the key of its member, an Equipment item
   * given by its entity's key.
   */
  key: ItemKey;
  /** For a membership: its Association_Kind. */
  associationKind?: KindName;
  /** For a membership: the key of its group entity. */
  groupEntityKey?: EntityKey;
}

/**
 * An address that a Provider_Support built as the Console_Link of an item outside the rules of
 * hall-polish Requirement 19, criterion 6, so that the Rackwalk_Backend returned no Console_Link
 * for the item. The record does not hold the address: an address outside the rules can carry a
 * user name, a password, or a query that the builder should not have put there, so only its
 * scheme and host are kept, where it parses as a URL. One record stands per item kind of a
 * Cloud_Connection, for the most recent such address, with the count of such addresses.
 */
export interface ConsoleLinkRefused extends RecordedProblemBase {
  kind: "console-link-refused";
  /** The entity or Component whose Console_Link was asked for, the most recent one. */
  itemKey: EntityKey | ComponentKey;
  /** The kind whose Provider_Support built the address. */
  itemKind: KindName;
  adapterType: ProductionAdapterType;
  /** The Region of the item, against which the AWS Region host is checked. */
  region: string;
  /** The scheme of the address, such as `http:`, where it parses as a URL. */
  scheme?: string;
  /** The host name of the address, where it parses as a URL. */
  host?: string;
  /** How many addresses outside the rules the builder of this kind has returned. */
  count: number;
  /** When the most recent one was returned, in epoch milliseconds. */
  at: number;
}

/**
 * The one-time re-placement of a Data_Hall whose stored Layout the Layout_Mapper placed before the
 * Middle_Out_Order (hall-polish Req 24.5, 24.6; design choice 24): within each Rack, the Equipment
 * items that no Layout_Definition entry places were placed again in the Middle_Out_Order. No
 * Equipment item changed its Rack, and no Rack its Row or position. The record is information for
 * Administrators, not a fault, and stands for as long as the backend runs.
 */
export interface LayoutRePlaced extends RecordedProblemBase {
  kind: "layout-re-placed";
  dataHall: DataHallId;
  /** How many Equipment items took other Rack_Slots in their own Racks. */
  moved: number;
  /**
   * The Racks re-placed because their Rack_Slot count in the Previous_Layout differs from the
   * count in effect for their Rack_Kind (hall-polish Req 24.5, 40.3), in Row and then Rack position
   * order, each with the old and the new count. Absent where no Rack's count changed.
   */
  slotCountChanges?: LayoutSlotCountChange[];
}

/** One Rack whose Rack_Slot count changed, as a `layout-re-placed` record names it. */
export interface LayoutSlotCountChange {
  rackId: RackId;
  /** The Rack_Slot count of the Rack in the Previous_Layout. */
  previousSlotCount: number;
  /** The Rack_Slot count in effect for the Rack's Rack_Kind. */
  slotCount: number;
}

/**
 * A read of the Activity_Values of a Cloud_Connection that failed (hall-polish Req 26.13). The
 * Inventory_Service keeps the last Activity_Values and leaves the Unavailable mark and the
 * failing-reads state of the Cloud_Connection_Status as they are, because activity is not
 * Inventory. One record stands per Cloud_Connection, for the most recent failure, with the count of
 * the failed reads since the last successful one, until the next successful read.
 */
export interface ActivityReadFailed extends RecordedProblemBase {
  kind: "activity-read-failed";
  /** How the provider answered the most recent failed read. */
  outcome: "authentication-error" | "provider-error" | "rate-limited";
  /** How many reads failed in a row since the last successful one. */
  failures: number;
  /** When the most recent failed read returned, in epoch milliseconds. */
  at: number;
}

/** Every problem that hall-model records for Administrators, and administration's additions. */
export type RecordedProblem =
  | LayoutIdentifierUnmatched
  | LayoutEntrySkipped
  | ComponentSkipped
  | LinkSkipped
  | MembershipSkipped
  | PairAssociationSkipped
  | DuplicateProviderIdSkipped
  | UnmatchedHealthSignals
  | CloudConnectionError
  | IncompleteData
  | TopologyEntrySuperseded;
