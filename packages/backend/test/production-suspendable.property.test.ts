// Property 14: A VM is suspendable exactly when hibernation is enabled (administration design.md;
// task 7.14). For all provider instances, the Production_Adapter reports the VM as a VM that can
// be suspended exactly when the provider reports hibernation as enabled for it. Checked through
// both VM readers, over the mock SDKs.
//
// **Validates: Requirements 2.14**
import type { ComputeItems, RawEntity, RawVm } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AwsClient } from "../src/adapters/aws/client.js";
import { readAwsVms } from "../src/adapters/aws/compute-provider.js";
import { awsInstanceIsVm } from "../src/adapters/aws/power-state.js";
import { AzureClient } from "../src/adapters/azure/client.js";
import { readAzureVms } from "../src/adapters/azure/compute-provider.js";
import type { CredentialSource } from "../src/adapters/factory.js";
import { SecretValue } from "../src/config/secrets.js";
import {
  arbProviderInstances,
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

describe("Property 14: A VM is suspendable exactly when hibernation is enabled", () => {
  it("readAwsVms reports canSuspend exactly where HibernationOptions.Configured is true", async () => {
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
          expect(vm?.fields.canSuspend).toBe(entry.hibernationEnabled);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("readAzureVms reports canSuspend exactly where hibernationEnabled is true", async () => {
    await fc.assert(
      fc.asyncProperty(arbProviderInstances(), async (instances) => {
        const mock = mockAzureApis(toAzureMockWorld(instances));
        const client = new AzureClient({ credentials: AZURE_SP, createApis: mock.createApis });
        const { entities } = await readAzureVms({ client, compute: EMPTY });
        const byName = vmsByName(entities);
        expect(byName.size).toBe(instances.length);
        for (const entry of instances) {
          const vm = byName.get(entry.azure.name);
          expect(vm?.fields.canSuspend).toBe(entry.hibernationEnabled);
        }
      }),
      { numRuns: 100 },
    );
  });
});
