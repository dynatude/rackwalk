// The Extension model of the shared contract (design.md, Data Models, "Extension_Declaration").
//
// Each Extension is a code module compiled into the build (`ExtensionModule`). The module holds
// the `ExtensionDeclaration`, which states the Extension's kinds, fields, settings, Operations, and
// features as data, and the code that the declaration names: the condition functions of its
// default Health_Rules, the generator of its simulation definition, and one Provider_Support per
// Production_Adapter type. The declaration holds no functions, so the Extension_Registry can
// validate it and tests can generate it. `ExtensionDeclarationPublic` is the part that Rackwalk_
// Clients receive with the Data_Hall list (Req 8.23). Compile-time checks at the end of this file
// keep both free of functions.
//
// Kind names are unique across all kinds of all categories (Req 9.3). A declaration may name the
// kinds of other enabled Extensions, such as the kinds of the Compute_Extension (Req 9.4).
import type { IncompleteRead } from "./adapter.js";
import type { HealthState } from "./health.js";
import type {
  AvailabilityZone,
  FieldScalar,
  FieldValue,
  FieldValues,
  Region,
} from "./inventory.js";
import type { ExpectTrue, IsJson } from "./json.js";
import type {
  FeatureId,
  HealthRuleId,
  ItemKey,
  KindName,
  OperationName,
  ProviderId,
} from "./keys.js";
import type { ErrorCategory } from "./operations.js";
import type { TextForm } from "./text-forms.js";

// ---------------------------------------------------------------------------------------------
// Fields, Health_Signals, and placement values
// ---------------------------------------------------------------------------------------------

/** The type of the value of a declared field or Health_Signal: one scalar or a list of scalars. */
export type FieldValueType =
  | "string"
  | "number"
  | "boolean"
  | "string-list"
  | "number-list"
  | "boolean-list";

/** A field that an Extension_Declaration declares for an entity kind, Component_Kind, or Link_Kind. */
export interface FieldDecl {
  /** The key of the field in the `fields` of each item of the kind; unique within the kind. */
  name: string;
  /** The label that Rackwalk_Clients show with the field's value (Req 8.23). */
  label: string;
  /** The type that the Topology_Parser and the published topology schema check values against. */
  valueType: FieldValueType;
  /**
   * The mark for display: Rackwalk_Clients show the label and value on Front_Panels, Rear_Panels,
   * and tooltips without the User opening the details (Req 9.22). Absent means unmarked.
   */
  forDisplay?: boolean;
  /**
   * The mark as a search field: the field is one of the search fields that the declaration names
   * for the kind (Req 8.15, 8.24, 9.22). Absent means unmarked.
   */
  searchField?: boolean;
  /**
   * The text form that every value of the field is written in, such as `mac-address` (network-
   * topology Req 10.11). Allowed on `string` and `string-list` fields only; on a list, each value
   * is in the form. The Topology_Parser and the published topology schema reject a value in
   * another form, and the Cloud_Adapters and simulation generator of the Extension give values in
   * the form, so one search term finds a value from any source. Absent means any text.
   */
  textForm?: TextForm;
  /**
   * The Capability_Set feature under which the field is declared: a Cloud_Adapter reports the
   * field only where its Capability_Set includes the feature, such as the Activity_Values under
   * `vm-activity` (hall-polish Req 26.3, 26.4). The Rackwalk_Client draws what reads the field,
   * such as an activity Quantity_Gauge, only then (Req 26.17). Absent: the field is reported with
   * its kind.
   */
  feature?: FeatureId;
}

/** A Health_Signal that a Cloud_Adapter reports for each item of a kind (Req 9.9). */
export interface HealthSignalDecl {
  /** The name of the Health_Signal, unique within the kind. */
  name: string;
  valueType: FieldValueType;
}

/** The face of Equipment on which the Components of a Component_Kind appear. */
export type PanelFace = "front" | "rear";

/**
 * The Rows in which the Layout_Mapper places the Equipment of an Equipment_Kind whose entity
 * belongs to no single Availability_Zone (design choice 10; Req 3.27, 3.28):
 * `rows-without-availability-zone` places it in a Row that holds no Availability_Zone, and
 * `rows-of-availability-zones` places it in a Row of one of the Data_Hall's Availability_Zones.
 */
export const ROW_PLACEMENTS = [
  "rows-without-availability-zone",
  "rows-of-availability-zones",
] as const;

export type RowPlacement = (typeof ROW_PLACEMENTS)[number];

/** The row placement of an Equipment_Kind that declares none (design choice 10). */
export const DEFAULT_ROW_PLACEMENT = "rows-without-availability-zone" satisfies RowPlacement;

/**
 * Where the Racks of a Rack_Kind stand in a Row among the Racks whose positions neither the
 * Previous_Layout nor the Layout_Definition gives: first, in the middle, or last (Req 3.32 to 3.34).
 * The Compute_Extension declares the middle for Host_Rack and VM_Rack (Req 3.36). Any other value
 * aborts startup (Req 9.23).
 */
export const RACK_POSITIONS = ["first", "middle", "last"] as const;

export type RackPosition = (typeof RACK_POSITIONS)[number];

/** The position of a Rack_Kind that declares none (Req 3.33). */
export const DEFAULT_RACK_POSITION = "last" satisfies RackPosition;

/**
 * The route of the Links of a Link_Kind through the Cable_Trays (Req 8.23; hall-view Req 10,
 * criteria 7 and 8). `overhead-trays`: from one Component up into the Cable_Tray above its Row,
 * along the Cable_Trays (through those between Rows when the two Rows differ) to the Cable_Tray
 * above the other Component's Row, and down to the other Component.
 */
export type LinkRoute = "overhead-trays";

// ---------------------------------------------------------------------------------------------
// Related Health_Signal inputs (Req 4.17 to 4.20)
// ---------------------------------------------------------------------------------------------
// The inputs are the own Health_Signals of the related Hall_Items, never their Health_States, and
// an Equipment item stands for the entity it represents. The Health_Aggregator leaves out the
// Health_Signals of a Host's VMs and their Components from the inputs of a Host's Components.

/** The related inputs of the Health_Rules of a Link_Kind (Req 4.17). */
export interface LinkKindHealthInputs {
  /** Take the own Health_Signals of the two Components that each Link connects. */
  connectedComponents?: boolean;
}

/** The related inputs of the Health_Rules of a Component_Kind (Req 4.18). */
export interface ComponentKindHealthInputs {
  /** Take the own Health_Signals of the Hall_Items that Links of these Link_Kinds relate to each Component. */
  linkKinds?: KindName[];
  /**
   * Take the own Health_Signals of the Hall_Items that these Association_Kinds relate to each
   * Component. None of them may be declared as membership in a group entity (Req 9.37).
   */
  associationKinds?: KindName[];
}

/** The related inputs of the Health_Rules of an entity kind (Req 4.19, 4.20). */
export interface EntityKindHealthInputs {
  /** Take the own Health_Signals of each entity's Components of these Component_Kinds. */
  componentKinds?: KindName[];
  /** Also take those of the Hall_Items that Links of these Link_Kinds relate to those Components. */
  linkKinds?: KindName[];
  /**
   * Also take those of the Hall_Items that these Association_Kinds relate to those Components.
   * None of them may be declared as membership in a group entity (Req 9.37).
   */
  associationKinds?: KindName[];
  /** For a group entity kind: take the own Health_Signals of the members of each group entity. */
  members?: boolean;
  /**
   * With `members`: take only the members that these membership Association_Kinds of the group
   * entity kind relate to the group entity. Absent: the members of every such Association_Kind.
   */
  memberAssociationKinds?: KindName[];
}

// ---------------------------------------------------------------------------------------------
// Kind declarations
// ---------------------------------------------------------------------------------------------

/** A kind of Inventory entity, such as Switch or Network. */
export interface EntityKindDecl {
  name: KindName;
  fields: FieldDecl[];
  healthSignals: HealthSignalDecl[];
  healthInputs?: EntityKindHealthInputs;
}

/** A kind of Equipment that represents the entities of one entity kind, such as Switch_Equipment. */
export interface EquipmentKindDecl {
  name: KindName;
  /** The entity kind whose entities this Equipment_Kind represents, one Equipment item per entity. */
  entityKind: KindName;
  /** The number of consecutive Rack_Slots that each Equipment item occupies (Req 3.24, 9.8). */
  height: number;
  /** The Rack_Kinds that may hold this Equipment; each of them lists this Equipment_Kind (Req 9.5). */
  rackKinds: KindName[];
  /** The appearance identifier that Rackwalk_Clients draw (Req 8.23). */
  appearanceId: string;
  /** Absent means `rows-without-availability-zone` (design choice 10). */
  rowPlacement?: RowPlacement;
  /**
   * The no-data opt-out (Req 4.22): an Equipment item whose entity received no input Health_Signal
   * within the Staleness_Threshold does not count toward the Health_State of its Rack. The entity
   * and the Equipment item still show Unknown. Absent means the item counts.
   */
  noDataOptOut?: boolean;
}

/** A kind of Rack, such as Network_Rack. */
export interface RackKindDecl {
  name: KindName;
  /**
   * The number of Rack_Slots, 1 to 48 (Req 9.6). A value that the Layout_Definition or the
   * Backend_Configuration sets takes precedence (Req 3.22, 3.29).
   */
  declaredSlotCount: number;
  /** The Equipment_Kinds that the Rack_Slots hold; each of them lists this Rack_Kind (Req 9.5). */
  equipmentKinds: KindName[];
  /** Absent means `last` (Req 3.33). */
  position?: RackPosition;
  /** The Overview_Map appearance identifier (Req 8.23). */
  overviewAppearanceId: string;
}

/** A kind of Component, such as Network_Port. */
export interface ComponentKindDecl {
  name: KindName;
  /** The Equipment_Kinds whose entities the Components belong to (Req 9.13, 9.15). */
  equipmentKinds: KindName[];
  panelFace: PanelFace;
  /** Whether each Component's Health_State counts toward the Health_State of its Equipment (Req 4.4, 4.5, 4.14). */
  countsTowardEquipment: boolean;
  /**
   * The no-data opt-out (Req 4.21), for a kind that counts toward its Equipment: a Component that
   * received no input Health_Signal within the Staleness_Threshold does not count. The Component
   * still shows Unknown. Absent means the Component counts.
   */
  noDataOptOut?: boolean;
  fields: FieldDecl[];
  healthSignals: HealthSignalDecl[];
  healthInputs?: ComponentKindHealthInputs;
  /** The appearance identifier that Rackwalk_Clients draw (Req 8.23). */
  appearanceId: string;
}

/** A kind of Link, such as Network_Cable. */
export interface LinkKindDecl {
  name: KindName;
  /** The Component_Kinds that the Links connect (Req 9.14, 9.16). */
  componentKinds: KindName[];
  route: LinkRoute;
  fields: FieldDecl[];
  healthSignals: HealthSignalDecl[];
  healthInputs?: LinkKindHealthInputs;
  /** The appearance identifier that Rackwalk_Clients draw (Req 8.23). */
  appearanceId: string;
}

/**
 * An Association_Kind declared as membership in a group entity, such as Network_Membership
 * (Req 9.21, 9.24). Every two members of one group entity are related; memberships travel per
 * member, in each member's `groupEntities`.
 */
export interface MembershipAssociationKindDecl {
  name: KindName;
  /** The entity kind of the group entities, such as Network. */
  membershipGroupEntityKind: KindName;
  /** The Equipment_Kinds, Component_Kinds, and Link_Kinds whose Hall_Items may be members. */
  memberKinds: KindName[];
  holderKinds?: never;
  otherEndKinds?: never;
  feature?: never;
  atMostOneOtherEnd?: never;
}

/**
 * A pair Association_Kind: each relationship relates one holder to one other end, and the holder
 * carries the relationship in its `pairAssociations` (Req 8.21, 9.32). The Compute_Extension's
 * Hosting_Association is one, with the VM_Server as holder, the Host_Server as the other end, and
 * at most one other end per holder (design choice 14).
 */
export interface PairAssociationKindDecl {
  name: KindName;
  /**
   * The kinds allowed at the holder end: Equipment_Kinds, whose entity holds the relationship, and
   * Component_Kinds. Host_Server or VM_Server may be one: every entity carries `pairAssociations`.
   */
  holderKinds: KindName[];
  /** The kinds allowed at the other end: Equipment_Kinds, Component_Kinds, and Link_Kinds. */
  otherEndKinds: KindName[];
  /** The Capability_Set feature that the Association_Kind belongs to. */
  feature: FeatureId;
  /**
   * Each holder relates to at most one Hall_Item through the Association_Kind, as each VM has at
   * most one Hosting_Association. Where a holder reports more, the Inventory_Service skips every
   * relationship of the Association_Kind that the holder reports and records them (design choice
   * 14). Absent means a holder may relate to any number of Hall_Items.
   */
  atMostOneOtherEnd?: boolean;
  membershipGroupEntityKind?: never;
  memberKinds?: never;
}

export type AssociationKindDecl = MembershipAssociationKindDecl | PairAssociationKindDecl;

// ---------------------------------------------------------------------------------------------
// Default Health_Rules and settings
// ---------------------------------------------------------------------------------------------

/**
 * A default Health_Rule (Req 4.13). The Health_Aggregator evaluates the default Health_Rules of a
 * kind after the configured Health_Rules, in the order of the declaration's `healthRules`, and
 * assigns the `result` of the first rule whose condition holds (Req 4.12).
 */
export interface DefaultHealthRuleDecl {
  /** The identifier that a HealthReason records (Req 4.11). */
  id: HealthRuleId;
  /** The entity kinds, Component_Kinds, or Link_Kinds of this declaration that the rule applies to (design choice 9). */
  kinds: KindName[];
  /** The name of the condition function in the module's `conditions`. */
  condition: string;
  result: HealthState;
  /** The names of this declaration's settings that the condition reads (Req 9.27). */
  settings?: string[];
  /**
   * A plain summary of the rule, 1 to 80 characters, that a notification shows as its reason
   * (hall-polish Req 11.14). A summary outside that length is a startup fault.
   */
  summary?: string;
}

/** The shortest and longest Health_Rule summary (hall-polish Req 11.14). */
export const HEALTH_RULE_SUMMARY_MIN_LENGTH = 1;
export const HEALTH_RULE_SUMMARY_MAX_LENGTH = 80;

/** A numeric setting of the Extension, read from the Backend_Configuration (Req 9.25, 9.26). */
export interface SettingDecl {
  /** The key of the setting in the Backend_Configuration's settings for this Extension. */
  name: string;
  /** The allowed range, both ends included. */
  min: number;
  max: number;
  /** The value where the Backend_Configuration sets none. */
  default: number;
}

// ---------------------------------------------------------------------------------------------
// Operations (vm-operations Req 3, criterion 17)
// ---------------------------------------------------------------------------------------------

/**
 * The validity table of an Operation that an Extension declares. The state of the target is the
 * value of the target's field that the table names.
 */
export interface OperationValidityTable {
  /** The field of the target whose value is the target's state. */
  stateField: string;
  /** The states of the target from which the Operation is valid. */
  validFrom: FieldScalar[];
  /** The expected resulting state of the target. */
  expectedResult: FieldScalar;
  /** For a target of a Component_Kind: a state of the target's entity that the table also names. */
  entityState?: EntityStateRequirement;
}

/** The states of the target's entity from which an Operation on a Component is valid. */
export interface EntityStateRequirement {
  /**
   * The state of the target's entity: the name of a field that the declaration of the entity's
   * kind declares, such as `powerState` for a VM or `maintenanceMode` for a Host.
   */
  field: string;
  validFrom: FieldScalar[];
}

/** The parts that every Operation declaration has. */
export interface OperationDeclCommon {
  name: OperationName;
  /** The kind of the target: an entity kind or a Component_Kind. */
  targetKind: KindName;
  validity: OperationValidityTable;
  /**
   * The value of the target's state while the Operation is Submitted or In_Progress. Absent only
   * for the Compute_Extension's Host Operations, which have no pending overlay (vm-operations
   * Req 3.17, 5.15; design choice 2).
   */
  pendingValue?: FieldScalar;
  /** The Capability_Set feature that the Operation is assigned to (vm-operations Req 3.26). */
  feature: FeatureId;
}

/** The confirmation parts of a Disruptive_Operation (vm-operations Req 4, criteria 5 and 9). */
export interface DisruptiveOperationParts {
  disruptive: true;
  /** Whether the Confirmation_Dialog requires the User to type the exact name of the target. */
  requiresTypedName: boolean;
  /**
   * The statement of the expected impact that the Confirmation_Dialog shows, as a template:
   * `{target.<field>}` stands for a field of the target, `{entity.<field>}` for a field of the
   * target's entity where the target kind is a Component_Kind, and `{groupEntities}` for the names
   * of the Group_Entities of which the target is a member.
   */
  impactStatement: string;
}

/** An Operation that is no Disruptive_Operation runs without a Confirmation_Dialog. */
export interface NonDisruptiveOperationParts {
  disruptive: false;
  requiresTypedName?: never;
  /**
   * An optional statement of the expected impact, as a template of the same form as a
   * Disruptive_Operation's. It is kept and validated, so the declaration stays complete if the
   * Operation becomes disruptive, though no Confirmation_Dialog shows it (network-topology
   * Req 8.3; design choice 9; decisions item 21).
   */
  impactStatement?: string;
}

export type OperationConfirmation = DisruptiveOperationParts | NonDisruptiveOperationParts;

/** An Operation that an Extension declares, such as Connect_Interface. */
export type OperationDecl = OperationDeclCommon &
  OperationConfirmation & {
    /**
     * For a target of a Component_Kind: the Operations on the target's entity with which this
     * Operation conflicts (vm-operations Req 3.17).
     */
    conflictsWith?: OperationName[];
  };

// ---------------------------------------------------------------------------------------------
// Capability_Set features and Topology_Definition entries
// ---------------------------------------------------------------------------------------------

/**
 * A Capability_Set feature that the Extension declares, with the kinds and Operations assigned to
 * it (Req 9.9). Each Operation and each pair Association_Kind also names its feature, and that
 * feature lists it here.
 */
export interface FeatureDecl {
  id: FeatureId;
  /**
   * The entity kinds, Component_Kinds, Link_Kinds, and Association_Kinds whose items and
   * relationships a Cloud_Adapter reports under the feature. A kind may belong to several features.
   */
  kinds: KindName[];
  /** The Operations that are in a Capability_Set exactly when the feature is. */
  operations: OperationName[];
}

/** A declared field of a kind that a Topology_Definition entry may give. */
export interface TopologyEntryField {
  name: string;
  /** Whether every entry gives the field. Absent means an entry may leave it out. */
  required?: boolean;
}

/** A kind whose items Administrators may add through Topology_Definitions (administration Req 5.2). */
export interface TopologyEntryDecl {
  /** An entity kind, Component_Kind, Link_Kind, or membership Association_Kind of this declaration. */
  kind: KindName;
  /**
   * The declared fields of the kind that an entry may give. A declared field that this list leaves
   * out is cloud-adapter-only: only a Cloud_Adapter reports it. Empty for a membership
   * Association_Kind.
   */
  fields: TopologyEntryField[];
}

// ---------------------------------------------------------------------------------------------
// Simulation definition (data)
// ---------------------------------------------------------------------------------------------

/** A count that the Simulated_Adapter settings configure for the Extension (Req 1.26, 1.28). */
export interface SimulationCountDecl {
  /** The key of the count in the Simulated_Adapter settings for this Extension. */
  name: string;
  /** The allowed range of whole numbers, both ends included. */
  min: number;
  max: number;
  /** The count where the settings leave it unset. */
  default: number;
}

/**
 * The Health_Signal values that the Simulated_Adapter sets on a generated item of one kind for a
 * fault (Req 1.8; design choices 11 and 12). At least one of `degraded` and `critical` is given.
 */
export interface SimulationFaultDecl {
  /** An entity kind, Component_Kind, or Link_Kind of this declaration. */
  kind: KindName;
  /** Values that the default Health_Rules map to Degraded, by Health_Signal name. */
  degraded?: Record<string, FieldValue>;
  /** Values that the default Health_Rules map to Critical, by Health_Signal name. */
  critical?: Record<string, FieldValue>;
  /**
   * For a Component_Kind with `critical` values: the Link_Kinds along which those values also
   * apply. When the fault pool applies the critical values to a Component, it applies them to each
   * Component that a Link of a named Link_Kind connects to that Component as well, and recovery
   * restores the prior Health_Signals of every Component it touched. The `degraded` values never
   * spread (network-topology Req 11.16; design choice 8, which amends hall-model design choice 12).
   */
  criticalSpreadsAlong?: KindName[];
}

/**
 * The data of a simulation definition (Req 1.26 to 1.28; decisions.md item 42). The generator and
 * the data change of each Operation are code, in the module's `simulation`.
 */
export interface SimulationDefinition {
  counts: SimulationCountDecl[];
  faults: SimulationFaultDecl[];
}

// ---------------------------------------------------------------------------------------------
// The Extension_Declaration
// ---------------------------------------------------------------------------------------------

/** The declaration of one Extension, as data (design.md, Data Models, "Extension_Declaration"). */
export interface ExtensionDeclaration {
  /** The Extension's name, which Backend_Configuration settings and startup faults use. */
  name: string;
  enabledByDefault: boolean;
  entityKinds: EntityKindDecl[];
  equipmentKinds: EquipmentKindDecl[];
  rackKinds: RackKindDecl[];
  componentKinds: ComponentKindDecl[];
  linkKinds: LinkKindDecl[];
  associationKinds: AssociationKindDecl[];
  /** The default Health_Rules of this declaration's kinds, in evaluation order. */
  healthRules: DefaultHealthRuleDecl[];
  settings: SettingDecl[];
  operations: OperationDecl[];
  capabilityFeatures: FeatureDecl[];
  topologyEntries: TopologyEntryDecl[];
  /**
   * The fallback kind, an entity kind of this declaration: a Cloud_Adapter reports under it every
   * resource that it reads for the kind and reports as nothing else (Req 9.29). At most one among
   * the enabled declarations (Req 9.30).
   */
  fallbackKind?: KindName;
  /** Absent means the Extension gets no simulated data (decisions.md item 42). */
  simulation?: SimulationDefinition;
  /**
   * The name of the Extension's View_Layer. Absent for an Extension without Components and Links,
   * which has nothing to turn off (decisions.md item 64).
   */
  viewLayer?: string;
}

// ---------------------------------------------------------------------------------------------
// The public parts (Req 8.23)
// ---------------------------------------------------------------------------------------------
// The Extension_Registry projects each enabled declaration to these types. `features` lists the
// Capability_Set features to which the declaration assigns the kind.

export type FieldDeclPublic = Pick<
  FieldDecl,
  "name" | "label" | "forDisplay" | "searchField" | "feature"
>;

export interface EntityKindPublic {
  name: KindName;
  fields: FieldDeclPublic[];
  features: FeatureId[];
}

export type EquipmentKindPublic = Pick<EquipmentKindDecl, "name" | "height" | "appearanceId">;

export type RackKindPublic = Pick<RackKindDecl, "name" | "overviewAppearanceId">;

export interface ComponentKindPublic
  extends Pick<ComponentKindDecl, "name" | "panelFace" | "countsTowardEquipment" | "appearanceId"> {
  fields: FieldDeclPublic[];
  features: FeatureId[];
}

export interface LinkKindPublic extends Pick<LinkKindDecl, "name" | "route" | "appearanceId"> {
  fields: FieldDeclPublic[];
  features: FeatureId[];
}

export interface AssociationKindPublic {
  name: KindName;
  /** Present exactly for an Association_Kind declared as membership in a group entity. */
  membershipGroupEntityKind?: KindName;
  /**
   * For a membership Association_Kind: the kinds of the records that may be members, each listed
   * Component_Kind and Link_Kind and, for each listed Equipment_Kind, the entity kind it represents.
   */
  memberRecordKinds?: KindName[];
  features: FeatureId[];
}

export type OperationPublic = OperationDeclCommon & OperationConfirmation;

/** The parts of one enabled Extension_Declaration that Rackwalk_Clients receive (Req 8.23). */
export interface ExtensionDeclarationPublic {
  name: string;
  entityKinds: EntityKindPublic[];
  equipmentKinds: EquipmentKindPublic[];
  rackKinds: RackKindPublic[];
  componentKinds: ComponentKindPublic[];
  linkKinds: LinkKindPublic[];
  associationKinds: AssociationKindPublic[];
  viewLayer?: string;
  operations: OperationPublic[];
  /**
   * The summaries of the Health_Rules that apply to this Extension's kinds, by Health_Rule
   * identifier: the default rules of this Extension and the configured rules that list a kind of
   * this Extension (hall-polish Req 11.15). Absent where no such rule has a summary.
   */
  healthRuleSummaries?: Record<string, string>;
}

// ---------------------------------------------------------------------------------------------
// Raw items that Extension code reports
// ---------------------------------------------------------------------------------------------
// The shapes of the normalized Inventory items with provider identifiers in place of keys and
// without receipt times (design.md, Data Models, "Inventory"). The Inventory_Service keys them,
// stamps each Health_Signal with its receipt time, and validates their structure.

/** A Health_Signal value as reported, before the Inventory_Service stamps its receipt time. */
export interface RawHealthSignal {
  name: string;
  value: FieldValue;
}

/**
 * A Host, a VM, or an Extension entity as reported (Req 2.2 to 2.6, 2.9, 9.12): one shape for every
 * kind (design choice 14). The typed views `RawHost` and `RawVm` in adapter.ts fix the fields of the
 * kinds of the Compute_Extension.
 */
export interface RawEntity<F extends FieldValues = FieldValues> {
  providerId: ProviderId;
  kind: KindName;
  name: string;
  region: string;
  /**
   * For a kind that an Equipment_Kind represents: the Availability_Zone, or "none". Always an
   * Availability_Zone for a Host or a VM.
   */
  availabilityZone?: string | "none";
  /** The entity's Health_Signals, with `status` among them for a Host or VM (Req 2.9). */
  healthSignals: RawHealthSignal[];
  fields: F;
  /** The group entities of which the entity's Equipment item is a member. */
  groupEntities?: ProviderId[];
  /**
   * Per pair Association_Kind that the entity holds, the provider identifiers of the other ends,
   * such as the one Host of a VM under `Hosting_Association` (Req 2.3).
   */
  pairAssociations?: Record<KindName, ProviderId[]>;
}

/** A Component as reported (Req 9.20). */
export interface RawComponent {
  providerId: ProviderId;
  kind: KindName;
  name: string;
  /** The provider identifier of the entity that the Component belongs to. */
  entityProviderId: ProviderId;
  healthSignals: RawHealthSignal[];
  fields: Record<string, FieldValue>;
  groupEntities?: ProviderId[];
  pairAssociations?: Record<KindName, ProviderId[]>;
}

/** A Link as reported (Req 9.20). */
export interface RawLink {
  providerId: ProviderId;
  kind: KindName;
  /** The provider identifiers of the two Components that the Link connects. */
  endpoints: [ProviderId, ProviderId];
  healthSignals: RawHealthSignal[];
  fields: Record<string, FieldValue>;
  groupEntities?: ProviderId[];
}

/**
 * A resource read for the fallback kind, with the provider's name for its type. The fallback-kind
 * classifier makes it an entity of the fallback kind unless it is reported as something else or
 * its type is excluded (Req 9.29, 9.31).
 */
export interface RawFallbackResource {
  providerId: ProviderId;
  /** The type of the resource, as the provider names it. */
  providerType: string;
  name: string;
  region: string;
  availabilityZone?: string | "none";
  healthSignals: RawHealthSignal[];
  fields: Record<string, FieldValue>;
}

/**
 * Relationships of a Host or VM that Extension code reports apart from the Host or VM, which the
 * Cloud_Adapter itself reports. The Cloud_Adapter folds them into the Host's or VM's report.
 */
export interface RawComputeRelationships {
  /** The provider identifier of the Host or VM. */
  providerId: ProviderId;
  /** The group entities of which the Host's or VM's Server is a member (Req 9.21). */
  groupEntities?: ProviderId[];
  /**
   * Per pair Association_Kind of the Extension that the Host's or VM's Server holds, the provider
   * identifiers of the other ends (Req 9.32).
   */
  pairAssociations?: Record<KindName, ProviderId[]>;
}

/** The Extension items that a simulation generator or a Provider_Support reader reports. */
export interface RawExtensionItems {
  entities?: RawEntity[];
  components?: RawComponent[];
  links?: RawLink[];
  fallbackResources?: RawFallbackResource[];
  computeRelationships?: RawComputeRelationships[];
  /**
   * Records that the reported items are a partial list, or lack values such as zones that the
   * provider could not give, where neither fails the read (generic-resources Req 4.6, 4.7; design
   * choice 4). A reader that throws reports nothing here. Absent where the read is complete.
   */
  incompleteReads?: IncompleteRead[];
}

/**
 * A Host or VM of a ComputeItems view. Its kind tells the two apart, and a VM's
 * `pairAssociations.Hosting_Association` names the Host that runs it, where one is reported.
 */
export type ComputeEntity = Pick<
  RawEntity,
  "providerId" | "kind" | "name" | "region" | "availabilityZone" | "pairAssociations"
>;

/**
 * The Regions, Availability_Zones, Hosts, and VMs that the Cloud_Adapter reports for a
 * Cloud_Connection, which Extension code reads to attach its items. Hidden Hosts are left out
 * (Req 1.14). Any of the lists may be empty: a Cloud_Connection may have no Host and no VM
 * (design choice 15), and none while the Compute_Extension is disabled (design choice 16).
 */
export interface ComputeItems {
  regions: readonly Region[];
  availabilityZones: readonly AvailabilityZone[];
  /** The Hosts and VMs, told apart by their kind (`COMPUTE_KINDS`). */
  entities: readonly ComputeEntity[];
}

/**
 * The Availability_Zone of a resource: the provider's zone, or, where the provider reports none,
 * one Availability_Zone named after the Region (administration Req 2.5). Every reader of every
 * Extension uses this one rule (generic-resources design choice 11).
 */
export function zoneOrRegion(regionName: string, zone: string | null | undefined): string {
  return zone !== undefined && zone !== null && zone !== "" ? zone : regionName;
}

// ---------------------------------------------------------------------------------------------
// Code that a declaration names
// ---------------------------------------------------------------------------------------------

/** The own Health_Signals of one related Hall_Item; an Equipment item is given by its entity. */
export interface RelatedHealthSignals {
  key: ItemKey;
  kind: KindName;
  signals: Readonly<Record<string, FieldValue>>;
}

/** What the condition of a default Health_Rule receives for one item. */
export interface HealthConditionInput {
  /** The item's own input Health_Signals, by name. */
  own: Readonly<Record<string, FieldValue>>;
  /**
   * The values of the item's declared fields, as the provider reports them. The rule that
   * rates a Stopped VM Healthy reads the VM's `powerState` here (Req 4.3).
   */
  fields: Readonly<FieldValues>;
  /** The own Health_Signals of each related Hall_Item that the kind's health inputs name (Req 4.17 to 4.20). */
  related: readonly RelatedHealthSignals[];
  /** The value in effect of each setting that the rule names (Req 9.25, 9.27). */
  settings: Readonly<Record<string, number>>;
}

/** The condition of a default Health_Rule: whether the rule matches the item. */
export type HealthCondition = (input: HealthConditionInput) => boolean;

/**
 * A seeded source of random numbers. The backend implements it with `pure-rand`, seeded per
 * Cloud_Connection, so the same seed gives the same numbers (Req 1.6).
 */
export interface RandomSource {
  /** A whole number drawn uniformly from `min` to `max`, both included. */
  integer(min: number, max: number): number;
  /** A number drawn uniformly from 0, included, to 1, excluded. */
  fraction(): number;
  /**
   * An independent source for one purpose, such as one Region or one kind. It depends only on this
   * source's seed and the label, not on the numbers drawn from this source, so adding draws for one
   * purpose does not shift the numbers of another.
   */
  fork(label: string): RandomSource;
}

/**
 * The Left_Out_Check of one Cloud_Connection (generic-resources Req 10.11): `true` when the
 * provider type is in the Cloud_Connection's list of types to leave out. The comparison is exact
 * and case-sensitive, with no trimming and no patterns.
 */
export type LeftOutCheck = (providerType: string) => boolean;

/** What the simulation generator of an Extension receives. */
export interface SimulationInput {
  compute: ComputeItems;
  /** The value of each declared count: configured in the Simulated_Adapter settings, else the default. */
  counts: Readonly<Record<string, number>>;
  /** The Extension's own random source. */
  random: RandomSource;
  /**
   * The Simulated_Adapter's hide-Hosts setting (hall-model Req 1.14): `true` while the
   * Cloud_Connection hides its Hosts. Absent means off.
   */
  hideHosts?: boolean;
  /**
   * The Cloud_Connection's Left_Out_Check (generic-resources Req 10.10). Absent means that
   * nothing is left out.
   */
  isLeftOut?: LeftOutCheck;
}

/** The target of a simulated Operation, as the Simulated_Adapter holds it. */
export interface SimulatedOperationTarget {
  providerId: ProviderId;
  kind: KindName;
  fields: Readonly<Record<string, FieldValue>>;
  healthSignals: readonly RawHealthSignal[];
}

/** The values that a simulated Operation changes; every value it leaves out stays as it was. */
export interface SimulatedItemChange {
  fields?: Record<string, FieldValue>;
  healthSignals?: RawHealthSignal[];
}

/** The data change of one declared Operation on the Simulated_Adapter (Req 1.27), which vm-operations runs. */
export interface SimulatedOperationChange {
  operation: OperationName;
  /** The change that a successful run makes to the target. */
  apply(target: SimulatedOperationTarget): SimulatedItemChange;
  /** Changes to other items that a successful run also makes, applied after the target's. */
  applyRelated?(target: SimulatedOperationTarget): SimulatedRelatedChange[];
}

/** A change that a successful simulated Operation makes to an item other than its target. */
export interface SimulatedRelatedChange extends SimulatedItemChange {
  /** The provider identifier of the item to change; an item the world does not report is skipped. */
  providerId: ProviderId;
}

/** The code of a simulation definition. */
export interface SimulationGenerator {
  /**
   * Generates the Extension's entities, Components, Links, relationships, and fallback-kind
   * resources, drawing every random choice from `input.random` (Req 1.6, 1.26).
   */
  generate(input: SimulationInput): RawExtensionItems;
  /** The data change of each Operation that the declaration declares. */
  operationChanges: SimulatedOperationChange[];
}

/** The type of a Production_Adapter: one per supported provider. */
export type ProductionAdapterType = "aws" | "azure";

/** Whether the provider permits a Cloud_Identity to run one Operation on one target. */
export type OperationPermission = "Permitted" | "Refused" | "Unknown";

/** The target of an Operation that an Extension declares. */
export interface OperationTarget {
  kind: KindName;
  providerId: ProviderId;
  /** For a Component: the provider identifier of the Component's entity. */
  entityProviderId?: ProviderId;
  /** The target's current field values. */
  fields: Readonly<Record<string, FieldValue>>;
}

/**
 * The item whose Console_Link a Provider_Support builds: an entity or a Component, by its kind,
 * provider identifier, and Region (hall-polish Req 19.5). The builder makes no provider request.
 */
export interface ConsoleLinkTarget {
  kind: KindName;
  providerId: ProviderId;
  /** For a Component: the provider identifier of the Component's entity. */
  entityProviderId?: ProviderId;
  /** The name of the item's Region. */
  region: string;
}

/** What a Provider_Support reader receives. */
export interface ProviderReadContext<Client> {
  /**
   * A provider client that the Production_Adapter built with the Cloud_Connection's credentials,
   * for read requests only (administration Req 2.7). The Provider_Support never sees a credential.
   */
  client: Client;
  compute: ComputeItems;
  /**
   * The Cloud_Connection's Left_Out_Check (generic-resources Req 10.10). Absent means that
   * nothing is left out.
   */
  isLeftOut?: LeftOutCheck;
}

/** What a Provider_Support Operation and its permission check receive. */
export interface ProviderOperationContext<Client> {
  /**
   * A provider client that the Production_Adapter built with the credentials of the requesting
   * User's Cloud_Identity, never the Cloud_Connection's (administration Req 2.8; vm-operations
   * Req 6.1). The Provider_Support never sees a credential.
   */
  client: Client;
  target: OperationTarget;
  /**
   * Called by an entry that waits for completion, such as the Azure entries, when the provider
   * accepts the request. Where an entry never calls it, the resolution of `run` is the
   * acknowledgement (vm-operations Req 5.13; design choice 3). Absent in permission checks.
   */
  accepted?(requestId?: string): void;
}

/** The result of an Operation request that the provider accepted. */
export interface ProviderOperationResult {
  /** The provider's request identifier, where it returns one (administration Req 2.12). */
  requestId?: string;
  /**
   * What the provider reported for the Operation's requests: `completed` where it reported that
   * they completed, `accepted` where it reported only that it accepted them (administration
   * Req 2.18; vm-operations Req 5.19). Absent where the Provider_Support states neither.
   */
  completion?: "accepted" | "completed";
}

/**
 * How a Production_Adapter reads the items of some of the Extension's kinds. A failed read
 * rejects, and the Production_Adapter classifies the provider error.
 */
export interface ProviderKindReader<Client> {
  /** The entity kinds, Component_Kinds, Link_Kinds, and Association_Kinds that the reader reports. */
  kinds: KindName[];
  /** Where given, the reader's kinds count toward the coverage of these features only. */
  features?: FeatureId[];
  read(context: ProviderReadContext<Client>): Promise<RawExtensionItems>;
}

/** How a Production_Adapter carries out one Operation and checks the permission for it. */
export interface ProviderOperationSupport<Client> {
  operation: OperationName;
  /** Sends the Operation to the provider; a refused or failed request rejects. */
  run(context: ProviderOperationContext<Client>): Promise<ProviderOperationResult>;
  /** Absent where the provider cannot answer: the Operation_Permission is then Unknown. */
  checkPermission?(context: ProviderOperationContext<Client>): Promise<OperationPermission>;
}

/**
 * The error with which a Provider_Support Operation entry refuses an Operation itself, before it
 * sends anything to the provider, such as a Connect_Interface whose earlier traffic rules are not
 * recorded (network-topology Req 8.15). Each Production_Adapter's operation-error classifier
 * passes `category` and `message` through unchanged, so `message` must be safe to show the User:
 * it names no credential, token, or provider message.
 */
export class ProviderOperationError extends Error {
  override readonly name: string = "ProviderOperationError";
  /** The Error_Category under which the Operation fails. */
  readonly category: ErrorCategory;
  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.category = category;
  }
}

/**
 * The part of an Extension's module written for one Production_Adapter (Req 9.28). It covers a
 * feature to which the declaration assigns kinds or Operations when its readers report every kind
 * and its Operations include every Operation that the declaration assigns to the feature. It
 * covers a feature to which the declaration assigns no kind and no Operation only where it lists
 * the feature in `features` (administration design choice 13). `Client` is the provider client
 * type of the Production_Adapter; the methods take it bivariantly, so a
 * `ProviderSupport<AwsClient>` is a `ProviderSupport`.
 */
export interface ProviderSupport<Client = unknown> {
  readers: ProviderKindReader<Client>[];
  operations: ProviderOperationSupport<Client>[];
  /**
   * The features with no kind and no Operation that the Provider_Support claims, such as
   * `host-maintenance` for a provider that exposes Hosts. Listing a feature that has kinds or
   * Operations changes nothing: such a feature is covered by the readers and Operations alone.
   */
  features?: FeatureId[];
  /**
   * Builds the address of the target at the provider's console, or undefined where the kind has
   * no Console_Link (hall-polish Req 19.5, 19.7 to 19.9). Pure: no provider request. The backend
   * returns the address only where `allowedConsoleLink` accepts it (Req 19.6).
   */
  consoleLink?(target: ConsoleLinkTarget): string | undefined;
}

/** An Extension's code module as compiled into the build. */
export interface ExtensionModule {
  declaration: ExtensionDeclaration;
  /** The condition functions that the declaration's default Health_Rules name, by name. */
  conditions: Readonly<Record<string, HealthCondition>>;
  /** The code of the simulation definition; present exactly when the declaration has one. */
  simulation?: SimulationGenerator;
  /** One Provider_Support per Production_Adapter type that supports the Extension. */
  providerSupports: Partial<Record<ProductionAdapterType, ProviderSupport>>;
}

// ---------------------------------------------------------------------------------------------
// Compile-time checks: these fail to compile when a function enters the declaration or the
// public parts at any depth.
// ---------------------------------------------------------------------------------------------

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type DeclarationIsData = ExpectTrue<IsJson<ExtensionDeclaration>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type PublicPartsAreJson = ExpectTrue<IsJson<ExtensionDeclarationPublic>>;
