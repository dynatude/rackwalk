/**
 * The status of an EC2 instance (administration Req 2.19; hall-model Req 2.9). Pure: the inputs are
 * the strings that EC2 `DescribeInstanceStatus` returns, so this file imports no SDK.
 *
 * The table of Requirement 2 for AWS:
 * - fault where a status check of the instance reports impaired (the instance check, the system
 *   check, or the attached EBS check)
 * - warning where AWS has scheduled an event for the instance, such as a retirement or a
 *   maintenance reboot
 * - ok otherwise, a check that reports insufficient-data, initializing, or not-applicable included
 *
 * EC2 keeps an event in the list after it ends and starts its description with `[Completed]` or
 * `[Canceled]`; such an event is no longer scheduled, so it does not give warning.
 */
import type { HealthStatus } from "@rackwalk/contract";

/** One scheduled event of `InstanceStatus.Events`. */
export interface AwsScheduledEvent {
  /** `InstanceStatusEvent.Code`, such as `instance-retirement` or `system-reboot`. */
  readonly code?: string | undefined;
  /** `InstanceStatusEvent.Description`. */
  readonly description?: string | undefined;
}

/** The status inputs of one instance from `DescribeInstanceStatus`. */
export interface AwsStatusInput {
  /** `InstanceStatus.InstanceStatus.Status`. */
  readonly instanceCheck?: string | undefined;
  /** `InstanceStatus.SystemStatus.Status`. */
  readonly systemCheck?: string | undefined;
  /** `InstanceStatus.AttachedEbsStatus.Status`. */
  readonly ebsCheck?: string | undefined;
  /** `InstanceStatus.Events`. */
  readonly events?: readonly AwsScheduledEvent[] | undefined;
}

/** The status-check value that EC2 gives for a failed check. */
export const AWS_IMPAIRED = "impaired";

const ENDED_EVENT_PREFIXES = ["[Completed]", "[Canceled]"] as const;

/** Whether the event is still scheduled: EC2 marks an ended event in its description. */
export function awsEventIsScheduled(event: AwsScheduledEvent): boolean {
  const description = event.description ?? "";
  return !ENDED_EVENT_PREFIXES.some((prefix) => description.startsWith(prefix));
}

/** The status for one instance's status checks and scheduled events. */
export function awsStatus(input: AwsStatusInput): HealthStatus {
  const checks = [input.instanceCheck, input.systemCheck, input.ebsCheck];
  if (checks.some((check) => check === AWS_IMPAIRED)) return "fault";
  if ((input.events ?? []).some(awsEventIsScheduled)) return "warning";
  return "ok";
}
