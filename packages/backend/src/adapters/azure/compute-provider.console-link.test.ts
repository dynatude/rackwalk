import { allowedConsoleLink, COMPUTE_KINDS } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { azureVmConsoleLink } from "./compute-provider.js";

const VM_ID =
  "/subscriptions/0000-1111/resourceGroups/rg-web/providers/Microsoft.Compute/virtualMachines/web-1";

// hall-polish Req 19.7 (design choice 20). The full builder tests are task 27.5.
describe("azureVmConsoleLink", () => {
  it("builds the portal's overview of the virtual machine resource, within the allowlist", () => {
    const address = azureVmConsoleLink({
      kind: COMPUTE_KINDS.vm,
      providerId: VM_ID,
      region: "westeurope",
    });
    expect(address).toBe(`https://portal.azure.com/#@/resource${VM_ID}/overview`);
    expect(allowedConsoleLink(address ?? "", "azure", "westeurope")).toBe(true);
  });

  it("builds none for a Host or for an identifier that is no virtual machine resource", () => {
    expect(
      azureVmConsoleLink({ kind: COMPUTE_KINDS.host, providerId: VM_ID, region: "westeurope" }),
    ).toBeUndefined();
    expect(
      azureVmConsoleLink({ kind: COMPUTE_KINDS.vm, providerId: "web-1", region: "westeurope" }),
    ).toBeUndefined();
  });
});
