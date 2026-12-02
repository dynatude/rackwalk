// Integration test of the network reads of the AWS and Azure Production_Adapters
// (network-topology tasks.md, task 7.10; design.md, "Integration tests"; Req 5.2, 5.6, 5.7, 5.15,
// 5.19, 8.13, 8.17).
//
// Each provider's Production_Adapter, registered through `productionAdapterConstructor` with the
// registration of `adapters/aws/registration.ts` or `adapters/azure/registration.ts` and with its
// `create` building the same adapter over the fake SDK (as `test/support/production-inventory.ts`
// does), reads one Cloud_Connection through the Inventory_Service. The fake's lists hold network
// interfaces on reported VMs in subnets of VPCs or virtual networks. After one full read:
// - each interface is a Virtual_Interface of its VM with the mapped fields, the one Health_Signal
//   `connectionState`, and the memberships in its subnet and in that subnet's VPC or virtual
//   network; the subnets and the VPCs or virtual networks are Networks; on AWS, a detached
//   interface that carries the record of a Disconnect_Interface stays on the VM that the record
//   names, Disconnected;
// - with the Generic_Extension enabled, the interfaces, subnets, and VPCs or virtual networks that
//   the provider's resource list also holds appear once, as network items, and not as
//   Generic_Resources, while a security group stays a Generic_Resource; with the Network_Extension
//   disabled they are Generic_Resources;
// - a refused network read leaves out the network items, completes the retrieval with the VMs, and
//   records one `incomplete-data` problem for each kind of the network reader.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  derivedProviderId,
  type Entity,
  type Inventory,
  type ProviderId,
  type RecordedProblem,
} from "@rackwalk/contract";
import { GENERIC_FIELDS, GENERIC_KINDS } from "@rackwalk/extension-generic";
import { NETWORK_EXTENSION_NAME, NETWORK_KINDS } from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { AwsClient, awsInstanceArn } from "../src/adapters/aws/client.js";
import { awsInterfaceRecordTags } from "../src/adapters/aws/network-tags.js";
import { AWS_ADAPTER_REGISTRATION } from "../src/adapters/aws/registration.js";
import { AWS_CLOUD_SIGN_IN } from "../src/adapters/aws/sign-in-flow.js";
import { AzureClient } from "../src/adapters/azure/client.js";
import {
  AZURE_ADAPTER_REGISTRATION,
  AZURE_CLOUD_SIGN_IN,
} from "../src/adapters/azure/registration.js";
import type { AdapterConstructors, CredentialSource } from "../src/adapters/factory.js";
import { ProductionAdapter } from "../src/adapters/production-adapter.js";
import { productionAdapterConstructor } from "../src/adapters/provider-support.js";
import { systemAdapterRuntime } from "../src/adapters/runtime.js";
import { SecretResolver } from "../src/config/secrets.js";
import { startupFaultReport, validateConfig } from "../src/config/validate-config.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { InventoryService, type TickResult } from "../src/inventory/inventory-service.js";
import { withAccessAndAudit } from "./support/access-config.js";
import {
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import {
  AWS_MOCK_ACCOUNT,
  type AwsMockNetworkInterface,
  type AwsMockResource,
  type AwsMockWorld,
  mockAwsSdk,
  refuseOperations,
} from "./support/mock-aws-client.js";
import {
  AZURE_MOCK_SUBSCRIPTION,
  AZURE_VM_RESOURCE_TYPE,
  type AzureMockWorld,
  azureNetworkResourceId,
  azureSubnetId,
  azureVmId,
  mockAzureApis,
  recasedResourceGroup,
  refuseApis,
} from "./support/mock-azure-client.js";
import type { ProductionFake } from "./support/production-inventory.js";

// ---------------------------------------------------------------------------------------------
// The Inventory_Service over one Production_Adapter
// ---------------------------------------------------------------------------------------------

const CONNECTION = "network-read" as ConnectionId;

const ENV: Readonly<Record<string, string>> = {
  AWS_KEY_ID: "AKIA-network-read-7-10",
  AWS_SECRET_KEY: "aws-secret-network-read-7-10",
  AZURE_TENANT: "00000000-0000-4000-8000-000000000710",
  AZURE_CLIENT: "rackwalk-reader",
  AZURE_SECRET: "azure-secret-network-read-7-10",
  AZURE_SUBSCRIPTION: AZURE_MOCK_SUBSCRIPTION,
};

const CREDENTIALS = {
  aws: {
    accessKeyId: { secretRef: { env: "AWS_KEY_ID" } },
    secretAccessKey: { secretRef: { env: "AWS_SECRET_KEY" } },
  },
  azure: {
    tenantId: { secretRef: { env: "AZURE_TENANT" } },
    clientId: { secretRef: { env: "AZURE_CLIENT" } },
    clientSecret: { secretRef: { env: "AZURE_SECRET" } },
    subscriptionId: { secretRef: { env: "AZURE_SUBSCRIPTION" } },
  },
} as const;

const NO_CREDENTIALS: CredentialSource = { current: () => undefined };

/** The registration of the fake's adapter type, with `create` building the adapter over the fake. */
function constructorsOf(fake: ProductionFake): AdapterConstructors {
  if (fake.adapterType === "aws") {
    return {
      aws: productionAdapterConstructor({
        ...AWS_ADAPTER_REGISTRATION,
        create: (connection, context) =>
          new ProductionAdapter({
            connection,
            context,
            client: new AwsClient({
              credentials: context.credentials ?? NO_CREDENTIALS,
              sdk: fake.mock.sdk,
              clock: context.runtime.clock,
            }),
            cloudSignIn: AWS_CLOUD_SIGN_IN,
          }),
      }),
    };
  }
  return {
    azure: productionAdapterConstructor({
      ...AZURE_ADAPTER_REGISTRATION,
      create: (connection, context) =>
        new ProductionAdapter({
          connection,
          context,
          client: new AzureClient({
            credentials: context.credentials ?? NO_CREDENTIALS,
            endpoint: connection.endpoint,
            createApis: fake.mock.createApis,
            clock: context.runtime.clock,
          }),
          cloudSignIn: AZURE_CLOUD_SIGN_IN,
          providerIdComparison: "case-insensitive",
        }),
    }),
  };
}

/**
 * A loaded Inventory_Service over the default Extension modules, with the Generic_Extension
 * enabled and the Network_Extension enabled or disabled.
 */
async function networkInventory(
  fake: ProductionFake,
  network: "enabled" | "disabled" = "enabled",
): Promise<InventoryService> {
  const result = validateConfig(
    withAccessAndAudit({
      ...(network === "disabled"
        ? { extensions: { [NETWORK_EXTENSION_NAME]: { enabled: false } } }
        : {}),
      cloudConnections: [
        {
          id: CONNECTION,
          name: `${fake.adapterType} network`,
          adapterType: fake.adapterType,
          credentials: CREDENTIALS[fake.adapterType],
        },
      ],
    }),
    EXTENSION_MODULES,
    { plainHttpForTests: true },
  );
  if (!result.ok) {
    throw new Error(`expected the configuration to load:\n${startupFaultReport(result.faults)}`);
  }
  const service = new InventoryService({
    registry: result.config.registry,
    runtime: systemAdapterRuntime(),
    secrets: new SecretResolver({ env: ENV }),
    constructors: constructorsOf(fake),
  });
  const loaded = await service.load(result.config.cloudConnections);
  if (!loaded.ok) {
    throw new Error(`expected the Cloud_Connection to load:\n${startupFaultReport(loaded.faults)}`);
  }
  return service;
}

/** One full read; fails unless it refreshed. */
async function fullRead(service: InventoryService): Promise<Inventory> {
  const result: TickResult = await service.tick(CONNECTION);
  if (result.outcome !== "refreshed") {
    throw new Error(`expected a refreshed full read, got ${JSON.stringify(result)}`);
  }
  expect(result.availability.unavailable).toBe(false);
  return result.refresh.inventory;
}

// ---------------------------------------------------------------------------------------------
// Views of the Inventory
// ---------------------------------------------------------------------------------------------

function byProviderId<T extends { readonly providerId: string }>(a: T, b: T): number {
  return a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0;
}

/** Each Virtual_Interface with its VM and its Networks by provider identifier. */
function virtualInterfaces(inventory: Inventory) {
  const providerIdOf = new Map(inventory.entities.map((entity) => [entity.key, entity.providerId]));
  return inventory.components
    .filter(({ kind }) => kind === NETWORK_KINDS.virtualInterface)
    .map((component) => ({
      providerId: component.providerId,
      name: component.name,
      vm: providerIdOf.get(component.entityKey),
      panelFace: component.panelFace,
      fields: component.fields,
      // The names and values; the Inventory_Service stamps each with the time of the read.
      healthSignals: component.healthSignals.map(({ name, value }) => ({ name, value })),
      networks: component.groupEntities
        .map((key) => providerIdOf.get(key) ?? `(unknown ${key})`)
        .sort(),
    }))
    .sort(byProviderId);
}

/** Each Network with its name, Region, and fields. */
function networks(inventory: Inventory) {
  return inventory.entities
    .filter(({ kind }) => kind === NETWORK_KINDS.network)
    .map((entity) => ({
      providerId: entity.providerId,
      name: entity.name,
      region: entity.region,
      fields: entity.fields,
    }))
    .sort(byProviderId);
}

/** Each Generic_Resource by provider identifier and provider type. */
function genericResources(entities: readonly Entity[]) {
  return entities
    .filter(({ kind }) => kind === GENERIC_KINDS.resource)
    .map((entity) => ({
      providerId: entity.providerId,
      providerType: entity.fields[GENERIC_FIELDS.providerType],
    }))
    .sort(byProviderId);
}

/** How often each provider identifier occurs among the entities and Components, by `key`. */
function occurrences(inventory: Inventory, key: (id: string) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { providerId } of [...inventory.entities, ...inventory.components]) {
    counts.set(key(providerId), (counts.get(key(providerId)) ?? 0) + 1);
  }
  return counts;
}

function vmProviderIds(inventory: Inventory): string[] {
  return inventory.entities
    .filter(({ kind }) => kind === COMPUTE_KINDS.vm)
    .map(({ providerId }) => providerId)
    .sort();
}

function incompleteData(problems: readonly RecordedProblem[]) {
  return problems.filter((problem) => problem.kind === "incomplete-data");
}

/**
 * The kinds that each network reader reads, and so the kinds of a refused network read: those of
 * the `network-interfaces` and `virtual-switches` features (task 14.2).
 */
const READER_KINDS = [
  NETWORK_KINDS.networkPort,
  NETWORK_KINDS.virtualInterface,
  NETWORK_KINDS.network,
  NETWORK_KINDS.networkMembership,
  NETWORK_KINDS.switch,
  NETWORK_KINDS.networkCable,
  NETWORK_KINDS.virtualLink,
  NETWORK_KINDS.networkRepresentation,
].sort();

/**
 * Every Switch is the derived Virtual_Switch of one of `networks` (one each), every Network_Port
 * belongs to one of them, and every Link is a Network_Cable or a Virtual_Link with a derived
 * identifier; none of them is a Generic_Resource, as only Switches are entities (task 14.6).
 */
function expectOnlyDerived(inventory: Inventory, networks: readonly string[]): void {
  const norm = (id: string) => id.toLowerCase();
  const switches = inventory.entities.filter(({ kind }) => kind === NETWORK_KINDS.switch);
  expect(switches.map(({ providerId }) => norm(providerId)).sort()).toEqual(
    networks.map((id) => norm(derivedProviderId("switch", id as ProviderId))).sort(),
  );
  const switchKeys = new Set(switches.map(({ key }) => key));
  for (const port of inventory.components.filter(
    ({ kind }) => kind === NETWORK_KINDS.networkPort,
  )) {
    expect(switchKeys.has(port.entityKey), port.providerId).toBe(true);
  }
  for (const link of inventory.links) {
    expect([NETWORK_KINDS.networkCable, NETWORK_KINDS.virtualLink]).toContain(link.kind);
  }
  const derivedIds = new Set(
    [...switches, ...inventory.components, ...inventory.links].map(({ providerId }) =>
      norm(providerId),
    ),
  );
  for (const resource of genericResources(inventory.entities)) {
    expect(derivedIds.has(norm(resource.providerId)), resource.providerId).toBe(false);
  }
}

/** A machine described for both providers; only the named provider's part is read. */
function machine(
  region: string,
  zone: { aws: string; azure: string },
  aws: { instanceId: string },
  azure: { resourceGroup: string; name: string },
): ProviderInstance {
  return {
    region,
    zone,
    hibernationEnabled: false,
    aws: {
      instanceId: aws.instanceId,
      stateName: "running",
      stateReasonCode: undefined,
      status: { instanceCheck: "ok", systemCheck: "ok", events: [] },
    },
    azure: {
      ...azure,
      powerStateCode: "PowerState/running",
      hibernated: false,
      availability: { availabilityState: "Available" },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// AWS
// ---------------------------------------------------------------------------------------------

describe("the AWS Production_Adapter's network read (task 7.10)", () => {
  const REGION = "eu-west-1";
  const UNUSED_AZURE = { resourceGroup: "rg-unused", name: "unused" };
  const WEB = machine(
    REGION,
    { aws: "eu-west-1a", azure: "1" },
    { instanceId: "i-0web" },
    UNUSED_AZURE,
  );
  const DB = machine(
    REGION,
    { aws: "eu-west-1b", azure: "2" },
    { instanceId: "i-0db" },
    UNUSED_AZURE,
  );

  const arn = (type: string, id: string): string =>
    `arn:aws:ec2:${REGION}:${AWS_MOCK_ACCOUNT}:${type}/${id}`;
  const webArn = awsInstanceArn(REGION, AWS_MOCK_ACCOUNT, WEB.aws.instanceId);
  const dbArn = awsInstanceArn(REGION, AWS_MOCK_ACCOUNT, DB.aws.instanceId);
  const subnetA = arn("subnet", "subnet-0a");
  const subnetB = arn("subnet", "subnet-0b");
  const vpc = arn("vpc", "vpc-0main");
  const webPrimary = arn("network-interface", "eni-0web0");
  const webSecondary = arn("network-interface", "eni-0web1");
  const dbDetached = arn("network-interface", "eni-0db1");
  const securityGroup = arn("security-group", "sg-0web");

  const networkInterfaces: AwsMockNetworkInterface[] = [
    {
      region: REGION,
      networkInterface: {
        NetworkInterfaceId: "eni-0web0",
        MacAddress: "0A:1B:2C:3D:4E:01",
        SubnetId: "subnet-0a",
        VpcId: "vpc-0main",
        OwnerId: AWS_MOCK_ACCOUNT,
        Groups: [{ GroupId: "sg-0web" }],
        Attachment: { InstanceId: WEB.aws.instanceId, DeviceIndex: 0, Status: "attached" },
        TagSet: [{ Key: "Name", Value: "web-primary" }],
        PrivateIpAddress: "10.0.1.10",
        Association: { PublicIp: "54.0.0.1" },
      },
    },
    {
      region: REGION,
      networkInterface: {
        NetworkInterfaceId: "eni-0web1",
        MacAddress: "0A:1B:2C:3D:4E:02",
        SubnetId: "subnet-0a",
        VpcId: "vpc-0main",
        OwnerId: AWS_MOCK_ACCOUNT,
        Groups: [{ GroupId: "sg-0web" }],
        Attachment: { InstanceId: WEB.aws.instanceId, DeviceIndex: 1, Status: "attached" },
        PrivateIpAddress: "10.0.1.11",
      },
    },
    // Detached by a Disconnect_Interface, which left the record naming the instance (Req 8.17).
    {
      region: REGION,
      networkInterface: {
        NetworkInterfaceId: "eni-0db1",
        MacAddress: "0A:1B:2C:3D:4E:03",
        SubnetId: "subnet-0b",
        VpcId: "vpc-0main",
        OwnerId: AWS_MOCK_ACCOUNT,
        Groups: [{ GroupId: "sg-0web" }],
        Status: "available",
        TagSet: awsInterfaceRecordTags({
          method: "detach",
          instanceId: DB.aws.instanceId,
          deviceIndex: 1,
        }),
        PrivateIpAddress: "10.0.2.20",
      },
    },
  ];

  function world(overrides: Partial<AwsMockWorld> = {}): AwsMockWorld {
    return {
      instances: toAwsMockInstances([WEB, DB]),
      networkInterfaces,
      subnets: [
        {
          region: REGION,
          subnet: {
            SubnetId: "subnet-0a",
            VpcId: "vpc-0main",
            OwnerId: AWS_MOCK_ACCOUNT,
            SubnetArn: subnetA,
            AvailabilityZone: "eu-west-1a",
            Tags: [{ Key: "Name", Value: "app-a" }],
          },
        },
        {
          region: REGION,
          subnet: {
            SubnetId: "subnet-0b",
            VpcId: "vpc-0main",
            OwnerId: AWS_MOCK_ACCOUNT,
            SubnetArn: subnetB,
            AvailabilityZone: "eu-west-1b",
          },
        },
      ],
      vpcs: [
        {
          region: REGION,
          vpc: {
            VpcId: "vpc-0main",
            OwnerId: AWS_MOCK_ACCOUNT,
            Tags: [{ Key: "Name", Value: "main" }],
          },
        },
      ],
      securityGroups: [
        { region: REGION, securityGroup: { GroupId: "sg-0web", VpcId: "vpc-0main" } },
      ],
      ...overrides,
    };
  }

  /** The Resource Explorer list: the instances, the network items, and a security group. */
  const resources: AwsMockResource[] = (
    [
      [webArn, "ec2:instance"],
      [dbArn, "ec2:instance"],
      [webPrimary, "ec2:network-interface"],
      [webSecondary, "ec2:network-interface"],
      [dbDetached, "ec2:network-interface"],
      [subnetA, "ec2:subnet"],
      [subnetB, "ec2:subnet"],
      [vpc, "ec2:vpc"],
      [securityGroup, "ec2:security-group"],
    ] as const
  ).map(([Arn, ResourceType]) => ({
    region: REGION,
    resource: { Arn, Region: REGION, ResourceType, Properties: [{ Name: "tags", Data: [] }] },
  }));

  const NETWORK_ITEM_IDS = [webPrimary, webSecondary, dbDetached, subnetA, subnetB, vpc];

  it("reports the interfaces as Virtual_Interfaces with two memberships, the subnets and the VPC as Networks, each once and not as a Generic_Resource", async () => {
    const service = await networkInventory({
      adapterType: "aws",
      mock: mockAwsSdk(world({ resources })),
    });
    const inventory = await fullRead(service);

    expect(vmProviderIds(inventory)).toEqual([dbArn, webArn].sort());
    expect(virtualInterfaces(inventory)).toEqual(
      [
        {
          providerId: webPrimary,
          name: "web-primary",
          vm: webArn,
          panelFace: "rear",
          fields: {
            mac: "0a:1b:2c:3d:4e:01",
            ipAddresses: ["10.0.1.10", "54.0.0.1"],
            connectionState: "Connected",
            disconnectMethod: "block",
          },
          healthSignals: [{ name: "connectionState", value: "Connected" }],
          networks: [subnetA, vpc].sort(),
        },
        {
          providerId: webSecondary,
          name: "eni-0web1",
          vm: webArn,
          panelFace: "rear",
          fields: {
            mac: "0a:1b:2c:3d:4e:02",
            ipAddresses: ["10.0.1.11"],
            connectionState: "Connected",
            disconnectMethod: "detach",
          },
          healthSignals: [{ name: "connectionState", value: "Connected" }],
          networks: [subnetA, vpc].sort(),
        },
        {
          // Detached with the record: still on the VM that the record names (Req 8.17).
          providerId: dbDetached,
          name: "eni-0db1",
          vm: dbArn,
          panelFace: "rear",
          fields: {
            mac: "0a:1b:2c:3d:4e:03",
            ipAddresses: ["10.0.2.20"],
            connectionState: "Disconnected",
            disconnectMethod: "detach",
          },
          healthSignals: [{ name: "connectionState", value: "Disconnected" }],
          networks: [subnetB, vpc].sort(),
        },
      ].sort(byProviderId),
    );
    expect(networks(inventory)).toEqual(
      [
        { providerId: subnetA, name: "app-a", region: REGION, fields: { networkKind: "subnet" } },
        {
          providerId: subnetB,
          name: "subnet-0b",
          region: REGION,
          fields: { networkKind: "subnet" },
        },
        {
          providerId: vpc,
          name: "main",
          region: REGION,
          fields: { networkKind: "virtual network" },
        },
      ].sort(byProviderId),
    );
    // Only derived Virtual_Switches, their ports, and their Links on a provider without Hosts
    // (Req 5.15, 14.1); task 14.6 checks them in detail.
    expectOnlyDerived(inventory, [subnetA, subnetB, vpc]);

    // Each network item once, as a network item; the security group stays generic.
    const counts = occurrences(inventory, (id) => id);
    for (const id of NETWORK_ITEM_IDS) {
      expect(counts.get(id), id).toBe(1);
    }
    expect(genericResources(inventory.entities)).toEqual([
      { providerId: securityGroup, providerType: "ec2:security-group" },
    ]);
    expect(incompleteData(service.recordedProblems(CONNECTION))).toEqual([]);
  }, 30_000);

  it("reports the interfaces, subnets, and VPC as Generic_Resources with the Network_Extension disabled", async () => {
    const service = await networkInventory(
      { adapterType: "aws", mock: mockAwsSdk(world({ resources })) },
      "disabled",
    );
    const inventory = await fullRead(service);

    expect(vmProviderIds(inventory)).toEqual([dbArn, webArn].sort());
    expect(inventory.components).toEqual([]);
    expect(networks(inventory)).toEqual([]);
    expect(genericResources(inventory.entities)).toEqual(
      [
        { providerId: webPrimary, providerType: "ec2:network-interface" },
        { providerId: webSecondary, providerType: "ec2:network-interface" },
        { providerId: dbDetached, providerType: "ec2:network-interface" },
        { providerId: subnetA, providerType: "ec2:subnet" },
        { providerId: subnetB, providerType: "ec2:subnet" },
        { providerId: vpc, providerType: "ec2:vpc" },
        { providerId: securityGroup, providerType: "ec2:security-group" },
      ].sort(byProviderId),
    );
  }, 30_000);

  it("completes the retrieval with the VMs and records the refused network read once per kind", async () => {
    const service = await networkInventory({
      adapterType: "aws",
      mock: mockAwsSdk(world({ refuse: refuseOperations(["DescribeNetworkInterfaces"]) })),
    });
    const inventory = await fullRead(service);

    expect(vmProviderIds(inventory)).toEqual([dbArn, webArn].sort());
    expect(virtualInterfaces(inventory)).toEqual([]);
    expect(networks(inventory)).toEqual([]);

    const records = incompleteData(service.recordedProblems(CONNECTION));
    expect(records.map((record) => record.itemKind).sort()).toEqual(READER_KINDS);
    for (const record of records) {
      expect(record).toMatchObject({
        kind: "incomplete-data",
        connectionId: CONNECTION,
        region: REGION,
        problem: expect.stringContaining("DescribeNetworkInterfaces"),
      });
    }
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------
// Azure
// ---------------------------------------------------------------------------------------------

describe("the Azure Production_Adapter's network read (task 7.10)", () => {
  const LOCATION = "westeurope";
  const UNUSED_AWS = { instanceId: "i-0unused" };
  const WEB = machine(LOCATION, { aws: "unused", azure: "1" }, UNUSED_AWS, {
    resourceGroup: "rg-App",
    name: "web-1",
  });
  const DB = machine(LOCATION, { aws: "unused", azure: "2" }, UNUSED_AWS, {
    resourceGroup: "rg-App",
    name: "db-1",
  });

  const webId = azureVmId("rg-App", "web-1");
  const dbId = azureVmId("rg-App", "db-1");
  const vnet = azureNetworkResourceId("rg-Net", "virtualNetworks", "vnet-a");
  const frontend = azureSubnetId("rg-Net", "vnet-a", "frontend");
  const backend = azureSubnetId("rg-Net", "vnet-a", "backend");
  const webNic = azureNetworkResourceId("rg-App", "networkInterfaces", "web-1-nic");
  const dbNic = azureNetworkResourceId("rg-App", "networkInterfaces", "db-1-nic");
  const nsg = azureNetworkResourceId("rg-Net", "networkSecurityGroups", "web-nsg");
  const publicIp = azureNetworkResourceId("rg-App", "publicIPAddresses", "web-1-pip");

  function world(overrides: Partial<AzureMockWorld> = {}): AzureMockWorld {
    return {
      ...toAzureMockWorld([WEB, DB]),
      networkInterfaces: [
        {
          id: webNic,
          name: "web-1-nic",
          location: LOCATION,
          macAddress: "00-0D-3A-00-00-01",
          // ARM may give the machine and the subnet in another casing than their own lists.
          virtualMachine: { id: recasedResourceGroup(webId) },
          ipConfigurations: [
            {
              primary: true,
              privateIPAddress: "10.1.0.4",
              publicIPAddress: { id: publicIp, ipAddress: "52.0.0.1" },
              subnet: { id: recasedResourceGroup(frontend) },
            },
          ],
        },
        {
          id: dbNic,
          name: "db-1-nic",
          location: LOCATION,
          macAddress: "00-0D-3A-00-00-02",
          virtualMachine: { id: dbId },
          ipConfigurations: [
            { primary: true, privateIPAddress: "10.1.1.4", subnet: { id: backend } },
          ],
        },
      ],
      virtualNetworks: [
        {
          id: vnet,
          name: "vnet-a",
          location: LOCATION,
          subnets: [
            { id: frontend, name: "frontend" },
            { id: backend, name: "backend" },
          ],
        },
      ],
      networkSecurityGroups: [{ id: nsg, name: "web-nsg", location: LOCATION, tags: {} }],
      ...overrides,
    };
  }

  /** The Resource Manager list, every id in another casing of its resource group. */
  const resources = (
    [
      [webId, "web-1", AZURE_VM_RESOURCE_TYPE],
      [dbId, "db-1", AZURE_VM_RESOURCE_TYPE],
      [webNic, "web-1-nic", "Microsoft.Network/networkInterfaces"],
      [dbNic, "db-1-nic", "Microsoft.Network/networkInterfaces"],
      [vnet, "vnet-a", "Microsoft.Network/virtualNetworks"],
      [frontend, "frontend", "Microsoft.Network/virtualNetworks/subnets"],
      [backend, "backend", "Microsoft.Network/virtualNetworks/subnets"],
      [nsg, "web-nsg", "Microsoft.Network/networkSecurityGroups"],
    ] as const
  ).map(([id, name, type]) => ({
    id: recasedResourceGroup(id),
    name,
    type,
    location: LOCATION,
    tags: {},
  }));

  const NETWORK_ITEM_IDS = [webNic, dbNic, vnet, frontend, backend];

  it("reports the interfaces as Virtual_Interfaces with two memberships, the subnets and the virtual network as Networks, each once and not as a Generic_Resource", async () => {
    const service = await networkInventory({
      adapterType: "azure",
      mock: mockAzureApis(world({ resources })),
    });
    const inventory = await fullRead(service);

    expect(vmProviderIds(inventory)).toEqual([dbId, webId].sort());
    expect(virtualInterfaces(inventory)).toEqual(
      [
        {
          providerId: webNic,
          name: "web-1-nic",
          vm: webId,
          panelFace: "rear",
          fields: {
            mac: "00:0d:3a:00:00:01",
            ipAddresses: ["10.1.0.4", "52.0.0.1"],
            connectionState: "Connected",
            disconnectMethod: "block",
          },
          healthSignals: [{ name: "connectionState", value: "Connected" }],
          networks: [frontend, vnet].sort(),
        },
        {
          providerId: dbNic,
          name: "db-1-nic",
          vm: dbId,
          panelFace: "rear",
          fields: {
            mac: "00:0d:3a:00:00:02",
            ipAddresses: ["10.1.1.4"],
            connectionState: "Connected",
            disconnectMethod: "block",
          },
          healthSignals: [{ name: "connectionState", value: "Connected" }],
          networks: [backend, vnet].sort(),
        },
      ].sort(byProviderId),
    );
    expect(networks(inventory)).toEqual(
      [
        {
          providerId: vnet,
          name: "vnet-a",
          region: LOCATION,
          fields: { networkKind: "virtual network" },
        },
        {
          providerId: frontend,
          name: "frontend",
          region: LOCATION,
          fields: { networkKind: "subnet" },
        },
        {
          providerId: backend,
          name: "backend",
          region: LOCATION,
          fields: { networkKind: "subnet" },
        },
      ].sort(byProviderId),
    );
    expectOnlyDerived(inventory, [vnet, frontend, backend]);

    // ARM ids compare without case: each network item once; the NSG stays generic.
    const counts = occurrences(inventory, (id) => id.toLowerCase());
    for (const id of NETWORK_ITEM_IDS) {
      expect(counts.get(id.toLowerCase()), id).toBe(1);
    }
    expect(genericResources(inventory.entities)).toEqual([
      {
        providerId: recasedResourceGroup(nsg),
        providerType: "Microsoft.Network/networkSecurityGroups",
      },
    ]);
    expect(incompleteData(service.recordedProblems(CONNECTION))).toEqual([]);
  }, 30_000);

  it("reports the interfaces, subnets, and virtual network as Generic_Resources with the Network_Extension disabled", async () => {
    const service = await networkInventory(
      { adapterType: "azure", mock: mockAzureApis(world({ resources })) },
      "disabled",
    );
    const inventory = await fullRead(service);

    expect(vmProviderIds(inventory)).toEqual([dbId, webId].sort());
    expect(inventory.components).toEqual([]);
    expect(networks(inventory)).toEqual([]);
    expect(genericResources(inventory.entities)).toEqual(
      resources
        .filter(({ type }) => type !== AZURE_VM_RESOURCE_TYPE)
        .map(({ id, type }) => ({ providerId: id, providerType: type }))
        .sort(byProviderId),
    );
  }, 30_000);

  it("completes the retrieval with the VMs and records the refused network read once per kind", async () => {
    const service = await networkInventory({
      adapterType: "azure",
      mock: mockAzureApis(world({ refuse: refuseApis(["networkInterfaces.listAll"]) })),
    });
    const inventory = await fullRead(service);

    expect(vmProviderIds(inventory)).toEqual([dbId, webId].sort());
    expect(virtualInterfaces(inventory)).toEqual([]);
    expect(networks(inventory)).toEqual([]);

    const records = incompleteData(service.recordedProblems(CONNECTION));
    expect(records.map((record) => record.itemKind).sort()).toEqual(READER_KINDS);
    for (const record of records) {
      expect(record).toMatchObject({
        kind: "incomplete-data",
        connectionId: CONNECTION,
        problem: expect.any(String),
      });
      // Azure lists the subscription, so the refused request reads no one Region.
      expect(record).not.toHaveProperty("region");
    }
  }, 30_000);
});
