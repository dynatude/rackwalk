// Sanity checks of the provider test support (administration task 7.9): the AWS and Azure fakes
// serve an instance set to the real `AwsClient` and `AzureClient`, refuse chosen requests, fail
// authentication, and record every request, and the arbitraries give the cases that Properties 10
// to 17 rely on. The properties themselves (tasks 7.10 to 7.17) are not here.
import type { ItemKey, ProviderId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AwsClient } from "../src/adapters/aws/client.js";
import { AzureClient } from "../src/adapters/azure/client.js";
import type { CredentialSource } from "../src/adapters/factory.js";
import { SecretValue } from "../src/config/secrets.js";
import {
  arbPermissionAnswers,
  arbProviderInstances,
  arbReadOutcomes,
  azureInstanceId,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import { AWS_MOCK_SECRET, mockAwsSdk, refuseOperations } from "./support/mock-aws-client.js";
import {
  AZURE_MOCK_SECRET,
  AZURE_MOCK_SUBSCRIPTION,
  mockAzureApis,
  refuseApis,
} from "./support/mock-azure-client.js";

function source(values: Record<string, string>): CredentialSource {
  const held = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, new SecretValue(value)]),
  );
  return { current: () => held };
}

const AWS_KEY = source({ accessKeyId: "AKIA-read", secretAccessKey: "read-secret" });
const AZURE_SP = source({
  tenantId: "tenant",
  clientId: "client",
  clientSecret: "sp-secret",
  subscriptionId: AZURE_MOCK_SUBSCRIPTION,
});

const SAMPLE = fc.sample(arbProviderInstances({ minLength: 1 }), { numRuns: 200, seed: 7_009 });
const ALL = SAMPLE.flat();

describe("mockAwsSdk", () => {
  it("serves every instance of a generated set through AwsClient, in pages", async () => {
    for (const instances of SAMPLE.slice(0, 20)) {
      const mock = mockAwsSdk({ instances: toAwsMockInstances(instances), pageSize: 2 });
      const client = new AwsClient({ credentials: AWS_KEY, sdk: mock.sdk });
      const regions = await client.regions();
      expect(regions).toEqual([...new Set(instances.map((entry) => entry.region))].sort());
      const read = (await Promise.all(regions.map((region) => client.instances(region)))).flat();
      expect(read.map((entry) => entry.instanceId).sort()).toEqual(
        instances.map((entry) => entry.aws.instanceId).sort(),
      );
      for (const entry of instances) {
        const got = read.find((candidate) => candidate.instanceId === entry.aws.instanceId);
        expect(got).toMatchObject({
          region: entry.region,
          zone: entry.zone?.aws,
          stateName: entry.aws.stateName,
          stateReasonCode: entry.aws.stateReasonCode,
          hibernationConfigured: entry.hibernationEnabled,
        });
      }
      expect(
        mock.requests.every((request) => request.credentials?.accessKeyId === "AKIA-read"),
      ).toBe(true);
    }
  });

  it("refuses the chosen requests, fails authentication, and records every request", async () => {
    const instances = toAwsMockInstances(ALL.slice(0, 3));
    const mock = mockAwsSdk({
      instances,
      refuse: refuseOperations(["DescribeInstances"], [instances[0]?.region ?? ""]),
    });
    const client = new AwsClient({ credentials: AWS_KEY, sdk: mock.sdk });
    const error = await client.instances(instances[0]?.region ?? "").catch((e: unknown) => e);
    const refused = client.classifyReadError(error);
    expect(refused).toMatchObject({ outcome: "refused", region: instances[0]?.region });
    expect(JSON.stringify(refused)).not.toContain(AWS_MOCK_SECRET);
    expect(mock.requestsOf("DescribeInstances")).toHaveLength(1);

    mock.world.failAuthentication = true;
    expect((await client.authenticate()).outcome).toBe("authentication-error");
    expect(mock.requests.map((request) => request.operation)).toEqual([
      "DescribeInstances",
      "DescribeRegions",
    ]);
  });

  it("assumes a roleArn through the fake STS and refuses it on request", async () => {
    const mock = mockAwsSdk({ instances: [] });
    const roleArn = "arn:aws:iam::123456789012:role/reader";
    const client = new AwsClient({ credentials: source({ roleArn }), sdk: mock.sdk });
    expect(await client.authenticate()).toEqual({ outcome: "ok" });
    expect(mock.requestsOf("AssumeRole")[0]?.input.RoleArn).toBe(roleArn);

    const refusing = mockAwsSdk({ instances: [], refuse: refuseOperations(["AssumeRole"]) });
    const other = new AwsClient({ credentials: source({ roleArn }), sdk: refusing.sdk });
    expect((await other.authenticate()).outcome).toBe("authentication-error");
  });
});

describe("mockAzureApis", () => {
  it("serves every virtual machine of a generated set through AzureClient", async () => {
    for (const instances of SAMPLE.slice(0, 20)) {
      const world = toAzureMockWorld(instances);
      const mock = mockAzureApis(world);
      const client = new AzureClient({ credentials: AZURE_SP, createApis: mock.createApis });
      const byLocation = await client.listVirtualMachines();
      const statuses = await client.listAvailabilityStatuses();
      expect([...byLocation.keys()].sort()).toEqual(
        [...new Set(instances.map((entry) => entry.region))].sort(),
      );
      for (const entry of instances) {
        const vm = byLocation.get(entry.region)?.find((record) => record.name === entry.azure.name);
        expect(vm).toMatchObject({
          zone: entry.zone?.azure,
          hibernationEnabled: entry.hibernationEnabled,
        });
        expect(statuses.get(vm?.id.toLowerCase() ?? "")).toEqual(entry.azure.availability);
      }
      expect(mock.requestsOf("virtualMachines.listAll")[0]?.args).toEqual([{ statusOnly: "true" }]);
    }
  });

  it("reads one machine, refuses chosen requests, and fails authentication", async () => {
    const instance = ALL[0];
    if (instance === undefined) throw new Error("no instance sampled");
    const mock = mockAzureApis(toAzureMockWorld([instance]));
    const client = new AzureClient({ credentials: AZURE_SP, createApis: mock.createApis });
    const id = azureInstanceId(instance) as ProviderId;
    const one = await client.readOne("conn:vm" as ItemKey, id);
    expect(one).toMatchObject({ outcome: "ok", value: { result: "found" } });

    mock.world.refuse = refuseApis(["availabilityStatuses.listBySubscriptionId"]);
    const error = await client.listAvailabilityStatuses().catch((e: unknown) => e);
    const refused = client.classifyReadError(error);
    expect(refused?.outcome).toBe("refused");
    expect(JSON.stringify(refused)).not.toContain(AZURE_MOCK_SECRET);

    mock.world.failAuthentication = true;
    expect((await client.authenticate()).outcome).toBe("authentication-error");
    expect(mock.requests.at(-1)?.api).toBe("getToken");
    expect(mock.built[0]?.subscriptionId).toBe(AZURE_MOCK_SUBSCRIPTION);
  });
});

describe("arbProviderInstances", () => {
  it("gives sets across Regions with and without zones, hibernation, and documented values", () => {
    expect(new Set(ALL.map((entry) => entry.region)).size).toBeGreaterThan(1);
    expect(ALL.some((entry) => entry.zone === undefined)).toBe(true);
    expect(ALL.some((entry) => entry.zone !== undefined)).toBe(true);
    expect(ALL.some((entry) => entry.hibernationEnabled)).toBe(true);
    expect(ALL.some((entry) => !entry.hibernationEnabled)).toBe(true);
    expect(ALL.some((entry) => entry.aws.stateName === "terminated")).toBe(true);
    expect(ALL.some((entry) => entry.aws.stateName === undefined)).toBe(true);
    expect(ALL.some((entry) => entry.azure.powerStateCode === "PowerState/deallocated")).toBe(true);
    expect(ALL.some((entry) => entry.azure.availability === undefined)).toBe(true);
    for (const instances of SAMPLE) {
      const ids = instances.map((entry) => entry.aws.instanceId);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe("arbReadOutcomes and arbPermissionAnswers", () => {
  it("give readable and refused kinds, with and without a Region", () => {
    const outcomes = fc.sample(arbReadOutcomes(), { numRuns: 200, seed: 7_016 }).flat();
    expect(outcomes.some((entry) => entry.outcome === "readable")).toBe(true);
    expect(outcomes.some((entry) => entry.outcome === "refused" && "region" in entry)).toBe(true);
    expect(outcomes.some((entry) => entry.outcome === "refused" && !("region" in entry))).toBe(
      true,
    );
  });

  it("give all-permitted, refused, no-answer, empty, and absent checks", () => {
    const answers = fc.sample(arbPermissionAnswers(), { numRuns: 300, seed: 7_017 });
    expect(answers).toContain(undefined);
    expect(answers.some((list) => list?.length === 0)).toBe(true);
    expect(
      answers.some(
        (list) => list !== undefined && list.length > 0 && list.every((a) => a === "Permitted"),
      ),
    ).toBe(true);
    expect(answers.some((list) => list?.includes("Refused"))).toBe(true);
    expect(answers.some((list) => list?.includes("Unknown") && !list.includes("Refused"))).toBe(
      true,
    );
  });
});
