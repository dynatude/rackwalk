// Health_Rule evaluation (design.md, "Health_Aggregator (pure)", design choices 9 and 14; Req 4.2,
// 4.3, 4.9 to 4.13, 4.23, 9.27). Pure: no I/O and no clock reads, `now` is passed in.
//
// `evaluateHealthRules` rates one Host, VM, Extension entity, Component, or Link from its input
// Health_Signals:
// - Unknown, with the cause `no-recent-signals`, when none of its input Health_Signals, its own and
//   those of the related Hall_Items that its kind names, was received within the
//   Staleness_Threshold, three times the Refresh_Interval (Req 4.9; decisions.md item 46). An item
//   with no input Health_Signal at all is such an item.
// - Otherwise the Health_State of the first Health_Rule that matches, among the configured
//   Health_Rules that list the item's kind, in Backend_Configuration order, and then the default
//   Health_Rules of the kind, in the order of the registry (Req 4.12, 4.13, 4.23; design choice 9).
// - Unknown, with the cause `no-matching-rule` and the unmatched values, when no rule matches
//   (Req 4.10).
//
// Once one input Health_Signal is recent, every input Health_Signal goes to the rules: the newest
// report of an item replaces its Health_Signals, so an older value is the item's current report.
//
// A configured Health_Rule's conditions compare the item's own input Health_Signals by name; the
// condition of a default Health_Rule receives the own Health_Signals, the item's `fields`, the own
// Health_Signals of each related Hall_Item, and the bound settings (design choice 14; Req 9.27).
// Every reason lists all input values, own first and then those of each related Hall_Item, each
// with the key of the item for which it was reported (Req 4.11).
//
// The evaluation reads its inputs through `HealthRuleItem`, which the normalized `Entity`,
// `Component`, and `Link` records satisfy, so it does not depend on how the inputs are assembled.
import type {
  ConfiguredHealthCondition,
  ConfiguredHealthRule,
  ConnectionId,
  FieldScalar,
  FieldValue,
  FieldValues,
  HealthReason,
  HealthRuleId,
  HealthSignal,
  HealthSignalInput,
  HealthState,
  ItemKey,
  KindName,
  RelatedHealthSignals,
  UnmatchedHealthSignals,
} from "@rackwalk/contract";
import type { BoundHealthRule, HealthRuleItemInput } from "../extensions/registry.js";

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

/** The number of Refresh_Intervals in the Staleness_Threshold. */
export const STALENESS_FACTOR = 3;

/** The Staleness_Threshold in milliseconds: three times the Refresh_Interval. */
export function stalenessThreshold(refreshIntervalMs: number): number {
  return STALENESS_FACTOR * refreshIntervalMs;
}

/** A Hall_Item with its own Health_Signals, each with its receipt stamp. */
export interface HealthSignalSource {
  readonly key: ItemKey;
  readonly kind: KindName;
  readonly healthSignals: readonly HealthSignal[];
}

/**
 * The item that the Health_Rules rate: its own input Health_Signals, its `fields`, and the own
 * Health_Signals of the related Hall_Items that its kind's health inputs name (Req 4.17 to 4.20),
 * an Equipment item given by its entity. A normalized `Entity`, `Component`, or `Link` is one
 * without related Hall_Items.
 */
export interface HealthRuleItem extends HealthSignalSource {
  readonly fields: Readonly<FieldValues>;
  readonly related?: readonly HealthSignalSource[];
}

/** The time of the evaluation and the Refresh_Interval of the item's Cloud_Connection. */
export interface HealthRuleClock {
  /** Epoch ms. */
  readonly now: number;
  readonly refreshIntervalMs: number;
}

/** Where the default Health_Rules of each kind come from; the `ExtensionRegistry` is one. */
export interface DefaultHealthRuleSource {
  healthRulesFor(kind: KindName): readonly BoundHealthRule[];
}

// ---------------------------------------------------------------------------------------------
// Rules in evaluation order
// ---------------------------------------------------------------------------------------------

/** One Health_Rule, configured or default, ready to evaluate. */
export interface EvaluableHealthRule {
  readonly id: HealthRuleId;
  readonly source: "configured" | "default";
  readonly result: HealthState;
  matches(input: HealthRuleItemInput): boolean;
}

/** The Health_Rules of each kind in evaluation order (Req 4.12). */
export interface HealthRuleIndex {
  rulesFor(kind: KindName): readonly EvaluableHealthRule[];
}

/** The value of a named Health_Signal, read only from the record's own keys. */
function signalValue(
  own: Readonly<Record<string, FieldValue>>,
  signal: string,
): FieldValue | undefined {
  return Object.hasOwn(own, signal) ? own[signal] : undefined;
}

function isScalar(value: FieldValue | undefined): value is FieldScalar {
  return value !== undefined && !Array.isArray(value);
}

/**
 * Whether one condition of a configured Health_Rule holds for the item's own input Health_Signals.
 * A condition on a Health_Signal that the item lacks, or whose value is a list, does not hold; a
 * numeric comparison holds only for a number.
 */
export function configuredConditionHolds(
  condition: ConfiguredHealthCondition,
  own: Readonly<Record<string, FieldValue>>,
): boolean {
  const value = signalValue(own, condition.signal);
  if (!isScalar(value)) {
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

function configuredRule(rule: ConfiguredHealthRule): EvaluableHealthRule {
  const { conditions } = rule;
  return Object.freeze({
    id: rule.id,
    source: "configured",
    result: rule.result,
    matches: ({ own }: HealthRuleItemInput) =>
      conditions.every((condition) => configuredConditionHolds(condition, own)),
  });
}

function defaultRule(rule: BoundHealthRule): EvaluableHealthRule {
  return Object.freeze({
    id: rule.id,
    source: "default",
    result: rule.result,
    matches: (input: HealthRuleItemInput) => rule.matches(input),
  });
}

/**
 * The Health_Rules of each kind in evaluation order: the configured Health_Rules that list the
 * kind, in Backend_Configuration order, then the default Health_Rules of the kind (Req 4.12, 4.13;
 * design choice 9). The list of each kind is built once and kept.
 *
 * @param configured The configured Health_Rules in Backend_Configuration order.
 * @param defaults The bound default Health_Rules of each kind, such as the `ExtensionRegistry`.
 */
export function buildHealthRuleIndex(
  configured: readonly ConfiguredHealthRule[],
  defaults: DefaultHealthRuleSource,
): HealthRuleIndex {
  const prepared = configured.map((rule) => ({
    kinds: new Set<KindName>(rule.kinds),
    rule: configuredRule(rule),
  }));
  const byKind = new Map<KindName, readonly EvaluableHealthRule[]>();
  return {
    rulesFor(kind: KindName): readonly EvaluableHealthRule[] {
      let rules = byKind.get(kind);
      if (rules === undefined) {
        rules = Object.freeze([
          ...prepared.filter(({ kinds }) => kinds.has(kind)).map(({ rule }) => rule),
          ...defaults.healthRulesFor(kind).map(defaultRule),
        ]);
        byKind.set(kind, rules);
      }
      return rules;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------------------------

/** The rated Health_State of one item, how it came about, and its reason (Req 4.11). */
export type HealthEvaluation =
  | {
      /** The first matching Health_Rule assigned the state. */
      readonly cause: "rule";
      readonly state: HealthState;
      readonly rule: HealthRuleId;
      readonly reason: HealthReason;
    }
  | {
      /** No input Health_Signal was received within the Staleness_Threshold (Req 4.9). */
      readonly cause: "no-recent-signals";
      readonly state: "Unknown";
      readonly reason: HealthReason;
    }
  | {
      /** The input Health_Signals match no Health_Rule (Req 4.10). */
      readonly cause: "no-matching-rule";
      readonly state: "Unknown";
      readonly reason: HealthReason;
      /** The unmatched input values, for Administrators. */
      readonly unmatched: readonly HealthSignalInput[];
    };

/** The Health_Signals by name in a record without a prototype; a later repeat of a name wins. */
function signalRecord(signals: readonly HealthSignal[]): Readonly<Record<string, FieldValue>> {
  const record: Record<string, FieldValue> = Object.create(null);
  for (const { name, value } of signals) {
    record[name] = value;
  }
  return Object.freeze(record);
}

function signalInputs(source: HealthSignalSource): HealthSignalInput[] {
  return source.healthSignals.map(({ name, value }) => ({
    itemKey: source.key,
    signal: name,
    value,
  }));
}

function hasRecentSignal(
  sources: readonly HealthSignalSource[],
  { now, refreshIntervalMs }: HealthRuleClock,
): boolean {
  const oldest = now - stalenessThreshold(refreshIntervalMs);
  return sources.some(({ healthSignals }) =>
    healthSignals.some(({ reportedAt }) => reportedAt >= oldest),
  );
}

/**
 * The Health_State of one Host, VM, Extension entity, Component, or Link (Req 4.2, 4.9, 4.10,
 * 4.12), with its reason (Req 4.11).
 *
 * @param item The item with its input Health_Signals.
 * @param rules The Health_Rules of each kind in evaluation order (`buildHealthRuleIndex`).
 * @param clock The time of the evaluation and the Refresh_Interval in effect for the item.
 */
export function evaluateHealthRules(
  item: HealthRuleItem,
  rules: HealthRuleIndex,
  clock: HealthRuleClock,
): HealthEvaluation {
  const related = item.related ?? [];
  const inputs = [item, ...related].flatMap(signalInputs);
  if (!hasRecentSignal([item, ...related], clock)) {
    return { cause: "no-recent-signals", state: "Unknown", reason: { inputs } };
  }
  const input: HealthRuleItemInput = {
    own: signalRecord(item.healthSignals),
    fields: item.fields,
    related: Object.freeze(
      related.map(
        ({ key, kind, healthSignals }): RelatedHealthSignals =>
          Object.freeze({ key, kind, signals: signalRecord(healthSignals) }),
      ),
    ),
  };
  for (const rule of rules.rulesFor(item.kind)) {
    if (rule.matches(input)) {
      return {
        cause: "rule",
        state: rule.result,
        rule: rule.id,
        reason: { rule: rule.id, inputs },
      };
    }
  }
  return {
    cause: "no-matching-rule",
    state: "Unknown",
    reason: { inputs },
    unmatched: inputs,
  };
}

/**
 * The record for Administrators of an item whose input Health_Signals match no Health_Rule
 * (Req 4.10), or undefined for any other evaluation.
 */
export function unmatchedHealthSignalsProblem(
  connectionId: ConnectionId,
  item: Pick<HealthRuleItem, "key" | "kind">,
  evaluation: HealthEvaluation,
): UnmatchedHealthSignals | undefined {
  if (evaluation.cause !== "no-matching-rule") {
    return undefined;
  }
  // A recent input Health_Signal exists, so the list is never empty.
  const values = evaluation.unmatched;
  const listed = values
    .map(({ itemKey, signal, value }) => `${signal}=${JSON.stringify(value)} (${itemKey})`)
    .join(", ");
  return {
    kind: "unmatched-health-signals",
    connectionId,
    itemKey: item.key,
    itemKind: item.kind,
    values: [...values],
    problem: `The input Health_Signals of the ${item.kind} ${item.key} match no Health_Rule, so its Health_State is Unknown: ${listed}`,
  };
}
