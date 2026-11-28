// Property 1: Layout_Definition file round trip (parse then print then parse) (administration
// design.md, "Correctness Properties"; tasks.md, task 2.5).
//
// For all valid Layout_Definition files over any set of enabled Extension_Declarations, with
// entries of any declared Equipment_Kind and listed Racks of any declared Rack_Kind, parsing then
// printing then parsing produces an equivalent `LayoutDefinition`, and the printed file conforms to
// the published Rackwalk layout schema. The published schema is the JSON Schema document
// `RACKWALK_LAYOUT_SCHEMA`; the test reads it back with Zod's `z.fromJSONSchema`, so the check runs
// against the published document and not the Zod schema it was generated from.
//
// **Validates: Requirements 3.9, 3.10, 3.21**
import {
  parseLayoutDefinitionFile,
  printLayoutDefinitionFile,
  RACKWALK_LAYOUT_SCHEMA,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { arbLayoutDefinitionFile } from "./support/arb/definition-files.js";

const published = z.fromJSONSchema(RACKWALK_LAYOUT_SCHEMA);

describe("Property 1: Layout_Definition file round trip (parse then print then parse)", () => {
  it("parse then print then parse gives an equivalent definition that conforms to the published schema", () => {
    fc.assert(
      fc.property(arbLayoutDefinitionFile, (c) => {
        const first = parseLayoutDefinitionFile(c.text, c.declaredKinds);
        expect(first).toEqual({ ok: true, definition: c.definition });
        if (!first.ok) return;

        const printed = printLayoutDefinitionFile(first.definition);
        const second = parseLayoutDefinitionFile(printed, c.declaredKinds);
        expect(second).toEqual({ ok: true, definition: first.definition });

        // Printing is stable: the reparsed definition prints to the same text.
        if (second.ok) {
          expect(printLayoutDefinitionFile(second.definition)).toBe(printed);
        }

        const conforms = published.safeParse(JSON.parse(printed));
        expect(conforms.success, conforms.error?.message).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
