// Feature: hall-model, Property 20: Health rule precedence.
// For all items and ordered sets of configured and default Health_Rules that apply to the item's
// kind, the assigned Health_State is that of the first configured rule, in Backend_Configuration
// order, whose condition the input Health_Signals match, or, if none match, that of the first
// matching default rule (for Hosts and VMs: fault→Critical, warning→Degraded, ok→Healthy, then
// Stopped-and-no-fault→Healthy, in that order).
//
// **Validates: Requirements 4.2, 4.12, 4.23**
//
// Every receipt stamp lies within the Staleness_Threshold, so the Health_Rules always decide;
// staleness is Property 22.
//
// Part (a), configured Health_Rules on any kind: each case of `arbHealthRuleCase` holds one item and
// configured rules in random Backend_Configuration order, each labeled `match` (lists the kind, all
// conditions hold), `miss` (lists the kind, one condition fails), or `other-kind` (all conditions
// hold, lists only other kinds). The kinds are those of a registry of `arbInventoryRegistry`, so
// that the default Health_Rules of the Compute_Extension, of the fixture Extension, or of a
// generated declaration set follow, or generated kind names without default rules. The test checks:
// 1. The evaluation names the first `match` rule of the case with its result; without one, the
//    first default rule of the kind, in registry order, whose condition holds; without one, Unknown
//    with the cause `no-matching-rule`.
// 2. The configured rules in reverse order give the last `match` rule, so the order decides.
// 3. Dropping every `miss` and `other-kind` rule leaves the evaluation unchanged, so a rule that does
//    not match, or that lists only other kinds, never decides.
//
// Part (b), Hosts and VMs with the Compute_Extension's default rules: generated `status` values
// (the three statuses, near misses such as "Fault" or ["fault"], numbers, booleans, or none) and
// `powerState` fields (the Power_States, near misses such as "stopped", or none), checked against an
// oracle written out from Req 4.3 and 4.23: fault→Critical, warning→Degraded, ok→Healthy, then a
// Stopped VM without fault→Healthy, else Unknown. Configured rules for other kinds only stand in
// front and change nothing; then configured rules for Host and VM from `arbHealthRuleCase` stand in
// front, and the first matching one overrides the defaults.
import {
  COMPUTE_KINDS,
  type ConfiguredHealthRule,
  type FieldValue,
  type FieldValues,
  type HealthRuleId,
  type HealthSignal,
  type HealthState,
  type ItemKey,
  type KindName,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbConfiguredHealthRules,
  arbHealthClock,
  arbHealthRuleCase,
  generatedKindNames,
  type HealthClock,
  type HealthRuleCase,
  healthKindsOf,
} from "../../test/support/arb/health.js";
import {
  arbInventoryRegistry,
  COMPUTE_REGISTRY,
  FIXTURE_REGISTRY,
} from "../../test/support/arb/inventory.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import {
  buildHealthRuleIndex,
  evaluateHealthRules,
  type HealthEvaluation,
  type HealthRuleItem,
} from "./rules.js";

// ---------------------------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------------------------

/** What decided the item's Health_State: a rule, or no rule at all (Unknown, Req 4.10). */
type Outcome =
  | { readonly cause: "rule"; readonly rule: HealthRuleId; readonly state: HealthState }
  | { readonly cause: "no-matching-rule"; readonly state: "Unknown" }
  | { readonly cause: "no-recent-signals"; readonly state: "Unknown" };

const NO_MATCH: Outcome = { cause: "no-matching-rule", state: "Unknown" };

function ruleOutcome(rule: HealthRuleId, state: HealthState): Outcome {
  return { cause: "rule", rule, state };
}

function outcomeOf(evaluation: HealthEvaluation): Outcome {
  if (evaluation.cause === "rule") {
    // The reason records the rule that decided (Req 4.11).
    expect(evaluation.reason.rule).toBe(evaluation.rule);
    return ruleOutcome(evaluation.rule, evaluation.state);
  }
  return { cause: evaluation.cause, state: evaluation.state };
}

const ITEM_KEY = "conn-1:item-1" as ItemKey;

function itemOf(
  kind: KindName,
  healthSignals: readonly HealthSignal[],
  fields: FieldValues,
): HealthRuleItem {
  return { key: ITEM_KEY, kind, healthSignals, fields };
}

function evaluate(
  registry: ExtensionRegistry,
  configured: readonly ConfiguredHealthRule[],
  item: HealthRuleItem,
  clock: HealthClock,
): HealthEvaluation {
  return evaluateHealthRules(item, buildHealthRuleIndex(configured, registry), clock);
}

/**
 * The first default Health_Rule of the item's kind, in the registry's evaluation order, whose
 * condition holds for the item's own Health_Signals and fields, or no match.
 */
function firstDefaultOutcome(registry: ExtensionRegistry, item: HealthRuleItem): Outcome {
  const own: Record<string, FieldValue> = Object.create(null);
  for (const { name, value } of item.healthSignals) {
    own[name] = value;
  }
  const input = { own, fields: item.fields, related: [] };
  const rule = registry.healthRulesFor(item.kind).find((candidate) => candidate.matches(input));
  return rule === undefined ? NO_MATCH : ruleOutcome(rule.id, rule.result);
}

/** The first `match` rule of a fresh case, or undefined when no configured rule matches. */
function configuredOutcome(c: HealthRuleCase): Outcome | undefined {
  switch (c.outcome.cause) {
    case "configured-rule":
      return ruleOutcome(c.outcome.rule, c.outcome.state);
    case "no-configured-rule":
      return undefined;
    case "stale":
      throw new Error("the precedence cases hold only fresh receipts");
  }
}

// ---------------------------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------------------------

const POWER_STATES = ["Running", "Stopped", "Suspended", "Pending", "Unknown"] as const;

/** A `powerState` field: Stopped often, the other Power_States, near misses, or none. */
const arbPowerState: fc.Arbitrary<string | undefined> = fc.oneof(
  { arbitrary: fc.constant("Stopped"), weight: 3 },
  { arbitrary: fc.constantFrom(...POWER_STATES.filter((p) => p !== "Stopped")), weight: 3 },
  { arbitrary: fc.constantFrom("stopped", "STOPPED", "Stopped "), weight: 1 },
  { arbitrary: fc.constant(undefined), weight: 2 },
);

function fieldsWith(powerState: string | undefined): FieldValues {
  return powerState === undefined ? {} : { powerState };
}

/** The kinds that configured rules of part (a) list: a registry's, padded to 2, or generated. */
function ruleKindsOf(registry: ExtensionRegistry, generated: boolean): KindName[] {
  if (generated) {
    return generatedKindNames(3);
  }
  const kinds = healthKindsOf(registry);
  return kinds.length >= 2 ? kinds : [...kinds, ...generatedKindNames(2 - kinds.length)];
}

interface ConfiguredCase {
  readonly registry: ExtensionRegistry;
  readonly generatedKinds: boolean;
  readonly ruleCase: HealthRuleCase;
  readonly fields: FieldValues;
}

const arbConfiguredCase: fc.Arbitrary<ConfiguredCase> = fc
  .record({
    registry: arbInventoryRegistry,
    generatedKinds: fc.integer({ min: 0, max: 3 }).map((n) => n === 0),
  })
  .chain(({ registry, generatedKinds }) =>
    fc
      .record({
        ruleCase: arbHealthRuleCase({
          kinds: ruleKindsOf(registry, generatedKinds),
          receipts: ["fresh"],
        }),
        powerState: arbPowerState,
      })
      .map(
        ({ ruleCase, powerState }): ConfiguredCase => ({
          registry,
          generatedKinds,
          ruleCase,
          fields: fieldsWith(powerState),
        }),
      ),
  );

const COMPUTE_ITEM_KINDS = [COMPUTE_KINDS.host, COMPUTE_KINDS.vm] as const;

/** A `status` value: the three statuses often, near misses, other types, or none. */
const arbStatus: fc.Arbitrary<FieldValue | undefined> = fc.oneof(
  { arbitrary: fc.constantFrom("fault", "warning", "ok"), weight: 6 },
  {
    arbitrary: fc.constantFrom("Fault", "WARNING", "OK", " ok", "down", "degraded", ""),
    weight: 2,
  },
  { arbitrary: fc.oneof(fc.integer({ min: -5, max: 5 }), fc.boolean()), weight: 1 },
  { arbitrary: fc.array(fc.constantFrom("fault", "warning", "ok"), { maxLength: 2 }), weight: 1 },
  { arbitrary: fc.constant(undefined), weight: 2 },
);

/** Configured rules that list only kinds other than Host and VM, so they never apply to either. */
const NON_COMPUTE_KINDS = healthKindsOf(FIXTURE_REGISTRY).filter(
  (kind) => kind !== COMPUTE_KINDS.host && kind !== COMPUTE_KINDS.vm,
);

interface ComputeCase {
  readonly registry: ExtensionRegistry;
  readonly clock: HealthClock;
  readonly kind: KindName;
  readonly status: FieldValue | undefined;
  readonly powerState: string | undefined;
  readonly item: HealthRuleItem;
  readonly otherKindRules: readonly ConfiguredHealthRule[];
}

const arbComputeCase: fc.Arbitrary<ComputeCase> = arbHealthClock.chain((clock) =>
  fc
    .record({
      registry: fc.constantFrom(COMPUTE_REGISTRY, FIXTURE_REGISTRY),
      kind: fc.constantFrom(...COMPUTE_ITEM_KINDS),
      status: arbStatus,
      powerState: arbPowerState,
      temperature: fc.option(fc.integer({ min: 0, max: 120 }), { nil: undefined }),
      ages: fc.tuple(
        fc.integer({ min: 0, max: clock.stalenessThresholdMs - 1 }),
        fc.integer({ min: 0, max: clock.stalenessThresholdMs - 1 }),
      ),
      otherKindRules: arbConfiguredHealthRules({
        kinds: NON_COMPUTE_KINDS,
        signalNames: [STATUS_SIGNAL, "temperature"],
        maxRules: 4,
      }),
    })
    .map(({ registry, kind, status, powerState, temperature, ages, otherKindRules }) => {
      const signals: HealthSignal[] = [];
      if (status !== undefined) {
        signals.push({ name: STATUS_SIGNAL, value: status, reportedAt: clock.now - ages[0] });
      }
      // A second, fresh Health_Signal where `status` is absent, so the rules still decide.
      if (temperature !== undefined || status === undefined) {
        signals.push({
          name: "temperature",
          value: temperature ?? 20,
          reportedAt: clock.now - ages[1],
        });
      }
      return {
        registry,
        clock,
        kind,
        status,
        powerState,
        item: itemOf(kind, signals, fieldsWith(powerState)),
        otherKindRules,
      };
    }),
);

/**
 * The oracle of the Compute_Extension's default Health_Rules (Req 4.3, 4.23), written out: the
 * status fault, then warning, then ok, then a Stopped VM without fault, else no rule.
 */
function expectedComputeDefault(
  kind: KindName,
  status: FieldValue | undefined,
  powerState: string | undefined,
): Outcome {
  if (status === "fault") {
    return ruleOutcome("compute-status-fault" as HealthRuleId, "Critical");
  }
  if (status === "warning") {
    return ruleOutcome("compute-status-warning" as HealthRuleId, "Degraded");
  }
  if (status === "ok") {
    return ruleOutcome("compute-status-ok" as HealthRuleId, "Healthy");
  }
  if (kind === COMPUTE_KINDS.vm && powerState === "Stopped") {
    return ruleOutcome("compute-stopped-vm" as HealthRuleId, "Healthy");
  }
  return NO_MATCH;
}

interface ComputeRuleCase {
  readonly registry: ExtensionRegistry;
  readonly ruleCase: HealthRuleCase;
  readonly powerState: string | undefined;
}

const arbComputeRuleCase: fc.Arbitrary<ComputeRuleCase> = fc.record({
  registry: fc.constantFrom(COMPUTE_REGISTRY, FIXTURE_REGISTRY),
  ruleCase: arbHealthRuleCase({
    kinds: COMPUTE_ITEM_KINDS,
    signalNames: [STATUS_SIGNAL, "temperature"],
    receipts: ["fresh"],
  }),
  powerState: arbPowerState,
});

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

const TEST_TIMEOUT_MS = 60_000;

describe("Feature: hall-model, Property 20: Health rule precedence", () => {
  it(
    "assigns the Health_State of the first matching configured rule in Backend_Configuration order, else that of the first matching default rule",
    () => {
      const seen = {
        configuredWins: 0,
        defaultWins: 0,
        noMatch: 0,
        generatedKinds: 0,
        orderDecides: 0,
        skippedBeforeMatch: 0,
        configuredOverDefault: 0,
      };
      fc.assert(
        fc.property(arbConfiguredCase, ({ registry, generatedKinds, ruleCase: c, fields }) => {
          const item = itemOf(c.kind, c.signals, fields);
          const defaults = firstDefaultOutcome(registry, item);
          const expected = configuredOutcome(c) ?? defaults;

          // 1. The first `match` rule, else the first matching default rule.
          const evaluation = evaluate(registry, c.rules, item, c.clock);
          expect(outcomeOf(evaluation)).toEqual(expected);

          // 2. In reverse order, the last `match` rule decides.
          const last = c.matchingRules.at(-1);
          const lastRule = c.rules.find(({ id }) => id === last);
          const reversed = evaluate(registry, [...c.rules].reverse(), item, c.clock);
          expect(outcomeOf(reversed)).toEqual(
            lastRule === undefined ? defaults : ruleOutcome(lastRule.id, lastRule.result),
          );

          // 3. `miss` and `other-kind` rules never decide.
          const matching = c.labeledRules
            .filter(({ role }) => role === "match")
            .map(({ rule }) => rule);
          expect(evaluate(registry, matching, item, c.clock)).toEqual(evaluation);

          if (expected.cause === "rule") {
            if (c.firstMatch !== undefined) {
              seen.configuredWins += 1;
              // A default rule would also have matched.
              if (defaults.cause === "rule") {
                seen.configuredOverDefault += 1;
              }
            } else {
              seen.defaultWins += 1;
            }
          } else {
            seen.noMatch += 1;
          }
          if (generatedKinds) {
            seen.generatedKinds += 1;
          }
          if (lastRule !== undefined && lastRule.result !== c.firstMatch?.result) {
            seen.orderDecides += 1;
          }
          const firstIndex = c.labeledRules.findIndex(({ role }) => role === "match");
          if (firstIndex > 0) {
            seen.skippedBeforeMatch += 1;
          }
        }),
        { numRuns: 300 },
      );

      // The edge cases occurred, so the checks above were not vacuous.
      expect(seen.configuredWins, "a configured rule decided").toBeGreaterThan(0);
      expect(seen.defaultWins, "a default rule decided").toBeGreaterThan(0);
      expect(seen.noMatch, "no rule matched").toBeGreaterThan(0);
      expect(seen.generatedKinds, "kinds without default rules").toBeGreaterThan(0);
      expect(seen.orderDecides, "matching rules with different results").toBeGreaterThan(0);
      expect(
        seen.skippedBeforeMatch,
        "rules that do not apply before the first match",
      ).toBeGreaterThan(0);
      expect(
        seen.configuredOverDefault,
        "a configured rule in front of a default rule",
      ).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "rates Hosts and VMs by the default rules in the order fault, warning, ok, then Stopped without fault, with configured rules for other kinds changing nothing",
    () => {
      const seen = new Map<string, number>();
      const count = (label: string) => seen.set(label, (seen.get(label) ?? 0) + 1);
      fc.assert(
        fc.property(arbComputeCase, (c) => {
          const expected = expectedComputeDefault(c.kind, c.status, c.powerState);
          const evaluation = evaluate(c.registry, [], c.item, c.clock);
          expect(outcomeOf(evaluation)).toEqual(expected);
          expect(evaluate(c.registry, c.otherKindRules, c.item, c.clock)).toEqual(evaluation);

          count(expected.cause === "rule" ? expected.rule : expected.cause);
          if (c.powerState === "Stopped" && expected.cause === "rule") {
            if (c.status === "fault") {
              count("fault over Stopped");
            } else if (c.kind === COMPUTE_KINDS.vm && expected.rule !== "compute-stopped-vm") {
              count("status over Stopped");
            }
          }
          if (
            c.kind === COMPUTE_KINDS.host &&
            c.powerState === "Stopped" &&
            expected.cause === "no-matching-rule"
          ) {
            count("Stopped Host without status rule");
          }
          if (c.otherKindRules.length > 0) {
            count("configured rules for other kinds");
          }
        }),
        { numRuns: 300 },
      );

      for (const label of [
        "compute-status-fault",
        "compute-status-warning",
        "compute-status-ok",
        "compute-stopped-vm",
        "no-matching-rule",
        "fault over Stopped",
        "status over Stopped",
        "Stopped Host without status rule",
        "configured rules for other kinds",
      ]) {
        expect(seen.get(label) ?? 0, label).toBeGreaterThan(0);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "puts configured rules for Hosts and VMs in front of the Compute_Extension's default rules",
    () => {
      const seen = { configuredWins: 0, defaultsDecide: 0, overrides: 0 };
      fc.assert(
        fc.property(arbComputeRuleCase, ({ registry, ruleCase: c, powerState }) => {
          const item = itemOf(c.kind, c.signals, fieldsWith(powerState));
          const status = Object.hasOwn(c.values, STATUS_SIGNAL)
            ? c.values[STATUS_SIGNAL]
            : undefined;
          const defaults = expectedComputeDefault(c.kind, status, powerState);
          const configured = configuredOutcome(c);
          const evaluation = evaluate(registry, c.rules, item, c.clock);
          expect(outcomeOf(evaluation)).toEqual(configured ?? defaults);

          if (configured === undefined) {
            seen.defaultsDecide += 1;
          } else {
            seen.configuredWins += 1;
            if (configured.state !== defaults.state || defaults.cause !== "rule") {
              seen.overrides += 1;
            }
          }
        }),
        { numRuns: 300 },
      );

      expect(seen.configuredWins, "a configured rule decided").toBeGreaterThan(0);
      expect(seen.defaultsDecide, "the default rules decided").toBeGreaterThan(0);
      expect(seen.overrides, "a configured rule overrode the default rules").toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
