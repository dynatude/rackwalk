// Unit tests of `AwsClient.listResources()` and the per-service error classification
// (generic-resources design.md, design choices 7 and 8; Req 4.1, 4.3, 4.5, 4.6).
import type { Instance } from "@aws-sdk/client-ec2";
import type { Resource } from "@aws-sdk/client-resource-explorer-2";
import { describe, expect, it } from "vitest";
import {
  AWS_MOCK_ACCOUNT,
  AWS_MOCK_SECRET,
  type AwsMockRequest,
  type AwsMockWorld,
  ec2Error,
  mockAwsSdk,
  resourceExplorerError,
} from "../../../test/support/mock-aws-client.js";
import { SecretValue } from "../../config/secrets.js";
import type { CredentialSource } from "../factory.js";
import { AwsClient, AwsRequestError, awsInstanceArn, providerResourceOf } from "./client.js";

const KEY: CredentialSource = {
  current: () => ({
    accessKeyId: new SecretValue("AKIA-read"),
    secretAccessKey: new SecretValue("read-secret"),
  }),
};

function instance(region: string, id: string, tags: Instance["Tags"] = []) {
  return { region, instance: { InstanceId: id, Tags: tags } satisfies Instance };
}

function bucket(region: string, name: string): { region: string; resource: Resource } {
  return {
    region,
    resource: {
      Arn: `arn:aws:s3:::${name}`,
      ResourceType: "s3:bucket",
      Region: region,
      Properties: [{ Name: "tags", Data: [{ Key: "team", Value: "storage" }] }],
    },
  };
}

function setup(world: AwsMockWorld) {
  const mock = mockAwsSdk(world);
  return { mock, client: new AwsClient({ credentials: KEY, sdk: mock.sdk }) };
}

function explorerRequests(requests: readonly AwsMockRequest[], operation: string) {
  return requests.filter(
    (request) => request.service === "resource-explorer" && request.operation === operation,
  );
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("AwsClient.listResources", () => {
  it("by default reads each indexed Region and lists the instances under ec2:instance", async () => {
    const { mock, client } = setup({
      instances: [
        instance("eu-west-1", "i-01", [{ Key: "Name", Value: "web" }]),
        instance("us-east-1", "i-02"),
      ],
    });
    const list = await client.listResources();

    expect(list.incompleteRegions).toEqual([]);
    expect(list.resources).toEqual([
      {
        id: awsInstanceArn("eu-west-1", AWS_MOCK_ACCOUNT, "i-01"),
        providerType: "ec2:instance",
        region: "eu-west-1",
        tags: { Name: "web" },
      },
      {
        id: awsInstanceArn("us-east-1", AWS_MOCK_ACCOUNT, "i-02"),
        providerType: "ec2:instance",
        region: "us-east-1",
        tags: {},
      },
    ]);
    const indexes = explorerRequests(mock.requests, "ListIndexes");
    expect(indexes.map((request) => [request.region, request.input.MaxResults])).toEqual([
      ["us-east-1", 100],
    ]);
    const lists = explorerRequests(mock.requests, "ListResources");
    expect(lists.map((request) => request.region).sort()).toEqual(["eu-west-1", "us-east-1"]);
    for (const request of lists) {
      expect(request.input.MaxResults).toBe(500);
      expect(request.input.ViewArn).toBeUndefined();
    }
  });

  it("reads only the aggregator Region, through every page, and reports Regions without an index", async () => {
    const { mock, client } = setup({
      instances: [],
      regions: ["ap-south-1", "eu-west-1", "us-east-1"],
      indexes: [
        { region: "eu-west-1", type: "LOCAL" },
        { region: "us-east-1", type: "AGGREGATOR" },
      ],
      resources: [bucket("eu-west-1", "a"), bucket("us-east-1", "b"), bucket("us-east-1", "c")],
      pageSize: 1,
    });
    const list = await client.listResources();

    expect(list.resources.map((resource) => resource.id)).toEqual([
      "arn:aws:s3:::a",
      "arn:aws:s3:::b",
      "arn:aws:s3:::c",
    ]);
    expect(list.resources[0]?.tags).toEqual({ team: "storage" });
    const lists = explorerRequests(mock.requests, "ListResources");
    expect(lists).toHaveLength(3);
    expect(new Set(lists.map((request) => request.region))).toEqual(new Set(["us-east-1"]));
    expect(list.incompleteRegions).toEqual([
      {
        region: "ap-south-1",
        problem:
          "The account has no AWS Resource Explorer index in ap-south-1, so the list of its resources may be incomplete",
      },
    ]);
  });

  it("falls back to each indexed Region after the aggregator's refusal and marks refused Regions incomplete", async () => {
    const { client } = setup({
      instances: [],
      regions: ["eu-west-1", "us-east-1", "us-west-2"],
      indexes: [
        { region: "eu-west-1", type: "LOCAL" },
        { region: "us-east-1", type: "AGGREGATOR" },
        { region: "us-west-2", type: "LOCAL" },
      ],
      resources: [bucket("eu-west-1", "a"), bucket("us-east-1", "b"), bucket("us-west-2", "c")],
      refuse: (request) =>
        request.operation !== "ListResources"
          ? false
          : request.region === "us-east-1"
            ? "UnauthorizedException"
            : request.region === "us-west-2",
    });
    const list = await client.listResources();

    expect(list.resources.map((resource) => resource.id)).toEqual(["arn:aws:s3:::a"]);
    expect(list.incompleteRegions).toEqual([
      {
        region: "us-east-1",
        problem:
          "AWS refused the Resource Explorer request ListResources in us-east-1 for lack of permission",
      },
      {
        region: "us-west-2",
        problem:
          "AWS refused the Resource Explorer request ListResources in us-west-2 for lack of permission",
      },
    ]);
    expect(JSON.stringify(list)).not.toContain(AWS_MOCK_SECRET);
  });

  it("without an aggregator reads every indexed Region page by page and skips a Region refused with UnauthorizedException", async () => {
    const { mock, client } = setup({
      instances: [],
      regions: ["eu-west-1", "us-east-1", "us-west-2"],
      indexes: [
        { region: "eu-west-1", type: "LOCAL" },
        { region: "us-east-1", type: "LOCAL" },
        { region: "us-west-2", type: "LOCAL" },
      ],
      resources: [
        bucket("eu-west-1", "a"),
        bucket("eu-west-1", "b"),
        bucket("us-east-1", "c"),
        bucket("us-west-2", "d"),
        bucket("us-west-2", "e"),
      ],
      pageSize: 1,
      refuse: (request) =>
        request.operation === "ListResources" && request.region === "us-east-1"
          ? "UnauthorizedException"
          : false,
    });
    const list = await client.listResources();

    expect(list.resources.map((resource) => resource.id).sort()).toEqual([
      "arn:aws:s3:::a",
      "arn:aws:s3:::b",
      "arn:aws:s3:::d",
      "arn:aws:s3:::e",
    ]);
    expect(list.incompleteRegions).toEqual([
      {
        region: "us-east-1",
        problem:
          "AWS refused the Resource Explorer request ListResources in us-east-1 for lack of permission",
      },
    ]);
    const lists = explorerRequests(mock.requests, "ListResources");
    const perRegion = (region: string) => lists.filter((request) => request.region === region);
    expect(perRegion("eu-west-1")).toHaveLength(2);
    expect(perRegion("us-west-2")).toHaveLength(2);
    expect(perRegion("eu-west-1").map((request) => request.input.NextToken)).toEqual([
      undefined,
      "1",
    ]);
    for (const request of lists) {
      expect(request.input.MaxResults).toBe(500);
      expect(request.input.ViewArn).toBeUndefined();
    }
  });

  it("rejects on a refused ListIndexes and on any other ListResources error", async () => {
    const refusedIndexes = setup({
      instances: [instance("eu-west-1", "i-01")],
      refuse: (request) => request.operation === "ListIndexes",
    });
    const error = await rejection(refusedIndexes.client.listResources());
    expect(refusedIndexes.client.classifyReadError(error)).toEqual({
      outcome: "refused",
      problem: "AWS refused the Resource Explorer request ListIndexes for lack of permission",
    });

    const throttled = setup({
      instances: [instance("eu-west-1", "i-01")],
      fail: (request) =>
        request.operation === "ListResources"
          ? resourceExplorerError("ThrottlingException")
          : undefined,
    });
    const other = await rejection(throttled.client.listResources());
    expect(throttled.client.classifyReadError(other)).toEqual({
      outcome: "rate-limited",
      problem:
        "AWS throttled the Resource Explorer request ListResources in eu-west-1 (ThrottlingException)",
    });
  });
});

describe("AwsRequestError classification per service", () => {
  const client = new AwsClient({ credentials: KEY, sdk: mockAwsSdk().sdk });
  const outcome = (service: "EC2" | "Resource Explorer", cause: unknown) =>
    client.classifyReadError(new AwsRequestError("Op", "eu-west-1", cause, service))?.outcome;

  it("keys the refused codes on the service and keeps authentication and rate-limit codes for both", () => {
    expect(outcome("EC2", ec2Error("UnauthorizedOperation"))).toBe("refused");
    expect(outcome("EC2", ec2Error("AccessDeniedException"))).toBe("provider-error");
    expect(outcome("EC2", ec2Error("UnauthorizedException"))).toBe("provider-error");
    expect(outcome("Resource Explorer", resourceExplorerError("AccessDeniedException"))).toBe(
      "refused",
    );
    expect(outcome("Resource Explorer", resourceExplorerError("UnauthorizedException"))).toBe(
      "refused",
    );
    expect(outcome("Resource Explorer", resourceExplorerError("UnauthorizedOperation"))).toBe(
      "provider-error",
    );
    for (const service of ["EC2", "Resource Explorer"] as const) {
      expect(outcome(service, ec2Error("UnrecognizedClientException"))).toBe(
        "authentication-error",
      );
      expect(outcome(service, ec2Error("ThrottlingException"))).toBe("rate-limited");
      expect(outcome(service, ec2Error("InternalServerException"))).toBe("provider-error");
    }
  });

  it("names the service in the message and keeps the SDK message out", () => {
    const error = new AwsRequestError(
      "ListResources",
      "eu-west-1",
      resourceExplorerError("ValidationException"),
      "Resource Explorer",
    );
    expect(error.message).toBe("The Resource Explorer request ListResources in eu-west-1 failed");
    expect(new AwsRequestError("DescribeRegions", undefined, undefined).service).toBe("EC2");
    const classified = client.classifyReadError(error);
    expect(classified?.problem).toBe(
      "AWS answered the Resource Explorer request ListResources in eu-west-1 with ValidationException",
    );
    expect(classified?.problem).not.toContain(AWS_MOCK_SECRET);
  });

  it("names the service in every problem text and never carries the SDK message", () => {
    const codes = [
      "AccessDeniedException",
      "UnauthorizedException",
      "UnauthorizedOperation",
      "UnrecognizedClientException",
      "ThrottlingException",
      "InternalServerException",
    ];
    for (const code of codes) {
      for (const [service, cause] of [
        ["EC2", ec2Error(code)],
        ["Resource Explorer", resourceExplorerError(code)],
      ] as const) {
        const problem = client.classifyReadError(
          new AwsRequestError("Op", "eu-west-1", cause, service),
        )?.problem;
        expect(problem, `${service} ${code}`).toContain(service);
        expect(problem, `${service} ${code}`).not.toContain(AWS_MOCK_SECRET);
      }
    }
  });
});

describe("providerResourceOf", () => {
  it("leaves out an empty Region, defaults the tags to {}, and skips resources without ARN or type", () => {
    expect(
      providerResourceOf({ Arn: "arn:aws:iam::1:role/r", ResourceType: "iam:role", Region: "" }),
    ).toEqual({
      id: "arn:aws:iam::1:role/r",
      providerType: "iam:role",
      tags: {},
    });
    expect(providerResourceOf({ ResourceType: "iam:role" })).toBeUndefined();
    expect(providerResourceOf({ Arn: "arn:aws:iam::1:role/r" })).toBeUndefined();
  });
});
