// Unit tests of the AWS activity read (hall-polish tasks.md, task 30.1; Req 26.5, 26.6, 26.19)
// with the fake of test/support/mock-aws-client.ts: CloudWatch `GetMetricData` only, the last
// complete period of 5 minutes, at most 500 metrics per request, bytes turned into bits per
// second, and the activity feature and `readActivity` only while the Activity_Interval is above 0.
import {
  ACTIVITY_FEATURES,
  type CloudConnection,
  COMPUTE_KINDS,
  type ComputeItems,
  type ConnectionId,
  type KindName,
  type ProviderId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../../test/support/fake-runtime.js";
import {
  AWS_MOCK_ACCOUNT,
  type AwsMockInstance,
  type AwsMockMetric,
  cloudWatchError,
  mockAwsSdk,
} from "../../../test/support/mock-aws-client.js";
import { SecretValue } from "../../config/secrets.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../../extensions/registry.js";
import { createCloudAdapter, DEFAULT_ADAPTER_CONSTRUCTORS } from "../factory.js";
import { ProductionAdapter } from "../production-adapter.js";
import { PRODUCTION_ADAPTER_CONSTRUCTORS } from "../production-adapters.js";
import { providerCapabilitySet, providerSupportsFor } from "../provider-support.js";
import { AwsClient, awsActivityPeriod, awsInstanceArn } from "./client.js";
import { AWS_CLOUD_SIGN_IN } from "./sign-in-flow.js";

const KEY = Object.freeze({
  current: () => ({
    accessKeyId: new SecretValue("AKIA-activity"),
    secretAccessKey: new SecretValue("activity-secret"),
  }),
});

/** 2026-01-02 12:07:30 UTC: the last complete period runs from 12:00 to 12:05. */
const NOW = Date.UTC(2026, 0, 2, 12, 7, 30);
const clock = { now: () => NOW };

const instance = (region: string, index: number): AwsMockInstance => ({
  region,
  instance: {
    InstanceId: `i-${index.toString(16).padStart(8, "0")}`,
    State: { Name: "running" },
    Placement: { AvailabilityZone: `${region}a` },
  },
});

const vmsOf = (instances: readonly AwsMockInstance[]): ComputeItems => ({
  regions: [],
  availabilityZones: [],
  entities: instances.map((entry) => ({
    providerId: awsInstanceArn(entry.region, AWS_MOCK_ACCOUNT, entry.instance.InstanceId ?? ""),
    kind: COMPUTE_KINDS.vm,
    name: entry.instance.InstanceId ?? "",
    region: entry.region,
  })),
});

const NIC_KIND = "Virtual_Interface" as KindName;

const FIRST = instance("eu-west-1", 0);
const METRICS: AwsMockMetric[] = [
  { region: "eu-west-1", instanceId: "i-00000000", metricName: "CPUUtilization", value: 42.5 },
  // 3,750,000 bytes in 300 seconds are 100,000 bits per second.
  { region: "eu-west-1", instanceId: "i-00000000", metricName: "NetworkIn", value: 3_750_000 },
  { region: "eu-west-1", instanceId: "i-00000000", metricName: "NetworkOut", value: 0 },
];

describe("AwsClient.readActivity", () => {
  it("reads three EC2 metrics per instance through GetMetricData only, in batches of 500", async () => {
    // 200 instances in one Region are 600 metrics: a request of 500, paged, and one of 100.
    const instances = [
      ...Array.from({ length: 200 }, (_, i) => instance("eu-west-1", i)),
      instance("us-east-1", 500),
    ];
    const mock = mockAwsSdk({ instances, metrics: METRICS, pageSize: 300 });
    const client = new AwsClient({ credentials: KEY, sdk: mock.sdk, clock });
    const items = await client.readActivity({
      compute: vmsOf(instances),
      features: [ACTIVITY_FEATURES.vmActivity],
    });

    expect(new Set(mock.requests.map((r) => `${r.service}:${r.operation}`))).toEqual(
      new Set(["cloudwatch:GetMetricData"]),
    );
    // The Regions are read at once, so only the order within each Region is fixed.
    const sizes = [...mock.requests]
      .sort((a, b) => a.region.localeCompare(b.region))
      .map((r) => [
        r.region,
        (r.input.MetricDataQueries as unknown[]).length,
        r.input.NextToken ?? null,
      ]);
    expect(sizes).toEqual([
      ["eu-west-1", 500, null],
      ["eu-west-1", 500, "300"],
      ["eu-west-1", 100, null],
      ["us-east-1", 3, null],
    ]);
    const { start, end } = awsActivityPeriod(NOW);
    expect(start.toISOString()).toBe("2026-01-02T12:00:00.000Z");
    expect(end.toISOString()).toBe("2026-01-02T12:05:00.000Z");
    const first = mock.requests.find((r) => r.region === "eu-west-1")?.input;
    expect(first?.StartTime).toEqual(start);
    expect(first?.EndTime).toEqual(end);
    const stats = ((first?.MetricDataQueries ?? []) as { MetricStat: unknown }[])
      .slice(0, 3)
      .map((query) => query.MetricStat);
    expect(stats).toEqual(
      [
        ["CPUUtilization", "Average"],
        ["NetworkIn", "Sum"],
        ["NetworkOut", "Sum"],
      ].map(([MetricName, Stat]) => ({
        Metric: {
          Namespace: "AWS/EC2",
          MetricName,
          Dimensions: [{ Name: "InstanceId", Value: "i-00000000" }],
        },
        Period: 300,
        Stat,
      })),
    );

    // Only the instance with served metrics reports, with no memory and no interface values.
    expect(items).toEqual([
      {
        category: "entity",
        kind: COMPUTE_KINDS.vm,
        providerId: awsInstanceArn("eu-west-1", AWS_MOCK_ACCOUNT, "i-00000000"),
        values: {
          cpuUtilization: 42.5,
          networkInBitsPerSecond: 100_000,
          networkOutBitsPerSecond: 0,
        },
      },
    ]);
  });

  it("reads nothing without vm-activity, and classifies a refusal and a throttling", async () => {
    const mock = mockAwsSdk({ instances: [FIRST], metrics: METRICS });
    const client = new AwsClient({ credentials: KEY, sdk: mock.sdk, clock });
    const compute = vmsOf([FIRST]);
    expect(await client.readActivity({ compute, features: [] })).toEqual([]);
    expect(mock.requests).toEqual([]);

    mock.world.refuse = () => true;
    const refused = await client
      .readActivity({ compute, features: [ACTIVITY_FEATURES.vmActivity] })
      .catch((e: unknown) => e);
    expect(client.classifyReadError(refused)).toMatchObject({
      outcome: "refused",
      region: "eu-west-1",
    });

    delete mock.world.refuse;
    mock.world.fail = () => cloudWatchError("Throttling");
    const throttled = await client
      .readActivity({ compute, features: [ACTIVITY_FEATURES.vmActivity] })
      .catch((e: unknown) => e);
    const classified = client.classifyReadError(throttled);
    expect(classified).toMatchObject({ outcome: "rate-limited" });
    expect(JSON.stringify(classified)).not.toContain("aws-mock-secret");
  });
});

describe("AwsClient.readActivity targets and periods (task 30.3)", () => {
  it("sends no request for an empty target set, Hosts, non-ARN ids, or interface components", async () => {
    const mock = mockAwsSdk({ instances: [FIRST], metrics: METRICS });
    const client = new AwsClient({ credentials: KEY, sdk: mock.sdk, clock });
    const features = [ACTIVITY_FEATURES.vmActivity, ACTIVITY_FEATURES.interfaceActivity];

    const empty: ComputeItems = { regions: [], availabilityZones: [], entities: [] };
    expect(await client.readActivity({ compute: empty, features })).toEqual([]);

    const noVms: ComputeItems = {
      regions: [],
      availabilityZones: [],
      entities: [
        {
          providerId: awsInstanceArn("eu-west-1", AWS_MOCK_ACCOUNT, "i-00000000"),
          kind: COMPUTE_KINDS.host,
          name: "host",
          region: "eu-west-1",
        },
        {
          providerId: "i-00000000" as ProviderId,
          kind: COMPUTE_KINDS.vm,
          name: "bare",
          region: "eu-west-1",
        },
      ],
    };
    expect(
      await client.readActivity({
        compute: noVms,
        components: [
          {
            providerId: "eni-0" as ProviderId,
            kind: NIC_KIND,
            entityProviderId: awsInstanceArn("eu-west-1", AWS_MOCK_ACCOUNT, "i-00000000"),
          },
        ],
        features,
      }),
    ).toEqual([]);
    expect(mock.requests).toEqual([]);

    // With a VM and an interface component, still only GetMetricData, with VM metrics only.
    await client.readActivity({
      compute: vmsOf([FIRST]),
      components: [
        {
          providerId: "eni-0" as ProviderId,
          kind: NIC_KIND,
          entityProviderId: awsInstanceArn("eu-west-1", AWS_MOCK_ACCOUNT, "i-00000000"),
        },
      ],
      features,
    });
    expect(mock.requests.map((r) => `${r.service}:${r.operation}`)).toEqual([
      "cloudwatch:GetMetricData",
    ]);
    expect(mock.requests[0]?.input.MetricDataQueries).toHaveLength(3);
  });

  it("takes the period ending at an exact 5-minute mark, and the one before just under it", async () => {
    const mark = Date.UTC(2026, 0, 2, 12, 5, 0);
    const at = awsActivityPeriod(mark);
    expect([at.start.toISOString(), at.end.toISOString()]).toEqual([
      "2026-01-02T12:00:00.000Z",
      "2026-01-02T12:05:00.000Z",
    ]);
    const before = awsActivityPeriod(mark - 1);
    expect([before.start.toISOString(), before.end.toISOString()]).toEqual([
      "2026-01-02T11:55:00.000Z",
      "2026-01-02T12:00:00.000Z",
    ]);

    const mock = mockAwsSdk({ instances: [FIRST], metrics: METRICS });
    const client = new AwsClient({ credentials: KEY, sdk: mock.sdk, clock: { now: () => mark } });
    await client.readActivity({
      compute: vmsOf([FIRST]),
      features: [ACTIVITY_FEATURES.vmActivity],
    });
    expect(mock.requests[0]?.input.StartTime).toEqual(at.start);
    expect(mock.requests[0]?.input.EndTime).toEqual(at.end);
  });

  it("rejects as rate-limited when a later request of a Region is throttled", async () => {
    // 167 instances are 501 metrics: a full request of 500, then one of 1, which is throttled.
    const instances = Array.from({ length: 167 }, (_, i) => instance("eu-west-1", i));
    const mock = mockAwsSdk({ instances, metrics: METRICS });
    mock.world.fail = (request) =>
      (request.input.MetricDataQueries as unknown[]).length === 1
        ? cloudWatchError("Throttling")
        : undefined;
    const client = new AwsClient({ credentials: KEY, sdk: mock.sdk, clock });
    const error = await client
      .readActivity({ compute: vmsOf(instances), features: [ACTIVITY_FEATURES.vmActivity] })
      .catch((e: unknown) => e);
    expect(mock.requests.map((r) => (r.input.MetricDataQueries as unknown[]).length)).toEqual([
      500, 1,
    ]);
    expect(client.classifyReadError(error)).toMatchObject({ outcome: "rate-limited" });
  });
});

function computeRegistry(): ExtensionRegistry {
  const result = buildExtensionRegistry({});
  if (!result.ok) throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  return result.registry;
}

const connection = (activityInterval: number): CloudConnection => ({
  id: "aws-1" as ConnectionId,
  name: "aws",
  adapterType: "aws",
  credentials: { accessKey: { env: "LAB_ACCESS_KEY" } },
  capabilityRemovals: [],
  excludedResourceTypes: [],
  activityInterval,
});

describe("the AWS Production_Adapter's activity", () => {
  it("has vm-activity and readActivity only while the Activity_Interval is above 0", () => {
    const registry = computeRegistry();
    for (const [interval, on] of [
      [0, false],
      [300_000, true],
    ] as const) {
      const { runtime } = fakeAdapterRuntime();
      const result = createCloudAdapter(connection(interval), {
        registry,
        runtime,
        constructors: { ...DEFAULT_ADAPTER_CONSTRUCTORS, ...PRODUCTION_ADAPTER_CONSTRUCTORS },
      });
      if (!result.ok) throw new Error(result.fault.message);
      const { adapter } = result.created;
      expect(adapter.capabilitySet.includes(ACTIVITY_FEATURES.vmActivity)).toBe(on);
      expect(adapter.capabilitySet).not.toContain(ACTIVITY_FEATURES.interfaceActivity);
      expect(adapter.readActivity !== undefined).toBe(on);
    }
  });

  it("reads the VMs of the last full read and reports stepped values", async () => {
    const registry = computeRegistry();
    const { runtime } = fakeAdapterRuntime();
    const mock = mockAwsSdk({ instances: [FIRST], metrics: METRICS });
    const adapter = new ProductionAdapter({
      connection: connection(300_000),
      context: {
        registry,
        runtime,
        capabilitySet: providerCapabilitySet(registry, "aws", {
          changeEvents: false,
          capabilityRemovals: [],
          activityInterval: 300_000,
        }),
        providerSupports: providerSupportsFor(registry, "aws"),
      },
      client: new AwsClient({ credentials: KEY, sdk: mock.sdk, clock }),
      cloudSignIn: AWS_CLOUD_SIGN_IN,
    });
    expect(await adapter.readActivity?.()).toEqual({ outcome: "ok", value: { items: [] } });
    expect((await adapter.retrieveInventory()).outcome).toBe("ok");
    expect(await adapter.readActivity?.()).toEqual({
      outcome: "ok",
      value: {
        items: [
          {
            category: "entity",
            kind: COMPUTE_KINDS.vm,
            providerId: awsInstanceArn("eu-west-1", AWS_MOCK_ACCOUNT, "i-00000000") as ProviderId,
            values: {
              cpuUtilization: 40,
              networkInBitsPerSecond: 100_000,
              networkOutBitsPerSecond: 0,
            },
          },
        ],
      },
    });
    mock.world.refuse = () => true;
    expect(await adapter.readActivity?.()).toMatchObject({ outcome: "provider-error" });
  });
});
