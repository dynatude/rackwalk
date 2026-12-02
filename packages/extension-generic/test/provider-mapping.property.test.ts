// Feature: generic-resources, Property 3: The provider mapping follows the Requirement 4 table.
// For all ProviderResource records, including records whose type is a Storage_Type in any letter
// case, the AWS reader and the Azure reader each map a record to one item: a RawEntity of kind
// Storage_Resource where the record's type is a Storage_Type, and a RawFallbackResource otherwise,
// with the same mapped values either way. The item's identifier is the record's id; its provider
// type and `providerType` field are the record's type; its Region is the record's Region, or
// `global` where it has none or an empty one; its Availability_Zone is `none` for AWS and, for
// Azure, the single zone where the record has exactly one and `zonesUnavailable` is false, and the
// Region name otherwise; its name is the Azure resource name (or the id's last segment) or, for
// AWS, the non-empty `Name` tag value or the ARN's last part; its `tags` field holds the tags as
// `name=value` entries in name order; and it reports no Health_Signal. The AWS reader reports one
// IncompleteRead of kind Generic_Resource per listed incomplete Region, with that Region. The
// Azure reader reports every record, and one IncompleteRead of kind Generic_Resource without a
// Region exactly where `zonesUnavailable` is true. The fake client counts one `listResources()`
// call per read and no other call.
//
// **Validates: Requirements 4.3, 4.4, 4.7, 4.8, 4.9, 4.10, 4.12**
//
// The records go through fake read clients that answer `listResources()` with the generated list.
// Generated ids are distinct, so each record gives exactly one item.
import {
  type AwsResourceList,
  type AwsResourceReadClient,
  type AzureResourceList,
  type AzureResourceReadClient,
  type ComputeItems,
  type IncompleteResourceRegion,
  type ProviderKindReader,
  type RawEntity,
  type RawExtensionItems,
  type RawFallbackResource,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { GENERIC_FIELDS, GENERIC_KINDS } from "../src/declaration.js";
import { AWS_GENERIC_SUPPORT } from "../src/provider/aws.js";
import { AZURE_GENERIC_SUPPORT } from "../src/provider/azure.js";
import {
  arbAwsResource,
  arbAzureResource,
  arbIncompleteRegions,
  type GeneratedAzureResource,
  type GeneratedResource,
} from "./support/provider-resources.js";

const RUNS = { numRuns: 100 };

const NO_COMPUTE: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

/** The Storage_Types in lower case, for a comparison without regard to letter case. */
const STORAGE_KEYS = new Set(STORAGE_TYPES.map((type) => type.toLowerCase()));

/** Whether the generated record's type is a Storage_Type (Requirement 10, criteria 1 and 3). */
function isStorage(generated: GeneratedResource): boolean {
  return STORAGE_KEYS.has(generated.record.providerType.toLowerCase());
}

/** The one reader of a Provider_Support. */
function onlyReader<Client>(readers: ProviderKindReader<Client>[]): ProviderKindReader<Client> {
  expect(readers).toHaveLength(1);
  const reader = readers[0];
  if (reader === undefined) {
    throw new Error("the Provider_Support has no reader");
  }
  return reader;
}

/**
 * A fake client that answers `listResources()` with `list` and records every property that the
 * reader reads from it, so that a test can check for one `listResources()` call and no other call.
 */
function countingClient<List>(list: List): {
  client: { listResources(): Promise<List> };
  accessed: string[];
  calls: () => number;
} {
  const accessed: string[] = [];
  let calls = 0;
  const target = {
    listResources: () => {
      calls += 1;
      return Promise.resolve(list);
    },
  };
  const client = new Proxy(target, {
    get(object, property, receiver) {
      accessed.push(String(property));
      return Reflect.get(object, property, receiver);
    },
  });
  return { client, accessed, calls: () => calls };
}

/** Checks the values that both item shapes and both readers share. */
function expectSharedValues(actual: RawEntity | RawFallbackResource, generated: GeneratedResource) {
  const { record } = generated;
  expect(actual.providerId).toBe(record.id);
  expect(actual.fields[GENERIC_FIELDS.providerType]).toBe(record.providerType);
  expect(actual.region).toBe(generated.expectedRegion);
  expect(actual.name).toBe(generated.expectedName);
  expect(actual.fields[GENERIC_FIELDS.tags]).toEqual(generated.expectedTags);
  expect(actual.healthSignals).toEqual([]);
}

/**
 * Checks that the records of a Storage_Type come back as Storage_Resource entities, ordered by
 * identifier, and every other record as a fallback resource in list order, each with the values
 * that `expectZone` and the shared mapping give.
 */
function expectSplitMapping<G extends GeneratedResource>(
  items: RawExtensionItems,
  generated: G[],
  expectZone: (actual: string | undefined, resource: G) => void,
): void {
  const expectedFallback = generated.filter((resource) => !isStorage(resource));
  const expectedStorage = generated
    .filter(isStorage)
    .sort((a, b) => (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0));

  const fallback = items.fallbackResources ?? [];
  expect(fallback).toHaveLength(expectedFallback.length);
  expectedFallback.forEach((resource, index) => {
    const actual = fallback[index];
    expect(actual).toBeDefined();
    if (actual === undefined) return;
    expectSharedValues(actual, resource);
    expect(actual.providerType).toBe(resource.record.providerType);
    expectZone(actual.availabilityZone, resource);
  });

  const entities = items.entities ?? [];
  expect(entities).toHaveLength(expectedStorage.length);
  expectedStorage.forEach((resource, index) => {
    const actual = entities[index];
    expect(actual).toBeDefined();
    if (actual === undefined) return;
    expect(actual.kind).toBe(GENERIC_KINDS.storageResource);
    expectSharedValues(actual, resource);
    expectZone(actual.availabilityZone, resource);
  });
}

async function readAws(
  resources: GeneratedResource[],
  incompleteRegions: IncompleteResourceRegion[],
): Promise<{ items: RawExtensionItems; accessed: string[]; calls: number }> {
  const fake = countingClient<AwsResourceList>({
    resources: resources.map(({ record }) => record),
    incompleteRegions,
  });
  const client: AwsResourceReadClient = fake.client;
  const items = await onlyReader(AWS_GENERIC_SUPPORT.readers).read({
    client,
    compute: NO_COMPUTE,
  });
  return { items, accessed: fake.accessed, calls: fake.calls() };
}

async function readAzure(
  resources: GeneratedAzureResource[],
  zonesUnavailable: boolean,
): Promise<{ items: RawExtensionItems; accessed: string[]; calls: number }> {
  const fake = countingClient<AzureResourceList>({
    resources: resources.map(({ record }) => record),
    zonesUnavailable,
  });
  const client: AzureResourceReadClient = fake.client;
  const items = await onlyReader(AZURE_GENERIC_SUPPORT.readers).read({
    client,
    compute: NO_COMPUTE,
  });
  return { items, accessed: fake.accessed, calls: fake.calls() };
}

const byId = { maxLength: 8, selector: ({ record }: GeneratedResource) => record.id };

describe("Property 3: the provider mapping follows the Requirement 4 table", () => {
  it("maps every AWS record and reports one IncompleteRead per incomplete Region", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(arbAwsResource, byId),
        arbIncompleteRegions,
        async (generated, incompleteRegions) => {
          const { items, accessed, calls } = await readAws(generated, incompleteRegions);
          expect(calls).toBe(1);
          expect(accessed).toEqual(["listResources"]);
          expectSplitMapping(items, generated, (zone) => expect(zone).toBe("none"));
          const reads = items.incompleteReads ?? [];
          expect(reads.map(({ kind, region }) => ({ kind, region }))).toEqual(
            incompleteRegions.map(({ region }) => ({ kind: GENERIC_KINDS.resource, region })),
          );
        },
      ),
      RUNS,
    );
  });

  it("maps every Azure record and reports the zone query once where it was refused", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(arbAzureResource, byId),
        fc.boolean(),
        async (generated, zonesUnavailable) => {
          const { items, accessed, calls } = await readAzure(generated, zonesUnavailable);
          expect(calls).toBe(1);
          expect(accessed).toEqual(["listResources"]);
          expectSplitMapping(items, generated, (zone, resource) => {
            const single =
              !zonesUnavailable && resource.zones?.length === 1 ? resource.zones[0] : undefined;
            expect(zone).toBe(single ?? resource.expectedRegion);
          });
          const reads = items.incompleteReads ?? [];
          if (zonesUnavailable) {
            expect(reads).toHaveLength(1);
            expect(reads[0]?.kind).toBe(GENERIC_KINDS.resource);
            expect(reads[0]?.region).toBeUndefined();
          } else {
            expect(reads).toEqual([]);
          }
        },
      ),
      RUNS,
    );
  });
});
