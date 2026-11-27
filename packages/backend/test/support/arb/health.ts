// fast-check arbitraries for Health_Rules, Health_Signals, and receipt times (tasks.md, task 7.4).
//
// The arbitraries produce data only. They do not import the Health_Rule evaluation (task 7.1) or
// the assembly of input Health_Signals (task 7.2); each case carries labels that say what it was
// built to be, so that the property tests of tasks 7.5 to 7.12 can check the Health_Aggregator
// against the labels.
//
// - `arbHealthClock` gives a Refresh_Interval in its allowed range (5 to 300 seconds), the
//   Staleness_Threshold of three times the Refresh_Interval, and a `now`.
// - `arbHealthRuleCase` gives one item of a kind with input Health_Signals, and configured
//   Health_Rules for that kind and other kinds in random Backend_Configuration order. Each rule
//   carries a role: `match` (it lists the kind and all of its conditions hold), `miss` (it lists
//   the kind and exactly one condition fails, for a labeled reason), or `other-kind` (all of its
//   conditions hold, but it lists only other kinds, so it never applies; design choice 9). The case
//   is labeled `miss`, `match-one`, or `match-several` by how many rules match, and records the
//   matching rules and the first of them in configuration order (Req 4.10, 4.12).
// - Each Health_Signal of a rule case has a receipt stamp (`reportedAt`). The receipt label says
//   whether all of the item's Health_Signals were received within the Staleness_Threshold
//   (`fresh`), some were (`mixed`), or none was (`stale`) (Req 4.9).
// - `arbConfiguredHealthRules` gives a list of schema-valid configured Health_Rules with random
//   conditions for given kinds, and `arbConfiguredHealthRulesFor` does so for the kinds and
//   declared Health_Signals of a registry, for the tests that run `computeHealth` over Inventories.
// - `arbInventoryReceipts` restamps the Health_Signals of an Inventory inside and outside the
//   Staleness_Threshold, with a receipt label per item and the `lastSignalAt` of the design's
//   `computeHealth` input.
//
// Receipt stamps never lie on the Staleness_Threshold itself: an age is at most the threshold
// minus 1 ms inside, and at least the threshold plus 1 ms outside, so a test holds whether "within"
// includes the threshold or not. No stamp lies after `now`.
//
// Condition values follow the configured Health_Rule schema (`configuredHealthRuleSchema`): a
// condition on a Health_Signal that the item lacks, or whose value is a list, does not hold, and a
// numeric comparison holds only for a number. Holding conditions compare values of the same type;
// failing conditions include traps for loose comparisons, such as a numeric comparison on the
// string "10" or on `true`, an `equals` on the first element of a list value, and a `notEquals` on
// an absent Health_Signal. Numbers are multiples of 0.25, so every sum is exact.
//
// Structural choices are read from a generated list of numbers (`Tape` of the Inventory
// arbitraries), so fast-check shrinks a failing case toward fewer rules, fewer conditions, and
// first options. The labels are drawn outside the tape, so each label occurs whatever the tape.
import {
  CORE_SETTING_RANGES,
  type Component,
  type ConfiguredHealthCondition,
  type ConfiguredHealthRule,
  type Entity,
  type FieldScalar,
  type FieldValue,
  type HealthRuleId,
  type HealthSignal,
  type HealthState,
  type Inventory,
  type ItemKey,
  type KindName,
  type Link,
  SEVERITY_ORDER,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import fc from "fast-check";
import type { ExtensionRegistry } from "../../../src/extensions/registry.js";
import { arbInventoryRegistry, TAPE_MAX, Tape } from "./inventory.js";

// ---------------------------------------------------------------------------------------------
// Clock and Staleness_Threshold
// ---------------------------------------------------------------------------------------------

/** The Staleness_Threshold is this many Refresh_Intervals (shared glossary). */
export const STALENESS_FACTOR = 3;

/** The Refresh_Interval, the Staleness_Threshold, and the time at which health is computed. */
export interface HealthClock {
  /** Whole seconds from 5 to 300, in milliseconds. */
  readonly refreshIntervalMs: number;
  /** Three times the Refresh_Interval, in milliseconds. */
  readonly stalenessThresholdMs: number;
  /** Epoch milliseconds. */
  readonly now: number;
}

/** The Staleness_Threshold of a Refresh_Interval, both in milliseconds. */
export function stalenessThresholdMs(refreshIntervalMs: number): number {
  return STALENESS_FACTOR * refreshIntervalMs;
}

const REFRESH = CORE_SETTING_RANGES.refreshInterval;

/** Late enough that every generated receipt stamp is a positive epoch time. */
const NOW_MIN = 1_700_000_000_000;
const NOW_MAX = 1_900_000_000_000;

/** The largest factor of the Staleness_Threshold by which a stale stamp lies past it. */
const MAX_STALE_FACTOR = 10;

/** A Refresh_Interval, weighted toward the ends of its range and the default, and a `now`. */
export const arbHealthClock: fc.Arbitrary<HealthClock> = fc
  .record({
    seconds: fc.oneof(
      fc.constantFrom(REFRESH.min, REFRESH.default, REFRESH.max),
      fc.integer({ min: REFRESH.min, max: REFRESH.max }),
    ),
    now: fc.integer({ min: NOW_MIN, max: NOW_MAX }),
  })
  .map(({ seconds, now }) => {
    const refreshIntervalMs = seconds * 1_000;
    return {
      refreshIntervalMs,
      stalenessThresholdMs: stalenessThresholdMs(refreshIntervalMs),
      now,
    };
  });

/**
 * Whether an item's own Health_Signals were received within the Staleness_Threshold: all of them
 * (`fresh`), at least one and not all (`mixed`), or none (`stale`). Only `stale` makes the item
 * Unknown by Req 4.9; for `fresh` and `mixed` the Health_Rules decide over all input Health_Signals.
 */
export const RECEIPT_LABELS = ["fresh", "mixed", "stale"] as const;

export type ReceiptLabel = (typeof RECEIPT_LABELS)[number];

/** A fraction from 0 to just below 1, read from the tape. */
function fraction(tape: Tape): number {
  return tape.below(TAPE_MAX + 1) / (TAPE_MAX + 1);
}

/** An age strictly inside the Staleness_Threshold: 0 to the threshold minus 1 ms. */
function insideAge(clock: HealthClock, tape: Tape): number {
  const last = clock.stalenessThresholdMs - 1;
  switch (tape.below(4)) {
    case 0:
      return 0;
    case 1:
      return last;
    default:
      return Math.floor(fraction(tape) * last);
  }
}

/** An age strictly outside the Staleness_Threshold: from the threshold plus 1 ms. */
function outsideAge(clock: HealthClock, tape: Tape): number {
  const first = clock.stalenessThresholdMs + 1;
  return tape.chance(1, 4)
    ? first
    : first + Math.floor(fraction(tape) * (MAX_STALE_FACTOR - 1) * clock.stalenessThresholdMs);
}

/** A receipt stamp inside or outside the Staleness_Threshold of the clock. */
function receiptStamp(clock: HealthClock, inside: boolean, tape: Tape): number {
  return clock.now - (inside ? insideAge(clock, tape) : outsideAge(clock, tape));
}

/**
 * For `count` Health_Signals with the receipt label, whether each was received within the
 * Staleness_Threshold. `mixed` needs at least 2 Health_Signals and has one of each.
 */
function freshFlags(receipt: ReceiptLabel, count: number, tape: Tape): boolean[] {
  if (receipt !== "mixed") {
    return Array.from({ length: count }, () => receipt === "fresh");
  }
  if (count < 2) {
    throw new Error("a mixed receipt needs at least 2 Health_Signals");
  }
  const flags = Array.from({ length: count }, () => tape.chance(1, 2));
  const fresh = tape.below(count);
  const stale = (fresh + 1 + tape.below(count - 1)) % count;
  flags[fresh] = true;
  flags[stale] = false;
  return flags;
}

// ---------------------------------------------------------------------------------------------
// Kinds and Health_Signal names
// ---------------------------------------------------------------------------------------------

/**
 * The kinds of a registry whose items have a Health_State of their own (Req 4.2): its entity
 * kinds, Component_Kinds, and Link_Kinds, in declaration order.
 */
export function healthKindsOf(registry: ExtensionRegistry): KindName[] {
  return registry.declarations.flatMap((declaration) => [
    ...declaration.entityKinds.map(({ name }) => name),
    ...declaration.componentKinds.map(({ name }) => name),
    ...declaration.linkKinds.map(({ name }) => name),
  ]);
}

/** The Health_Signal names that the registry declares for the kinds, sorted, each once. */
export function healthSignalNamesOf(
  registry: ExtensionRegistry,
  kinds: readonly KindName[] = healthKindsOf(registry),
): string[] {
  const names = new Set<string>();
  for (const name of kinds) {
    const kind = registry.kind(name);
    if (
      kind?.category === "entity" ||
      kind?.category === "component" ||
      kind?.category === "link"
    ) {
      for (const signal of kind.decl.healthSignals) {
        names.add(signal.name);
      }
    }
  }
  return [...names].sort();
}

/** Kind names that no registry declares, which configured Health_Rules may still list. */
export function generatedKindNames(count: number): KindName[] {
  return Array.from({ length: count }, (_, index) => `Gen_Health_Kind_${index}` as KindName);
}

/**
 * The kinds of a registry of `arbInventoryRegistry`, or generated names, with at least 2 kinds, so
 * that a configured Health_Rule can list a kind other than an item's.
 */
export const arbHealthKinds: fc.Arbitrary<readonly KindName[]> = fc
  .oneof(
    { arbitrary: arbInventoryRegistry.map(healthKindsOf), weight: 3 },
    { arbitrary: fc.integer({ min: 2, max: 4 }).map(generatedKindNames), weight: 1 },
  )
  .map((kinds) =>
    kinds.length >= 2 ? kinds : [...kinds, ...generatedKindNames(2 - kinds.length)],
  );

/**
 * The default Health_Signal names of the generated items: `status` and the names of the fixture
 * Extension's Health_Signals, and one name that no declaration uses.
 */
export const HEALTH_SIGNAL_NAMES = [
  STATUS_SIGNAL,
  "linkState",
  "errorRate",
  "signalLoss",
  "temperature",
] as const;

/** The name of a Health_Signal that no generated item has. */
export const ABSENT_SIGNAL_NAME = "absentSignal";

// ---------------------------------------------------------------------------------------------
// Values and conditions
// ---------------------------------------------------------------------------------------------

/** The string values of generated Health_Signals; "10" is a trap for loose numeric comparison. */
export const STRING_SIGNAL_VALUES = ["ok", "warning", "fault", "up", "down", "10"] as const;

type ScalarType = "string" | "number" | "boolean";

const SCALAR_TYPES: readonly ScalarType[] = ["string", "number", "boolean"];

type NumericOperator = "greaterThan" | "greaterThanOrEqual" | "lessThan" | "lessThanOrEqual";

const NUMERIC_OPERATORS: readonly NumericOperator[] = [
  "greaterThan",
  "greaterThanOrEqual",
  "lessThan",
  "lessThanOrEqual",
];

/** A multiple of 0.25 from -50 to 100. */
function numberValue(tape: Tape): number {
  return tape.between(-200, 400) / 4;
}

/** A positive difference, a multiple of 0.25 from 0.25 to 10. */
function delta(tape: Tape): number {
  return tape.between(1, 40) / 4;
}

function scalarOfType(type: ScalarType, tape: Tape): FieldScalar {
  switch (type) {
    case "string":
      return tape.pick(STRING_SIGNAL_VALUES);
    case "number":
      return numberValue(tape);
    case "boolean":
      return tape.chance(1, 2);
  }
}

function scalarValue(tape: Tape): FieldScalar {
  return scalarOfType(tape.pick(SCALAR_TYPES), tape);
}

/** A list of 0 to 3 values of one scalar type. */
function listValue(tape: Tape): FieldScalar[] {
  const type = tape.pick(SCALAR_TYPES);
  return Array.from({ length: tape.below(4) }, () => scalarOfType(type, tape));
}

/** A value of the same type as `value` and different from it. */
function otherValue(value: FieldScalar, tape: Tape): FieldScalar {
  if (typeof value === "string") {
    return tape.pick(STRING_SIGNAL_VALUES.filter((candidate) => candidate !== value));
  }
  if (typeof value === "number") {
    return tape.chance(1, 2) ? value + delta(tape) : value - delta(tape);
  }
  return !value;
}

/** 1 to 3 values of the same type as `value`, all different from it and from each other. */
function otherValues(value: FieldScalar, tape: Tape): FieldScalar[] {
  const values: FieldScalar[] = [];
  const count = 1 + tape.below(3);
  for (let index = 0; index < count * 3 && values.length < count; index += 1) {
    const candidate = otherValue(value, tape);
    if (!values.includes(candidate)) {
      values.push(candidate);
    }
  }
  return values;
}

/** A condition that holds for a Health_Signal with the scalar value `value` (same-type values). */
function holdingCondition(
  signal: string,
  value: FieldScalar,
  tape: Tape,
): ConfiguredHealthCondition {
  const variants = typeof value === "number" ? 7 : 3;
  switch (tape.below(variants)) {
    case 0:
      return { signal, op: "equals", value };
    case 1: {
      const values = otherValues(value, tape);
      values.splice(tape.below(values.length + 1), 0, value);
      return { signal, op: "oneOf", value: values };
    }
    case 2:
      return { signal, op: "notEquals", value: otherValue(value, tape) };
    default: {
      const v = value as number;
      const op = tape.pick(NUMERIC_OPERATORS);
      switch (op) {
        case "greaterThan":
          return { signal, op, value: v - delta(tape) };
        case "greaterThanOrEqual":
          return { signal, op, value: tape.chance(1, 2) ? v : v - delta(tape) };
        case "lessThan":
          return { signal, op, value: v + delta(tape) };
        case "lessThanOrEqual":
          return { signal, op, value: tape.chance(1, 2) ? v : v + delta(tape) };
      }
    }
  }
}

/**
 * Why a `miss` rule's failing condition does not hold:
 * - `different-value`: `equals` another value, or `oneOf` values that leave the value out;
 * - `not-equals-same-value`: `notEquals` the value itself;
 * - `wrong-side`: a numeric comparison of a number on the other side of the bound;
 * - `not-a-number`: a numeric comparison of a string or a boolean;
 * - `list-value`: any comparison of a Health_Signal whose value is a list;
 * - `absent-signal`: any comparison of a Health_Signal that the item lacks.
 */
export const MISS_REASONS = [
  "different-value",
  "not-equals-same-value",
  "wrong-side",
  "not-a-number",
  "list-value",
  "absent-signal",
] as const;

export type MissReason = (typeof MISS_REASONS)[number];

/** A condition that would hold if `sample` were the scalar value of the Health_Signal. */
function temptingCondition(
  signal: string,
  sample: FieldScalar | undefined,
  tape: Tape,
): ConfiguredHealthCondition {
  if (sample === undefined) {
    return tape.chance(1, 2)
      ? { signal, op: "notEquals", value: tape.pick(STRING_SIGNAL_VALUES) }
      : { signal, op: tape.pick(NUMERIC_OPERATORS), value: numberValue(tape) };
  }
  return holdingCondition(signal, sample, tape);
}

interface ItemSignal {
  readonly name: string;
  readonly value: FieldValue;
}

/** The reasons for which a condition on one of the item's Health_Signals can fail. */
function missReasonsFor(signals: readonly ItemSignal[]): MissReason[] {
  const reasons: MissReason[] = ["different-value", "not-equals-same-value"];
  if (signals.some(({ value }) => typeof value === "number")) {
    reasons.push("wrong-side");
  }
  if (signals.some(({ value }) => typeof value === "string" || typeof value === "boolean")) {
    reasons.push("not-a-number");
  }
  if (signals.some(({ value }) => Array.isArray(value))) {
    reasons.push("list-value");
  }
  reasons.push("absent-signal");
  return reasons;
}

function scalarSignals(signals: readonly ItemSignal[]): { name: string; value: FieldScalar }[] {
  return signals.flatMap(({ name, value }) => (Array.isArray(value) ? [] : [{ name, value }]));
}

/** A bound of the comparison on the other side of the number `v`, so the comparison fails. */
function wrongSideBound(op: NumericOperator, v: number, tape: Tape): number {
  switch (op) {
    case "greaterThan":
      return tape.chance(1, 2) ? v : v + delta(tape);
    case "greaterThanOrEqual":
      return v + delta(tape);
    case "lessThan":
      return tape.chance(1, 2) ? v : v - delta(tape);
    case "lessThanOrEqual":
      return v - delta(tape);
  }
}

/** A condition that fails on the item's Health_Signals for the reason. */
function failingCondition(
  reason: MissReason,
  signals: readonly ItemSignal[],
  absentName: string,
  tape: Tape,
): ConfiguredHealthCondition {
  const scalars = scalarSignals(signals);
  switch (reason) {
    case "different-value": {
      const { name, value } = tape.pick(scalars);
      return tape.chance(1, 2)
        ? { signal: name, op: "equals", value: otherValue(value, tape) }
        : { signal: name, op: "oneOf", value: otherValues(value, tape) };
    }
    case "not-equals-same-value": {
      const { name, value } = tape.pick(scalars);
      return { signal: name, op: "notEquals", value };
    }
    case "wrong-side": {
      const { name, value } = tape.pick(scalars.filter((s) => typeof s.value === "number"));
      const op = tape.pick(NUMERIC_OPERATORS);
      return { signal: name, op, value: wrongSideBound(op, value as number, tape) };
    }
    case "not-a-number": {
      const { name, value } = tape.pick(scalars.filter((s) => typeof s.value !== "number"));
      // "10" > 5 and true > 0 hold under JavaScript's loose comparison.
      const bound = value === "10" ? 5 : value === true ? 0 : numberValue(tape);
      return { signal: name, op: tape.pick(NUMERIC_OPERATORS), value: bound };
    }
    case "list-value": {
      const lists = signals.filter(({ value }) => Array.isArray(value));
      const { name, value } = tape.pick(lists);
      const first = Array.isArray(value) ? value[0] : undefined;
      return temptingCondition(name, first, tape);
    }
    case "absent-signal":
      return temptingCondition(absentName, tape.chance(1, 2) ? scalarValue(tape) : undefined, tape);
  }
}

/** A random condition on one of the names, not built to hold or fail for any item. */
function randomCondition(names: readonly string[], tape: Tape): ConfiguredHealthCondition {
  const signal = tape.pick(names);
  switch (tape.below(4)) {
    case 0:
      return { signal, op: "equals", value: scalarValue(tape) };
    case 1:
      return { signal, op: "notEquals", value: scalarValue(tape) };
    case 2:
      return {
        signal,
        op: "oneOf",
        value: Array.from({ length: 1 + tape.below(3) }, () => scalarValue(tape)),
      };
    default:
      return { signal, op: tape.pick(NUMERIC_OPERATORS), value: numberValue(tape) };
  }
}

/** Rule identifiers `cfg-rule-0` and on, in an order that the tape shuffles. */
function shuffledRuleIds(count: number, tape: Tape): HealthRuleId[] {
  return tape.shuffle(
    Array.from({ length: count }, (_, index) => `cfg-rule-${index}` as HealthRuleId),
  );
}

// ---------------------------------------------------------------------------------------------
// One item with configured Health_Rules
// ---------------------------------------------------------------------------------------------

/** How many of the configured Health_Rules match the item. */
export const RULE_MATCH_LABELS = ["miss", "match-one", "match-several"] as const;

export type RuleMatchLabel = (typeof RULE_MATCH_LABELS)[number];

/**
 * What a configured Health_Rule was built to be for the item: it lists the item's kind and matches
 * (`match`), lists the kind and misses (`miss`), or matches the item's Health_Signals but lists
 * only other kinds (`other-kind`).
 */
export const RULE_ROLES = ["match", "miss", "other-kind"] as const;

export type RuleRole = (typeof RULE_ROLES)[number];

/** One configured Health_Rule with its role for the item. */
export interface LabeledHealthRule {
  readonly rule: ConfiguredHealthRule;
  readonly role: RuleRole;
  /** For a `miss` rule: why its one failing condition fails. */
  readonly missReason?: MissReason;
  /** For a `miss` rule: the index of the failing condition in `rule.conditions`. */
  readonly failingCondition?: number;
}

/**
 * What the configured Health_Rules give the item: Unknown where no Health_Signal was received within
 * the Staleness_Threshold (Req 4.9), else the Health_State of the first matching configured rule in
 * configuration order (Req 4.12), else nothing; the default Health_Rules of the kind then decide,
 * and the item is Unknown where none of those match either (Req 4.10).
 */
export type ConfiguredRuleOutcome =
  | { readonly cause: "stale"; readonly state: "Unknown" }
  | { readonly cause: "configured-rule"; readonly rule: HealthRuleId; readonly state: HealthState }
  | { readonly cause: "no-configured-rule" };

/** One item of a kind with its input Health_Signals and the configured Health_Rules. */
export interface HealthRuleCase {
  readonly clock: HealthClock;
  /** The kinds that the configured rules list, the item's kind among them. */
  readonly kinds: readonly KindName[];
  /** The item's kind. */
  readonly kind: KindName;
  /** The item's input Health_Signals, with distinct names and receipt stamps. */
  readonly signals: readonly HealthSignal[];
  /** The values of `signals` by name, as a default rule's condition receives them in `own`. */
  readonly values: Readonly<Record<string, FieldValue>>;
  /** The names of the Health_Signals received within the Staleness_Threshold. */
  readonly freshSignals: readonly string[];
  readonly receipt: ReceiptLabel;
  /** The configured Health_Rules in Backend_Configuration order, with unique identifiers. */
  readonly rules: readonly ConfiguredHealthRule[];
  /** `rules` with their roles, in the same order. */
  readonly labeledRules: readonly LabeledHealthRule[];
  readonly match: RuleMatchLabel;
  /** The identifiers of the `match` rules, in configuration order. */
  readonly matchingRules: readonly HealthRuleId[];
  /** The first `match` rule in configuration order. */
  readonly firstMatch?: ConfiguredHealthRule;
  readonly outcome: ConfiguredRuleOutcome;
}

export interface HealthRuleCaseOptions {
  /** The kinds that rules list, at least 1; `arbHealthKinds` by default. */
  readonly kinds?: readonly KindName[];
  /** The names of the item's Health_Signals, at least 2 and distinct; `HEALTH_SIGNAL_NAMES` by default. */
  readonly signalNames?: readonly string[];
  /** The receipt labels to draw from; all by default. */
  readonly receipts?: readonly ReceiptLabel[];
  /** The match labels to draw from; all by default. */
  readonly matches?: readonly RuleMatchLabel[];
}

interface RuleCaseParams {
  readonly clock: HealthClock;
  readonly kinds: readonly KindName[];
  readonly signalNames: readonly string[];
  readonly receipt: ReceiptLabel;
  readonly match: RuleMatchLabel;
  readonly tape: Tape;
}

/** The kinds of a rule that applies to `kind`: it and up to 2 others, shuffled. */
function kindsWith(kind: KindName, others: readonly KindName[], tape: Tape): KindName[] {
  return tape.shuffle([kind, ...tape.sample(others, tape.below(3))]);
}

function buildRuleCase(params: RuleCaseParams): HealthRuleCase {
  const { clock, kinds, signalNames, receipt, match, tape } = params;
  const kind = tape.pick(kinds);
  const others = kinds.filter((candidate) => candidate !== kind);

  // The item's Health_Signals: the first one scalar, so a rule can match.
  const minimum = receipt === "mixed" ? 2 : 1;
  const count = Math.max(minimum, 1 + tape.below(Math.min(4, signalNames.length)));
  const names = tape.sample(signalNames, count);
  const itemSignals: ItemSignal[] = names.map((name, index) => ({
    name,
    value: index > 0 && tape.chance(1, 4) ? listValue(tape) : scalarValue(tape),
  }));
  const flags = freshFlags(receipt, itemSignals.length, tape);
  const signals: HealthSignal[] = itemSignals.map(({ name, value }, index) => ({
    name,
    value,
    reportedAt: receiptStamp(clock, flags[index] ?? false, tape),
  }));
  const absentName = signalNames.find((name) => !names.includes(name)) ?? ABSENT_SIGNAL_NAME;
  const scalars = scalarSignals(itemSignals);
  const reasons = missReasonsFor(itemSignals);

  const holding = (conditionCount: number): ConfiguredHealthCondition[] =>
    Array.from({ length: conditionCount }, () => {
      const { name, value } = tape.pick(scalars);
      return holdingCondition(name, value, tape);
    });

  const matchCount = match === "miss" ? 0 : match === "match-one" ? 1 : 2 + tape.below(2);
  const missCount = tape.between(match === "miss" ? 1 : 0, 3);
  const otherCount = others.length === 0 ? 0 : tape.below(3);
  const roles: RuleRole[] = tape.shuffle([
    ...Array.from({ length: matchCount }, (): RuleRole => "match"),
    ...Array.from({ length: missCount }, (): RuleRole => "miss"),
    ...Array.from({ length: otherCount }, (): RuleRole => "other-kind"),
  ]);
  const ids = shuffledRuleIds(roles.length, tape);

  const buildRule = (role: RuleRole, id: HealthRuleId): LabeledHealthRule => {
    const result = tape.pick(SEVERITY_ORDER);
    if (role === "match") {
      const conditions = holding(1 + tape.below(3));
      return { role, rule: { id, kinds: kindsWith(kind, others, tape), conditions, result } };
    }
    if (role === "other-kind") {
      const conditions = holding(1 + tape.below(2));
      return {
        role,
        rule: { id, kinds: tape.sample(others, 1 + tape.below(2)), conditions, result },
      };
    }
    const missReason = tape.pick(reasons);
    const conditions = holding(tape.below(3));
    const failing = tape.below(conditions.length + 1);
    conditions.splice(failing, 0, failingCondition(missReason, itemSignals, absentName, tape));
    return {
      role,
      missReason,
      failingCondition: failing,
      rule: { id, kinds: kindsWith(kind, others, tape), conditions, result },
    };
  };
  const labeledRules = roles.map((role, index) => buildRule(role, ids[index] as HealthRuleId));

  const matching = labeledRules.filter(({ role }) => role === "match").map(({ rule }) => rule);
  const firstMatch = matching[0];
  const outcome: ConfiguredRuleOutcome =
    receipt === "stale"
      ? { cause: "stale", state: "Unknown" }
      : firstMatch !== undefined
        ? { cause: "configured-rule", rule: firstMatch.id, state: firstMatch.result }
        : { cause: "no-configured-rule" };

  return {
    clock,
    kinds,
    kind,
    signals,
    values: Object.fromEntries(itemSignals.map(({ name, value }) => [name, value])),
    freshSignals: names.filter((_, index) => flags[index] === true),
    receipt,
    rules: labeledRules.map(({ rule }) => rule),
    labeledRules,
    match,
    matchingRules: matching.map(({ id }) => id),
    ...(firstMatch !== undefined ? { firstMatch } : {}),
    outcome,
  };
}

const tapeArb = fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 96 });

/**
 * One item of a kind with input Health_Signals that match none, one, or several of the configured
 * Health_Rules for its kind, with receipt stamps inside and outside the Staleness_Threshold. The
 * file header describes the labels.
 */
export function arbHealthRuleCase(
  options: HealthRuleCaseOptions = {},
): fc.Arbitrary<HealthRuleCase> {
  const signalNames = options.signalNames ?? HEALTH_SIGNAL_NAMES;
  if (new Set(signalNames).size < 2 || new Set(signalNames).size !== signalNames.length) {
    throw new Error("signalNames must hold at least 2 distinct names");
  }
  if (options.kinds !== undefined && options.kinds.length === 0) {
    throw new Error("kinds must hold at least 1 kind");
  }
  const kindsArb = options.kinds !== undefined ? fc.constant(options.kinds) : arbHealthKinds;
  return fc
    .record({
      clock: arbHealthClock,
      kinds: kindsArb,
      receipt: fc.constantFrom(...(options.receipts ?? RECEIPT_LABELS)),
      match: fc.constantFrom(...(options.matches ?? RULE_MATCH_LABELS)),
      tape: tapeArb,
    })
    .map(({ tape, ...rest }) => buildRuleCase({ ...rest, signalNames, tape: new Tape(tape) }));
}

// ---------------------------------------------------------------------------------------------
// Configured Health_Rules for Inventories
// ---------------------------------------------------------------------------------------------

export interface ConfiguredHealthRulesOptions {
  /** The kinds that rules list, at least 1. */
  readonly kinds: readonly KindName[];
  /** The Health_Signal names that conditions name; `HEALTH_SIGNAL_NAMES` by default. */
  readonly signalNames?: readonly string[];
  /** 0 by default. */
  readonly minRules?: number;
  /** 6 by default. */
  readonly maxRules?: number;
}

/**
 * Configured Health_Rules with random conditions for the kinds, in random order and with unique
 * identifiers, each valid under `configuredHealthRuleSchema`. The conditions draw from the value
 * pools of the rule cases, so they match some items of an Inventory and miss others.
 */
export function arbConfiguredHealthRules(
  options: ConfiguredHealthRulesOptions,
): fc.Arbitrary<ConfiguredHealthRule[]> {
  const { kinds, signalNames = HEALTH_SIGNAL_NAMES, minRules = 0, maxRules = 6 } = options;
  if (kinds.length === 0 || signalNames.length === 0) {
    throw new Error("configured Health_Rules need at least 1 kind and 1 Health_Signal name");
  }
  return tapeArb.map((values) => {
    const tape = new Tape(values);
    const ids = shuffledRuleIds(tape.between(minRules, maxRules), tape);
    return ids.map(
      (id): ConfiguredHealthRule => ({
        id,
        kinds: tape.sample(kinds, 1 + tape.below(Math.min(3, kinds.length))),
        conditions: Array.from({ length: 1 + tape.below(3) }, () =>
          randomCondition(signalNames, tape),
        ),
        result: tape.pick(SEVERITY_ORDER),
      }),
    );
  });
}

/**
 * Configured Health_Rules for the kinds of a registry with their declared Health_Signal names, or
 * for generated kinds and `HEALTH_SIGNAL_NAMES` where the registry declares none.
 */
export function arbConfiguredHealthRulesFor(
  registry: ExtensionRegistry,
  options: Pick<ConfiguredHealthRulesOptions, "minRules" | "maxRules"> = {},
): fc.Arbitrary<ConfiguredHealthRule[]> {
  const declared = healthKindsOf(registry);
  const kinds = declared.length > 0 ? declared : generatedKindNames(2);
  const names = healthSignalNamesOf(registry, declared);
  return arbConfiguredHealthRules({
    ...options,
    kinds,
    signalNames: names.length > 0 ? names : HEALTH_SIGNAL_NAMES,
  });
}

// ---------------------------------------------------------------------------------------------
// Receipt stamps of an Inventory
// ---------------------------------------------------------------------------------------------

/** An Inventory with its Health_Signals restamped, and the receipt label of each item. */
export interface InventoryReceiptsCase {
  readonly clock: HealthClock;
  /** The Inventory with only the `reportedAt` of each Health_Signal changed. */
  readonly inventory: Inventory;
  /** The receipt label of each entity, Component, and Link with at least one own Health_Signal. */
  readonly receipts: ReadonlyMap<ItemKey, ReceiptLabel>;
  /** The latest receipt stamp of the own Health_Signals of each item in `receipts`. */
  readonly lastSignalAt: ReadonlyMap<ItemKey, number>;
}

/**
 * The Inventory with the own Health_Signals of each item restamped inside or outside the
 * Staleness_Threshold of a generated clock. The labels describe each item's own Health_Signals; the
 * input Health_Signals of an item whose kind declares related inputs also hold the related items'
 * Health_Signals (Req 4.17 to 4.20).
 */
export function arbInventoryReceipts(inventory: Inventory): fc.Arbitrary<InventoryReceiptsCase> {
  return fc
    .record({
      clock: arbHealthClock,
      tape: fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 128 }),
    })
    .map(({ clock, tape: values }) => {
      const tape = new Tape(values);
      const receipts = new Map<ItemKey, ReceiptLabel>();
      const lastSignalAt = new Map<ItemKey, number>();
      const restamp = (key: ItemKey, signals: readonly HealthSignal[]): HealthSignal[] => {
        if (signals.length === 0) {
          return [];
        }
        const receipt: ReceiptLabel =
          signals.length >= 2 ? tape.pick(RECEIPT_LABELS) : tape.pick(["fresh", "stale"] as const);
        const flags = freshFlags(receipt, signals.length, tape);
        const restamped = signals.map((signal, index) => ({
          ...signal,
          reportedAt: receiptStamp(clock, flags[index] ?? false, tape),
        }));
        receipts.set(key, receipt);
        lastSignalAt.set(key, Math.max(...restamped.map(({ reportedAt }) => reportedAt)));
        return restamped;
      };
      const entities = inventory.entities.map(
        (entity): Entity => ({
          ...entity,
          healthSignals: restamp(entity.key, entity.healthSignals),
        }),
      );
      const components = inventory.components.map(
        (component): Component => ({
          ...component,
          healthSignals: restamp(component.key, component.healthSignals),
        }),
      );
      const links = inventory.links.map(
        (link): Link => ({ ...link, healthSignals: restamp(link.key, link.healthSignals) }),
      );
      return {
        clock,
        inventory: { ...inventory, entities, components, links },
        receipts,
        lastSignalAt,
      };
    });
}
