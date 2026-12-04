import { describe, expect, it } from "vitest";
import { isQualifyingCloudIdentity, type QualifyingConnection } from "./qualifying.js";

const AWS: QualifyingConnection = {
  adapterType: "aws",
  connectionKind: "quick-connect",
  cloudSignIn: {
    options: { region: "eu-west-1", accountId: "123456789012", roleName: "Reader" },
    credentials: {},
  },
};

const AZURE: QualifyingConnection = {
  adapterType: "azure",
  connectionKind: "quick-connect",
  cloudSignIn: {
    options: { tenantId: "AAAA-tenant", subscriptionId: "SUB-1" },
    credentials: {},
  },
};

const READER = [{ actions: ["*/read"], notActions: [] }];

describe("isQualifyingCloudIdentity", () => {
  it("qualifies an AWS Cloud_Identity of the saved account and role only", () => {
    const own = { provider: "aws", accountId: "123456789012", roleName: "Reader" } as const;
    expect(isQualifyingCloudIdentity(AWS, own)).toBe(true);
    expect(isQualifyingCloudIdentity(AWS, { ...own, roleName: "Admin" })).toBe(false);
    expect(isQualifyingCloudIdentity(AWS, { ...own, accountId: "210987654321" })).toBe(false);
    expect(isQualifyingCloudIdentity({ ...AWS, connectionKind: "always-on" }, own)).toBe(false);
  });

  it("qualifies an Azure Cloud_Identity of the saved tenant that reads the whole subscription", () => {
    const own = {
      provider: "azure",
      tenantId: "aaaa-TENANT",
      permissions: { subscriptionId: "sub-1", permissions: READER },
    } as const;
    expect(isQualifyingCloudIdentity(AZURE, own)).toBe(true);
    expect(isQualifyingCloudIdentity(AZURE, { ...own, tenantId: "other" })).toBe(false);
    expect(isQualifyingCloudIdentity(AZURE, { provider: "azure", tenantId: own.tenantId })).toBe(
      false,
    );
    expect(
      isQualifyingCloudIdentity(AZURE, {
        ...own,
        permissions: { subscriptionId: "sub-2", permissions: READER },
      }),
    ).toBe(false);
    expect(
      isQualifyingCloudIdentity(AZURE, {
        ...own,
        permissions: {
          subscriptionId: "sub-1",
          permissions: [{ actions: ["*"], notActions: ["Microsoft.Storage/*/read"] }],
        },
      }),
    ).toBe(false);
  });

  it("never qualifies a Cloud_Identity of another provider", () => {
    expect(isQualifyingCloudIdentity(AWS, { provider: "azure", tenantId: "AAAA-tenant" })).toBe(
      false,
    );
    expect(
      isQualifyingCloudIdentity(AZURE, {
        provider: "aws",
        accountId: "123456789012",
        roleName: "Reader",
      }),
    ).toBe(false);
  });
});
