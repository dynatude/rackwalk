// fast-check arbitraries for the AWS and Azure Production_Adapters (administration tasks.md,
// task 7.9; design.md, Testing Strategy and Properties 10 to 17; Req 2.5, 2.6, 2.14, 2.19, 2.23,
// 2.25).
//
// - `arbProviderInstances` gives provider instance sets for Properties 10 to 15. Each
//   `ProviderInstance` describes one machine for both providers at once: its Region (drawn from a
//   small pool, so instances share Regions often), its zone or none, whether hibernation is
//   enabled, and per provider the strings that the power-state and status mappings read. The
//   strings are the documented values most of the time and arbitrary strings, prefixed ones
//   (`PowerState/...`), and absent values the rest, so the mappings meet values of no table row.
//   `toAwsMockInstances` and `toAzureMockWorld` turn a set into the input of `mockAwsSdk` and
//   `mockAzureApis`, so a test runs it through either VM reader.
// - `arbReadOutcomes` gives sets of kinds for Property 16, each readable (with a number of items)
//   or refused, a refused one with or without the Region that the refused request reads.
// - `arbPermissionAnswers` gives the answers of one Operation's permission check for Property 17:
//   one Operation_Permission per request (Permitted, Refused, or Unknown for no answer), an empty
//   list for a check that covers no request, or `undefined` where no check is made.
import type { Instance, InstanceStatus } from "@aws-sdk/client-ec2";
import type { KindName, OperationPermission } from "@rackwalk/contract";
import fc from "fast-check";
import { AWS_HIBERNATE_REASON_CODE } from "../../../src/adapters/aws/power-state.js";
import type { AwsStatusInput } from "../../../src/adapters/aws/status.js";
import type {
  AzureAvailabilityStatus,
  AzureVirtualMachine,
} from "../../../src/adapters/azure/client.js";
import { AZURE_HIBERNATED_CODE } from "../../../src/adapters/azure/power-state.js";
import type { AzureStatusInput } from "../../../src/adapters/azure/status.js";
import type { AwsMockInstance } from "../mock-aws-client.js";
import {
  AZURE_MOCK_SUBSCRIPTION,
  type AzureMockWorld,
  azureAvailabilityId,
  azureVmId,
} from "../mock-azure-client.js";

// ---------------------------------------------------------------------------------------------
// Provider instances
// ---------------------------------------------------------------------------------------------

/** The EC2 view of one instance: the strings that `DescribeInstances` and its status give. */
export interface AwsInstanceSpec {
  readonly instanceId: string;
  /** `State.Name`. */
  readonly stateName: string | undefined;
  /** `StateReason.Code`. */
  readonly stateReasonCode: string | undefined;
  /** The `DescribeInstanceStatus` record; none where undefined. */
  readonly status: AwsStatusInput | undefined;
}

/** The ARM view of one virtual machine: the strings of its instance view and Resource Health. */
export interface AzureVmSpec {
  readonly resourceGroup: string;
  readonly name: string;
  /** The `PowerState/...` code of the instance view, or another code, or none. */
  readonly powerStateCode: string | undefined;
  /** Whether the instance view carries `HibernationState/Hibernated`. */
  readonly hibernated: boolean;
  /** The Resource Health availability status; none where undefined. */
  readonly availability: AzureStatusInput | undefined;
}

/** One machine, described for both providers. */
export interface ProviderInstance {
  readonly region: string;
  /** The provider's zone of the machine, or undefined where the provider reports none. */
  readonly zone: { readonly aws: string; readonly azure: string } | undefined;
  /** Whether the provider reports hibernation as enabled for the machine. */
  readonly hibernationEnabled: boolean;
  readonly aws: AwsInstanceSpec;
  readonly azure: AzureVmSpec;
}

/** The Regions that the instances are drawn across unless the caller gives others. */
export const PROVIDER_REGIONS: readonly string[] = [
  "eu-west-1",
  "us-east-2",
  "ap-south-1",
  "westeurope",
  "eastus",
];

/** A documented value most of the time, an arbitrary string or no value otherwise. */
function mostly<T extends string>(
  known: readonly T[],
  other: fc.Arbitrary<string> = fc.string({ maxLength: 20 }),
): fc.Arbitrary<string | undefined> {
  return fc.oneof(
    { weight: 6, arbitrary: fc.constantFrom(...known) },
    { weight: 2, arbitrary: other },
    { weight: 1, arbitrary: fc.constant(undefined) },
  );
}

const AWS_STATES = [
  "running",
  "stopped",
  "pending",
  "stopping",
  "shutting-down",
  "terminated",
] as const;

const AWS_REASONS = [
  AWS_HIBERNATE_REASON_CODE,
  "Client.UserInitiatedShutdown",
  "Client.InstanceInitiatedShutdown",
  "Server.SpotInstanceTermination",
] as const;

const AWS_CHECKS = [
  "ok",
  "impaired",
  "insufficient-data",
  "initializing",
  "not-applicable",
] as const;

const AWS_EVENT_CODES = [
  "instance-reboot",
  "system-reboot",
  "system-maintenance",
  "instance-retirement",
  "instance-stop",
] as const;

const arbAwsEvent = fc.record({
  code: mostly(AWS_EVENT_CODES),
  description: fc.oneof(
    fc.constant(undefined),
    fc.string({ maxLength: 20 }),
    fc.string({ maxLength: 20 }).map((text) => `[Completed] ${text}`),
    fc.string({ maxLength: 20 }).map((text) => `[Canceled] ${text}`),
  ),
});

const arbAwsStatus: fc.Arbitrary<AwsStatusInput | undefined> = fc.option(
  fc.record({
    instanceCheck: mostly(AWS_CHECKS),
    systemCheck: mostly(AWS_CHECKS),
    ebsCheck: mostly(AWS_CHECKS),
    events: fc.array(arbAwsEvent, { maxLength: 3 }),
  }),
  { nil: undefined, freq: 5 },
);

const AZURE_POWER_CODES = [
  "PowerState/running",
  "PowerState/stopped",
  "PowerState/deallocated",
  "PowerState/starting",
  "PowerState/stopping",
  "PowerState/deallocating",
  "PowerState/unknown",
] as const;

const AZURE_AVAILABILITY = ["Available", "Unavailable", "Degraded", "Unknown"] as const;

const AZURE_REASONS = [
  "Unplanned",
  "Planned",
  "UserInitiated",
  "User Initiated",
  "Customer Initiated",
] as const;

const arbAzureAvailability: fc.Arbitrary<AzureStatusInput | undefined> = fc.option(
  fc.record({
    availabilityState: mostly(AZURE_AVAILABILITY),
    reasonType: mostly(AZURE_REASONS),
  }),
  { nil: undefined, freq: 5 },
);

/** One instance without its identifiers, which `arbProviderInstances` gives by position. */
function arbInstanceBody(regions: readonly string[]) {
  return fc.record({
    region: fc.constantFrom(...regions),
    zoneIndex: fc.option(fc.integer({ min: 0, max: 2 }), { nil: undefined }),
    hibernationEnabled: fc.boolean(),
    stateName: mostly(AWS_STATES),
    stateReasonCode: mostly(AWS_REASONS),
    awsStatus: arbAwsStatus,
    resourceGroup: fc.constantFrom("rg-web", "rg-data", "RG-Mixed-Case"),
    powerStateCode: mostly(
      AZURE_POWER_CODES,
      fc.oneof(
        fc.string({ maxLength: 20 }),
        fc.string({ maxLength: 20 }).map((text) => `PowerState/${text}`),
      ),
    ),
    hibernated: fc.boolean(),
    availability: arbAzureAvailability,
  });
}

/**
 * Provider instance sets across Regions: with and without zones and hibernation, and with
 * documented and arbitrary power-state, reason, and status strings. Instance identifiers and
 * machine names are unique within a set.
 */
export function arbProviderInstances(
  options: {
    readonly minLength?: number;
    readonly maxLength?: number;
    readonly regions?: readonly string[];
  } = {},
): fc.Arbitrary<ProviderInstance[]> {
  const regions = options.regions ?? PROVIDER_REGIONS;
  return fc
    .array(arbInstanceBody(regions), {
      minLength: options.minLength ?? 0,
      maxLength: options.maxLength ?? 12,
    })
    .map((bodies) =>
      bodies.map(
        (body, index): ProviderInstance => ({
          region: body.region,
          zone:
            body.zoneIndex === undefined
              ? undefined
              : {
                  aws: `${body.region}${"abc"[body.zoneIndex]}`,
                  azure: String(body.zoneIndex + 1),
                },
          hibernationEnabled: body.hibernationEnabled,
          aws: {
            instanceId: `i-${index.toString(16).padStart(17, "0")}`,
            stateName: body.stateName,
            stateReasonCode: body.stateReasonCode,
            status: body.awsStatus,
          },
          azure: {
            resourceGroup: body.resourceGroup,
            name: `vm-${index}`,
            powerStateCode: body.powerStateCode,
            hibernated: body.hibernated,
            availability: body.availability,
          },
        }),
      ),
    );
}

/** The `mockAwsSdk` instances of a provider instance set. */
export function toAwsMockInstances(instances: readonly ProviderInstance[]): AwsMockInstance[] {
  return instances.map((entry) => {
    const { aws } = entry;
    // The strings are arbitrary, so they are cast to the SDK's enum types.
    const instance = {
      InstanceId: aws.instanceId,
      InstanceType: "t3.small",
      ...(aws.stateName !== undefined ? { State: { Name: aws.stateName } } : {}),
      ...(aws.stateReasonCode !== undefined ? { StateReason: { Code: aws.stateReasonCode } } : {}),
      Placement: entry.zone === undefined ? {} : { AvailabilityZone: entry.zone.aws },
      HibernationOptions: { Configured: entry.hibernationEnabled },
    } as Instance;
    const status =
      aws.status === undefined
        ? undefined
        : ({
            InstanceId: aws.instanceId,
            ...(aws.status.instanceCheck !== undefined
              ? { InstanceStatus: { Status: aws.status.instanceCheck } }
              : {}),
            ...(aws.status.systemCheck !== undefined
              ? { SystemStatus: { Status: aws.status.systemCheck } }
              : {}),
            ...(aws.status.ebsCheck !== undefined
              ? { AttachedEbsStatus: { Status: aws.status.ebsCheck } }
              : {}),
            Events: (aws.status.events ?? []).map((event) => ({
              ...(event.code !== undefined ? { Code: event.code } : {}),
              ...(event.description !== undefined ? { Description: event.description } : {}),
            })),
          } as InstanceStatus);
    return {
      region: entry.region,
      instance,
      ...(status !== undefined ? { status } : {}),
    };
  });
}

/** The ARM resource identifier of a provider instance's virtual machine. */
export function azureInstanceId(
  instance: ProviderInstance,
  subscriptionId: string = AZURE_MOCK_SUBSCRIPTION,
): string {
  return azureVmId(instance.azure.resourceGroup, instance.azure.name, subscriptionId);
}

/** The `mockAzureApis` world of a provider instance set. */
export function toAzureMockWorld(
  instances: readonly ProviderInstance[],
  subscriptionId: string = AZURE_MOCK_SUBSCRIPTION,
): AzureMockWorld {
  const vms: AzureVirtualMachine[] = [];
  const statuses: AzureAvailabilityStatus[] = [];
  for (const entry of instances) {
    const { azure } = entry;
    const id = azureInstanceId(entry, subscriptionId);
    const codes = [
      "ProvisioningState/succeeded",
      ...(azure.powerStateCode !== undefined ? [azure.powerStateCode] : []),
      ...(azure.hibernated ? [AZURE_HIBERNATED_CODE] : []),
    ];
    vms.push({
      id,
      name: azure.name,
      location: entry.region,
      ...(entry.zone !== undefined ? { zones: [entry.zone.azure] } : {}),
      hardwareProfile: { vmSize: "Standard_B2s" },
      additionalCapabilities: { hibernationEnabled: entry.hibernationEnabled },
      instanceView: { statuses: codes.map((code) => ({ code })) },
    });
    if (azure.availability !== undefined) {
      statuses.push({ id: azureAvailabilityId(id), properties: { ...azure.availability } });
    }
  }
  return { vms, statuses };
}

// ---------------------------------------------------------------------------------------------
// Read outcomes
// ---------------------------------------------------------------------------------------------

/** The outcome of the read of one kind. */
export type ReadOutcome =
  | { readonly kind: KindName; readonly outcome: "readable"; readonly itemCount: number }
  | {
      readonly kind: KindName;
      readonly outcome: "refused";
      /** The Region that the refused request reads, where it reads one Region. */
      readonly region?: string;
    };

/**
 * Sets of readable and refused kinds, with unique kind names (`ReadKind_0`, `ReadKind_1`, ...),
 * each refused one with or without a Region.
 */
export function arbReadOutcomes(
  options: { readonly maxKinds?: number; readonly regions?: readonly string[] } = {},
): fc.Arbitrary<ReadOutcome[]> {
  const regions = options.regions ?? PROVIDER_REGIONS;
  const outcome = fc.oneof(
    fc.record({ outcome: fc.constant("readable" as const), itemCount: fc.nat({ max: 3 }) }),
    fc.record({
      outcome: fc.constant("refused" as const),
      region: fc.option(fc.constantFrom(...regions), { nil: undefined }),
    }),
  );
  return fc.array(outcome, { minLength: 1, maxLength: options.maxKinds ?? 6 }).map((outcomes) =>
    outcomes.map((entry, index): ReadOutcome => {
      const kind = `ReadKind_${index}` as KindName;
      if (entry.outcome === "readable") {
        return { kind, outcome: "readable", itemCount: entry.itemCount };
      }
      return entry.region === undefined
        ? { kind, outcome: "refused" }
        : { kind, outcome: "refused", region: entry.region };
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Permission answers
// ---------------------------------------------------------------------------------------------

/** The answer of the provider's permission check for one request; Unknown is no answer. */
export const arbPermissionAnswer: fc.Arbitrary<OperationPermission> = fc.constantFrom(
  "Permitted",
  "Refused",
  "Unknown",
);

/**
 * The answers of one Operation's permission check: one per request, an empty list for a check
 * that covers no request, or `undefined` where no check is made. About half of the lists answer
 * Permitted to every request, so the all-permitted case is common.
 */
export function arbPermissionAnswers(
  options: { readonly maxRequests?: number } = {},
): fc.Arbitrary<readonly OperationPermission[] | undefined> {
  const maxLength = options.maxRequests ?? 4;
  return fc.oneof(
    { weight: 1, arbitrary: fc.constant(undefined) },
    {
      weight: 4,
      arbitrary: fc.array(fc.constant<OperationPermission>("Permitted"), {
        minLength: 1,
        maxLength,
      }),
    },
    { weight: 4, arbitrary: fc.array(arbPermissionAnswer, { maxLength }) },
  );
}
