// Integration test of the Azure Generic_Resource zones when Azure Resource Graph refuses the zone
// query (generic-resources tasks.md, task 7.7; Req 4.7).
//
// The Inventory_Service reads one Azure Cloud_Connection through the Azure Production_Adapter,
// registered as `test/support/production-inventory.ts` describes, from the fake ARM APIs, whose
// Resource Graph first refuses the query. The first full read keeps every listed resource, the
// zonal ones included, in the Availability_Zone named after its Region, records one
// `incomplete-data` problem of the Generic_Resource kind without a Region, and leaves the
// Cloud_Connection available. With Resource Graph answering, the second full read moves the zonal
// resources to their zones and no longer carries that problem.
//
// Task 17.5 adds the zonal disks as Storage_Resources (Req 4.12): they stand in the Region-named
// zone while Resource Graph refuses, the record names both kinds, and they move to their zones.
import type { Entity } from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import { expect, it } from "vitest";
import type { InventoryService, TickResult } from "../src/inventory/inventory-service.js";
import { AZURE_MOCK_SUBSCRIPTION, mockAzureApis, refuseApis } from "./support/mock-azure-client.js";
import { PRODUCTION_CONNECTION, productionInventory } from "./support/production-inventory.js";

const RG = `/subscriptions/${AZURE_MOCK_SUBSCRIPTION}/resourceGroups/rg-zones/providers`;
const DISK = `${RG}/Microsoft.Compute/disks/zonal-disk`;
const IP = `${RG}/Microsoft.Network/publicIPAddresses/zonal-ip`;
const VAULT = `${RG}/Microsoft.KeyVault/vaults/regional-vault`;

async function fullRead(
  service: InventoryService,
): Promise<Extract<TickResult, { outcome: "refreshed" }>> {
  const result = await service.tick(PRODUCTION_CONNECTION);
  if (result.outcome !== "refreshed") {
    throw new Error(`expected a refreshed full read, got ${JSON.stringify(result)}`);
  }
  return result;
}

/**
 * The Availability_Zone of each Generic_Resource and Storage_Resource (task 13.3), by provider
 * identifier.
 */
function zones(entities: readonly Entity[]): Record<string, string | undefined> {
  return Object.fromEntries(
    entities
      .filter(
        ({ kind }) => kind === GENERIC_KINDS.resource || kind === GENERIC_KINDS.storageResource,
      )
      .map((entity) => [entity.providerId, entity.availabilityZone]),
  );
}

function incompleteData(service: InventoryService) {
  return service
    .recordedProblems(PRODUCTION_CONNECTION)
    .filter((problem) => problem.kind === "incomplete-data");
}

it("keeps every resource in its Region's zone while Resource Graph refuses, then reads the zones (task 7.7)", async () => {
  const mock = mockAzureApis({
    vms: [],
    resources: [
      { id: DISK, name: "zonal-disk", type: "Microsoft.Compute/disks", location: "westeurope" },
      {
        id: IP,
        name: "zonal-ip",
        type: "Microsoft.Network/publicIPAddresses",
        location: "northeurope",
      },
      {
        id: VAULT,
        name: "regional-vault",
        type: "Microsoft.KeyVault/vaults",
        location: "westeurope",
      },
    ],
    zoneRows: [
      { id: DISK, zones: ["2"] },
      { id: IP, zones: ["3"] },
    ],
    refuse: refuseApis(["resourceGraph.resources"]),
  });
  const service = await productionInventory({ adapterType: "azure", mock });

  // Resource Graph refuses: every listed resource, in the zone named after its Region (Req 4.7).
  const first = await fullRead(service);
  expect(zones(first.refresh.inventory.entities)).toEqual({
    [DISK]: "westeurope",
    [IP]: "northeurope",
    [VAULT]: "westeurope",
  });
  const records = incompleteData(service);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    kind: "incomplete-data",
    connectionId: PRODUCTION_CONNECTION,
    itemKind: GENERIC_KINDS.resource,
    problem: expect.any(String),
  });
  expect(records[0]).not.toHaveProperty("region");
  // Not Unavailable.
  expect(first.availability.unavailable).toBe(false);
  expect(service.connection(PRODUCTION_CONNECTION)?.availability.unavailable).toBe(false);
  expect(mock.requestsOf("resourceGraph.resources").length).toBeGreaterThan(0);

  // Resource Graph answers: the zonal resources move to their zones, and the record is gone.
  delete mock.world.refuse;
  const second = await fullRead(service);
  expect(zones(second.refresh.inventory.entities)).toEqual({
    [DISK]: "2",
    [IP]: "3",
    [VAULT]: "westeurope",
  });
  expect(incompleteData(service)).toEqual([]);
  expect(second.availability.unavailable).toBe(false);
}, 30_000);

it("keeps zonal disks as Storage_Resources in their Region's zone while Resource Graph refuses, and names both kinds (task 17.5)", async () => {
  const OTHER_DISK = `${RG}/Microsoft.Compute/disks/other-disk`;
  const mock = mockAzureApis({
    vms: [],
    resources: [
      { id: DISK, name: "zonal-disk", type: "Microsoft.Compute/disks", location: "westeurope" },
      {
        id: OTHER_DISK,
        name: "other-disk",
        type: "Microsoft.Compute/disks",
        location: "northeurope",
      },
      {
        id: VAULT,
        name: "regional-vault",
        type: "Microsoft.KeyVault/vaults",
        location: "westeurope",
      },
    ],
    zoneRows: [
      { id: DISK, zones: ["2"] },
      { id: OTHER_DISK, zones: ["1"] },
    ],
    refuse: refuseApis(["resourceGraph.resources"]),
  });
  const service = await productionInventory({ adapterType: "azure", mock });
  const kinds = (entities: readonly Entity[]) =>
    Object.fromEntries(
      entities
        .filter(
          ({ kind }) => kind === GENERIC_KINDS.resource || kind === GENERIC_KINDS.storageResource,
        )
        .map((entity) => [entity.providerId, entity.kind]),
    );

  // Resource Graph refuses: the disks are Storage_Resources in the Region-named zone (Req 4.12).
  const first = await fullRead(service);
  expect(kinds(first.refresh.inventory.entities)).toEqual({
    [DISK]: GENERIC_KINDS.storageResource,
    [OTHER_DISK]: GENERIC_KINDS.storageResource,
    [VAULT]: GENERIC_KINDS.resource,
  });
  expect(zones(first.refresh.inventory.entities)).toEqual({
    [DISK]: "westeurope",
    [OTHER_DISK]: "northeurope",
    [VAULT]: "westeurope",
  });
  const records = incompleteData(service);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    itemKind: GENERIC_KINDS.resource,
    problem: expect.stringMatching(
      /Availability_Zones of the Generic_Resources and the Storage_Resources/,
    ),
  });
  expect(first.availability.unavailable).toBe(false);

  // Resource Graph answers: the disks move to their zones and stay Storage_Resources.
  delete mock.world.refuse;
  const second = await fullRead(service);
  expect(kinds(second.refresh.inventory.entities)).toEqual(kinds(first.refresh.inventory.entities));
  expect(zones(second.refresh.inventory.entities)).toEqual({
    [DISK]: "2",
    [OTHER_DISK]: "1",
    [VAULT]: "westeurope",
  });
  expect(incompleteData(service)).toEqual([]);
}, 30_000);
