// The rules that the vm-operations requirements state only for named Operations of the
// Compute_Extension (vm-operations design choice 1). The Compute Operations are ordinary
// `OperationDecl`s; these rules are hard-coded by name instead of being declared flags, so the
// Extension model stays unchanged. `decideOperationRequest` and `offerOperation` call them.
import { COMPUTE_FEATURES } from "./capability.js";
import { COMPUTE_KINDS } from "./inventory.js";
import type { FeatureId, KindName, OperationName } from "./keys.js";

/** Force_Power_Off: never blocked by Component Operations, preempts everything on the VM. */
export const FORCE_POWER_OFF = COMPUTE_FEATURES.forcePowerOff as string as OperationName;

/** Suspend: valid only for a VM that the Cloud_Adapter reports as one that can be suspended. */
export const SUSPEND = COMPUTE_FEATURES.suspend as string as OperationName;

/** The Host Operations, which need `host-maintenance` in the Capability_Set (Req 3.11). */
export const HOST_OPERATIONS: readonly OperationName[] = [
  COMPUTE_FEATURES.enterMaintenance as string as OperationName,
  COMPUTE_FEATURES.exitMaintenance as string as OperationName,
];

/** The VM field that states whether the VM can be suspended (hall-model Req 2.2). */
export const CAN_SUSPEND_FIELD = "canSuspend";

/** Whether an Operation is Force_Power_Off (Req 3.8, 3.12, 3.23, 3.24). */
export function isForcePowerOff(operation: OperationName): boolean {
  return operation === FORCE_POWER_OFF;
}

/** Whether an Operation needs a VM that can be suspended (Req 3.27). */
export function needsSuspendable(operation: OperationName): boolean {
  return operation === SUSPEND;
}

/** The features that an Operation needs in the Capability_Set beyond its own (Req 3.11). */
export function extraFeaturesOf(operation: OperationName): readonly FeatureId[] {
  return HOST_OPERATIONS.includes(operation) ? [COMPUTE_FEATURES.hostMaintenance] : [];
}

/** Whether a target kind is the VM kind, whose same-target blocking follows Req 3.8 and 3.9. */
export function isVmKind(kind: KindName): boolean {
  return kind === COMPUTE_KINDS.vm;
}
