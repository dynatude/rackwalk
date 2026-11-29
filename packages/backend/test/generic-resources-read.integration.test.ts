// Integration test of the Generic_Resource reads of the AWS and Azure Production_Adapters
// (generic-resources tasks.md, task 7.7; Req 4.2, 4.3, 4.4, 4.6).
//
// Each provider's Production_Adapter, registered as `test/support/production-inventory.ts`
// describes, reads one Cloud_Connection through the Inventory_Service from the fake SDK. The
// provider's list of resources holds a resource that the adapter also reports as a VM (on Azure in
// another casing of its resource group), a resource of a type that the Cloud_Connection leaves
// out, a resource without a Region, and others. After one full read the overlapping and the
// excluded resources are dropped, the rest are Generic_Resources with the identifier, name,
// provider type, tags, Region, and Availability_Zone that the Requirement 4 table gives, and a
// resource without a Region stands in the Region `global`. On AWS, an enabled Region without a
// Resource Explorer index gives one `incomplete-data` record with the Cloud_Connection and the
// Region; on Azure, with Resource Graph answering, there is no such record.
import { COMPUTE_KINDS, type Entity, type RecordedProblem } from "@rackwalk/contract";
import { GENERIC_FIELDS, GENERIC_KINDS } from "@rackwalk/extension-generic";
import { describe, expect, it } from "vitest";
import { awsInstanceArn } from "../src/adapters/aws/client.js";
import type { InventoryService, TickResult } from "../src/inventory/inventory-service.js";
import {
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import { AWS_MOCK_ACCOUNT, mockAwsSdk } from "./support/mock-aws-client.js";
import {
  AZURE_MOCK_SUBSCRIPTION,
  AZURE_VM_RESOURCE_TYPE,
  azureVmId,
  mockAzureApis,
  recasedResourceGroup,
} from "./support/mock-azure-client.js";
import { PRODUCTION_CONNECTION, productionInventory } from "./support/production-inventory.js";

/** The one VM, as both providers report it. */
const MACHINE: ProviderInstance = {
  region: "eu-west-1",
  zone: { aws: "eu-west-1a", azure: "1" },
  hibernationEnabled: false,
  aws: {
    instanceId: "i-0000000000000a707",
    stateName: "running",
    stateReasonCode: undefined,
    status: { instanceCheck: "ok", systemCheck: "ok", events: [] },
  },
  azure: {
    resourceGroup: "rg-generic",
    name: "vm-generic",
    powerStateCode: "PowerState/running",
    hibernated: false,
    availability: { availabilityState: "Available" },
  },
};

/** What one Generic_Resource of the Inventory holds. */
interface ExpectedResource {
  readonly providerId: string;
  readonly name: string;
  readonly providerType: string;
  readonly tags: readonly string[];
  readonly region: string;
  readonly availabilityZone: string;
}

/** One full read; fails unless it refreshed. */
async function fullRead(
  service: InventoryService,
): Promise<Extract<TickResult, { outcome: "refreshed" }>> {
  const result = await service.tick(PRODUCTION_CONNECTION);
  if (result.outcome !== "refreshed") {
    throw new Error(`expected a refreshed full read, got ${JSON.stringify(result)}`);
  }
  return result;
}

function genericResources(entities: readonly Entity[]): ExpectedResource[] {
  return entities
    .filter(({ kind }) => kind === GENERIC_KINDS.resource)
    .map((entity) => ({
      providerId: entity.providerId,
      name: entity.name,
      providerType: entity.fields[GENERIC_FIELDS.providerType] as string,
      tags: entity.fields[GENERIC_FIELDS.tags] as string[],
      region: entity.region,
      availabilityZone: entity.availabilityZone ?? "(absent)",
    }))
    .sort((a, b) => (a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0));
}

function incompleteData(problems: readonly RecordedProblem[]) {
  return problems.filter((problem) => problem.kind === "incomplete-data");
}

// ---------------------------------------------------------------------------------------------
// AWS
// ---------------------------------------------------------------------------------------------

describe("the AWS Production_Adapter's Generic_Resource read (task 7.7)", () => {
  const instanceArn = awsInstanceArn(MACHINE.region, AWS_MOCK_ACCOUNT, MACHINE.aws.instanceId);
  const volumeArn = `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:volume/vol-0a7`;
  const snapshotArn = `arn:aws:ec2:us-east-1:${AWS_MOCK_ACCOUNT}:snapshot/snap-0a7`;
  const databaseArn = `arn:aws:rds:us-east-1:${AWS_MOCK_ACCOUNT}:db:orders`;
  const bucketArn = "arn:aws:s3:::rackwalk-logs";

  it("drops the VM's and the excluded resources, maps the rest, and records the unindexed Region", async () => {
    const mock = mockAwsSdk({
      instances: toAwsMockInstances([MACHINE]),
      // ap-south-1 is enabled and has no index of its own.
      regions: ["ap-south-1", "eu-west-1", "us-east-1"],
      indexes: [
        { region: "eu-west-1", type: "AGGREGATOR" },
        { region: "us-east-1", type: "LOCAL" },
      ],
      resources: [
        // The VM's instance, which the adapter reports as a VM.
        {
          region: "eu-west-1",
          resource: {
            Arn: instanceArn,
            Region: "eu-west-1",
            ResourceType: "ec2:instance",
            Properties: [{ Name: "tags", Data: [] }],
          },
        },
        {
          region: "eu-west-1",
          resource: {
            Arn: volumeArn,
            Region: "eu-west-1",
            ResourceType: "ec2:volume",
            Properties: [
              {
                Name: "tags",
                Data: [
                  { Key: "team", Value: "storage" },
                  { Key: "Name", Value: "data-disk" },
                ],
              },
            ],
          },
        },
        // Of the type that the Cloud_Connection leaves out.
        {
          region: "us-east-1",
          resource: { Arn: snapshotArn, Region: "us-east-1", ResourceType: "ec2:snapshot" },
        },
        {
          region: "us-east-1",
          resource: { Arn: databaseArn, Region: "us-east-1", ResourceType: "rds:db" },
        },
        // Without a Region.
        {
          region: "us-east-1",
          resource: {
            Arn: bucketArn,
            ResourceType: "s3:bucket",
            Properties: [{ Name: "tags", Data: [{ Key: "env", Value: "prod" }] }],
          },
        },
      ],
    });
    const service = await productionInventory({ adapterType: "aws", mock }, ["ec2:snapshot"]);

    const { refresh, availability } = await fullRead(service);
    expect(availability.unavailable).toBe(false);

    // The VM is a VM, and not also a Generic_Resource (Req 4.2).
    const vms = refresh.inventory.entities.filter(({ kind }) => kind === COMPUTE_KINDS.vm);
    expect(vms.map(({ providerId }) => providerId)).toEqual([instanceArn]);

    // The rest, with the fields of the table (Req 4.3), and the bucket in `global` (Req 4.4).
    expect(genericResources(refresh.inventory.entities)).toEqual([
      {
        providerId: volumeArn,
        name: "data-disk",
        providerType: "ec2:volume",
        tags: ["Name=data-disk", "team=storage"],
        region: "eu-west-1",
        availabilityZone: "none",
      },
      {
        providerId: databaseArn,
        name: "orders",
        providerType: "rds:db",
        tags: [],
        region: "us-east-1",
        availabilityZone: "none",
      },
      {
        providerId: bucketArn,
        name: "rackwalk-logs",
        providerType: "s3:bucket",
        tags: ["env=prod"],
        region: "global",
        availabilityZone: "none",
      },
    ]);
    expect(refresh.inventory.regions.map(({ name }) => name)).toContain("global");

    // One record for the Region without an index, with the Cloud_Connection and the Region (Req 4.6).
    const records = incompleteData(service.recordedProblems(PRODUCTION_CONNECTION));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "incomplete-data",
      connectionId: PRODUCTION_CONNECTION,
      itemKind: GENERIC_KINDS.resource,
      region: "ap-south-1",
      problem: expect.any(String),
    });
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------
// Azure
// ---------------------------------------------------------------------------------------------

describe("the Azure Production_Adapter's Generic_Resource read (task 7.7)", () => {
  const rg = `/subscriptions/${AZURE_MOCK_SUBSCRIPTION}/resourceGroups/rg-generic/providers`;
  const vmId = azureVmId(MACHINE.azure.resourceGroup, MACHINE.azure.name);
  const diskId = `${rg}/Microsoft.Compute/disks/data-disk`;
  const ipId = `${rg}/Microsoft.Network/publicIPAddresses/edge-ip`;
  const storageId = `${rg}/Microsoft.Storage/storageAccounts/rackwalklogs`;
  const dnsId = `${rg}/Microsoft.Network/dnszones/rackwalk.example`;
  const snapshotId = `${rg}/Microsoft.Compute/snapshots/nightly`;

  it("drops the VM's and the excluded resources, maps the rest, and records nothing", async () => {
    const mock = mockAzureApis({
      ...toAzureMockWorld([MACHINE]),
      resources: [
        // The VM, listed with its resource group in another casing.
        {
          id: recasedResourceGroup(vmId),
          name: MACHINE.azure.name,
          type: AZURE_VM_RESOURCE_TYPE,
          location: MACHINE.region,
          tags: {},
        },
        {
          id: diskId,
          name: "data-disk",
          type: "Microsoft.Compute/disks",
          location: "westeurope",
          tags: { team: "storage", env: "prod" },
        },
        {
          id: ipId,
          name: "edge-ip",
          type: "Microsoft.Network/publicIPAddresses",
          location: "westeurope",
        },
        {
          id: storageId,
          name: "rackwalklogs",
          type: "Microsoft.Storage/storageAccounts",
          location: "westeurope",
          tags: {},
        },
        // With the location `global`.
        {
          id: dnsId,
          name: "rackwalk.example",
          type: "Microsoft.Network/dnszones",
          location: "global",
          tags: {},
        },
        // Of the type that the Cloud_Connection leaves out.
        {
          id: snapshotId,
          name: "nightly",
          type: "Microsoft.Compute/snapshots",
          location: "westeurope",
          tags: {},
        },
      ],
      zoneRows: [
        // Resource Graph may give another casing.
        { id: diskId.toUpperCase(), zones: ["2"] },
        { id: ipId, zones: ["1", "2", "3"] },
        { id: snapshotId, zones: ["3"] },
      ],
    });
    const service = await productionInventory({ adapterType: "azure", mock }, [
      "Microsoft.Compute/snapshots",
    ]);

    const { refresh, availability } = await fullRead(service);
    expect(availability.unavailable).toBe(false);

    // The VM is a VM, and not also a Generic_Resource (Req 4.2).
    const vms = refresh.inventory.entities.filter(({ kind }) => kind === COMPUTE_KINDS.vm);
    expect(vms.map(({ name }) => name)).toEqual([MACHINE.azure.name]);

    // The rest, with the fields of the table (Req 4.3), and the DNS zone in `global` (Req 4.4).
    expect(genericResources(refresh.inventory.entities)).toEqual(
      [
        {
          providerId: diskId,
          name: "data-disk",
          providerType: "Microsoft.Compute/disks",
          tags: ["env=prod", "team=storage"],
          region: "westeurope",
          availabilityZone: "2",
        },
        {
          providerId: dnsId,
          name: "rackwalk.example",
          providerType: "Microsoft.Network/dnszones",
          tags: [],
          region: "global",
          availabilityZone: "global",
        },
        {
          // More than one zone: the Availability_Zone named after the Region.
          providerId: ipId,
          name: "edge-ip",
          providerType: "Microsoft.Network/publicIPAddresses",
          tags: [],
          region: "westeurope",
          availabilityZone: "westeurope",
        },
        {
          providerId: storageId,
          name: "rackwalklogs",
          providerType: "Microsoft.Storage/storageAccounts",
          tags: [],
          region: "westeurope",
          availabilityZone: "westeurope",
        },
      ].sort((a, b) => (a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0)),
    );
    expect(refresh.inventory.regions.map(({ name }) => name)).toContain("global");

    // Resource Graph answered, so no record (Req 4.7).
    expect(incompleteData(service.recordedProblems(PRODUCTION_CONNECTION))).toEqual([]);
  }, 30_000);
});
