// Unit tests of `permitsAllReads` (keyless-connections tasks.md, task 11.4; design choice 6;
// criterion 2.10; regression test 3 of decisions.md): the built-in roles Reader, Owner, and
// Contributor qualify, and a custom role whose `notActions` exclude a read does not.
import { describe, expect, it } from "vitest";
import type { AzurePermission } from "./compute-provider.js";
import { permitsAllReads } from "./read-permissions.js";

/** The permissions of the built-in roles, as `Microsoft.Authorization/permissions` lists them. */
const READER: AzurePermission = { actions: ["*/read"], notActions: [] };
const OWNER: AzurePermission = { actions: ["*"], notActions: [] };
const CONTRIBUTOR: AzurePermission = {
  actions: ["*"],
  notActions: [
    "Microsoft.Authorization/*/Delete",
    "Microsoft.Authorization/*/Write",
    "Microsoft.Authorization/elevateAccess/Action",
    "Microsoft.Blueprint/blueprintAssignments/write",
    "Microsoft.Blueprint/blueprintAssignments/delete",
    "Microsoft.Compute/galleries/share/action",
    "Microsoft.Purview/consents/write",
    "Microsoft.Purview/consents/delete",
  ],
};

describe("permitsAllReads", () => {
  it("holds for Reader, Owner, and Contributor", () => {
    expect(permitsAllReads([READER])).toBe(true);
    expect(permitsAllReads([OWNER])).toBe(true);
    expect(permitsAllReads([CONTRIBUTOR])).toBe(true);
  });

  it("compares actions without regard to letter case", () => {
    expect(permitsAllReads([{ actions: ["*/READ"] }])).toBe(true);
  });

  it("does not hold for a custom role whose notActions exclude a read", () => {
    const custom: AzurePermission = {
      actions: ["*/read"],
      notActions: ["Microsoft.KeyVault/vaults/read"],
    };
    expect(permitsAllReads([custom])).toBe(false);
    expect(permitsAllReads([{ actions: ["*"], notActions: ["Microsoft.Storage/*"] }])).toBe(false);
    expect(permitsAllReads([{ actions: ["*"], notActions: ["*/Read"] }])).toBe(false);
  });

  it("does not hold for a role that grants only some reads, or for no permissions", () => {
    expect(permitsAllReads([{ actions: ["Microsoft.Compute/*/read"] }])).toBe(false);
    expect(permitsAllReads([])).toBe(false);
  });

  it("holds where another entry grants every read", () => {
    const custom: AzurePermission = { actions: ["*/read"], notActions: ["Microsoft.Sql/*/read"] };
    expect(permitsAllReads([custom, READER])).toBe(true);
  });
});
