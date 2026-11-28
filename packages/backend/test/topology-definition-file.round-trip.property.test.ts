// Property 3: Topology_Definition file round trip (parse then print then parse) (administration
// design.md, "Correctness Properties"; tasks.md, task 2.6).
//
// For all valid Topology_Definition files over any set of enabled Extension_Declarations, with
// entries of every declared Topology_Definition entry kind, parsing then printing then parsing
// produces an equivalent `TopologyDefinitionFile`, and the printed file conforms to the published
// Rackwalk topology schema. The published schema is the JSON Schema of `rackwalkTopologySchema`;
// the test reads it back with Zod's `z.fromJSONSchema`, so the check runs against the published
// document and not the Zod schema it was generated from.
//
// **Validates: Requirements 5.2, 5.16, 5.17**
import {
  parseTopologyDefinitionFile,
  printTopologyDefinitionFile,
  rackwalkTopologySchema,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { arbTopologyDefinitionFile } from "./support/arb/definition-files.js";

describe("Property 3: Topology_Definition file round trip (parse then print then parse)", () => {
  it("parse then print then parse gives an equivalent file that conforms to the published schema", () => {
    fc.assert(
      fc.property(arbTopologyDefinitionFile, (c) => {
        const first = parseTopologyDefinitionFile(c.text, c.declarations);
        expect(first).toEqual({ ok: true, definition: c.file });
        if (!first.ok) return;

        const printed = printTopologyDefinitionFile(first.definition);
        const second = parseTopologyDefinitionFile(printed, c.declarations);
        expect(second).toEqual({ ok: true, definition: first.definition });

        // Printing is stable: the reparsed file prints to the same text.
        if (second.ok) {
          expect(printTopologyDefinitionFile(second.definition)).toBe(printed);
        }

        const published = z.fromJSONSchema(rackwalkTopologySchema(c.declarations));
        const conforms = published.safeParse(JSON.parse(printed));
        expect(conforms.success, conforms.error?.message).toBe(true);
        // The published schema is strict, so the check above is not vacuous.
        const extra = { ...(JSON.parse(printed) as object), unexpected: true };
        expect(published.safeParse(extra).success).toBe(false);
      }),
      { numRuns: 200 },
    );
  });
});
