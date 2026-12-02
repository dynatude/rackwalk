import { STORAGE_TYPES } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  NAMED_PROVIDER_TYPES,
  RESOURCE_CATEGORIES,
  RESOURCE_CATEGORY_LABELS,
  resourceCategoryOf,
} from "./resource-categories.js";

describe("resourceCategoryOf", () => {
  it("has ten Resource_Categories, each with a label", () => {
    expect(RESOURCE_CATEGORIES).toHaveLength(10);
    for (const category of RESOURCE_CATEGORIES) {
      expect(RESOURCE_CATEGORY_LABELS[category]).not.toBe("");
    }
  });

  it("puts the disk-shelf types in storage, without regard to letter case", () => {
    for (const type of [
      "s3:bucket",
      "EC2:Volume",
      "elasticfilesystem:file-system",
      "microsoft.storage/storageaccounts",
      "MICROSOFT.COMPUTE/DISKS",
    ]) {
      expect(resourceCategoryOf(type)).toBe("storage");
    }
  });

  it("holds every Storage_Type and the six snapshot and backup types in storage, 15 in all (Req 10.6)", () => {
    const storage = NAMED_PROVIDER_TYPES.filter(([, category]) => category === "storage").map(
      ([type]) => type,
    );
    expect(storage).toHaveLength(15);
    expect(storage).toEqual(
      expect.arrayContaining([
        ...STORAGE_TYPES,
        "ec2:snapshot",
        "backup:backup-vault",
        "glacier:vaults",
        "Microsoft.Compute/snapshots",
        "Microsoft.RecoveryServices/vaults",
        "Microsoft.DataProtection/backupVaults",
      ]),
    );
  });

  it("maps every type that the Simulated_Adapter reports", () => {
    expect(resourceCategoryOf("disk")).toBe("storage");
    expect(resourceCategoryOf("database")).toBe("database");
    expect(resourceCategoryOf("load balancer")).toBe("network");
    expect(resourceCategoryOf("storage bucket")).toBe("storage");
    expect(resourceCategoryOf("queue")).toBe("messaging-integration");
  });

  it("maps AWS and Azure types to their categories", () => {
    expect(resourceCategoryOf("rds:db")).toBe("database");
    expect(resourceCategoryOf("Microsoft.Network/networkSecurityGroups")).toBe("security-identity");
    expect(resourceCategoryOf("eks:cluster")).toBe("containers");
    expect(resourceCategoryOf("Microsoft.Synapse/workspaces")).toBe("analytics");
    expect(resourceCategoryOf("logs:log-group")).toBe("management");
    expect(resourceCategoryOf("lambda:function")).toBe("compute");
  });

  it("puts unnamed types, empty types, and a missing type in other", () => {
    expect(resourceCategoryOf("braket:quantum-task")).toBe("other");
    expect(resourceCategoryOf("")).toBe("other");
    expect(resourceCategoryOf(undefined)).toBe("other");
    expect(resourceCategoryOf("__proto__")).toBe("other");
    expect(resourceCategoryOf("constructor")).toBe("other");
  });

  it("names no type twice and names nothing in other", () => {
    const keys = NAMED_PROVIDER_TYPES.map(([type]) => type.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
    for (const [type, category] of NAMED_PROVIDER_TYPES) {
      expect(category).not.toBe("other");
      expect(resourceCategoryOf(type)).toBe(category);
    }
  });
});
