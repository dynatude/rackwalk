// Feature: generic-resources, Property 3: The provider mapping follows the Requirement 4 table.
// For all ProviderResource records, the AWS reader and the Azure reader each map a record to a
// RawFallbackResource whose identifier is the record's id; whose provider type and `providerType`
// field are the record's type; whose Region is the record's Region, or `global` where it has none
// or an empty one; whose Availability_Zone is `none` for AWS and, for Azure, the single zone where
// the record has exactly one and `zonesUnavailable` is false, and the Region name otherwise; whose
// name is the Azure resource name (or the id's last segment) or, for AWS, the non-empty `Name` tag
// value or the ARN's last part; whose `tags` field holds the tags as `name=value` entries in name
// order; and which reports no Health_Signal. The AWS reader reports one IncompleteRead of kind
// Generic_Resource per listed incomplete Region, with that Region. The Azure reader reports every
// record, and one IncompleteRead of kind Generic_Resource without a Region exactly where
// `zonesUnavailable` is true.
//
// **Validates: Requirements 4.3, 4.4, 4.7**
//
// The records go through fake read clients that answer `listResources()` with the generated list.
import type {
  AwsResourceReadClient,
  AzureResourceReadClient,
  ComputeItems,
  IncompleteResourceRegion,
  ProviderKindReader,
  RawExtensionItems,
  RawFallbackResource,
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
  type GeneratedResource,
} from "./support/provider-resources.js";

const RUNS = { numRuns: 100 };

const NO_COMPUTE: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

/** The one reader of a Provider_Support. */
function onlyReader<Client>(readers: ProviderKindReader<Client>[]): ProviderKindReader<Client> {
  expect(readers).toHaveLength(1);
  const reader = readers[0];
  if (reader === undefined) {
    throw new Error("the Provider_Support has no reader");
  }
  return reader;
}

/** Checks the parts of the mapping that both readers share. */
function expectSharedMapping(actual: RawFallbackResource, generated: GeneratedResource): void {
  const { record } = generated;
  expect(actual.providerId).toBe(record.id);
  expect(actual.providerType).toBe(record.providerType);
  expect(actual.fields[GENERIC_FIELDS.providerType]).toBe(record.providerType);
  expect(actual.region).toBe(generated.expectedRegion);
  expect(actual.name).toBe(generated.expectedName);
  expect(actual.fields[GENERIC_FIELDS.tags]).toEqual(generated.expectedTags);
  expect(actual.healthSignals).toEqual([]);
}

async function readAws(
  resources: GeneratedResource[],
  incompleteRegions: IncompleteResourceRegion[],
): Promise<RawExtensionItems> {
  const client: AwsResourceReadClient = {
    listResources: () =>
      Promise.resolve({ resources: resources.map(({ record }) => record), incompleteRegions }),
  };
  return onlyReader(AWS_GENERIC_SUPPORT.readers).read({ client, compute: NO_COMPUTE });
}

describe("Property 3: the provider mapping follows the Requirement 4 table", () => {
  it("maps every AWS record and reports one IncompleteRead per incomplete Region", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbAwsResource, { maxLength: 8 }),
        arbIncompleteRegions,
        async (generated, incompleteRegions) => {
          const items = await readAws(generated, incompleteRegions);
          const mapped = items.fallbackResources ?? [];
          expect(mapped).toHaveLength(generated.length);
          generated.forEach((resource, index) => {
            const actual = mapped[index];
            expect(actual).toBeDefined();
            if (actual === undefined) return;
            expectSharedMapping(actual, resource);
            expect(actual.availabilityZone).toBe("none");
          });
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
        fc.array(arbAzureResource, { maxLength: 8 }),
        fc.boolean(),
        async (generated, zonesUnavailable) => {
          const client: AzureResourceReadClient = {
            listResources: () =>
              Promise.resolve({
                resources: generated.map(({ record }) => record),
                zonesUnavailable,
              }),
          };
          const items = await onlyReader(AZURE_GENERIC_SUPPORT.readers).read({
            client,
            compute: NO_COMPUTE,
          });
          const mapped = items.fallbackResources ?? [];
          expect(mapped).toHaveLength(generated.length);
          generated.forEach((resource, index) => {
            const actual = mapped[index];
            expect(actual).toBeDefined();
            if (actual === undefined) return;
            expectSharedMapping(actual, resource);
            const single =
              !zonesUnavailable && resource.zones?.length === 1 ? resource.zones[0] : undefined;
            expect(actual.availabilityZone).toBe(single ?? resource.expectedRegion);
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
