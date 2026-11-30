// Unit tests of the AWS interface-operation steps (network-topology tasks.md, task 5.6;
// Requirement 8, criteria 11, 12, 14, and 16; design.md, design choice 10).
//
// A fake operation sender records each EC2 request with its Region and answers it from the state
// of one network interface, so that the record tags written by one step read back through
// `describeNetworkInterface`.
import type { AwsInterfaceRecord, AwsInterfaceRequest } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import { OperationCredentialsError } from "../vm-operation-support.js";
import type { AwsOperationClient } from "./compute-provider.js";
import {
  AWS_ISOLATION_GROUP_NAME,
  awsInterfaceOperationClient,
  InvalidInterfaceTargetError,
  parseAwsNetworkInterfaceArn,
} from "./interface-operations.js";
import {
  AWS_INTERFACE_RECORD_TAG_KEY,
  AWS_ISOLATION_GROUP_TAG_KEY,
  AWS_ISOLATION_GROUP_TAG_VALUE,
  AWS_TAG_VALUE_LIMIT,
  awsInterfaceRecordPartKey,
} from "./network-tags.js";
import { type AwsEc2OperationSdk, awsOperationClient } from "./operation-client.js";
import { AwsCloudCredentials } from "./sign-in-flow.js";

const REGION = "eu-central-1";
const OTHER_REGION = "ap-south-1";
const ENI = "eni-0abc1234";
const ARN = `arn:aws:ec2:${REGION}:123456789012:network-interface/${ENI}`;
const VPC = "vpc-0123";

type Output = Awaited<ReturnType<AwsOperationClient["send"]>>;
type Handler = (input: unknown) => unknown;

interface Sent {
  readonly region: string;
  /** The command's class name without the `Command` suffix. */
  readonly name: string;
  readonly input: unknown;
}

interface TagsInput {
  Tags?: { Key?: string; Value?: string }[];
}

interface InterfaceState {
  groups: string[];
  attachment:
    | { AttachmentId: string; InstanceId: string; DeviceIndex: number; Status: string }
    | undefined;
  tags: Map<string, string>;
}

/** An EC2 SDK error as the SDK raises it: the code as `name`, with `$metadata`. */
function ec2Error(code: string): Error {
  return Object.assign(new Error(`${code}: detail`), { name: code, $metadata: {} });
}

/**
 * A fake operation sender over one interface. `handlers` answer, or throw for, the commands they
 * name; the interface's describe and tag requests are otherwise served from `state`, and every
 * other request succeeds with no output.
 */
function fakeSender(handlers: Readonly<Record<string, Handler>> = {}) {
  const state: InterfaceState = {
    groups: ["sg-0aaa", "sg-0bbb"],
    attachment: {
      AttachmentId: "eni-attach-1",
      InstanceId: "i-0abc",
      DeviceIndex: 0,
      Status: "attached",
    },
    tags: new Map([["Name", "web"]]),
  };
  const builtIn: Record<string, Handler> = {
    DescribeNetworkInterfaces: (input) => {
      const ids = (input as { NetworkInterfaceIds?: string[] }).NetworkInterfaceIds ?? [];
      return {
        $metadata: {},
        NetworkInterfaces: ids.includes(ENI)
          ? [
              {
                NetworkInterfaceId: ENI,
                VpcId: VPC,
                Groups: state.groups.map((GroupId) => ({ GroupId })),
                Attachment: state.attachment,
                TagSet: [...state.tags].map(([Key, Value]) => ({ Key, Value })),
              },
            ]
          : [],
      };
    },
    CreateTags: (input) => {
      for (const tag of (input as TagsInput).Tags ?? []) {
        state.tags.set(tag.Key ?? "", tag.Value ?? "");
      }
      return { $metadata: {} };
    },
    DeleteTags: (input) => {
      for (const tag of (input as TagsInput).Tags ?? []) {
        state.tags.delete(tag.Key ?? "");
      }
      return { $metadata: {} };
    },
  };
  const sent: Sent[] = [];
  const client: AwsOperationClient = {
    async send(region, command) {
      const name = command.constructor.name.replace(/Command$/, "");
      sent.push({ region, name, input: command.input });
      const handler = handlers[name] ?? builtIn[name];
      return (handler?.(command.input) ?? { $metadata: {} }) as Output;
    },
  };
  return { steps: awsInterfaceOperationClient(client), sent, state };
}

function throwing(error: Error): Handler {
  return () => {
    throw error;
  };
}

describe("parseAwsNetworkInterfaceArn", () => {
  it("gives the Region, account, and interface id of a network-interface ARN only", () => {
    expect(parseAwsNetworkInterfaceArn(ARN)).toEqual({
      region: REGION,
      accountId: "123456789012",
      interfaceId: ENI,
    });
    expect(parseAwsNetworkInterfaceArn(ENI)).toBeUndefined();
    expect(
      parseAwsNetworkInterfaceArn(`arn:aws:ec2:${REGION}:123456789012:instance/i-0abc`),
    ).toBeUndefined();
  });
});

describe("awsInterfaceOperationClient", () => {
  it("describes the interface in its Region with its VPC, groups, attachment, and record", async () => {
    const { steps, sent, state } = fakeSender();
    state.tags.set(AWS_INTERFACE_RECORD_TAG_KEY, "block sg-0aaa sg-0bbb");
    expect(await steps.describeNetworkInterface(ARN)).toEqual({
      id: ARN,
      region: REGION,
      vpcId: VPC,
      securityGroupIds: ["sg-0aaa", "sg-0bbb"],
      attachment: { attachmentId: "eni-attach-1", instanceId: "i-0abc", deviceIndex: 0 },
      record: { method: "block", securityGroupIds: ["sg-0aaa", "sg-0bbb"] },
    });
    expect(sent).toEqual([
      { region: REGION, name: "DescribeNetworkInterfaces", input: { NetworkInterfaceIds: [ENI] } },
    ]);

    state.attachment = undefined;
    state.tags.clear();
    const detached = await steps.describeNetworkInterface(ARN);
    expect(detached.attachment).toBeUndefined();
    expect(detached.record).toBeUndefined();
  });

  it("sends each changing step's command in the interface's Region", async () => {
    const { steps, sent } = fakeSender();
    await steps.replaceSecurityGroups(ARN, ["sg-0iso"]);
    await steps.detach(ARN, "eni-attach-1");
    await steps.attach(ARN, "i-0abc", 2);
    expect(sent).toEqual([
      {
        region: REGION,
        name: "ModifyNetworkInterfaceAttribute",
        input: { NetworkInterfaceId: ENI, Groups: ["sg-0iso"], DryRun: false },
      },
      {
        region: REGION,
        name: "DetachNetworkInterface",
        input: { AttachmentId: "eni-attach-1", DryRun: false },
      },
      {
        region: REGION,
        name: "AttachNetworkInterface",
        input: { NetworkInterfaceId: ENI, InstanceId: "i-0abc", DeviceIndex: 2, DryRun: false },
      },
    ]);
  });

  it("rejects a target that is no network-interface ARN before any request", async () => {
    const { steps, sent } = fakeSender();
    const target = `arn:aws:ec2:${REGION}:123456789012:instance/i-0abc`;
    await expect(steps.describeNetworkInterface(target)).rejects.toBeInstanceOf(
      InvalidInterfaceTargetError,
    );
    await expect(steps.replaceSecurityGroups(target, ["sg-0iso"])).rejects.toBeInstanceOf(
      InvalidInterfaceTargetError,
    );
    await expect(
      steps.writeRecord(target, { method: "block", securityGroupIds: [] }),
    ).rejects.toBeInstanceOf(InvalidInterfaceTargetError);
    expect(sent).toEqual([]);
  });

  it("finds the lowest rule-free isolation group by its tag across pages", async () => {
    const rule = { IpProtocol: "-1", IpRanges: [{ CidrIp: "0.0.0.0/0" }] };
    const { steps, sent } = fakeSender({
      DescribeSecurityGroups: (input) =>
        (input as { NextToken?: string }).NextToken === undefined
          ? {
              $metadata: {},
              NextToken: "page-2",
              SecurityGroups: [
                { GroupId: "sg-0c", IpPermissions: [], IpPermissionsEgress: [] },
                { GroupId: "sg-0a", IpPermissions: [], IpPermissionsEgress: [rule] },
              ],
            }
          : {
              $metadata: {},
              SecurityGroups: [
                { GroupId: "sg-0b", IpPermissions: [], IpPermissionsEgress: [] },
                { GroupId: "sg-00", IpPermissions: [rule], IpPermissionsEgress: [] },
              ],
            },
    });
    expect(await steps.findIsolationGroup(OTHER_REGION, VPC)).toBe("sg-0b");
    const filters = [
      { Name: "vpc-id", Values: [VPC] },
      { Name: `tag:${AWS_ISOLATION_GROUP_TAG_KEY}`, Values: [AWS_ISOLATION_GROUP_TAG_VALUE] },
    ];
    expect(sent).toEqual([
      { region: OTHER_REGION, name: "DescribeSecurityGroups", input: { Filters: filters } },
      {
        region: OTHER_REGION,
        name: "DescribeSecurityGroups",
        input: { Filters: filters, NextToken: "page-2" },
      },
    ]);
  });

  it("finds no isolation group in a VPC that holds none", async () => {
    const { steps } = fakeSender({
      DescribeSecurityGroups: () => ({ $metadata: {}, SecurityGroups: [] }),
    });
    expect(await steps.findIsolationGroup(REGION, VPC)).toBeUndefined();
  });

  it("creates the isolation group with its tag and revokes the allow-all egress rule", async () => {
    const { steps, sent } = fakeSender({
      CreateSecurityGroup: () => ({ $metadata: {}, GroupId: "sg-0iso" }),
    });
    expect(await steps.createIsolationGroup(OTHER_REGION, VPC)).toBe("sg-0iso");
    expect(sent).toEqual([
      {
        region: OTHER_REGION,
        name: "CreateSecurityGroup",
        input: expect.objectContaining({
          GroupName: AWS_ISOLATION_GROUP_NAME,
          VpcId: VPC,
          DryRun: false,
          TagSpecifications: [
            {
              ResourceType: "security-group",
              Tags: [{ Key: AWS_ISOLATION_GROUP_TAG_KEY, Value: AWS_ISOLATION_GROUP_TAG_VALUE }],
            },
          ],
        }),
      },
      {
        region: OTHER_REGION,
        name: "RevokeSecurityGroupEgress",
        input: {
          GroupId: "sg-0iso",
          IpPermissions: [{ IpProtocol: "-1", IpRanges: [{ CidrIp: "0.0.0.0/0" }] }],
        },
      },
    ]);
  });

  it("recovers a tagged same-named group without inbound rules after InvalidGroup.Duplicate", async () => {
    const egress = [{ IpProtocol: "-1", IpRanges: [{ CidrIp: "0.0.0.0/0" }] }];
    const { steps, sent } = fakeSender({
      CreateSecurityGroup: throwing(ec2Error("InvalidGroup.Duplicate")),
      DescribeSecurityGroups: () => ({
        $metadata: {},
        SecurityGroups: [
          {
            GroupId: "sg-0dup",
            Tags: [{ Key: AWS_ISOLATION_GROUP_TAG_KEY, Value: AWS_ISOLATION_GROUP_TAG_VALUE }],
            IpPermissions: [],
            IpPermissionsEgress: egress,
          },
        ],
      }),
    });
    expect(await steps.createIsolationGroup(REGION, VPC)).toBe("sg-0dup");
    expect(sent.slice(1)).toEqual([
      {
        region: REGION,
        name: "DescribeSecurityGroups",
        input: {
          Filters: [
            { Name: "vpc-id", Values: [VPC] },
            { Name: "group-name", Values: [AWS_ISOLATION_GROUP_NAME] },
          ],
        },
      },
      {
        region: REGION,
        name: "RevokeSecurityGroupEgress",
        input: { GroupId: "sg-0dup", IpPermissions: egress },
      },
    ]);
  });

  it("rejects with the duplicate error where the same-named group is not the isolation group", async () => {
    const duplicate = ec2Error("InvalidGroup.Duplicate");
    const { steps, sent } = fakeSender({
      CreateSecurityGroup: throwing(duplicate),
      DescribeSecurityGroups: () => ({
        $metadata: {},
        SecurityGroups: [
          { GroupId: "sg-0dup", Tags: [], IpPermissions: [], IpPermissionsEgress: [] },
        ],
      }),
    });
    await expect(steps.createIsolationGroup(REGION, VPC)).rejects.toBe(duplicate);
    expect(sent.map((request) => request.name)).not.toContain("RevokeSecurityGroupEgress");
  });

  it("splits a long security-group list over numbered tags that read back", async () => {
    const { steps, sent, state } = fakeSender();
    const securityGroupIds = Array.from(
      { length: 40 },
      (_, index) => `sg-${index.toString(16).padStart(17, "0")}`,
    );
    const record: AwsInterfaceRecord = { method: "block", securityGroupIds };
    const text = ["block", ...securityGroupIds].join(" ");
    expect(text.length).toBeGreaterThan(AWS_TAG_VALUE_LIMIT * 3);

    await steps.writeRecord(ARN, record);
    const written = sent.find((request) => request.name === "CreateTags");
    expect(written?.region).toBe(REGION);
    const tags = ((written?.input ?? {}) as TagsInput).Tags ?? [];
    expect(tags.map((tag) => tag.Key)).toEqual([1, 2, 3, 4].map(awsInterfaceRecordPartKey));
    for (const tag of tags) {
      expect(tag.Value?.length).toBeLessThanOrEqual(AWS_TAG_VALUE_LIMIT);
    }
    expect(tags.map((tag) => tag.Value).join("")).toBe(text);
    expect((await steps.describeNetworkInterface(ARN)).record).toEqual(record);

    // A shorter record replaces every numbered part, and other tags stay.
    sent.length = 0;
    const short: AwsInterfaceRecord = { method: "detach", instanceId: "i-0abc", deviceIndex: 1 };
    await steps.writeRecord(ARN, short);
    expect(sent.map((request) => request.name)).toEqual([
      "DescribeNetworkInterfaces",
      "DeleteTags",
      "CreateTags",
    ]);
    expect(sent[1]?.input).toEqual({
      Resources: [ENI],
      Tags: [1, 2, 3, 4].map((index) => ({ Key: awsInterfaceRecordPartKey(index) })),
    });
    expect([...state.tags.keys()]).toEqual(["Name", AWS_INTERFACE_RECORD_TAG_KEY]);
    expect((await steps.describeNetworkInterface(ARN)).record).toEqual(short);
  });

  it("removes only the record tags, and sends no DeleteTags where there are none", async () => {
    const { steps, sent, state } = fakeSender();
    await steps.removeRecord(ARN);
    expect(sent.map((request) => request.name)).toEqual(["DescribeNetworkInterfaces"]);

    state.tags.set(awsInterfaceRecordPartKey(1), "block sg-0a");
    state.tags.set(awsInterfaceRecordPartKey(2), "aa");
    sent.length = 0;
    await steps.removeRecord(ARN);
    expect(sent[1]).toEqual({
      region: REGION,
      name: "DeleteTags",
      input: {
        Resources: [ENI],
        Tags: [{ Key: awsInterfaceRecordPartKey(1) }, { Key: awsInterfaceRecordPartKey(2) }],
      },
    });
    expect([...state.tags.keys()]).toEqual(["Name"]);
  });

  describe("dryRun", () => {
    const requests: [AwsInterfaceRequest, string][] = [
      [
        { step: "replaceSecurityGroups", securityGroupIds: ["sg-0iso"] },
        "ModifyNetworkInterfaceAttribute",
      ],
      [
        { step: "writeRecord", record: { method: "block", securityGroupIds: ["sg-0a"] } },
        "CreateTags",
      ],
      [{ step: "removeRecord" }, "DeleteTags"],
      [{ step: "createIsolationGroup", vpcId: VPC }, "CreateSecurityGroup"],
      [{ step: "detach", attachmentId: "eni-attach-1" }, "DetachNetworkInterface"],
      [{ step: "attach", instanceId: "i-0abc", deviceIndex: 1 }, "AttachNetworkInterface"],
    ];
    const answers: [string, string][] = [
      ["DryRunOperation", "Permitted"],
      ["UnauthorizedOperation", "Refused"],
      ["InternalError", "Unknown"],
    ];

    it("sends each step's request with DryRun in the interface's Region and maps the answer", async () => {
      for (const [request, name] of requests) {
        for (const [code, permission] of answers) {
          const { steps, sent, state } = fakeSender({ [name]: throwing(ec2Error(code)) });
          expect(await steps.dryRun(ARN, request), `${request.step} ${code}`).toBe(permission);
          expect(sent).toHaveLength(1);
          expect(sent[0]).toMatchObject({ region: REGION, name, input: { DryRun: true } });
          expect([...state.tags.keys()]).toEqual(["Name"]);
        }
      }
    });

    it("answers Unknown for a dry run that AWS carries out and for a target that is no ARN", async () => {
      const { steps, sent } = fakeSender();
      expect(await steps.dryRun(ARN, { step: "detach", attachmentId: "eni-attach-1" })).toBe(
        "Unknown",
      );
      sent.length = 0;
      expect(await steps.dryRun(ENI, { step: "removeRecord" })).toBe("Unknown");
      expect(sent).toEqual([]);
    });
  });

  it("rejects a refused step with the provider's error unchanged", async () => {
    const refused = ec2Error("UnauthorizedOperation");
    const steps: [string, (client: ReturnType<typeof fakeSender>["steps"]) => Promise<unknown>][] =
      [
        ["DescribeNetworkInterfaces", (client) => client.describeNetworkInterface(ARN)],
        ["DescribeSecurityGroups", (client) => client.findIsolationGroup(REGION, VPC)],
        ["CreateSecurityGroup", (client) => client.createIsolationGroup(REGION, VPC)],
        [
          "CreateTags",
          (client) => client.writeRecord(ARN, { method: "block", securityGroupIds: [] }),
        ],
        [
          "ModifyNetworkInterfaceAttribute",
          (client) => client.replaceSecurityGroups(ARN, ["sg-0iso"]),
        ],
        ["DetachNetworkInterface", (client) => client.detach(ARN, "eni-attach-1")],
        ["AttachNetworkInterface", (client) => client.attach(ARN, "i-0abc", 1)],
      ];
    for (const [name, step] of steps) {
      const { steps: client } = fakeSender({ [name]: throwing(refused) });
      await expect(step(client), name).rejects.toBe(refused);
    }

    const revokeRefused = fakeSender({
      CreateSecurityGroup: () => ({ $metadata: {}, GroupId: "sg-0iso" }),
      RevokeSecurityGroupEgress: throwing(refused),
    });
    await expect(revokeRefused.steps.createIsolationGroup(REGION, VPC)).rejects.toBe(refused);
  });
});

describe("awsOperationClient interface steps", () => {
  const identity = new AwsCloudCredentials({
    region: "us-east-1",
    accountId: "123456789012",
    roleName: "Operator",
    roleCredentials: {
      accessKeyId: "ASIAROLE",
      secretAccessKey: "role-secret-key",
      sessionToken: "session",
      expiration: 2_000_000_000_000,
    },
  });

  it("sends the steps through an EC2 client of the interface's Region", async () => {
    const calls: { region: string; name: string; destroyed: boolean }[] = [];
    const sdk: AwsEc2OperationSdk = (region) => {
      const call = { region, name: "", destroyed: false };
      calls.push(call);
      return {
        send: (command) => {
          call.name = command.constructor.name;
          return Promise.resolve({ $metadata: {} });
        },
        destroy: () => {
          call.destroyed = true;
        },
      };
    };
    await awsOperationClient(identity, sdk).replaceSecurityGroups(ARN, ["sg-0iso"]);
    expect(calls).toEqual([
      { region: REGION, name: "ModifyNetworkInterfaceAttributeCommand", destroyed: true },
    ]);
  });

  it("throws OperationCredentialsError for credentials of another kind", () => {
    expect(() => awsOperationClient(new CloudCredentials({ token: "x" }))).toThrow(
      OperationCredentialsError,
    );
    expect(() => awsOperationClient({ reveal: () => ({}) })).toThrow(OperationCredentialsError);
  });
});
