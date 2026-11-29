// The conditions of the Generic_Extension's default Health_Rules (design.md, "The Health_Rule
// conditions"). Each reads the item's own Health_Signal `status`. A Generic_Resource with no
// `status`, or with a value that none of them matches, matches no default rule, so the
// Health_Aggregator assigns it Unknown (Req 3.2 to 3.4).
import { type HealthCondition, type HealthStatus, STATUS_SIGNAL } from "@rackwalk/contract";

/** A condition that holds when the item's own Health_Signal `status` has the given value. */
function statusIs(status: HealthStatus): HealthCondition {
  return ({ own }) => own[STATUS_SIGNAL] === status;
}

/** The condition functions that the declaration's `healthRules` name. */
export const GENERIC_CONDITIONS = {
  statusFault: statusIs("fault"),
  statusWarning: statusIs("warning"),
  statusOk: statusIs("ok"),
} satisfies Record<string, HealthCondition>;
