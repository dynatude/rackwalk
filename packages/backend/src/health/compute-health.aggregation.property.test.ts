// Feature: hall-model, Property 18: Health aggregation (worst-wins, total, with reasons).
// For all Inventories, Layouts, and Health_Rules, the Health_Aggregator assigns exactly one
// Health_State to every VM, Host, Extension entity, Component, Link, Equipment item, Rack, Row, and
// Data_Hall; each Equipment item's state is the most severe by Severity_Order of its entity's state
// and its counted Components' states; each Rack's, Row's, and Data_Hall's state is the most severe
// of its included contents, or Healthy when it includes none; and every Degraded, Critical, or
// Unknown state carries a recorded reason.
//
// **Validates: Requirements 4.1, 4.4, 4.5, 4.7, 4.11, 4.14, 4.16**
//
// The cases: a registry of any kind that `arbInventoryRegistry` gives (the Compute_Extension with
// the fixture Extension, the Compute_Extension alone, generated declaration sets, and no Extension),
// an Inventory and the Layout that the real `mapLayout` maps from it (`arbLayoutInput`), the
// Inventory's Health_Signals restamped inside and outside the Staleness_Threshold
// (`arbInventoryReceipts`), and random configured Health_Rules for the registry's kinds
// (`arbConfiguredHealthRulesFor`). The Layout is then thinned: some Racks lose all their Equipment,
// and some Data_Halls gain a Row without Racks, so that Racks and Rows with no contents occur.
//
// The oracle is independent of the aggregation code. It ranks the Health_States by its own table of
// the Severity_Order and reads from the registry, not from `computeHealth`, which Component_Kinds
// count toward their Equipment and which kinds declare the no-data opt-outs. It takes the
// Health_State of each entity and Component from `result.items`: how the Health_Rules rate a single
// item is the subject of Properties 20 and 21, and this property checks what is built from them.
// Whether an item received an input Health_Signal within the Staleness_Threshold comes from the
// input Health_Signals that `buildHealthInputIndex` assembles (Req 4.17 to 4.20), compared with the
// threshold here. The arbitraries never stamp a signal on the threshold itself.
//
// The criteria of what is left out of an aggregate are those of Req 4.21 and 4.22:
// - a Component counts toward its Equipment when its Component_Kind counts toward the Equipment,
//   unless the kind declares the no-data opt-out and the Component received no input Health_Signal
//   within the Staleness_Threshold;
// - an Equipment item counts toward its Rack unless its Equipment_Kind declares the no-data opt-out
//   and its entity received no input Health_Signal within the Staleness_Threshold.
// Links count toward nothing (Req 4.15), so the oracle never reads them for an aggregate.
//
// Reasons (Req 4.11): every Degraded, Critical, or Unknown state carries a reason; a Degraded or
// Critical entity, Component, or Link names the Health_Rule that matched; and an aggregated
// non-Healthy state names in `determinedBy` one of its included contents with the same state.
//
// The test collects every violation of a case, each naming its criterion and the place, so that a
// counterexample reports all of them at once, and counts the edge cases so that the property is not
// vacuous.
import type {
  DataHall,
  DataHallId,
  EntityKey,
  HealthEntry,
  HealthState,
  Inventory,
  ItemKey,
  KindName,
  Layout,
  Row,
  RowId,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbConfiguredHealthRulesFor,
  arbInventoryReceipts,
  type HealthClock,
} from "../../test/support/arb/health.js";
import { arbInventoryRegistry, FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { arbLayoutInput } from "../../test/support/arb/layout.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { mapLayout } from "../layout/map-layout.js";
import { computeHealth, type HealthResult } from "./compute-health.js";
import { buildHealthInputIndex } from "./inputs.js";

// ---------------------------------------------------------------------------------------------
// The oracle's Severity_Order
// ---------------------------------------------------------------------------------------------

/** The rank of each Health_State, most severe first (shared glossary, Severity_Order). */
const RANK: Readonly<Record<HealthState, number>> = {
  Critical: 0,
  Degraded: 1,
  Unknown: 2,
  Healthy: 3,
};

const STATES: readonly HealthState[] = ["Critical", "Degraded", "Unknown", "Healthy"];

/** The most severe of the states, or Healthy for none (Req 4.16). */
function worstOf(states: readonly HealthState[]): HealthState {
  let worst: HealthState = "Healthy";
  for (const state of states) {
    if (RANK[state] < RANK[worst]) {
      worst = state;
    }
  }
  return worst;
}

// ---------------------------------------------------------------------------------------------
// The case
// ---------------------------------------------------------------------------------------------

interface AggregationCase {
  readonly registry: ExtensionRegistry;
  readonly inventory: Inventory;
  readonly layout: Layout;
  readonly clock: HealthClock;
  readonly configuredRules: Parameters<typeof computeHealth>[0]["configuredRules"];
}

/**
 * The Layout with the Equipment of some Racks removed and an empty Row added to some Data_Halls,
 * as the values of `tape` say, so that Racks and Rows without contents occur.
 */
function thinned(layout: Layout, tape: readonly number[]): Layout {
  let position = 0;
  const next = (): number => tape[position++ % Math.max(tape.length, 1)] ?? 1;
  return {
    dataHalls: layout.dataHalls.map((hall): DataHall => {
      const rows = hall.rows.map(
        (row): Row => ({
          ...row,
          racks: row.racks.map((rack) => (next() === 0 ? { ...rack, placements: [] } : rack)),
        }),
      );
      if (next() === 0) {
        const last = Math.max(0, ...rows.map((row) => row.position));
        rows.push({
          id: `${hall.id}:empty-row` as RowId,
          position: last + 1,
          availabilityZone: null,
          racks: [],
        });
      }
      return { ...hall, rows };
    }),
  };
}

const arbCase: fc.Arbitrary<AggregationCase> = arbInventoryRegistry.chain((registry) =>
  fc
    .oneof(arbLayoutInput({ registry, mapper: mapLayout }), arbLayoutInput({ registry }))
    .chain((c) =>
      fc
        .record({
          receipts: arbInventoryReceipts(c.input.inventory),
          configuredRules: arbConfiguredHealthRulesFor(registry),
          tape: fc.array(fc.nat({ max: 3 }), { maxLength: 24 }),
        })
        .map(({ receipts, configuredRules, tape }) => ({
          registry,
          // The restamp changes only receipt times, so the Layout of the Inventory still holds.
          inventory: receipts.inventory,
          layout: thinned(mapLayout(c.input).layout, tape),
          clock: receipts.clock,
          configuredRules,
        })),
    ),
);

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

/** Edge cases seen across the run. */
interface Seen {
  cases: number;
  generatedRegistry: number;
  equipment: number;
  equipmentSetByComponent: number;
  componentNotCounting: number;
  componentLeftOut: number;
  equipmentLeftOut: number;
  rackOfOnlyLeftOut: number;
  emptyRack: number;
  emptyRow: number;
  rackStates: Record<HealthState, number>;
  hallStates: Record<HealthState, number>;
}

function newSeen(): Seen {
  const counts = (): Record<HealthState, number> => ({
    Critical: 0,
    Degraded: 0,
    Unknown: 0,
    Healthy: 0,
  });
  return {
    cases: 0,
    generatedRegistry: 0,
    equipment: 0,
    equipmentSetByComponent: 0,
    componentNotCounting: 0,
    componentLeftOut: 0,
    equipmentLeftOut: 0,
    rackOfOnlyLeftOut: 0,
    emptyRack: 0,
    emptyRow: 0,
    rackStates: counts(),
    hallStates: counts(),
  };
}

/** One included content of an aggregate: its key and its state in the result. */
interface Content {
  readonly key: string;
  readonly state: HealthState;
}

/** Every violation of Property 18 in the result of the case. */
function aggregationViolations(c: AggregationCase, result: HealthResult, seen: Seen): string[] {
  const { registry, inventory, layout, clock } = c;
  const violations: string[] = [];

  // Whether an item received an input Health_Signal within the Staleness_Threshold.
  const inputIndex = buildHealthInputIndex(inventory, registry.declarations);
  const oldest = clock.now - clock.stalenessThresholdMs;
  const hasRecentInput = (key: ItemKey): boolean => {
    const inputs = inputIndex.inputsOf(key);
    if (inputs === undefined) {
      return false;
    }
    return [inputs.own, ...inputs.related.map(({ signals }) => signals)].some((signals) =>
      signals.some(({ reportedAt }) => reportedAt > oldest),
    );
  };

  const isState = (value: unknown): value is HealthState =>
    typeof value === "string" && STATES.includes(value as HealthState);

  /**
   * Req 4.11: a non-Healthy state carries a reason. `HealthEntry` requires it by type; the check
   * reads the entry loosely, so that it also holds at run time.
   */
  const checkReason = (what: string, entry: HealthEntry): void => {
    const { reason }: { reason?: unknown } = entry;
    if (entry.state !== "Healthy" && reason === undefined) {
      violations.push(`Req 4.11: ${what} is ${entry.state} without a reason`);
    }
  };

  /** Req 4.7, 4.11: an aggregate is the worst of its contents and names one that set it. */
  const checkAggregate = (
    criterion: string,
    what: string,
    entry: HealthEntry | undefined,
    contents: readonly Content[],
  ): HealthState | undefined => {
    if (entry === undefined) {
      violations.push(`Req 4.1: ${what} has no Health_State`);
      return undefined;
    }
    const state: unknown = entry.state;
    if (!isState(state)) {
      violations.push(`Req 4.1: ${what} has the Health_State ${String(state)}`);
      return undefined;
    }
    const expected = worstOf(contents.map(({ state }) => state));
    if (entry.state !== expected) {
      violations.push(
        `${criterion}: ${what} is ${entry.state}, the most severe of its ${contents.length} included contents is ${expected}`,
      );
    }
    checkReason(what, entry);
    if (entry.state !== "Healthy" && entry.reason !== undefined) {
      const by = entry.reason.determinedBy;
      const determiner = contents.find(({ key }) => key === by);
      if (determiner === undefined || determiner.state !== entry.state) {
        violations.push(
          `Req 4.11: ${what} is ${entry.state} and names ${String(by)}, not an included content in that state`,
        );
      }
    }
    return entry.state;
  };

  // --- Req 4.1, 4.11: every entity, Component, and Link has one Health_State with a reason. ---
  const itemKeys = new Set<ItemKey>([
    ...inventory.entities.map(({ key }) => key),
    ...inventory.components.map(({ key }) => key),
    ...inventory.links.map(({ key }) => key),
  ]);
  for (const key of itemKeys) {
    const entry = result.items.get(key);
    if (entry === undefined) {
      violations.push(`Req 4.1: the item ${key} has no Health_State`);
      continue;
    }
    const state: unknown = entry.state;
    if (!isState(state)) {
      violations.push(`Req 4.1: the item ${key} has the Health_State ${String(state)}`);
      continue;
    }
    checkReason(`the item ${key}`, entry);
    if ((entry.state === "Degraded" || entry.state === "Critical") && !entry.reason?.rule) {
      violations.push(`Req 4.11: the item ${key} is ${entry.state} without its Health_Rule`);
    }
  }
  for (const key of result.items.keys()) {
    if (!itemKeys.has(key)) {
      violations.push(`Req 4.1: ${key} is rated but is no item of the Inventory`);
    }
  }

  // --- What the registry declares about counting toward aggregates. ---
  const componentsOf = new Map<EntityKey, { key: ItemKey; kind: KindName }[]>();
  for (const component of inventory.components) {
    const list = componentsOf.get(component.entityKey) ?? [];
    list.push(component);
    componentsOf.set(component.entityKey, list);
  }
  const componentCounting = (kind: KindName): { counts: boolean; optOut: boolean } => {
    const declared = registry.kind(kind);
    return declared?.category === "component"
      ? { counts: declared.decl.countsTowardEquipment, optOut: declared.decl.noDataOptOut === true }
      : { counts: false, optOut: false };
  };
  const equipmentOptsOut = (kind: KindName): boolean => {
    const declared = registry.kind(kind);
    return declared?.category === "equipment" && declared.decl.noDataOptOut === true;
  };
  const itemState = (key: ItemKey): HealthState | undefined => result.items.get(key)?.state;

  // --- Req 4.4, 4.5, 4.14, 4.7, 4.16: Equipment, Racks, Rows, and Data_Halls. ---
  const placed = new Set<EntityKey>();
  const rackIds = new Set<string>();
  const rowIds = new Set<string>();
  const hallIds = new Set<DataHallId>();
  for (const hall of layout.dataHalls) {
    hallIds.add(hall.id);
    const rowContents: Content[] = [];
    for (const row of hall.rows) {
      rowIds.add(row.id);
      const rackContents: Content[] = [];
      if (row.racks.length === 0) {
        seen.emptyRow += 1;
      }
      for (const rack of row.racks) {
        rackIds.add(rack.id);
        const equipmentContents: Content[] = [];
        if (rack.placements.length === 0) {
          seen.emptyRack += 1;
        }
        for (const placement of rack.placements) {
          const { entityKey } = placement;
          placed.add(entityKey);
          seen.equipment += 1;
          const entityState = itemState(entityKey);
          if (entityState === undefined) {
            violations.push(`Req 4.1: the entity ${entityKey} of an Equipment item has no state`);
            continue;
          }
          const contents: Content[] = [{ key: entityKey, state: entityState }];
          for (const component of componentsOf.get(entityKey) ?? []) {
            const { counts, optOut } = componentCounting(component.kind);
            const state = itemState(component.key);
            if (state === undefined) {
              continue;
            }
            if (!counts) {
              seen.componentNotCounting += 1;
              continue;
            }
            if (optOut && !hasRecentInput(component.key)) {
              seen.componentLeftOut += 1;
              continue;
            }
            contents.push({ key: component.key, state });
          }
          const equipmentState = checkAggregate(
            "Req 4.4, 4.5, 4.14",
            `the Equipment item of ${entityKey}`,
            result.equipment.get(entityKey),
            contents,
          );
          if (equipmentState === undefined) {
            continue;
          }
          if (RANK[equipmentState] < RANK[entityState]) {
            seen.equipmentSetByComponent += 1;
          }
          if (equipmentOptsOut(placement.equipmentKind) && !hasRecentInput(entityKey)) {
            seen.equipmentLeftOut += 1;
            continue;
          }
          equipmentContents.push({ key: entityKey, state: equipmentState });
        }
        if (rack.placements.length > 0 && equipmentContents.length === 0) {
          seen.rackOfOnlyLeftOut += 1;
        }
        const rackState = checkAggregate(
          "Req 4.7, 4.16",
          `the Rack ${rack.id}`,
          result.racks.get(rack.id),
          equipmentContents,
        );
        if (rackState !== undefined) {
          seen.rackStates[rackState] += 1;
          rackContents.push({ key: rack.id, state: rackState });
        }
      }
      const rowState = checkAggregate(
        "Req 4.7, 4.16",
        `the Row ${row.id}`,
        result.rows.get(row.id),
        rackContents,
      );
      if (rowState !== undefined) {
        rowContents.push({ key: row.id, state: rowState });
      }
    }
    const hallState = checkAggregate(
      "Req 4.7, 4.16",
      `the Data_Hall ${hall.id}`,
      result.dataHalls.get(hall.id),
      rowContents,
    );
    if (hallState !== undefined) {
      seen.hallStates[hallState] += 1;
    }
  }

  // --- Req 4.1: nothing else is rated. ---
  const extra = <K extends string>(what: string, keys: Iterable<K>, expected: ReadonlySet<K>) => {
    for (const key of keys) {
      if (!expected.has(key)) {
        violations.push(`Req 4.1: ${what} ${key} is rated but is not in the Layout`);
      }
    }
  };
  extra("the Equipment item of", result.equipment.keys(), placed);
  extra<string>("the Rack", result.racks.keys(), rackIds);
  extra<string>("the Row", result.rows.keys(), rowIds);
  extra("the Data_Hall", result.dataHalls.keys(), hallIds);
  return violations;
}

describe("Feature: hall-model, Property 18: Health aggregation (worst-wins, total, with reasons)", () => {
  it("rates everything once, aggregates worst-wins over the included contents or Healthy, and records reasons", () => {
    const seen = newSeen();
    fc.assert(
      fc.property(arbCase, (c) => {
        seen.cases += 1;
        if (c.registry !== FIXTURE_REGISTRY && c.registry.declarations.length > 0) {
          seen.generatedRegistry += 1;
        }
        const result = computeHealth({
          inventory: c.inventory,
          layout: c.layout,
          configuredRules: c.configuredRules,
          declarations: c.registry.declarations,
          now: c.clock.now,
          refreshIntervalMs: c.clock.refreshIntervalMs,
        });
        expect(aggregationViolations(c, result, seen)).toEqual([]);
      }),
      { numRuns: 200 },
    );

    // The edge cases occurred, so the checks above were not vacuous.
    expect(seen.cases).toBeGreaterThanOrEqual(100);
    expect(seen.generatedRegistry, "cases under other registries").toBeGreaterThan(0);
    expect(seen.equipment, "Equipment items").toBeGreaterThan(0);
    expect(
      seen.equipmentSetByComponent,
      "Equipment items set by a Component more severe than the entity",
    ).toBeGreaterThan(0);
    expect(seen.componentNotCounting, "Components of a kind that does not count").toBeGreaterThan(
      0,
    );
    expect(seen.componentLeftOut, "opted-out Components without recent signals").toBeGreaterThan(0);
    expect(seen.equipmentLeftOut, "opted-out Equipment without recent signals").toBeGreaterThan(0);
    expect(seen.rackOfOnlyLeftOut, "Racks of only left-out Equipment").toBeGreaterThan(0);
    expect(seen.emptyRack, "Racks without Equipment").toBeGreaterThan(0);
    expect(seen.emptyRow, "Rows without Racks").toBeGreaterThan(0);
    for (const state of STATES) {
      expect(seen.rackStates[state], `Racks rated ${state}`).toBeGreaterThan(0);
      expect(seen.hallStates[state], `Data_Halls rated ${state}`).toBeGreaterThan(0);
    }
  });
});
