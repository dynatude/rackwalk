// Integration test of the Virtual_Switches that the AWS and Azure Production_Adapters derive
// (network-topology tasks.md, task 14.6; design choices 15 and 16; Req 5.15, 5.20, 5.21, 14.1 to
// 14.5, 14.9).
//
// Each provider's Production_Adapter reads one Cloud_Connection through the Inventory_Service over
// the mock SDK. The lists hold a VPC or virtual network with two subnets, one of them without
// interfaces, and on AWS a subnet shared from another account whose VPC is not listed. After one
// full read, the Data_Hall holds one Virtual_Switch per subnet and per VPC or virtual network, an
// uplink Network_Cable for each subnet whose VPC or virtual network is listed and none for the
// shared subnet, one Virtual_Link per interface, and no `incomplete-data` record; the mock SDKs see
// each network list once and no other request.
import {
  type ConnectionId,
  derivedProviderId,
  type Inventory,
  type ProviderId,
} from "@rackwalk/contract";
import { NETWORK_FIELDS, NETWORK_KINDS } from "@rackwalk/extension-network";
import { describe, expect, it } from "vitest";
import { AwsClient, awsInstanceArn } from "../src/adapters/aws/client.js";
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
import { InventoryService } from "../src/inventory/inventory-service.js";
import { withAccessAndAudit } from "./support/access-config.js";
import {
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import { AWS_MOCK_ACCOUNT, mockAwsSdk } from "./support/mock-aws-client.js";
import {
  AZURE_MOCK_SUBSCRIPTION,
  azureNetworkResourceId,
  azureSubnetId,
  azureVmId,
  mockAzureApis,
} from "./support/mock-azure-client.js";
import type { ProductionFake } from "./support/production-inventory.js";

const CONNECTION = "virtual-switches" as ConnectionId;

const ENV: Readonly<Record<string, string>> = {
  AWS_KEY_ID: "AKIA-virtual-switches-14-6",
  AWS_SECRET_KEY: "aws-secret-virtual-switches-14-6",
  AZURE_TENANT: "00000000-0000-4000-8000-000000001406",
  AZURE_CLIENT: "rackwalk-reader",
  AZURE_SECRET: "azure-secret-virtual-switches-14-6",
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

/** One full read of the fake's Cloud_Connection, with the default Extension modules. */
async function readOnce(fake: ProductionFake): Promise<{
  inventory: Inventory;
  service: InventoryService;
}> {
  const result = validateConfig(
    withAccessAndAudit({
      cloudConnections: [
        {
          id: CONNECTION,
          name: `${fake.adapterType} virtual switches`,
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
  const tick = await service.tick(CONNECTION);
  if (tick.outcome !== "refreshed") {
    throw new Error(`expected a refreshed full read, got ${JSON.stringify(tick)}`);
  }
  return { inventory: tick.refresh.inventory, service };
}

/** The derived items of the Inventory, by provider identifier in the form `norm` gives. */
function derivedView(inventory: Inventory, norm: (id: string) => string) {
  const providerIdOf = new Map<string, string>([
    ...inventory.entities.map((entity) => [entity.key, entity.providerId] as const),
    ...inventory.components.map((component) => [component.key, component.providerId] as const),
  ]);
  const sorted = (ids: readonly string[]) => ids.map(norm).sort();
  return {
    switches: inventory.entities
      .filter(({ kind }) => kind === NETWORK_KINDS.switch)
      .map((entity) => ({
        providerId: norm(entity.providerId),
        zone: entity.availabilityZone,
        represents: entity.fields[NETWORK_FIELDS.represents],
      }))
      .sort((a, b) => (a.providerId < b.providerId ? -1 : 1)),
    cables: sorted(
      inventory.links
        .filter(({ kind }) => kind === NETWORK_KINDS.networkCable)
        .map(({ providerId }) => providerId),
    ),
    virtualLinks: inventory.links
      .filter(({ kind }) => kind === NETWORK_KINDS.virtualLink)
      .map((link) => link.endpoints.map((key) => norm(providerIdOf.get(key) ?? key)))
      .sort(),
  };
}

/** The operations or APIs of every request that the fake received, sorted. */
function operationsOf(fake: ProductionFake): string[] {
  return (
    fake.adapterType === "aws"
      ? fake.mock.requests.map(({ service, operation }) => `${service}:${operation}`)
      : fake.mock.requests.map(({ api }) => api)
  ).sort();
}

function incompleteData(service: InventoryService) {
  return service.recordedProblems(CONNECTION).filter(({ kind }) => kind === "incomplete-data");
}

/** A running machine described for both providers; only the named provider's part is read. */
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

const sw = (id: string) => derivedProviderId("switch", id as ProviderId);
const uplink = (id: string) => derivedProviderId("uplink", id as ProviderId);
const accessPort = (id: string) => derivedProviderId("access-port", id as ProviderId);

describe("the AWS Production_Adapter's Virtual_Switches (task 14.6)", () => {
  const REGION = "eu-west-1";
  const SHARING_ACCOUNT = "210987654321";
  const WEB = machine(
    REGION,
    { aws: "eu-west-1a", azure: "1" },
    { instanceId: "i-0web" },
    { resourceGroup: "rg-unused", name: "unused" },
  );
  const arn = (type: string, id: string, account = AWS_MOCK_ACCOUNT): string =>
    `arn:aws:ec2:${REGION}:${account}:${type}/${id}`;
  const vpc = arn("vpc", "vpc-0main");
  const subnetA = arn("subnet", "subnet-0a");
  const subnetB = arn("subnet", "subnet-0b");
  const shared = arn("subnet", "subnet-0shared", SHARING_ACCOUNT);
  const eniA = arn("network-interface", "eni-0a");
  const eniShared = arn("network-interface", "eni-0shared");
  const webArn = awsInstanceArn(REGION, AWS_MOCK_ACCOUNT, WEB.aws.instanceId);

  const fake = ({ empty = false } = {}): ProductionFake => ({
    adapterType: "aws",
    mock: mockAwsSdk({
      instances: toAwsMockInstances([WEB]),
      networkInterfaces: [
        ["eni-0a", "subnet-0a", "vpc-0main", 0],
        ["eni-0shared", "subnet-0shared", "vpc-0other", 1],
      ].map(([id, subnet, vpcId, index]) => ({
        region: REGION,
        networkInterface: {
          NetworkInterfaceId: id as string,
          MacAddress: `0A:1B:2C:3D:4E:0${index}`,
          SubnetId: subnet as string,
          VpcId: vpcId as string,
          OwnerId: AWS_MOCK_ACCOUNT,
          Groups: [{ GroupId: "sg-0web" }],
          Attachment: {
            InstanceId: WEB.aws.instanceId,
            DeviceIndex: index as number,
            Status: "attached",
          },
          PrivateIpAddress: `10.0.1.1${index}`,
        },
      })),
      subnets: [
        ["subnet-0a", "vpc-0main", AWS_MOCK_ACCOUNT, subnetA, "eu-west-1a"],
        ["subnet-0b", "vpc-0main", AWS_MOCK_ACCOUNT, subnetB, "eu-west-1b"],
        // Shared from another account; its VPC is in no list of this account.
        ["subnet-0shared", "vpc-0other", SHARING_ACCOUNT, shared, "eu-west-1a"],
      ].map(([SubnetId, VpcId, OwnerId, SubnetArn, AvailabilityZone]) => ({
        region: REGION,
        subnet: { SubnetId, VpcId, OwnerId, SubnetArn, AvailabilityZone },
      })),
      vpcs: [{ region: REGION, vpc: { VpcId: "vpc-0main", OwnerId: AWS_MOCK_ACCOUNT } }],
      securityGroups: [
        { region: REGION, securityGroup: { GroupId: "sg-0web", VpcId: "vpc-0main" } },
      ],
      ...(empty ? { networkInterfaces: [], subnets: [], vpcs: [] } : {}),
    }),
  });

  it("derives one Virtual_Switch per subnet and VPC, uplinks for the listed VPC only, and one Virtual_Link per interface", async () => {
    const f = fake();
    const { inventory, service } = await readOnce(f);
    const id = (value: string) => value;

    expect(derivedView(inventory, id)).toEqual({
      switches: [
        { providerId: sw(subnetA), zone: "eu-west-1a", represents: "subnet" },
        { providerId: sw(subnetB), zone: "eu-west-1b", represents: "subnet" },
        { providerId: sw(shared), zone: "eu-west-1a", represents: "subnet" },
        { providerId: sw(vpc), zone: "none", represents: "virtual network" },
      ].sort((a, b) => (a.providerId < b.providerId ? -1 : 1)),
      cables: [uplink(subnetA), uplink(subnetB)].sort(),
      virtualLinks: [
        [eniA, accessPort(eniA)],
        [eniShared, accessPort(eniShared)],
      ].sort(),
    });
    expect(inventory.entities.some(({ providerId }) => providerId === webArn)).toBe(true);
    expect(incompleteData(service)).toEqual([]);

    // The derivation sends no request: the same requests as a read of the same lists emptied.
    const empty = fake({ empty: true });
    await readOnce(empty);
    expect(operationsOf(f)).toEqual(operationsOf(empty));
    expect(operationsOf(f).filter((o) => o === "ec2:DescribeNetworkInterfaces")).toHaveLength(1);
  }, 30_000);
});

describe("the Azure Production_Adapter's Virtual_Switches (task 14.6)", () => {
  const LOCATION = "westeurope";
  const WEB = machine(
    LOCATION,
    { aws: "unused", azure: "1" },
    { instanceId: "i-0unused" },
    { resourceGroup: "rg-App", name: "web-1" },
  );
  const webId = azureVmId("rg-App", "web-1");
  const vnet = azureNetworkResourceId("rg-Net", "virtualNetworks", "vnet-a");
  const frontend = azureSubnetId("rg-Net", "vnet-a", "frontend");
  const backend = azureSubnetId("rg-Net", "vnet-a", "backend");
  const webNic = azureNetworkResourceId("rg-App", "networkInterfaces", "web-1-nic");

  const fake = ({ empty = false } = {}): ProductionFake => ({
    adapterType: "azure",
    mock: mockAzureApis({
      ...toAzureMockWorld([WEB]),
      networkInterfaces: [
        {
          id: webNic,
          name: "web-1-nic",
          location: LOCATION,
          macAddress: "00-0D-3A-00-00-01",
          virtualMachine: { id: webId },
          ipConfigurations: [
            { primary: true, privateIPAddress: "10.1.0.4", subnet: { id: frontend } },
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
      ...(empty ? { networkInterfaces: [], virtualNetworks: [] } : {}),
    }),
  });

  it("derives one Virtual_Switch per subnet and virtual network, all in no single zone, with an uplink per subnet", async () => {
    const f = fake();
    const { inventory, service } = await readOnce(f);
    const lower = (value: string) => value.toLowerCase();

    expect(derivedView(inventory, lower)).toEqual({
      switches: [
        { providerId: lower(sw(vnet)), zone: "none", represents: "virtual network" },
        { providerId: lower(sw(frontend)), zone: "none", represents: "subnet" },
        { providerId: lower(sw(backend)), zone: "none", represents: "subnet" },
      ].sort((a, b) => (a.providerId < b.providerId ? -1 : 1)),
      cables: [uplink(frontend), uplink(backend)].map(lower).sort(),
      virtualLinks: [[lower(webNic), lower(accessPort(webNic))]],
    });
    expect(incompleteData(service)).toEqual([]);

    const empty = fake({ empty: true });
    await readOnce(empty);
    expect(operationsOf(f)).toEqual(operationsOf(empty));
    expect(operationsOf(f).filter((o) => o === "virtualNetworks.listAll")).toHaveLength(1);
  }, 30_000);
});
