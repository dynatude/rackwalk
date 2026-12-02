import { allowedConsoleLink } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { NETWORK_KINDS } from "../declaration.js";
import { awsVirtualInterfaceConsoleLink } from "./aws.js";
import { azureVirtualInterfaceConsoleLink } from "./azure.js";

const NIC_ID =
  "/subscriptions/0000-1111/resourceGroups/rg-web/providers/Microsoft.Network/networkInterfaces/web-1-nic";

// hall-polish Req 19.9 (design choice 20). The full builder tests are task 27.5.
describe("the Console_Links of Virtual_Interfaces", () => {
  it("builds the EC2 console's network-interface view on the Region host for AWS", () => {
    const address = awsVirtualInterfaceConsoleLink({
      kind: NETWORK_KINDS.virtualInterface,
      providerId: "arn:aws:ec2:eu-west-1:123456789012:network-interface/eni-0abc123",
      entityProviderId: "arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc123",
      region: "eu-west-1",
    });
    expect(address).toBe(
      "https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#NetworkInterface:networkInterfaceId=eni-0abc123",
    );
    expect(allowedConsoleLink(address ?? "", "aws", "eu-west-1")).toBe(true);
  });

  it("builds the portal's overview of the network interface resource for Azure", () => {
    const address = azureVirtualInterfaceConsoleLink({
      kind: NETWORK_KINDS.virtualInterface,
      providerId: NIC_ID,
      region: "westeurope",
    });
    expect(address).toBe(`https://portal.azure.com/#@/resource${NIC_ID}/overview`);
    expect(allowedConsoleLink(address ?? "", "azure", "westeurope")).toBe(true);
  });

  it("builds none for another kind or an identifier of another form", () => {
    expect(
      awsVirtualInterfaceConsoleLink({
        kind: NETWORK_KINDS.network,
        providerId: "arn:aws:ec2:eu-west-1:1:network-interface/eni-1",
        region: "eu-west-1",
      }),
    ).toBeUndefined();
    expect(
      awsVirtualInterfaceConsoleLink({
        kind: NETWORK_KINDS.virtualInterface,
        providerId: "arn:aws-us-gov:ec2:us-gov-west-1:1:network-interface/eni-1",
        region: "us-gov-west-1",
      }),
    ).toBeUndefined();
    expect(
      azureVirtualInterfaceConsoleLink({
        kind: NETWORK_KINDS.virtualInterface,
        providerId:
          "/subscriptions/0000/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm",
        region: "westeurope",
      }),
    ).toBeUndefined();
  });
});
