// The AWS provider client (administration design.md, "ProductionAdapter (backend)" and design
// choices 12 and 18; administration Req 2.2, 2.7, 2.24, 2.25).
//
// `AwsClient` implements `ProviderClient` over EC2 and is the `ProviderReadContext.client` of the
// AWS Provider_Supports. It is built from the Cloud_Connection's `CredentialSource` and sends read
// requests only (Req 2.7): the type of its EC2 sender admits the eight read commands below and no
// other, so no request through it can change a resource. Operations and permission checks use a
// client built from the User's Cloud_Identity, never this one (Req 2.8; design choice 12).
//
// Credentials. The Cloud_Connection holds an IAM access key (`accessKeyId`, `secretAccessKey`,
// optional `sessionToken`) or a role to assume (`roleArn`), never both (design choice 18). The
// client reads the `CredentialSource` before each request, so values that the Inventory_Service
// reads again apply to the next request. For a `roleArn` it calls STS `AssumeRole` through the
// Rackwalk_Backend's own AWS identity (the SDK's default credential chain) and keeps the temporary
// credentials until five minutes before they expire. The `AssumeRole` input comes from
// `assumeRoleInput` (keyless-connections design choices 10 and 11): a saved Cloud_Connection sends
// the deployment's ExternalId and `rackwalk-<id>`, a Backend_Configuration one `rackwalk-read`.
// No value is logged or put in a message.
//
// Reads.
// - `authenticate` sends `DescribeRegions`, a read-only call. A refusal for lack of permission
//   means that AWS accepted the credentials, so it counts as a success; the refused read is
//   reported by the full read that needs it.
// - `regions` lists the account's enabled Regions with `DescribeRegions` (Req 2.24).
// - `instances(region)` reads the Region's instances with `DescribeInstances`, their status
//   checks and scheduled events with `DescribeInstanceStatus` (`IncludeAllInstances`), and the
//   memory and vCPU count of their instance types with `DescribeInstanceTypes`. Hibernation
//   options and the state reason come with `DescribeInstances`.
// - `readOne` reads one VM by its provider identifier, the instance's Amazon Resource Name (ARN),
//   which names the Region; an instance that AWS no longer reports, or that is terminated, is
//   not-found (hall-model Req 8.16, 8.17).
// The VM's provider identifier is the instance ARN, the identifier under which the account's
// resource list names the same instance, so the fallback-kind classifier leaves the instance out
// of the Generic_Resources (hall-model Req 9.29).
// - `listResources` lists every resource of the account through AWS Resource Explorer
//   (generic-resources design.md, design choice 7; generic-resources Req 4.1, 4.3, 4.5, 4.6). Its
//   sender type admits `ListIndexes` and `ListResources` only, both read requests (Req 2.7).
// - `listNetworkInterfaces` and `listNetworks` are the network reads of the Network_Extension
//   (network-topology design.md, design choices 7 and 10; network-topology Req 5.2, 5.6, 5.7,
//   5.18, 5.19, 8.13, 8.17). Per enabled Region they page through `DescribeNetworkInterfaces`,
//   `DescribeSecurityGroups` (the isolation groups, by their Rackwalk tag), `DescribeSubnets`, and
//   `DescribeVpcs`, all read requests. Interfaces, subnets, and VPCs are given by their ARNs, the
//   identifiers under which Resource Explorer lists them, so the fallback-kind classifier leaves
//   them out of the Generic_Resources. The Rackwalk tags are those of `network-tags.ts`, which
//   the interface-operation steps write.
// - `readActivity` reads the measured activity of the VMs of the last full read (hall-polish
//   Req 26.5, 26.6, 26.19; decisions item 37) through CloudWatch `GetMetricData`, whose sender
//   type admits that command only, a read request: per Region, `CPUUtilization` (Average) and
//   `NetworkIn` and `NetworkOut` (Sum, byte totals) of the `AWS/EC2` namespace for each instance,
//   over the last complete period of 5 minutes, with up to 500 metrics per request, paged on
//   `NextToken`. The byte totals become bits per second as bytes × 8 / 300. It reports no
//   `memoryUtilization`, which needs an agent in the guest, and no value of a Virtual_Interface,
//   which needs flow logs. The values are measured, not stepped: the Production_Adapter steps them.
//
// Errors. A request error is rethrown wrapped in an `AwsRequestError` that names the service, the
// operation, and, where the request reads one Region, that Region, and holds the SDK error as its
// `cause`. `classifyReadError` turns it into the adapter's categories: a refused read is
// `UnauthorizedOperation` for EC2 (Req 2.25) and `AccessDeniedException` or
// `UnauthorizedException` for Resource Explorer (generic-resources design choice 8), and
// `AccessDenied` or `AccessDeniedException` for CloudWatch; a rejected
// credential is an authentication error; a throttling code is a rate-limit response; any other
// error code from AWS is a provider error. A problem text holds the service, the operation, the
// Region, and the AWS error code only, never the SDK message, which could echo a request value.
// An error without an AWS answer, such as a network failure, is left unclassified, and the
// adapter reports a provider error without its message.
import {
  CloudWatchClient,
  GetMetricDataCommand,
  type MetricDataQuery,
  type MetricDataResult,
} from "@aws-sdk/client-cloudwatch";
import {
  type _InstanceType,
  DescribeInstanceStatusCommand,
  DescribeInstancesCommand,
  DescribeInstanceTypesCommand,
  DescribeNetworkInterfacesCommand,
  DescribeRegionsCommand,
  DescribeSecurityGroupsCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
  EC2Client,
  type Instance,
  type InstanceStatus,
  type InstanceTypeInfo,
  type NetworkInterface,
  type SecurityGroup,
  type Subnet,
  type Vpc,
} from "@aws-sdk/client-ec2";
import {
  ListIndexesCommand,
  ListResourcesCommand,
  type Resource,
  ResourceExplorer2Client,
} from "@aws-sdk/client-resource-explorer-2";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";
import {
  ACTIVITY_FEATURES,
  type ActivityValues,
  type AdapterResult,
  type AuthResult,
  type AwsNetworkReadClient,
  type AwsResourceList,
  type AwsResourceReadClient,
  COMPUTE_KINDS,
  type ConnectionId,
  type ErrorCategory,
  type IncompleteResourceRegion,
  type ItemKey,
  NETWORK_STATE,
  type ProviderId,
  type ProviderNetwork,
  type ProviderNetworkInterface,
  ProviderOperationError,
  type ProviderResource,
  type RawActivity,
  type RawVm,
  type ReadResult,
  STATUS_SIGNAL,
  tagEntries,
  zoneOrRegion,
} from "@rackwalk/contract";
import type { CredentialSource, ReaderChanges } from "../factory.js";
import type {
  ActivityTargets,
  ClassifiedOperationError,
  ClassifiedReadError,
  ProviderClient,
} from "../production-adapter.js";
import { type Clock, SYSTEM_CLOCK } from "../runtime.js";
import {
  InvalidVmTargetError,
  OperationCredentialsError,
  SuspendedPowerOffError,
} from "../vm-operation-support.js";
import { type AssumeRoleOrigin, assumeRoleInput } from "./assume-role-input.js";
import { AWS_ISOLATION_GROUP_TAG_KEY, awsInterfaceRecordOf } from "./network-tags.js";
import { awsInstanceIsVm, awsPowerState } from "./power-state.js";
import { type AwsStatusInput, awsStatus } from "./status.js";

// ---------------------------------------------------------------------------------------------
// The injected SDK
// ---------------------------------------------------------------------------------------------

/**
 * The EC2 commands that the read client sends: read requests only (Req 2.7). The last four are
 * the network reads (network-topology design choice 10).
 */
export type AwsEc2ReadCommand =
  | DescribeRegionsCommand
  | DescribeInstancesCommand
  | DescribeInstanceStatusCommand
  | DescribeInstanceTypesCommand
  | DescribeNetworkInterfacesCommand
  | DescribeSubnetsCommand
  | DescribeVpcsCommand
  | DescribeSecurityGroupsCommand;

/** The part of an EC2 client that `AwsClient` uses; a test passes a fake that answers per command. */
export interface AwsEc2ReadSender {
  send(command: AwsEc2ReadCommand): Promise<object>;
  destroy?(): void;
}

/** The Resource Explorer commands that the read client sends: read requests only (Req 2.7). */
export type AwsResourceExplorerReadCommand = ListIndexesCommand | ListResourcesCommand;

/** The part of a Resource Explorer client that `AwsClient` uses; a test passes a fake. */
export interface AwsResourceExplorerReadSender {
  send(command: AwsResourceExplorerReadCommand): Promise<object>;
  destroy?(): void;
}

/**
 * The CloudWatch command that the read client sends: `GetMetricData` only, a read request
 * (Req 2.7; hall-polish Req 26.19).
 */
export type AwsCloudWatchReadCommand = GetMetricDataCommand;

/** The part of a CloudWatch client that `AwsClient` uses; a test passes a fake. */
export interface AwsCloudWatchReadSender {
  send(command: AwsCloudWatchReadCommand): Promise<object>;
  destroy?(): void;
}

/** The part of an STS client that `AwsClient` uses to assume the Cloud_Connection's role. */
export interface AwsStsSender {
  send(command: AssumeRoleCommand): Promise<object>;
  destroy?(): void;
}

/** AWS credentials as the SDK takes them. Handed to the SDK only; never logged. */
export interface AwsCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly expiration?: Date;
}

/** Builds the SDK clients. Tests pass fakes, so that no test reaches AWS. */
export interface AwsSdk {
  /** The EC2 client of one Region, signing with the given credentials. */
  ec2(region: string, credentials: AwsCredentials): AwsEc2ReadSender;
  /** The Resource Explorer client of one Region, signing with the given credentials. */
  resourceExplorer(region: string, credentials: AwsCredentials): AwsResourceExplorerReadSender;
  /** The CloudWatch client of one Region, signing with the given credentials. */
  cloudWatch(region: string, credentials: AwsCredentials): AwsCloudWatchReadSender;
  /** The STS client of one Region, signing through the SDK's default credential chain. */
  sts(region: string): AwsStsSender;
}

/** The SDK clients of the AWS SDK v3. */
export const AWS_SDK: AwsSdk = Object.freeze({
  ec2: (region: string, credentials: AwsCredentials) => new EC2Client({ region, credentials }),
  resourceExplorer: (region: string, credentials: AwsCredentials) =>
    new ResourceExplorer2Client({ region, credentials }),
  cloudWatch: (region: string, credentials: AwsCredentials) =>
    new CloudWatchClient({ region, credentials }),
  sts: (region: string) => new STSClient({ region }),
});

// ---------------------------------------------------------------------------------------------
// Instances and VMs
// ---------------------------------------------------------------------------------------------

/** One EC2 instance as `AwsClient.instances` reads it, in plain values. */
export interface AwsInstance {
  readonly region: string;
  /** The account that owns the instance (`Reservation.OwnerId`). */
  readonly accountId: string | undefined;
  readonly instanceId: string;
  /** The value of the instance's `Name` tag, where it has a non-empty one. */
  readonly name: string | undefined;
  /** `Placement.AvailabilityZone`. */
  readonly zone: string | undefined;
  /** `State.Name`. */
  readonly stateName: string | undefined;
  /** `StateReason.Code`. */
  readonly stateReasonCode: string | undefined;
  /** `HibernationOptions.Configured`: whether hibernation is enabled. */
  readonly hibernationConfigured: boolean;
  readonly vcpuCount: number;
  readonly memoryBytes: number;
  readonly ipAddresses: readonly string[];
  /**
   * Epoch milliseconds of the last state change: the time in `StateTransitionReason`, or the
   * `LaunchTime`, or 0 where AWS gives neither.
   */
  readonly lastStateChange: number;
  /** The status checks and scheduled events of `DescribeInstanceStatus`. */
  readonly status: AwsStatusInput;
  /**
   * The instance's `Tags` in the `DescribeInstances` response, by tag name; absent where it has
   * none (hall-polish Req 25.3).
   */
  readonly tags?: Readonly<Record<string, string>>;
}

/** The AWS partition of a Region, which the ARNs of its resources name. */
export function awsPartition(region: string): string {
  if (region.startsWith("cn-")) return "aws-cn";
  if (region.startsWith("us-gov-")) return "aws-us-gov";
  if (region.startsWith("us-isob-")) return "aws-iso-b";
  if (region.startsWith("us-iso-")) return "aws-iso";
  return "aws";
}

/** The ARN of an EC2 instance: the provider identifier of its VM. */
export function awsInstanceArn(
  region: string,
  accountId: string | undefined,
  instanceId: string,
): ProviderId {
  return `arn:${awsPartition(region)}:ec2:${region}:${accountId ?? ""}:instance/${instanceId}`;
}

const INSTANCE_ARN = /^arn:[a-z-]+:ec2:([a-z0-9-]+):(\d*):instance\/(i-[0-9a-zA-Z]+)$/;

/** The Region, account, and instance of an EC2 instance ARN, or undefined for any other text. */
export function parseAwsInstanceArn(
  arn: string,
): { region: string; accountId: string; instanceId: string } | undefined {
  const match = INSTANCE_ARN.exec(arn);
  if (match === null) {
    return undefined;
  }
  const [, region = "", accountId = "", instanceId = ""] = match;
  return { region, accountId, instanceId };
}

/**
 * The VM of an EC2 instance, or undefined for a terminated instance, which is no VM (Req 2.2,
 * 2.5, 2.6, 2.14, 2.15, 2.19, 2.20): the Availability_Zone through `zoneOrRegion`, the
 * Power_State and the status through the mappings of the table, `canSuspend` exactly where
 * hibernation is enabled, and no Hosting_Association (Req 2.4).
 */
export function awsInstanceVm(instance: AwsInstance): RawVm | undefined {
  if (!awsInstanceIsVm(instance.stateName)) {
    return undefined;
  }
  return {
    providerId: awsInstanceArn(instance.region, instance.accountId, instance.instanceId),
    kind: COMPUTE_KINDS.vm,
    name: instance.name ?? instance.instanceId,
    region: instance.region,
    availabilityZone: zoneOrRegion(instance.region, instance.zone),
    healthSignals: [{ name: STATUS_SIGNAL, value: awsStatus(instance.status) }],
    fields: {
      powerState: awsPowerState(instance.stateName, instance.stateReasonCode),
      vcpuCount: instance.vcpuCount,
      memoryBytes: instance.memoryBytes,
      ipAddresses: [...instance.ipAddresses],
      lastPowerChange: instance.lastStateChange,
      canSuspend: instance.hibernationConfigured,
      // From `DescribeInstances`, already read: no new request (hall-polish Req 25.2, 25.3).
      tags: tagEntries(instance.tags ?? {}),
    },
  };
}

/** What `DescribeInstanceTypes` gives for one instance type. */
interface TypeInfo {
  readonly memoryBytes: number | undefined;
  readonly vcpus: number | undefined;
}

const MIB = 1024 * 1024;

/** `StateTransitionReason` ends a user or service transition with its time, such as `(2026-01-02 03:04:05 GMT)`. */
const TRANSITION_TIME = /\((\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT\)/;

function transitionTime(reason: string | undefined): number | undefined {
  const match = reason === undefined ? null : TRANSITION_TIME.exec(reason);
  if (match === null) {
    return undefined;
  }
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const time = Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0, second ?? 0);
  return Number.isFinite(time) ? time : undefined;
}

function ipAddressesOf(instance: Instance): string[] {
  const addresses: string[] = [];
  const add = (address: string | undefined): void => {
    if (address !== undefined && address !== "" && !addresses.includes(address)) {
      addresses.push(address);
    }
  };
  add(instance.PrivateIpAddress);
  add(instance.PublicIpAddress);
  for (const networkInterface of instance.NetworkInterfaces ?? []) {
    for (const private_ of networkInterface.PrivateIpAddresses ?? []) {
      add(private_.PrivateIpAddress);
      add(private_.Association?.PublicIp);
    }
    for (const ipv6 of networkInterface.Ipv6Addresses ?? []) {
      add(ipv6.Ipv6Address);
    }
  }
  return addresses;
}

/** The instance's `Tags` by tag name, a tag without a value giving `""`. */
function instanceTags(
  tags: readonly { Key?: string | undefined; Value?: string | undefined }[] | undefined,
): Record<string, string> {
  // A Map and `Object.fromEntries`, so that a tag named `__proto__` stays an own property.
  const byName = new Map<string, string>();
  for (const tag of tags ?? []) {
    if (tag.Key !== undefined && tag.Key !== "") {
      byName.set(tag.Key, tag.Value ?? "");
    }
  }
  return Object.fromEntries(byName);
}

function instanceOf(
  region: string,
  accountId: string | undefined,
  instance: Instance & { InstanceId: string },
  status: InstanceStatus | undefined,
  type: TypeInfo | undefined,
): AwsInstance {
  const name = instance.Tags?.find((tag) => tag.Key === "Name")?.Value;
  const cores = instance.CpuOptions?.CoreCount;
  const vcpus =
    cores !== undefined ? cores * (instance.CpuOptions?.ThreadsPerCore ?? 1) : type?.vcpus;
  return {
    region,
    accountId,
    instanceId: instance.InstanceId,
    name: name === undefined || name === "" ? undefined : name,
    zone: instance.Placement?.AvailabilityZone,
    stateName: instance.State?.Name,
    stateReasonCode: instance.StateReason?.Code,
    hibernationConfigured: instance.HibernationOptions?.Configured === true,
    vcpuCount: vcpus ?? 0,
    memoryBytes: type?.memoryBytes ?? 0,
    ipAddresses: ipAddressesOf(instance),
    lastStateChange:
      transitionTime(instance.StateTransitionReason) ?? instance.LaunchTime?.getTime() ?? 0,
    tags: instanceTags(instance.Tags),
    status: {
      instanceCheck: status?.InstanceStatus?.Status,
      systemCheck: status?.SystemStatus?.Status,
      ebsCheck: status?.AttachedEbsStatus?.Status,
      events: (status?.Events ?? []).map((event) => ({
        code: event.Code,
        description: event.Description,
      })),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/** The AWS services that the read client sends requests to. */
export type AwsService = "EC2" | "Resource Explorer" | "CloudWatch";

/**
 * A failed read request, with the service, the operation, and, where it reads one Region, the
 * Region (generic-resources design choice 8).
 */
export class AwsRequestError extends Error {
  readonly service: AwsService;
  readonly operation: string;
  readonly region: string | undefined;

  constructor(
    operation: string,
    region: string | undefined,
    cause: unknown,
    service: AwsService = "EC2",
  ) {
    const where = region === undefined ? "" : ` in ${region}`;
    super(`The ${service} request ${operation}${where} failed`, { cause });
    this.name = "AwsRequestError";
    this.service = service;
    this.operation = operation;
    this.region = region;
  }
}

/** Why the client has no credentials to sign a read request with. */
type CredentialProblem = "unavailable" | "missing" | "assume-role-failed" | "assume-role-empty";

/** The client could not get credentials for a read request. */
export class AwsCredentialError extends Error {
  readonly problem: CredentialProblem;

  constructor(problem: CredentialProblem, cause?: unknown) {
    super("The AWS credentials of the Cloud_Connection are not usable", { cause });
    this.name = "AwsCredentialError";
    this.problem = problem;
  }
}

/** The AWS error codes that reject the credentials themselves. */
const AUTHENTICATION_CODES: ReadonlySet<string> = new Set([
  "AuthFailure",
  "CredentialsProviderError",
  "ExpiredToken",
  "ExpiredTokenException",
  "IncompleteSignature",
  "InvalidAccessKeyId",
  "InvalidClientTokenId",
  "InvalidToken",
  "SignatureDoesNotMatch",
  "UnrecognizedClientException",
]);

/** The AWS error codes of a rate-limit response. */
const RATE_LIMIT_CODES: ReadonlySet<string> = new Set([
  "RequestLimitExceeded",
  "Throttling",
  "ThrottlingException",
  "TooManyRequestsException",
]);

/** The code of a refused EC2 request (Req 2.25). */
const REFUSED_CODE = "UnauthorizedOperation";

/**
 * The codes of a refused request per service (generic-resources design choice 8). For Resource
 * Explorer, `AccessDeniedException` (HTTP 403) means that the credentials lack the permission and
 * `UnauthorizedException` (HTTP 401) that the Region has no default view or that the caller may
 * not use it; Resource Explorer answers both to valid credentials. CloudWatch answers a missing
 * `cloudwatch:GetMetricData` permission with `AccessDenied` (Query protocol) or
 * `AccessDeniedException` (JSON protocol).
 */
const REFUSED_CODES: Readonly<Record<AwsService, ReadonlySet<string>>> = {
  EC2: new Set([REFUSED_CODE]),
  "Resource Explorer": new Set(["AccessDeniedException", "UnauthorizedException"]),
  CloudWatch: new Set(["AccessDenied", "AccessDeniedException"]),
};

/** The SDK names an error by its AWS error code; only a code of this shape enters a message. */
const ERROR_CODE = /^[A-Za-z][A-Za-z0-9.]{0,99}$/;

/**
 * The AWS error code of an SDK error: the `name` of an error that AWS answered (it carries the
 * SDK's `$metadata`) or of the SDK's credential provider error. Undefined for any other error.
 */
export function awsErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("name" in error)) {
    return undefined;
  }
  const { name } = error;
  if (typeof name !== "string" || !ERROR_CODE.test(name)) {
    return undefined;
  }
  return "$metadata" in error || name === "CredentialsProviderError" ? name : undefined;
}

function classifyCredentialError(error: AwsCredentialError): ClassifiedReadError | undefined {
  switch (error.problem) {
    case "unavailable":
      return {
        outcome: "authentication-error",
        problem: "The credentials of the Cloud_Connection could not be read",
      };
    case "missing":
      return {
        outcome: "authentication-error",
        problem: "The Cloud_Connection has neither an AWS access key nor a roleArn",
      };
    case "assume-role-empty":
      return {
        outcome: "provider-error",
        problem: "AWS STS gave no credentials for the roleArn of the Cloud_Connection",
      };
    case "assume-role-failed": {
      const code = awsErrorCode(error.cause);
      if (code === undefined) {
        return undefined;
      }
      if (RATE_LIMIT_CODES.has(code)) {
        return { outcome: "rate-limited", problem: `AWS STS AssumeRole was throttled (${code})` };
      }
      return {
        outcome: "authentication-error",
        problem: `AWS STS refused to assume the roleArn of the Cloud_Connection (${code})`,
      };
    }
  }
}

function classifyRequestError(error: AwsRequestError): ClassifiedReadError | undefined {
  const where = error.region === undefined ? "" : ` in ${error.region}`;
  const code = awsErrorCode(error.cause);
  if (code === undefined) {
    return undefined;
  }
  const request = `the ${error.service} request ${error.operation}${where}`;
  if (REFUSED_CODES[error.service].has(code)) {
    return {
      outcome: "refused",
      ...(error.region !== undefined ? { region: error.region } : {}),
      problem: `AWS refused ${request} for lack of permission`,
    };
  }
  if (AUTHENTICATION_CODES.has(code)) {
    return {
      outcome: "authentication-error",
      problem: `AWS rejected the credentials of the Cloud_Connection in ${request} (${code})`,
    };
  }
  if (RATE_LIMIT_CODES.has(code)) {
    return {
      outcome: "rate-limited",
      problem: `AWS throttled ${request} (${code})`,
    };
  }
  return {
    outcome: "provider-error",
    problem: `AWS answered ${request} with ${code}`,
  };
}

/** The Error_Category of each EC2 error code of an Operation (vm-operations design, Error Handling). */
const OPERATION_CATEGORIES: ReadonlyMap<string, ErrorCategory> = new Map([
  ["AuthFailure", "Authentication"],
  ["ExpiredToken", "Authentication"],
  ["RequestExpired", "Authentication"],
  ["UnauthorizedOperation", "Authorization"],
  ["InvalidInstanceID.NotFound", "Not_Found"],
  ["InvalidInstanceID.Malformed", "Not_Found"],
  ["IncorrectInstanceState", "Conflict"],
  ["RequestLimitExceeded", "Rate_Limited"],
  ["Throttling", "Rate_Limited"],
] as const);

const OPERATION_MESSAGES: Readonly<Record<ErrorCategory, string>> = {
  Authentication: "AWS did not accept the credentials of your Cloud_Identity",
  Authorization: "AWS refused the Operation for your Cloud_Identity",
  Not_Found: "AWS does not report the instance",
  Conflict: "AWS refused the Operation in the instance's current state",
  Rate_Limited: "AWS limited the rate of requests",
  Timeout: "AWS did not answer in time",
  Provider_Error: "AWS answered the Operation with an error",
};

/**
 * The Error_Category and message of an error of an AWS VM Operation, by the Error Handling table
 * of vm-operations design.md (Req 7.6, 7.7, 7.10). The message names the AWS error code, never the
 * SDK message, which could echo a request value.
 */
export function classifyAwsOperationError(error: unknown): ClassifiedOperationError {
  // An entry's own refusal, such as a Connect_Interface with no record: its category and its
  // message, which is safe to show, pass through.
  if (error instanceof ProviderOperationError) {
    return { category: error.category, message: error.message };
  }
  if (error instanceof InvalidVmTargetError) {
    return { category: "Not_Found", message: error.message };
  }
  if (error instanceof SuspendedPowerOffError) {
    return { category: "Conflict", message: error.message };
  }
  if (error instanceof OperationCredentialsError) {
    return { category: "Authentication", message: error.message };
  }
  const code = awsErrorCode(error);
  if (code === undefined) {
    return { category: "Provider_Error", message: "AWS did not answer the Operation request" };
  }
  const category = OPERATION_CATEGORIES.get(code) ?? "Provider_Error";
  return { category, message: `${OPERATION_MESSAGES[category]} (${code})` };
}

// ---------------------------------------------------------------------------------------------
// Measured activity (hall-polish Req 26.6, 26.19; decisions item 37)
// ---------------------------------------------------------------------------------------------

/** The length of the CloudWatch period that each activity read covers: 5 minutes. */
export const AWS_ACTIVITY_PERIOD_SECONDS = 300;

/** The most metrics that one `GetMetricData` request may name. */
export const AWS_METRICS_PER_REQUEST = 500;

/** The namespace of the EC2 instance metrics. */
const EC2_NAMESPACE = "AWS/EC2";

/** One CloudWatch metric that the activity read requests for each instance. */
interface AwsActivityMetric {
  readonly metricName: string;
  readonly stat: "Average" | "Sum";
  readonly field: keyof ActivityValues;
  /** The factor from the statistic's value to the field's unit. */
  readonly scale: number;
}

/**
 * The metrics of each instance. `CPUUtilization` is a percentage, read as its Average.
 * `NetworkIn` and `NetworkOut` count bytes over all network interfaces of the instance, so their
 * Sum over the period is the period's byte total, and × 8 / 300 gives bits per second, whether
 * the instance has basic (5-minute) or detailed (1-minute) monitoring.
 */
export const AWS_ACTIVITY_METRICS: readonly AwsActivityMetric[] = Object.freeze([
  { metricName: "CPUUtilization", stat: "Average", field: "cpuUtilization", scale: 1 },
  {
    metricName: "NetworkIn",
    stat: "Sum",
    field: "networkInBitsPerSecond",
    scale: 8 / AWS_ACTIVITY_PERIOD_SECONDS,
  },
  {
    metricName: "NetworkOut",
    stat: "Sum",
    field: "networkOutBitsPerSecond",
    scale: 8 / AWS_ACTIVITY_PERIOD_SECONDS,
  },
]);

/**
 * The last complete period of 5 minutes at `now` (epoch milliseconds): it ends at the latest
 * multiple of 5 minutes at or before `now` and starts 5 minutes earlier.
 */
export function awsActivityPeriod(now: number): { readonly start: Date; readonly end: Date } {
  const length = AWS_ACTIVITY_PERIOD_SECONDS * 1_000;
  const end = Math.floor(now / length) * length;
  return { start: new Date(end - length), end: new Date(end) };
}

/** One VM whose activity is read, with the instance that its ARN names. */
interface ActivityVm {
  readonly providerId: ProviderId;
  readonly instanceId: string;
}

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

/** The constructor input of an `AwsClient`. */
export interface AwsClientInput {
  /** The credentials of the Cloud_Connection, read before each request. */
  readonly credentials: CredentialSource;
  /** The SDK clients; the AWS SDK v3 by default. */
  readonly sdk?: AwsSdk;
  readonly clock?: Clock;
  /**
   * The Region of the requests that read no single Region (`DescribeRegions`, STS
   * `AssumeRole`). Default `us-east-1`.
   */
  readonly homeRegion?: string;
  /**
   * Where the Cloud_Connection comes from, which decides the `AssumeRole` input
   * (`assumeRoleInput`; keyless-connections criteria 2.15 and 3.4), and the deployment's ExternalId
   * that a saved Cloud_Connection sends. Absent means a Backend_Configuration Cloud_Connection.
   */
  readonly assumeRole?: AwsAssumeRoleInput;
}

/** The parts of an `AwsClientInput` that decide the `AssumeRole` input. */
export interface AwsAssumeRoleInput {
  readonly origin: AssumeRoleOrigin;
  /** The ExternalIdStore's `get`; needed for a saved Cloud_Connection with a `roleArn`. */
  readonly deploymentExternalId?: () => string;
}

/** The time before their expiration at which assumed-role credentials are renewed. */
const RENEW_BEFORE_MS = 5 * 60 * 1_000;

/**
 * The origin of a client constructed without `assumeRole`: a Backend_Configuration
 * Cloud_Connection, whose role session name is `CONFIGURED_ROLE_SESSION_NAME` and whose identifier the input
 * does not use.
 */
const CONFIGURED_ORIGIN: AssumeRoleOrigin = Object.freeze({
  kind: "configured",
  id: "" as ConnectionId,
});

/** The most instance types that one `DescribeInstanceTypes` request may name. */
const INSTANCE_TYPES_PER_REQUEST = 100;

/** The error codes of `DescribeInstanceTypes` after which the instances keep 0 memory. */
const TOLERATED_TYPE_CODES: ReadonlySet<string> = new Set([REFUSED_CODE, "InvalidInstanceType"]);

type CredentialValues = NonNullable<ReturnType<CredentialSource["current"]>>;

interface ResolvedCredentials {
  readonly values: CredentialValues;
  readonly credentials: AwsCredentials;
  /** Epoch milliseconds after which the credentials are renewed; absent for an access key. */
  readonly renewAt?: number;
}

/** The most indexes per `ListIndexes` page: the maximum that the API allows. */
const INDEXES_PER_PAGE = 100;

/**
 * The most resources per `ListResources` page. The API gives no `NextToken` at its maximum of
 * 1,000, which would stop the list after one page (generic-resources design choice 7, step 5).
 */
const RESOURCES_PER_PAGE = 500;

/**
 * The most items per page of `DescribeNetworkInterfaces`, `DescribeSubnets`, `DescribeVpcs`, and
 * `DescribeSecurityGroups`: the maximum that each of them allows.
 */
const NETWORK_ITEMS_PER_PAGE = 1000;

/** The read client of one AWS Cloud_Connection. */
export class AwsClient implements ProviderClient, AwsResourceReadClient, AwsNetworkReadClient {
  readonly #source: CredentialSource;
  readonly #sdk: AwsSdk;
  readonly #clock: Clock;
  readonly #homeRegion: string;
  readonly #assumeRoleOf: AwsAssumeRoleInput;
  #resolved: ResolvedCredentials | undefined;
  #pending: { values: CredentialValues; promise: Promise<ResolvedCredentials> } | undefined;
  /** The EC2 client of each Region, for the credentials in `#resolved`. */
  #clients = new Map<string, AwsEc2ReadSender>();
  /** The Resource Explorer client of each Region, for the credentials in `#resolved`. */
  #explorers = new Map<string, AwsResourceExplorerReadSender>();
  /** The CloudWatch client of each Region, for the credentials in `#resolved`. */
  #cloudWatches = new Map<string, AwsCloudWatchReadSender>();
  /** What `DescribeInstanceTypes` gave per instance type; the types do not change. */
  readonly #types = new Map<string, TypeInfo>();

  constructor(input: AwsClientInput) {
    this.#source = input.credentials;
    this.#sdk = input.sdk ?? AWS_SDK;
    this.#clock = input.clock ?? SYSTEM_CLOCK;
    this.#homeRegion = input.homeRegion ?? "us-east-1";
    this.#assumeRoleOf = input.assumeRole ?? { origin: CONFIGURED_ORIGIN };
    // A Quick_Connect reader source announces each change of reader: the resolved credentials
    // and the SDK clients built for them go before the next request (keyless-connections
    // design choice 7).
    const changes = input.credentials as Partial<ReaderChanges>;
    if (typeof changes.subscribe === "function") {
      changes.subscribe(() => {
        this.#dropResolved();
        this.#resolved = undefined;
        this.#pending = undefined;
      });
    }
  }

  /** Destroys and drops the SDK clients built for the resolved credentials. */
  #dropResolved(): void {
    for (const client of [
      ...this.#clients.values(),
      ...this.#explorers.values(),
      ...this.#cloudWatches.values(),
    ]) {
      client.destroy?.();
    }
    this.#clients = new Map();
    this.#explorers = new Map();
    this.#cloudWatches = new Map();
  }

  async authenticate(): Promise<AuthResult> {
    try {
      await this.#send(this.#homeRegion, undefined, new DescribeRegionsCommand({}));
      return { outcome: "ok" };
    } catch (error) {
      const classified = this.classifyReadError(error);
      if (classified === undefined) {
        return { outcome: "provider-error", problem: "AWS did not answer the sign-in" };
      }
      // A refused read means that AWS accepted the credentials.
      return classified.outcome === "refused" ? { outcome: "ok" } : classified;
    }
  }

  /** The account's enabled Regions, each once, sorted (Req 2.24). */
  async regions(): Promise<string[]> {
    const output = (await this.#send(
      this.#homeRegion,
      undefined,
      new DescribeRegionsCommand({}),
    )) as { Regions?: { RegionName?: string }[] };
    const names = new Set<string>();
    for (const region of output.Regions ?? []) {
      if (region.RegionName !== undefined && region.RegionName !== "") {
        names.add(region.RegionName);
      }
    }
    return [...names].sort();
  }

  /** Every instance of one Region, terminated ones included, with status and type data. */
  instances(region: string): Promise<AwsInstance[]> {
    return this.#readRegion(region, undefined);
  }

  async readOne(key: ItemKey, providerId: ProviderId): Promise<AdapterResult<ReadResult>> {
    const order = { basis: "timestamp", value: this.#clock.now() } as const;
    const notFound: AdapterResult<ReadResult> = {
      outcome: "ok",
      value: { result: "not-found", key, order },
    };
    const arn = parseAwsInstanceArn(providerId);
    if (arn === undefined) {
      return notFound;
    }
    let instances: AwsInstance[];
    try {
      instances = await this.#readRegion(arn.region, [arn.instanceId]);
    } catch (error) {
      const code = error instanceof AwsRequestError ? awsErrorCode(error.cause) : undefined;
      if (code?.startsWith("InvalidInstanceID.") === true) {
        return notFound;
      }
      throw error;
    }
    const instance = instances.find((candidate) => candidate.instanceId === arn.instanceId);
    const vm = instance === undefined ? undefined : awsInstanceVm(instance);
    if (vm === undefined) {
      return notFound;
    }
    return {
      outcome: "ok",
      value: { result: "found", key, order, item: { ...vm, category: "entity" } },
    };
  }

  /**
   * Every resource of the account through AWS Resource Explorer, and the Regions whose list may be
   * incomplete (generic-resources design choice 7; Req 4.1, 4.3, 4.5, 4.6). A refused
   * `ListIndexes` or `DescribeRegions` rejects; a refused `ListResources` never does.
   */
  async listResources(): Promise<AwsResourceList> {
    // Step 1: the indexes of every Region of the account, from the home Region.
    const indexes = new Map<string, string | undefined>();
    await this.#pages(async (token) => {
      const output = (await this.#sendExplorer(
        this.#homeRegion,
        undefined,
        new ListIndexesCommand({
          MaxResults: INDEXES_PER_PAGE,
          ...(token !== undefined ? { NextToken: token } : {}),
        }),
      )) as { Indexes?: { Region?: string; Type?: string }[]; NextToken?: string };
      for (const index of output.Indexes ?? []) {
        if (index.Region !== undefined && index.Region !== "") {
          indexes.set(index.Region, index.Type);
        }
      }
      return output.NextToken;
    });
    // Step 2: the enabled Regions.
    const enabled = await this.regions();
    const indexed = [...indexes.keys()].sort();

    // Step 3: the aggregator Region's default view covers every Region with an index.
    let resources: ProviderResource[] | undefined;
    const aggregator = indexed.find((region) => indexes.get(region) === "AGGREGATOR");
    if (aggregator !== undefined) {
      try {
        resources = await this.#listRegionResources(aggregator);
      } catch (error) {
        if (!this.#isRefused(error)) {
          throw error;
        }
      }
    }

    // Step 4: without an aggregator, or after its refusal, each indexed Region's default view.
    const refused = new Map<string, string>();
    if (resources === undefined) {
      const lists = await Promise.all(
        indexed.map(async (region) => {
          try {
            return await this.#listRegionResources(region);
          } catch (error) {
            const classified = this.classifyReadError(error);
            if (classified?.outcome !== "refused") {
              throw error;
            }
            refused.set(region, classified.problem);
            return [];
          }
        }),
      );
      resources = lists.flat();
    }

    // Step 6: the Regions without an index of their own, and those refused in step 4.
    const incomplete = new Map<string, string>();
    for (const region of enabled) {
      if (!indexes.has(region)) {
        incomplete.set(
          region,
          `The account has no AWS Resource Explorer index in ${region}, so the list of its resources may be incomplete`,
        );
      }
    }
    for (const [region, problem] of refused) {
      incomplete.set(region, problem);
    }
    const incompleteRegions: IncompleteResourceRegion[] = [...incomplete.keys()]
      .sort()
      .map((region) => ({ region, problem: incomplete.get(region) ?? "" }));
    return { resources, incompleteRegions };
  }

  /**
   * The network interfaces of every enabled Region (network-topology Requirement 5 table;
   * Requirement 8, criteria 13 and 17): each interface attached to an instance and each detached
   * one that carries the record of a detach, by ARN. A refused or failed read of a Region rejects
   * with its `AwsRequestError`, which `classifyReadError` classifies.
   */
  async listNetworkInterfaces(): Promise<ProviderNetworkInterface[]> {
    const regions = await this.regions();
    const lists = await Promise.all(regions.map((region) => this.#regionNetworkInterfaces(region)));
    return lists.flat();
  }

  /**
   * The subnets, each with its zone, and the VPCs of every enabled Region, by ARN
   * (network-topology Requirement 5 table).
   */
  async listNetworks(): Promise<ProviderNetwork[]> {
    const regions = await this.regions();
    const lists = await Promise.all(
      regions.map(async (region) => {
        const [subnets, vpcs] = await Promise.all([
          this.#regionSubnets(region),
          this.#regionVpcs(region),
        ]);
        return [
          ...subnets.flatMap((subnet) => awsSubnetNetworkOf(region, subnet) ?? []),
          ...vpcs.flatMap((vpc) => awsVpcNetworkOf(region, vpc) ?? []),
        ];
      }),
    );
    return lists.flat();
  }

  /**
   * The measured activity of the VMs among `targets`, read through CloudWatch `GetMetricData`
   * over the last complete period of 5 minutes (hall-polish Req 26.6, 26.19), or none where
   * `targets.features` lacks `vm-activity`. One item per VM with at least one value; the values
   * are measured, not stepped. A failed request rejects with its `AwsRequestError`.
   */
  async readActivity(targets: ActivityTargets): Promise<RawActivity[]> {
    if (!targets.features.includes(ACTIVITY_FEATURES.vmActivity)) {
      return [];
    }
    const byRegion = new Map<string, ActivityVm[]>();
    for (const entity of targets.compute.entities) {
      if (entity.kind !== COMPUTE_KINDS.vm) continue;
      const arn = parseAwsInstanceArn(entity.providerId);
      if (arn === undefined) continue;
      const vms = byRegion.get(arn.region) ?? [];
      vms.push({ providerId: entity.providerId, instanceId: arn.instanceId });
      byRegion.set(arn.region, vms);
    }
    const period = awsActivityPeriod(this.#clock.now());
    const regions = [...byRegion.keys()].sort();
    const lists = await Promise.all(
      regions.map((region) => this.#regionActivity(region, byRegion.get(region) ?? [], period)),
    );
    return lists.flat();
  }

  classifyOperationError(error: unknown): ClassifiedOperationError {
    return classifyAwsOperationError(error);
  }

  classifyReadError(error: unknown): ClassifiedReadError | undefined {
    if (error instanceof AwsCredentialError) {
      return classifyCredentialError(error);
    }
    if (error instanceof AwsRequestError) {
      return classifyRequestError(error);
    }
    return undefined;
  }

  /** Whether the error is a read that AWS refused for lack of permission. */
  #isRefused(error: unknown): boolean {
    return this.classifyReadError(error)?.outcome === "refused";
  }

  /**
   * The resources of the default view of one Region, without a `ViewArn`, paged with
   * `MaxResults: 500` (generic-resources design choice 7, steps 3 to 5 and 7).
   */
  async #listRegionResources(region: string): Promise<ProviderResource[]> {
    const resources: ProviderResource[] = [];
    await this.#pages(async (token) => {
      const output = (await this.#sendExplorer(
        region,
        region,
        new ListResourcesCommand({
          MaxResults: RESOURCES_PER_PAGE,
          ...(token !== undefined ? { NextToken: token } : {}),
        }),
      )) as { Resources?: Resource[]; NextToken?: string };
      for (const resource of output.Resources ?? []) {
        const mapped = providerResourceOf(resource);
        if (mapped !== undefined) {
          resources.push(mapped);
        }
      }
      return output.NextToken;
    });
    return resources;
  }

  /**
   * The Virtual_Interfaces of one Region. The Region's subnets give the account of each subnet
   * and VPC ARN, which for a subnet shared from another account is that account; where AWS
   * refuses `DescribeSubnets`, the interfaces are still read, with the interface's own account
   * in those ARNs, and `listNetworks` reports the refusal.
   */
  async #regionNetworkInterfaces(region: string): Promise<ProviderNetworkInterface[]> {
    const [interfaces, isolationGroups, subnets] = await Promise.all([
      this.#describeAll<NetworkInterface>(
        region,
        "NetworkInterfaces",
        (token) =>
          new DescribeNetworkInterfacesCommand({
            MaxResults: NETWORK_ITEMS_PER_PAGE,
            ...(token !== undefined ? { NextToken: token } : {}),
          }),
      ),
      this.#regionIsolationGroups(region),
      this.#regionSubnets(region).catch((error: unknown) => {
        if (this.#isRefused(error)) {
          return [];
        }
        throw error;
      }),
    ]);
    const arns = subnetArnsOf(region, subnets);
    return interfaces.flatMap(
      (networkInterface) =>
        awsNetworkInterfaceOf(region, networkInterface, isolationGroups, arns) ?? [],
    );
  }

  /** The ids of the isolation groups of one Region, found by their Rackwalk tag. */
  async #regionIsolationGroups(region: string): Promise<Set<string>> {
    const groups = await this.#describeAll<SecurityGroup>(
      region,
      "SecurityGroups",
      (token) =>
        new DescribeSecurityGroupsCommand({
          Filters: [{ Name: "tag-key", Values: [AWS_ISOLATION_GROUP_TAG_KEY] }],
          MaxResults: NETWORK_ITEMS_PER_PAGE,
          ...(token !== undefined ? { NextToken: token } : {}),
        }),
    );
    return new Set(groups.flatMap((group) => (group.GroupId === undefined ? [] : [group.GroupId])));
  }

  /** The subnets of one Region. */
  #regionSubnets(region: string): Promise<Subnet[]> {
    return this.#describeAll<Subnet>(
      region,
      "Subnets",
      (token) =>
        new DescribeSubnetsCommand({
          MaxResults: NETWORK_ITEMS_PER_PAGE,
          ...(token !== undefined ? { NextToken: token } : {}),
        }),
    );
  }

  /** The VPCs of one Region. */
  #regionVpcs(region: string): Promise<Vpc[]> {
    return this.#describeAll<Vpc>(
      region,
      "Vpcs",
      (token) =>
        new DescribeVpcsCommand({
          MaxResults: NETWORK_ITEMS_PER_PAGE,
          ...(token !== undefined ? { NextToken: token } : {}),
        }),
    );
  }

  /**
   * The activity of the VMs of one Region: the metrics of `AWS_ACTIVITY_METRICS` for each
   * instance, in requests of at most `AWS_METRICS_PER_REQUEST` metrics, one after another, each
   * paged on `NextToken`. The newest value of each metric counts.
   */
  async #regionActivity(
    region: string,
    vms: readonly ActivityVm[],
    period: { readonly start: Date; readonly end: Date },
  ): Promise<RawActivity[]> {
    const metricCount = AWS_ACTIVITY_METRICS.length;
    const queries: MetricDataQuery[] = [];
    for (const [vmIndex, vm] of vms.entries()) {
      for (const [metricIndex, metric] of AWS_ACTIVITY_METRICS.entries()) {
        queries.push({
          Id: `m${vmIndex * metricCount + metricIndex}`,
          MetricStat: {
            Metric: {
              Namespace: EC2_NAMESPACE,
              MetricName: metric.metricName,
              Dimensions: [{ Name: "InstanceId", Value: vm.instanceId }],
            },
            Period: AWS_ACTIVITY_PERIOD_SECONDS,
            Stat: metric.stat,
          },
          ReturnData: true,
        });
      }
    }
    const measured = new Map<string, number>();
    for (let start = 0; start < queries.length; start += AWS_METRICS_PER_REQUEST) {
      const batch = queries.slice(start, start + AWS_METRICS_PER_REQUEST);
      await this.#pages(async (token) => {
        const output = (await this.#sendCloudWatch(
          region,
          new GetMetricDataCommand({
            MetricDataQueries: batch,
            StartTime: period.start,
            EndTime: period.end,
            ScanBy: "TimestampDescending",
            ...(token !== undefined ? { NextToken: token } : {}),
          }),
        )) as { MetricDataResults?: MetricDataResult[]; NextToken?: string };
        for (const result of output.MetricDataResults ?? []) {
          // Newest first, so the first value of an Id, on any page, is the one that counts.
          const value = result.Values?.[0];
          if (
            result.Id !== undefined &&
            !measured.has(result.Id) &&
            typeof value === "number" &&
            Number.isFinite(value)
          ) {
            measured.set(result.Id, value);
          }
        }
        return output.NextToken;
      });
    }
    return vms.flatMap((vm, vmIndex): RawActivity[] => {
      const values: ActivityValues = {};
      for (const [metricIndex, metric] of AWS_ACTIVITY_METRICS.entries()) {
        const value = measured.get(`m${vmIndex * metricCount + metricIndex}`);
        if (value !== undefined) {
          values[metric.field] = value * metric.scale;
        }
      }
      return Object.keys(values).length === 0
        ? []
        : [{ category: "entity", kind: COMPUTE_KINDS.vm, providerId: vm.providerId, values }];
    });
  }

  /** As `#send`, for a CloudWatch `GetMetricData` request of one Region. */
  async #sendCloudWatch(region: string, command: AwsCloudWatchReadCommand): Promise<object> {
    const resolved = await this.#current();
    let client = this.#cloudWatches.get(region);
    if (client === undefined) {
      client = this.#sdk.cloudWatch(region, resolved.credentials);
      this.#cloudWatches.set(region, client);
    }
    try {
      return await client.send(command);
    } catch (error) {
      throw new AwsRequestError("GetMetricData", region, error, "CloudWatch");
    }
  }

  /** Every item of the `field` list of one paged EC2 read of one Region. */
  async #describeAll<Item>(
    region: string,
    field: string,
    command: (token: string | undefined) => AwsEc2ReadCommand,
  ): Promise<Item[]> {
    const items: Item[] = [];
    await this.#pages(async (token) => {
      const output = (await this.#send(region, region, command(token))) as Record<
        string,
        unknown
      > & { NextToken?: string };
      const page = output[field];
      if (Array.isArray(page)) {
        items.push(...(page as Item[]));
      }
      return output.NextToken;
    });
    return items;
  }

  /** Reads the instances of one Region, or the named ones, with their status and type data. */
  async #readRegion(region: string, instanceIds: string[] | undefined): Promise<AwsInstance[]> {
    const found: { accountId: string | undefined; instance: Instance & { InstanceId: string } }[] =
      [];
    await this.#pages(async (token) => {
      const output = (await this.#send(
        region,
        region,
        new DescribeInstancesCommand({
          ...(instanceIds !== undefined ? { InstanceIds: instanceIds } : { MaxResults: 1000 }),
          ...(token !== undefined ? { NextToken: token } : {}),
        }),
      )) as {
        Reservations?: { OwnerId?: string; Instances?: Instance[] }[];
        NextToken?: string;
      };
      for (const reservation of output.Reservations ?? []) {
        for (const instance of reservation.Instances ?? []) {
          if (instance.InstanceId !== undefined && instance.InstanceId !== "") {
            found.push({
              accountId: reservation.OwnerId,
              instance: instance as Instance & { InstanceId: string },
            });
          }
        }
      }
      return output.NextToken;
    });
    if (found.length === 0) {
      return [];
    }

    const statuses = new Map<string, InstanceStatus>();
    await this.#pages(async (token) => {
      const output = (await this.#send(
        region,
        region,
        new DescribeInstanceStatusCommand({
          IncludeAllInstances: true,
          ...(instanceIds !== undefined ? { InstanceIds: instanceIds } : { MaxResults: 1000 }),
          ...(token !== undefined ? { NextToken: token } : {}),
        }),
      )) as { InstanceStatuses?: InstanceStatus[]; NextToken?: string };
      for (const status of output.InstanceStatuses ?? []) {
        if (status.InstanceId !== undefined) {
          statuses.set(status.InstanceId, status);
        }
      }
      return output.NextToken;
    });

    await this.#readTypes(
      region,
      found.flatMap(({ instance }) =>
        instance.InstanceType === undefined ? [] : [instance.InstanceType],
      ),
    );
    return found.map(({ accountId, instance }) =>
      instanceOf(
        region,
        accountId,
        instance,
        statuses.get(instance.InstanceId),
        instance.InstanceType === undefined ? undefined : this.#types.get(instance.InstanceType),
      ),
    );
  }

  /** Reads the memory and vCPU count of the instance types not yet known. */
  async #readTypes(region: string, types: readonly string[]): Promise<void> {
    const missing = [...new Set(types)].filter((type) => !this.#types.has(type)).sort();
    for (let start = 0; start < missing.length; start += INSTANCE_TYPES_PER_REQUEST) {
      const batch = missing.slice(start, start + INSTANCE_TYPES_PER_REQUEST) as _InstanceType[];
      try {
        await this.#pages(async (token) => {
          const output = (await this.#send(
            region,
            region,
            new DescribeInstanceTypesCommand({
              InstanceTypes: batch,
              ...(token !== undefined ? { NextToken: token } : {}),
            }),
          )) as { InstanceTypes?: InstanceTypeInfo[]; NextToken?: string };
          for (const info of output.InstanceTypes ?? []) {
            if (info.InstanceType !== undefined) {
              const mib = info.MemoryInfo?.SizeInMiB;
              this.#types.set(info.InstanceType, {
                memoryBytes: mib === undefined ? undefined : mib * MIB,
                vcpus: info.VCpuInfo?.DefaultVCpus,
              });
            }
          }
          return output.NextToken;
        });
      } catch (error) {
        // The memory of an instance type is a detail of the VM, not the VM itself: where AWS
        // refuses the request or does not know a type, the VMs are still read, with 0 memory.
        const code = error instanceof AwsRequestError ? awsErrorCode(error.cause) : undefined;
        if (code === undefined || !TOLERATED_TYPE_CODES.has(code)) {
          throw error;
        }
      }
    }
  }

  /** Runs `page` with each `NextToken` until AWS gives none, or gives the same token again. */
  async #pages(page: (token: string | undefined) => Promise<string | undefined>): Promise<void> {
    const seen = new Set<string>();
    let token: string | undefined;
    do {
      token = await page(token);
      if (token === "" || (token !== undefined && seen.has(token))) {
        return;
      }
      if (token !== undefined) {
        seen.add(token);
      }
    } while (token !== undefined);
  }

  /**
   * Sends one read request with the current credentials. `readRegion` is the Region that the
   * request reads, where it reads one. Wraps a request error in an `AwsRequestError`.
   */
  async #send(
    clientRegion: string,
    readRegion: string | undefined,
    command: AwsEc2ReadCommand,
  ): Promise<object> {
    const client = await this.#client(clientRegion);
    try {
      return await client.send(command);
    } catch (error) {
      throw new AwsRequestError(operationOf(command), readRegion, error);
    }
  }

  /** As `#send`, for a Resource Explorer request. */
  async #sendExplorer(
    clientRegion: string,
    readRegion: string | undefined,
    command: AwsResourceExplorerReadCommand,
  ): Promise<object> {
    const resolved = await this.#current();
    let client = this.#explorers.get(clientRegion);
    if (client === undefined) {
      client = this.#sdk.resourceExplorer(clientRegion, resolved.credentials);
      this.#explorers.set(clientRegion, client);
    }
    try {
      return await client.send(command);
    } catch (error) {
      const operation = command instanceof ListIndexesCommand ? "ListIndexes" : "ListResources";
      throw new AwsRequestError(operation, readRegion, error, "Resource Explorer");
    }
  }

  /**
   * The current credentials. Where they changed, the EC2, Resource Explorer, and CloudWatch
   * clients built for the earlier ones are destroyed and dropped.
   */
  async #current(): Promise<ResolvedCredentials> {
    const resolved = await this.#credentials();
    if (this.#resolved !== resolved) {
      this.#dropResolved();
      this.#resolved = resolved;
    }
    return resolved;
  }

  /** The EC2 client of one Region for the current credentials. */
  async #client(region: string): Promise<AwsEc2ReadSender> {
    const resolved = await this.#current();
    let client = this.#clients.get(region);
    if (client === undefined) {
      client = this.#sdk.ec2(region, resolved.credentials);
      this.#clients.set(region, client);
    }
    return client;
  }

  /** The credentials for the next request, read again from the `CredentialSource`. */
  async #credentials(): Promise<ResolvedCredentials> {
    const values = this.#source.current();
    if (values === undefined) {
      throw new AwsCredentialError("unavailable");
    }
    const current = this.#resolved;
    if (
      current !== undefined &&
      current.values === values &&
      (current.renewAt === undefined || this.#clock.now() < current.renewAt)
    ) {
      return current;
    }
    const roleArn = values.roleArn?.reveal();
    if (roleArn === undefined) {
      const accessKeyId = values.accessKeyId?.reveal();
      const secretAccessKey = values.secretAccessKey?.reveal();
      if (accessKeyId === undefined || secretAccessKey === undefined) {
        throw new AwsCredentialError("missing");
      }
      const sessionToken = values.sessionToken?.reveal();
      return {
        values,
        credentials: {
          accessKeyId,
          secretAccessKey,
          ...(sessionToken !== undefined ? { sessionToken } : {}),
        },
      };
    }
    // Requests that run at once share one AssumeRole.
    if (this.#pending?.values !== values) {
      const promise = this.#assumeRole(values);
      this.#pending = { values, promise };
      promise.then(
        () => this.#clearPending(promise),
        () => this.#clearPending(promise),
      );
    }
    return this.#pending.promise;
  }

  #clearPending(promise: Promise<ResolvedCredentials>): void {
    if (this.#pending?.promise === promise) {
      this.#pending = undefined;
    }
  }

  async #assumeRole(values: CredentialValues): Promise<ResolvedCredentials> {
    // The caller found a `roleArn`, so the input is defined. A saved Cloud_Connection without the
    // deployment's ExternalId is a wiring fault, which throws through as it is.
    const { origin, deploymentExternalId } = this.#assumeRoleOf;
    const input = assumeRoleInput(origin, values, deploymentExternalId);
    if (input === undefined) {
      throw new AwsCredentialError("missing");
    }
    const sts = this.#sdk.sts(this.#homeRegion);
    let output: { Credentials?: AssumedCredentials };
    try {
      output = (await sts.send(new AssumeRoleCommand({ ...input }))) as {
        Credentials?: AssumedCredentials;
      };
    } catch (error) {
      throw new AwsCredentialError("assume-role-failed", error);
    } finally {
      sts.destroy?.();
    }
    const assumed = output.Credentials;
    if (
      assumed?.AccessKeyId === undefined ||
      assumed.SecretAccessKey === undefined ||
      assumed.SessionToken === undefined
    ) {
      throw new AwsCredentialError("assume-role-empty");
    }
    const expiration = assumed.Expiration;
    return {
      values,
      credentials: {
        accessKeyId: assumed.AccessKeyId,
        secretAccessKey: assumed.SecretAccessKey,
        sessionToken: assumed.SessionToken,
        ...(expiration !== undefined ? { expiration } : {}),
      },
      // Without an expiration, renew as AssumeRole's default session of one hour would end.
      renewAt: (expiration?.getTime() ?? this.#clock.now() + 60 * 60 * 1_000) - RENEW_BEFORE_MS,
    };
  }
}

/** The temporary credentials of an STS `AssumeRole` answer. */
interface AssumedCredentials {
  AccessKeyId?: string;
  SecretAccessKey?: string;
  SessionToken?: string;
  Expiration?: Date;
}

/**
 * The `ProviderResource` of a Resource Explorer `Resource` (generic-resources design choice 7,
 * step 7): `id = Arn`, `providerType = ResourceType`, the Region where it is not empty, no zones,
 * no name, and the tags of the `tags` property where the view includes it. A resource without an
 * ARN or a type is left out, since nothing could identify or label it.
 */
export function providerResourceOf(resource: Resource): ProviderResource | undefined {
  const { Arn: arn, ResourceType: type, Region: region } = resource;
  if (arn === undefined || arn === "" || type === undefined || type === "") {
    return undefined;
  }
  return {
    id: arn,
    providerType: type,
    ...(region !== undefined && region !== "" ? { region } : {}),
    tags: resourceTags(resource),
  };
}

/** The tags of the `tags` property, whose `Data` is a list of `{ Key, Value }`; `{}` without it. */
function resourceTags(resource: Resource): Record<string, string> {
  const data: unknown = resource.Properties?.find((property) => property.Name === "tags")?.Data;
  if (!Array.isArray(data)) {
    return {};
  }
  // A Map and `Object.fromEntries`, so that a tag named `__proto__` stays an own property.
  const tags = new Map<string, string>();
  for (const entry of data as unknown[]) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const { Key: key, Value: value } = entry as { Key?: unknown; Value?: unknown };
    if (typeof key === "string" && key !== "") {
      tags.set(key, typeof value === "string" ? value : "");
    }
  }
  return Object.fromEntries(tags);
}

/** The EC2 operation of a read command, for problem texts. */
function operationOf(command: AwsEc2ReadCommand): string {
  if (command instanceof DescribeRegionsCommand) return "DescribeRegions";
  if (command instanceof DescribeInstancesCommand) return "DescribeInstances";
  if (command instanceof DescribeInstanceStatusCommand) return "DescribeInstanceStatus";
  if (command instanceof DescribeNetworkInterfacesCommand) return "DescribeNetworkInterfaces";
  if (command instanceof DescribeSubnetsCommand) return "DescribeSubnets";
  if (command instanceof DescribeVpcsCommand) return "DescribeVpcs";
  if (command instanceof DescribeSecurityGroupsCommand) return "DescribeSecurityGroups";
  return "DescribeInstanceTypes";
}

// ---------------------------------------------------------------------------------------------
// Network interfaces and networks (network-topology design choice 10; Requirement 5 table)
// ---------------------------------------------------------------------------------------------

/** The ARN of an EC2 resource of the given type, such as `network-interface` or `vpc`. */
function ec2Arn(
  region: string,
  accountId: string | undefined,
  type: string,
  id: string,
): ProviderId {
  return `arn:${awsPartition(region)}:ec2:${region}:${accountId ?? ""}:${type}/${id}`;
}

/** The non-empty value of the `Name` tag, or undefined. */
function nameTag(
  tags: readonly { Key?: string | undefined; Value?: string | undefined }[] | undefined,
): string | undefined {
  const name = tags?.find((tag) => tag.Key === "Name")?.Value;
  return name === undefined || name === "" ? undefined : name;
}

/** A 12-digit AWS account id, or undefined for any other text, such as `amazon-elb`. */
function accountIdOf(text: string | undefined): string | undefined {
  return text !== undefined && /^\d{12}$/.test(text) ? text : undefined;
}

/** The private and public IP addresses of a network interface, each once, in AWS's order. */
function interfaceAddresses(networkInterface: NetworkInterface): string[] {
  const addresses: string[] = [];
  const add = (address: string | undefined): void => {
    const value = address?.toLowerCase();
    if (value !== undefined && value !== "" && !addresses.includes(value)) {
      addresses.push(value);
    }
  };
  add(networkInterface.PrivateIpAddress);
  add(networkInterface.Association?.PublicIp);
  for (const private_ of networkInterface.PrivateIpAddresses ?? []) {
    add(private_.PrivateIpAddress);
    add(private_.Association?.PublicIp);
  }
  for (const ipv6 of networkInterface.Ipv6Addresses ?? []) {
    add(ipv6.Ipv6Address);
  }
  return addresses;
}

/** The ARNs of a subnet and of its VPC. */
interface SubnetArns {
  readonly subnetId: ProviderId;
  readonly vpcId: ProviderId;
}

/** The subnet and VPC ARNs of the subnets of one Region, by subnet id. */
function subnetArnsOf(region: string, subnets: readonly Subnet[]): Map<string, SubnetArns> {
  const arns = new Map<string, SubnetArns>();
  for (const subnet of subnets) {
    if (subnet.SubnetId === undefined || subnet.VpcId === undefined) {
      continue;
    }
    arns.set(subnet.SubnetId, {
      subnetId: subnetArnOf(region, subnet, subnet.SubnetId),
      vpcId: ec2Arn(region, subnet.OwnerId, "vpc", subnet.VpcId),
    });
  }
  return arns;
}

function subnetArnOf(region: string, subnet: Subnet, subnetId: string): ProviderId {
  return subnet.SubnetArn !== undefined && subnet.SubnetArn !== ""
    ? subnet.SubnetArn
    : ec2Arn(region, subnet.OwnerId, "subnet", subnetId);
}

/**
 * The `ProviderNetworkInterface` of one EC2 network interface, or undefined where the interface
 * is no Virtual_Interface: each interface attached to an instance, and each detached one that
 * carries the record of a detach (Requirement 5 table; Requirement 8, criteria 13 and 17).
 * `isolationGroups` are the ids of the Region's isolation groups, and `subnets` the ARNs of the
 * Region's subnets; a subnet that the Region does not list takes the interface's own account.
 */
export function awsNetworkInterfaceOf(
  region: string,
  networkInterface: NetworkInterface,
  isolationGroups: ReadonlySet<string>,
  subnets: ReadonlyMap<string, SubnetArns>,
): ProviderNetworkInterface | undefined {
  const {
    NetworkInterfaceId: interfaceId,
    MacAddress: mac,
    SubnetId: subnetId,
    VpcId: vpcId,
    OwnerId: ownerId,
    Attachment: attachment,
  } = networkInterface;
  if (
    interfaceId === undefined ||
    interfaceId === "" ||
    mac === undefined ||
    mac === "" ||
    subnetId === undefined ||
    vpcId === undefined
  ) {
    return undefined;
  }
  const { connectionState, disconnectMethod } = NETWORK_STATE;
  const attachedInstance =
    attachment?.InstanceId !== undefined &&
    attachment.InstanceId !== "" &&
    attachment.Status !== "detached"
      ? attachment.InstanceId
      : undefined;

  let vmProviderId: ProviderId;
  let state: ProviderNetworkInterface["connectionState"];
  let method: ProviderNetworkInterface["disconnectMethod"];
  if (attachedInstance !== undefined) {
    const instanceOwner = accountIdOf(attachment?.InstanceOwnerId) ?? ownerId;
    vmProviderId = awsInstanceArn(region, instanceOwner, attachedInstance);
    const groups = networkInterface.Groups ?? [];
    const onlyIsolation = groups.length === 1 && isolationGroups.has(groups[0]?.GroupId ?? "");
    state = onlyIsolation ? connectionState.disconnected : connectionState.connected;
    method = attachment?.DeviceIndex === 0 ? disconnectMethod.block : disconnectMethod.detach;
  } else {
    const record = awsInterfaceRecordOf(networkInterface.TagSet ?? []);
    if (record?.method !== "detach") {
      return undefined;
    }
    vmProviderId = awsInstanceArn(region, ownerId, record.instanceId);
    state = connectionState.disconnected;
    // Only a secondary interface is ever detached, so the record is of the detach method.
    method = disconnectMethod.detach;
  }

  const arns = subnets.get(subnetId);
  return {
    id: ec2Arn(region, ownerId, "network-interface", interfaceId),
    name: nameTag(networkInterface.TagSet) ?? interfaceId,
    vmProviderId,
    mac: mac.toLowerCase(),
    ipAddresses: interfaceAddresses(networkInterface),
    connectionState: state,
    disconnectMethod: method,
    subnetId: arns?.subnetId ?? ec2Arn(region, ownerId, "subnet", subnetId),
    vpcId: arns?.vpcId ?? ec2Arn(region, ownerId, "vpc", vpcId),
  };
}

/** The `ProviderNetwork` of one EC2 subnet, with its zone (Requirement 5 table). */
export function awsSubnetNetworkOf(region: string, subnet: Subnet): ProviderNetwork | undefined {
  const subnetId = subnet.SubnetId;
  if (subnetId === undefined || subnetId === "") {
    return undefined;
  }
  const zone = subnet.AvailabilityZone;
  return {
    id: subnetArnOf(region, subnet, subnetId),
    name: nameTag(subnet.Tags) ?? subnetId,
    region,
    ...(zone !== undefined && zone !== "" ? { zone } : {}),
    kind: NETWORK_STATE.networkKind.subnet,
    ...(subnet.VpcId !== undefined && subnet.VpcId !== ""
      ? { virtualNetworkId: ec2Arn(region, subnet.OwnerId, "vpc", subnet.VpcId) }
      : {}),
  };
}

/** The `ProviderNetwork` of one VPC (Requirement 5 table). */
export function awsVpcNetworkOf(region: string, vpc: Vpc): ProviderNetwork | undefined {
  const vpcId = vpc.VpcId;
  if (vpcId === undefined || vpcId === "") {
    return undefined;
  }
  return {
    id: ec2Arn(region, vpc.OwnerId, "vpc", vpcId),
    name: nameTag(vpc.Tags) ?? vpcId,
    region,
    kind: NETWORK_STATE.networkKind.virtualNetwork,
  };
}
