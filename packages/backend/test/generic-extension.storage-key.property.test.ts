// Feature: generic-resources, Property 10: A resource keeps its key when it becomes a
// Storage_Resource.
// For all Cloud_Connections and all listed resources, the key that normalization gives the resource
// reported as a Storage_Resource equals the key that it gives the same resource reported as a
// Generic_Resource.
//
// **Validates: Requirements 10.8**
//
// Each case holds a generated Cloud_Connection identifier, `%` and `:` among its characters, and
// listings with distinct provider identifiers and types in any letter case. Normalization runs
// twice under the Compute and Generic modules: once with every listing as a fallback resource, and
// once with every listing turned into a Storage_Resource entity by `splitStorage` with the
// listing's own type as the only Storage_Type. Both runs must give every listing an entity, of the
// kind that the run reports, and the same key.
import type {
  CapabilitySet,
  ConnectionId,
  EntityKey,
  ProviderId,
  RawEntity,
  RawFallbackResource,
  RawInventory,
} from "@rackwalk/contract";
import { GENERIC_KINDS, splitStorage } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { entityKey } from "../src/core/keys.js";
import { normalize } from "../src/inventory/normalize.js";
import { arbListing, STORAGE_REGISTRY } from "./support/arb/storage.js";

const capabilitySet: CapabilitySet = STORAGE_REGISTRY.features.map(({ id }) => id);
const RECEIVED_AT = 1_700_000_000_000;

/** Cloud_Connection identifiers, with the characters that key encoding treats specially. */
const arbConnectionId: fc.Arbitrary<ConnectionId> = fc
  .string({
    unit: fc.constantFrom("a", "b", "7", "-", "_", ":", "%", "3", "A", " "),
    minLength: 1,
    maxLength: 12,
  })
  .map((id) => id as ConnectionId);

/** Listings of distinct resources. */
const arbDistinctListings: fc.Arbitrary<RawFallbackResource[]> = fc.uniqueArray(arbListing, {
  selector: ({ providerId }) => providerId,
  minLength: 1,
  maxLength: 12,
});

function rawRead(entities: RawEntity[], fallbackResources: RawFallbackResource[]): RawInventory {
  return {
    order: { basis: "sequence", value: 0 },
    regions: [],
    availabilityZones: [],
    entities,
    components: [],
    links: [],
    fallbackResources,
    incompleteReads: [],
  };
}

/** The keys that normalization gives the entities of one kind, by provider identifier. */
function keysOf(
  raw: RawInventory,
  connectionId: ConnectionId,
  kind: string,
): Map<ProviderId, EntityKey> {
  const { inventory } = normalize({
    raw,
    topology: [],
    registry: STORAGE_REGISTRY,
    capabilitySet,
    connectionId,
    receivedAt: RECEIVED_AT,
  });
  return new Map(
    inventory.entities
      .filter((entity) => entity.kind === kind)
      .map((entity) => [entity.providerId, entity.key]),
  );
}

/** The listing as a Storage_Resource entity, through the split with its own type as Storage_Type. */
function asStorageEntity(listing: RawFallbackResource): RawEntity {
  const { entities, fallbackResources } = splitStorage([listing], {
    storageTypes: [listing.providerType],
  });
  expect(fallbackResources).toEqual([]);
  expect(entities).toHaveLength(1);
  return entities[0] as RawEntity;
}

describe("Property 10: A resource keeps its key when it becomes a Storage_Resource", () => {
  it("gives the Storage_Resource the key of the same resource as a Generic_Resource", () => {
    fc.assert(
      fc.property(arbConnectionId, arbDistinctListings, (connectionId, listings) => {
        const genericKeys = keysOf(rawRead([], listings), connectionId, GENERIC_KINDS.resource);
        const storageKeys = keysOf(
          rawRead(listings.map(asStorageEntity), []),
          connectionId,
          GENERIC_KINDS.storageResource,
        );

        expect(genericKeys.size).toBe(listings.length);
        expect(storageKeys.size).toBe(listings.length);
        for (const { providerId } of listings) {
          const asGeneric = genericKeys.get(providerId);
          expect(asGeneric, `Generic_Resource ${providerId}`).toBeDefined();
          expect(storageKeys.get(providerId), `Storage_Resource ${providerId}`).toBe(asGeneric);
          expect(asGeneric).toBe(entityKey(connectionId, providerId));
        }
      }),
      { numRuns: 200 },
    );
  });
});
