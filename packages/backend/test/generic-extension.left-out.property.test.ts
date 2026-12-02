// Feature: generic-resources, Property 12: No Cloud_Adapter reports a Storage_Resource of a
// left-out type.
// For all lists of types to leave out and all provider data, for the Simulated_Adapter and for the
// AWS and Azure Production_Adapters with mock clients, in the full read of the Inventory and in the
// read on request of each listed resource, no Storage_Resource that the Cloud_Adapter reports has a
// provider type that the Left_Out_Check of the Cloud_Connection marks as left out, and a read on
// request of a left-out storage resource gives `not-found`.
//
// **Validates: Requirements 10.4, 10.10, 10.13**
//
// - The Simulated_Adapter is built from `arbSimSettings` with the Compute and Generic modules,
//   without read failures, rate limits, or an Authentication_Failure_Period, on a clock that stands
//   at the load time. The left-out list mixes the simulation's provider types as written, in other
//   letter cases, and types that nothing lists. The same settings and seed with no left-out list
//   give the resources that the simulation lists, so the left-out storage resources are those of
//   that world whose type the Left_Out_Check marks.
// - The AWS and Azure Production_Adapters are registered through `test/support/production-inventory.ts`
//   over `mock-aws-client.ts` and `mock-azure-client.ts`, whose resource lists hold generated
//   resources of Storage_Types, in any letter case, and of other types.
// Each read on request goes to the adapter after its full read, by the entity key of the listed
// resource.
import {
  type CloudAdapter,
  type ConnectionId,
  isStorageType,
  type ProviderId,
  type RawEntity,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import { GENERIC_FIELDS, GENERIC_KINDS, PROVIDER_TYPES } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildLeftOutCheck } from "../src/adapters/left-out-check.js";
import { SimulatedAdapter } from "../src/adapters/simulated/simulated-adapter.js";
import { entityKey } from "../src/core/keys.js";
import { arbSimSettings, type SimSettingsCase } from "./support/arb/sim-settings.js";
import { arbAnyCase, STORAGE_REGISTRY } from "./support/arb/storage.js";
import { AWS_MOCK_ACCOUNT, type AwsMockResource, mockAwsSdk } from "./support/mock-aws-client.js";
import {
  AZURE_MOCK_SUBSCRIPTION,
  type AzureMockWorld,
  mockAzureApis,
} from "./support/mock-azure-client.js";
import { PRODUCTION_CONNECTION, productionInventory } from "./support/production-inventory.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 240_000;

/** The Storage_Resources of a full read. */
function storageEntities(entities: readonly RawEntity[]): RawEntity[] {
  return entities.filter(({ kind }) => kind === GENERIC_KINDS.storageResource);
}

function providerTypeOf(entity: Pick<RawEntity, "fields">): string {
  return entity.fields[GENERIC_FIELDS.providerType] as string;
}

/** A left-out list: some of the types as written, some in another letter case, some unlisted. */
function arbLeftOut(types: readonly string[]): fc.Arbitrary<string[]> {
  const pool = [...new Set(types)];
  return fc
    .record({
      exact: fc.subarray(pool),
      recased:
        pool.length === 0
          ? fc.constant([])
          : fc.array(fc.constantFrom(...pool).chain(arbAnyCase), { maxLength: 3 }),
      unlisted: fc.subarray(["type-nothing-lists", "Disk ", "s3:bucket:extra"]),
    })
    .map(({ exact, recased, unlisted }) => [...exact, ...recased, ...unlisted]);
}

/**
 * Checks one adapter after its full read: no reported Storage_Resource is of a left-out type, each
 * listed resource read on request gives no Storage_Resource of a left-out type, and each listed
 * storage resource of a left-out type gives `not-found`. Gives whether a left-out storage resource
 * was listed.
 */
async function checkAdapter(
  adapter: CloudAdapter,
  connectionId: ConnectionId,
  listed: readonly { readonly providerId: ProviderId; readonly providerType: string }[],
  leftOut: readonly string[],
): Promise<boolean> {
  const isLeftOut = buildLeftOutCheck(leftOut);
  const full = await adapter.retrieveInventory();
  expect(full.outcome).toBe("ok");
  if (full.outcome !== "ok") {
    return false;
  }
  for (const entity of storageEntities(full.value.entities)) {
    expect(isLeftOut(providerTypeOf(entity)), `${entity.providerId} reported`).toBe(false);
  }
  let leftOutStorage = false;
  for (const { providerId, providerType } of listed) {
    const read = await adapter.readOne(entityKey(connectionId, providerId));
    expect(read.outcome, `${providerId} read on request`).toBe("ok");
    if (read.outcome !== "ok") {
      continue;
    }
    const result = read.value;
    if (result.result === "found" && result.item.category === "entity") {
      if (result.item.kind === GENERIC_KINDS.storageResource) {
        expect(isLeftOut(providerTypeOf(result.item)), `${providerId} read on request`).toBe(false);
      }
    }
    if (isStorageType(providerType) && isLeftOut(providerType)) {
      leftOutStorage = true;
      expect(result.result, `left-out ${providerId} read on request`).toBe("not-found");
    }
  }
  return leftOutStorage;
}

// ---------------------------------------------------------------------------------------------
// The Simulated_Adapter
// ---------------------------------------------------------------------------------------------

/** The case with every read answered: no read failure, rate limit, or failed authentication. */
function readsAnswered(c: SimSettingsCase): SimSettingsCase {
  const { authenticationFailurePeriod: _period, ...settings } = c.settings;
  return { ...c, settings: { ...settings, readFailurePercentage: 0, rateLimitRate: 0 } };
}

function simulatedAdapter(c: SimSettingsCase, excludedResourceTypes: readonly string[]) {
  const connectionId = c.connectionConfig.id;
  if (connectionId === undefined) {
    throw new Error("The generated Cloud_Connection has no identifier");
  }
  const adapter = new SimulatedAdapter({
    connection: {
      id: connectionId,
      simSettings: c.settings,
      capabilityRemovals: [...c.capabilityRemovals],
      excludedResourceTypes: [...excludedResourceTypes],
    },
    registry: STORAGE_REGISTRY,
    clock: { now: () => c.loadedAt },
    loadedAt: c.loadedAt,
    chooseSeed: () => c.seed,
  });
  return { adapter, connectionId };
}

const arbSimCase = arbSimSettings({ registry: STORAGE_REGISTRY })
  .map(readsAnswered)
  .chain((sim) => arbLeftOut(PROVIDER_TYPES).map((leftOut) => ({ sim, leftOut })));

// ---------------------------------------------------------------------------------------------
// The Production_Adapters
// ---------------------------------------------------------------------------------------------

const AWS_REGIONS = ["eu-west-1", "us-east-1"] as const;
const AWS_TYPES: readonly string[] = [
  ...STORAGE_TYPES.filter((type) => /^[a-z0-9-]+:/.test(type)),
  "rds:db",
  "lambda:function",
  "ec2:snapshot",
];
const AZURE_TYPES: readonly string[] = [
  ...STORAGE_TYPES.filter((type) => type.startsWith("Microsoft.")),
  "Microsoft.Compute/snapshots",
  "Microsoft.Sql/servers/databases",
  "Microsoft.Network/loadBalancers",
];

/** A type of the pool, as written half the time and in any letter case otherwise. */
function arbType(pool: readonly string[]): fc.Arbitrary<string> {
  return fc.constantFrom(...pool).chain((type) => fc.oneof(fc.constant(type), arbAnyCase(type)));
}

interface ListedResource {
  readonly providerId: ProviderId;
  readonly providerType: string;
  readonly region: string;
}

/** Resources with distinct identifiers, of the pool's types in any letter case. */
function arbResources(
  pool: readonly string[],
  regions: readonly string[],
  idOf: (type: string, region: string, index: number) => string,
): fc.Arbitrary<ListedResource[]> {
  return fc
    .array(fc.record({ type: arbType(pool), region: fc.constantFrom(...regions) }), {
      maxLength: 12,
    })
    .map((drawn) =>
      drawn.map(({ type, region }, index) => ({
        providerId: idOf(type, region, index) as ProviderId,
        providerType: type,
        region,
      })),
    );
}

const arbAwsCase = arbResources(AWS_TYPES, AWS_REGIONS, (type, region, index) => {
  const [service, kind] = type.split(":");
  return `arn:aws:${service}:${region}:${AWS_MOCK_ACCOUNT}:${kind}/res-${index}`;
}).chain((resources) =>
  arbLeftOut(resources.map(({ providerType }) => providerType)).map((leftOut) => ({
    resources,
    leftOut,
  })),
);

const arbAzureCase = arbResources(
  AZURE_TYPES,
  ["westeurope", "eastus"],
  (type, _region, index) =>
    `/subscriptions/${AZURE_MOCK_SUBSCRIPTION}/resourceGroups/rg-left-out/providers/${type}/res-${index}`,
).chain((resources) =>
  arbLeftOut(resources.map(({ providerType }) => providerType)).map((leftOut) => ({
    resources,
    leftOut,
  })),
);

async function productionAdapterOf(
  service: Awaited<ReturnType<typeof productionInventory>>,
): Promise<CloudAdapter> {
  const runtime = service.connection(PRODUCTION_CONNECTION);
  if (runtime === undefined) {
    throw new Error("The Cloud_Connection is not registered");
  }
  return runtime.adapter;
}

describe("Feature: generic-resources, Property 12: No Cloud_Adapter reports a Storage_Resource of a left-out type", () => {
  it(
    "the Simulated_Adapter reports no left-out Storage_Resource in a full read or on request",
    async () => {
      let withLeftOut = 0;
      await fc.assert(
        fc.asyncProperty(arbSimCase, async ({ sim, leftOut }) => {
          // The resources that the simulation lists: the same world with nothing left out.
          const { adapter: whole } = simulatedAdapter(sim, []);
          const wholeRead = await whole.retrieveInventory();
          if (wholeRead.outcome !== "ok") {
            throw new Error(`expected the full read to answer, got ${wholeRead.outcome}`);
          }
          const listed = [
            ...storageEntities(wholeRead.value.entities).map((entity) => ({
              providerId: entity.providerId,
              providerType: providerTypeOf(entity),
            })),
            ...wholeRead.value.fallbackResources.map(({ providerId, providerType }) => ({
              providerId,
              providerType,
            })),
          ];
          const { adapter, connectionId } = simulatedAdapter(sim, leftOut);
          if (await checkAdapter(adapter, connectionId, listed, leftOut)) {
            withLeftOut += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );
      // Not vacuous: many cases list a storage resource of a left-out type.
      expect(withLeftOut).toBeGreaterThan(NUM_RUNS / 10);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "the AWS Production_Adapter reports no left-out Storage_Resource in a full read or on request",
    async () => {
      let withLeftOut = 0;
      await fc.assert(
        fc.asyncProperty(arbAwsCase, async ({ resources, leftOut }) => {
          const listings: AwsMockResource[] = resources.map(
            ({ providerId, providerType, region }) => ({
              region,
              resource: { Arn: providerId, Region: region, ResourceType: providerType },
            }),
          );
          const mock = mockAwsSdk({
            instances: [],
            regions: [...AWS_REGIONS],
            resources: listings,
          });
          const service = await productionInventory({ adapterType: "aws", mock }, leftOut);
          const adapter = await productionAdapterOf(service);
          if (await checkAdapter(adapter, PRODUCTION_CONNECTION, resources, leftOut)) {
            withLeftOut += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );
      expect(withLeftOut).toBeGreaterThan(NUM_RUNS / 10);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "the Azure Production_Adapter reports no left-out Storage_Resource in a full read or on request",
    async () => {
      let withLeftOut = 0;
      await fc.assert(
        fc.asyncProperty(arbAzureCase, async ({ resources, leftOut }) => {
          const listings: NonNullable<AzureMockWorld["resources"]> = resources.map(
            ({ providerId, providerType, region }, index) => ({
              id: providerId,
              name: `res-${index}`,
              type: providerType,
              location: region,
              tags: {},
            }),
          );
          const mock = mockAzureApis({ vms: [], resources: listings });
          const service = await productionInventory({ adapterType: "azure", mock }, leftOut);
          const adapter = await productionAdapterOf(service);
          if (await checkAdapter(adapter, PRODUCTION_CONNECTION, resources, leftOut)) {
            withLeftOut += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );
      expect(withLeftOut).toBeGreaterThan(NUM_RUNS / 10);
    },
    TEST_TIMEOUT_MS,
  );
});
