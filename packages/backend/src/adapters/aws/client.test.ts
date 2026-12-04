import {
  DescribeInstanceStatusCommand,
  DescribeInstancesCommand,
  DescribeRegionsCommand,
  EC2ServiceException,
  type Instance,
  type InstanceStatus,
} from "@aws-sdk/client-ec2";
import { type AssumeRoleCommand, STSServiceException } from "@aws-sdk/client-sts";
import type { ConnectionId, ItemKey, ProviderId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { SecretValue } from "../../config/secrets.js";
import {
  AwsClient,
  type AwsCredentials,
  type AwsEc2ReadCommand,
  type AwsSdk,
  awsInstanceArn,
  awsInstanceVm,
  parseAwsInstanceArn,
} from "./client.js";

const SECRET = "wJalrXUtnFEMI-known-secret";
const ACCOUNT = "123456789012";

function ec2Error(name: string): EC2ServiceException {
  return new EC2ServiceException({
    name,
    $fault: "client",
    $metadata: {},
    message: `request carried ${SECRET}`,
  });
}

interface World {
  regions: string[];
  instances: Record<string, Instance[]>;
  statuses: Record<string, InstanceStatus[]>;
  /** Answers an error for the operation in the Region instead of the data. */
  fail?: (operation: string, region: string) => unknown;
}

interface Sent {
  region: string;
  operation: string;
  input: Record<string, unknown>;
  credentials: AwsCredentials;
}

function operationOf(command: AwsEc2ReadCommand): string {
  if (command instanceof DescribeRegionsCommand) return "DescribeRegions";
  if (command instanceof DescribeInstancesCommand) return "DescribeInstances";
  if (command instanceof DescribeInstanceStatusCommand) return "DescribeInstanceStatus";
  return "DescribeInstanceTypes";
}

function fakeSdk(world: World) {
  const sent: Sent[] = [];
  const assumed: string[] = [];
  const assumeInputs: Record<string, unknown>[] = [];
  let stsAnswer: () => Promise<object> = () =>
    Promise.resolve({
      Credentials: {
        AccessKeyId: "ASIA-assumed",
        SecretAccessKey: "assumed-secret",
        SessionToken: "assumed-token",
        Expiration: new Date(10 * 60 * 60 * 1_000),
      },
    });
  const sdk: AwsSdk = {
    ec2: (region, credentials) => ({
      send(command) {
        const operation = operationOf(command);
        const input = command.input as Record<string, unknown>;
        sent.push({ region, operation, input, credentials });
        const failure = world.fail?.(operation, region);
        if (failure !== undefined) {
          return Promise.reject(failure);
        }
        const ids = input.InstanceIds as string[] | undefined;
        const inRegion = (world.instances[region] ?? []).filter(
          (instance) => ids === undefined || ids.includes(instance.InstanceId ?? ""),
        );
        switch (operation) {
          case "DescribeRegions":
            return Promise.resolve({
              Regions: world.regions.map((RegionName) => ({ RegionName })),
            });
          case "DescribeInstances":
            if (ids !== undefined && inRegion.length === 0) {
              return Promise.reject(ec2Error("InvalidInstanceID.NotFound"));
            }
            // Two pages, one instance on each, to cover NextToken.
            if (input.NextToken === undefined && inRegion.length > 1) {
              return Promise.resolve({
                Reservations: [{ OwnerId: ACCOUNT, Instances: inRegion.slice(0, 1) }],
                NextToken: "page-2",
              });
            }
            return Promise.resolve({
              Reservations: [
                {
                  OwnerId: ACCOUNT,
                  Instances: input.NextToken === undefined ? inRegion : inRegion.slice(1),
                },
              ],
            });
          case "DescribeInstanceStatus":
            return Promise.resolve({ InstanceStatuses: world.statuses[region] ?? [] });
          default:
            return Promise.resolve({
              InstanceTypes: ((input.InstanceTypes as string[]) ?? []).map((type) => ({
                InstanceType: type,
                MemoryInfo: { SizeInMiB: 2048 },
                VCpuInfo: { DefaultVCpus: 2 },
              })),
            });
        }
      },
    }),
    resourceExplorer: () => ({
      send: () => Promise.reject(new Error("no Resource Explorer request in this test")),
    }),
    cloudWatch: () => ({
      send: () => Promise.reject(new Error("no CloudWatch request in this test")),
    }),
    sts: () => ({
      send(command: AssumeRoleCommand) {
        assumed.push(command.input.RoleArn ?? "");
        assumeInputs.push({ ...command.input });
        return stsAnswer();
      },
    }),
  };
  return {
    sdk,
    sent,
    assumed,
    assumeInputs,
    answerSts(answer: () => Promise<object>) {
      stsAnswer = answer;
    },
  };
}

function source(values: Record<string, string> | undefined) {
  let current =
    values === undefined
      ? undefined
      : Object.fromEntries(Object.entries(values).map(([k, v]) => [k, new SecretValue(v)]));
  return {
    current: () => current,
    set(next: Record<string, string>) {
      current = Object.fromEntries(Object.entries(next).map(([k, v]) => [k, new SecretValue(v)]));
    },
  };
}

const ACCESS_KEY = { accessKeyId: "AKIA-read", secretAccessKey: SECRET };

const RUNNING: Instance = {
  InstanceId: "i-0aaa",
  InstanceType: "t3.small",
  State: { Name: "running" },
  Placement: { AvailabilityZone: "eu-west-1a" },
  HibernationOptions: { Configured: true },
  Tags: [{ Key: "Name", Value: "web-1" }],
  PrivateIpAddress: "10.0.0.5",
  NetworkInterfaces: [
    {
      PrivateIpAddresses: [
        { PrivateIpAddress: "10.0.0.5", Association: { PublicIp: "203.0.113.7" } },
      ],
      Ipv6Addresses: [{ Ipv6Address: "2001:db8::5" }],
    },
  ],
  LaunchTime: new Date(Date.UTC(2026, 0, 2, 3, 4, 5)),
};

const HIBERNATED: Instance = {
  InstanceId: "i-0bbb",
  InstanceType: "m5.large",
  State: { Name: "stopped" },
  StateReason: { Code: "Client.UserInitiatedHibernate" },
  StateTransitionReason: "User initiated (2026-02-03 04:05:06 GMT)",
  CpuOptions: { CoreCount: 1, ThreadsPerCore: 2 },
};

const TERMINATED: Instance = { InstanceId: "i-0ccc", State: { Name: "terminated" } };

function world(overrides: Partial<World> = {}): World {
  return {
    regions: ["eu-west-1", "ap-south-1"],
    instances: { "eu-west-1": [RUNNING, HIBERNATED, TERMINATED] },
    statuses: {
      "eu-west-1": [
        {
          InstanceId: "i-0aaa",
          InstanceStatus: { Status: "ok" },
          SystemStatus: { Status: "impaired" },
        },
      ],
    },
    ...overrides,
  };
}

const KEY = "conn/x" as ItemKey;

describe("AwsClient.authenticate", () => {
  it("signs a DescribeRegions in the home Region with the access key", async () => {
    const fake = fakeSdk(world());
    const client = new AwsClient({ credentials: source(ACCESS_KEY), sdk: fake.sdk });
    expect(await client.authenticate()).toEqual({ outcome: "ok" });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({
      region: "us-east-1",
      operation: "DescribeRegions",
      credentials: { accessKeyId: "AKIA-read", secretAccessKey: SECRET },
    });
    expect(fake.assumed).toEqual([]);
  });

  it("assumes the roleArn through STS and signs with the temporary credentials", async () => {
    const fake = fakeSdk(world());
    const roleArn = `arn:aws:iam::${ACCOUNT}:role/reader`;
    const client = new AwsClient({
      credentials: source({ roleArn }),
      sdk: fake.sdk,
      clock: { now: () => 0 },
    });
    expect(await client.authenticate()).toEqual({ outcome: "ok" });
    expect(await client.regions()).toEqual(["ap-south-1", "eu-west-1"]);
    expect(fake.assumed).toEqual([roleArn]);
    // Without `assumeRole`, the input of a Backend_Configuration Cloud_Connection.
    expect(fake.assumeInputs).toEqual([{ RoleArn: roleArn, RoleSessionName: "rackwalk-read" }]);
    expect(fake.sent.map((entry) => entry.credentials.accessKeyId)).toEqual([
      "ASIA-assumed",
      "ASIA-assumed",
    ]);
  });

  it("sends a configured Cloud_Connection's input, with its externalId where it names one", async () => {
    const fake = fakeSdk(world());
    const roleArn = `arn:aws:iam::${ACCOUNT}:role/reader`;
    let asked = false;
    const client = new AwsClient({
      credentials: source({ roleArn, externalId: "partner-42" }),
      sdk: fake.sdk,
      clock: { now: () => 0 },
      assumeRole: {
        origin: { kind: "configured", id: "aws-demo" as ConnectionId },
        deploymentExternalId: () => {
          asked = true;
          return "never";
        },
      },
    });
    expect(await client.authenticate()).toEqual({ outcome: "ok" });
    expect(fake.assumeInputs).toEqual([
      { RoleArn: roleArn, RoleSessionName: "rackwalk-read", ExternalId: "partner-42" },
    ]);
    expect(asked).toBe(false);
  });

  it("sends the deployment's ExternalId and rackwalk-<id> for a saved Cloud_Connection, once for concurrent requests", async () => {
    const fake = fakeSdk(world());
    const roleArn = `arn:aws:iam::${ACCOUNT}:role/reader`;
    const id = "c11dfe5b-6ef4-4d46-bc2f-8b0324f20efa" as ConnectionId;
    const externalId = "Zk3v9QJ8pXbW2mT5nR7yL1cA4dF6hG0sK-uE_oI8qVw";
    let now = 0;
    const client = new AwsClient({
      credentials: source({ roleArn }),
      sdk: fake.sdk,
      clock: { now: () => now },
      assumeRole: { origin: { kind: "saved", id }, deploymentExternalId: () => externalId },
    });
    await Promise.all([client.authenticate(), client.regions(), client.regions()]);
    const expected = {
      RoleArn: roleArn,
      RoleSessionName: `rackwalk-${id}`,
      ExternalId: externalId,
    };
    expect(fake.assumeInputs).toEqual([expected]);
    // Renewed five minutes before the expiration of 10 hours, with the same input.
    now = 10 * 60 * 60 * 1_000 - 5 * 60 * 1_000 - 1;
    await client.regions();
    expect(fake.assumeInputs).toHaveLength(1);
    now += 1;
    await client.regions();
    expect(fake.assumeInputs).toEqual([expected, expected]);
  });

  it("reports a rejected credential as an authentication error without the SDK message", async () => {
    const fake = fakeSdk(world({ fail: () => ec2Error("AuthFailure") }));
    const client = new AwsClient({ credentials: source(ACCESS_KEY), sdk: fake.sdk });
    const result = await client.authenticate();
    expect(result.outcome).toBe("authentication-error");
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("reports a refused AssumeRole as an authentication error", async () => {
    const fake = fakeSdk(world());
    fake.answerSts(() =>
      Promise.reject(
        new STSServiceException({
          name: "AccessDenied",
          $fault: "client",
          $metadata: {},
          message: SECRET,
        }),
      ),
    );
    const client = new AwsClient({ credentials: source({ roleArn: "arn:x" }), sdk: fake.sdk });
    const result = await client.authenticate();
    expect(result.outcome).toBe("authentication-error");
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(fake.sent).toEqual([]);
  });

  it("counts a refused DescribeRegions as accepted credentials", async () => {
    const fake = fakeSdk(world({ fail: () => ec2Error("UnauthorizedOperation") }));
    const client = new AwsClient({ credentials: source(ACCESS_KEY), sdk: fake.sdk });
    expect(await client.authenticate()).toEqual({ outcome: "ok" });
  });

  it("fails without readable or complete credentials and sends nothing", async () => {
    const fake = fakeSdk(world());
    const unread = new AwsClient({ credentials: source(undefined), sdk: fake.sdk });
    expect((await unread.authenticate()).outcome).toBe("authentication-error");
    const partial = new AwsClient({
      credentials: source({ accessKeyId: "AKIA-read" }),
      sdk: fake.sdk,
    });
    expect((await partial.authenticate()).outcome).toBe("authentication-error");
    expect(fake.sent).toEqual([]);
  });

  it("signs with the values that the CredentialSource gives at each request", async () => {
    const fake = fakeSdk(world());
    const credentials = source(ACCESS_KEY);
    const client = new AwsClient({ credentials, sdk: fake.sdk });
    await client.authenticate();
    credentials.set({ accessKeyId: "AKIA-rotated", secretAccessKey: "rotated" });
    await client.authenticate();
    expect(fake.sent.map((entry) => entry.credentials.accessKeyId)).toEqual([
      "AKIA-read",
      "AKIA-rotated",
    ]);
  });
});

describe("AwsClient.instances", () => {
  it("reads every page of instances with their status checks and instance types", async () => {
    const fake = fakeSdk(world());
    const client = new AwsClient({ credentials: source(ACCESS_KEY), sdk: fake.sdk });
    const instances = await client.instances("eu-west-1");
    expect(instances.map((instance) => instance.instanceId)).toEqual([
      "i-0aaa",
      "i-0bbb",
      "i-0ccc",
    ]);
    expect(instances[0]).toMatchObject({
      region: "eu-west-1",
      accountId: ACCOUNT,
      name: "web-1",
      zone: "eu-west-1a",
      hibernationConfigured: true,
      vcpuCount: 2,
      memoryBytes: 2048 * 1024 * 1024,
      ipAddresses: ["10.0.0.5", "203.0.113.7", "2001:db8::5"],
      lastStateChange: Date.UTC(2026, 0, 2, 3, 4, 5),
      status: { instanceCheck: "ok", systemCheck: "impaired" },
    });
    expect(instances[1]).toMatchObject({
      stateReasonCode: "Client.UserInitiatedHibernate",
      vcpuCount: 2,
      lastStateChange: Date.UTC(2026, 1, 3, 4, 5, 6),
    });
    const statusRequest = fake.sent.find((entry) => entry.operation === "DescribeInstanceStatus");
    expect(statusRequest?.input.IncludeAllInstances).toBe(true);
    expect(fake.sent.every((entry) => entry.region === "eu-west-1")).toBe(true);
  });

  it("classifies UnauthorizedOperation on a Region's read as a refused read of that Region", async () => {
    const fake = fakeSdk(
      world({
        fail: (operation) =>
          operation === "DescribeInstances" ? ec2Error("UnauthorizedOperation") : undefined,
      }),
    );
    const client = new AwsClient({ credentials: source(ACCESS_KEY), sdk: fake.sdk });
    const error = await client.instances("eu-west-1").then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    const classified = client.classifyReadError(error);
    expect(classified).toMatchObject({ outcome: "refused", region: "eu-west-1" });
    expect(JSON.stringify(classified)).not.toContain(SECRET);
  });

  it("classifies throttling, rejected credentials, other AWS codes, and unknown errors", async () => {
    const classify = async (failure: unknown) => {
      const fake = fakeSdk(world({ fail: () => failure }));
      const client = new AwsClient({ credentials: source(ACCESS_KEY), sdk: fake.sdk });
      const error = await client.instances("eu-west-1").then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      return client.classifyReadError(error);
    };
    expect(await classify(ec2Error("RequestLimitExceeded"))).toMatchObject({
      outcome: "rate-limited",
    });
    expect(await classify(ec2Error("AuthFailure"))).toMatchObject({
      outcome: "authentication-error",
    });
    expect(await classify(ec2Error("InternalError"))).toMatchObject({
      outcome: "provider-error",
    });
    expect(await classify(new Error(`socket hang up ${SECRET}`))).toBeUndefined();
  });

  it("keeps the VMs with 0 memory where DescribeInstanceTypes is refused", async () => {
    const fake = fakeSdk(
      world({
        fail: (operation) =>
          operation === "DescribeInstanceTypes" ? ec2Error("UnauthorizedOperation") : undefined,
      }),
    );
    const client = new AwsClient({ credentials: source(ACCESS_KEY), sdk: fake.sdk });
    const instances = await client.instances("eu-west-1");
    expect(instances[0]?.memoryBytes).toBe(0);
  });
});

describe("AwsClient.readOne", () => {
  const arn = awsInstanceArn("eu-west-1", ACCOUNT, "i-0aaa");

  it("reads one instance of the Region that its ARN names", async () => {
    const fake = fakeSdk(world());
    const client = new AwsClient({
      credentials: source(ACCESS_KEY),
      sdk: fake.sdk,
      clock: { now: () => 42 },
    });
    const result = await client.readOne(KEY, arn);
    expect(result).toMatchObject({
      outcome: "ok",
      value: {
        result: "found",
        key: KEY,
        order: { basis: "timestamp", value: 42 },
        item: { category: "entity", providerId: arn, kind: "VM", name: "web-1" },
      },
    });
    const request = fake.sent.find((entry) => entry.operation === "DescribeInstances");
    expect(request?.input.InstanceIds).toEqual(["i-0aaa"]);
    expect(request?.region).toBe("eu-west-1");
  });

  it("gives not-found for an unknown, a terminated, and a malformed identifier", async () => {
    const fake = fakeSdk(world());
    const client = new AwsClient({ credentials: source(ACCESS_KEY), sdk: fake.sdk });
    for (const providerId of [
      awsInstanceArn("eu-west-1", ACCOUNT, "i-0fff"),
      awsInstanceArn("eu-west-1", ACCOUNT, "i-0ccc"),
      "i-0aaa" as ProviderId,
    ]) {
      const result = await client.readOne(KEY, providerId);
      expect(result).toMatchObject({ outcome: "ok", value: { result: "not-found" } });
    }
  });
});

describe("awsInstanceVm and the instance ARN", () => {
  it("maps an instance to a VM through the table, and a terminated one to no VM", () => {
    const base = {
      region: "ap-south-1",
      accountId: ACCOUNT,
      instanceId: "i-01",
      name: undefined,
      zone: undefined,
      stateName: "stopped",
      stateReasonCode: "Client.UserInitiatedHibernate",
      hibernationConfigured: true,
      vcpuCount: 4,
      memoryBytes: 8,
      ipAddresses: [],
      lastStateChange: 7,
      status: { events: [{ code: "instance-retirement", description: "retire" }] },
    };
    expect(awsInstanceVm(base)).toEqual({
      providerId: `arn:aws:ec2:ap-south-1:${ACCOUNT}:instance/i-01`,
      kind: "VM",
      name: "i-01",
      region: "ap-south-1",
      availabilityZone: "ap-south-1",
      healthSignals: [{ name: "status", value: "warning" }],
      fields: {
        powerState: "Suspended",
        vcpuCount: 4,
        memoryBytes: 8,
        ipAddresses: [],
        lastPowerChange: 7,
        canSuspend: true,
        tags: [],
      },
    });
    expect(awsInstanceVm({ ...base, stateName: "terminated" })).toBeUndefined();
  });

  it("round-trips the ARN in every partition", () => {
    for (const [region, partition] of [
      ["eu-west-1", "aws"],
      ["cn-north-1", "aws-cn"],
      ["us-gov-west-1", "aws-us-gov"],
    ] as const) {
      const arn = awsInstanceArn(region, ACCOUNT, "i-0abc");
      expect(arn.startsWith(`arn:${partition}:ec2:${region}:`)).toBe(true);
      expect(parseAwsInstanceArn(arn)).toEqual({
        region,
        accountId: ACCOUNT,
        instanceId: "i-0abc",
      });
    }
    expect(parseAwsInstanceArn("arn:aws:ec2:eu-west-1:1:volume/vol-1")).toBeUndefined();
  });
});
