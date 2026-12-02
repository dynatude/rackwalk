// Feature: network-topology, Property 19: The face marker follows the first matching variant
// (network-topology design.md, Correctness Properties; tasks.md, task 18.4).
//
// **Validates: Requirements 10.12**
//
// For all Equipment appearances with any marker variants and all entity fields, `markerOf` gives
// the marker of the first variant whose field holds a text value equal to one of its values without
// regard to letter case, and the appearance's own marker where no variant matches.
import type { FieldValue } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type FaceMarker,
  type MarkerPattern,
  type MarkerVariant,
  markerOf,
} from "./appearances.js";

const PATTERNS: readonly MarkerPattern[] = [
  "diagonal-hatch-band",
  "dot-grid-band",
  "port-row-band",
  "dashed-port-row-band",
  "stacked-bar-band",
];
const FIELD_NAMES = ["represents", "kind", "tier"] as const;
const WORDS = ["subnet", "virtual network", "vlan", "Port Group", "VSW"] as const;

/** A word from a small pool, each letter in a random case, so that values collide case-blind. */
const arbCasedWord = fc
  .tuple(fc.constantFrom(...WORDS), fc.array(fc.boolean(), { minLength: 16, maxLength: 16 }))
  .map(([word, upper]) =>
    [...word].map((ch, i) => (upper[i] === true ? ch.toUpperCase() : ch.toLowerCase())).join(""),
  );

const arbMarker: fc.Arbitrary<FaceMarker> = fc.record({
  pattern: fc.constantFrom(...PATTERNS),
  weight: fc.constantFrom("bold" as const, "regular" as const),
  text: fc.string({ minLength: 1, maxLength: 6 }),
  faces: fc.constantFrom(["front"] as const, ["rear"] as const, ["front", "rear"] as const),
});

const arbVariant: fc.Arbitrary<MarkerVariant> = fc.record({
  name: fc.string({ minLength: 1, maxLength: 8 }),
  field: fc.constantFrom(...FIELD_NAMES),
  values: fc.array(arbCasedWord, { maxLength: 3 }),
  marker: arbMarker,
});

const arbFieldValue: fc.Arbitrary<FieldValue> = fc.oneof(
  { arbitrary: arbCasedWord, weight: 4 },
  { arbitrary: fc.integer(), weight: 1 },
  { arbitrary: fc.boolean(), weight: 1 },
  { arbitrary: fc.array(arbCasedWord, { maxLength: 2 }), weight: 1 },
);

const arbFields = fc.option(
  fc.dictionary(fc.constantFrom(...FIELD_NAMES), arbFieldValue, { maxKeys: FIELD_NAMES.length }),
  { nil: undefined },
);

/** The marker that the property states, computed straight from its wording. */
function expectedMarker(
  marker: FaceMarker | undefined,
  variants: readonly MarkerVariant[] | undefined,
  fields: Readonly<Record<string, FieldValue>> | undefined,
): FaceMarker | undefined {
  const matching = (variants ?? []).find((variant) => {
    const value = fields?.[variant.field];
    return (
      typeof value === "string" &&
      variant.values.some((v) => v.toLocaleLowerCase("en") === value.toLocaleLowerCase("en"))
    );
  });
  return matching === undefined ? marker : matching.marker;
}

describe("Property 19: The face marker follows the first matching variant", () => {
  it("gives the first matching variant's marker, else the appearance's own", () => {
    fc.assert(
      fc.property(
        fc.option(arbMarker, { nil: undefined }),
        fc.option(fc.array(arbVariant, { maxLength: 4 }), { nil: undefined }),
        arbFields,
        (marker, variants, fields) => {
          const appearance = { marker, markerVariants: variants };
          expect(markerOf(appearance, fields)).toBe(expectedMarker(marker, variants, fields));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("picks a variant whose value differs from the field only in letter case, ahead of later matches", () => {
    fc.assert(
      fc.property(
        arbMarker,
        fc.array(arbVariant, { maxLength: 3 }),
        arbVariant,
        fc.array(arbVariant, { maxLength: 3 }),
        arbCasedWord,
        (base, before, target, after, word) => {
          // The variants before the target look at another field, so none of them can match.
          const earlier = before.map((v) => ({ ...v, field: "other" }));
          const chosen = { ...target, values: [...target.values, word.toUpperCase()] };
          const fields = { [chosen.field]: word.toLowerCase() };
          const appearance = { marker: base, markerVariants: [...earlier, chosen, ...after] };
          expect(markerOf(appearance, fields)).toBe(chosen.marker);
        },
      ),
      { numRuns: 100 },
    );
  });
});
