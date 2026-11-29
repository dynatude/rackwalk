// Feature: administration, Property 10: Production_Adapter reports no Host, no Hosting_Association,
// and no Host maintenance.
// For all mocked provider instance sets and enabled Extension sets, the `RawInventory` that a
// Production_Adapter assembles holds no entity of the Host kind and no
// `pairAssociations.Hosting_Association` on any VM, and its Capability_Set excludes the `hosts`
// feature, Change_Events, and every feature to which an enabled declaration assigns no kind and no
// Operation and that the declaring Extension's Provider_Support for the adapter type does not list
// in `features`: with the AWS and Azure Compute_Extension Provider_Supports, `host-maintenance`.
// It also excludes `Enter_Maintenance` and `Exit_Maintenance`, whose Host Operations no production
// entry carries out. An empty feature that the Provider_Support lists in `features` is included,
// unless the Cloud_Connection removes it.
//
// **Validates: Requirements 2.3, 2.4, 2.11**
//
// Each case draws the adapter type (`aws` or `azure`), a provider instance set of
// `arbProviderInstances`, which the fakes of `mock-aws-client.ts` and `mock-azure-client.ts`
// serve, the enabled Extension set, and the Cloud_Connection's capability removals. The Extension
// set is the Compute_Extension alone, or the Compute_Extension and the fixture Extension with one
// added empty feature (`fixture-empty`), whose stub Provider_Support for both adapter types lists
// that feature in `features` or does not. The adapter is built through
// `productionAdapterConstructor`, with the `changeEvents` of the real AWS and Azure registrations
// and the real `AwsClient` and `AzureClient` over the fakes, so the Capability_Set comes from the
// coverage rule of `provider-support.ts` and the VMs from the Compute_Extension's VM readers.
import {
  CHANGE_EVENTS_FEATURE,
  type CloudAdapter,
  type CloudConnection,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type ExtensionModule,
  type FeatureId,
  type ProductionAdapterType,
  type ProviderSupport,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbProviderInstances,
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "../../test/support/arb/provider.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  fixtureDeclaration,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { mockAwsSdk } from "../../test/support/mock-aws-client.js";
import { AZURE_MOCK_SUBSCRIPTION, mockAzureApis } from "../../test/support/mock-azure-client.js";
import { SecretValue } from "../config/secrets.js";
import { computeExtension } from "../extensions/compute.js";
import {
  buildExtensionRegistry,
  declarationFeatures,
  type ExtensionRegistry,
} from "../extensions/registry.js";
import { AwsClient } from "./aws/client.js";
import { AWS_ADAPTER_REGISTRATION } from "./aws/registration.js";
import { AzureClient } from "./azure/client.js";
import { AZURE_ADAPTER_REGISTRATION } from "./azure/registration.js";
import type { CredentialSource } from "./factory.js";
import { ProductionAdapter } from "./production-adapter.js";
import { productionAdapterConstructor } from "./provider-support.js";

/** The empty feature that the test adds to the fixture Extension's declaration. */
const EMPTY_FEATURE = "fixture-empty" as FeatureId;

/** The Compute_Extension's features with no kind and no Operation, which no Capability_Set holds. */
const COMPUTE_EMPTY_FEATURES: readonly FeatureId[] = [COMPUTE_FEATURES.hostMaintenance];

/** The features of the Host Operations, which no AWS or Azure Provider_Support carries out. */
const COMPUTE_HOST_OPERATION_FEATURES: readonly FeatureId[] = [
  COMPUTE_FEATURES.enterMaintenance,
  COMPUTE_FEATURES.exitMaintenance,
];

/** A stub Provider_Support that reads no items and lists the empty feature or not. */
function stubSupport(listed: boolean): ProviderSupport {
  return {
    readers: [
      {
        kinds: [FIXTURE_KINDS.appliance, FIXTURE_KINDS.port, FIXTURE_KINDS.cable],
        read: () => Promise.resolve({ entities: [], components: [], links: [] }),
      },
    ],
    operations: [],
    ...(listed ? { features: [EMPTY_FEATURE] } : {}),
  };
}

/** The fixture Extension with the added empty feature and the stub Provider_Supports. */
function fixtureWithEmptyFeature(listed: boolean): ExtensionModule {
  const support = stubSupport(listed);
  return {
    ...fixtureExtension,
    declaration: {
      ...fixtureDeclaration,
      capabilityFeatures: [
        ...fixtureDeclaration.capabilityFeatures,
        { id: EMPTY_FEATURE, kinds: [], operations: [] },
      ],
    },
    providerSupports: { aws: support, azure: support },
  };
}

function registryOrThrow(result: ReturnType<typeof buildExtensionRegistry>): ExtensionRegistry {
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

type ExtensionSet = "compute" | "fixture-listed" | "fixture-unlisted";

const REGISTRIES: Readonly<Record<ExtensionSet, ExtensionRegistry>> = {
  compute: registryOrThrow(buildExtensionRegistry({}, [computeExtension])),
  "fixture-listed": registryOrThrow(
    buildExtensionRegistry({ extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } }, [
      computeExtension,
      fixtureWithEmptyFeature(true),
    ]),
  ),
  "fixture-unlisted": registryOrThrow(
    buildExtensionRegistry({ extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } }, [
      computeExtension,
      fixtureWithEmptyFeature(false),
    ]),
  ),
};

function credentialSource(values: Record<string, string>): CredentialSource {
  const held = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, new SecretValue(value)]),
  );
  return { current: () => held };
}

const AWS_CREDENTIALS = credentialSource({
  accessKeyId: "AKIA-property-10",
  secretAccessKey: "property-10-secret",
});

const AZURE_CREDENTIALS = credentialSource({
  tenantId: "tenant",
  clientId: "client",
  clientSecret: "property-10-secret",
  subscriptionId: AZURE_MOCK_SUBSCRIPTION,
});

const SIGN_IN = { method: "provider", displayName: "Test sign-in" } as const;

/** The Production_Adapter of `adapterType` over the fake that serves `instances`. */
function createAdapter(
  adapterType: ProductionAdapterType,
  instances: readonly ProviderInstance[],
  registry: ExtensionRegistry,
  capabilityRemovals: FeatureId[],
): CloudAdapter {
  const construct =
    adapterType === "aws"
      ? productionAdapterConstructor({
          ...AWS_ADAPTER_REGISTRATION,
          create: (connection, context) =>
            new ProductionAdapter({
              connection,
              context,
              client: new AwsClient({
                credentials: AWS_CREDENTIALS,
                sdk: mockAwsSdk({ instances: toAwsMockInstances(instances) }).sdk,
                clock: context.runtime.clock,
              }),
              cloudSignIn: SIGN_IN,
            }),
        })
      : productionAdapterConstructor({
          ...AZURE_ADAPTER_REGISTRATION,
          create: (connection, context) =>
            new ProductionAdapter({
              connection,
              context,
              client: new AzureClient({
                credentials: AZURE_CREDENTIALS,
                createApis: mockAzureApis(toAzureMockWorld(instances)).createApis,
                clock: context.runtime.clock,
              }),
              cloudSignIn: SIGN_IN,
            }),
        });
  const connection: CloudConnection = {
    id: `${adapterType}-property-10` as ConnectionId,
    name: adapterType,
    adapterType,
    credentials: { accessKey: { env: "PROPERTY_10_KEY" } },
    capabilityRemovals,
    excludedResourceTypes: [],
  };
  const { runtime } = fakeAdapterRuntime(1_000);
  return construct(connection, { registry, runtime });
}

/**
 * The features of the enabled declarations to which a declaration assigns no kind and no
 * Operation and that the declaring Extension's Provider_Support for the adapter type does not list.
 */
function unlistedEmptyFeatures(
  registry: ExtensionRegistry,
  adapterType: ProductionAdapterType,
): FeatureId[] {
  return registry.declarations.flatMap((declaration) => {
    const supports = declaration.module.providerSupports;
    const listed = Object.hasOwn(supports, adapterType)
      ? (supports[adapterType]?.features ?? [])
      : [];
    return declarationFeatures(declaration.declaration)
      .filter(
        (part) =>
          part.kinds.length === 0 && part.operations.length === 0 && !listed.includes(part.id),
      )
      .map((part) => part.id);
  });
}

describe("Property 10: Production_Adapter reports no Host, no Hosting_Association, and no Host maintenance", () => {
  it("holds for every provider instance set and enabled Extension set", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<ProductionAdapterType>("aws", "azure"),
        arbProviderInstances(),
        fc.constantFrom<ExtensionSet>("compute", "fixture-listed", "fixture-unlisted"),
        fc.subarray([EMPTY_FEATURE, COMPUTE_FEATURES.virtualMachines]),
        async (adapterType, instances, extensionSet, capabilityRemovals) => {
          const registry = REGISTRIES[extensionSet];
          const adapter = createAdapter(adapterType, instances, registry, capabilityRemovals);
          const capabilitySet = new Set(adapter.capabilitySet);

          // Capability_Set: no Hosts, no Change_Events, no unlisted empty feature.
          expect(capabilitySet.has(COMPUTE_FEATURES.hosts)).toBe(false);
          expect(capabilitySet.has(CHANGE_EVENTS_FEATURE)).toBe(false);
          expect(adapter.subscribeChangeEvents).toBeUndefined();
          const unlisted = unlistedEmptyFeatures(registry, adapterType);
          expect(unlisted).toEqual(expect.arrayContaining([...COMPUTE_EMPTY_FEATURES]));
          for (const feature of unlisted) {
            expect(capabilitySet.has(feature)).toBe(false);
          }
          // No production entry carries out a Host Operation, so neither feature is covered.
          for (const feature of COMPUTE_HOST_OPERATION_FEATURES) {
            expect(capabilitySet.has(feature)).toBe(false);
          }
          // The listed empty feature enters unless the Cloud_Connection removes it.
          if (extensionSet === "fixture-listed") {
            expect(capabilitySet.has(EMPTY_FEATURE)).toBe(
              !capabilityRemovals.includes(EMPTY_FEATURE),
            );
          } else {
            expect(capabilitySet.has(EMPTY_FEATURE)).toBe(false);
          }

          // Inventory: no Host and no Hosting_Association on any VM.
          const result = await adapter.retrieveInventory();
          if (result.outcome !== "ok") {
            throw new Error(`expected ok, got ${result.outcome}: ${result.problem}`);
          }
          const { entities } = result.value;
          expect(entities.some((entity) => entity.kind === COMPUTE_KINDS.host)).toBe(false);
          for (const entity of entities.filter((item) => item.kind === COMPUTE_KINDS.vm)) {
            expect(entity.pairAssociations?.[COMPUTE_KINDS.hostingAssociation]).toBeUndefined();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
