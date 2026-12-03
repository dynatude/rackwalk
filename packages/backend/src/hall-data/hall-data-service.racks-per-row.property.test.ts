// Feature: hall-model, Property 38: The served Racks_Per_Row is the one in effect for the mapping.
// For every Backend_Configuration value of Racks_Per_Row, set or absent, every set of
// Layout_Definitions, every Inventory, and every Previous_Layout, the Layout and state of each
// Data_Hall carries as `racksPerRow` the value of the first Layout_Definition of the same
// Cloud_Connection that names the Data_Hall, where that value is a whole number from 1 to 50, else
// the configured value, else 20; and every Row of the Data_Hall's Layout holds at most that many
// Racks, each at a position from 1 to that number.
//
// **Validates: Requirements 8.2, 3.8, 3.22**
//
// The cases come from `arbLayoutInput` (task 20.4): an Inventory with a Previous_Layout from
// earlier mappings or hand-built, and, two times in three, Layout_Definitions whose first one names
// a Data_Hall of the Inventory, at times with a Racks_Per_Row outside 1 to 50, followed by one of
// another Cloud_Connection and one more of the same Data_Hall with another value. The WorldState
// carries the Previous_Layout as its stored Layout and receives one full refresh of the Inventory,
// as the running backend builds it. The oracle reads the Layout_Definitions directly and uses
// neither `racksPerRowOf` nor `layoutDefinitionFor`.
import {
  CORE_SETTING_RANGES,
  type DataHall,
  type LayoutDefinition,
  type LayoutOptions,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventoryRegistry } from "../../test/support/arb/inventory.js";
import { arbLayoutInput, type LayoutInputCase } from "../../test/support/arb/layout.js";
import { mapLayout } from "../layout/map-layout.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import { layoutAndStateOf } from "./hall-data-service.js";

const NOW = 1_950_000_000_000;
const REFRESH_INTERVAL = 30_000;
const DEFAULT_RACKS_PER_ROW = 20;

interface RacksPerRowCase {
  readonly mapping: LayoutInputCase;
  /** The Backend_Configuration's Racks_Per_Row, or undefined where it sets none. */
  readonly configured: number | undefined;
}

const arbMapping: fc.Arbitrary<LayoutInputCase> = fc.oneof(
  { arbitrary: arbLayoutInput({ mapper: mapLayout }), weight: 2 },
  { arbitrary: arbLayoutInput(), weight: 1 },
  {
    arbitrary: arbInventoryRegistry.chain((registry) =>
      arbLayoutInput({ registry, mapper: mapLayout }),
    ),
    weight: 2,
  },
);

/** Mostly small values, so that the Rows of small Inventories reach the limit. */
const arbConfigured: fc.Arbitrary<number | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.integer({ min: 1, max: 4 }),
  fc.integer({ min: 1, max: 50 }),
);

const arbCase: fc.Arbitrary<RacksPerRowCase> = fc.record({
  mapping: arbMapping,
  configured: arbConfigured,
});

/** The layout options without a Layout_Definition, with the configured Racks_Per_Row or 20. */
function optionsOf(c: RacksPerRowCase): LayoutOptions {
  return { ...c.mapping.input.options, racksPerRow: c.configured ?? DEFAULT_RACKS_PER_ROW };
}

function stateOf(c: RacksPerRowCase): WorldState {
  const { input, registry } = c.mapping;
  const state = createWorldState({
    connectionId: input.inventory.connectionId,
    settings: {
      registry,
      layoutOptions: optionsOf(c),
      layoutDefinitions: input.layoutDefinitions,
      configuredRules: [],
    },
    capabilitySet: [],
    refreshInterval: REFRESH_INTERVAL,
    storedLayout: input.previousLayout,
  });
  return applyRefresh(
    state,
    { inventory: input.inventory, order: { basis: "sequence", value: 1 } },
    NOW,
  );
}

/** The first Layout_Definition of the Data_Hall's Cloud_Connection that names the Data_Hall. */
function firstDefinitionOf(
  definitions: readonly LayoutDefinition[],
  hall: DataHall,
): LayoutDefinition | undefined {
  return definitions.find(
    (d) => d.connectionId === hall.connectionId && d.regionName === hall.regionName,
  );
}

function isWholeFrom1To50(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= 50;
}

/** The oracle of Property 38. */
function expectedRacksPerRow(c: RacksPerRowCase, hall: DataHall): number {
  const value = firstDefinitionOf(c.mapping.input.layoutDefinitions, hall)?.options?.racksPerRow;
  if (isWholeFrom1To50(value)) {
    return value;
  }
  return c.configured ?? DEFAULT_RACKS_PER_ROW;
}

function labelsOf(c: RacksPerRowCase, state: WorldState): Set<string> {
  const labels = new Set<string>([c.configured === undefined ? "unconfigured" : "configured"]);
  for (const ignored of c.mapping.definition?.ignored ?? []) {
    labels.add(ignored.label);
  }
  for (const hall of state.layout.dataHalls) {
    const definition = firstDefinitionOf(c.mapping.input.layoutDefinitions, hall);
    if (definition === undefined) {
      labels.add("hall-without-definition");
      continue;
    }
    const value = definition.options?.racksPerRow;
    labels.add(
      value === undefined
        ? "definition-without-value"
        : isWholeFrom1To50(value)
          ? "definition-value-in-effect"
          : "definition-value-out-of-range",
    );
    const limit = expectedRacksPerRow(c, hall);
    if (hall.rows.some((row) => row.racks.length === limit)) {
      labels.add("row-at-limit");
    }
  }
  return labels;
}

const TEST_TIMEOUT_MS = 120_000;

describe("Feature: hall-model, Property 38: The served Racks_Per_Row is the one in effect for the mapping", () => {
  it(
    "serves for every Data_Hall the Racks_Per_Row in effect, and no Row passes it",
    () => {
      fc.assert(
        fc.property(arbCase, (c) => {
          const state = stateOf(c);
          for (const hall of state.layout.dataHalls) {
            const expected = expectedRacksPerRow(c, hall);
            const response = layoutAndStateOf(state, hall.id);
            expect(response, hall.id).toBeDefined();
            expect(response?.racksPerRow, hall.id).toBe(expected);
            for (const row of hall.rows) {
              expect(row.racks.length, row.id).toBeLessThanOrEqual(expected);
              for (const rack of row.racks) {
                expect(rack.position, rack.id).toBeGreaterThanOrEqual(1);
                expect(rack.position, rack.id).toBeLessThanOrEqual(expected);
              }
            }
          }
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates configured and absent values, in-range, out-of-range, and absent definition values, ignored definitions, and full Rows",
    () => {
      const seen = new Set<string>();
      for (const c of fc.sample(arbCase, { numRuns: 200, seed: 38_038 })) {
        for (const label of labelsOf(c, stateOf(c))) {
          seen.add(label);
        }
      }
      for (const label of [
        "configured",
        "unconfigured",
        "other-connection",
        "shadowed",
        "hall-without-definition",
        "definition-value-in-effect",
        "definition-value-out-of-range",
        "row-at-limit",
      ]) {
        expect(seen, label).toContain(label);
      }
      expect(CORE_SETTING_RANGES.racksPerRow.default).toBe(DEFAULT_RACKS_PER_ROW);
    },
    TEST_TIMEOUT_MS,
  );
});
