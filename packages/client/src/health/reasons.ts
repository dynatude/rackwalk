// The recorded reason that the Rackwalk_Client shows with a Degraded, Critical, or Unknown
// Health_State (hall-view tasks.md, task 8.3; Requirement 4, criterion 19; Requirement 2,
// criterion 9; Requirement 3, criterion 21; Requirement 4, criterion 5).
//
// The Health_Aggregator records, for an Equipment item's Health_State, the entity or the Component
// that determined it in `determinedBy`, and repeats only that item's input Health_Signal values
// (hall-model Requirement 4, criterion 11). The reason shown names that entity or Component and
// gives that item's own recorded reason, read from its own Health_State: the Health_Rule that
// matched and the input Health_Signal values, each with the item for which it was reported. An
// entity's, Component's, or Link's own Health_State is determined by the item itself.
//
// Where the determining item's own Health_State is not held, or is Healthy (a transient gap
// between updates), the reason falls back to the aggregated reason, which repeats that item's input
// values without the Health_Rule. An item without a Health_State entry shows Unknown
// (`MISSING_HEALTH`), and its reason says that no Health_State has been received.
//
// The plain reason of a notification (hall-polish task 32.4; Requirement 11, criterion 10;
// decisions item 14) is the summary that the public declarations publish for the Health_Rule
// (`healthRuleSummaries`), or else each input Health_Signal value written as "<signal> is <value>".
//
// The module is pure and imports neither `three` nor the DOM (design choice 3).
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  FieldValue,
  HealthEntry,
  HealthReason,
  HealthRuleId,
  HealthState,
  ItemKey,
  LinkKey,
} from "@rackwalk/contract";
import type { DisplayedState } from "../state/displayed-state.js";
import { equipmentHealth, itemHealth, MISSING_HEALTH } from "./displayed-health.js";

/** A Health_State that carries a recorded reason. */
export type ReasonedHealthState = Exclude<HealthState, "Healthy">;

/** One input Health_Signal value of a recorded reason, with the item for which it was reported. */
export interface ReasonSignal {
  itemKey: ItemKey;
  /** The name of that item, or its key where the displayed state does not hold it. */
  itemName: string;
  signal: string;
  value: FieldValue;
}

/** The recorded reason of one Degraded, Critical, or Unknown Health_State, as the client shows it. */
export interface RecordedReason {
  /** The Health_State that the reason explains. */
  state: ReasonedHealthState;
  /** The entity, Component, or Link that the Health_Aggregator recorded as determining the state. */
  determinedBy: ItemKey;
  /** The name of that item (Requirement 4, criterion 19). */
  determinedByName: string;
  /** The Health_Rule of that item's own recorded reason, where a Health_Rule assigned its state. */
  rule?: HealthRuleId;
  /** The input Health_Signal values of that item's own recorded reason. */
  signals: ReasonSignal[];
  /** Whether no Health_State of the item has reached the client (`MISSING_HEALTH`). */
  noHealthState: boolean;
  /** The reason as one line of text: the item's name, then its own reason. */
  text: string;
}

/** The names that a reason shows, by item key. */
export type NameOf = (key: ItemKey) => string;

/**
 * The name of an entity or a Component, or, for a Link, which has no name, the names of the two
 * Components that it connects, each with the name of its entity (Requirement 3, criterion 21).
 * The key itself where the displayed state holds no such item.
 */
export function itemName(state: DisplayedState, key: ItemKey): string {
  const entity = state.entities.get(key as EntityKey);
  if (entity !== undefined) return entity.name;
  const component = state.components.get(key as ComponentKey);
  if (component !== undefined) return component.name;
  const link = state.links.get(key as LinkKey);
  if (link !== undefined) {
    return `${componentWithEntity(state, link.endpoints[0])} to ${componentWithEntity(state, link.endpoints[1])}`;
  }
  return key;
}

function componentWithEntity(state: DisplayedState, key: ComponentKey): string {
  const component = state.components.get(key);
  if (component === undefined) return key;
  const entity = state.entities.get(component.entityKey);
  return `${component.name} (${entity?.name ?? component.entityKey})`;
}

/**
 * The recorded reason of the Equipment item's Health_State, naming the entity or Component that
 * determined it with that item's own reason, or undefined for a Healthy Equipment item.
 */
export function equipmentReason(
  state: DisplayedState,
  entityKey: EntityKey,
): RecordedReason | undefined {
  const entry = equipmentHealth(state, entityKey);
  if (entry.state === "Healthy") return undefined;
  const nameOf: NameOf = (key) => itemName(state, key);
  if (entry === MISSING_HEALTH) {
    return describeReason(entry.state, entityKey, entry.reason, nameOf, true);
  }
  const determinedBy = determinerOf(entry.reason, entityKey);
  return describeReason(entry.state, determinedBy, ownReason(state, determinedBy, entry), nameOf);
}

/**
 * The recorded reason of the own Health_State of an entity, Component, or Link, which the item
 * itself determines, or undefined for a Healthy item.
 */
export function itemReason(state: DisplayedState, key: ItemKey): RecordedReason | undefined {
  const entry = itemHealth(state, key);
  if (entry.state === "Healthy") return undefined;
  return describeReason(
    entry.state,
    key,
    entry.reason,
    (other) => itemName(state, other),
    entry === MISSING_HEALTH,
  );
}

/** The item that `determinedBy` names, or the Equipment item's own entity where it names none. */
function determinerOf(reason: HealthReason, entityKey: EntityKey): ItemKey {
  // For an Equipment item the Health_Aggregator records an entity or a Component key here.
  return (reason.determinedBy as ItemKey | undefined) ?? entityKey;
}

/** The determining item's own recorded reason, or the aggregated one where that is not held. */
function ownReason(state: DisplayedState, key: ItemKey, aggregated: HealthEntry): HealthReason {
  const own = Object.hasOwn(state.health.items, key) ? state.health.items[key] : undefined;
  if (own !== undefined && own.state !== "Healthy") return own.reason;
  return aggregated.reason ?? { inputs: [] };
}

/**
 * The recorded reason of a Health_State determined by the given item, with that item's own
 * recorded reason. Pure; the names come from `nameOf`, so a caller without a displayed state of
 * the Data_Hall can supply its own.
 */
export function describeReason(
  state: ReasonedHealthState,
  determinedBy: ItemKey,
  reason: HealthReason,
  nameOf: NameOf,
  noHealthState = false,
): RecordedReason {
  const determinedByName = nameOf(determinedBy);
  const signals: ReasonSignal[] = reason.inputs.map((input) => ({
    itemKey: input.itemKey,
    itemName: nameOf(input.itemKey),
    signal: input.signal,
    value: input.value,
  }));
  const result: RecordedReason = {
    state,
    determinedBy,
    determinedByName,
    signals,
    noHealthState,
    text: reasonText(determinedBy, determinedByName, reason.rule, signals, noHealthState),
  };
  if (reason.rule !== undefined) result.rule = reason.rule;
  return result;
}

/**
 * The text of a reason: the determining item's name, then the Health_Rule that matched or why none
 * did, then the input Health_Signal values, each followed by the name of the item for which it was
 * reported where that is another item.
 *
 * - `web-01: Health_Rule vm-status-fault; status = fault`
 * - `eth0: Health_Rule port-down; linkState = Down, operState = Down (switch-1 port 7)`
 * - `web-02: no Health_Signals received`
 * - `web-03: no current Health_Signal matched a Health_Rule; status = rebooting`
 * - `web-04: no Health_State received`
 */
function reasonText(
  determinedBy: ItemKey,
  name: string,
  rule: HealthRuleId | undefined,
  signals: readonly ReasonSignal[],
  noHealthState: boolean,
): string {
  if (noHealthState) return `${name}: no Health_State received`;
  const values = signals.map((signal) =>
    signal.itemKey === determinedBy
      ? `${signal.signal} = ${formatValue(signal.value)}`
      : `${signal.signal} = ${formatValue(signal.value)} (${signal.itemName})`,
  );
  if (rule !== undefined) {
    return values.length === 0
      ? `${name}: Health_Rule ${rule}`
      : `${name}: Health_Rule ${rule}; ${values.join(", ")}`;
  }
  // No Health_Rule assigned the state: the Health_Signals are missing, too old, or match no rule
  // (hall-model Requirement 4, criteria 9 and 10). The wire does not tell the last two apart.
  return values.length === 0
    ? `${name}: no Health_Signals received`
    : `${name}: no current Health_Signal matched a Health_Rule; ${values.join(", ")}`;
}

function formatValue(value: FieldValue): string {
  return Array.isArray(value) ? `[${value.map(String).join(", ")}]` : String(value);
}

// ---- The plain reason (hall-polish tasks.md, task 32.4; Requirement 11, criterion 10) ----------

/** The plain reason of a recorded reason without a Health_Rule summary and without inputs. */
export const NO_SIGNAL_VALUES_REASON = "No Health_Signal values recorded";

/**
 * The summary that the public declarations publish for the Health_Rule (`healthRuleSummaries`,
 * hall-polish Requirement 11, criterion 15), from the first declaration that holds one; undefined
 * where none does.
 */
export function healthRuleSummary(
  declarations: readonly ExtensionDeclarationPublic[],
  rule: HealthRuleId,
): string | undefined {
  for (const declaration of declarations) {
    const summaries = declaration.healthRuleSummaries;
    if (summaries !== undefined && Object.hasOwn(summaries, rule)) return summaries[rule];
  }
  return undefined;
}

/**
 * The Health_Rule of a recorded reason: its own `rule`, or, for the aggregated reason of an
 * Equipment item, which carries none, the Health_Rule of the own recorded reason of the item that
 * `determinedBy` names, where the displayed state holds that item with a Degraded, Critical, or
 * Unknown Health_State. Undefined where neither names one.
 */
export function recordedRule(
  state: DisplayedState | null,
  reason: HealthReason,
): HealthRuleId | undefined {
  if (reason.rule !== undefined) return reason.rule;
  const key = reason.determinedBy as ItemKey | undefined;
  if (state === null || key === undefined || !Object.hasOwn(state.health.items, key)) {
    return undefined;
  }
  const own = state.health.items[key];
  return own === undefined || own.state === "Healthy" ? undefined : own.reason.rule;
}

/**
 * The plain reason of a recorded reason (Req 11.10, decisions item 14): the summary that the
 * Health_Rule declares, or, for a Health_Rule without a summary or a reason without a Health_Rule,
 * each input Health_Signal value written as "<signal> is <value>", joined with ", ". A reason
 * without a summary and without inputs gives `NO_SIGNAL_VALUES_REASON`. `rule` defaults to the
 * reason's own; a caller passes `recordedRule` for an Equipment item's aggregated reason.
 */
export function plainReason(
  reason: HealthReason,
  declarations: readonly ExtensionDeclarationPublic[],
  rule: HealthRuleId | undefined = reason.rule,
): string {
  const summary = rule === undefined ? undefined : healthRuleSummary(declarations, rule);
  if (summary !== undefined) return summary;
  if (reason.inputs.length === 0) return NO_SIGNAL_VALUES_REASON;
  return reason.inputs.map((input) => `${input.signal} is ${formatValue(input.value)}`).join(", ");
}
