// Property 12: Reader_Template and quick-create link (keyless-connections design.md; regression
// test 4 of decisions.md).
//
// **Validates: Requirements 2.14, 2.16**
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AWS_READ_ACTIONS, quickCreateLink, READER_STACK_NAME } from "./reader-template.js";

const TEMPLATE_FILE = new URL(
  "../../../templates/aws/rackwalk-reader.template.json",
  import.meta.url,
);
const README_FILE = new URL("../../../../../README.md", import.meta.url);

const REGIONS = ["us-east-1", "us-east-2", "eu-west-1", "ap-southeast-2", "us-gov-west-1"];
const LOWER_DIGIT = "abcdefghijklmnopqrstuvwxyz0123456789".split("");
const EXTERNAL_ID_CHARS = [
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".split(""),
  ..."+=,.@:/-".split(""),
];
const ROLE_NAME_CHARS = [...EXTERNAL_ID_CHARS.filter((c) => c !== ":")];
const KEY_CHARS = [...LOWER_DIGIT, "-", "_", ".", "/"];

const fromChars = (chars: string[], minLength: number, maxLength: number) =>
  fc.array(fc.constantFrom(...chars), { minLength, maxLength }).map((parts) => parts.join(""));

const bucketArb = fromChars(LOWER_DIGIT, 3, 20);
const keyArb = fromChars(KEY_CHARS, 1, 30).map((key) => `aws/${key}.json`);

/** An S3 URL of either form that names its Region, with that Region. */
const templateArb = fc
  .tuple(fc.constantFrom(...REGIONS), bucketArb, keyArb, fc.boolean())
  .map(([region, bucket, key, virtual]) => ({
    region,
    url: virtual
      ? `https://${bucket}.s3.${region}.amazonaws.com/${key}`
      : `https://s3.${region}.amazonaws.com/${bucket}/${key}`,
  }));

const externalIdArb = fromChars(EXTERNAL_ID_CHARS, 2, 64);

const roleArnArb = fc
  .tuple(
    fc.constantFrom("aws", "aws-cn", "aws-us-gov"),
    fromChars("0123456789".split(""), 12, 12),
    fromChars(ROLE_NAME_CHARS, 1, 40),
  )
  .map(([partition, account, name]) => `arn:${partition}:iam::${account}:role/${name}`);

/** The `name=value` pairs of the link's query, with the raw (still encoded) values. */
function rawQuery(link: string): Map<string, string> {
  const fragment = link.slice(link.indexOf("#") + 1);
  const query = fragment.slice(fragment.indexOf("?") + 1);
  const pairs = new Map<string, string>();
  for (const pair of query.split("&")) {
    const at = pair.indexOf("=");
    pairs.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return pairs;
}

describe("Property 12: Reader_Template and quick-create link", () => {
  it("the link holds the template URL, the stack name, and both parameters, URL-encoded", () => {
    fc.assert(
      fc.property(templateArb, externalIdArb, roleArnArb, (template, externalId, roleArn) => {
        const link = quickCreateLink(template.url, externalId, roleArn);
        expect(
          link.startsWith(
            `https://${template.region}.console.aws.amazon.com/cloudformation/home?region=${template.region}#/stacks/create/review?`,
          ),
        ).toBe(true);
        const query = rawQuery(link);
        expect([...query.keys()]).toEqual([
          "templateURL",
          "stackName",
          "param_ExternalId",
          "param_RackwalkPrincipal",
        ]);
        expect(query.get("templateURL")).toBe(encodeURIComponent(template.url));
        expect(query.get("stackName")).toBe(encodeURIComponent(READER_STACK_NAME));
        expect(query.get("param_ExternalId")).toBe(encodeURIComponent(externalId));
        expect(query.get("param_RackwalkPrincipal")).toBe(encodeURIComponent(roleArn));
        expect(decodeURIComponent(query.get("templateURL") ?? "")).toBe(template.url);
        expect(decodeURIComponent(query.get("param_ExternalId") ?? "")).toBe(externalId);
        expect(decodeURIComponent(query.get("param_RackwalkPrincipal") ?? "")).toBe(roleArn);
      }),
      { numRuns: 200 },
    );
  });

  it("the template holds one role RackwalkReader with the trust policy, read policy, and output", () => {
    const template = JSON.parse(readFileSync(TEMPLATE_FILE, "utf8"));

    expect(Object.keys(template.Parameters).sort()).toEqual(["ExternalId", "RackwalkPrincipal"]);
    expect(Object.keys(template.Resources)).toEqual(["RackwalkReader"]);
    const role = template.Resources.RackwalkReader;
    expect(role.Type).toBe("AWS::IAM::Role");

    // Trust policy: sts:AssumeRole only, only to RackwalkPrincipal, only with the ExternalId.
    expect(role.Properties.AssumeRolePolicyDocument).toEqual({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: { Ref: "RackwalkPrincipal" } },
          Action: "sts:AssumeRole",
          Condition: { StringEquals: { "sts:ExternalId": { Ref: "ExternalId" } } },
        },
      ],
    });

    // Read policy: exactly AWS_READ_ACTIONS on every resource.
    expect(role.Properties.Policies).toHaveLength(1);
    expect(role.Properties.Policies[0].PolicyDocument).toEqual({
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: [...AWS_READ_ACTIONS], Resource: "*" }],
    });

    // Output: the role's ARN.
    expect(template.Outputs).toEqual({
      RoleArn: expect.objectContaining({ Value: { "Fn::GetAtt": ["RackwalkReader", "Arn"] } }),
    });
  });

  it("the action list of README section 2 equals AWS_READ_ACTIONS", () => {
    const readme = readFileSync(README_FILE, "utf8");
    const start = readme.indexOf("## 2. AWS connection");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = readme.indexOf("\n## ", start + 1);
    const section = readme.slice(start, end === -1 ? undefined : end);
    const block = /```json\s*([\s\S]*?)```/.exec(section);
    expect(block).not.toBeNull();
    const policy = JSON.parse(block?.[1] ?? "");
    expect(policy.Statement).toHaveLength(1);
    expect(policy.Statement[0].Action).toEqual([...AWS_READ_ACTIONS]);
  });
});
