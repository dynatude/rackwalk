// Feature: hall-model, Property 39: A change of the Racks_Per_Row in effect reaches the hall part
//
// Pairs of WorldStates of one Cloud_Connection related by a reducer step: the `definitions` step,
// which replaces the Layout_Definitions and recomputes; the first full refresh, after which every
// Data_Hall is new; and a later full refresh that reports the same Inventory under the same
// settings. The hall part of each Data_Hall in `diff(prev, next)` holds a `racks-per-row` change
// exactly when the Data_Hall is new in `next` or its Racks_Per_Row in effect differs, as its last
// change, carrying the value that `layoutAndStateOf(next, id)` serves (Req 8.8). The value in
// effect is computed here without `racksPerRowOf`: the first Layout_Definition of the same
// Cloud_Connection that names the Data_Hall, where its value is a whole number from 1 to 50, else
// the Backend_Configuration value, else 20 (Req 3.22).
import type {
  ConnectionId,
  DataHallId,
  HallPart,
  Inventory,
  LayoutDefinition,
  LayoutOptions,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventory } from "../../test/support/arb/inventory.js";
import { arbLayoutDefinition } from "../../test/support/arb/layout.js";
import { dataHallId } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { layoutAndStateOf } from "../hall-data/hall-data-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { diff } from "./diff.js";
import { buildReverseIndex, createWorldState, recompute, type WorldState } from "./world-state.js";

const NOW = 2_000_000_000_000;
const REFRESH_INTERVAL = 30_000;
const DEFAULT_RACKS_PER_ROW = 20;

type StepKind = "definitions" | "first-refresh" | "refresh";

interface StepCase {
  readonly registry: ExtensionRegistry;
  readonly inventory: Inventory;
  readonly configured: number | undefined;
  readonly step: StepKind;
  readonly before: readonly LayoutDefinition[];
  readonly after: readonly LayoutDefinition[];
}

/** Layout_Definitions for some Data_Halls of the Inventory, with ignored and shadowed ones. */
function arbDefinitions(
  registry: ExtensionRegistry,
  inventory: Inventory,
  options: LayoutOptions,
): fc.Arbitrary<readonly LayoutDefinition[]> {
  if (inventory.regions.length === 0) {
    return fc.constant([]);
  }
  return fc
    .tuple(
      ...inventory.regions.map(({ name }) =>
        fc.option(arbLayoutDefinition({ inventory, registry, options, regionName: name }), {
          nil: undefined,
        }),
      ),
    )
    .map((cases) => cases.flatMap((c) => (c === undefined ? [] : c.layoutDefinitions)));
}

const arbStepCase: fc.Arbitrary<StepCase> = fc
  .record({
    inventoryCase: arbInventory({ maxConnections: 1 }),
    configured: fc.option(fc.integer({ min: 1, max: 50 }), { nil: undefined }),
    step: fc.constantFrom<StepKind>("definitions", "definitions", "first-refresh", "refresh"),
  })
  .chain(({ inventoryCase, configured, step }) => {
    const { registry } = inventoryCase;
    const inventory = inventoryCase.inventories[0] as Inventory;
    const options = resolveLayoutOptions({
      registry,
      config: configured === undefined ? {} : { racksPerRow: configured },
      layoutDefinition: null,
    });
    const definitions = arbDefinitions(registry, inventory, options);
    return definitions.chain((before) =>
      (step === "definitions"
        ? fc.oneof(fc.constant(before), definitions)
        : fc.constant(before)
      ).map((after): StepCase => ({ registry, inventory, configured, step, before, after })),
    );
  });

function worldOf(c: StepCase, layoutDefinitions: readonly LayoutDefinition[]): WorldState {
  const { registry } = c;
  return createWorldState({
    connectionId: c.inventory.connectionId,
    connectionName: "Racks lab",
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({
        registry,
        config: c.configured === undefined ? {} : { racksPerRow: c.configured },
        layoutDefinition: null,
      }),
      layoutDefinitions,
      configuredRules: [],
    },
    capabilitySet: [],
    refreshInterval: REFRESH_INTERVAL,
  });
}

function refreshed(state: WorldState, inventory: Inventory, now: number): WorldState {
  return recompute(
    { ...state, inventory, reverseIndex: buildReverseIndex(inventory), fullRefreshApplied: true },
    now,
  );
}

function statesOf(c: StepCase): { prev: WorldState; next: WorldState } {
  const empty = worldOf(c, c.before);
  if (c.step === "first-refresh") {
    return { prev: empty, next: refreshed(empty, c.inventory, NOW) };
  }
  const prev = refreshed(empty, c.inventory, NOW);
  if (c.step === "refresh") {
    return { prev, next: refreshed(prev, c.inventory, NOW + 1) };
  }
  const layoutDefinitions = [...c.after];
  return {
    prev,
    next: recompute({ ...prev, settings: { ...prev.settings, layoutDefinitions } }, NOW + 1),
  };
}

/** The Racks_Per_Row in effect for a Data_Hall, computed without `racksPerRowOf`. */
function racksPerRowOracle(
  definitions: readonly LayoutDefinition[],
  connectionId: ConnectionId,
  regionName: string,
  configured: number | undefined,
): number {
  const first = definitions.find(
    (definition) =>
      definition.connectionId === connectionId && definition.regionName === regionName,
  );
  const value = first?.options?.racksPerRow;
  if (value !== undefined && Number.isInteger(value) && value >= 1 && value <= 50) {
    return value;
  }
  return configured ?? DEFAULT_RACKS_PER_ROW;
}

describe("diff: the racks-per-row change", () => {
  it("Property 39: A change of the Racks_Per_Row in effect reaches the hall part", () => {
    let changedByDefinitions = 0;
    fc.assert(
      fc.property(arbStepCase, (c) => {
        const { prev, next } = statesOf(c);
        const connectionId = c.inventory.connectionId;
        const update = diff(prev, next);
        const prevHalls = new Set(prev.layout.dataHalls.map(({ id }) => id));
        const regionOf = new Map<DataHallId, string>(
          c.inventory.regions.map(({ name }) => [dataHallId(connectionId, name), name]),
        );
        const prevDefinitions = c.before;
        const nextDefinitions = c.after;

        for (const hall of next.layout.dataHalls) {
          const regionName = regionOf.get(hall.id);
          expect(regionName).toBeDefined();
          const region = regionName as string;
          const isNew = !prevHalls.has(hall.id);
          const was = racksPerRowOracle(prevDefinitions, connectionId, region, c.configured);
          const is = racksPerRowOracle(nextDefinitions, connectionId, region, c.configured);
          const served = layoutAndStateOf(next, hall.id)?.racksPerRow;
          expect(served).toBe(is);

          const part = update.parts.find(
            (p): p is HallPart => p.kind === "hall" && p.dataHall === hall.id,
          );
          const changes = part?.changes ?? [];
          const racksChanges = changes.filter(({ change }) => change === "racks-per-row");
          if (isNew || was !== is) {
            expect(racksChanges).toEqual([{ change: "racks-per-row", racksPerRow: is }]);
            expect(changes.at(-1)).toEqual({ change: "racks-per-row", racksPerRow: served });
            if (!isNew && c.step === "definitions") {
              changedByDefinitions += 1;
            }
          } else {
            expect(racksChanges).toEqual([]);
          }
        }
      }),
      { numRuns: 100 },
    );
    // Some runs change the value of a Data_Hall that both states hold.
    expect(changedByDefinitions).toBeGreaterThan(0);
  });
});
