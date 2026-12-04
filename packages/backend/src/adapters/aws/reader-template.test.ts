import { describe, expect, it } from "vitest";
import {
  AWS_READ_ACTIONS,
  quickCreateLink,
  readPolicyText,
  trustPolicyText,
} from "./reader-template.js";

const ROLE = "arn:aws:iam::123456789012:role/rackwalk-backend";
const TEMPLATE = "https://rackwalk-templates.s3.eu-west-1.amazonaws.com/aws/rackwalk-reader.json";

describe("quickCreateLink", () => {
  it("opens the review page in the template's Region with every value URL-encoded", () => {
    expect(quickCreateLink(TEMPLATE, "a+b=c/d", ROLE)).toBe(
      "https://eu-west-1.console.aws.amazon.com/cloudformation/home?region=eu-west-1" +
        "#/stacks/create/review" +
        "?templateURL=https%3A%2F%2Frackwalk-templates.s3.eu-west-1.amazonaws.com%2Faws%2Frackwalk-reader.json" +
        "&stackName=Rackwalk" +
        "&param_ExternalId=a%2Bb%3Dc%2Fd" +
        "&param_RackwalkPrincipal=arn%3Aaws%3Aiam%3A%3A123456789012%3Arole%2Frackwalk-backend",
    );
  });

  it("takes the Region of the path-style S3 URL", () => {
    const link = quickCreateLink("https://s3.us-east-2.amazonaws.com/bucket/t.json", "id", ROLE);
    expect(link.startsWith("https://us-east-2.console.aws.amazon.com/")).toBe(true);
    expect(link).toContain("?region=us-east-2#");
  });

  it("refuses a URL that names no Region", () => {
    expect(() => quickCreateLink("https://example.com/t.json", "id", ROLE)).toThrow();
  });
});

describe("policy texts", () => {
  it("the read policy allows exactly AWS_READ_ACTIONS on every resource", () => {
    expect(JSON.parse(readPolicyText())).toEqual({
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: [...AWS_READ_ACTIONS], Resource: "*" }],
    });
  });

  it("the trust policy allows sts:AssumeRole only to the principal with the ExternalId", () => {
    expect(JSON.parse(trustPolicyText(ROLE, "ext-1"))).toEqual({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: ROLE },
          Action: "sts:AssumeRole",
          Condition: { StringEquals: { "sts:ExternalId": "ext-1" } },
        },
      ],
    });
  });

  it("the read actions authorize ListResources through resource-explorer-2:Search", () => {
    expect(AWS_READ_ACTIONS).toContain("resource-explorer-2:Search");
    expect(AWS_READ_ACTIONS).not.toContain("resource-explorer-2:ListResources");
    expect(AWS_READ_ACTIONS).not.toContain("sts:AssumeRole");
  });
});
