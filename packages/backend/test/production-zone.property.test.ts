// Property 11: Availability_Zone defaulting (administration design.md; task 7.11).
// For all provider instances, the Availability_Zone that the Production_Adapter reports is the
// provider's zone of the instance where it has one, and otherwise one Availability_Zone named
// after the instance's Region. Checked through both VM readers, over the mock SDKs, and through
// `zoneOrRegion` directly.
//
// **Validates: Requirements 2.5**
import type { ComputeItems, RawEntity, RawVm } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AwsClient } from "../src/adapters/aws/client.js";
import { readAwsVms } from "../src/adapters/aws/compute-provider.js";
import { awsInstanceIsVm } from "../src/adapters/aws/power-state.js";
import { AzureClient } from "../src/adapters/azure/client.js";
import { readAzureVms } from "../src/adapters/azure/compute-provider.js";
import type { CredentialSource } from "../src/adapters/factory.js";
import { zoneOrRegion } from "../src/adapters/production-adapter.js";
import { SecretValue } from "../src/config/secrets.js";
import {
  arbProviderInstances,
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import { mockAwsSdk } from "./support/mock-aws-client.js";
import { AZURE_MOCK_SUBSCRIPTION, mockAzureApis } from "./support/mock-azure-client.js";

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

const EMPTY: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

/** The VMs of a reader's result, by name. */
function vmsByName(entities: readonly RawEntity[] | undefined): Map<string, RawVm> {
  return new Map((entities ?? []).map((entity) => [entity.name, entity as RawVm]));
}

/** The Availability_Zone that Property 11 expects for an instance. */
function expectedZone(entry: ProviderInstance, provider: "aws" | "azure"): string {
  return entry.zone === undefined ? entry.region : entry.zone[provider];
}

describe("Property 11: Availability_Zone defaulting", () => {
  it("zoneOrRegion gives the provider's zone where it has one, else the Region", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.option(fc.string(), { nil: undefined }),
        fc.boolean(),
        (region, zone, asNull) => {
          const given = zone === undefined && asNull ? null : zone;
          const expected = given === undefined || given === null || given === "" ? region : given;
          expect(zoneOrRegion(region, given)).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("readAwsVms reports each VM in its zone, or in one zone named after its Region", async () => {
    await fc.assert(
      fc.asyncProperty(arbProviderInstances(), async (instances) => {
        const mock = mockAwsSdk({ instances: toAwsMockInstances(instances) });
        const client = new AwsClient({ credentials: AWS_KEY, sdk: mock.sdk });
        const { entities } = await readAwsVms({ client, compute: EMPTY });
        const byName = vmsByName(entities);
        const vms = instances.filter((entry) => awsInstanceIsVm(entry.aws.stateName));
        expect(byName.size).toBe(vms.length);
        for (const entry of vms) {
          const vm = byName.get(entry.aws.instanceId);
          expect(vm?.region).toBe(entry.region);
          expect(vm?.availabilityZone).toBe(expectedZone(entry, "aws"));
        }
      }),
      { numRuns: 100 },
    );
  });

  it("readAzureVms reports each VM in its zone, or in one zone named after its Region", async () => {
    await fc.assert(
      fc.asyncProperty(arbProviderInstances(), async (instances) => {
        const mock = mockAzureApis(toAzureMockWorld(instances));
        const client = new AzureClient({ credentials: AZURE_SP, createApis: mock.createApis });
        const { entities } = await readAzureVms({ client, compute: EMPTY });
        const byName = vmsByName(entities);
        expect(byName.size).toBe(instances.length);
        for (const entry of instances) {
          const vm = byName.get(entry.azure.name);
          expect(vm?.region).toBe(entry.region);
          expect(vm?.availabilityZone).toBe(expectedZone(entry, "azure"));
        }
      }),
      { numRuns: 100 },
    );
  });
});
