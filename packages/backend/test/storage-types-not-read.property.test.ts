// Feature: generic-resources, Property 18: The Compute_Extension and the Network_Extension read
// nothing of a Storage_Type.
// For all generated provider data of the mock clients, which holds resources of every Storage_Type
// beside the instances, virtual machines, interfaces, and networks, no entity, Component, or Link
// that the Compute and Network Provider_Support readers report has an identifier that
// `providerTypeOfId` maps to a Storage_Type or that equals the id of a listed storage resource, and
// no such reader calls `listResources`. For all generated simulation inputs, the Compute part of
// `generateWorld` and `NETWORK_SIMULATION.generate` report no fallback resource, no item whose
// `providerType` field is a Storage_Type, and no identifier with the prefix `sim:generic:`.
//
// **Validates: Requirements 10.14**
//
// The readers run against recording fake clients (generic-resources design choice 29): every
// method that a reader takes from the client is recorded by name, and the fake also offers
// `listResources`, whose list holds resources of every Storage_Type, so a reader that read the
// list would be seen. The Network readers receive the VMs that the Compute reader of the same
// provider reported, as the Production_Adapter passes them. The simulation half runs the real
// `generateWorld` with the Compute and Network modules over `arbSimSettings`, and the real
// `NETWORK_SIMULATION.generate` over the world's Compute items with a generated seed, counts, and
// Left_Out_Check.
import {
  type ComputeItems,
  isStorageType,
  type ProviderId,
  type ProviderKindReader,
  type ProviderNetwork,
  type ProviderNetworkInterface,
  type ProviderResource,
  type RawExtensionItems,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import { GENERIC_FIELDS } from "@rackwalk/extension-generic";
import {
  AWS_NETWORK_SUPPORT,
  AZURE_NETWORK_SUPPORT,
  NETWORK_DECLARATION,
  NETWORK_EXTENSION_NAME,
  NETWORK_SIMULATION,
  networkExtension,
} from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { AwsInstance } from "../src/adapters/aws/client.js";
import { readAwsVms } from "../src/adapters/aws/compute-provider.js";
import type { AzureVmRecord, AzureVmSize } from "../src/adapters/azure/client.js";
import { readAzureVms } from "../src/adapters/azure/compute-provider.js";
import type { AzureStatusInput } from "../src/adapters/azure/status.js";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { generateWorld } from "../src/adapters/simulated/generate.js";
import { createRandomSource } from "../src/adapters/simulated/random.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { arbSimSettings } from "./support/arb/sim-settings.js";
import { providerTypeOfId } from "./support/provider-type-of-id.js";

const NUM_RUNS = 100;

const id = (value: string) => value as ProviderId;

// ---------------------------------------------------------------------------------------------
// What the readers report
// ---------------------------------------------------------------------------------------------

/** Every provider identifier of the reported entities, Components, and Links. */
function reportedIds(items: RawExtensionItems): ProviderId[] {
  return [
    ...(items.entities ?? []).map(({ providerId }) => providerId),
    ...(items.components ?? []).map(({ providerId }) => providerId),
    ...(items.links ?? []).map(({ providerId }) => providerId),
  ];
}

/** Asserts that the items hold nothing of a Storage_Type and none of the listed storage ids. */
function expectNothingOfStorage(items: RawExtensionItems, storageIds: ReadonlySet<string>): void {
  expect(items.fallbackResources ?? []).toEqual([]);
  for (const providerId of reportedIds(items)) {
    const type = providerTypeOfId(providerId);
    expect(
      type !== undefined && isStorageType(type),
      `${providerId} names the Storage_Type ${type}`,
    ).toBe(false);
    expect(storageIds.has(providerId.toLowerCase()), `${providerId} is a listed storage id`).toBe(
      false,
    );
  }
}

/** A fake client that records the name of every method a reader takes from it. */
function recording<T extends object>(methods: T): { client: T; calls: string[] } {
  const calls: string[] = [];
  const client = new Proxy(methods, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value === "function" && typeof property === "string") {
        calls.push(property);
      }
      return value;
    },
  });
  return { client, calls };
}

/** The ComputeItems that the Production_Adapter passes on: the VMs that the Compute reader read. */
function computeOf(items: RawExtensionItems): ComputeItems {
  return { regions: [], availabilityZones: [], entities: items.entities ?? [] };
}

type ReaderClient<R> = R extends ProviderKindReader<infer C> ? C : never;
type AwsNetworkClient = ReaderClient<(typeof AWS_NETWORK_SUPPORT)["readers"][number]>;
type AzureNetworkClient = ReaderClient<(typeof AZURE_NETWORK_SUPPORT)["readers"][number]>;

// ---------------------------------------------------------------------------------------------
// Generated AWS data
// ---------------------------------------------------------------------------------------------

const AWS_ACCOUNT = "111122223333";
const AWS_REGIONS = ["us-east-1", "eu-west-1", "ap-south-1"] as const;
const AWS_STATES = ["pending", "running", "stopping", "stopped", "shutting-down", "terminated"];

/** One resource of every Storage_Type, as AWS or the simulation would identify it, per index. */
function awsStorageResources(region: string, index: number): ProviderResource[] {
  const at = `${region}:${AWS_ACCOUNT}`;
  const ids: Record<(typeof STORAGE_TYPES)[number], string> = {
    "s3:bucket": `arn:aws:s3:::bucket-${index}`,
    "ec2:volume": `arn:aws:ec2:${at}:volume/vol-${index}`,
    "elasticfilesystem:file-system": `arn:aws:elasticfilesystem:${at}:file-system/fs-${index}`,
    "fsx:file-system": `arn:aws:fsx:${at}:file-system/fs-${index}`,
    "Microsoft.Storage/storageAccounts": `/subscriptions/s/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/sa${index}`,
    "Microsoft.Compute/disks": `/subscriptions/s/resourceGroups/rg/providers/Microsoft.Compute/disks/disk-${index}`,
    "Microsoft.NetApp/netAppAccounts": `/subscriptions/s/resourceGroups/rg/providers/Microsoft.NetApp/netAppAccounts/na${index}`,
    disk: `disk-${index}`,
    "storage bucket": `storage-bucket-${index}`,
  };
  return STORAGE_TYPES.map((providerType) => ({
    id: id(ids[providerType]),
    providerType,
    region,
    tags: {},
  }));
}

interface AwsCase {
  readonly instances: Map<string, AwsInstance[]>;
  readonly interfaces: ProviderNetworkInterface[];
  readonly networks: ProviderNetwork[];
  readonly resources: ProviderResource[];
}

const arbAwsInstance = (region: string, index: number): fc.Arbitrary<AwsInstance> =>
  fc
    .record({
      zone: fc.option(fc.constantFrom("a", "b", "c"), { nil: undefined }),
      stateName: fc.option(fc.constantFrom(...AWS_STATES), { nil: undefined }),
      named: fc.boolean(),
      hibernationConfigured: fc.boolean(),
      vcpuCount: fc.integer({ min: 0, max: 64 }),
      lastStateChange: fc.nat(),
    })
    .map(
      (r): AwsInstance => ({
        region,
        accountId: AWS_ACCOUNT,
        instanceId: `i-${region.replaceAll("-", "")}${index}`,
        name: r.named ? `vm-${index}` : undefined,
        zone: r.zone === undefined ? undefined : `${region}${r.zone}`,
        stateName: r.stateName,
        stateReasonCode: undefined,
        hibernationConfigured: r.hibernationConfigured,
        vcpuCount: r.vcpuCount,
        memoryBytes: r.vcpuCount * 1024 * 1024 * 1024,
        ipAddresses: [`10.0.0.${index % 250}`],
        lastStateChange: r.lastStateChange,
        status: {},
      }),
    );

const arbAwsCase: fc.Arbitrary<AwsCase> = fc
  .record({
    regions: fc.subarray([...AWS_REGIONS], { minLength: 1 }),
    perRegion: fc.integer({ min: 0, max: 5 }),
    subnetsPerRegion: fc.integer({ min: 0, max: 3 }),
    storagePerType: fc.integer({ min: 1, max: 3 }),
  })
  .chain(({ regions, perRegion, subnetsPerRegion, storagePerType }) =>
    fc
      .tuple(
        ...regions.map((region) =>
          fc.tuple(
            ...Array.from({ length: perRegion }, (_, index) => arbAwsInstance(region, index)),
          ),
        ),
      )
      .chain((byRegion) => {
        const instances = new Map<string, AwsInstance[]>();
        const networks: ProviderNetwork[] = [];
        const subnets: { subnet: ProviderId; vpc: ProviderId; region: string }[] = [];
        for (const [at, region] of regions.entries()) {
          instances.set(region, [...(byRegion[at] ?? [])]);
          const vpc = id(`arn:aws:ec2:${region}:${AWS_ACCOUNT}:vpc/vpc-${at}`);
          networks.push({ id: vpc, name: `vpc-${at}`, region, kind: "virtual network" });
          for (let index = 0; index < subnetsPerRegion; index += 1) {
            const subnet = id(`arn:aws:ec2:${region}:${AWS_ACCOUNT}:subnet/subnet-${at}-${index}`);
            networks.push({
              id: subnet,
              name: `subnet-${index}`,
              region,
              zone: `${region}a`,
              kind: "subnet",
              virtualNetworkId: vpc,
            });
            subnets.push({ subnet, vpc, region });
          }
        }
        const vms = [...instances.values()].flat();
        const resources = regions.flatMap((region) =>
          Array.from({ length: storagePerType }, (_, index) =>
            awsStorageResources(region, index),
          ).flat(),
        );
        if (vms.length === 0 || subnets.length === 0) {
          return fc.constant<AwsCase>({ instances, interfaces: [], networks, resources });
        }
        const arbInterface = fc
          .record({
            vm: fc.constantFrom(...vms),
            subnet: fc.constantFrom(...subnets),
            secondary: fc.boolean(),
            disconnected: fc.boolean(),
          })
          .map(({ vm, subnet, secondary, disconnected }) => ({
            vm,
            subnet,
            secondary,
            disconnected,
          }));
        return fc.array(arbInterface, { maxLength: 8 }).map((picked): AwsCase => {
          const interfaces = picked.map(
            ({ vm, subnet, secondary, disconnected }, index): ProviderNetworkInterface => ({
              id: id(`arn:aws:ec2:${vm.region}:${AWS_ACCOUNT}:network-interface/eni-${index}`),
              name: `eni-${index}`,
              vmProviderId: id(`arn:aws:ec2:${vm.region}:${AWS_ACCOUNT}:instance/${vm.instanceId}`),
              mac: `02:00:00:00:00:${index.toString(16).padStart(2, "0")}`,
              ipAddresses: [`10.1.0.${index}`],
              connectionState: disconnected ? "Disconnected" : "Connected",
              disconnectMethod: secondary ? "detach" : "block",
              subnetId: subnet.subnet,
              vpcId: subnet.vpc,
            }),
          );
          return { instances, interfaces, networks, resources };
        });
      }),
  );

// ---------------------------------------------------------------------------------------------
// Generated Azure data
// ---------------------------------------------------------------------------------------------

const AZURE_LOCATIONS = ["westeurope", "eastus", "northeurope"] as const;
const AZURE_POWER = [
  "PowerState/running",
  "PowerState/deallocated",
  "PowerState/stopped",
  "PowerState/starting",
];
const RG = "/subscriptions/s/resourceGroups/rg/providers";

/** One resource of every Storage_Type, as Azure or the simulation would identify it, per index. */
function azureStorageResources(location: string, index: number): ProviderResource[] {
  const ids: Record<(typeof STORAGE_TYPES)[number], string> = {
    "s3:bucket": `arn:aws:s3:::bucket-${location}-${index}`,
    "ec2:volume": `arn:aws:ec2:us-east-1:${AWS_ACCOUNT}:volume/vol-${location}-${index}`,
    "elasticfilesystem:file-system": `arn:aws:elasticfilesystem:us-east-1:${AWS_ACCOUNT}:file-system/fs-${location}-${index}`,
    "fsx:file-system": `arn:aws:fsx:us-east-1:${AWS_ACCOUNT}:file-system/fs-${location}-${index}`,
    "Microsoft.Storage/storageAccounts": `${RG}/Microsoft.Storage/storageAccounts/sa${location}${index}`,
    "Microsoft.Compute/disks": `${RG}/Microsoft.Compute/disks/disk-${location}-${index}`,
    "Microsoft.NetApp/netAppAccounts": `${RG}/Microsoft.NetApp/netAppAccounts/na${location}${index}`,
    disk: `disk-${location}-${index}`,
    "storage bucket": `storage-bucket-${location}-${index}`,
  };
  return STORAGE_TYPES.map((providerType) => ({
    id: id(ids[providerType]),
    providerType,
    region: location,
    tags: {},
    name: `storage-${index}`,
  }));
}

interface AzureCase {
  readonly vms: Map<string, AzureVmRecord[]>;
  readonly availability: Map<string, AzureStatusInput>;
  readonly interfaces: ProviderNetworkInterface[];
  readonly networks: ProviderNetwork[];
  readonly resources: ProviderResource[];
}

const arbAzureVm = (location: string, index: number): fc.Arbitrary<AzureVmRecord> =>
  fc
    .record({
      zone: fc.option(fc.constantFrom("1", "2", "3"), { nil: undefined }),
      sized: fc.boolean(),
      power: fc.subarray(AZURE_POWER, { maxLength: 1 }),
      hibernationEnabled: fc.boolean(),
    })
    .map(
      (r): AzureVmRecord => ({
        id: id(`${RG}/Microsoft.Compute/virtualMachines/vm-${location}-${index}`),
        name: `vm-${location}-${index}`,
        location,
        zone: r.zone,
        vmSize: r.sized ? "Standard_D2s_v5" : undefined,
        vcpusAvailable: undefined,
        hibernationEnabled: r.hibernationEnabled,
        statusCodes: ["ProvisioningState/succeeded", ...r.power],
        statusTime: undefined,
        timeCreated: undefined,
      }),
    );

const arbAzureCase: fc.Arbitrary<AzureCase> = fc
  .record({
    locations: fc.subarray([...AZURE_LOCATIONS], { minLength: 1 }),
    perLocation: fc.integer({ min: 0, max: 5 }),
    subnetsPerLocation: fc.integer({ min: 0, max: 3 }),
    storagePerType: fc.integer({ min: 1, max: 3 }),
    available: fc.constantFrom("Available", "Unavailable", "Degraded", "Unknown"),
  })
  .chain(({ locations, perLocation, subnetsPerLocation, storagePerType, available }) =>
    fc
      .tuple(
        ...locations.map((location) =>
          fc.tuple(
            ...Array.from({ length: perLocation }, (_, index) => arbAzureVm(location, index)),
          ),
        ),
      )
      .chain((byLocation) => {
        const vms = new Map<string, AzureVmRecord[]>();
        const availability = new Map<string, AzureStatusInput>();
        const networks: ProviderNetwork[] = [];
        const subnets: { subnet: ProviderId; vnet: ProviderId }[] = [];
        for (const [at, location] of locations.entries()) {
          const records = [...(byLocation[at] ?? [])];
          vms.set(location, records);
          for (const vm of records) {
            availability.set(vm.id.toLowerCase(), { availabilityState: available });
          }
          const vnet = id(`${RG}/Microsoft.Network/virtualNetworks/vn-${location}`);
          networks.push({
            id: vnet,
            name: `vn-${location}`,
            region: location,
            kind: "virtual network",
          });
          for (let index = 0; index < subnetsPerLocation; index += 1) {
            const subnet = id(`${vnet}/subnets/s${index}`);
            networks.push({
              id: subnet,
              name: `s${index}`,
              region: location,
              kind: "subnet",
              virtualNetworkId: vnet,
            });
            subnets.push({ subnet, vnet });
          }
        }
        const all = [...vms.values()].flat();
        const resources = locations.flatMap((location) =>
          Array.from({ length: storagePerType }, (_, index) =>
            azureStorageResources(location, index),
          ).flat(),
        );
        if (all.length === 0 || subnets.length === 0) {
          return fc.constant<AzureCase>({ vms, availability, interfaces: [], networks, resources });
        }
        const arbInterface = fc.record({
          vm: fc.constantFrom(...all),
          subnet: fc.constantFrom(...subnets),
          disconnected: fc.boolean(),
          lowerCased: fc.boolean(),
        });
        return fc.array(arbInterface, { maxLength: 8 }).map((picked): AzureCase => {
          const interfaces = picked.map(
            ({ vm, subnet, disconnected, lowerCased }, index): ProviderNetworkInterface => ({
              id: id(`${RG}/Microsoft.Network/networkInterfaces/nic-${index}`),
              name: `nic-${index}`,
              // ARM does not keep the casing of ids alike across its APIs.
              vmProviderId: id(lowerCased ? vm.id.toLowerCase() : vm.id),
              mac: `00:0d:3a:00:00:${index.toString(16).padStart(2, "0")}`,
              ipAddresses: [`10.2.0.${index}`],
              connectionState: disconnected ? "Disconnected" : "Connected",
              disconnectMethod: "block",
              subnetId: id(lowerCased ? subnet.subnet.toLowerCase() : subnet.subnet),
              vpcId: id(lowerCased ? subnet.vnet.toLowerCase() : subnet.vnet),
            }),
          );
          return { vms, availability, interfaces, networks, resources };
        });
      }),
  );

const SIZES: ReadonlyMap<string, AzureVmSize> = new Map([
  ["standard_d2s_v5", { vcpuCount: 2, memoryBytes: 8 * 1024 * 1024 * 1024 }],
]);

// ---------------------------------------------------------------------------------------------
// The simulation
// ---------------------------------------------------------------------------------------------

const built = buildExtensionRegistry({}, [computeExtension, networkExtension]);
if (!built.ok) {
  throw new Error(built.faults.map((fault) => fault.message).join("\n"));
}
const REGISTRY = built.registry;

/** The prefix of the identifiers that the Generic_Extension's generator gives. */
const GENERIC_PREFIX = "sim:generic:";

/** Asserts that no simulated item is a fallback resource, names a Storage_Type, or is generic. */
function expectNoSimulatedStorage(items: {
  readonly entities?: readonly { providerId: ProviderId; fields?: Record<string, unknown> }[];
  readonly components?: readonly { providerId: ProviderId; fields?: Record<string, unknown> }[];
  readonly links?: readonly { providerId: ProviderId; fields?: Record<string, unknown> }[];
  readonly fallbackResources?: readonly unknown[];
}): void {
  expect(items.fallbackResources ?? []).toEqual([]);
  for (const item of [
    ...(items.entities ?? []),
    ...(items.components ?? []),
    ...(items.links ?? []),
  ]) {
    const providerType = item.fields?.[GENERIC_FIELDS.providerType];
    expect(
      typeof providerType === "string" && isStorageType(providerType),
      `${item.providerId} has the providerType ${String(providerType)}`,
    ).toBe(false);
    expect(item.providerId.startsWith(GENERIC_PREFIX), `${item.providerId} is generic`).toBe(false);
  }
}

/** A Left_Out_Check over Storage_Types and other types, some in another letter case. */
const arbLeftOut: fc.Arbitrary<readonly string[]> = fc.subarray([
  ...STORAGE_TYPES,
  "EC2:Volume",
  "rds:db",
  "Microsoft.Sql/servers",
]);

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("providerTypeOfId", () => {
  it("gives the type of an ARN and of an Azure resource id, and none for other text", () => {
    expect(providerTypeOfId("arn:aws:ec2:us-east-1:111:volume/vol-1")).toBe("ec2:volume");
    expect(providerTypeOfId("arn:aws:ec2:us-east-1:111:instance/i-1")).toBe("ec2:instance");
    expect(providerTypeOfId("arn:aws:s3:::bucket")).toBeUndefined();
    expect(providerTypeOfId(`${RG}/Microsoft.Compute/disks/d1`)).toBe("Microsoft.Compute/disks");
    expect(providerTypeOfId(`${RG}/Microsoft.Network/virtualNetworks/vn/subnets/a`)).toBe(
      "Microsoft.Network/virtualNetworks/subnets",
    );
    expect(providerTypeOfId("sim:network:vif:sim:vm:1:0")).toBeUndefined();
    expect(providerTypeOfId("disk-1")).toBeUndefined();
  });
});

describe("Feature: generic-resources, Property 18: The Compute_Extension and the Network_Extension read nothing of a Storage_Type", () => {
  it("the AWS Compute and Network readers report nothing of a Storage_Type and never list the resources", async () => {
    await fc.assert(
      fc.asyncProperty(arbAwsCase, async (c) => {
        const storageIds = new Set(
          c.resources.map(({ id: resourceId }) => resourceId.toLowerCase()),
        );
        const { client, calls } = recording({
          async regions() {
            return [...c.instances.keys()];
          },
          async instances(region: string) {
            return c.instances.get(region) ?? [];
          },
          async listNetworkInterfaces() {
            return c.interfaces;
          },
          async listNetworks() {
            return c.networks;
          },
          async listResources() {
            return { resources: c.resources, incompleteRegions: [] };
          },
        });
        const vms = await readAwsVms({ client, compute: computeOf({}) });
        expectNothingOfStorage(vms, storageIds);
        for (const reader of AWS_NETWORK_SUPPORT.readers) {
          const items = await reader.read({
            client: client as unknown as AwsNetworkClient,
            compute: computeOf(vms),
          });
          expectNothingOfStorage(items, storageIds);
        }
        expect(calls).not.toContain("listResources");
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("the Azure Compute and Network readers report nothing of a Storage_Type and never list the resources", async () => {
    await fc.assert(
      fc.asyncProperty(arbAzureCase, async (c) => {
        const storageIds = new Set(
          c.resources.map(({ id: resourceId }) => resourceId.toLowerCase()),
        );
        const { client, calls } = recording({
          async listVirtualMachines() {
            return c.vms;
          },
          async listAvailabilityStatuses() {
            return c.availability;
          },
          async vmSizes(_location: string) {
            return SIZES;
          },
          isTransitionPending(_vmId: ProviderId) {
            return false;
          },
          async listNetworkInterfaces() {
            return c.interfaces;
          },
          async listNetworks() {
            return c.networks;
          },
          async listResources() {
            return { resources: c.resources, zonesUnavailable: false };
          },
        });
        const vms = await readAzureVms({ client, compute: computeOf({}) });
        expectNothingOfStorage(vms, storageIds);
        for (const reader of AZURE_NETWORK_SUPPORT.readers) {
          const items = await reader.read({
            client: client as unknown as AzureNetworkClient,
            compute: computeOf(vms),
          });
          expectNothingOfStorage(items, storageIds);
        }
        expect(calls).not.toContain("listResources");
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("the Compute part of generateWorld and NETWORK_SIMULATION.generate report nothing of a Storage_Type", () => {
    let withItems = 0;
    fc.assert(
      fc.property(
        arbSimSettings({ registry: REGISTRY }),
        fc.nat({ max: 0xffff_ffff }),
        arbLeftOut,
        (c, seed, leftOut) => {
          const capabilitySet = simulatedCapabilitySet(c.registry, {
            simSettings: c.settings,
            capabilityRemovals: c.capabilityRemovals,
          });
          const world = generateWorld(c.settings, c.registry.declarations, c.seed, {
            capabilitySet,
            excludedResourceTypes: [...c.connectionConfig.excludedResourceTypes, ...leftOut],
            startTime: c.loadedAt,
          });
          expectNoSimulatedStorage({
            entities: [...world.hosts, ...world.vms, ...world.entities],
            components: world.components,
            links: world.links,
            fallbackResources: world.fallbackResources,
          });

          const configured = c.settings.extensionCounts[NETWORK_EXTENSION_NAME] ?? {};
          const counts: Record<string, number> = {};
          for (const count of NETWORK_DECLARATION.simulation?.counts ?? []) {
            counts[count.name] = configured[count.name] ?? count.default;
          }
          const excluded = new Set(leftOut);
          const items = NETWORK_SIMULATION.generate({
            compute: {
              regions: world.regions,
              availabilityZones: world.availabilityZones,
              entities: [...world.hosts, ...world.vms],
            },
            counts,
            random: createRandomSource(seed),
            hideHosts: c.settings.hideHosts === true,
            isLeftOut: (providerType) => excluded.has(providerType),
          });
          expectNoSimulatedStorage(items);
          if (reportedIds(items).length > 0 && world.vms.length > 0) {
            withItems += 1;
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
    // The property is not vacuous: many cases generate VMs and network items.
    expect(withItems).toBeGreaterThan(NUM_RUNS / 10);
  });
});
