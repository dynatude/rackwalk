import { allowedConsoleLink } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { GENERIC_KINDS } from "../declaration.js";
import { AWS_GENERIC_SUPPORT } from "./aws.js";
import { azureGenericConsoleLink } from "./azure.js";

const DISK_ID =
  "/subscriptions/0000-1111/resourceGroups/rg-data/providers/Microsoft.Compute/disks/data disk#1";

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
