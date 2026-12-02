// Feature: network-topology, Property 17: A reader counts toward the features it lists only.
// For all declarations, Provider_Supports, and readers, a reader that lists `features` contributes
// its kinds to the coverage of exactly the listed features, a reader without `features`
// contributes its kinds to every feature as before, and `providerCapabilitySet` therefore includes
// a feature exactly where the kinds of the readers that serve it and the Operations of the
// Provider_Support cover its part of every declaration.
//
// **Validates: Requirements 1.8, 5.15, 5.17, 5.20**
//
// The declarations are generated with only the parts that the coverage rule reads
// (`capabilityFeatures`, no Association_Kinds, no Operations), over small pools of kinds,
// Operations, and feature ids, so that readers often serve a feature through another reader's
// listing or miss it. The expected coverage is computed from the per-reader rule of the property,
// independently of `coversFeature`.
import type {
  ExtensionDeclaration,
  FeatureId,
  KindName,
  OperationName,
  ProviderKindReader,
  ProviderSupport,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  declarationFeatures,
  type ExtensionRegistry,
  type ResolvedFeature,
} from "../extensions/registry.js";
import { coversFeature, providerCapabilitySet } from "./provider-support.js";

const KINDS = ["k0", "k1", "k2", "k3", "k4"] as KindName[];
const OPERATIONS = ["op0", "op1", "op2"] as OperationName[];
const FEATURES = ["rf-0", "rf-1", "rf-2", "rf-3"] as FeatureId[];

const noRead = () => Promise.resolve({ entities: [], components: [], links: [] });

const arbReader: fc.Arbitrary<ProviderKindReader<unknown>> = fc
  .record({
    kinds: fc.subarray(KINDS),
    features: fc.option(fc.subarray(FEATURES), { nil: undefined }),
  })
  .map(({ kinds, features }) => ({
    kinds,
    ...(features !== undefined ? { features } : {}),
    read: noRead,
  }));

const arbSupport: fc.Arbitrary<ProviderSupport> = fc
  .record({
    readers: fc.array(arbReader, { maxLength: 4 }),
    operations: fc.subarray(OPERATIONS),
    features: fc.option(fc.subarray(FEATURES), { nil: undefined }),
  })
  .map(({ readers, operations, features }) => ({
    readers,
    operations: operations.map((operation) => ({
      operation,
      run: () => Promise.reject(new Error("not run")),
    })),
    ...(features !== undefined ? { features } : {}),
  }));

const arbCapabilityFeatures = fc.uniqueArray(
  fc.record({
    id: fc.constantFrom(...FEATURES),
    kinds: fc.subarray(KINDS),
    operations: fc.subarray(OPERATIONS),
  }),
  { selector: (feature) => feature.id, minLength: 1, maxLength: FEATURES.length },
);

/** One generated Extension: its declaration's features and its AWS Provider_Support, if any. */
const arbExtension = fc.record({
  capabilityFeatures: arbCapabilityFeatures,
  support: fc.option(arbSupport, { nil: undefined }),
});

function declarationOf(name: string, capabilityFeatures: unknown): ExtensionDeclaration {
  return {
    name,
    capabilityFeatures,
    associationKinds: [],
    operations: [],
  } as unknown as ExtensionDeclaration;
}

/** The expected coverage of one part, by the per-reader rule of Property 17. */
function expectedCover(
  support: ProviderSupport,
  part: Pick<ResolvedFeature, "id" | "kinds" | "operations">,
): boolean {
  if (part.kinds.length === 0 && part.operations.length === 0) {
    return support.features?.includes(part.id) ?? false;
  }
  const served = (kind: KindName) =>
    support.readers.some(
      (reader) =>
        reader.kinds.includes(kind) &&
        (reader.features === undefined || reader.features.includes(part.id)),
    );
  const runs = (operation: OperationName) =>
    support.operations.some((entry) => entry.operation === operation);
  return part.kinds.every(served) && part.operations.every(runs);
}

describe("Property 17: A reader counts toward the features it lists only", () => {
  it("coversFeature counts a listing reader toward its listed features only", () => {
    fc.assert(
      fc.property(arbSupport, arbCapabilityFeatures, (support, capabilityFeatures) => {
        for (const part of declarationFeatures(declarationOf("x", capabilityFeatures))) {
          expect(coversFeature(support, part)).toBe(expectedCover(support, part));
          // A reader whose listing leaves the feature out adds nothing to that feature.
          const withOther: ProviderSupport = {
            ...support,
            readers: [
              ...support.readers,
              {
                kinds: [...KINDS],
                features: FEATURES.filter((id) => id !== part.id),
                read: noRead,
              },
            ],
          };
          expect(coversFeature(withOther, part)).toBe(coversFeature(support, part));
          // Dropping a reader's listing makes its kinds count toward every feature.
          const unlisted: ProviderSupport = {
            ...support,
            readers: support.readers.map(({ features: _features, ...reader }) => reader),
          };
          expect(coversFeature(unlisted, part)).toBe(
            expectedCover({ ...support, readers: unlisted.readers }, part),
          );
        }
      }),
      { numRuns: 200 },
    );
  });

  it("providerCapabilitySet holds a feature exactly where every declaring part is covered", () => {
    fc.assert(
      fc.property(fc.array(arbExtension, { minLength: 1, maxLength: 3 }), (extensions) => {
        const declarations = extensions.map((extension, index) => {
          const name = `ext-${index}`;
          return {
            name,
            declaration: declarationOf(name, extension.capabilityFeatures),
            module: {
              providerSupports: extension.support === undefined ? {} : { aws: extension.support },
            },
          };
        });
        const registry = { declarations } as unknown as Pick<ExtensionRegistry, "declarations">;
        const set = providerCapabilitySet(registry, "aws", {
          changeEvents: false,
          capabilityRemovals: [],
          activityInterval: 1_000,
        });

        const expected: FeatureId[] = [];
        for (const id of FEATURES) {
          const parts = extensions.flatMap((extension, index) =>
            declarationFeatures(declarationOf(`ext-${index}`, extension.capabilityFeatures))
              .filter((part) => part.id === id)
              .map((part) => ({ part, support: extension.support })),
          );
          if (
            parts.length > 0 &&
            parts.every(
              ({ part, support }) => support !== undefined && expectedCover(support, part),
            )
          ) {
            expected.push(id);
          }
        }
        expect([...set].sort()).toEqual(expected.sort());
      }),
      { numRuns: 200 },
    );
  });
});
