// Unit tests of the network reads of `AwsClient` (network-topology tasks.md, task 5.5; design.md,
// design choices 7 and 10; Requirement 5, criteria 2, 6, 7, 18, and 19; Requirement 8, criteria 13
// and 17), over the fake AWS SDK of `test/support/mock-aws-client.ts`.
import type { NetworkInterface, SecurityGroup, Subnet, Vpc } from "@aws-sdk/client-ec2";
import { describe, expect, it } from "vitest";
import {
  AWS_MOCK_ACCOUNT,
  AWS_MOCK_SECRET,
  type AwsMockWorld,
  mockAwsSdk,
  refuseOperations,
} from "../../../test/support/mock-aws-client.js";
import { SecretValue } from "../../config/secrets.js";
import type { CredentialSource } from "../factory.js";
import { AwsClient, AwsRequestError, awsInstanceArn } from "./client.js";
import {
  AWS_ISOLATION_GROUP_TAG_KEY,
  AWS_ISOLATION_GROUP_TAG_VALUE,
  awsInterfaceRecordTags,
} from "./network-tags.js";

const KEY: CredentialSource = {
  current: () => ({
    accessKeyId: new SecretValue("AKIA-read"),
    secretAccessKey: new SecretValue("read-secret"),
  }),
};

const SHARED_ACCOUNT = "210987654321";

function setup(world: Omit<AwsMockWorld, "instances">) {
  const mock = mockAwsSdk({ instances: [], ...world });
  return { mock, client: new AwsClient({ credentials: KEY, sdk: mock.sdk }) };
}

function eni(
  region: string,
  id: string,
  fields: Partial<NetworkInterface> = {},
): { region: string; networkInterface: NetworkInterface } {
  return {
    region,
    networkInterface: {
      NetworkInterfaceId: id,
      MacAddress: "0A:1B:2C:3D:4E:5F",
      SubnetId: "subnet-01",
      VpcId: "vpc-01",
      OwnerId: AWS_MOCK_ACCOUNT,
      Groups: [{ GroupId: "sg-web" }],
      ...fields,
    },
  };
}

function attached(instanceId: string, deviceIndex: number): NetworkInterface["Attachment"] {
  return { InstanceId: instanceId, DeviceIndex: deviceIndex, Status: "attached" };
}

function isolationGroup(
  region: string,
  groupId: string,
): { region: string; securityGroup: SecurityGroup } {
  return {
    region,
    securityGroup: {
      GroupId: groupId,
      VpcId: "vpc-01",
      Tags: [{ Key: AWS_ISOLATION_GROUP_TAG_KEY, Value: AWS_ISOLATION_GROUP_TAG_VALUE }],
    },
  };
}

function eniArn(region: string, id: string): string {
  return `arn:aws:ec2:${region}:${AWS_MOCK_ACCOUNT}:network-interface/${id}`;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("AwsClient.listNetworkInterfaces", () => {
  it("reads the attached interfaces of every Region, page by page", async () => {
    const { mock, client } = setup({
      pageSize: 2,
      networkInterfaces: [
        eni("eu-west-1", "eni-e1", {
          Attachment: attached("i-e1", 0),
          TagSet: [{ Key: "Name", Value: "web-primary" }],
          PrivateIpAddress: "10.0.0.5",
          Association: { PublicIp: "54.1.2.3" },
          Ipv6Addresses: [{ Ipv6Address: "2001:DB8::1" }],
        }),
        eni("eu-west-1", "eni-e2", { Attachment: attached("i-e1", 1) }),
        eni("eu-west-1", "eni-e3", { Attachment: attached("i-e2", 0) }),
        eni("us-east-1", "eni-u1", { Attachment: attached("i-u1", 0) }),
      ],
    });
    const interfaces = await client.listNetworkInterfaces();

    expect(interfaces.map((item) => item.id).sort()).toEqual([
      eniArn("eu-west-1", "eni-e1"),
      eniArn("eu-west-1", "eni-e2"),
      eniArn("eu-west-1", "eni-e3"),
      eniArn("us-east-1", "eni-u1"),
    ]);
    expect(interfaces.find((item) => item.id === eniArn("eu-west-1", "eni-e1"))).toEqual({
      id: eniArn("eu-west-1", "eni-e1"),
      name: "web-primary",
      vmProviderId: awsInstanceArn("eu-west-1", AWS_MOCK_ACCOUNT, "i-e1"),
      mac: "0a:1b:2c:3d:4e:5f",
      ipAddresses: ["10.0.0.5", "54.1.2.3", "2001:db8::1"],
      connectionState: "Connected",
      disconnectMethod: "block",
      subnetId: `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:subnet/subnet-01`,
      vpcId: `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:vpc/vpc-01`,
    });
    // Without a Name tag the interface id is the name.
    expect(interfaces.find((item) => item.id === eniArn("us-east-1", "eni-u1"))?.name).toBe(
      "eni-u1",
    );

    const requests = mock.requestsOf("DescribeNetworkInterfaces");
    expect(requests.every((request) => request.input.MaxResults === 1000)).toBe(true);
    const euTokens = requests
      .filter((request) => request.region === "eu-west-1")
      .map((request) => request.input.NextToken);
    expect(euTokens).toEqual([undefined, "2"]);
    expect(requests.filter((request) => request.region === "us-east-1")).toHaveLength(1);
  });

  it("reports a detached interface with the record for the recorded instance and leaves one without the record out", async () => {
    const { client } = setup({
      networkInterfaces: [
        eni("eu-west-1", "eni-recorded", {
          Status: "available",
          TagSet: awsInterfaceRecordTags({
            method: "detach",
            instanceId: "i-0abc",
            deviceIndex: 1,
          }),
        }),
        eni("eu-west-1", "eni-loose", {
          Status: "available",
          TagSet: [{ Key: "Name", Value: "spare" }],
        }),
      ],
    });
    const interfaces = await client.listNetworkInterfaces();

    expect(interfaces).toHaveLength(1);
    expect(interfaces[0]).toMatchObject({
      id: eniArn("eu-west-1", "eni-recorded"),
      vmProviderId: awsInstanceArn("eu-west-1", AWS_MOCK_ACCOUNT, "i-0abc"),
      connectionState: "Disconnected",
      disconnectMethod: "detach",
    });
  });

  it("gives block for device index 0 and detach for every other device index", async () => {
    const { client } = setup({
      networkInterfaces: [
        eni("eu-west-1", "eni-0", { Attachment: attached("i-01", 0) }),
        eni("eu-west-1", "eni-1", { Attachment: attached("i-01", 1) }),
        eni("eu-west-1", "eni-2", { Attachment: attached("i-01", 2) }),
      ],
    });
    const interfaces = await client.listNetworkInterfaces();
    const methods = Object.fromEntries(
      interfaces.map((item) => [item.name, item.disconnectMethod]),
    );

    expect(methods).toEqual({ "eni-0": "block", "eni-1": "detach", "eni-2": "detach" });
  });

  it("gives Disconnected where the isolation group is the only security group and Connected beside other groups", async () => {
    const { mock, client } = setup({
      securityGroups: [
        isolationGroup("eu-west-1", "sg-iso"),
        { region: "eu-west-1", securityGroup: { GroupId: "sg-web", VpcId: "vpc-01" } },
      ],
      networkInterfaces: [
        eni("eu-west-1", "eni-only", {
          Attachment: attached("i-01", 0),
          Groups: [{ GroupId: "sg-iso" }],
        }),
        eni("eu-west-1", "eni-beside", {
          Attachment: attached("i-02", 0),
          Groups: [{ GroupId: "sg-iso" }, { GroupId: "sg-web" }],
        }),
        eni("eu-west-1", "eni-other", {
          Attachment: attached("i-03", 0),
          Groups: [{ GroupId: "sg-web" }],
        }),
      ],
    });
    const interfaces = await client.listNetworkInterfaces();
    const states = Object.fromEntries(interfaces.map((item) => [item.name, item.connectionState]));

    expect(states).toEqual({
      "eni-only": "Disconnected",
      "eni-beside": "Connected",
      "eni-other": "Connected",
    });
    const groupRequests = mock.requestsOf("DescribeSecurityGroups");
    expect(groupRequests.map((request) => request.input.Filters)).toEqual([
      [{ Name: "tag-key", Values: [AWS_ISOLATION_GROUP_TAG_KEY] }],
    ]);
  });

  it("gives a shared subnet's ARN, and the interface's own account where DescribeSubnets is refused", async () => {
    const world = {
      subnets: [
        {
          region: "eu-west-1",
          subnet: {
            SubnetId: "subnet-01",
            VpcId: "vpc-01",
            OwnerId: SHARED_ACCOUNT,
            SubnetArn: `arn:aws:ec2:eu-west-1:${SHARED_ACCOUNT}:subnet/subnet-01`,
          } satisfies Subnet,
        },
      ],
      networkInterfaces: [eni("eu-west-1", "eni-01", { Attachment: attached("i-01", 0) })],
    };
    const shared = await setup(world).client.listNetworkInterfaces();
    expect(shared[0]).toMatchObject({
      subnetId: `arn:aws:ec2:eu-west-1:${SHARED_ACCOUNT}:subnet/subnet-01`,
      vpcId: `arn:aws:ec2:eu-west-1:${SHARED_ACCOUNT}:vpc/vpc-01`,
    });

    const refused = await setup({
      ...world,
      refuse: refuseOperations(["DescribeSubnets"]),
    }).client.listNetworkInterfaces();
    expect(refused[0]).toMatchObject({
      subnetId: `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:subnet/subnet-01`,
      vpcId: `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:vpc/vpc-01`,
    });
  });

  it("rejects a refused DescribeNetworkInterfaces with an error classified as a refused read", async () => {
    const { client } = setup({
      refuse: refuseOperations(["DescribeNetworkInterfaces"], ["us-east-1"]),
      networkInterfaces: [
        eni("eu-west-1", "eni-e1", { Attachment: attached("i-e1", 0) }),
        eni("us-east-1", "eni-u1", { Attachment: attached("i-u1", 0) }),
      ],
    });
    const error = await rejection(client.listNetworkInterfaces());

    expect(error).toBeInstanceOf(AwsRequestError);
    const classified = client.classifyReadError(error);
    expect(classified).toEqual({
      outcome: "refused",
      region: "us-east-1",
      problem:
        "AWS refused the EC2 request DescribeNetworkInterfaces in us-east-1 for lack of permission",
    });
    expect(JSON.stringify(classified)).not.toContain(AWS_MOCK_SECRET);
    expect((error as Error).message).not.toContain(AWS_MOCK_SECRET);
  });
});

describe("AwsClient.listNetworks", () => {
  it("gives each subnet with its zone and each VPC, by ARN, with the Name tag or id as name", async () => {
    const { client } = setup({
      subnets: [
        {
          region: "eu-west-1",
          subnet: {
            SubnetId: "subnet-01",
            VpcId: "vpc-01",
            OwnerId: AWS_MOCK_ACCOUNT,
            SubnetArn: `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:subnet/subnet-01`,
            AvailabilityZone: "eu-west-1a",
            Tags: [{ Key: "Name", Value: "app-a" }],
          } satisfies Subnet,
        },
        {
          region: "us-east-1",
          subnet: {
            SubnetId: "subnet-02",
            VpcId: "vpc-02",
            OwnerId: AWS_MOCK_ACCOUNT,
            AvailabilityZone: "us-east-1b",
          } satisfies Subnet,
        },
      ],
      vpcs: [
        {
          region: "eu-west-1",
          vpc: {
            VpcId: "vpc-01",
            OwnerId: AWS_MOCK_ACCOUNT,
            Tags: [{ Key: "Name", Value: "main" }],
          } satisfies Vpc,
        },
        { region: "us-east-1", vpc: { VpcId: "vpc-02", OwnerId: AWS_MOCK_ACCOUNT } satisfies Vpc },
      ],
    });
    const networks = await client.listNetworks();

    expect([...networks].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      {
        id: `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:subnet/subnet-01`,
        name: "app-a",
        region: "eu-west-1",
        zone: "eu-west-1a",
        kind: "subnet",
        virtualNetworkId: `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:vpc/vpc-01`,
      },
      {
        id: `arn:aws:ec2:eu-west-1:${AWS_MOCK_ACCOUNT}:vpc/vpc-01`,
        name: "main",
        region: "eu-west-1",
        kind: "virtual network",
      },
      {
        id: `arn:aws:ec2:us-east-1:${AWS_MOCK_ACCOUNT}:subnet/subnet-02`,
        name: "subnet-02",
        region: "us-east-1",
        zone: "us-east-1b",
        kind: "subnet",
        virtualNetworkId: `arn:aws:ec2:us-east-1:${AWS_MOCK_ACCOUNT}:vpc/vpc-02`,
      },
      {
        id: `arn:aws:ec2:us-east-1:${AWS_MOCK_ACCOUNT}:vpc/vpc-02`,
        name: "vpc-02",
        region: "us-east-1",
        kind: "virtual network",
      },
    ]);
  });

  it("gives each subnet the VPC ARN of the subnet's owner, no virtualNetworkId on a VPC, and sends no request beyond the lists", async () => {
    const { mock, client } = setup({
      subnets: [
        {
          region: "eu-west-1",
          subnet: {
            SubnetId: "subnet-shared",
            VpcId: "vpc-shared",
            OwnerId: SHARED_ACCOUNT,
            AvailabilityZone: "eu-west-1a",
          } satisfies Subnet,
        },
      ],
      vpcs: [
        { region: "eu-west-1", vpc: { VpcId: "vpc-01", OwnerId: AWS_MOCK_ACCOUNT } satisfies Vpc },
      ],
    });
    const networks = await client.listNetworks();

    const subnet = networks.find((network) => network.kind === "subnet");
    expect(subnet?.virtualNetworkId).toBe(`arn:aws:ec2:eu-west-1:${SHARED_ACCOUNT}:vpc/vpc-shared`);
    const vpcs = networks.filter((network) => network.kind === "virtual network");
    expect(vpcs).toHaveLength(1);
    for (const vpc of vpcs) {
      expect(vpc).not.toHaveProperty("virtualNetworkId");
    }

    const operations = new Set(mock.requests.map((request) => request.operation));
    expect([...operations].sort()).toEqual(["DescribeRegions", "DescribeSubnets", "DescribeVpcs"]);
    expect(mock.requestsOf("DescribeRegions")).toHaveLength(1);
    const regionCount = new Set(mock.requestsOf("DescribeSubnets").map((r) => r.region)).size;
    expect(mock.requestsOf("DescribeSubnets")).toHaveLength(regionCount);
    expect(mock.requestsOf("DescribeVpcs")).toHaveLength(regionCount);
  });
});
