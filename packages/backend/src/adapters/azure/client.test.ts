import type { ItemKey, ProviderId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { SecretValue } from "../../config/secrets.js";
import type { CredentialSource } from "../factory.js";
import {
  AZURE_PUBLIC_ARM_ENDPOINT,
  type AzureApiInput,
  type AzureApis,
  type AzureAvailabilityStatus,
  AzureClient,
  type AzureVirtualMachine,
  type AzureVirtualMachineSize,
  azureEndpoint,
} from "./client.js";
import { AzurePendingTransitions } from "./pending-transitions.js";

const SECRET = "s3cr3t-client-value";
const SUB = "00000000-0000-0000-0000-000000000001";
const VM_ID = `/subscriptions/${SUB}/resourceGroups/rg1/providers/Microsoft.Compute/virtualMachines/web-1`;
const KEY = "conn:web-1" as ItemKey;

function values(secret = SECRET): Record<string, SecretValue> {
  return {
    tenantId: new SecretValue("tenant"),
    clientId: new SecretValue("client"),
    clientSecret: new SecretValue(secret),
    subscriptionId: new SecretValue(SUB),
  };
}

function source(initial: Record<string, SecretValue> | undefined = values()): {
  credentials: CredentialSource;
  set(next: Record<string, SecretValue> | undefined): void;
} {
  let held: Record<string, SecretValue> | undefined = initial;
  return {
    credentials: { current: () => held },
    set: (next) => {
      held = next;
    },
  };
}

async function* iterate<T>(items: readonly T[]): AsyncIterable<T> {
  for (const item of items) {
    yield item;
  }
}

function restError(statusCode: number, code: string, headers: Record<string, string> = {}) {
  return Object.assign(new Error(`ARM said no: ${SECRET}`), {
    name: "RestError",
    statusCode,
    code,
    response: { headers: { get: (name: string) => headers[name] } },
  });
}

interface FakeOptions {
  vms?: readonly AzureVirtualMachine[];
  statuses?: readonly AzureAvailabilityStatus[];
  sizes?: readonly AzureVirtualMachineSize[];
  token?: () => Promise<{ token: string } | null>;
  get?: () => Promise<AzureVirtualMachine>;
  getStatus?: () => Promise<AzureAvailabilityStatus>;
}

function fakeApis(options: FakeOptions = {}) {
  const calls: { built: AzureApiInput[]; scopes: unknown[]; listAll: unknown[]; health: string[] } =
    { built: [], scopes: [], listAll: [], health: [] };
  const createApis = (input: AzureApiInput): AzureApis => {
    calls.built.push(input);
    return {
      credential: {
        getToken: (scopes) => {
          calls.scopes.push(scopes);
          return options.token?.() ?? Promise.resolve({ token: "t" });
        },
      },
      compute: {
        virtualMachines: {
          listAll: (listOptions) => {
            calls.listAll.push(listOptions);
            return iterate(options.vms ?? []);
          },
          get: () => options.get?.() ?? Promise.reject(restError(404, "ResourceNotFound")),
        },
        virtualMachineSizes: { list: () => iterate(options.sizes ?? []) },
      },
      resourceHealth: {
        availabilityStatuses: {
          listBySubscriptionId: () => iterate(options.statuses ?? []),
          getByResource: (uri) => {
            calls.health.push(uri);
            return options.getStatus?.() ?? Promise.reject(restError(404, "NotFound"));
          },
        },
      },
    };
  };
  return { calls, createApis };
}

describe("azureEndpoint", () => {
  it("uses the public ARM endpoint unless the Cloud_Connection sets one", () => {
    expect(azureEndpoint(undefined)).toEqual({
      endpoint: AZURE_PUBLIC_ARM_ENDPOINT,
      scope: "https://management.azure.com/.default",
      authorityHost: "https://login.microsoftonline.com",
    });
    expect(azureEndpoint("https://management.chinacloudapi.cn/")).toEqual({
      endpoint: "https://management.chinacloudapi.cn",
      scope: "https://management.chinacloudapi.cn/.default",
      authorityHost: "https://login.chinacloudapi.cn",
    });
  });
});

describe("AzureClient.authenticate", () => {
  it("acquires an ARM token with the service principal of the Cloud_Connection", async () => {
    const fake = fakeApis();
    const client = new AzureClient({
      credentials: source().credentials,
      createApis: fake.createApis,
    });
    expect(await client.authenticate()).toEqual({ outcome: "ok" });
    expect(fake.calls.scopes).toEqual(["https://management.azure.com/.default"]);
    expect(fake.calls.built[0]).toMatchObject({
      tenantId: "tenant",
      clientId: "client",
      clientSecret: SECRET,
      subscriptionId: SUB,
      endpoint: AZURE_PUBLIC_ARM_ENDPOINT,
    });
  });

  it("reports a rejected service principal as an authentication error without the secret", async () => {
    const fake = fakeApis({
      token: () =>
        Promise.reject(Object.assign(new Error(`bad ${SECRET}`), { name: "AuthenticationError" })),
    });
    const client = new AzureClient({
      credentials: source().credentials,
      createApis: fake.createApis,
    });
    const result = await client.authenticate();
    expect(result.outcome).toBe("authentication-error");
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("reports a missing credential by its setting name", async () => {
    const fake = fakeApis();
    const { clientSecret: _omit, ...partial } = values();
    const client = new AzureClient({
      credentials: source(partial).credentials,
      createApis: fake.createApis,
    });
    expect(await client.authenticate()).toEqual({
      outcome: "authentication-error",
      problem: 'The Cloud_Connection has no Azure credential "clientSecret"',
    });
    expect(fake.calls.built).toHaveLength(0);
  });

  it("builds the clients again when the credential values change", async () => {
    const fake = fakeApis();
    const held = source();
    const client = new AzureClient({ credentials: held.credentials, createApis: fake.createApis });
    await client.authenticate();
    await client.authenticate();
    held.set(values("rotated"));
    await client.authenticate();
    expect(fake.calls.built.map((input) => input.clientSecret)).toEqual([SECRET, "rotated"]);
  });
});

describe("AzureClient reads", () => {
  it("lists the virtual machines in one statusOnly call, grouped by location", async () => {
    const fake = fakeApis({
      vms: [
        { id: VM_ID, name: "web-1", location: "eastus" },
        { id: `${VM_ID}x`, name: "web-1x", location: "westeurope", zones: ["2"] },
        { id: `${VM_ID}y`, name: "web-1y", location: "eastus" },
        { name: "no-id", location: "eastus" },
      ],
    });
    const client = new AzureClient({
      credentials: source().credentials,
      createApis: fake.createApis,
    });
    const byLocation = await client.listVirtualMachines();
    expect(fake.calls.listAll).toEqual([{ statusOnly: "true" }]);
    expect([...byLocation.keys()]).toEqual(["eastus", "westeurope"]);
    expect(byLocation.get("eastus")?.map((vm) => vm.name)).toEqual(["web-1", "web-1y"]);
    expect(byLocation.get("westeurope")?.[0]?.zone).toBe("2");
  });

  it("keys the availability statuses of virtual machines by lower-case resource id", async () => {
    const fake = fakeApis({
      statuses: [
        {
          id: `${VM_ID}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`,
          properties: { availabilityState: "Degraded" },
        },
        {
          id: `/subscriptions/${SUB}/resourceGroups/rg1/providers/Microsoft.Storage/storageAccounts/a/providers/Microsoft.ResourceHealth/availabilityStatuses/current`,
          properties: { availabilityState: "Unavailable" },
        },
      ],
    });
    const client = new AzureClient({
      credentials: source().credentials,
      createApis: fake.createApis,
    });
    const statuses = await client.listAvailabilityStatuses();
    expect([...statuses.entries()]).toEqual([
      [VM_ID.toLowerCase(), { availabilityState: "Degraded", reasonType: undefined }],
    ]);
  });

  it("reads one virtual machine with its status, size, and zone", async () => {
    const fake = fakeApis({
      get: () =>
        Promise.resolve({
          id: VM_ID,
          name: "web-1",
          location: "eastus",
          hardwareProfile: { vmSize: "Standard_D2s_v5" },
          additionalCapabilities: { hibernationEnabled: true },
          instanceView: {
            statuses: [
              { code: "ProvisioningState/succeeded", time: new Date(1_000) },
              { code: "PowerState/deallocated" },
              { code: "HibernationState/Hibernated" },
            ],
          },
        }),
      getStatus: () =>
        Promise.resolve({
          properties: { availabilityState: "Unavailable", reasonType: "Unplanned" },
        }),
      sizes: [{ name: "Standard_D2s_v5", numberOfCores: 2, memoryInMB: 8192 }],
    });
    const client = new AzureClient({
      credentials: source().credentials,
      createApis: fake.createApis,
      clock: { now: () => 7 },
    });
    const result = await client.readOne(KEY, VM_ID as ProviderId);
    expect(fake.calls.health).toEqual([VM_ID.slice(1)]);
    expect(result).toEqual({
      outcome: "ok",
      value: {
        result: "found",
        key: KEY,
        order: { basis: "timestamp", value: 7 },
        item: {
          category: "entity",
          providerId: VM_ID,
          kind: "VM",
          name: "web-1",
          region: "eastus",
          availabilityZone: "eastus",
          healthSignals: [{ name: "status", value: "fault" }],
          fields: {
            powerState: "Suspended",
            vcpuCount: 2,
            memoryBytes: 8192 * 1024 * 1024,
            ipAddresses: [],
            lastPowerChange: 1_000,
            canSuspend: true,
          },
        },
      },
    });
  });

  it("reports a virtual machine that ARM no longer has as not-found", async () => {
    const fake = fakeApis();
    const client = new AzureClient({
      credentials: source().credentials,
      createApis: fake.createApis,
      clock: { now: () => 3 },
    });
    expect(await client.readOne(KEY, VM_ID as ProviderId)).toEqual({
      outcome: "ok",
      value: { result: "not-found", key: KEY, order: { basis: "timestamp", value: 3 } },
    });
  });

  it("reports Pending while a VM Operation is between its requests (Req 2.17)", async () => {
    const pending = new AzurePendingTransitions();
    const fake = fakeApis({
      get: () =>
        Promise.resolve({
          id: VM_ID,
          name: "web-1",
          location: "eastus",
          instanceView: { statuses: [{ code: "PowerState/stopped" }] },
        }),
    });
    const client = new AzureClient({
      credentials: source().credentials,
      createApis: fake.createApis,
      pendingTransitions: pending,
    });
    const powerState = async () => {
      const result = await client.readOne(KEY, VM_ID as ProviderId);
      return result.outcome === "ok" && result.value.result === "found"
        ? result.value.item.fields?.powerState
        : undefined;
    };
    expect(await powerState()).toBe("Stopped");
    pending.begin(VM_ID.toUpperCase());
    expect(client.isTransitionPending(VM_ID as ProviderId)).toBe(true);
    expect(await powerState()).toBe("Pending");
    pending.end(VM_ID);
    expect(await powerState()).toBe("Stopped");
  });
});

describe("AzureClient.classifyReadError", () => {
  const client = new AzureClient({
    credentials: source().credentials,
    createApis: fakeApis().createApis,
  });

  it("classifies AuthorizationFailed as a refused read", () => {
    expect(client.classifyReadError(restError(403, "AuthorizationFailed"))?.outcome).toBe(
      "refused",
    );
  });

  it("classifies 401, 429, and other answers without the error message", () => {
    const answers = [
      client.classifyReadError(restError(401, "InvalidAuthenticationToken")),
      client.classifyReadError(restError(429, "TooManyRequests", { "retry-after": "30" })),
      client.classifyReadError(restError(500, "InternalServerError")),
    ];
    expect(answers.map((answer) => answer?.outcome)).toEqual([
      "authentication-error",
      "rate-limited",
      "provider-error",
    ]);
    expect(answers[1]).toMatchObject({ retryPeriod: 30_000 });
    expect(answers[2]).toEqual({
      outcome: "provider-error",
      problem: "Azure Resource Manager answered with HTTP 500 InternalServerError",
    });
    expect(JSON.stringify(answers)).not.toContain(SECRET);
  });

  it("leaves an error that is no ARM answer unclassified", () => {
    expect(client.classifyReadError(new Error("socket hang up"))).toBeUndefined();
  });
});
