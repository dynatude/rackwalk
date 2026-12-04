// Brief unit tests of the Azure activity read (hall-polish tasks.md, task 30.2; Req 26.5, 26.7)
// with the fake of test/support/mock-azure-client.ts: `metrics:getBatch` on the regional endpoint,
// up to 50 resources of one subscription, Region, and type per request, the last complete period
// of 5 minutes, the unit conversions, and HTTP 529 as a rate-limit response. Task 30.3 adds the
// full set.
import {
  ACTIVITY_FEATURES,
  COMPUTE_KINDS,
  type ComputeItems,
  type KindName,
  type ProviderId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  AZURE_MOCK_SECRET,
  AZURE_MOCK_SUBSCRIPTION,
  armError,
  azureNetworkResourceId,
  azureVmId,
  mockAzureApis,
} from "../../../test/support/mock-azure-client.js";
import { SecretValue } from "../../config/secrets.js";
import type { ActivityComponent } from "../production-adapter.js";
import {
  AZURE_METRICS_SCOPE,
  AzureClient,
  AzureMetricsTokenRefusedError,
  azureActivityPeriod,
  azureScopedTokenRefusal,
} from "./client.js";

const SP = Object.freeze({
  current: () => ({
    tenantId: new SecretValue("tenant"),
    clientId: new SecretValue("client"),
    clientSecret: new SecretValue("secret"),
    subscriptionId: new SecretValue(AZURE_MOCK_SUBSCRIPTION),
  }),
});

/** 2026-01-02 12:07:30 UTC: the last complete period runs from 12:00 to 12:05. */
const NOW = Date.UTC(2026, 0, 2, 12, 7, 30);
const clock = { now: () => NOW };

const vm = (region: string, index: number) => ({
  providerId: azureVmId("rg", `vm-${region}-${index}`) as ProviderId,
  kind: COMPUTE_KINDS.vm,
  name: `vm-${index}`,
  region,
});

const NIC_KIND = "Virtual_Interface" as KindName;

describe("AzureClient.readActivity", () => {
  it("batches by Region and type, at most 50 resources each, and converts the values", async () => {
    const eastus = Array.from({ length: 51 }, (_, i) => vm("eastus", i));
    const west = vm("westeurope", 0);
    const first = eastus[0] as ReturnType<typeof vm>;
    const nicId = azureNetworkResourceId("rg", "networkInterfaces", "nic-0") as ProviderId;
    const compute: ComputeItems = {
      regions: [],
      availabilityZones: [],
      entities: [...eastus, west],
    };
    const components: ActivityComponent[] = [
      { providerId: nicId, kind: NIC_KIND, entityProviderId: first.providerId },
    ];
    const mock = mockAzureApis({
      vms: [],
      metrics: {
        // Served in another casing: Azure compares resource ids without case.
        [first.providerId.toUpperCase()]: {
          "Percentage CPU": { average: 42.5 },
          "Available Memory Percentage": { average: 30 },
          // 3,750,000 bytes in 300 seconds are 100,000 bits per second.
          "Network In Total": { total: 3_750_000 },
          "Network Out Total": { total: 0 },
        },
        [nicId]: { BytesReceivedRate: { total: 375_000 }, BytesSentRate: { total: 37_500 } },
      },
    });
    const client = new AzureClient({ credentials: SP, createApis: mock.createApis, clock });

    const items = await client.readActivity({
      compute,
      components,
      features: [ACTIVITY_FEATURES.vmActivity, ACTIVITY_FEATURES.interfaceActivity],
    });

    const requests = mock.requestsOf("metrics.queryResources").map((request) => {
      const [endpoint, ids, names, namespace, options] = request.args as [
        string,
        string[],
        string[],
        string,
        { startTime: Date; endTime: Date; interval: string; aggregation: string },
      ];
      return { endpoint, count: ids.length, names, namespace, options };
    });
    const period = {
      startTime: new Date(Date.UTC(2026, 0, 2, 12, 0)),
      endTime: new Date(Date.UTC(2026, 0, 2, 12, 5)),
      interval: "PT5M",
      aggregation: "average,total",
    };
    const vmNames = [
      "Percentage CPU",
      "Available Memory Percentage",
      "Network In Total",
      "Network Out Total",
    ];
    expect(requests).toEqual([
      {
        endpoint: "https://eastus.metrics.monitor.azure.com",
        count: 50,
        names: vmNames,
        namespace: "Microsoft.Compute/virtualMachines",
        options: period,
      },
      {
        endpoint: "https://eastus.metrics.monitor.azure.com",
        count: 1,
        names: vmNames,
        namespace: "Microsoft.Compute/virtualMachines",
        options: period,
      },
      {
        endpoint: "https://eastus.metrics.monitor.azure.com",
        count: 1,
        names: ["BytesReceivedRate", "BytesSentRate"],
        namespace: "Microsoft.Network/networkInterfaces",
        options: period,
      },
      {
        endpoint: "https://westeurope.metrics.monitor.azure.com",
        count: 1,
        names: vmNames,
        namespace: "Microsoft.Compute/virtualMachines",
        options: period,
      },
    ]);
    expect(items).toEqual([
      {
        category: "entity",
        kind: COMPUTE_KINDS.vm,
        providerId: first.providerId,
        values: {
          cpuUtilization: 42.5,
          memoryUtilization: 70,
          networkInBitsPerSecond: 100_000,
          networkOutBitsPerSecond: 0,
        },
      },
      {
        category: "component",
        kind: NIC_KIND,
        providerId: nicId,
        values: { trafficInBitsPerSecond: 10_000, trafficOutBitsPerSecond: 1_000 },
      },
    ]);
  });

  it("reads nothing without an activity feature, and classifies HTTP 529 as a rate-limit response", async () => {
    const compute: ComputeItems = {
      regions: [],
      availabilityZones: [],
      entities: [vm("eastus", 0)],
    };
    const mock = mockAzureApis({ vms: [] });
    const client = new AzureClient({ credentials: SP, createApis: mock.createApis, clock });

    expect(await client.readActivity({ compute, features: [] })).toEqual([]);
    expect(mock.requestsOf("metrics.queryResources")).toEqual([]);

    mock.world.fail = (request) =>
      request.api === "metrics.queryResources"
        ? armError(529, "ServerBusy", { "retry-after": "30" })
        : undefined;
    const throttled = await client
      .readActivity({ compute, features: [ACTIVITY_FEATURES.vmActivity] })
      .catch((error: unknown) => error);
    expect(client.classifyReadError(throttled)).toMatchObject({
      outcome: "rate-limited",
      retryPeriod: 30_000,
    });
  });
});

describe("AzureClient.readActivity grouping, periods, and errors (task 30.3)", () => {
  const OTHER_SUBSCRIPTION = "00000000-0000-0000-0000-00000000b3f1";
  const features = [ACTIVITY_FEATURES.vmActivity, ACTIVITY_FEATURES.interfaceActivity];

  const idsOf = (mock: ReturnType<typeof mockAzureApis>) =>
    mock.requestsOf("metrics.queryResources").map((request) => {
      const [endpoint, ids, , namespace] = request.args as [string, string[], string[], string];
      return { endpoint, ids, namespace };
    });

  it("groups by subscription, Region (without case), and type, and leaves out orphan interfaces", async () => {
    const a = azureVmId("rg", "vm-a") as ProviderId;
    const b = azureVmId("rg", "vm-b", OTHER_SUBSCRIPTION) as ProviderId;
    const c = azureVmId("rg", "vm-c") as ProviderId;
    const nicOfB = azureNetworkResourceId(
      "rg",
      "networkInterfaces",
      "nic-b",
      OTHER_SUBSCRIPTION,
    ) as ProviderId;
    const orphan = azureNetworkResourceId("rg", "networkInterfaces", "nic-x") as ProviderId;
    const compute: ComputeItems = {
      regions: [],
      availabilityZones: [],
      entities: [
        { providerId: a, kind: COMPUTE_KINDS.vm, name: "a", region: "eastus" },
        { providerId: b, kind: COMPUTE_KINDS.vm, name: "b", region: "eastus" },
        { providerId: c, kind: COMPUTE_KINDS.vm, name: "c", region: "EastUS" },
      ],
    };
    const components: ActivityComponent[] = [
      { providerId: nicOfB, kind: NIC_KIND, entityProviderId: b },
      { providerId: orphan, kind: NIC_KIND, entityProviderId: "/not/read" as ProviderId },
    ];
    const mock = mockAzureApis({ vms: [] });
    const client = new AzureClient({ credentials: SP, createApis: mock.createApis, clock });

    await client.readActivity({ compute, components, features });

    const east = "https://eastus.metrics.monitor.azure.com";
    expect(idsOf(mock)).toEqual([
      { endpoint: east, ids: [a, c], namespace: "Microsoft.Compute/virtualMachines" },
      { endpoint: east, ids: [b], namespace: "Microsoft.Compute/virtualMachines" },
      { endpoint: east, ids: [nicOfB], namespace: "Microsoft.Network/networkInterfaces" },
    ]);
  });

  it("sends no request for an empty target set", async () => {
    const mock = mockAzureApis({ vms: [] });
    const client = new AzureClient({ credentials: SP, createApis: mock.createApis, clock });
    const compute: ComputeItems = { regions: [], availabilityZones: [], entities: [] };
    expect(await client.readActivity({ compute, components: [], features })).toEqual([]);
    expect(mock.requests).toEqual([]);
  });

  it("takes the period ending at an exact 5-minute mark, and the one before just under it", async () => {
    const mark = Date.UTC(2026, 0, 2, 12, 5, 0);
    const before = azureActivityPeriod(mark - 1);
    expect([before.start.toISOString(), before.end.toISOString()]).toEqual([
      "2026-01-02T11:55:00.000Z",
      "2026-01-02T12:00:00.000Z",
    ]);
    const mock = mockAzureApis({ vms: [] });
    const client = new AzureClient({
      credentials: SP,
      createApis: mock.createApis,
      clock: { now: () => mark },
    });
    const compute: ComputeItems = {
      regions: [],
      availabilityZones: [],
      entities: [vm("eastus", 0)],
    };
    await client.readActivity({ compute, features });
    const options = mock.requestsOf("metrics.queryResources")[0]?.args[4] as {
      startTime: Date;
      endTime: Date;
    };
    expect(options.startTime).toEqual(new Date(Date.UTC(2026, 0, 2, 12, 0)));
    expect(options.endTime).toEqual(new Date(mark));
  });

  it("classifies a 403 AuthorizationFailed as refused and a 429 as rate-limited", async () => {
    const compute: ComputeItems = {
      regions: [],
      availabilityZones: [],
      entities: [vm("eastus", 0)],
    };
    const mock = mockAzureApis({ vms: [] });
    const client = new AzureClient({ credentials: SP, createApis: mock.createApis, clock });

    mock.world.refuse = (request) => request.api === "metrics.queryResources";
    const refused = await client.readActivity({ compute, features }).catch((e: unknown) => e);
    const classifiedRefusal = client.classifyReadError(refused);
    expect(classifiedRefusal).toMatchObject({ outcome: "refused" });
    expect(JSON.stringify(classifiedRefusal)).not.toContain(AZURE_MOCK_SECRET);

    delete mock.world.refuse;
    mock.world.fail = () => armError(429, "TooManyRequests", { "retry-after": "12" });
    const throttled = await client.readActivity({ compute, features }).catch((e: unknown) => e);
    expect(client.classifyReadError(throttled)).toMatchObject({
      outcome: "rate-limited",
      retryPeriod: 12_000,
    });
  });
});

describe("AzureClient.readActivity under a Reading_Cloud_Identity (keyless-connections task 13.7)", () => {
  const compute: ComputeItems = {
    regions: [],
    availabilityZones: [],
    entities: [vm("eastus", 0)],
  };
  const features = [ACTIVITY_FEATURES.vmActivity];

  /** A reader credential that answers the metrics scope with `answer` and counts the asks. */
  function reader(answer: () => Promise<{ token: string; expiresOnTimestamp: number } | null>) {
    const asked: string[] = [];
    const listeners: (() => void)[] = [];
    const credential = {
      getToken: async (scopes: string | string[]) => {
        const scope = typeof scopes === "string" ? scopes : (scopes[0] ?? "");
        if (scope === AZURE_METRICS_SCOPE) asked.push(scope);
        return scope === AZURE_METRICS_SCOPE
          ? answer()
          : { token: "arm", expiresOnTimestamp: NOW + 3_600_000 };
      },
    };
    const mock = mockAzureApis({ vms: [] });
    const client = new AzureClient({
      auth: {
        kind: "reader",
        credential,
        subscriptionId: AZURE_MOCK_SUBSCRIPTION,
        subscribe: (listener) => {
          listeners.push(listener);
          return () => {};
        },
      },
      createApis: mock.createApis,
      clock,
    });
    const changeReader = () => {
      for (const listener of listeners) listener();
    };
    return { client, mock, asked, changeReader };
  }

  it("reads with the metrics token issued, and asks again only after it expires", async () => {
    const { client, mock, asked } = reader(async () => ({
      token: "metrics",
      expiresOnTimestamp: NOW + 3_600_000,
    }));
    await client.readActivity({ compute, features });
    await client.readActivity({ compute, features });
    expect(asked).toEqual([AZURE_METRICS_SCOPE]);
    expect(mock.requestsOf("metrics.queryResources")).toHaveLength(2);
  });

  it("keeps a refusal until the reader changes, with the problem and the error code", async () => {
    const { client, mock, asked, changeReader } = reader(async () => {
      throw new AzureMetricsTokenRefusedError("ana@contoso.com", "invalid_resource");
    });

    const refused = await client.readActivity({ compute, features }).catch((e: unknown) => e);
    expect(client.classifyReadError(refused)).toEqual({
      outcome: "provider-error",
      problem:
        "Microsoft Entra ID issues no Azure Monitor metrics token to Rackwalk's app for ana@contoso.com. A Quick_Connect Cloud_Connection on Azure reads no Activity_Values. (invalid_resource)",
    });
    expect(mock.requestsOf("metrics.queryResources")).toEqual([]);

    // No second request to Entra ID before the reader changes.
    await expect(client.readActivity({ compute, features })).rejects.toBe(refused);
    expect(asked).toHaveLength(1);

    changeReader();
    await client.readActivity({ compute, features }).catch(() => undefined);
    expect(asked).toHaveLength(2);
  });

  it("recognizes the Entra ID refusals of a token of another scope", () => {
    expect(azureScopedTokenRefusal({ reason: "x", error: "invalid_scope" })).toBe("invalid_scope");
    expect(azureScopedTokenRefusal({ reason: "x", error: "consent_required" })).toBe(
      "consent_required",
    );
    expect(
      azureScopedTokenRefusal({
        reason: "failed: AADSTS65001: no consent",
        error: "invalid_grant",
      }),
    ).toBe("AADSTS65001");
    expect(azureScopedTokenRefusal({ reason: "failed: AADSTS500011: not found" })).toBe(
      "AADSTS500011",
    );
    expect(azureScopedTokenRefusal({ reason: "could not be reached" })).toBeUndefined();
  });
});
