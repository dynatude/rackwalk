import {
  type AzureResourceList,
  allowedConsoleLink,
  type ComputeItems,
  type LeftOutCheck,
  type ProviderId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { GENERIC_KINDS } from "../declaration.js";
import { AWS_GENERIC_SUPPORT } from "./aws.js";
import {
  AZURE_GENERIC_SUPPORT,
  AZURE_ZONES_UNAVAILABLE_PROBLEM,
  azureGenericConsoleLink,
} from "./azure.js";

const NO_COMPUTE: ComputeItems = { regions: [], availabilityZones: [], entities: [] };
const DISK_ID =
  "/subscriptions/0000-1111/resourceGroups/rg-data/providers/Microsoft.Compute/disks/data disk#1";
const DB_ID =
  "/subscriptions/0000-1111/resourceGroups/rg-data/providers/Microsoft.Sql/servers/s1/databases/orders";

function readAzure(list: AzureResourceList, isLeftOut?: LeftOutCheck) {
  const reader = AZURE_GENERIC_SUPPORT.readers[0];
  if (reader === undefined) throw new Error("no reader");
  return reader.read({
    client: { listResources: () => Promise.resolve(list) },
    compute: NO_COMPUTE,
    ...(isLeftOut !== undefined ? { isLeftOut } : {}),
  });
}

// Requirement 4, criteria 11 and 12; Requirement 10, criteria 2 and 4 (design choices 18 and 22).
describe("AZURE_GENERIC_SUPPORT reader", () => {
  const disk = {
    id: DISK_ID as ProviderId,
    providerType: "Microsoft.Compute/disks",
    region: "westeurope",
    tags: {},
  };
  const db = {
    id: DB_ID as ProviderId,
    providerType: "Microsoft.Sql/servers/databases",
    region: "westeurope",
    tags: {},
  };

  it("reports both kinds", () => {
    expect(AZURE_GENERIC_SUPPORT.readers.map((r) => r.kinds)).toEqual([
      [GENERIC_KINDS.resource, GENERIC_KINDS.storageResource],
    ]);
  });

  it("names both kinds in the zones text and reports it once", async () => {
    expect(AZURE_ZONES_UNAVAILABLE_PROBLEM).toContain("Generic_Resource");
    expect(AZURE_ZONES_UNAVAILABLE_PROBLEM).toContain("Storage_Resource");
    const items = await readAzure({ resources: [], zonesUnavailable: true });
    expect(items.incompleteReads).toEqual([
      { kind: "Generic_Resource", problem: AZURE_ZONES_UNAVAILABLE_PROBLEM },
    ]);
  });

  it("splits a disk into a Storage_Resource and reports none of a left-out type", async () => {
    const split = await readAzure({ resources: [disk, db], zonesUnavailable: false });
    expect(split.entities?.map((e) => [e.providerId, e.kind])).toEqual([
      [DISK_ID, "Storage_Resource"],
    ]);
    expect(split.fallbackResources?.map((r) => r.providerId)).toEqual([DB_ID]);

    const leftOut = await readAzure(
      { resources: [disk, db], zonesUnavailable: false },
      (type) => type === "Microsoft.Compute/disks",
    );
    expect(leftOut.entities).toEqual([]);
    expect(leftOut.fallbackResources?.map((r) => r.providerId)).toEqual([DB_ID]);
  });
});

// hall-polish Req 19.8 (design choice 20; decisions item 32). The full builder tests are task 27.5.
describe("azureGenericConsoleLink", () => {
  it("builds the portal's overview of the resource, encoding each segment, within the allowlist", () => {
    const address = azureGenericConsoleLink({
      kind: GENERIC_KINDS.resource,
      providerId: DISK_ID,
      region: "westeurope",
    });
    expect(address).toBe(
      "https://portal.azure.com/#@/resource/subscriptions/0000-1111/resourceGroups/rg-data/providers/Microsoft.Compute/disks/data%20disk%231/overview",
    );
    expect(allowedConsoleLink(address ?? "", "azure", "westeurope")).toBe(true);
  });

  // Requirement 4, criterion 13 (design choice 22).
  it("builds the same address for a Storage_Resource and none for any other kind", () => {
    const target = { providerId: DISK_ID, region: "westeurope" };
    const generic = azureGenericConsoleLink({ ...target, kind: GENERIC_KINDS.resource });
    expect(azureGenericConsoleLink({ ...target, kind: GENERIC_KINDS.storageResource })).toBe(
      generic,
    );
    expect(
      azureGenericConsoleLink({ ...target, kind: GENERIC_KINDS.storageEquipment }),
    ).toBeUndefined();
  });

  it("builds none for an identifier that is no ARM path", () => {
    const resource = { kind: GENERIC_KINDS.resource, region: "westeurope" };
    expect(azureGenericConsoleLink({ ...resource, providerId: "disk-1" })).toBeUndefined();
    expect(
      azureGenericConsoleLink({ ...resource, providerId: "/subscriptions//x" }),
    ).toBeUndefined();
  });

  it("is absent from the AWS Generic Provider_Support", () => {
    expect(AWS_GENERIC_SUPPORT.consoleLink).toBeUndefined();
  });
});
