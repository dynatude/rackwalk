// Feature: administration, Property 15: Reported Regions and zones are exactly those of the
// entities.
// For all entity sets that a Production_Adapter reports, the `RawInventory`'s Regions are exactly
// the distinct Regions of the reported entities and its Availability_Zones are exactly the distinct
// zones of the reported entities, with no Region and no zone that holds no entity.
//
// **Validates: Requirements 2.24**
//
// Each case draws the adapter type (`aws` or `azure`), a provider instance set of
// `arbProviderInstances`, which the fakes of `mock-aws-client.ts` and `mock-azure-client.ts`
// serve through the real `AwsClient` and `AzureClient`, and the items of the fixture Extension's
// stub Provider_Support reader: Fixture_Appliance entities and fallback-kind resources across a
// Region pool that also holds Regions where no VM can be, each with a zone, "none", or no zone.
// Some resources have a type that the Cloud_Connection leaves out, and some repeat an appliance's
// provider identifier, so the fallback-kind classifier drops them; their Regions and zones must not
// appear unless a reported entity holds them. A zone is the pair of its Region and its name, so
// one zone name in two Regions is two zones.
import {
  type CloudAdapter,
  type CloudConnection,
  COMPUTE_KINDS,
  type ConnectionId,
  type ExtensionModule,
  type ProductionAdapterType,
  type ProviderId,
  type ProviderSupport,
  type RawEntity,
  type RawFallbackResource,
  type RawInventory,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbProviderInstances,
  PROVIDER_REGIONS,
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "../../test/support/arb/provider.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  FIXTURE_RESOURCE_TYPES,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { mockAwsSdk } from "../../test/support/mock-aws-client.js";
import { AZURE_MOCK_SUBSCRIPTION, mockAzureApis } from "../../test/support/mock-azure-client.js";
import { SecretValue } from "../config/secrets.js";
import { computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import { AwsClient } from "./aws/client.js";
import { AWS_ADAPTER_REGISTRATION } from "./aws/registration.js";
import { AzureClient } from "./azure/client.js";
import { AZURE_ADAPTER_REGISTRATION } from "./azure/registration.js";
import type { CredentialSource } from "./factory.js";
import { ProductionAdapter } from "./production-adapter.js";
import { productionAdapterConstructor } from "./provider-support.js";

/** The Regions of the fixture items: the VM Regions and two where no VM is ever drawn. */
const EXTENSION_REGIONS: readonly string[] = [...PROVIDER_REGIONS, "sa-east-1", "norwayeast"];

/** A provider type that the Cloud_Connection may leave out. */
const EXCLUDABLE_TYPE = "fixture::snapshot";

const RESOURCE_TYPES: readonly string[] = [...FIXTURE_RESOURCE_TYPES, EXCLUDABLE_TYPE];

/** A zone name, shared across Regions, or "none", or no zone. */
const arbZone: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constant("none"),
  fc.constantFrom("1", "2", "zone-x"),
);

interface ItemBody {
  readonly region: string;
  readonly zone: string | undefined;
}

const arbItemBody: fc.Arbitrary<ItemBody> = fc.record({
  region: fc.constantFrom(...EXTENSION_REGIONS),
  zone: arbZone,
});

interface ResourceBody extends ItemBody {
  readonly type: string;
  /** The index of the appliance whose provider identifier the resource repeats, if any. */
  readonly sameAs: number | undefined;
}

const arbResourceBody: fc.Arbitrary<ResourceBody> = fc.record({
  region: fc.constantFrom(...EXTENSION_REGIONS),
  zone: arbZone,
  type: fc.constantFrom(...RESOURCE_TYPES),
  sameAs: fc.option(fc.nat({ max: 5 }), { nil: undefined, freq: 3 }),
});

/** The fixture reader's items of one case. */
interface FixtureItems {
  readonly appliances: RawEntity[];
  readonly resources: RawFallbackResource[];
}

const arbFixtureItems: fc.Arbitrary<FixtureItems> = fc
  .record({
    appliances: fc.array(arbItemBody, { maxLength: 6 }),
    resources: fc.array(arbResourceBody, { maxLength: 8 }),
  })
  .map(({ appliances, resources }) => {
    const applianceEntities = appliances.map(
      (body, index): RawEntity => ({
        providerId: `appliance-${index}` as ProviderId,
        kind: FIXTURE_KINDS.appliance,
        name: `appliance-${index}`,
        region: body.region,
        ...(body.zone !== undefined ? { availabilityZone: body.zone } : {}),
        healthSignals: [],
        fields: {},
      }),
    );
    const fallback = resources.map(
      (body, index): RawFallbackResource => ({
        providerId: (body.sameAs !== undefined && body.sameAs < appliances.length
          ? `appliance-${body.sameAs}`
          : `resource-${index}`) as ProviderId,
        providerType: body.type,
        name: `resource-${index}`,
        region: body.region,
        ...(body.zone !== undefined ? { availabilityZone: body.zone } : {}),
        healthSignals: [],
        fields: {},
      }),
    );
    return { appliances: applianceEntities, resources: fallback };
  });

function registryOrThrow(result: ReturnType<typeof buildExtensionRegistry>): ExtensionRegistry {
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

/** The Compute_Extension and the fixture Extension, whose reader reports `items`. */
function registryFor(items: FixtureItems): ExtensionRegistry {
  const support: ProviderSupport = {
    readers: [
      {
        kinds: [FIXTURE_KINDS.appliance, FIXTURE_KINDS.resource],
        read: () =>
          Promise.resolve({ entities: items.appliances, fallbackResources: items.resources }),
      },
    ],
    operations: [],
  };
  const module: ExtensionModule = {
    ...fixtureExtension,
    providerSupports: { aws: support, azure: support },
  };
  return registryOrThrow(
    buildExtensionRegistry({ extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } }, [
      computeExtension,
      module,
    ]),
  );
}

function credentialSource(values: Record<string, string>): CredentialSource {
  const held = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, new SecretValue(value)]),
  );
  return { current: () => held };
}

const AWS_CREDENTIALS = credentialSource({
  accessKeyId: "AKIA-property-15",
  secretAccessKey: "property-15-secret",
});

const AZURE_CREDENTIALS = credentialSource({
  tenantId: "tenant",
  clientId: "client",
  clientSecret: "property-15-secret",
  subscriptionId: AZURE_MOCK_SUBSCRIPTION,
});

const SIGN_IN = { method: "provider", displayName: "Test sign-in" } as const;

/** The Production_Adapter of `adapterType` over the fake that serves `instances`. */
function createAdapter(
  adapterType: ProductionAdapterType,
  instances: readonly ProviderInstance[],
  registry: ExtensionRegistry,
  excludedResourceTypes: string[],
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
    id: `${adapterType}-property-15` as ConnectionId,
    name: adapterType,
    adapterType,
    credentials: { accessKey: { env: "PROPERTY_15_KEY" } },
    capabilityRemovals: [],
    excludedResourceTypes,
  };
  const { runtime } = fakeAdapterRuntime(1_000);
  return construct(connection, { registry, runtime });
}

/** The identifier of a zone: its Region and its name. */
function zoneId(region: string, zone: string): string {
  return JSON.stringify([region, zone]);
}

/** The distinct Regions and zones that the located items hold, as sorted identifiers. */
function placesOfItems(items: readonly Pick<RawEntity, "region" | "availabilityZone">[]): {
  regions: string[];
  zones: string[];
} {
  const regions = new Set<string>();
  const zones = new Set<string>();
  for (const item of items) {
    regions.add(item.region);
    if (item.availabilityZone !== undefined && item.availabilityZone !== "none") {
      zones.add(zoneId(item.region, item.availabilityZone));
    }
  }
  return { regions: [...regions].sort(), zones: [...zones].sort() };
}

function okInventory(result: Awaited<ReturnType<CloudAdapter["retrieveInventory"]>>): RawInventory {
  if (result.outcome !== "ok") {
    throw new Error(`expected ok, got ${result.outcome}: ${result.problem}`);
  }
  return result.value;
}

describe("Property 15: Reported Regions and zones are exactly those of the entities", () => {
  it("holds for every provider instance set and Extension item set", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<ProductionAdapterType>("aws", "azure"),
        arbProviderInstances(),
        arbFixtureItems,
        fc.subarray([EXCLUDABLE_TYPE, ...FIXTURE_RESOURCE_TYPES.slice(0, 1)]),
        async (adapterType, instances, items, excludedResourceTypes) => {
          const adapter = createAdapter(
            adapterType,
            instances,
            registryFor(items),
            excludedResourceTypes,
          );
          const inventory = okInventory(await adapter.retrieveInventory());

          // The VMs come from the provider instances, in the instances' Regions.
          const vms = inventory.entities.filter((entity) => entity.kind === COMPUTE_KINDS.vm);
          const instanceRegions = new Set(instances.map((instance) => instance.region));
          for (const vm of vms) {
            expect(instanceRegions.has(vm.region)).toBe(true);
          }

          // The reported entities: the VMs, every appliance, and the fallback-kind resources
          // that are neither excluded by type nor reported as an appliance.
          const applianceIds = new Set(items.appliances.map((entity) => entity.providerId));
          const keptResources = items.resources.filter(
            (resource) =>
              !excludedResourceTypes.includes(resource.providerType) &&
              !applianceIds.has(resource.providerId),
          );
          expect(
            new Set(inventory.fallbackResources.map((resource) => resource.providerId)),
          ).toEqual(new Set(keptResources.map((resource) => resource.providerId)));
          const expected = placesOfItems([...vms, ...items.appliances, ...keptResources]);

          // Exactly those Regions and zones, each once.
          const regionNames = inventory.regions.map((region) => region.name);
          const zoneIds = inventory.availabilityZones.map((zone) => zoneId(zone.region, zone.name));
          expect(new Set(regionNames).size).toBe(regionNames.length);
          expect(new Set(zoneIds).size).toBe(zoneIds.length);
          expect([...regionNames].sort()).toEqual(expected.regions);
          expect([...zoneIds].sort()).toEqual(expected.zones);
          // Every zone lies in a reported Region.
          for (const zone of inventory.availabilityZones) {
            expect(regionNames).toContain(zone.region);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
