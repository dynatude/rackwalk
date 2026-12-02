import { describe, expect, it } from "vitest";
import { isStorageType, STORAGE_TYPES } from "./storage-types.js";

// generic-resources Requirement 10, criteria 1 and 3.
describe("STORAGE_TYPES", () => {
  it("holds the nine types of Requirement 10, criterion 1", () => {
    expect(STORAGE_TYPES).toEqual([
      "s3:bucket",
      "ec2:volume",
      "elasticfilesystem:file-system",
      "fsx:file-system",
      "Microsoft.Storage/storageAccounts",
      "Microsoft.Compute/disks",
      "Microsoft.NetApp/netAppAccounts",
      "disk",
      "storage bucket",
    ]);
  });
});

describe("isStorageType", () => {
  it.each(STORAGE_TYPES)("is true for %s in its own, upper, and lower case", (type) => {
    expect(isStorageType(type)).toBe(true);
    expect(isStorageType(type.toUpperCase())).toBe(true);
    expect(isStorageType(type.toLowerCase())).toBe(true);
  });

  it("ignores letter case in mixed-case types", () => {
    expect(isStorageType("EC2:Volume")).toBe(true);
  });

  it.each(["ec2:snapshot", "Microsoft.Compute/snapshots", "database", ""])(
    "is false for %j",
    (type) => {
      expect(isStorageType(type)).toBe(false);
    },
  );

  it("uses a given list instead of the default list", () => {
    const list = ["custom:Store"];
    expect(isStorageType("CUSTOM:store", list)).toBe(true);
    expect(isStorageType("ec2:volume", list)).toBe(false);
  });

  it("is false for every type with the empty list", () => {
    for (const type of [...STORAGE_TYPES, "database", ""]) {
      expect(isStorageType(type, [])).toBe(false);
    }
  });
});
