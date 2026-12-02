import { describe, expect, it } from "vitest";
import { allowedConsoleLink } from "./console-link.js";
import { CONSOLE_LINK_KEY_PARAMETER, HALL_DATA_ROUTES } from "./wire.js";

describe("allowedConsoleLink (hall-polish Req 19.6)", () => {
  it("accepts the AWS console host, its Region host, and the Azure portal", () => {
    expect(
      allowedConsoleLink(
        "https://console.aws.amazon.com/ec2/home?region=eu-west-1#InstanceDetails:instanceId=i-0abc",
        "aws",
        "eu-west-1",
      ),
    ).toBe(true);
    expect(
      allowedConsoleLink("https://eu-west-1.console.aws.amazon.com/ec2/home", "aws", "eu-west-1"),
    ).toBe(true);
    expect(
      allowedConsoleLink(
        "https://portal.azure.com/#@/resource/subscriptions/s/resourceGroups/g/providers/Microsoft.Compute/virtualMachines/vm1/overview",
        "azure",
        "westeurope",
      ),
    ).toBe(true);
  });

  it.each([
    ["another scheme", "http://console.aws.amazon.com/ec2/home"],
    ["a user name", "https://user@console.aws.amazon.com/ec2/home"],
    ["a user name and password", "https://u:p@console.aws.amazon.com/"],
    ["a port", "https://console.aws.amazon.com:8443/"],
    ["the default port written out", "https://console.aws.amazon.com:443/"],
    ["a look-alike suffix", "https://console.aws.amazon.com.evil.example/"],
    ["a look-alike prefix", "https://evilconsole.aws.amazon.com/"],
    ["another Region's host", "https://us-east-1.console.aws.amazon.com/"],
    ["a backslash after the host", "https://console.aws.amazon.com\\@evil.example/"],
    ["upper-case host", "https://CONSOLE.aws.amazon.com/"],
    ["leading whitespace", " https://console.aws.amazon.com/"],
    ["the Azure host on AWS", "https://portal.azure.com/"],
    ["not a URL", "console.aws.amazon.com"],
  ])("refuses %s on AWS", (_name, address) => {
    expect(allowedConsoleLink(address, "aws", "eu-west-1")).toBe(false);
  });

  it("refuses the AWS host on Azure and any address on the Simulated_Adapter", () => {
    expect(allowedConsoleLink("https://console.aws.amazon.com/", "azure", "westeurope")).toBe(
      false,
    );
    expect(
      allowedConsoleLink("https://portal.azure.com.evil.example/", "azure", "westeurope"),
    ).toBe(false);
    expect(allowedConsoleLink("https://portal.azure.com/", "simulated", "sim-region-1")).toBe(
      false,
    );
  });

  it("allows only the plain AWS host where the Region is not a DNS label", () => {
    expect(allowedConsoleLink("https://evil.example/", "aws", "evil.example/x")).toBe(false);
    expect(allowedConsoleLink("https://console.aws.amazon.com/", "aws", "Bad Region")).toBe(true);
  });
});

describe("Console_Link route", () => {
  it("is /api/console-link with the key parameter", () => {
    expect(HALL_DATA_ROUTES.consoleLink).toBe("/api/console-link");
    expect(CONSOLE_LINK_KEY_PARAMETER).toBe("key");
  });
});
