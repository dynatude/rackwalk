// The interface-operation steps of the AWS operation client (network-topology design.md, design
// choice 10; Requirement 8, the AWS columns of the second table, and criteria 9 to 12, 14, 16 to
// 18).
//
// `awsInterfaceOperationClient` builds the `AwsInterfaceOperationClient` over an
// `AwsOperationClient`, the client that the Production_Adapter builds from the requesting User's
// Cloud_Identity (administration Req 2.8). Each step sends its EC2 requests in the Region that the
// interface's ARN names, or in the Region it is given:
// - `describeNetworkInterface` reads the interface with `DescribeNetworkInterfaces`: its VPC, its
//   security groups, its attachment (absent while detached), and the record its tags hold.
// - `findIsolationGroup` reads the VPC's security groups that carry the isolation-group tag with
//   `DescribeSecurityGroups`, and gives the first by id that holds no rule, so that a group whose
//   egress rule was never revoked is no isolation group.
// - `createIsolationGroup` sends `CreateSecurityGroup` with the tag and then
//   `RevokeSecurityGroupEgress` of the allow-all egress rule that AWS gives every new security
//   group, so that the group lets no traffic pass (criterion 16). Where a group of the same name
//   already exists in the VPC, carries the tag, and holds no inbound rule (a creation that stopped
//   before the revoke), it revokes that group's egress rules and gives its id.
// - `writeRecord` writes the record as tags with `CreateTags`, split over numbered tags where the
//   record exceeds the tag-value limit (`network-tags.ts`), after `DeleteTags` of any record tags
//   that the interface still carries; `removeRecord` sends `DeleteTags` of the record tags that
//   the interface carries.
// - `replaceSecurityGroups` sends `ModifyNetworkInterfaceAttribute`, `detach`
//   `DetachNetworkInterface`, and `attach` `AttachNetworkInterface` at the device index.
// - `dryRun` sends the request of one step with `DryRun`, which changes no resource:
//   `DryRunOperation` gives Permitted, `UnauthorizedOperation` Refused, any other answer Unknown.
//
// Every request that AWS refuses or that fails rejects with the SDK's error unchanged, so that the
// Production_Adapter classifies it. A target that is no network-interface ARN rejects with
// `InvalidInterfaceTargetError` before any request is sent.
import {
  AttachNetworkInterfaceCommand,
  CreateSecurityGroupCommand,
  type CreateSecurityGroupCommandOutput,
  CreateTagsCommand,
  DeleteTagsCommand,
  DescribeNetworkInterfacesCommand,
  type DescribeNetworkInterfacesCommandOutput,
  DescribeSecurityGroupsCommand,
  type DescribeSecurityGroupsCommandOutput,
  DetachNetworkInterfaceCommand,
  type Filter,
  ModifyNetworkInterfaceAttributeCommand,
  RevokeSecurityGroupEgressCommand,
  type SecurityGroup,
} from "@aws-sdk/client-ec2";
import type {
  AwsInterfaceOperationClient,
  AwsInterfaceRecord,
  AwsInterfaceRequest,
  AwsNetworkInterfaceDescription,
  OperationPermission,
  ProviderId,
} from "@rackwalk/contract";
import { ProviderOperationError } from "@rackwalk/contract";
import { awsErrorCode } from "./client.js";
import {
  type AwsEc2OperationCommand,
  type AwsOperationClient,
  awsDryRunAnswer,
} from "./compute-provider.js";
import {
  AWS_INTERFACE_RECORD_TAG_KEY,
  AWS_ISOLATION_GROUP_TAG_KEY,
  AWS_ISOLATION_GROUP_TAG_VALUE,
  awsInterfaceRecordOf,
  awsInterfaceRecordTags,
  isAwsInterfaceRecordTagKey,
} from "./network-tags.js";

/** The name of the isolation group in each VPC. */
export const AWS_ISOLATION_GROUP_NAME = "rackwalk-isolation";

/** The description of the isolation group. */
const ISOLATION_GROUP_DESCRIPTION = "Rackwalk isolation group: lets no traffic pass";

/** The allow-all IPv4 egress rule that AWS gives every new security group. */
const DEFAULT_EGRESS_RULE = { IpProtocol: "-1", IpRanges: [{ CidrIp: "0.0.0.0/0" }] };

/**
 * The target of an interface Operation names no AWS network interface; no request is sent. It is
 * a `ProviderOperationError` of the Error_Category Not_Found, which the classifier passes through.
 */
export class InvalidInterfaceTargetError extends ProviderOperationError {
  override readonly name: string = "InvalidInterfaceTargetError";
  constructor() {
    super("Not_Found", "The target of the Operation is no AWS network interface.");
  }
}

const INTERFACE_ARN = /^arn:[a-z-]+:ec2:([a-z0-9-]+):(\d*):network-interface\/(eni-[0-9a-zA-Z]+)$/;

/** The Region, account, and interface id of an EC2 network-interface ARN, or undefined for any other text. */
export function parseAwsNetworkInterfaceArn(
  arn: string,
): { region: string; accountId: string; interfaceId: string } | undefined {
  const match = INTERFACE_ARN.exec(arn);
  if (match === null) {
    return undefined;
  }
  const [, region = "", accountId = "", interfaceId = ""] = match;
  return { region, accountId, interfaceId };
}

function interfaceArn(interfaceId: ProviderId): { region: string; interfaceId: string } {
  const arn = parseAwsNetworkInterfaceArn(interfaceId);
  if (arn === undefined) {
    throw new InvalidInterfaceTargetError();
  }
  return arn;
}

function isolationGroupCreation(vpcId: string, dryRun: boolean): CreateSecurityGroupCommand {
  return new CreateSecurityGroupCommand({
    GroupName: AWS_ISOLATION_GROUP_NAME,
    Description: ISOLATION_GROUP_DESCRIPTION,
    VpcId: vpcId,
    TagSpecifications: [
      {
        ResourceType: "security-group",
        Tags: [{ Key: AWS_ISOLATION_GROUP_TAG_KEY, Value: AWS_ISOLATION_GROUP_TAG_VALUE }],
      },
    ],
    DryRun: dryRun,
  });
}

/** The EC2 request of one step, with or without `DryRun`. */
function stepCommand(
  eni: string,
  request: AwsInterfaceRequest,
  dryRun: boolean,
): AwsEc2OperationCommand {
  switch (request.step) {
    case "replaceSecurityGroups":
      return new ModifyNetworkInterfaceAttributeCommand({
        NetworkInterfaceId: eni,
        Groups: [...request.securityGroupIds],
        DryRun: dryRun,
      });
    case "writeRecord":
      return new CreateTagsCommand({
        Resources: [eni],
        Tags: awsInterfaceRecordTags(request.record),
        DryRun: dryRun,
      });
    case "removeRecord":
      return new DeleteTagsCommand({
        Resources: [eni],
        Tags: [{ Key: AWS_INTERFACE_RECORD_TAG_KEY }],
        DryRun: dryRun,
      });
    case "createIsolationGroup":
      return isolationGroupCreation(request.vpcId, dryRun);
    case "detach":
      return new DetachNetworkInterfaceCommand({
        AttachmentId: request.attachmentId,
        DryRun: dryRun,
      });
    case "attach":
      return new AttachNetworkInterfaceCommand({
        NetworkInterfaceId: eni,
        InstanceId: request.instanceId,
        DeviceIndex: request.deviceIndex,
        DryRun: dryRun,
      });
  }
}

/** Whether a security group holds no inbound and no outbound rule. */
function holdsNoRule(group: SecurityGroup): boolean {
  return (group.IpPermissions ?? []).length === 0 && (group.IpPermissionsEgress ?? []).length === 0;
}

/** The interface-operation steps over the operation client of the User's Cloud_Identity. */
export function awsInterfaceOperationClient(
  client: AwsOperationClient,
): AwsInterfaceOperationClient {
  /** The interface as `DescribeNetworkInterfaces` gives it; rejects where AWS reports none. */
  async function describe(region: string, eni: string) {
    const output = (await client.send(
      region,
      new DescribeNetworkInterfacesCommand({ NetworkInterfaceIds: [eni] }),
    )) as DescribeNetworkInterfacesCommandOutput;
    const found = output.NetworkInterfaces?.find(
      (candidate) => candidate.NetworkInterfaceId === eni,
    );
    if (found === undefined) {
      throw new InvalidInterfaceTargetError();
    }
    return found;
  }

  /** The record tag keys that the interface carries. */
  async function recordKeys(region: string, eni: string): Promise<string[]> {
    const found = await describe(region, eni);
    return (found.TagSet ?? [])
      .map((tag) => tag.Key)
      .filter((key): key is string => key !== undefined && isAwsInterfaceRecordTagKey(key));
  }

  async function deleteRecordTags(region: string, eni: string): Promise<void> {
    const keys = await recordKeys(region, eni);
    if (keys.length > 0) {
      await client.send(
        region,
        new DeleteTagsCommand({ Resources: [eni], Tags: keys.map((Key) => ({ Key })) }),
      );
    }
  }

  /** Every security group of the VPC that the filters select, across all pages. */
  async function securityGroups(region: string, filters: Filter[]): Promise<SecurityGroup[]> {
    const groups: SecurityGroup[] = [];
    let token: string | undefined;
    do {
      const output = (await client.send(
        region,
        new DescribeSecurityGroupsCommand({
          Filters: filters,
          ...(token !== undefined ? { NextToken: token } : {}),
        }),
      )) as DescribeSecurityGroupsCommandOutput;
      groups.push(...(output.SecurityGroups ?? []));
      token = output.NextToken === "" ? undefined : output.NextToken;
    } while (token !== undefined);
    return groups;
  }

  /**
   * The group of the isolation group's name in the VPC, where it carries the tag and holds no
   * inbound rule, after revoking its egress rules; undefined otherwise.
   */
  async function repairNamedGroup(region: string, vpcId: string): Promise<string | undefined> {
    const [group] = await securityGroups(region, [
      { Name: "vpc-id", Values: [vpcId] },
      { Name: "group-name", Values: [AWS_ISOLATION_GROUP_NAME] },
    ]);
    const tagged = (group?.Tags ?? []).some(
      (tag) =>
        tag.Key === AWS_ISOLATION_GROUP_TAG_KEY && tag.Value === AWS_ISOLATION_GROUP_TAG_VALUE,
    );
    if (group?.GroupId === undefined || !tagged || (group.IpPermissions ?? []).length > 0) {
      return undefined;
    }
    const egress = group.IpPermissionsEgress ?? [];
    if (egress.length > 0) {
      await client.send(
        region,
        new RevokeSecurityGroupEgressCommand({ GroupId: group.GroupId, IpPermissions: egress }),
      );
    }
    return group.GroupId;
  }

  return Object.freeze({
    async describeNetworkInterface(
      interfaceId: ProviderId,
    ): Promise<AwsNetworkInterfaceDescription> {
      const { region, interfaceId: eni } = interfaceArn(interfaceId);
      const found = await describe(region, eni);
      const description: AwsNetworkInterfaceDescription = {
        id: interfaceId,
        region,
        vpcId: found.VpcId ?? "",
        securityGroupIds: (found.Groups ?? [])
          .map((group) => group.GroupId)
          .filter((id): id is string => id !== undefined && id !== ""),
      };
      const attachment = found.Attachment;
      if (
        attachment?.AttachmentId !== undefined &&
        attachment.InstanceId !== undefined &&
        attachment.Status !== "detached"
      ) {
        description.attachment = {
          attachmentId: attachment.AttachmentId,
          instanceId: attachment.InstanceId,
          deviceIndex: attachment.DeviceIndex ?? 0,
        };
      }
      const record: AwsInterfaceRecord | undefined = awsInterfaceRecordOf(found.TagSet ?? []);
      if (record !== undefined) {
        description.record = record;
      }
      return description;
    },

    async findIsolationGroup(region: string, vpcId: string): Promise<string | undefined> {
      const groups = await securityGroups(region, [
        { Name: "vpc-id", Values: [vpcId] },
        { Name: `tag:${AWS_ISOLATION_GROUP_TAG_KEY}`, Values: [AWS_ISOLATION_GROUP_TAG_VALUE] },
      ]);
      return groups
        .filter(holdsNoRule)
        .map((group) => group.GroupId)
        .filter((id): id is string => id !== undefined && id !== "")
        .sort()[0];
    },

    async createIsolationGroup(region: string, vpcId: string): Promise<string> {
      let output: CreateSecurityGroupCommandOutput;
      try {
        output = (await client.send(
          region,
          isolationGroupCreation(vpcId, false),
        )) as CreateSecurityGroupCommandOutput;
      } catch (error) {
        if (awsErrorCode(error) !== "InvalidGroup.Duplicate") {
          throw error;
        }
        const repaired = await repairNamedGroup(region, vpcId);
        if (repaired === undefined) {
          throw error;
        }
        return repaired;
      }
      const groupId = output.GroupId;
      if (groupId === undefined || groupId === "") {
        throw new Error("AWS gave no id for the created isolation group.");
      }
      await client.send(
        region,
        new RevokeSecurityGroupEgressCommand({
          GroupId: groupId,
          IpPermissions: [DEFAULT_EGRESS_RULE],
        }),
      );
      return groupId;
    },

    async writeRecord(interfaceId: ProviderId, record: AwsInterfaceRecord): Promise<void> {
      const { region, interfaceId: eni } = interfaceArn(interfaceId);
      // Record tags that the interface still carries would mix with the new record.
      await deleteRecordTags(region, eni);
      await client.send(region, stepCommand(eni, { step: "writeRecord", record }, false));
    },

    async removeRecord(interfaceId: ProviderId): Promise<void> {
      const { region, interfaceId: eni } = interfaceArn(interfaceId);
      await deleteRecordTags(region, eni);
    },

    async replaceSecurityGroups(
      interfaceId: ProviderId,
      securityGroupIds: string[],
    ): Promise<void> {
      const { region, interfaceId: eni } = interfaceArn(interfaceId);
      await client.send(
        region,
        stepCommand(eni, { step: "replaceSecurityGroups", securityGroupIds }, false),
      );
    },

    async detach(interfaceId: ProviderId, attachmentId: string): Promise<void> {
      const { region, interfaceId: eni } = interfaceArn(interfaceId);
      await client.send(region, stepCommand(eni, { step: "detach", attachmentId }, false));
    },

    async attach(interfaceId: ProviderId, instanceId: string, deviceIndex: number): Promise<void> {
      const { region, interfaceId: eni } = interfaceArn(interfaceId);
      await client.send(
        region,
        stepCommand(eni, { step: "attach", instanceId, deviceIndex }, false),
      );
    },

    async dryRun(
      interfaceId: ProviderId,
      request: AwsInterfaceRequest,
    ): Promise<OperationPermission> {
      const arn = parseAwsNetworkInterfaceArn(interfaceId);
      if (arn === undefined) {
        return "Unknown";
      }
      return client.send(arn.region, stepCommand(arn.interfaceId, request, true)).then(
        // A dry run that AWS carries out is no answer; AWS never does so.
        (): OperationPermission => "Unknown",
        awsDryRunAnswer,
      );
    },
  });
}
