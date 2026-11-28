// Unit tests of the generic Production_Adapter (administration tasks.md, task 7.3; Req 2.2, 2.4,
// 2.5, 2.10, 2.11, 2.13, 2.23 to 2.25) with a stub ProviderClient and stub Provider_Supports. The
// property tests of tasks 7.10 and 7.15 to 7.17 cover the same behavior over generated inputs.
import {
  type AdapterResult,
  type CloudAdapter,
  COMPUTE_KINDS,
  type ComputeItems,
  type ConnectionId,
  type ItemKey,
  type KindName,
  type ProviderId,
  type ProviderSupport,
  type RawEntity,
  type ReadResult,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { entityKey } from "../core/keys.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry } from "../extensions/registry.js";
import {
  aggregatePermission,
  type ClassifiedReadError,
  ProductionAdapter,
  type ProviderClient,
  zoneOrRegion,
} from "./production-adapter.js";
import type { ExtensionProviderSupport } from "./provider-support.js";

const CONNECTION_ID = "aws-1" as ConnectionId;
const PORT = "Test_Port" as KindName;
const SWITCH = "Test_Switch" as KindName;
const GROUP = "Test_Group" as KindName;

/** An error that the stub client classifies as a refused read. */
class Refused extends Error {
  readonly region: string | undefined;
  constructor(region?: string) {
    super("UnauthorizedOperation: secret detail");
    this.region = region;
  }
}

/** An error that the stub client classifies as an authentication error. */
class AuthFailed extends Error {}

function vm(id: string, region: string, zone: string, extra: Partial<RawEntity> = {}): RawEntity {
  return {
    providerId: id as ProviderId,
    kind: COMPUTE_KINDS.vm,
    name: id,
    region,
    availabilityZone: zone,
    healthSignals: [{ name: "status", value: "ok" }],
    fields: {
      powerState: "Running",
      vcpuCount: 1,
      memoryBytes: 1,
      ipAddresses: [],
      lastPowerChange: 0,
    },
    ...extra,
  };
}

interface StubClient extends ProviderClient {
  readonly reads: string[];
}

function stubClient(readOne?: ProviderClient["readOne"]): StubClient {
  const reads: string[] = [];
  return {
    reads,
    authenticate: () => Promise.resolve({ outcome: "ok" }),
    readOne: (key, providerId) => {
      reads.push(providerId);
      return readOne !== undefined
        ? readOne(key, providerId)
        : Promise.resolve({
            outcome: "ok",
            value: { result: "not-found", key, order: { basis: "timestamp", value: 0 } },
          });
    },
    classifyReadError(error): ClassifiedReadError | undefined {
      if (error instanceof Refused) {
        return {
          outcome: "refused",
          problem: "The provider refused the read",
          ...(error.region !== undefined ? { region: error.region } : {}),
        };
      }
      if (error instanceof AuthFailed) {
        return { outcome: "authentication-error", problem: "The credentials were rejected" };
      }
      return undefined;
    },
  };
}

function adapterOf(
  supports: readonly ExtensionProviderSupport[],
  client: ProviderClient = stubClient(),
  excludedResourceTypes: string[] = [],
): ProductionAdapter {
  const built = buildExtensionRegistry({}, [computeExtension]);
  if (!built.ok) {
    throw new Error(built.faults.map((fault) => fault.message).join("\n"));
  }
  const { runtime } = fakeAdapterRuntime(1_000);
  return new ProductionAdapter({
    connection: { id: CONNECTION_ID, excludedResourceTypes },
    context: {
      registry: built.registry,
      runtime,
      capabilitySet: [],
      providerSupports: supports,
    },
    client,
    cloudSignIn: { method: "provider", displayName: "Test sign-in" },
  });
}

function computeSupport(read: () => Promise<RawEntity[]>): ExtensionProviderSupport {
  return {
    extension: COMPUTE_EXTENSION_NAME,
    support: {
      readers: [{ kinds: [COMPUTE_KINDS.vm], read: async () => ({ entities: await read() }) }],
      operations: [],
    },
  };
}

function okValue<T>(result: AdapterResult<T>): T {
  if (result.outcome !== "ok") {
    throw new Error(`expected ok, got ${result.outcome}: ${result.problem}`);
  }
  return result.value;
}

describe("zoneOrRegion", () => {
  it("gives the provider's zone, or one zone named after the Region (Req 2.5)", () => {
    expect(zoneOrRegion("eu-west-1", "eu-west-1a")).toBe("eu-west-1a");
    expect(zoneOrRegion("westeurope", undefined)).toBe("westeurope");
    expect(zoneOrRegion("westeurope", null)).toBe("westeurope");
    expect(zoneOrRegion("westeurope", "")).toBe("westeurope");
  });
});

describe("aggregatePermission", () => {
  it("is Permitted only when every request is permitted (Req 2.10, 2.23)", () => {
    expect(aggregatePermission(["Permitted", "Permitted"])).toBe("Permitted");
    expect(aggregatePermission(["Permitted", "Refused", "Unknown"])).toBe("Refused");
    expect(aggregatePermission(["Permitted", "Unknown"])).toBe("Unknown");
    expect(aggregatePermission([])).toBe("Unknown");
    expect(aggregatePermission(undefined)).toBe("Unknown");
  });
});

describe("ProductionAdapter.retrieveInventory", () => {
  it("reads VMs first with an empty ComputeItems, then other Extensions with them", async () => {
    const seen: ComputeItems[] = [];
    const network: ProviderSupport = {
      readers: [
        {
          kinds: [PORT],
          read: ({ compute }) => {
            seen.push(compute);
            return Promise.resolve({
              components: [
                {
                  providerId: "nic-1" as ProviderId,
                  kind: PORT,
                  name: "nic-1",
                  entityProviderId: "i-1" as ProviderId,
                  healthSignals: [],
                  fields: {},
                },
              ],
              computeRelationships: [
                {
                  providerId: "i-1" as ProviderId,
                  groupEntities: ["net-1" as ProviderId],
                  pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: ["h-1" as ProviderId] },
                },
              ],
            });
          },
        },
      ],
      operations: [],
    };
    const adapter = adapterOf([
      {
        extension: COMPUTE_EXTENSION_NAME,
        support: {
          readers: [
            {
              kinds: [COMPUTE_KINDS.vm],
              read: ({ compute }) => {
                seen.push(compute);
                return Promise.resolve({
                  entities: [
                    vm("i-1", "eu-west-1", "eu-west-1a"),
                    vm("i-2", "eu-west-1", "eu-west-1a"),
                  ],
                });
              },
            },
          ],
          operations: [],
        },
      },
      { extension: "Network", support: network },
    ]);

    const inventory = okValue(await adapter.retrieveInventory());

    expect(seen[0]?.entities).toEqual([]);
    expect(seen[1]?.entities.map((entity) => entity.providerId)).toEqual(["i-1", "i-2"]);
    expect(seen[1]?.regions).toEqual([{ name: "eu-west-1" }]);
    expect(inventory.order).toEqual({ basis: "timestamp", value: 1_000 });
    expect(inventory.regions).toEqual([{ name: "eu-west-1" }]);
    expect(inventory.availabilityZones).toEqual([{ name: "eu-west-1a", region: "eu-west-1" }]);
    expect(inventory.components.map((component) => component.providerId)).toEqual(["nic-1"]);
    // The relationships are folded in, without a Hosting_Association (Req 2.4).
    const first = inventory.entities.find((entity) => entity.providerId === "i-1");
    expect(first?.groupEntities).toEqual(["net-1"]);
    expect(first?.pairAssociations).toBeUndefined();
    expect(inventory.incompleteReads).toEqual([]);
  });

  it("reports only the Regions and zones of the reported entities (Req 2.24)", async () => {
    const generic: ProviderSupport = {
      readers: [
        {
          kinds: [GROUP],
          read: () =>
            Promise.resolve({
              fallbackResources: [
                {
                  providerId: "disk-1" as ProviderId,
                  providerType: "AWS::EC2::Volume",
                  name: "disk-1",
                  region: "us-east-1",
                  availabilityZone: "none",
                  healthSignals: [],
                  fields: {},
                },
                {
                  providerId: "snap-1" as ProviderId,
                  providerType: "AWS::EC2::Snapshot",
                  name: "snap-1",
                  region: "ap-south-1",
                  healthSignals: [],
                  fields: {},
                },
              ],
            }),
        },
      ],
      operations: [],
    };
    const adapter = adapterOf(
      [
        computeSupport(() => Promise.resolve([vm("i-1", "eu-west-1", "eu-west-1")])),
        { extension: "Generic", support: generic },
      ],
      stubClient(),
      ["AWS::EC2::Snapshot"],
    );
    const inventory = okValue(await adapter.retrieveInventory());
    expect(inventory.regions).toEqual([{ name: "eu-west-1" }, { name: "us-east-1" }]);
    expect(inventory.availabilityZones).toEqual([{ name: "eu-west-1", region: "eu-west-1" }]);
    expect(inventory.fallbackResources.map((resource) => resource.providerId)).toEqual(["disk-1"]);
  });

  it("leaves out a refused reader's items, completes, and records the gap (Req 2.25)", async () => {
    const network: ProviderSupport = {
      readers: [
        { kinds: [PORT, SWITCH], read: () => Promise.reject(new Refused("eu-west-1")) },
        {
          kinds: [GROUP],
          read: () =>
            Promise.resolve({
              entities: [
                {
                  providerId: "net-1" as ProviderId,
                  kind: GROUP,
                  name: "net-1",
                  region: "eu-west-1",
                  healthSignals: [],
                  fields: {},
                },
              ],
            }),
        },
      ],
      operations: [],
    };
    const adapter = adapterOf([
      computeSupport(() => Promise.resolve([vm("i-1", "eu-west-1", "eu-west-1a")])),
      { extension: "Network", support: network },
    ]);
    const inventory = okValue(await adapter.retrieveInventory());
    expect(inventory.entities.map((entity) => entity.providerId)).toEqual(["i-1", "net-1"]);
    expect(inventory.incompleteReads).toEqual([
      { kind: PORT, region: "eu-west-1", problem: "The provider refused the read" },
      { kind: SWITCH, region: "eu-west-1", problem: "The provider refused the read" },
    ]);
  });

  it("gives the classified failure, and a provider error without the SDK message", async () => {
    const authFails = adapterOf([computeSupport(() => Promise.reject(new AuthFailed()))]);
    expect(await authFails.retrieveInventory()).toEqual({
      outcome: "authentication-error",
      problem: "The credentials were rejected",
    });
    const throws = adapterOf([
      computeSupport(() => Promise.reject(new Error("AccessKey AKIAEXAMPLE is broken"))),
    ]);
    const result = await throws.retrieveInventory();
    expect(result.outcome).toBe("provider-error");
    expect(JSON.stringify(result)).not.toContain("AKIAEXAMPLE");
  });

  it("exposes no subscribeChangeEvents (Req 2.11)", () => {
    const adapter: CloudAdapter = adapterOf([]);
    expect(adapter.subscribeChangeEvents).toBeUndefined();
  });
});

describe("ProductionAdapter.readOne", () => {
  it("reads a VM through the client, with the last full read's relationships", async () => {
    const client = stubClient((key) =>
      Promise.resolve({
        outcome: "ok",
        value: {
          result: "found",
          key,
          order: { basis: "timestamp", value: 5 },
          item: { ...vm("i-1", "eu-west-1", "eu-west-1a"), category: "entity" },
        },
      }),
    );
    const network: ProviderSupport = {
      readers: [
        {
          kinds: [PORT],
          read: () =>
            Promise.resolve({
              computeRelationships: [
                { providerId: "i-1" as ProviderId, groupEntities: ["net-1" as ProviderId] },
              ],
            }),
        },
      ],
      operations: [],
    };
    const adapter = adapterOf(
      [
        computeSupport(() => Promise.resolve([vm("i-1", "eu-west-1", "eu-west-1a")])),
        { extension: "Network", support: network },
      ],
      client,
    );
    okValue(await adapter.retrieveInventory());
    const key = entityKey(CONNECTION_ID, "i-1" as ProviderId);
    const read: ReadResult = okValue(await adapter.readOne(key));
    expect(client.reads).toEqual(["i-1"]);
    expect(read.result).toBe("found");
    if (read.result === "found" && read.item.category === "entity") {
      expect(read.item.groupEntities).toEqual(["net-1"]);
    }
  });

  it("reads an Extension Component again through its reader", async () => {
    let fields: Record<string, string> = { state: "up" };
    const network: ProviderSupport = {
      readers: [
        {
          kinds: [PORT],
          read: () =>
            Promise.resolve({
              components: [
                {
                  providerId: "nic-1" as ProviderId,
                  kind: PORT,
                  name: "nic-1",
                  entityProviderId: "i-1" as ProviderId,
                  healthSignals: [],
                  fields,
                },
              ],
            }),
        },
      ],
      operations: [],
    };
    const client = stubClient();
    const adapter = adapterOf(
      [
        computeSupport(() => Promise.resolve([vm("i-1", "eu-west-1", "eu-west-1a")])),
        { extension: "Network", support: network },
      ],
      client,
    );
    okValue(await adapter.retrieveInventory());
    fields = { state: "down" };
    const key = entityKey(CONNECTION_ID, "nic-1" as ProviderId) as ItemKey;
    const read = okValue(await adapter.readOne(key));
    expect(client.reads).toEqual([]);
    expect(read).toMatchObject({
      result: "found",
      item: { category: "component", providerId: "nic-1", fields: { state: "down" } },
    });
  });

  it("gives a provider error without the message where the client throws", async () => {
    const adapter = adapterOf(
      [],
      stubClient(() => Promise.reject(new Error("token abc123"))),
    );
    const result = await adapter.readOne(entityKey(CONNECTION_ID, "i-9" as ProviderId));
    expect(result.outcome).toBe("provider-error");
    expect(JSON.stringify(result)).not.toContain("abc123");
  });
});
