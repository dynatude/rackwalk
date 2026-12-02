import { allowedConsoleLink, COMPUTE_KINDS } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { awsVmConsoleLink } from "./compute-provider.js";

// hall-polish Req 19.7 (design choice 20). The full builder tests are task 27.5.
describe("awsVmConsoleLink", () => {
  it("builds the EC2 console's instance view from the instance ARN, within the allowlist", () => {
    const address = awsVmConsoleLink({
      kind: COMPUTE_KINDS.vm,
      providerId: "arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc123",
      region: "eu-west-1",
    });
    expect(address).toBe(
      "https://console.aws.amazon.com/ec2/home?region=eu-west-1#InstanceDetails:instanceId=i-0abc123",
    );
    expect(allowedConsoleLink(address ?? "", "aws", "eu-west-1")).toBe(true);
  });

  it("builds none for a Host, an identifier that is no instance ARN, or another partition", () => {
    const vm = { kind: COMPUTE_KINDS.vm, region: "eu-west-1" };
    expect(
      awsVmConsoleLink({
        ...vm,
        kind: COMPUTE_KINDS.host,
        providerId: "arn:aws:ec2:eu-west-1:1:instance/i-1",
      }),
    ).toBeUndefined();
    expect(awsVmConsoleLink({ ...vm, providerId: "i-0abc123" })).toBeUndefined();
    expect(
      awsVmConsoleLink({
        ...vm,
        region: "cn-north-1",
        providerId: "arn:aws-cn:ec2:cn-north-1:1:instance/i-1",
      }),
    ).toBeUndefined();
  });
});
