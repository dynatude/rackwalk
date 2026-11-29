// What the AWS and Azure VM Operation entries share (administration design.md, design choice 16;
// Req 2.3, 2.16): the names of the six VM Operations that both Production_Adapters carry out, and
// the errors that an entry raises itself, before any request reaches the provider. An error that
// the provider answers with is passed on unchanged, so that the Operation_Service classifies it.
import type { FieldValue, OperationName } from "@rackwalk/contract";

/** The VM Operations of the table of Req 2, by the names that vm-operations declares. */
export const PRODUCTION_VM_OPERATIONS = {
  powerOn: "Power_On" as OperationName,
  powerOff: "Power_Off" as OperationName,
  forcePowerOff: "Force_Power_Off" as OperationName,
  reboot: "Reboot" as OperationName,
  suspend: "Suspend" as OperationName,
  resume: "Resume" as OperationName,
} as const;

/** The name of one VM Operation of the table of Req 2. */
export type ProductionVmOperation = keyof typeof PRODUCTION_VM_OPERATIONS;

/**
 * Force_Power_Off was requested for a Suspended VM: both providers power off a suspended VM only
 * after it is resumed, so the entry sends no request (Req 2.16).
 */
export class SuspendedPowerOffError extends Error {
  override readonly name = "SuspendedPowerOffError";
  constructor() {
    super("The provider powers off a suspended VM only after the VM is resumed.");
  }
}

/** The target of a VM Operation names no VM of the provider; the entry sends no request. */
export class InvalidVmTargetError extends Error {
  override readonly name = "InvalidVmTargetError";
  constructor(provider: "AWS" | "Azure") {
    super(`The target of the Operation is no ${provider} VM.`);
  }
}

/**
 * The credentials handed to `operationClientFor` are no Cloud_Identity credentials of the provider
 * (vm-operations Req 6.1); no request is sent, and the failure is classified as Authentication.
 */
export class OperationCredentialsError extends Error {
  override readonly name = "OperationCredentialsError";
  constructor(provider: "AWS" | "Azure") {
    super(`The Cloud_Identity holds no ${provider} sign-in credentials.`);
  }
}

/** Whether the target's current Power_State field is Suspended. */
export function isSuspended(fields: Readonly<Record<string, FieldValue>>): boolean {
  return fields.powerState === "Suspended";
}
