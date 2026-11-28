// Feature: administration, Property 16: A refused read leaves out only its kind and records the gap.
// For all sets of readable and refused kinds, the Inventory that a Production_Adapter assembles
// holds every item of every readable kind, no item that only a refused request would give, and
// completes without a failure, and the report carries exactly one incomplete-data record per
// refused kind, naming the kind and, where the refused request reads one Region, that Region.
//
// **Validates: Requirements 2.25**
//
// Each case draws the adapter type (`aws` or `azure`), a set of kinds of `arbReadOutcomes`, and,
// per kind, whether its reader runs in the first stage (beside the Compute_Extension's VM reader)
// or the second. Each kind has its own reader. A readable reader gives its items; a refused reader
// throws the error that the provider's SDK gives for lack of permission, as the real client sees
// it: for AWS an `AwsRequestError` around the EC2 error `UnauthorizedOperation`, naming the Region
// of the request where it reads one, and for Azure the ARM error `AuthorizationFailed` of
// `mock-azure-client.ts`. The real `AwsClient` and `AzureClient` classify the errors. ARM answers
// carry no Region, so an Azure record names none. Both error messages carry a mock secret, which
// no record may hold.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type KindName,
  type ProductionAdapterType,
  type ProviderId,
  type ProviderKindReader,
  type RawEntity,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbReadOutcomes, type ReadOutcome } from "../../test/support/arb/provider.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { AWS_MOCK_SECRET, ec2Error, mockAwsSdk } from "../../test/support/mock-aws-client.js";
import {
  AZURE_MOCK_SECRET,
  AZURE_MOCK_SUBSCRIPTION,
  armError,
  mockAzureApis,
} from "../../test/support/mock-azure-client.js";
import { SecretValue } from "../config/secrets.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import { AwsClient, AwsRequestError } from "./aws/client.js";
import { AzureClient } from "./azure/client.js";
import type { CredentialSource } from "./factory.js";
import { ProductionAdapter, type ProviderClient } from "./production-adapter.js";
import type { ExtensionProviderSupport } from "./provider-support.js";

const ITEM_REGION = "eu-west-1";
const SIGN_IN = { method: "provider", displayName: "Test sign-in" } as const;

const REGISTRY: ExtensionRegistry = (() => {
  const built = buildExtensionRegistry({}, [computeExtension]);
  if (!built.ok) {
    throw new Error(built.faults.map((fault) => fault.message).join("\n"));
  }
  return built.registry;
})();

function credentialSource(values: Record<string, string>): CredentialSource {
  const held = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, new SecretValue(value)]),
  );
  return { current: () => held };
}

function clientOf(adapterType: ProductionAdapterType): ProviderClient {
  return adapterType === "aws"
    ? new AwsClient({
        credentials: credentialSource({
          accessKeyId: "AKIA-property-16",
          secretAccessKey: "property-16-secret",
        }),
        sdk: mockAwsSdk().sdk,
      })
    : new AzureClient({
        credentials: credentialSource({
          tenantId: "tenant",
          clientId: "client",
          clientSecret: "property-16-secret",
          subscriptionId: AZURE_MOCK_SUBSCRIPTION,
        }),
        createApis: mockAzureApis().createApis,
      });
}

/** The provider's error for a request refused for lack of permission, as the client sees it. */
function refusedError(adapterType: ProductionAdapterType, region: string | undefined): unknown {
  return adapterType === "aws"
    ? new AwsRequestError("DescribeTestItems", region, ec2Error("UnauthorizedOperation"))
    : armError(403, "AuthorizationFailed");
}

function entity(kind: KindName, providerId: string): RawEntity {
  return {
    providerId: providerId as ProviderId,
    kind,
    name: providerId,
    region: ITEM_REGION,
    healthSignals: [],
    fields: {},
  };
}

/** The items that the reader of a kind gives, or would give were it not refused. */
function itemsOf(outcome: ReadOutcome): RawEntity[] {
  const count = outcome.outcome === "readable" ? outcome.itemCount : 2;
  return Array.from({ length: count }, (_, index) =>
    entity(outcome.kind, `${outcome.kind}-item-${index}`),
  );
}

function readerOf(
  adapterType: ProductionAdapterType,
  outcome: ReadOutcome,
): ProviderKindReader<unknown> {
  return {
    kinds: [outcome.kind],
    read: () =>
      outcome.outcome === "readable"
        ? Promise.resolve({ entities: itemsOf(outcome) })
        : Promise.reject(refusedError(adapterType, outcome.region)),
  };
}

const VM: RawEntity = {
  ...entity(COMPUTE_KINDS.vm, "i-property-16"),
  availabilityZone: `${ITEM_REGION}a`,
  fields: {
    powerState: "Running",
    vcpuCount: 1,
    memoryBytes: 1,
    ipAddresses: [],
    lastPowerChange: 0,
  },
};

function adapterOf(
  adapterType: ProductionAdapterType,
  outcomes: readonly ReadOutcome[],
  firstStage: readonly boolean[],
): ProductionAdapter {
  const inStage = (first: boolean) =>
    outcomes
      .filter((_, index) => (firstStage[index] ?? false) === first)
      .map((outcome) => readerOf(adapterType, outcome));
  const supports: ExtensionProviderSupport[] = [
    {
      extension: COMPUTE_EXTENSION_NAME,
      support: {
        readers: [
          { kinds: [COMPUTE_KINDS.vm], read: () => Promise.resolve({ entities: [VM] }) },
          ...inStage(true),
        ],
        operations: [],
      },
    },
    { extension: "Refused_Read_Test", support: { readers: inStage(false), operations: [] } },
  ];
  const { runtime } = fakeAdapterRuntime(1_000);
  return new ProductionAdapter({
    connection: { id: `${adapterType}-property-16` as ConnectionId, excludedResourceTypes: [] },
    context: { registry: REGISTRY, runtime, capabilitySet: [], providerSupports: supports },
    client: clientOf(adapterType),
    cloudSignIn: SIGN_IN,
  });
}

describe("Property 16: A refused read leaves out only its kind and records the gap", () => {
  it("holds for every set of readable and refused kinds", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<ProductionAdapterType>("aws", "azure"),
        arbReadOutcomes(),
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        async (adapterType, outcomes, firstStage) => {
          const adapter = adapterOf(adapterType, outcomes, firstStage);
          const result = await adapter.retrieveInventory();

          // Completes without a failure.
          if (result.outcome !== "ok") {
            throw new Error(`expected ok, got ${result.outcome}: ${result.problem}`);
          }
          const inventory = result.value;
          const ids = inventory.entities.map((item) => item.providerId);

          // Every item of every readable kind, and the VM, which no refusal touches.
          const readable = outcomes.filter((outcome) => outcome.outcome === "readable");
          const expected = [VM.providerId, ...readable.flatMap(itemsOf).map((i) => i.providerId)];
          expect([...ids].sort()).toEqual([...expected].sort());

          // No item that only a refused request would give.
          const refused = outcomes.filter((outcome) => outcome.outcome === "refused");
          const refusedKinds = new Set(refused.map((outcome) => outcome.kind));
          expect(inventory.entities.some((item) => refusedKinds.has(item.kind))).toBe(false);

          // Exactly one record per refused kind, with the kind and the Region of the request.
          expect(inventory.incompleteReads).toHaveLength(refused.length);
          for (const outcome of refused) {
            const records = inventory.incompleteReads.filter(
              (record) => record.kind === outcome.kind,
            );
            expect(records).toHaveLength(1);
            const region = adapterType === "aws" ? outcome.region : undefined;
            expect(records[0]?.region).toBe(region);
            expect(records[0]?.problem).toEqual(expect.any(String));
          }
          const text = JSON.stringify(inventory.incompleteReads);
          expect(text).not.toContain(AWS_MOCK_SECRET);
          expect(text).not.toContain(AZURE_MOCK_SECRET);
        },
      ),
      { numRuns: 100 },
    );
  });
});
