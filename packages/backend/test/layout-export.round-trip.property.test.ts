// Property 2: Layout export applies back to the same Layout (administration design.md,
// "Correctness Properties"; tasks.md, task 10.8).
//
// For all Data_Halls, Inventories (with entities of any declared kind), Previous_Layouts, layout
// options, and enabled Extension_Declarations, applying the Layout_Definition exported from a
// Data_Hall to the same Data_Hall with the same Inventory and the same enabled
// Extension_Declarations produces a Layout identical to the Data_Hall's Layout at export time.
//
// **Validates: Requirements 3.11, 3.12, 3.20**
//
// Each case is one input of `mapLayout` from hall-model's `arbLayoutInput`: an Inventory of the
// fixture registry or of `arbInventoryRegistry`, a Previous_Layout from earlier mappings or
// hand-built, and at times an applied Layout_Definition with valid and invalid entries. The test
// maps the input, the Layout at export time, and for every Data_Hall of that Layout:
// 1. computes the options in effect for the Data_Hall as `exportLayout` does
//    (`withLayoutDefinitionOptions` over the applied Layout_Definition of the Data_Hall, if any);
// 2. exports the Data_Hall with `layoutDefinitionOfDataHall`, prints the file with
//    `printLayoutDefinitionFile`, and reads it back with `parseLayoutDefinitionFile` over the
//    registry's declared kinds, so that the round trip runs through the file (Req 3.11);
// 3. maps the same input with the parsed Layout_Definition in place of the Data_Hall's applied one
//    (Req 3.20), with the Layout at export time as the Previous_Layout: the Previous_Layout is the
//    most recent stored Layout, which after the export-time mapping is that Layout. The original
//    Previous_Layout would not do: Row and Rack identifiers are never reused, so a Row that the
//    export-time mapping dropped and replaced at the same position has a fresh identifier there,
//    which a mapping from the original Previous_Layout with the Row listed does not give; and
// 4. checks that the Data_Hall of the mapping equals the Data_Hall at export time (Req 3.12), and
//    that the mapper skips no entry of the exported Layout_Definition.
// Counters at the end show that the cases held placed Equipment, applied Layout_Definitions, empty
// Racks, Rows of no Availability_Zone, and non-empty Previous_Layouts, so the checks were not
// vacuous.
import {
  type DataHall,
  type Layout,
  type LayoutDefinition,
  parseLayoutDefinitionFile,
  printLayoutDefinitionFile,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { layoutDefinitionOfDataHall } from "../src/administration/administration-service.js";
import { dataHallId } from "../src/core/keys.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { withLayoutDefinitionOptions } from "../src/layout/options.js";
import { declaredLayoutKindsOf } from "./support/arb/definition-files.js";
import { arbInventoryRegistry, FIXTURE_REGISTRY } from "./support/arb/inventory.js";
import { arbLayoutInput, type LayoutInputCase } from "./support/arb/layout.js";

const arbCase: fc.Arbitrary<LayoutInputCase> = fc
  .record({
    registry: fc.oneof(
      { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
      { arbitrary: arbInventoryRegistry, weight: 1 },
    ),
    fromMapper: fc.boolean(),
  })
  .chain(({ registry, fromMapper }) =>
    arbLayoutInput(fromMapper ? { registry, mapper: mapLayout } : { registry }),
  );

interface Seen {
  dataHalls: number;
  withEquipment: number;
  withAppliedDefinition: number;
  withEmptyRack: number;
  withRowOfNoZone: number;
  withPreviousLayout: number;
}

function hallOf(layout: Layout, id: DataHall["id"]): DataHall | undefined {
  return layout.dataHalls.find((hall) => hall.id === id);
}

/** The violations of Property 2 for one case. */
function violationsOf(c: LayoutInputCase, seen: Seen): string[] {
  const { input, registry } = c;
  const { connectionId } = input.inventory;
  const declaredKinds = declaredLayoutKindsOf(registry);
  const atExport = mapLayout(input).layout;
  const violations: string[] = [];

  for (const hall of atExport.dataHalls) {
    seen.dataHalls += 1;
    const applied =
      input.layoutDefinitions.find(
        (definition) => dataHallId(definition.connectionId, definition.regionName) === hall.id,
      ) ?? null;
    const options = withLayoutDefinitionOptions(input.options, applied, input.declarations);
    const exported = layoutDefinitionOfDataHall(hall, options, input.declarations);
    const text = printLayoutDefinitionFile(exported);
    const parsed = parseLayoutDefinitionFile(text, declaredKinds);
    if (!parsed.ok) {
      violations.push(
        `${hall.id}: the exported file does not parse: ${JSON.stringify(parsed.errors)}`,
      );
      continue;
    }

    // Applying the export replaces every Layout_Definition of the Data_Hall, including one that
    // the applied one shadowed.
    const others = input.layoutDefinitions.filter(
      (definition) => dataHallId(definition.connectionId, definition.regionName) !== hall.id,
    );
    const layoutDefinitions: LayoutDefinition[] = [...others, parsed.definition];
    // The Previous_Layout of the apply is the Layout stored after the export-time mapping, which
    // is the Layout at export time.
    const applyBack = mapLayout({ ...input, layoutDefinitions, previousLayout: atExport });
    const after = hallOf(applyBack.layout, hall.id);
    // The Layout is plain data that the mapper builds in one order, so equal Layouts give equal
    // JSON, and the first difference is easy to read from the two texts.
    const expected = JSON.stringify(hall);
    const actual = JSON.stringify(after ?? null);
    if (actual !== expected) {
      violations.push(`${hall.id}: applying the export gives ${actual}, expected ${expected}`);
    }
    const skipped = applyBack.skipped.filter(
      (record) => record.connectionId === connectionId && record.dataHall === hall.id,
    );
    if (skipped.length > 0) {
      violations.push(`${hall.id}: the mapper skips exported entries: ${JSON.stringify(skipped)}`);
    }

    const racks = hall.rows.flatMap((row) => row.racks);
    if (racks.some((rack) => rack.placements.length > 0)) seen.withEquipment += 1;
    if (applied !== null) seen.withAppliedDefinition += 1;
    if (racks.some((rack) => rack.placements.length === 0)) seen.withEmptyRack += 1;
    if (hall.rows.some((row) => row.availabilityZone === null)) seen.withRowOfNoZone += 1;
    if (hallOf(input.previousLayout, hall.id) !== undefined) seen.withPreviousLayout += 1;
  }
  return violations;
}

/** Each case maps its input once, and once more per Data_Hall, besides its earlier mappings. */
const TEST_TIMEOUT_MS = 60_000;

describe("Property 2: Layout export applies back to the same Layout", () => {
  it(
    "applying the Layout_Definition exported from a Data_Hall gives the Data_Hall's Layout at export time",
    () => {
      const seen: Seen = {
        dataHalls: 0,
        withEquipment: 0,
        withAppliedDefinition: 0,
        withEmptyRack: 0,
        withRowOfNoZone: 0,
        withPreviousLayout: 0,
      };
      fc.assert(
        fc.property(arbCase, (c) => {
          expect(violationsOf(c, seen)).toEqual([]);
        }),
        { numRuns: 200 },
      );

      expect(seen.dataHalls, "Data_Halls exported").toBeGreaterThan(0);
      expect(seen.withEquipment, "Data_Halls with Equipment").toBeGreaterThan(0);
      expect(
        seen.withAppliedDefinition,
        "Data_Halls with an applied Layout_Definition",
      ).toBeGreaterThan(0);
      expect(seen.withEmptyRack, "Data_Halls with an empty Rack").toBeGreaterThan(0);
      expect(seen.withRowOfNoZone, "Data_Halls with a Row of no Availability_Zone").toBeGreaterThan(
        0,
      );
      expect(seen.withPreviousLayout, "Data_Halls with a Previous_Layout").toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
