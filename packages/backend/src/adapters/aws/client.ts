// The AWS provider client (administration design.md, "ProductionAdapter (backend)" and design
// choices 12 and 18; administration Req 2.2, 2.7, 2.24, 2.25).
//
// `AwsClient` implements `ProviderClient` over EC2 and is the `ProviderReadContext.client` of the
// AWS Provider_Supports. It is built from the Cloud_Connection's `CredentialSource` and sends read
// requests only (Req 2.7): the type of its EC2 sender admits the four read commands below and no
// other, so no request through it can change a resource. Operations and permission checks use a
// client built from the User's Cloud_Identity, never this one (Req 2.8; design choice 12).
//
// Credentials. The Cloud_Connection holds an IAM access key (`accessKeyId`, `secretAccessKey`,
// optional `sessionToken`) or a role to assume (`roleArn`), never both (design choice 18). The
// client reads the `CredentialSource` before each request, so values that the Inventory_Service
// reads again apply to the next request. For a `roleArn` it calls STS `AssumeRole` through the
// Rackwalk_Backend's own AWS identity (the SDK's default credential chain) and keeps the temporary
// credentials until five minutes before they expire. No value is logged or put in a message.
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
//
// Errors. A request error is rethrown wrapped in an `AwsRequestError` that names the EC2 operation
// and, where the request reads one Region, that Region, and holds the SDK error as its `cause`.
// `classifyReadError` turns it into the adapter's categories: `UnauthorizedOperation` is a refused
// read (Req 2.25); a rejected credential is an authentication error; a throttling code is a
// rate-limit response; any other error code from AWS is a provider error. A problem text holds the
// operation, the Region, and the AWS error code only, never the SDK message, which could echo a
// request value. An error without an AWS answer, such as a network failure, is left unclassified,
// and the adapter reports a provider error without its message.
import {
  type _InstanceType,
  DescribeInstanceStatusCommand,
  DescribeInstancesCommand,
  DescribeInstanceTypesCommand,
  DescribeRegionsCommand,
  EC2Client,
  type Instance,
  type InstanceStatus,
  type InstanceTypeInfo,
} from "@aws-sdk/client-ec2";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";
import {
  type AdapterResult,
  type AuthResult,
  COMPUTE_KINDS,
  type ItemKey,
  type ProviderId,
  type RawVm,
  type ReadResult,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import type { CredentialSource } from "../factory.js";
import {
  type ClassifiedReadError,
  type ProviderClient,
  zoneOrRegion,
} from "../production-adapter.js";
import { type Clock, SYSTEM_CLOCK } from "../runtime.js";
import { awsInstanceIsVm, awsPowerState } from "./power-state.js";
import { type AwsStatusInput, awsStatus } from "./status.js";

// ---------------------------------------------------------------------------------------------
// The injected SDK
// ---------------------------------------------------------------------------------------------

/** The EC2 commands that the read client sends: read requests only (Req 2.7). */
export type AwsEc2ReadCommand =
  | DescribeRegionsCommand
  | DescribeInstancesCommand
  | DescribeInstanceStatusCommand
  | DescribeInstanceTypesCommand;

/** The part of an EC2 client that `AwsClient` uses; a test passes a fake that answers per command. */
export interface AwsEc2ReadSender {
  send(command: AwsEc2ReadCommand): Promise<object>;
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
  /** The STS client of one Region, signing through the SDK's default credential chain. */
  sts(region: string): AwsStsSender;
}

/** The SDK clients of the AWS SDK v3. */
export const AWS_SDK: AwsSdk = Object.freeze({
  ec2: (region: string, credentials: AwsCredentials) => new EC2Client({ region, credentials }),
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

/** A failed EC2 request, with the operation and, where it reads one Region, the Region. */
export class AwsRequestError extends Error {
  readonly operation: string;
  readonly region: string | undefined;

  constructor(operation: string, region: string | undefined, cause: unknown) {
    super(`The EC2 request ${operation} failed`, { cause });
    this.name = "AwsRequestError";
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

/** The code of a refused request (Req 2.25). */
const REFUSED_CODE = "UnauthorizedOperation";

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
  if (code === REFUSED_CODE) {
    return {
      outcome: "refused",
      ...(error.region !== undefined ? { region: error.region } : {}),
      problem: `AWS refused the EC2 request ${error.operation}${where} for lack of permission`,
    };
  }
  if (AUTHENTICATION_CODES.has(code)) {
    return {
      outcome: "authentication-error",
      problem: `AWS rejected the credentials of the Cloud_Connection (${code})`,
    };
  }
  if (RATE_LIMIT_CODES.has(code)) {
    return {
      outcome: "rate-limited",
      problem: `AWS throttled the EC2 request ${error.operation}${where} (${code})`,
    };
  }
  return {
    outcome: "provider-error",
    problem: `AWS answered the EC2 request ${error.operation}${where} with ${code}`,
  };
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
}

/** The time before their expiration at which assumed-role credentials are renewed. */
const RENEW_BEFORE_MS = 5 * 60 * 1_000;

/** The name of the role session of the read client. */
const ROLE_SESSION_NAME = "rackwalk-read";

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

/** The read client of one AWS Cloud_Connection. */
export class AwsClient implements ProviderClient {
  readonly #source: CredentialSource;
  readonly #sdk: AwsSdk;
  readonly #clock: Clock;
  readonly #homeRegion: string;
  #resolved: ResolvedCredentials | undefined;
  #pending: { values: CredentialValues; promise: Promise<ResolvedCredentials> } | undefined;
  /** The EC2 client of each Region, for the credentials in `#resolved`. */
  #clients = new Map<string, AwsEc2ReadSender>();
  /** What `DescribeInstanceTypes` gave per instance type; the types do not change. */
  readonly #types = new Map<string, TypeInfo>();

  constructor(input: AwsClientInput) {
    this.#source = input.credentials;
    this.#sdk = input.sdk ?? AWS_SDK;
    this.#clock = input.clock ?? SYSTEM_CLOCK;
    this.#homeRegion = input.homeRegion ?? "us-east-1";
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

  classifyReadError(error: unknown): ClassifiedReadError | undefined {
    if (error instanceof AwsCredentialError) {
      return classifyCredentialError(error);
    }
    if (error instanceof AwsRequestError) {
      return classifyRequestError(error);
    }
    return undefined;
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

  /** The EC2 client of one Region for the current credentials. */
  async #client(region: string): Promise<AwsEc2ReadSender> {
    const resolved = await this.#credentials();
    if (this.#resolved !== resolved) {
      for (const client of this.#clients.values()) {
        client.destroy?.();
      }
      this.#clients = new Map();
      this.#resolved = resolved;
    }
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
      const promise = this.#assumeRole(values, roleArn);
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

  async #assumeRole(values: CredentialValues, roleArn: string): Promise<ResolvedCredentials> {
    const sts = this.#sdk.sts(this.#homeRegion);
    let output: { Credentials?: AssumedCredentials };
    try {
      output = (await sts.send(
        new AssumeRoleCommand({ RoleArn: roleArn, RoleSessionName: ROLE_SESSION_NAME }),
      )) as { Credentials?: AssumedCredentials };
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

/** The EC2 operation of a read command, for problem texts. */
function operationOf(command: AwsEc2ReadCommand): string {
  if (command instanceof DescribeRegionsCommand) return "DescribeRegions";
  if (command instanceof DescribeInstancesCommand) return "DescribeInstances";
  if (command instanceof DescribeInstanceStatusCommand) return "DescribeInstanceStatus";
  return "DescribeInstanceTypes";
}
