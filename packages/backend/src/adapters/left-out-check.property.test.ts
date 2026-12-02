// Feature: generic-resources, Property 11: The Left_Out_Check agrees with the fallback-kind classifier.
// For all lists of types to leave out and all provider types, including entries and types that
// differ only in letter case or in surrounding white space, `buildLeftOutCheck(list)(type)` is true
// exactly when `classifyFallbackResources` with that list, no reported identifier, and one resource
// of that type gives no entity, and exactly when the type equals an entry of the list.
//
// **Validates: Requirements 10.11, 10.12**
//
// The types come from a few base types and their case and white-space variants, so the lists and
// the type often hold strings that differ only in case or padding.
import type { ProviderId, RawFallbackResource } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { classifyFallbackResources } from "./fallback-classifier.js";
import { buildLeftOutCheck } from "./left-out-check.js";

const BASE_TYPES = ["AWS::EC2::Volume", "Microsoft.Compute/disks", "s3:bucket", "rds:db"] as const;

/** A base type, or one changed in letter case, padded with white space, or both. */
const providerTypeArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom(...BASE_TYPES),
    fc.constantFrom("same", "lower", "upper"),
    fc.constantFrom("", " ", "\t"),
    fc.constantFrom("", " ", "\n"),
  )
  .map(([base, letterCase, before, after]) => {
    const cased =
      letterCase === "lower"
        ? base.toLowerCase()
        : letterCase === "upper"
          ? base.toUpperCase()
          : base;
    return `${before}${cased}${after}`;
  });

function resourceOf(providerType: string): RawFallbackResource {
  return {
    providerId: "res-1" as ProviderId,
    providerType,
    name: "res-1",
    region: "region-1",
    healthSignals: [],
    fields: {},
  };
}

describe("Property 11: the Left_Out_Check agrees with the fallback-kind classifier", () => {
  it("leaves a type out exactly when the classifier drops it and the list holds the same string", () => {
    fc.assert(
      fc.property(
        fc.array(providerTypeArb, { maxLength: 6 }),
        providerTypeArb,
        (list, providerType) => {
          const leftOut = buildLeftOutCheck(list)(providerType);
          const kept = classifyFallbackResources({
            resources: [resourceOf(providerType)],
            reportedProviderIds: [],
            excludedResourceTypes: list,
          });
          expect(leftOut).toBe(kept.length === 0);
          expect(leftOut).toBe(list.some((entry) => entry === providerType));
        },
      ),
      { numRuns: 200 },
    );
  });
});
