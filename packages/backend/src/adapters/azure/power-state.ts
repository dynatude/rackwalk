/**
 * The Power_State of an Azure virtual machine (administration Req 2.6, 2.15, 2.20). Pure: the
 * inputs are the status codes of the instance view that Azure Resource Manager returns, so this file
 * imports no SDK.
 *
 * The table of Requirement 2 for Azure:
 * - PowerState/running → Running
 * - PowerState/deallocated and hibernated → Suspended
 * - PowerState/stopped, and PowerState/deallocated without hibernation → Stopped
 * - PowerState/starting, PowerState/stopping, PowerState/deallocating → Pending
 * - every other code, PowerState/unknown and an absent code included → Unknown (Req 2.6)
 *
 * The instance view gives the power state as the status code `PowerState/<state>` and a hibernated
 * virtual machine with the further status code `HibernationState/Hibernated`. The codes are matched
 * exactly as Azure documents them.
 */
import type { PowerState } from "@rackwalk/contract";

/** The prefix of the instance view status code that carries the power state. */
export const AZURE_POWER_STATE_PREFIX = "PowerState/";

/** The instance view status code of a hibernated virtual machine. */
export const AZURE_HIBERNATED_CODE = "HibernationState/Hibernated";

const AZURE_PENDING_CODES: ReadonlySet<string> = new Set([
  "PowerState/starting",
  "PowerState/stopping",
  "PowerState/deallocating",
]);

/** The power-state code and the hibernation state read from the instance view status codes. */
export interface AzureInstanceViewState {
  readonly powerStateCode: string | undefined;
  readonly hibernated: boolean;
}

/** Picks the power-state code and the hibernation state out of the instance view status codes. */
export function azureInstanceViewState(
  statusCodes: readonly (string | undefined)[],
): AzureInstanceViewState {
  const powerStateCode = statusCodes.find((code) => code?.startsWith(AZURE_POWER_STATE_PREFIX));
  return {
    powerStateCode,
    hibernated: statusCodes.includes(AZURE_HIBERNATED_CODE),
  };
}

/**
 * The Power_State for an ARM power-state code and the hibernation state. Total: every input maps to
 * exactly one Power_State.
 */
export function azurePowerState(
  powerStateCode: string | undefined,
  hibernated: boolean,
): PowerState {
  if (powerStateCode === "PowerState/running") return "Running";
  if (powerStateCode === "PowerState/deallocated") return hibernated ? "Suspended" : "Stopped";
  if (powerStateCode === "PowerState/stopped") return "Stopped";
  if (powerStateCode !== undefined && AZURE_PENDING_CODES.has(powerStateCode)) return "Pending";
  return "Unknown";
}
