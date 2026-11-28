/**
 * The status of an Azure virtual machine (administration Req 2.19; hall-model Req 2.9). Pure: the
 * inputs are the strings of the Azure Resource Health availability status, so this file imports no
 * SDK.
 *
 * The table of Requirement 2 for Azure:
 * - fault where Resource Health reports the virtual machine as Unavailable for a reason other than
 *   an action of the customer, a missing reason type included
 * - warning where it reports Degraded
 * - ok otherwise: Available, Unknown (an undetermined status), an absent status, and Unavailable
 *   through an action of the customer
 *
 * Resource Health gives `properties.availabilityState` and `properties.reasonType`. It names a
 * customer action `UserInitiated`, and some API versions and portal texts write it as
 * `User Initiated` or `Customer Initiated`; the reason type is compared without case, spaces, or
 * punctuation so every spelling counts.
 */
import type { HealthStatus } from "@rackwalk/contract";

/** The Resource Health availability status of one virtual machine. */
export interface AzureStatusInput {
  /** `AvailabilityStatus.properties.availabilityState`: Available, Unavailable, Degraded, Unknown. */
  readonly availabilityState?: string | undefined;
  /** `AvailabilityStatus.properties.reasonType`, such as Unplanned, Planned, or UserInitiated. */
  readonly reasonType?: string | undefined;
}

const CUSTOMER_REASON_TYPES: ReadonlySet<string> = new Set(["userinitiated", "customerinitiated"]);

/** Whether the reason type names an action of the customer. */
export function azureReasonIsCustomerAction(reasonType: string | undefined): boolean {
  if (reasonType === undefined) return false;
  return CUSTOMER_REASON_TYPES.has(reasonType.toLowerCase().replace(/[^a-z]/g, ""));
}

/** The status for one virtual machine's Resource Health availability status. */
export function azureStatus(input: AzureStatusInput): HealthStatus {
  if (input.availabilityState === "Unavailable") {
    return azureReasonIsCustomerAction(input.reasonType) ? "ok" : "fault";
  }
  if (input.availabilityState === "Degraded") return "warning";
  return "ok";
}
