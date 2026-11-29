// Example-based tests of the fallback-kind classifier (task 4.3; Req 9.29, 9.31). Property 31 is
// task 4.6.
import type { ProviderId, RawFallbackResource } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_APPLIANCE_RESOURCE_TYPE,
  FIXTURE_RESOURCE_TYPES,
} from "../../test/support/fixture-extension.js";
import { classifyFallbackResources } from "./fallback-classifier.js";

const [DISK, DATABASE] = FIXTURE_RESOURCE_TYPES;

function resource(providerId: ProviderId, providerType: string, name = providerId) {
  return {
    providerId,
    providerType,
    name,
    region: "region-a",
    availabilityZone: "none",
    healthSignals: [],
    fields: { resourceType: providerType },
  } satisfies RawFallbackResource;
}

function idsOf(resources: readonly RawFallbackResource[]): ProviderId[] {
  return resources.map(({ providerId }) => providerId);
}

describe("classifyFallbackResources", () => {
  it("keeps every resource that is neither reported nor excluded, as the same objects", () => {
    const disk = resource("disk-1", DISK);
    const database = resource("db-1", DATABASE);
    const kept = classifyFallbackResources({
      resources: [disk, database],
      reportedProviderIds: [],
      excludedResourceTypes: [],
    });
    expect(kept).toEqual([database, disk]);
    expect(kept[0]).toBe(database);
    expect(kept[1]).toBe(disk);
  });

  it("leaves out the resources that the Cloud_Adapter reports as items of other kinds (9.29)", () => {
    // As the fixture generator lists each Fixture_Appliance among the fallback-kind resources.
    const kept = classifyFallbackResources({
      resources: [
        resource("disk-1", DISK),
        resource("appliance-1", FIXTURE_APPLIANCE_RESOURCE_TYPE),
        resource("appliance-2", FIXTURE_APPLIANCE_RESOURCE_TYPE),
        resource("vm-1", "fixture::instance"),
        resource("port-1", "fixture::port"),
        resource("cable-1", "fixture::cable"),
      ],
      reportedProviderIds: new Set(["appliance-1", "appliance-2", "vm-1", "port-1", "cable-1"]),
      excludedResourceTypes: [],
    });
    expect(idsOf(kept)).toEqual(["disk-1"]);
  });

  it("keeps a virtual machine that nothing else reports, as while the Compute_Extension is disabled", () => {
    const kept = classifyFallbackResources({
      resources: [resource("vm-1", "fixture::instance")],
      reportedProviderIds: [],
      excludedResourceTypes: [],
    });
    expect(idsOf(kept)).toEqual(["vm-1"]);
  });

  it("leaves out the resources of an excluded type, matching the type exactly (9.31)", () => {
    const kept = classifyFallbackResources({
      resources: [
        resource("disk-1", DISK),
        resource("disk-2", DISK),
        resource("disk-upper", DISK.toUpperCase()),
        resource("disk-space", `${DISK} `),
        resource("disk-prefix", `${DISK}-snapshot`),
        resource("db-1", DATABASE),
      ],
      reportedProviderIds: [],
      excludedResourceTypes: [DISK],
    });
    expect(idsOf(kept)).toEqual(["db-1", "disk-prefix", "disk-space", "disk-upper"]);
  });

  it("gives one entity for an identifier listed twice, the first listing", () => {
    const first = resource("disk-1", DISK, "first");
    const second = resource("disk-1", DISK, "second");
    const conflicting = resource("db-1", DATABASE, "database");
    const kept = classifyFallbackResources({
      resources: [first, conflicting, second, resource("db-1", DISK, "disk")],
      reportedProviderIds: [],
      excludedResourceTypes: [],
    });
    expect(kept).toEqual([conflicting, first]);
  });

  it("gives no entity for an identifier of which any listing is excluded or reported", () => {
    const kept = classifyFallbackResources({
      resources: [
        resource("a", DISK),
        resource("a", DATABASE),
        resource("b", DATABASE),
        resource("b", DISK),
        resource("b", DATABASE),
        resource("c", DATABASE),
        resource("c", DATABASE),
        resource("d", DATABASE),
      ],
      reportedProviderIds: ["c"],
      excludedResourceTypes: [DISK],
    });
    expect(idsOf(kept)).toEqual(["d"]);
  });

  it("orders the result by provider identifier in code unit order, whatever the input order", () => {
    const ids = ["item-2", "item-10", "Item-3", "item-1", "arn:aws:s3:::b", "arn:aws:s3:::a"];
    const expected = ["Item-3", "arn:aws:s3:::a", "arn:aws:s3:::b", "item-1", "item-10", "item-2"];
    for (const order of [ids, [...ids].reverse()]) {
      const kept = classifyFallbackResources({
        resources: order.map((id) => resource(id, DATABASE)),
        reportedProviderIds: [],
        excludedResourceTypes: [],
      });
      expect(idsOf(kept)).toEqual(expected);
    }
  });

  it("changes none of its inputs", () => {
    const resources = [resource("b", DISK), resource("a", DATABASE), resource("c", DISK)];
    const reported = new Set(["c"]);
    const excluded = [DATABASE];
    const before = structuredClone({ resources, reported: [...reported], excluded });
    classifyFallbackResources({
      resources,
      reportedProviderIds: reported,
      excludedResourceTypes: excluded,
    });
    expect({ resources, reported: [...reported], excluded }).toEqual(before);
  });

  describe("caseInsensitiveProviderIds (generic-resources design choice 10; Req 4.2)", () => {
    const vmId =
      "/subscriptions/s1/resourceGroups/RG-A/providers/Microsoft.Compute/virtualMachines/vm-1";
    const vmListed = vmId.replace("RG-A", "rg-a");
    const diskUpper = "/subscriptions/s1/resourceGroups/RG-A/providers/Microsoft.Compute/disks/d1";
    const diskLower = diskUpper.toLowerCase();

    it("drops a listing whose identifier differs from a reported VM's only in case", () => {
      const kept = classifyFallbackResources({
        resources: [
          resource(vmListed, "microsoft.compute/virtualmachines"),
          resource(diskUpper, DISK),
        ],
        reportedProviderIds: [vmId],
        excludedResourceTypes: [],
        caseInsensitiveProviderIds: true,
      });
      expect(idsOf(kept)).toEqual([diskUpper]);
    });

    it("gives one entity, with the first listing's identifier, for two listings that differ only in case", () => {
      const first = resource(diskLower, DISK, "first");
      const second = resource(diskUpper, DISK, "second");
      const kept = classifyFallbackResources({
        resources: [first, second],
        reportedProviderIds: [],
        excludedResourceTypes: [],
        caseInsensitiveProviderIds: true,
      });
      expect(kept).toEqual([first]);
      expect(kept[0]?.providerId).toBe(diskLower);
    });

    it("keeps both cases apart without the option, as before", () => {
      for (const caseInsensitiveProviderIds of [undefined, false]) {
        const kept = classifyFallbackResources({
          resources: [
            resource(vmListed, "microsoft.compute/virtualmachines"),
            resource(diskLower, DISK),
            resource(diskUpper, DISK),
          ],
          reportedProviderIds: [vmId],
          excludedResourceTypes: [],
          ...(caseInsensitiveProviderIds === undefined ? {} : { caseInsensitiveProviderIds }),
        });
        expect(idsOf(kept)).toEqual([diskUpper, vmListed, diskLower].sort());
      }
    });
  });
});
