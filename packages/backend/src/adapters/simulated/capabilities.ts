// The Capability_Set of the Simulated_Adapter (design.md, "Simulated_Adapter" and "Cloud_Adapter";
// Req 1.12, 1.14, 9.35). A pure function, no I/O.
//
// The Simulated_Adapter's Capability_Set holds:
// - Change_Events, the one feature that no Extension declares (Req 1.12, 1.13);
// - every feature of each enabled Extension whose declaration has a simulation definition, the
//   features that its Operations and pair Association_Kinds name included, so the Compute_Extension
//   brings `virtual-machines`, `hosts`, `host-maintenance`, and the feature of each of its
//   Operations (Req 1.12). An Operation is in the Capability_Set exactly when the feature to which
//   its declaration assigns it is (shared glossary, "Capability_Set");
// - without `hosts` while the hide-Hosts setting is enabled, because the Simulated_Adapter then
//   exposes no Host and no Hosting_Association (Req 1.14), and a Cloud_Adapter exposes Hosts exactly
//   when its Capability_Set includes `hosts` (design choice 16);
// - without the activity features `vm-activity` and `interface-activity` while the
//   Activity_Interval is 0, because the Simulated_Adapter then reads no Activity_Values
//   (hall-polish Req 26.5). An absent Activity_Interval is the default of 60 seconds, so the
//   features are in while the Extensions that declare them are enabled;
// - minus each item that the Backend_Configuration removes for the Cloud_Connection (Req 1.12).
//
// The registry holds the enabled Extensions only, so a feature that only a disabled Extension
// declares never enters (Req 9.35). Rules where the requirements leave a choice open:
// - A feature that an Extension with a simulation definition declares enters even where an enabled
//   Extension without one declares it too, because the Simulated_Adapter generates the first
//   Extension's items for it; a feature that only Extensions without a simulation definition
//   declare does not enter.
// - A removal matches a Capability_Set item by its identifier, exact and case-sensitive. A removal
//   that names no item of the Capability_Set removes nothing. An Operation leaves the
//   Capability_Set with the feature it is assigned to; the feature of each Compute_Extension
//   Operation is the Operation's name, so removing `Reboot` removes the Operation Reboot.
// - The result lists each item once: Change_Events first, then the features in the order of the
//   registry's declarations and of each declaration's features.
import {
  ACTIVITY_FEATURE_IDS,
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  COMPUTE_FEATURES,
  type FeatureId,
  type OperationName,
} from "@rackwalk/contract";
import type { ExtensionRegistry } from "../../extensions/registry.js";

/** The parts of a Cloud_Connection that decide the Simulated_Adapter's Capability_Set. */
export interface SimulatedCapabilityConnection {
  /**
   * The Simulated_Adapter settings; `hideHosts` absent or false means the Hosts are exposed, and
   * `activityInterval` (milliseconds) absent means the default of 60 seconds.
   */
  readonly simSettings?:
    | {
        readonly hideHosts?: boolean | undefined;
        readonly activityInterval?: number | undefined;
      }
    | undefined;
  /** The Capability_Set items that the Backend_Configuration removes (Req 1.12). */
  readonly capabilityRemovals: readonly FeatureId[];
}

/**
 * The Capability_Set of the Simulated_Adapter for one Cloud_Connection (Req 1.12, 1.14, 9.35).
 *
 * @param registry The Extension_Registry, which holds the enabled Extensions only.
 * @param connection The Cloud_Connection's hide-Hosts setting and Capability_Set removals.
 */
export function simulatedCapabilitySet(
  registry: Pick<ExtensionRegistry, "declarations">,
  connection: SimulatedCapabilityConnection,
): CapabilitySet {
  const removed = new Set<FeatureId>(connection.capabilityRemovals);
  if (connection.simSettings?.hideHosts === true) {
    removed.add(COMPUTE_FEATURES.hosts);
  }
  if (connection.simSettings?.activityInterval === 0) {
    for (const id of ACTIVITY_FEATURE_IDS) {
      removed.add(id);
    }
  }
  const items = new Set<FeatureId>([CHANGE_EVENTS_FEATURE]);
  for (const declaration of registry.declarations) {
    if (declaration.declaration.simulation === undefined) {
      continue;
    }
    for (const feature of declaration.features) {
      items.add(feature);
    }
  }
  return Object.freeze([...items].filter((item) => !removed.has(item)));
}

/**
 * The Operations in a Capability_Set: those that the enabled declarations assign to a feature that
 * the Capability_Set includes, each once, in the order of the Capability_Set's features.
 */
export function capabilitySetOperations(
  registry: Pick<ExtensionRegistry, "feature">,
  capabilitySet: CapabilitySet,
): readonly OperationName[] {
  const operations = new Set<OperationName>();
  for (const id of capabilitySet) {
    for (const operation of registry.feature(id)?.operations ?? []) {
      operations.add(operation);
    }
  }
  return [...operations];
}
