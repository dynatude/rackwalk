// Feature: vm-operations, Property 18: Impact statement templates
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FieldScalar, FieldValue, FieldValues } from "./inventory.js";
import {
  fillImpactTemplate,
  type ImpactTemplatePart,
  type ImpactValues,
  NOT_REPORTED,
  parseImpactTemplate,
  printImpactTemplate,
} from "./operations.js";

/** Text without braces, the only characters that the template syntax reserves. */
const text = fc.string({ maxLength: 12 }).map((s) => s.replace(/[{}]/g, ""));

/** Field names: a small pool so that placeholders often hit a value, plus arbitrary names. */
const fieldName = fc.oneof(
  fc.constantFrom("name", "mac", "address", "tags", "constructor", "toString"),
  fc.string({ minLength: 1, maxLength: 8 }).filter((s) => !/[{}]/.test(s) && s !== "__proto__"),
);

const scalar: fc.Arbitrary<FieldScalar> = fc.oneof(
  fc.string({ maxLength: 8 }),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.integer(),
  fc.boolean(),
);
const fieldValue: fc.Arbitrary<FieldValue> = fc.oneof(scalar, fc.array(scalar, { maxLength: 3 }));
const fields: fc.Arbitrary<FieldValues> = fc.dictionary(fieldName, fieldValue, { maxKeys: 6 });

const part: fc.Arbitrary<ImpactTemplatePart> = fc.oneof(
  text.map((t) => ({ kind: "text", text: t }) as const),
  fieldName.map((field) => ({ kind: "target", field }) as const),
  fieldName.map((field) => ({ kind: "entity", field }) as const),
  fc.constant({ kind: "groupEntities" } as const),
);

const values: fc.Arbitrary<ImpactValues> = fc.record(
  {
    target: fields,
    entity: fields,
    groupEntities: fc.array(fc.string({ maxLength: 8 }), { maxLength: 3 }),
  },
  { requiredKeys: ["target", "groupEntities"] },
);

/** The template text that a sequence of segments stands for. */
function templateText(segments: readonly ImpactTemplatePart[]): string {
  return segments
    .map((s) =>
      s.kind === "text"
        ? s.text
        : s.kind === "groupEntities"
          ? "{groupEntities}"
          : `{${s.kind}.${s.field}}`,
    )
    .join("");
}

/** The expected filling of one segment, straight from Req 4.9. */
function expectedText(segment: ImpactTemplatePart, v: ImpactValues): string {
  const show = (value: FieldValue | undefined): string => {
    if (value === undefined) return NOT_REPORTED;
    if (Array.isArray(value)) return value.length === 0 ? NOT_REPORTED : value.join(", ");
    return String(value);
  };
  switch (segment.kind) {
    case "text":
      return segment.text;
    case "groupEntities":
      return show([...v.groupEntities]);
    case "target":
      return show(Object.hasOwn(v.target, segment.field) ? v.target[segment.field] : undefined);
    case "entity":
      return show(
        v.entity !== undefined && Object.hasOwn(v.entity, segment.field)
          ? v.entity[segment.field]
          : undefined,
      );
  }
}

describe("Property 18: Impact statement templates", () => {
  /** **Validates: Requirements 4.9** */
  it("prints the parsed template as the original text and fills each placeholder", () => {
    fc.assert(
      fc.property(fc.array(part, { maxLength: 10 }), values, (segments, v) => {
        const template = templateText(segments);
        const parsed = parseImpactTemplate(template);
        expect(parsed).toBeDefined();
        const parts = parsed ?? [];
        expect(printImpactTemplate(parts)).toBe(template);
        // Text parts are never empty and never adjacent.
        parts.forEach((p, i) => {
          if (p.kind !== "text") return;
          expect(p.text.length).toBeGreaterThan(0);
          expect(parts[i + 1]?.kind).not.toBe("text");
        });
        expect(fillImpactTemplate(parts, v)).toBe(segments.map((s) => expectedText(s, v)).join(""));
      }),
      { numRuns: 200 },
    );
  });
});
