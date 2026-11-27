// Health_States and their recorded reasons (design.md, Data Models, "Health").
import type { FieldValue } from "./inventory.js";
import type { HealthRuleId, ItemKey, RackId, RowId } from "./keys.js";

export type HealthState = "Healthy" | "Degraded" | "Critical" | "Unknown";

/** The Severity_Order: Health_States from most severe to least severe. */
export const SEVERITY_ORDER = [
  "Critical",
  "Degraded",
  "Unknown",
  "Healthy",
] as const satisfies readonly HealthState[];

/** One input Health_Signal value with the key of the item for which it was reported. */
export interface HealthSignalInput {
  itemKey: ItemKey;
  signal: string;
  value: FieldValue;
}

/** The reason recorded for each Degraded, Critical, or Unknown Health_State (Req 4.11). */
export interface HealthReason {
  /** The Health_Rule that matched, for a state that a rule assigned. */
  rule?: HealthRuleId;
  /** The input Health_Signal values that the state came from. */
  inputs: HealthSignalInput[];
  /**
   * For an aggregated state: the entity, Component, Equipment item (by its entity's key), Rack, or
   * Row that determined it.
   */
  determinedBy?: ItemKey | RackId | RowId;
}
