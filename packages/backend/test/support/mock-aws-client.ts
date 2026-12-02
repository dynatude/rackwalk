// A fake of the AWS SDK clients that `AwsClient` uses (administration tasks.md, task 7.9; design.md,
// "ProductionAdapter (backend)" and Testing Strategy; Req 2.5, 2.6, 2.14, 2.19, 2.23, 2.25).
//
// `mockAwsSdk` implements `AwsSdk` (src/adapters/aws/client.ts), so a test passes it as
// `AwsClientInput.sdk` and no test reaches AWS. The fake:
// - serves a given instance set: `DescribeRegions` gives the configured Regions (by default the
//   Regions of the instances), `DescribeInstances` and `DescribeInstanceStatus` give the instances
//   and status records of the Region that the EC2 client was built for, filtered by `InstanceIds`,
//   in pages of `pageSize` with a `NextToken`, and `DescribeInstanceTypes` gives the memory and vCPU
//   count of each requested type (2 vCPUs and 2,048 MiB unless `instanceTypes` sets them);
// - refuses chosen requests for lack of permission: a request for which `refuse` answers true
//   rejects with the EC2 error `UnauthorizedOperation`, and a refused `AssumeRole` with the STS
//   error `AccessDenied`;
// - fails authentication: while `failAuthentication` is set, every EC2 request rejects with
//   `AuthFailure` and every `AssumeRole` with `InvalidClientTokenId`;
// - answers `fail` with any other error, such as a throttling code (`ec2Error`) or a network error;
// - records every request, with the service, the Region, the operation, the input, and the
//   credentials that it was signed with, in `requests`, in the order sent.
//
// As in EC2, `DescribeInstances` naming only instances that the Region does not hold rejects with
// `InvalidInstanceID.NotFound`. The answers are SDK-shaped objects, so `AwsClient` reads them as it
// reads the real SDK's. The error messages carry `AWS_MOCK_SECRET`, so a test can check that no
// SDK message reaches a problem text.
//
// Resource Explorer (generic-resources tasks.md, task 4.1): `ListIndexes` gives `indexes` (by
// default a `LOCAL` index in every served Region) and `ListResources` gives the resources that
// the Region's index lists, or, in the Region of an `AGGREGATOR` index, those of every Region with
// an index. Both page on `NextToken` with at most `MaxResults` (and `pageSize`) items per page;
// each request's input, `MaxResults` included, is in `requests`. By default the resources are the
// served instances under `ec2:instance`, with their ARN and tags. A refused Resource Explorer
// request rejects with `AccessDeniedException`, or with the code that `refuse` returns.
//
// Network reads (network-topology tasks.md, task 5.1): `DescribeNetworkInterfaces`,
// `DescribeSubnets`, `DescribeVpcs`, and `DescribeSecurityGroups` give the `networkInterfaces`,
// `subnets`, `vpcs`, and `securityGroups` of the Region that the EC2 client was built for, paged
// on `NextToken` with at most `MaxResults` (and `pageSize`) items per page. `DescribeSecurityGroups`
// applies the `tag-key`, `tag:<key>`, `vpc-id`, and `group-id` filters. By default the fake serves
// none of them, and a refused one rejects with `UnauthorizedOperation` as every EC2 request does.
//
// CloudWatch (hall-polish tasks.md, task 30.1): `GetMetricData` answers each query of
// `MetricDataQueries` with the `metrics` value of the Region that the client was built for, the
// query's metric name, and the instance of its `InstanceId` dimension, as one value at the
// request's `StartTime`, and with no value where none is served. The results page on `NextToken`
// with at most `pageSize` per page. A request of more than 500 queries rejects with
// `ValidationError`, a refused one with `AccessDenied` (or the code that `refuse` returns), and
// an authentication failure with `InvalidClientTokenId`; `requests` records each request.
import {
  CloudWatchServiceException,
  type GetMetricDataCommand,
  type MetricDataQuery,
} from "@aws-sdk/client-cloudwatch";
import {
  DescribeInstanceStatusCommand,
  DescribeInstancesCommand,
  DescribeNetworkInterfacesCommand,
  DescribeRegionsCommand,
  DescribeSecurityGroupsCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
  EC2ServiceException,
  type Instance,
  type InstanceStatus,
  type NetworkInterface,
  type SecurityGroup,
  type Subnet,
  type Vpc,
} from "@aws-sdk/client-ec2";
import {
  ListIndexesCommand,
  type Resource,
  ResourceExplorer2ServiceException,
} from "@aws-sdk/client-resource-explorer-2";
import { STSServiceException } from "@aws-sdk/client-sts";
import {
  type AwsCredentials,
  type AwsEc2ReadCommand,
  type AwsResourceExplorerReadCommand,
  type AwsSdk,
  awsInstanceArn,
} from "../../src/adapters/aws/client.js";

/** A value that every error message of the fake carries, and no problem text may. */
export const AWS_MOCK_SECRET = "aws-mock-secret-wJalrXUtnFEMI";

/** The account that owns the instances unless an instance names another. */
export const AWS_MOCK_ACCOUNT = "123456789012";

/** The EC2 operations of `AwsEc2ReadCommand`, and STS `AssumeRole`. */
export type AwsMockOperation =
  | "DescribeRegions"
  | "DescribeInstances"
  | "DescribeInstanceStatus"
  | "DescribeInstanceTypes"
  | "DescribeNetworkInterfaces"
  | "DescribeSubnets"
  | "DescribeVpcs"
  | "DescribeSecurityGroups"
  | "ListIndexes"
  | "ListResources"
  | "GetMetricData"
  | "AssumeRole";

/** One request that the fake received. */
export interface AwsMockRequest {
  readonly service: "ec2" | "resource-explorer" | "cloudwatch" | "sts";
  /** The Region that the client was built for. */
  readonly region: string;
  readonly operation: AwsMockOperation;
  readonly input: Readonly<Record<string, unknown>>;
  /** The credentials that an EC2 request was signed with; absent for STS. */
  readonly credentials?: AwsCredentials;
}

/** One instance that the fake serves. */
export interface AwsMockInstance {
  readonly region: string;
  readonly instance: Instance;
  /** The `DescribeInstanceStatus` record of the instance; none where absent. */
  readonly status?: InstanceStatus;
  /** The `Reservation.OwnerId`; `AWS_MOCK_ACCOUNT` where absent. */
  readonly accountId?: string;
}

/** One Resource Explorer index that the fake serves. */
export interface AwsMockIndex {
  readonly region: string;
  readonly type: "LOCAL" | "AGGREGATOR";
}

/** One resource that the fake's Resource Explorer serves. */
export interface AwsMockResource {
  /** The Region whose index lists the resource. */
  readonly region: string;
  readonly resource: Resource;
}

/** One network interface that the fake serves. */
export interface AwsMockNetworkInterface {
  readonly region: string;
  readonly networkInterface: NetworkInterface;
}

/** One subnet that the fake serves. */
export interface AwsMockSubnet {
  readonly region: string;
  /**
   * The `DescribeSubnets` record as given. Its `VpcId` and `OwnerId` are what the client reads for
   * the subnet's `virtualNetworkId` (network-topology design choice 15), as for the
   * subnet ARNs of interfaces; a test gives both for the VPC ARN to carry the owning account.
   */
  readonly subnet: Subnet;
}

/** One VPC that the fake serves. */
export interface AwsMockVpc {
  readonly region: string;
  readonly vpc: Vpc;
}

/** One security group that the fake serves. */
export interface AwsMockSecurityGroup {
  readonly region: string;
  readonly securityGroup: SecurityGroup;
}

/**
 * One CloudWatch metric value that the fake serves for an instance: the value of the statistic
 * that the request names (an Average percentage for `CPUUtilization`, a Sum of bytes for
 * `NetworkIn` and `NetworkOut`).
 */
export interface AwsMockMetric {
  readonly region: string;
  readonly instanceId: string;
  readonly metricName: "CPUUtilization" | "NetworkIn" | "NetworkOut";
  readonly value: number;
}

/** The most queries that one `GetMetricData` request may hold. */
export const AWS_MOCK_MAX_METRIC_QUERIES = 500;

/** The codes with which a refused Resource Explorer request rejects. */
export type AwsMockExplorerRefusal = "AccessDeniedException" | "UnauthorizedException";

/** The memory and vCPU count of one instance type. */
export interface AwsMockInstanceType {
  readonly memoryMiB: number;
  readonly vcpus: number;
}

/** The fake's state. Every field can be changed between requests through `MockAwsSdk.world`. */
export interface AwsMockWorld {
  instances: readonly AwsMockInstance[];
  /** The enabled Regions; the distinct Regions of `instances`, sorted, where absent. */
  regions?: readonly string[];
  instanceTypes?: Readonly<Record<string, AwsMockInstanceType>>;
  /**
   * The Resource Explorer indexes; a `LOCAL` index in each Region of `regions` (or of the
   * instances) where absent.
   */
  indexes?: readonly AwsMockIndex[];
  /** The Resource Explorer resources; the instances under `ec2:instance` where absent. */
  resources?: readonly AwsMockResource[];
  /** The network interfaces of `DescribeNetworkInterfaces`; none where absent. */
  networkInterfaces?: readonly AwsMockNetworkInterface[];
  /** The subnets of `DescribeSubnets`; none where absent. */
  subnets?: readonly AwsMockSubnet[];
  /** The VPCs of `DescribeVpcs`; none where absent. */
  vpcs?: readonly AwsMockVpc[];
  /** The security groups of `DescribeSecurityGroups`; none where absent. */
  securityGroups?: readonly AwsMockSecurityGroup[];
  /** The CloudWatch metric values of `GetMetricData`; none where absent. */
  metrics?: readonly AwsMockMetric[];
  /**
   * The most instances, status records, indexes, resources, or network items per page; all on
   * one page where absent. A Resource Explorer page and a page of network items also hold at
   * most the request's `MaxResults`.
   */
  pageSize?: number;
  /**
   * Refuses the request for lack of permission where it answers true or a code. A refused
   * Resource Explorer request rejects with the code, `AccessDeniedException` for true.
   */
  refuse?: (request: AwsMockRequest) => boolean | AwsMockExplorerRefusal;
  /** While true, every request fails authentication. */
  failAuthentication?: boolean;
  /** Answers the request with this error instead, where it returns one. */
  fail?: (request: AwsMockRequest) => unknown;
  /** The temporary credentials of `AssumeRole`. */
  assumedCredentials?: Required<AwsCredentials>;
}

export interface MockAwsSdk {
  readonly sdk: AwsSdk;
  /** Every request, in the order sent. */
  readonly requests: AwsMockRequest[];
  /** The fake's state; change it to change the next answers. */
  readonly world: AwsMockWorld;
  /** The requests of one operation. */
  requestsOf(operation: AwsMockOperation): AwsMockRequest[];
}

/** An EC2 error as the SDK throws it, with the given AWS error code. */
export function ec2Error(code: string): EC2ServiceException {
  return new EC2ServiceException({
    name: code,
    $fault: "client",
    $metadata: { httpStatusCode: 400 },
    message: `EC2 answered ${code} to a request carrying ${AWS_MOCK_SECRET}`,
  });
}

/** A Resource Explorer error as the SDK throws it, with the given AWS error code. */
export function resourceExplorerError(code: string): ResourceExplorer2ServiceException {
  const status =
    code === "AccessDeniedException" ? 403 : code === "UnauthorizedException" ? 401 : 400;
  return new ResourceExplorer2ServiceException({
    name: code,
    $fault: "client",
    $metadata: { httpStatusCode: status },
    message: `Resource Explorer answered ${code} to a request carrying ${AWS_MOCK_SECRET}`,
  });
}

/** A CloudWatch error as the SDK throws it, with the given AWS error code. */
export function cloudWatchError(code: string): CloudWatchServiceException {
  const status = code === "AccessDenied" || code === "AccessDeniedException" ? 403 : 400;
  return new CloudWatchServiceException({
    name: code,
    $fault: "client",
    $metadata: { httpStatusCode: status },
    message: `CloudWatch answered ${code} to a request carrying ${AWS_MOCK_SECRET}`,
  });
}

/** Answers one `GetMetricData` request of one Region from the world. */
function answerCloudWatch(
  world: AwsMockWorld,
  region: string,
  input: Readonly<Record<string, unknown>>,
): object {
  const queries = (input.MetricDataQueries as readonly MetricDataQuery[] | undefined) ?? [];
  if (queries.length > AWS_MOCK_MAX_METRIC_QUERIES) {
    throw cloudWatchError("ValidationError");
  }
  const start = input.StartTime instanceof Date ? input.StartTime : new Date(0);
  const results = queries.map((query) => {
    const metric = query.MetricStat?.Metric;
    const instanceId = metric?.Dimensions?.find((d) => d.Name === "InstanceId")?.Value;
    const served =
      metric?.Namespace === "AWS/EC2"
        ? world.metrics?.find(
            (entry) =>
              entry.region === region &&
              entry.instanceId === instanceId &&
              entry.metricName === metric.MetricName,
          )
        : undefined;
    return {
      Id: query.Id,
      Label: metric?.MetricName,
      StatusCode: "Complete",
      Timestamps: served === undefined ? [] : [start],
      Values: served === undefined ? [] : [served.value],
    };
  });
  const { items, NextToken } = page(results, input.NextToken, world.pageSize);
  return { MetricDataResults: items, ...(NextToken !== undefined ? { NextToken } : {}) };
}

/** An STS error as the SDK throws it, with the given AWS error code. */
export function stsError(code: string): STSServiceException {
  return new STSServiceException({
    name: code,
    $fault: "client",
    $metadata: { httpStatusCode: 403 },
    message: `STS answered ${code} to a request carrying ${AWS_MOCK_SECRET}`,
  });
}

/** Refuses every request of the operations, in every Region or in the listed ones. */
export function refuseOperations(
  operations: readonly AwsMockOperation[],
  regions?: readonly string[],
): (request: AwsMockRequest) => boolean {
  return (request) =>
    operations.includes(request.operation) &&
    (regions === undefined || regions.includes(request.region));
}

const DEFAULT_TYPE: AwsMockInstanceType = { memoryMiB: 2048, vcpus: 2 };

const DEFAULT_ASSUMED: Required<AwsCredentials> = {
  accessKeyId: "ASIA-mock-assumed",
  secretAccessKey: "mock-assumed-secret",
  sessionToken: "mock-assumed-token",
  expiration: new Date(Date.UTC(2100, 0, 1)),
};

function operationOf(command: AwsEc2ReadCommand): AwsMockOperation {
  if (command instanceof DescribeRegionsCommand) return "DescribeRegions";
  if (command instanceof DescribeInstancesCommand) return "DescribeInstances";
  if (command instanceof DescribeInstanceStatusCommand) return "DescribeInstanceStatus";
  if (command instanceof DescribeNetworkInterfacesCommand) return "DescribeNetworkInterfaces";
  if (command instanceof DescribeSubnetsCommand) return "DescribeSubnets";
  if (command instanceof DescribeVpcsCommand) return "DescribeVpcs";
  if (command instanceof DescribeSecurityGroupsCommand) return "DescribeSecurityGroups";
  return "DescribeInstanceTypes";
}

/** The page size of a request: `MaxResults` and `pageSize`, whichever is smaller. */
function pageSizeOf(
  world: AwsMockWorld,
  input: Readonly<Record<string, unknown>>,
): number | undefined {
  const maxResults = typeof input.MaxResults === "number" ? input.MaxResults : undefined;
  return maxResults === undefined
    ? world.pageSize
    : Math.min(maxResults, world.pageSize ?? Number.POSITIVE_INFINITY);
}

/**
 * Whether a security group matches every filter: `tag-key`, `tag:<key>`, `vpc-id`, and
 * `group-id` as EC2 reads them; any other filter name matches every group.
 */
function securityGroupMatches(
  group: SecurityGroup,
  filters: readonly { Name?: string; Values?: string[] }[],
): boolean {
  return filters.every(({ Name: name, Values: values = [] }) => {
    const tags = group.Tags ?? [];
    if (name === "tag-key") {
      return tags.some((tag) => tag.Key !== undefined && values.includes(tag.Key));
    }
    if (name === "vpc-id") {
      return values.includes(group.VpcId ?? "");
    }
    if (name === "group-id") {
      return values.includes(group.GroupId ?? "");
    }
    if (name?.startsWith("tag:") === true) {
      const key = name.slice("tag:".length);
      return tags.some((tag) => tag.Key === key && values.includes(tag.Value ?? ""));
    }
    return true;
  });
}

/** Answers one network read request from the world: the items of the Region, paged. */
function answerNetwork(
  world: AwsMockWorld,
  region: string,
  operation: AwsMockOperation,
  input: Readonly<Record<string, unknown>>,
): object {
  const size = pageSizeOf(world, input);
  const paged = <T>(field: string, items: readonly T[]): object => {
    const { items: slice, NextToken } = page(items, input.NextToken, size);
    return { [field]: slice, ...(NextToken !== undefined ? { NextToken } : {}) };
  };
  switch (operation) {
    case "DescribeNetworkInterfaces":
      return paged(
        "NetworkInterfaces",
        (world.networkInterfaces ?? [])
          .filter((entry) => entry.region === region)
          .map((entry) => entry.networkInterface),
      );
    case "DescribeSubnets":
      return paged(
        "Subnets",
        (world.subnets ?? [])
          .filter((entry) => entry.region === region)
          .map((entry) => entry.subnet),
      );
    case "DescribeVpcs":
      return paged(
        "Vpcs",
        (world.vpcs ?? []).filter((entry) => entry.region === region).map((entry) => entry.vpc),
      );
    default: {
      const filters = (input.Filters as { Name?: string; Values?: string[] }[] | undefined) ?? [];
      return paged(
        "SecurityGroups",
        (world.securityGroups ?? [])
          .filter((entry) => entry.region === region)
          .map((entry) => entry.securityGroup)
          .filter((group) => securityGroupMatches(group, filters)),
      );
    }
  }
}

const NETWORK_OPERATIONS: ReadonlySet<AwsMockOperation> = new Set([
  "DescribeNetworkInterfaces",
  "DescribeSubnets",
  "DescribeVpcs",
  "DescribeSecurityGroups",
]);

/** One page of `items` from the `NextToken` (the start index) with `pageSize` items. */
function page<T>(
  items: readonly T[],
  token: unknown,
  pageSize: number | undefined,
): { items: T[]; NextToken?: string } {
  const start = typeof token === "string" ? Number(token) : 0;
  const size = pageSize === undefined || pageSize < 1 ? items.length : pageSize;
  const end = start + Math.max(size, 1);
  const slice = items.slice(start, end);
  return end < items.length ? { items: slice, NextToken: String(end) } : { items: slice };
}

/** Answers one EC2 read request from the world. */
function answerEc2(
  world: AwsMockWorld,
  region: string,
  operation: AwsMockOperation,
  input: Readonly<Record<string, unknown>>,
): object {
  if (NETWORK_OPERATIONS.has(operation)) {
    return answerNetwork(world, region, operation, input);
  }
  const ids = input.InstanceIds as readonly string[] | undefined;
  const inRegion = world.instances.filter(
    (entry) =>
      entry.region === region &&
      (ids === undefined || ids.includes(entry.instance.InstanceId ?? "")),
  );
  switch (operation) {
    case "DescribeRegions": {
      return { Regions: servedRegions(world).map((RegionName) => ({ RegionName })) };
    }
    case "DescribeInstances": {
      if (ids !== undefined && inRegion.length === 0) {
        throw ec2Error("InvalidInstanceID.NotFound");
      }
      const { items, NextToken } = page(inRegion, input.NextToken, world.pageSize);
      // One reservation per instance, so instances of different accounts keep their owner.
      return {
        Reservations: items.map((entry) => ({
          OwnerId: entry.accountId ?? AWS_MOCK_ACCOUNT,
          Instances: [entry.instance],
        })),
        ...(NextToken !== undefined ? { NextToken } : {}),
      };
    }
    case "DescribeInstanceStatus": {
      const statuses = inRegion.flatMap((entry) =>
        entry.status === undefined
          ? []
          : [{ InstanceId: entry.instance.InstanceId, ...entry.status }],
      );
      const { items, NextToken } = page(statuses, input.NextToken, world.pageSize);
      return { InstanceStatuses: items, ...(NextToken !== undefined ? { NextToken } : {}) };
    }
    default: {
      const types = (input.InstanceTypes as readonly string[] | undefined) ?? [];
      return {
        InstanceTypes: types.map((type) => {
          const info = world.instanceTypes?.[type] ?? DEFAULT_TYPE;
          return {
            InstanceType: type,
            MemoryInfo: { SizeInMiB: info.memoryMiB },
            VCpuInfo: { DefaultVCpus: info.vcpus },
          };
        }),
      };
    }
  }
}

/**
 * The served Regions: `regions`, or the distinct Regions of the instances and the network items,
 * sorted.
 */
function servedRegions(world: AwsMockWorld): readonly string[] {
  if (world.regions !== undefined) {
    return world.regions;
  }
  const entries: readonly { readonly region: string }[] = [
    ...world.instances,
    ...(world.networkInterfaces ?? []),
    ...(world.subnets ?? []),
    ...(world.vpcs ?? []),
    ...(world.securityGroups ?? []),
  ];
  return [...new Set(entries.map((entry) => entry.region))].sort();
}

/** Whether `refuse` refuses the request. */
function refused(world: AwsMockWorld, request: AwsMockRequest): boolean {
  const answer = world.refuse?.(request);
  return answer !== undefined && answer !== false;
}

/** The served instances as Resource Explorer lists them, under `ec2:instance`. */
function instanceResources(world: AwsMockWorld): AwsMockResource[] {
  return world.instances.flatMap((entry) => {
    const instanceId = entry.instance.InstanceId;
    if (instanceId === undefined || instanceId === "") {
      return [];
    }
    const tags = (entry.instance.Tags ?? []).flatMap((tag) =>
      tag.Key === undefined ? [] : [{ Key: tag.Key, Value: tag.Value ?? "" }],
    );
    const resource: Resource = {
      Arn: awsInstanceArn(entry.region, entry.accountId ?? AWS_MOCK_ACCOUNT, instanceId),
      OwningAccountId: entry.accountId ?? AWS_MOCK_ACCOUNT,
      Region: entry.region,
      ResourceType: "ec2:instance",
      Service: "ec2",
      Properties: [{ Name: "tags", Data: tags }],
    };
    return [{ region: entry.region, resource }];
  });
}

/** Answers one Resource Explorer read request from the world. */
function answerExplorer(
  world: AwsMockWorld,
  region: string,
  operation: AwsMockOperation,
  input: Readonly<Record<string, unknown>>,
): object {
  const maxResults = typeof input.MaxResults === "number" ? input.MaxResults : undefined;
  const pageSize =
    maxResults === undefined
      ? world.pageSize
      : Math.min(maxResults, world.pageSize ?? Number.POSITIVE_INFINITY);
  const indexes =
    world.indexes ??
    servedRegions(world).map(
      (indexRegion): AwsMockIndex => ({ region: indexRegion, type: "LOCAL" }),
    );
  if (operation === "ListIndexes") {
    const { items, NextToken } = page(indexes, input.NextToken, pageSize);
    return {
      Indexes: items.map((index) => ({
        Region: index.region,
        Type: index.type,
        Arn: `arn:aws:resource-explorer-2:${index.region}:${AWS_MOCK_ACCOUNT}:index/mock`,
      })),
      ...(NextToken !== undefined ? { NextToken } : {}),
    };
  }
  const own = indexes.find((index) => index.region === region);
  if (own === undefined) {
    // Without an index, the Region has no default view.
    throw resourceExplorerError("UnauthorizedException");
  }
  const indexed = new Set(indexes.map((index) => index.region));
  const listed = (world.resources ?? instanceResources(world)).filter((entry) =>
    own.type === "AGGREGATOR" ? indexed.has(entry.region) : entry.region === region,
  );
  const { items, NextToken } = page(listed, input.NextToken, pageSize);
  return {
    Resources: items.map((entry) => entry.resource),
    ...(NextToken !== undefined ? { NextToken } : {}),
  };
}

function explorerOperationOf(command: AwsResourceExplorerReadCommand): AwsMockOperation {
  return command instanceof ListIndexesCommand ? "ListIndexes" : "ListResources";
}

/** A fake `AwsSdk` over the given world. */
export function mockAwsSdk(world: AwsMockWorld = { instances: [] }): MockAwsSdk {
  const requests: AwsMockRequest[] = [];
  const sdk: AwsSdk = {
    resourceExplorer: (region, credentials) => ({
      send(command) {
        const operation = explorerOperationOf(command);
        const input = { ...(command.input as Record<string, unknown>) };
        const request: AwsMockRequest = {
          service: "resource-explorer",
          region,
          operation,
          input,
          credentials,
        };
        requests.push(request);
        try {
          if (world.failAuthentication === true) {
            throw resourceExplorerError("UnrecognizedClientException");
          }
          const refusal = world.refuse?.(request);
          if (refusal !== undefined && refusal !== false) {
            throw resourceExplorerError(refusal === true ? "AccessDeniedException" : refusal);
          }
          const failure = world.fail?.(request);
          if (failure !== undefined) {
            throw failure;
          }
          return Promise.resolve(answerExplorer(world, region, operation, input));
        } catch (error) {
          return Promise.reject(error);
        }
      },
    }),
    cloudWatch: (region, credentials) => ({
      send(command: GetMetricDataCommand) {
        const input: Record<string, unknown> = { ...command.input };
        const request: AwsMockRequest = {
          service: "cloudwatch",
          region,
          operation: "GetMetricData",
          input,
          credentials,
        };
        requests.push(request);
        try {
          if (world.failAuthentication === true) {
            throw cloudWatchError("InvalidClientTokenId");
          }
          const refusal = world.refuse?.(request);
          if (refusal !== undefined && refusal !== false) {
            throw cloudWatchError(refusal === true ? "AccessDenied" : refusal);
          }
          const failure = world.fail?.(request);
          if (failure !== undefined) {
            throw failure;
          }
          return Promise.resolve(answerCloudWatch(world, region, input));
        } catch (error) {
          return Promise.reject(error);
        }
      },
    }),
    ec2: (region, credentials) => ({
      send(command) {
        const operation = operationOf(command);
        const input = { ...(command.input as Record<string, unknown>) };
        const request: AwsMockRequest = { service: "ec2", region, operation, input, credentials };
        requests.push(request);
        try {
          if (world.failAuthentication === true) {
            throw ec2Error("AuthFailure");
          }
          if (refused(world, request)) {
            throw ec2Error("UnauthorizedOperation");
          }
          const failure = world.fail?.(request);
          if (failure !== undefined) {
            throw failure;
          }
          return Promise.resolve(answerEc2(world, region, operation, input));
        } catch (error) {
          return Promise.reject(error);
        }
      },
    }),
    sts: (region) => ({
      send(command) {
        const input: Record<string, unknown> = { ...command.input };
        const request: AwsMockRequest = { service: "sts", region, operation: "AssumeRole", input };
        requests.push(request);
        if (world.failAuthentication === true) {
          return Promise.reject(stsError("InvalidClientTokenId"));
        }
        if (refused(world, request)) {
          return Promise.reject(stsError("AccessDenied"));
        }
        const failure = world.fail?.(request);
        if (failure !== undefined) {
          return Promise.reject(failure);
        }
        const assumed = world.assumedCredentials ?? DEFAULT_ASSUMED;
        return Promise.resolve({
          Credentials: {
            AccessKeyId: assumed.accessKeyId,
            SecretAccessKey: assumed.secretAccessKey,
            SessionToken: assumed.sessionToken,
            Expiration: assumed.expiration,
          },
        });
      },
    }),
  };
  return {
    sdk,
    requests,
    world,
    requestsOf: (operation) => requests.filter((request) => request.operation === operation),
  };
}
