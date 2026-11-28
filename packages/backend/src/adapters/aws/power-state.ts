/**
 * The Power_State of an EC2 instance (administration Req 2.6, 2.15, 2.20). Pure: the inputs are the
 * strings that EC2 `DescribeInstances` returns, so this file imports no SDK.
 *
 * The table of Requirement 2 for AWS:
 * - running → Running
 * - stopped with hibernation as the reason that AWS gives for the stop → Suspended
 * - stopped otherwise → Stopped
 * - pending, stopping, shutting-down → Pending
 * - every other value, an absent one included → Unknown (Req 2.6)
 * - terminated → no VM (`awsInstanceIsVm`)
 *
 * EC2 gives the state as `Instance.State.Name` and the reason as `Instance.StateReason.Code`; a stop
 * through hibernation has the reason code `Client.UserInitiatedHibernate`. The names are matched
 * exactly as EC2 documents them, so any other string is a state that matches no Power_State.
 */
import type { PowerState } from "@rackwalk/contract";

/** The `StateReason.Code` that EC2 gives for an instance stopped through hibernation. */
export const AWS_HIBERNATE_REASON_CODE = "Client.UserInitiatedHibernate";

/** The EC2 instance states that the table maps to Pending. */
const AWS_PENDING_STATES: ReadonlySet<string> = new Set(["pending", "stopping", "shutting-down"]);

/** Whether EC2 reports an instance in this state as a VM: a terminated instance is no VM. */
export function awsInstanceIsVm(stateName: string | undefined): boolean {
  return stateName !== "terminated";
}

/**
 * The Power_State for an EC2 instance state and state reason code. Total: every input maps to
 * exactly one Power_State. A terminated instance maps to Unknown here, and `awsInstanceIsVm`
 * keeps it out of the Inventory.
 */
export function awsPowerState(
  stateName: string | undefined,
  stateReasonCode: string | undefined,
): PowerState {
  if (stateName === "running") return "Running";
  if (stateName === "stopped") {
    return stateReasonCode === AWS_HIBERNATE_REASON_CODE ? "Suspended" : "Stopped";
  }
  if (stateName !== undefined && AWS_PENDING_STATES.has(stateName)) return "Pending";
  return "Unknown";
}
