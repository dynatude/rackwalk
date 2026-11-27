// The Capability_Set of a Cloud_Adapter (design.md, Components and Interfaces, "Cloud_Adapter").
//
// A Capability_Set states what the provider can do for one Cloud_Connection, not what a User may
// do. It is a set of feature identifiers: `change-events`, which no Extension declares, and every
// feature that an Extension_Declaration declares, such as `network-interfaces` (Req 9.9). The
// Compute_Extension declares the features below (design choice 16), and the feature of each of its
// Operations is the Operation's name. An Operation that an Extension declares is in a
// Capability_Set exactly when the feature to which its declaration assigns it is.
import type { ExpectTrue, IsJson } from "./json.js";
import type { FeatureId } from "./keys.js";

/**
 * The features that a Cloud_Adapter supports, each listed once (Req 1.2, 1.3, 1.12, 9.28). An array
 * rather than a Set, so that it travels as JSON with the Layout and state of a Data_Hall (Req 8.6).
 */
export type CapabilitySet = readonly FeatureId[];

/**
 * The Cloud_Adapter emits Change_Events (Req 1.13, 5.2). It is the one feature that no Extension
 * declares.
 */
export const CHANGE_EVENTS_FEATURE = "change-events" as "change-events" & FeatureId;

const COMPUTE_FEATURE_LITERALS = {
  /** The Cloud_Adapter reports VMs (Req 2.2). */
  virtualMachines: "virtual-machines",
  /** The provider exposes Hosts, so the Cloud_Adapter reports them (Req 2.3, 2.4). */
  hosts: "hosts",
  /** The Cloud_Adapter reports the Maintenance_Mode status of each Host (Req 2.5). */
  hostMaintenance: "host-maintenance",
  powerOn: "Power_On",
  powerOff: "Power_Off",
  forcePowerOff: "Force_Power_Off",
  reboot: "Reboot",
  suspend: "Suspend",
  resume: "Resume",
  enterMaintenance: "Enter_Maintenance",
  exitMaintenance: "Exit_Maintenance",
} as const;

/** Each feature of the Compute_Extension as a FeatureId that keeps its literal value. */
type ComputeFeatures = {
  readonly [K in keyof typeof COMPUTE_FEATURE_LITERALS]: (typeof COMPUTE_FEATURE_LITERALS)[K] &
    FeatureId;
};

/**
 * The Capability_Set features that the Compute_Extension declares: virtual machines, Hosts, Host
 * maintenance, and one for each of its Operations. No Capability_Set holds any of them while the
 * Compute_Extension is disabled (Req 9.35).
 */
export const COMPUTE_FEATURES = COMPUTE_FEATURE_LITERALS as ComputeFeatures;

/** The identifier of a feature of the Compute_Extension. */
export type ComputeFeatureId = ComputeFeatures[keyof ComputeFeatures];

/** Every feature of the Compute_Extension, each once, in the order of `COMPUTE_FEATURES`. */
export const COMPUTE_FEATURE_IDS: readonly ComputeFeatureId[] = Object.values(COMPUTE_FEATURES);

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type CapabilitySetIsJson = ExpectTrue<IsJson<CapabilitySet>>;
