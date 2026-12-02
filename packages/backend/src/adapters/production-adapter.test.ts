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
  type LeftOutCheck,
  type ProviderId,
  type ProviderSupport,
  type RawEntity,
  type RawExtensionItems,
  type RawFallbackResource,
  type ReadResult,
} from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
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
    classifyOperationError: (error) =>
      error instanceof Refused
        ? { category: "Authorization", message: "Refused" }
        : { category: "Provider_Error", message: "Failed" },
  };
}

function adapterOf(
  supports: readonly ExtensionProviderSupport[],
  client: ProviderClient = stubClient(),
  excludedResourceTypes: string[] = [],
  providerIdComparison?: "exact" | "case-insensitive",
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
    ...(providerIdComparison !== undefined ? { providerIdComparison } : {}),
  });
}

/** A fallback-kind resource listing as a generic reader reports it. */
function listed(id: string, providerType = "Microsoft.Compute/disks"): RawFallbackResource {
  return {
    providerId: id as ProviderId,
    providerType,
    name: id,
    region: "eu-west-1",
    healthSignals: [],
    fields: {},
  };
}

/** A Provider_Support of one GROUP reader that gives the reader's current items. */
function genericSupport(read: () => RawExtensionItems): ExtensionProviderSupport {
  return {
    extension: "Generic",
    support: { readers: [{ kinds: [GROUP], read: () => Promise.resolve(read()) }], operations: [] },
  };
}

/** A Storage_Resource entity as the Generic reader reports it after the storage split. */
function storageEntity(id: string, status: string): RawEntity {
  return {
    providerId: id as ProviderId,
    kind: GENERIC_KINDS.storageResource,
    name: id,
    region: "eu-west-1",
    healthSignals: [{ name: "status", value: status }],
    fields: { providerType: "ec2:volume" },
  };
}

/** A Generic Provider_Support of one reader of both kinds, like the AWS and Azure ones. */
function twoKindSupport(read: () => RawExtensionItems): ExtensionProviderSupport {
  return {
    extension: "Generic",
    support: {
      readers: [
        {
          kinds: [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
          read: () => Promise.resolve(read()),
        },
      ],
      operations: [],
    },
  };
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

  describe("a reader's incompleteReads (generic-resources design choice 4; Req 4.6, 4.7)", () => {
    const problem = "The list is partial";

    it("keeps one record per Region, so two Regions give two records", async () => {
      const adapter = adapterOf([
        genericSupport(() => ({
          fallbackResources: [listed("disk-1")],
          incompleteReads: [
            { kind: GROUP, region: "eu-west-1", problem },
            { kind: GROUP, region: "us-east-1", problem },
            { kind: GROUP, region: "eu-west-1", problem },
          ],
        })),
      ]);
      const inventory = okValue(await adapter.retrieveInventory());
      expect(inventory.fallbackResources.map((resource) => resource.providerId)).toEqual([
        "disk-1",
      ]);
      expect(inventory.incompleteReads).toEqual([
        { kind: GROUP, region: "eu-west-1", problem },
        { kind: GROUP, region: "us-east-1", problem },
      ]);
    });

    it("keeps a record without a Region beside one with a Region of the same kind", async () => {
      const adapter = adapterOf([
        genericSupport(() => ({
          incompleteReads: [
            { kind: GROUP, problem },
            { kind: GROUP, region: "eu-west-1", problem },
            { kind: GROUP, problem },
          ],
        })),
      ]);
      const inventory = okValue(await adapter.retrieveInventory());
      expect(inventory.incompleteReads).toEqual([
        { kind: GROUP, problem },
        { kind: GROUP, region: "eu-west-1", problem },
      ]);
    });

    it("combines a refused reader's record, one per kind, with a successful reader's records", async () => {
      const network: ProviderSupport = {
        readers: [
          { kinds: [PORT], read: () => Promise.reject(new Refused("eu-west-1")) },
          {
            kinds: [GROUP],
            read: () =>
              Promise.resolve({
                incompleteReads: [
                  { kind: PORT, region: "eu-west-1", problem },
                  { kind: PORT, region: "us-east-1", problem },
                  { kind: GROUP, problem },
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
      // The refused record comes first in reader order; the successful reader's record of the same
      // kind and Region is left out, and its records of another Region or kind are added.
      expect(inventory.incompleteReads).toEqual([
        { kind: PORT, region: "eu-west-1", problem: "The provider refused the read" },
        { kind: PORT, region: "us-east-1", problem },
        { kind: GROUP, problem },
      ]);
    });
  });

  it("records a refused generic list once for each kind, Generic_Resource and Storage_Resource (generic-resources Req 1.6, 4.5)", async () => {
    const adapter = adapterOf([
      computeSupport(() => Promise.resolve([vm("i-1", "eu-west-1", "eu-west-1a")])),
      {
        extension: "Generic",
        support: {
          readers: [
            {
              kinds: [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
              read: () => Promise.reject(new Refused()),
            },
          ],
          operations: [],
        },
      },
    ]);
    const inventory = okValue(await adapter.retrieveInventory());
    expect(inventory.entities.map((entity) => entity.providerId)).toEqual(["i-1"]);
    expect(inventory.fallbackResources).toEqual([]);
    expect(inventory.incompleteReads).toEqual([
      { kind: GENERIC_KINDS.resource, problem: "The provider refused the read" },
      { kind: GENERIC_KINDS.storageResource, problem: "The provider refused the read" },
    ]);
  });

  describe("providerIdComparison (generic-resources design choice 10; Req 4.2)", () => {
    const vmId =
      "/subscriptions/s1/resourceGroups/RG-A/providers/Microsoft.Compute/virtualMachines/vm-1";
    const listedVm = listed(vmId.replace("RG-A", "rg-a"), "microsoft.compute/virtualmachines");

    function supports(): ExtensionProviderSupport[] {
      return [
        computeSupport(() => Promise.resolve([vm(vmId, "eu-west-1", "eu-west-1a")])),
        genericSupport(() => ({ fallbackResources: [listedVm, listed("disk-1")] })),
      ];
    }

    it("drops a fallback listing that matches a reported VM in another casing", async () => {
      const adapter = adapterOf(supports(), stubClient(), [], "case-insensitive");
      const inventory = okValue(await adapter.retrieveInventory());
      expect(inventory.fallbackResources.map((resource) => resource.providerId)).toEqual([
        "disk-1",
      ]);
    });

    it("keeps that listing where the comparison is exact, the default", async () => {
      for (const comparison of [undefined, "exact"] as const) {
        const adapter = adapterOf(supports(), stubClient(), [], comparison);
        const inventory = okValue(await adapter.retrieveInventory());
        expect(inventory.fallbackResources.map((resource) => resource.providerId)).toEqual([
          listedVm.providerId,
          "disk-1",
        ]);
      }
    });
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

  it("reads a kept fallback resource by running its reader again (design choices 14, 15)", async () => {
    let calls = 0;
    let name = "before";
    const client = stubClient();
    const adapter = adapterOf(
      [
        computeSupport(() => Promise.resolve([vm("i-1", "eu-west-1", "eu-west-1a")])),
        genericSupport(() => {
          calls += 1;
          return { fallbackResources: [listed("i-1"), { ...listed("disk-1"), name }] };
        }),
      ],
      client,
    );
    const inventory = okValue(await adapter.retrieveInventory());
    expect(inventory.fallbackResources.map((resource) => resource.providerId)).toEqual(["disk-1"]);
    name = "after";
    const read = okValue(await adapter.readOne(entityKey(CONNECTION_ID, "disk-1" as ProviderId)));
    expect(calls).toBe(2);
    expect(client.reads).toEqual([]);
    expect(read).toMatchObject({
      result: "found",
      item: { category: "fallback-resource", providerId: "disk-1", name: "after" },
    });
  });

  it("reads a Storage_Resource by running its reader again (generic-resources Req 4.5)", async () => {
    let calls = 0;
    let status = "ok";
    const client = stubClient();
    const adapter = adapterOf(
      [
        twoKindSupport(() => {
          calls += 1;
          return {
            entities: [storageEntity("vol-1", status)],
            fallbackResources: [listed("snap-1", "ec2:snapshot")],
          };
        }),
      ],
      client,
    );
    const inventory = okValue(await adapter.retrieveInventory());
    expect(inventory.entities.map((entity) => entity.providerId)).toEqual(["vol-1"]);
    status = "fault";
    const read = okValue(await adapter.readOne(entityKey(CONNECTION_ID, "vol-1" as ProviderId)));
    expect(calls).toBe(2);
    expect(client.reads).toEqual([]);
    expect(read).toMatchObject({
      result: "found",
      item: {
        category: "entity",
        kind: GENERIC_KINDS.storageResource,
        providerId: "vol-1",
        healthSignals: [{ name: "status", value: "fault" }],
      },
    });
  });

  it("gives every reader a Left_Out_Check of exactly the listed types (Req 10.4, 10.10)", async () => {
    const checks: { stage: string; isLeftOut: LeftOutCheck | undefined }[] = [];
    const compute: ExtensionProviderSupport = {
      extension: COMPUTE_EXTENSION_NAME,
      support: {
        readers: [
          {
            kinds: [COMPUTE_KINDS.vm],
            read: ({ isLeftOut }) => {
              checks.push({ stage: "compute", isLeftOut });
              return Promise.resolve({ entities: [vm("i-1", "eu-west-1", "eu-west-1a")] });
            },
          },
        ],
        operations: [],
      },
    };
    const generic: ExtensionProviderSupport = {
      extension: "Generic",
      support: {
        readers: [
          {
            kinds: [GROUP],
            read: ({ isLeftOut }) => {
              checks.push({ stage: "other", isLeftOut });
              return Promise.resolve({ fallbackResources: [listed("disk-1", "rds:db")] });
            },
          },
        ],
        operations: [],
      },
    };
    const adapter = adapterOf([compute, generic], stubClient(), ["AWS::EC2::Volume", "s3:bucket"]);
    okValue(await adapter.retrieveInventory());
    okValue(await adapter.readOne(entityKey(CONNECTION_ID, "disk-1" as ProviderId)));

    expect(checks.map((check) => check.stage)).toEqual(["compute", "other", "other"]);
    for (const { isLeftOut } of checks) {
      if (isLeftOut === undefined) {
        throw new Error("a reader received no Left_Out_Check");
      }
      expect(isLeftOut("AWS::EC2::Volume")).toBe(true);
      expect(isLeftOut("s3:bucket")).toBe(true);
      expect(isLeftOut("aws::ec2::volume")).toBe(false);
      expect(isLeftOut("rds:db")).toBe(false);
    }
  });

  it("gives readers a Left_Out_Check that leaves out nothing for an empty list", async () => {
    const checks: (LeftOutCheck | undefined)[] = [];
    const adapter = adapterOf([
      {
        extension: "Generic",
        support: {
          readers: [
            {
              kinds: [GROUP],
              read: ({ isLeftOut }) => {
                checks.push(isLeftOut);
                return Promise.resolve({});
              },
            },
          ],
          operations: [],
        },
      },
    ]);
    okValue(await adapter.retrieveInventory());
    expect(checks).toHaveLength(1);
    expect(checks[0]?.("AWS::EC2::Volume")).toBe(false);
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
