// Feature: hall-model, Property 22: Unknown and the no-data opt-out.
// For all items, an item none of whose input Health_Signals arrived within the Staleness_Threshold,
// or whose input Health_Signals match no Health_Rule, is Unknown and its reason (and, for no match,
// the unmatched values) recorded; and a Component or Equipment item that declares the no-data
// opt-out and is Unknown only for lack of input Health_Signals is left out of its Equipment's or
// Rack's Health_State while still showing Unknown.
//
// **Validates: Requirements 4.9, 4.10, 4.21, 4.22**
//
// The cases are normalized Inventories of the Compute_Extension with the fixture Extension
// (`arbInventory`), the only registry whose declarations use the no-data opt-out: Fixture_Port, a
// rear Component_Kind that counts toward its Equipment, and Fixture_Resource_Unit, the Equipment of
// the fallback kind. Each Inventory is restamped by `arbInventoryReceipts`, and then, to reach the
// rarer combinations, a share of its items (none to all) gets every own Health_Signal moved outside
// the Staleness_Threshold, and another share gets every own Health_Signal value replaced by a value
// that no Health_Rule knows. In one case in four, every Component's Health_Signals are moved outside
// the threshold instead and the entities and Links keep their receipts and values, so that opt-out
// Components without recent input Health_Signals sit beside Healthy entities. The Layout comes
// from the real `mapLayout`, and configured Health_Rules with random conditions come from
// `arbConfiguredHealthRulesFor`.
//
// The oracle decides each item's case without the Health_Rule evaluation under test:
// - Its input Health_Signals are its own and those of its related Hall_Items, which
//   `buildHealthInputIndex` assembles (their assembly is Property 24). The item lacks recent input
//   Health_Signals when the latest receipt among all of them is older than now minus three
//   Refresh_Intervals, or when it has none. No stamp lies on the threshold itself.
// - Whether a Health_Rule matches: a configured Health_Rule that lists the item's kind and all of
//   whose conditions hold, by the oracle's own reading of the condition operators, or a default
//   Health_Rule of the kind whose condition, the fixture's code, holds.
// Then:
// - Req 4.9: an item without recent input Health_Signals is Unknown with a reason that names no
//   rule and lists every input value, and no unmatched record.
// - Req 4.10: an item with recent input Health_Signals that match no rule is Unknown with such a
//   reason, and the unmatched records hold one for it with every input value; no other item has an
//   unmatched record, and an Unknown item with a matching rule names that rule.
// - Req 4.21: the Equipment item's Health_State is the most severe of its entity's and of its
//   counted Components', leaving out each opt-out Component without recent input Health_Signals,
//   which still shows Unknown.
// - Req 4.22: the Rack's Health_State is the most severe of its Equipment items', Healthy for none,
//   leaving out each opt-out Equipment item whose entity lacks recent input Health_Signals; that
//   entity and that Equipment item still show Unknown.
// The converse is checked by the same expectations: an opt-out Component or Equipment item that is
// Unknown because no rule matched its recent input Health_Signals still counts, and the coverage
// counters require cases where it does and cases where leaving an item out changes the result.
import type {
  Component,
  ConfiguredHealthCondition,
  ConfiguredHealthRule,
  EntityKey,
  FieldValue,
  FieldValues,
  HealthSignal,
  HealthSignalInput,
  HealthState,
  Inventory,
  ItemKey,
  KindName,
  Layout,
} from "@rackwalk/contract";
import { SEVERITY_ORDER } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbConfiguredHealthRulesFor,
  arbInventoryReceipts,
  type HealthClock,
} from "../../test/support/arb/health.js";
import { arbInventory, FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { arbLayoutOptions, emptyLayout } from "../../test/support/arb/layout.js";
import { mapLayout } from "../layout/map-layout.js";
import { computeHealth, type HealthResult } from "./compute-health.js";
import {
  buildHealthInputIndex,
  type HealthInputs,
  inputSignalValues,
  latestReceipt,
  ruleItemInput,
} from "./inputs.js";

const REGISTRY = FIXTURE_REGISTRY;

/** A Health_Signal value that no configured or default Health_Rule of the cases matches by value. */
const UNKNOWN_VALUE = "value-no-rule-knows";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface UnknownCase {
  readonly clock: HealthClock;
  readonly inventory: Inventory;
  readonly layout: Layout;
  readonly configuredRules: readonly ConfiguredHealthRule[];
}

/** Whether the item at `index` is in the share `level` (0 none to 4 all) of the picks. */
function inShare(picks: readonly number[], index: number, level: number): boolean {
  return (picks[index % picks.length] ?? 0) < level;
}

const arbLevel = fc.integer({ min: 0, max: 4 });
const arbPicks = fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 64 });

const arbUnknownCase: fc.Arbitrary<UnknownCase> = arbInventory({
  registry: REGISTRY,
  maxConnections: 1,
}).chain((c) => {
  const first = c.inventories[0];
  if (first === undefined) {
    throw new Error("arbInventory gave no Cloud_Connection");
  }
  return fc
    .record({
      receipts: arbInventoryReceipts(first),
      options: arbLayoutOptions(REGISTRY),
      configuredRules: arbConfiguredHealthRulesFor(REGISTRY, { maxRules: 4 }),
      staleLevel: arbLevel,
      stalePicks: arbPicks,
      // One case in four moves every Component's signals out, beside entities that may be fresh.
      componentsStale: fc.integer({ min: 0, max: 3 }).map((n) => n === 0),
      unknownLevel: arbLevel,
      unknownPicks: arbPicks,
    })
    .map(({ receipts, options, configuredRules, ...shares }): UnknownCase => {
      const { clock } = receipts;
      let index = 0;
      const adjust = (signals: readonly HealthSignal[], component = false): HealthSignal[] => {
        const at = index;
        index += 1;
        if (shares.componentsStale && !component) {
          return [...signals];
        }
        const stale =
          component && shares.componentsStale
            ? true
            : inShare(shares.stalePicks, at, shares.staleLevel);
        const unknown =
          !shares.componentsStale && inShare(shares.unknownPicks, at, shares.unknownLevel);
        return signals.map((signal, position) => ({
          name: signal.name,
          value: unknown ? UNKNOWN_VALUE : signal.value,
          reportedAt: stale
            ? clock.now - clock.stalenessThresholdMs - 1 - position * 1_000
            : signal.reportedAt,
        }));
      };
      const source = receipts.inventory;
      const inventory: Inventory = {
        ...source,
        entities: source.entities.map((e) => ({ ...e, healthSignals: adjust(e.healthSignals) })),
        components: source.components.map((x) => ({
          ...x,
          healthSignals: adjust(x.healthSignals, true),
        })),
        links: source.links.map((x) => ({ ...x, healthSignals: adjust(x.healthSignals) })),
      };
      const { layout } = mapLayout({
        inventory,
        layoutDefinition: null,
        previousLayout: emptyLayout(),
        options,
        declarations: REGISTRY.declarations,
        hostsAbsent: false,
      });
      return { clock, inventory, layout, configuredRules };
    });
});

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

function rankOf(state: HealthState): number {
  return SEVERITY_ORDER.indexOf(state);
}

/** The most severe of the states by Severity_Order, or undefined for none. */
function worstOf(states: readonly HealthState[]): HealthState | undefined {
  let worst: HealthState | undefined;
  for (const state of states) {
    if (worst === undefined || rankOf(state) < rankOf(worst)) {
      worst = state;
    }
  }
  return worst;
}

/** The oracle's reading of one configured condition over the item's own values by name. */
function conditionHolds(
  condition: ConfiguredHealthCondition,
  own: ReadonlyMap<string, FieldValue>,
): boolean {
  const value = own.get(condition.signal);
  if (value === undefined || Array.isArray(value)) {
    return false;
  }
  switch (condition.op) {
    case "equals":
      return value === condition.value;
    case "notEquals":
      return value !== condition.value;
    case "oneOf":
      return condition.value.some((candidate) => candidate === value);
    case "greaterThan":
      return typeof value === "number" && value > condition.value;
    case "greaterThanOrEqual":
      return typeof value === "number" && value >= condition.value;
    case "lessThan":
      return typeof value === "number" && value < condition.value;
    case "lessThanOrEqual":
      return typeof value === "number" && value <= condition.value;
  }
}

/** How the oracle rates an item before any rule result: the case of Req 4.9, 4.10, or a rule. */
type Expected = "no-recent-signals" | "no-matching-rule" | "rule";

interface RatedItem {
  readonly key: ItemKey;
  readonly kind: KindName;
  readonly fields: FieldValues;
}

function expectedCase(
  item: RatedItem,
  inputs: HealthInputs,
  c: UnknownCase,
): { expected: Expected; ownStaleButRecentRelated: boolean } {
  const oldest = c.clock.now - c.clock.stalenessThresholdMs;
  const latest = latestReceipt(inputs);
  const ownRecent = inputs.own.some(({ reportedAt }) => reportedAt >= oldest);
  if (latest === undefined || latest < oldest) {
    return { expected: "no-recent-signals", ownStaleButRecentRelated: false };
  }
  const own = new Map<string, FieldValue>();
  for (const { name, value } of inputs.own) {
    own.set(name, value);
  }
  const configured = c.configuredRules.some(
    (rule) =>
      rule.kinds.includes(item.kind) &&
      rule.conditions.every((condition) => conditionHolds(condition, own)),
  );
  const input = ruleItemInput(inputs, item.fields);
  const matched =
    configured || REGISTRY.healthRulesFor(item.kind).some((rule) => rule.matches(input));
  return {
    expected: matched ? "rule" : "no-matching-rule",
    ownStaleButRecentRelated: !ownRecent,
  };
}

function sameValues(a: readonly HealthSignalInput[], b: readonly HealthSignalInput[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

interface Seen {
  noRecentSignals: number;
  noRecentWithoutAnySignal: number;
  recentOnlyThroughRelated: number;
  noMatchingRule: number;
  componentLeftOut: number;
  componentLeftOutDecisive: number;
  componentNoMatchCounted: number;
  equipmentLeftOut: number;
  equipmentLeftOutDecisive: number;
  equipmentNoMatchCounted: number;
}

function newSeen(): Seen {
  return {
    noRecentSignals: 0,
    noRecentWithoutAnySignal: 0,
    recentOnlyThroughRelated: 0,
    noMatchingRule: 0,
    componentLeftOut: 0,
    componentLeftOutDecisive: 0,
    componentNoMatchCounted: 0,
    equipmentLeftOut: 0,
    equipmentLeftOutDecisive: 0,
    equipmentNoMatchCounted: 0,
  };
}

/** Every violation of Property 22 in one case, each naming its criterion and the item. */
function violationsOf(c: UnknownCase, result: HealthResult, seen: Seen): string[] {
  const violations: string[] = [];
  const index = buildHealthInputIndex(c.inventory, REGISTRY.declarations);
  const expectedOf = new Map<ItemKey, Expected>();
  const unmatchedOf = new Map(result.unmatched.map((record) => [record.itemKey, record]));

  // Req 4.9 and 4.10, item by item.
  const items: RatedItem[] = [
    ...c.inventory.entities,
    ...c.inventory.components,
    ...c.inventory.links,
  ];
  for (const item of items) {
    const inputs = index.inputsOf(item.key);
    if (inputs === undefined) {
      violations.push(`no inputs for ${item.key}`);
      continue;
    }
    const { expected, ownStaleButRecentRelated } = expectedCase(item, inputs, c);
    expectedOf.set(item.key, expected);
    const entry = result.items.get(item.key);
    const values = inputSignalValues(inputs);
    const record = unmatchedOf.get(item.key);
    if (expected === "rule") {
      if (ownStaleButRecentRelated) {
        seen.recentOnlyThroughRelated += 1;
      }
      if (record !== undefined) {
        violations.push(`4.10: ${item.key} matches a rule but has an unmatched record`);
      }
      if (entry?.state === "Unknown" && entry.reason.rule === undefined) {
        violations.push(`4.9/4.10: ${item.key} has recent, matching inputs but no rule`);
      }
      continue;
    }
    const criterion = expected === "no-recent-signals" ? "4.9" : "4.10";
    if (expected === "no-recent-signals") {
      seen.noRecentSignals += 1;
      if (values.length === 0) {
        seen.noRecentWithoutAnySignal += 1;
      }
    } else {
      seen.noMatchingRule += 1;
    }
    if (entry?.state !== "Unknown") {
      violations.push(`${criterion}: ${item.key} is ${entry?.state ?? "missing"}, not Unknown`);
      continue;
    }
    if (entry.reason.rule !== undefined) {
      violations.push(`${criterion}: the reason of ${item.key} names rule ${entry.reason.rule}`);
    }
    if (!sameValues(entry.reason.inputs, values)) {
      violations.push(`${criterion}: the reason of ${item.key} does not list its input values`);
    }
    if (expected === "no-recent-signals") {
      if (record !== undefined) {
        violations.push(`4.9: ${item.key} lacks recent signals but has an unmatched record`);
      }
      continue;
    }
    if (record === undefined) {
      violations.push(`4.10: no unmatched record for ${item.key}`);
    } else if (
      record.itemKind !== item.kind ||
      record.connectionId !== c.inventory.connectionId ||
      !sameValues(record.values, values)
    ) {
      violations.push(`4.10: the unmatched record of ${item.key} does not hold its values`);
    }
  }
  for (const key of unmatchedOf.keys()) {
    if (!expectedOf.has(key)) {
      violations.push(`4.10: an unmatched record for ${key}, which the Inventory lacks`);
    }
  }

  // Req 4.21 and 4.22, through the Layout.
  const stateOf = (key: ItemKey): HealthState => result.items.get(key)?.state ?? "Unknown";
  const componentsOf = new Map<EntityKey, Component[]>();
  for (const component of c.inventory.components) {
    const list = componentsOf.get(component.entityKey) ?? [];
    list.push(component);
    componentsOf.set(component.entityKey, list);
  }
  for (const dataHall of c.layout.dataHalls) {
    for (const row of dataHall.rows) {
      for (const rack of row.racks) {
        const included: HealthState[] = [];
        let leftOut = 0;
        for (const { entityKey, equipmentKind } of rack.placements) {
          const counted: HealthState[] = [stateOf(entityKey)];
          const leftOutComponents: ItemKey[] = [];
          for (const component of componentsOf.get(entityKey) ?? []) {
            const kind = REGISTRY.kind(component.kind);
            if (kind?.category !== "component" || !kind.decl.countsTowardEquipment) {
              continue;
            }
            const expected = expectedOf.get(component.key);
            if (kind.decl.noDataOptOut === true && expected === "no-recent-signals") {
              leftOutComponents.push(component.key);
              continue;
            }
            if (kind.decl.noDataOptOut === true && expected === "no-matching-rule") {
              seen.componentNoMatchCounted += 1;
            }
            counted.push(stateOf(component.key));
          }
          const expectedEquipment = worstOf(counted) ?? "Unknown";
          if (leftOutComponents.length > 0) {
            seen.componentLeftOut += leftOutComponents.length;
            if (expectedEquipment === "Healthy") {
              seen.componentLeftOutDecisive += 1;
            }
          }
          for (const key of leftOutComponents) {
            if (stateOf(key) !== "Unknown") {
              violations.push(`4.21: the left-out Component ${key} is ${stateOf(key)}`);
            }
          }
          const actualEquipment = result.equipment.get(entityKey)?.state;
          if (actualEquipment !== expectedEquipment) {
            violations.push(
              `4.21: Equipment ${entityKey} is ${actualEquipment ?? "missing"}, expected ${expectedEquipment}`,
            );
          }

          const equipment = REGISTRY.kind(equipmentKind);
          const optOut =
            equipment?.category === "equipment" && equipment.decl.noDataOptOut === true;
          const entityExpected = expectedOf.get(entityKey);
          if (optOut && entityExpected === "no-recent-signals") {
            leftOut += 1;
            seen.equipmentLeftOut += 1;
            if (stateOf(entityKey) !== "Unknown" || actualEquipment !== "Unknown") {
              violations.push(
                `4.22: the left-out Equipment ${entityKey} shows ${actualEquipment ?? "missing"}, entity ${stateOf(entityKey)}`,
              );
            }
            continue;
          }
          if (optOut && entityExpected === "no-matching-rule") {
            seen.equipmentNoMatchCounted += 1;
          }
          included.push(expectedEquipment);
        }
        const expectedRack = worstOf(included) ?? "Healthy";
        if (leftOut > 0 && expectedRack === "Healthy") {
          seen.equipmentLeftOutDecisive += 1;
        }
        const actualRack = result.racks.get(rack.id)?.state;
        if (actualRack !== expectedRack) {
          violations.push(
            `4.22: Rack ${rack.id} is ${actualRack ?? "missing"}, expected ${expectedRack}`,
          );
        }
      }
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Property 22: Unknown and the no-data opt-out", () => {
  it("rates items without recent or matching inputs Unknown and leaves out opted-out items", () => {
    const seen = newSeen();
    fc.assert(
      fc.property(arbUnknownCase, (c) => {
        const result = computeHealth({
          inventory: c.inventory,
          layout: c.layout,
          configuredRules: c.configuredRules,
          declarations: REGISTRY.declarations,
          now: c.clock.now,
          refreshIntervalMs: c.clock.refreshIntervalMs,
        });
        expect(violationsOf(c, result, seen)).toEqual([]);
      }),
      // 500 runs, so that the rarest counter below, a left-out Component beside an otherwise
      // Healthy Equipment item, reaches about 30 cases.
      { numRuns: 500 },
    );

    // The edge cases occurred, so the checks above were not vacuous.
    expect(seen.noRecentSignals, "items without recent input signals").toBeGreaterThan(0);
    expect(seen.noRecentWithoutAnySignal, "items without any input signal").toBeGreaterThan(0);
    expect(
      seen.recentOnlyThroughRelated,
      "items with stale own signals and a recent related signal",
    ).toBeGreaterThan(0);
    expect(seen.noMatchingRule, "items whose inputs match no rule").toBeGreaterThan(0);
    expect(seen.componentLeftOut, "opt-out Components left out").toBeGreaterThan(0);
    expect(
      seen.componentLeftOutDecisive,
      "left-out Components beside an otherwise Healthy Equipment item",
    ).toBeGreaterThan(0);
    expect(
      seen.componentNoMatchCounted,
      "opt-out Components counted after no match",
    ).toBeGreaterThan(0);
    expect(seen.equipmentLeftOut, "opt-out Equipment left out").toBeGreaterThan(0);
    expect(
      seen.equipmentLeftOutDecisive,
      "left-out Equipment in an otherwise Healthy or empty Rack",
    ).toBeGreaterThan(0);
    expect(
      seen.equipmentNoMatchCounted,
      "opt-out Equipment counted after no match",
    ).toBeGreaterThan(0);
  });
});
