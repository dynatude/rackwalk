// Sanity checks of the health arbitraries (task 7.4). They check that the generated cases are what
// their labels say: the clock in range, receipt stamps inside or outside the Staleness_Threshold
// and never on it, configured Health_Rules valid under the schema, and each rule's role holding
// under the comparison rules that the schema states, and that every label occurs. Properties 18 to
// 24 (tasks 7.5 to 7.11) are not here.
//
// `holds` below restates the condition semantics of `configuredHealthConditionSchema` to check the
// arbitrary's construction; it is not the Health_Rule evaluation of task 7.1.
import {
  CORE_SETTING_RANGES,
  type ConfiguredHealthCondition,
  type ConfiguredHealthRule,
  configuredHealthRuleSchema,
  type FieldValue,
  type HealthSignal,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ABSENT_SIGNAL_NAME,
  arbConfiguredHealthRules,
  arbConfiguredHealthRulesFor,
  arbHealthClock,
  arbHealthKinds,
  arbHealthRuleCase,
  arbInventoryReceipts,
  generatedKindNames,
  type HealthClock,
  type HealthRuleCase,
  healthKindsOf,
  healthSignalNamesOf,
  MISS_REASONS,
  RECEIPT_LABELS,
  type ReceiptLabel,
  RULE_MATCH_LABELS,
  RULE_ROLES,
  STALENESS_FACTOR,
} from "./support/arb/health.js";
import { arbInventory, EMPTY_REGISTRY, FIXTURE_REGISTRY } from "./support/arb/inventory.js";

/** Fixed seeds, so that the checks of what occurs across samples do not depend on the run. */
const SAMPLES = { numRuns: 300, seed: 7_404 };

/** Whether a condition holds for the values, as `configuredHealthConditionSchema` states it. */
function holds(condition: ConfiguredHealthCondition, values: Readonly<Record<string, FieldValue>>) {
  const value = values[condition.signal];
  if (value === undefined || Array.isArray(value)) {
    return false;
  }
  switch (condition.op) {
    case "equals":
      return value === condition.value;
    case "notEquals":
      return value !== condition.value;
    case "oneOf":
      return condition.value.includes(value);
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

function ruleMatches(rule: ConfiguredHealthRule, values: Readonly<Record<string, FieldValue>>) {
  return rule.conditions.every((condition) => holds(condition, values));
}

function expectValidRules(rules: readonly ConfiguredHealthRule[]): void {
  for (const rule of rules) {
    expect(configuredHealthRuleSchema.parse(rule)).toEqual(rule);
  }
  expect(new Set(rules.map(({ id }) => id)).size).toBe(rules.length);
}

/** The receipt label of the signals, checking that no stamp lies on the threshold or after `now`. */
function receiptOf(clock: HealthClock, signals: readonly HealthSignal[]): ReceiptLabel {
  const ages = signals.map(({ reportedAt }) => clock.now - reportedAt);
  for (const age of ages) {
    expect(Number.isInteger(age)).toBe(true);
    expect(age).toBeGreaterThanOrEqual(0);
    expect(age).not.toBe(clock.stalenessThresholdMs);
  }
  const fresh = ages.filter((age) => age < clock.stalenessThresholdMs).length;
  return fresh === ages.length ? "fresh" : fresh === 0 ? "stale" : "mixed";
}

function expectClockInRange(clock: HealthClock): void {
  const range = CORE_SETTING_RANGES.refreshInterval;
  expect(clock.refreshIntervalMs % 1_000).toBe(0);
  expect(clock.refreshIntervalMs).toBeGreaterThanOrEqual(range.min * 1_000);
  expect(clock.refreshIntervalMs).toBeLessThanOrEqual(range.max * 1_000);
  expect(clock.stalenessThresholdMs).toBe(STALENESS_FACTOR * clock.refreshIntervalMs);
  expect(Number.isInteger(clock.now)).toBe(true);
}

/** The case's labels, matching rules, first match, and outcome agree with its rules. */
function expectConsistentRuleCase(c: HealthRuleCase): void {
  expectClockInRange(c.clock);
  expect(c.kinds).toContain(c.kind);
  expectValidRules(c.rules);
  expect(c.labeledRules.map(({ rule }) => rule)).toEqual(c.rules);

  const names = c.signals.map(({ name }) => name);
  expect(new Set(names).size).toBe(names.length);
  expect(names).not.toContain(ABSENT_SIGNAL_NAME);
  expect(Object.keys(c.values).sort()).toEqual([...names].sort());
  for (const signal of c.signals) {
    expect(c.values[signal.name]).toEqual(signal.value);
  }
  expect(receiptOf(c.clock, c.signals)).toBe(c.receipt);
  expect([...c.freshSignals].sort()).toEqual(
    c.signals
      .filter(({ reportedAt }) => c.clock.now - reportedAt < c.clock.stalenessThresholdMs)
      .map(({ name }) => name)
      .sort(),
  );

  for (const { rule, role, missReason, failingCondition } of c.labeledRules) {
    const applies = rule.kinds.includes(c.kind);
    expect(applies).toBe(role !== "other-kind");
    if (role === "miss") {
      expect(missReason).toBeDefined();
      expect(failingCondition).toBeDefined();
      rule.conditions.forEach((condition, index) => {
        expect(holds(condition, c.values)).toBe(index !== failingCondition);
      });
    } else {
      expect(ruleMatches(rule, c.values)).toBe(true);
    }
  }

  const applying = c.rules.filter((rule) => rule.kinds.includes(c.kind));
  const matching = applying.filter((rule) => ruleMatches(rule, c.values)).map(({ id }) => id);
  expect(c.matchingRules).toEqual(matching);
  const expectedLabel =
    matching.length === 0 ? "miss" : matching.length === 1 ? "match-one" : "match-several";
  expect(c.match).toBe(expectedLabel);
  expect(c.firstMatch?.id).toBe(matching[0]);

  if (c.receipt === "stale") {
    expect(c.outcome).toEqual({ cause: "stale", state: "Unknown" });
  } else if (c.firstMatch !== undefined) {
    expect(c.outcome).toEqual({
      cause: "configured-rule",
      rule: c.firstMatch.id,
      state: c.firstMatch.result,
    });
  } else {
    expect(c.outcome).toEqual({ cause: "no-configured-rule" });
  }
}

const ruleCases = fc.sample(arbHealthRuleCase(), SAMPLES);

describe("arbHealthClock", () => {
  it("gives a Refresh_Interval in its range and a threshold of three Refresh_Intervals", () => {
    const clocks = fc.sample(arbHealthClock, { numRuns: 200, seed: 7_405 });
    for (const clock of clocks) {
      expectClockInRange(clock);
    }
    const seconds = new Set(clocks.map(({ refreshIntervalMs }) => refreshIntervalMs / 1_000));
    expect(seconds.has(5)).toBe(true);
    expect(seconds.has(300)).toBe(true);
  });
});

describe("arbHealthKinds", () => {
  it("gives at least 2 distinct kinds, from registries and generated names", () => {
    const samples = fc.sample(arbHealthKinds, { numRuns: 60, seed: 7_406 });
    for (const kinds of samples) {
      expect(kinds.length).toBeGreaterThanOrEqual(2);
      expect(new Set(kinds).size).toBe(kinds.length);
    }
    expect(healthKindsOf(EMPTY_REGISTRY)).toEqual([]);
    const fixtureKinds = healthKindsOf(FIXTURE_REGISTRY);
    expect(samples.some((kinds) => kinds.some((kind) => fixtureKinds.includes(kind)))).toBe(true);
    const [generated] = generatedKindNames(1);
    expect(samples.some((kinds) => kinds.some((kind) => kind === generated))).toBe(true);
  });
});

describe("arbHealthRuleCase", () => {
  it("builds rules whose roles, matches, receipt label, and outcome agree with their conditions", () => {
    for (const c of ruleCases) {
      expectConsistentRuleCase(c);
    }
  });

  it("covers every label, role, and miss reason, and random configuration order", () => {
    const occurring = <T>(values: readonly T[]) => [...new Set(values)].map(String).sort();
    expect(occurring(ruleCases.map(({ match }) => match))).toEqual([...RULE_MATCH_LABELS].sort());
    expect(occurring(ruleCases.map(({ receipt }) => receipt))).toEqual([...RECEIPT_LABELS].sort());
    const labeled = ruleCases.flatMap(({ labeledRules }) => labeledRules);
    expect(occurring(labeled.map(({ role }) => role))).toEqual([...RULE_ROLES].sort());
    expect(occurring(labeled.flatMap(({ missReason }) => missReason ?? []))).toEqual(
      [...MISS_REASONS].sort(),
    );
    // A rule that does not match the item comes before the first match.
    expect(
      ruleCases.some(
        ({ labeledRules }) =>
          labeledRules.length > 1 &&
          labeledRules[0]?.role !== "match" &&
          labeledRules.some(({ role }) => role === "match"),
      ),
    ).toBe(true);
    // An other-kind rule that would match comes before the first match.
    expect(
      ruleCases.some(({ labeledRules }) => {
        const first = labeledRules.findIndex(({ role }) => role === "match");
        return first > 0 && labeledRules.slice(0, first).some(({ role }) => role === "other-kind");
      }),
    ).toBe(true);
    // Several matching rules with different results, so the first match decides the state.
    expect(
      ruleCases.some(
        ({ match, labeledRules }) =>
          match === "match-several" &&
          new Set(
            labeledRules.filter(({ role }) => role === "match").map(({ rule }) => rule.result),
          ).size > 1,
      ),
    ).toBe(true);
    // Rule identifiers do not follow configuration order.
    expect(
      ruleCases.some(({ rules }) => {
        const ids = rules.map(({ id }) => id);
        return ids.join() !== [...ids].sort().join();
      }),
    ).toBe(true);
    // Stamps just inside and just outside the threshold.
    const ages = ruleCases.flatMap(({ clock, signals }) =>
      signals.map(({ reportedAt }) => clock.now - reportedAt - clock.stalenessThresholdMs),
    );
    expect(ages).toContain(-1);
    expect(ages).toContain(1);
  });

  it("keeps to the kinds, Health_Signal names, and labels it is given", () => {
    const kinds = generatedKindNames(1);
    const cases = fc.sample(
      arbHealthRuleCase({
        kinds,
        signalNames: ["a", "b"],
        receipts: ["fresh"],
        matches: ["match-several"],
      }),
      { numRuns: 50, seed: 7_407 },
    );
    for (const c of cases) {
      expectConsistentRuleCase(c);
      expect(c.kinds).toEqual(kinds);
      expect(c.receipt).toBe("fresh");
      expect(c.match).toBe("match-several");
      expect(c.signals.every(({ name }) => name === "a" || name === "b")).toBe(true);
      expect(c.labeledRules.every(({ role }) => role !== "other-kind")).toBe(true);
    }
  });
});

describe("arbConfiguredHealthRules", () => {
  it("gives schema-valid rules with unique identifiers for the given kinds", () => {
    const kinds = generatedKindNames(3);
    const lists = fc.sample(arbConfiguredHealthRules({ kinds, minRules: 1 }), {
      numRuns: 100,
      seed: 7_408,
    });
    for (const rules of lists) {
      expect(rules.length).toBeGreaterThanOrEqual(1);
      expect(rules.length).toBeLessThanOrEqual(6);
      expectValidRules(rules);
      for (const rule of rules) {
        expect(rule.kinds.every((kind) => kinds.includes(kind))).toBe(true);
      }
    }
  });

  it("names the kinds and declared Health_Signals of a registry", () => {
    const kinds = healthKindsOf(FIXTURE_REGISTRY);
    const names = healthSignalNamesOf(FIXTURE_REGISTRY);
    expect(names).toContain("status");
    const lists = fc.sample(arbConfiguredHealthRulesFor(FIXTURE_REGISTRY), {
      numRuns: 100,
      seed: 7_409,
    });
    for (const rules of lists) {
      expectValidRules(rules);
      for (const rule of rules) {
        expect(rule.kinds.every((kind) => kinds.includes(kind))).toBe(true);
        expect(rule.conditions.every(({ signal }) => names.includes(signal))).toBe(true);
      }
    }
    expect(lists.some((rules) => rules.length === 0)).toBe(true);
    for (const rules of fc.sample(arbConfiguredHealthRulesFor(EMPTY_REGISTRY), {
      numRuns: 20,
      seed: 7_410,
    })) {
      expectValidRules(rules);
    }
  });
});

describe("arbInventoryReceipts", () => {
  it("restamps each item's Health_Signals as its receipt label says, and nothing else", () => {
    const cases = fc.sample(
      arbInventory({ maxConnections: 1 }).chain(({ inventories }) => {
        const [inventory] = inventories;
        if (inventory === undefined) {
          throw new Error("no Inventory");
        }
        return arbInventoryReceipts(inventory).map((receipts) => ({ inventory, receipts }));
      }),
      { numRuns: 60, seed: 7_411 },
    );
    const labels: ReceiptLabel[] = [];
    for (const { inventory, receipts: c } of cases) {
      expectClockInRange(c.clock);
      const strip = (items: readonly { healthSignals: readonly HealthSignal[] }[]) =>
        items.map((item) => ({
          ...item,
          healthSignals: item.healthSignals.map(({ name, value }) => ({ name, value })),
        }));
      expect(strip(c.inventory.entities)).toEqual(strip(inventory.entities));
      expect(strip(c.inventory.components)).toEqual(strip(inventory.components));
      expect(strip(c.inventory.links)).toEqual(strip(inventory.links));
      const items = [...c.inventory.entities, ...c.inventory.components, ...c.inventory.links];
      for (const item of items) {
        const receipt = c.receipts.get(item.key);
        if (item.healthSignals.length === 0) {
          expect(receipt).toBeUndefined();
          expect(c.lastSignalAt.has(item.key)).toBe(false);
          continue;
        }
        expect(receipt).toBe(receiptOf(c.clock, item.healthSignals));
        expect(c.lastSignalAt.get(item.key)).toBe(
          Math.max(...item.healthSignals.map(({ reportedAt }) => reportedAt)),
        );
        labels.push(receiptOf(c.clock, item.healthSignals));
      }
      expect(c.receipts.size).toBe(
        items.filter(({ healthSignals }) => healthSignals.length).length,
      );
    }
    for (const label of RECEIPT_LABELS) {
      expect(labels).toContain(label);
    }
  });
});
