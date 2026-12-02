// Feature: generic-resources, Property 9: Each listed resource is at most one entity, of the kind
// that its type gives.
// For all lists of listings (with repeated identifiers, types in any letter case, and Storage_Types
// among them), all lists of Storage_Types, all lists of types to leave out, and all sets of provider
// identifiers reported as something else that hold no identifier of a listing of a Storage_Type,
// `splitStorage` with the list of Storage_Types and `buildLeftOutCheck` of the list, followed by
// `classifyFallbackResources` with the reported identifiers, the split's Storage_Resource
// identifiers, and the list, gives each provider identifier at most one entity. That entity is a
// Storage_Resource exactly when the listing's type is a Storage_Type by the case-insensitive
// comparison and is not left out by the exact comparison. It is a Generic_Resource exactly when the
// type is no Storage_Type, is not left out, and the identifier is not reported as something else.
//
// **Validates: Requirements 4.2, 4.8, 10.2, 10.3, 10.7**
import { isStorageType, type ProviderId, type RawFallbackResource } from "@rackwalk/contract";
import { GENERIC_KINDS, splitStorage } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { classifyFallbackResources } from "../src/adapters/fallback-classifier.js";
import { buildLeftOutCheck } from "../src/adapters/left-out-check.js";
import { arbStoragePartitionCase } from "./support/arb/storage.js";

/** The expected outcome of one provider identifier, worked out from its listings alone. */
interface Expected {
  readonly kind: "storage" | "generic";
  readonly source: RawFallbackResource;
}

function expectedOutcomes(
  listings: readonly RawFallbackResource[],
  storageTypes: readonly string[],
  leftOut: readonly string[],
  reportedIds: ReadonlySet<ProviderId>,
): Map<ProviderId, Expected> {
  const excluded = new Set(leftOut);
  const byId = new Map<ProviderId, RawFallbackResource[]>();
  for (const listing of listings) {
    const list = byId.get(listing.providerId) ?? [];
    list.push(listing);
    byId.set(listing.providerId, list);
  }
  const expected = new Map<ProviderId, Expected>();
  for (const [id, all] of byId) {
    const storage = all.filter(({ providerType }) => isStorageType(providerType, storageTypes));
    const other = all.filter(({ providerType }) => !isStorageType(providerType, storageTypes));
    const firstStorage = storage[0];
    if (firstStorage !== undefined) {
      if (storage.every(({ providerType }) => !excluded.has(providerType))) {
        expected.set(id, { kind: "storage", source: firstStorage });
      }
      // A Storage_Resource is among the reported identifiers, so no Generic_Resource follows; a
      // left-out storage listing gives no Storage_Resource and leaves the other listings to the
      // classifier.
      if (expected.has(id)) continue;
    }
    const firstOther = other[0];
    if (
      firstOther !== undefined &&
      !reportedIds.has(id) &&
      other.every(({ providerType }) => !excluded.has(providerType))
    ) {
      expected.set(id, { kind: "generic", source: firstOther });
    }
  }
  return expected;
}

describe("Property 9: each listed resource is at most one entity, of the kind its type gives", () => {
  it("splitStorage then classifyFallbackResources gives each identifier the expected entity", () => {
    fc.assert(
      fc.property(arbStoragePartitionCase, ({ listings, storageTypes, leftOut, reportedIds }) => {
        const split = splitStorage(listings, {
          storageTypes,
          isLeftOut: buildLeftOutCheck(leftOut),
        });
        const generic = classifyFallbackResources({
          resources: split.fallbackResources,
          reportedProviderIds: [
            ...reportedIds,
            ...split.entities.map(({ providerId }) => providerId),
          ],
          excludedResourceTypes: leftOut,
        });

        // At most one entity per provider identifier, across both kinds.
        const ids = [
          ...split.entities.map(({ providerId }) => providerId),
          ...generic.map(({ providerId }) => providerId),
        ];
        expect(new Set(ids).size).toBe(ids.length);

        // Every Storage_Resource has the Storage_Resource kind.
        for (const entity of split.entities) {
          expect(entity.kind).toBe(GENERIC_KINDS.storageResource);
        }

        const expected = expectedOutcomes(listings, storageTypes, leftOut, new Set(reportedIds));
        const actual = new Map<ProviderId, Expected>();
        for (const entity of split.entities) {
          const source = listings.find(
            (l) =>
              l.providerId === entity.providerId && isStorageType(l.providerType, storageTypes),
          );
          if (source === undefined) throw new Error(`no storage listing for ${entity.providerId}`);
          actual.set(entity.providerId, { kind: "storage", source });
          // The entity reports the values of the first storage listing of its identifier.
          expect(entity.name).toBe(source.name);
          expect(entity.region).toBe(source.region);
          expect(entity.availabilityZone).toBe(source.availabilityZone);
          expect(entity.healthSignals).toEqual(source.healthSignals);
          expect(entity.fields).toEqual(source.fields);
        }
        for (const resource of generic) {
          expect(isStorageType(resource.providerType, storageTypes)).toBe(false);
          actual.set(resource.providerId, { kind: "generic", source: resource });
        }

        expect(new Map([...actual].map(([id, e]) => [id, e.kind]))).toEqual(
          new Map([...expected].map(([id, e]) => [id, e.kind])),
        );
        for (const [id, e] of expected) {
          expect(actual.get(id)?.source).toBe(e.source);
        }
      }),
      { numRuns: 200 },
    );
  });
});
