// The read actions of the AWS client, the policy texts of AWS Always_On, and the quick-create link
// of the Reader_Template (keyless-connections design choice 10; criteria 2.14 and 2.16).
//
// `AWS_READ_ACTIONS` holds the IAM action of every command that `AwsClient` sends, in the order of
// README section 2, which the Reader_Template file and README section 2 repeat. The actions were
// checked against the IAM list of actions of each service
// (https://docs.aws.amazon.com/service-authorization/latest/reference/): the Resource Explorer
// operation `ListResources` is authorized by the IAM action `resource-explorer-2:Search`, which
// has no `ListResources` action, so README section 2 already names the right action.
//
// `AssumeRole` is not in the list: the Rackwalk_AWS_Role sends it, not the reader role.
//
// Pure; no I/O.
import { readerTemplateRegion } from "../../config/validate-config.js";

/** The IAM action of every command that `AwsClient` sends, as README section 2 lists them. */
export const AWS_READ_ACTIONS: readonly string[] = Object.freeze([
  "ec2:DescribeRegions", // DescribeRegions
  "ec2:DescribeInstances", // DescribeInstances
  "ec2:DescribeInstanceStatus", // DescribeInstanceStatus
  "ec2:DescribeInstanceTypes", // DescribeInstanceTypes
  "resource-explorer-2:ListIndexes", // ListIndexes
  "resource-explorer-2:Search", // ListResources
  "ec2:DescribeNetworkInterfaces", // DescribeNetworkInterfaces
  "ec2:DescribeSubnets", // DescribeSubnets
  "ec2:DescribeVpcs", // DescribeVpcs
  "ec2:DescribeSecurityGroups", // DescribeSecurityGroups
  "cloudwatch:GetMetricData", // GetMetricData
]);

/** The stack name that the quick-create link fills in. */
export const READER_STACK_NAME = "Rackwalk";

/**
 * The read policy that the Rackwalk_Client shows for AWS Always_On: `AWS_READ_ACTIONS` on every
 * resource, as JSON with two-space indentation.
 */
export function readPolicyText(): string {
  return JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: [...AWS_READ_ACTIONS], Resource: "*" }],
    },
    null,
    2,
  );
}

/**
 * The trust policy that the Rackwalk_Client shows for AWS Always_On: `sts:AssumeRole` allowed only
 * to the Rackwalk_AWS_Role and only with the deployment's ExternalId, as JSON with two-space
 * indentation.
 *
 * @param principalArn The ARN of the Rackwalk_AWS_Role (`connectionKinds.aws.rackwalkRoleArn`).
 * @param externalId The deployment's ExternalId.
 */
export function trustPolicyText(principalArn: string, externalId: string): string {
  return JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: principalArn },
          Action: "sts:AssumeRole",
          Condition: { StringEquals: { "sts:ExternalId": externalId } },
        },
      ],
    },
    null,
    2,
  );
}

/**
 * The CloudFormation quick-create link of the Reader_Template, in the Region of the template's S3
 * URL, with the stack name `Rackwalk` and the parameters `ExternalId` and `RackwalkPrincipal`
 * filled in; every value is URL-encoded.
 *
 * @param templateUrl The S3 URL of the Reader_Template (`connectionKinds.aws.readerTemplateUrl`),
 *   which the ConfigLoader has checked at startup.
 * @param externalId The deployment's ExternalId.
 * @param principalArn The ARN of the Rackwalk_AWS_Role.
 * @throws Error where the template URL is not an S3 URL that names its Region.
 */
export function quickCreateLink(
  templateUrl: string,
  externalId: string,
  principalArn: string,
): string {
  const region = readerTemplateRegion(templateUrl);
  if (region === undefined) {
    throw new Error("The Reader_Template URL is not an S3 URL that names its Region.");
  }
  const encodedRegion = encodeURIComponent(region);
  const query = [
    `templateURL=${encodeURIComponent(templateUrl)}`,
    `stackName=${encodeURIComponent(READER_STACK_NAME)}`,
    `param_ExternalId=${encodeURIComponent(externalId)}`,
    `param_RackwalkPrincipal=${encodeURIComponent(principalArn)}`,
  ].join("&");
  return (
    `https://${encodedRegion}.console.aws.amazon.com/cloudformation/home?region=${encodedRegion}` +
    `#/stacks/create/review?${query}`
  );
}
