// Which Quantity_Gauges and traffic marks are laid out with the Capability_Set of the open
// Data_Hall's Cloud_Connection (hall-polish Requirement 26, criteria 17 and 18; tasks.md, task
// 32.6). Pure: no `three`, no DOM, and kind-free: it names no kind and no field. A gauge or traffic
// mark reads declared fields; where the public Extension_Declaration declares a field under a
// Capability_Set feature (`FieldDeclPublic.feature`, such as the Activity_Values), the field is
// reported only with that feature, so what reads it is laid out only while the Capability_Set
// includes the feature. A field declared under no feature is reported with its kind, and what
// reads it is always laid out.
import {
  ACTIVITY_FEATURE_IDS,
  type CapabilitySet,
  type FeatureId,
  type FieldDeclPublic,
} from "@rackwalk/contract";
import type { EquipmentAppearance, QuantityGauge, TrafficMark } from "./appearances.js";

/** The declared fields of one kind, as the public declarations give them. */
export type DeclaredFields = readonly Pick<FieldDeclPublic, "name" | "feature">[];

/** The feature under which `fields` declare `field`, or undefined for none or an undeclared field. */
export function fieldFeature(fields: DeclaredFields, field: string): FeatureId | undefined {
  return fields.find((f) => f.name === field)?.feature;
}

/**
 * Whether a Cloud_Adapter with `capabilitySet` reports `field`: the field is declared under no
 * feature, or the Capability_Set includes its feature.
 */
export function fieldReported(
  fields: DeclaredFields,
  field: string,
  capabilitySet: CapabilitySet,
): boolean {
  const feature = fieldFeature(fields, field);
  return feature === undefined || capabilitySet.includes(feature);
}

const shownMemo = new WeakMap<object, Map<string, unknown>>();

/**
 * `appearance` with only the Quantity_Gauges whose field the Capability_Set reports
 * (`fieldReported`), in their order: the same object where every gauge is kept, else one memoized
 * object per appearance and set of left-out gauges, so a rebuild keeps the identities.
 */
export function shownGauges<A extends Pick<EquipmentAppearance, "gauges">>(
  appearance: A,
  fields: DeclaredFields,
  capabilitySet: CapabilitySet,
): A {
  const gauges = appearance.gauges ?? [];
  const kept: QuantityGauge[] = [];
  const left: number[] = [];
  gauges.forEach((gauge, i) => {
    if (fieldReported(fields, gauge.field, capabilitySet)) kept.push(gauge);
    else left.push(i);
  });
  if (left.length === 0) return appearance;
  let byLeft = shownMemo.get(appearance);
  if (byLeft === undefined) {
    byLeft = new Map();
    shownMemo.set(appearance, byLeft);
  }
  const key = left.join(",");
  let shown = byLeft.get(key) as A | undefined;
  if (shown === undefined) {
    shown = { ...appearance, gauges: kept };
    byLeft.set(key, shown);
  }
  return shown;
}

/** Whether the traffic mark is laid out: the Capability_Set reports both of its fields. */
export function trafficMarkShown(
  mark: Pick<TrafficMark, "inField" | "outField">,
  fields: DeclaredFields,
  capabilitySet: CapabilitySet,
): boolean {
  return (
    fieldReported(fields, mark.inField, capabilitySet) &&
    fieldReported(fields, mark.outField, capabilitySet)
  );
}

/**
 * Whether the kind has Activity_Values in the Cloud_Connection: it declares a field under a
 * feature of measured activity that the Capability_Set includes. Its tooltip then shows the time
 * of the last activity read while the Activity_Values are stale (Requirement 26, criterion 18).
 */
export function activityReported(fields: DeclaredFields, capabilitySet: CapabilitySet): boolean {
  return fields.some(
    (f) =>
      f.feature !== undefined &&
      (ACTIVITY_FEATURE_IDS as readonly FeatureId[]).includes(f.feature) &&
      capabilitySet.includes(f.feature),
  );
}
