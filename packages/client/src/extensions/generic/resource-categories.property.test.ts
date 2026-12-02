// Feature: hall-polish, Property 7: Resource_Category mapping is total.
// For all provider types, the Generic client part maps the provider type to exactly one
// Resource_Category, and a provider type that the mapping does not name maps to the
// Resource_Category other.
//
// **Validates: Requirements 3.6**
//
// The named types come from `NAMED_PROVIDER_TYPES`, each rewritten in a random letter case, and
// must keep their category. Arbitrary strings (and `undefined`) must map to one of the ten
// Resource_Categories, and to `other` exactly when their lower-case form names no mapped type.
import { STORAGE_TYPES } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  NAMED_PROVIDER_TYPES,
  RESOURCE_CATEGORIES,
  resourceCategoryOf,
} from "./resource-categories.js";

const NUM_RUNS = 200;

const NAMED_BY_KEY = new Map(
  NAMED_PROVIDER_TYPES.map(([providerType, category]) => [providerType.toLowerCase(), category]),
);

/** A named provider type with its category, the type's letters each in a random case. */
const arbNamedInRandomCase = fc
  .constantFrom(...NAMED_PROVIDER_TYPES)
  .chain(([providerType, category]) =>
    fc
      .array(fc.boolean(), { minLength: providerType.length, maxLength: providerType.length })
      .map((upper) => {
        const recased = [...providerType]
          .map((ch, i) => (upper[i] ? ch.toUpperCase() : ch.toLowerCase()))
          .join("");
        return [recased, category] as const;
      }),
  );

/** Any provider type: arbitrary text, text near a named type, or no type at all. */
const arbAnyProviderType = fc.oneof(
  fc.string(),
  fc.string({ unit: "grapheme" }),
  fc
    .constantFrom(...NAMED_PROVIDER_TYPES)
    .chain(([providerType]) =>
      fc
        .tuple(fc.string({ maxLength: 3 }), fc.string({ maxLength: 3 }))
        .map(([prefix, suffix]) => `${prefix}${providerType}${suffix}`),
    ),
  fc.constantFrom("__proto__", "constructor", "toString", "hasOwnProperty", ""),
  fc.constant(undefined),
);

describe("Property 7: Resource_Category mapping is total", () => {
  it("maps every named provider type, in any letter case, to its Resource_Category", () => {
    fc.assert(
      fc.property(arbNamedInRandomCase, ([providerType, category]) => {
        expect(resourceCategoryOf(providerType)).toBe(category);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("maps any provider type to exactly one Resource_Category, other where unnamed", () => {
    fc.assert(
      fc.property(arbAnyProviderType, (providerType) => {
        const category = resourceCategoryOf(providerType);
        expect(RESOURCE_CATEGORIES).toContain(category);
        expect(resourceCategoryOf(providerType)).toBe(category);
        const named =
          providerType === undefined ? undefined : NAMED_BY_KEY.get(providerType.toLowerCase());
        expect(category).toBe(named ?? "other");
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

// Feature: generic-resources, Property 17: Every Storage_Type is in the client's storage category.
// For all entries of `STORAGE_TYPES` and all letter-case variants of each entry,
// `resourceCategoryOf` in the client gives `storage`.
//
// **Validates: Requirements 10.5, 10.6, 10.9**

/** A Storage_Type from the contract's list, the type's letters each in a random case. */
const arbStorageTypeInRandomCase = fc
  .constantFrom(...STORAGE_TYPES)
  .chain((storageType) =>
    fc
      .array(fc.boolean(), { minLength: storageType.length, maxLength: storageType.length })
      .map((upper) =>
        [...storageType].map((ch, i) => (upper[i] ? ch.toUpperCase() : ch.toLowerCase())).join(""),
      ),
  );

describe("Property 17: Every Storage_Type is in the client's storage category", () => {
  it("maps every entry of STORAGE_TYPES, in any letter case, to storage", () => {
    fc.assert(
      fc.property(arbStorageTypeInRandomCase, (providerType) => {
        expect(resourceCategoryOf(providerType)).toBe("storage");
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
