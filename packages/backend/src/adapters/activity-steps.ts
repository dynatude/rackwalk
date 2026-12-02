// The steps of measured activity (hall-polish Requirement 26, criterion 10). Pure, no I/O.
//
// Every Cloud_Adapter reports its Activity_Values through `stepActivity`, so a value is always a
// step and a measured value that wobbles at a step boundary sends no change:
//
// - A percentage is rounded down to a multiple of 10, from 0 to 100. Its step [r, r + 10) changes
//   only when the measured value falls to r - 2 or below, or rises to r + 12 or above.
// - A traffic value is 0 below 1,000 bits per second, else the power of ten at or below the
//   measured value, up to 100,000,000,000. Its step [r, next) changes only when the measured value
//   falls to 0.8 × r or below, or rises to 1.2 × next or above.
//
// A step has no boundary beyond its end of the range: 0 never falls, and 100 percent and
// 100,000,000,000 bits per second never rise. With no reported value yet, the measured value's
// step is reported at once.
//
// A measured value that is not a finite number is no measurement: the reported value stays as it
// was, and a value that was never reported stays absent. A negative measured value counts as 0.
import {
  ACTIVITY_PERCENT_FIELDS,
  ACTIVITY_VALUE_FIELDS,
  type ActivityValueField,
  type ActivityValues,
  type RawActivity,
} from "@rackwalk/contract";

/** The width of one percentage step, in percentage points. */
export const PERCENT_STEP = 10;
/** The highest percentage step. */
export const PERCENT_MAX = 100;
/** How far a percentage passes a step boundary before the reported step changes, in points. */
export const PERCENT_MARGIN_POINTS = 2;

/** The traffic steps in bits per second, ascending: 0, then 1,000 through 100,000,000,000. */
export const TRAFFIC_STEPS: readonly number[] = [0, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11];
/** How far traffic passes a step boundary before the reported step changes, as a fraction. */
export const TRAFFIC_MARGIN_FRACTION = 0.2;

const PERCENT_FIELDS: ReadonlySet<ActivityValueField> = new Set(ACTIVITY_PERCENT_FIELDS);

/** Whether a field holds a percentage; the other Activity_Value fields hold bits per second. */
export function isPercentField(field: ActivityValueField): boolean {
  return PERCENT_FIELDS.has(field);
}

/** The percentage step of a finite measured value, without the margin. */
export function percentStep(measured: number): number {
  const value = Math.max(0, measured);
  return Math.min(PERCENT_MAX, Math.floor(value / PERCENT_STEP) * PERCENT_STEP);
}

/** The index in `TRAFFIC_STEPS` of the step of a finite measured value, without the margin. */
function trafficStepIndex(measured: number): number {
  let index = 0;
  for (let i = 1; i < TRAFFIC_STEPS.length; i++) {
    if (measured >= (TRAFFIC_STEPS[i] as number)) index = i;
    else break;
  }
  return index;
}

/** The traffic step of a finite measured value, without the margin. */
export function trafficStep(measured: number): number {
  return TRAFFIC_STEPS[trafficStepIndex(measured)] as number;
}

/**
 * The percentage to report for a measured value, given the value reported before. The result is
 * `previous` when the measurement is not a finite number or stays within the margin of the
 * reported step, and `undefined` only when both are missing.
 */
export function stepPercent(previous: number | undefined, measured: number): number | undefined {
  if (!Number.isFinite(measured)) return previous;
  const value = Math.max(0, measured);
  const step = percentStep(value);
  if (previous === undefined || !isPercentStep(previous)) return step;
  if (step === previous) return previous;
  const lower = previous;
  const upper = previous + PERCENT_STEP;
  if (previous > 0 && value <= lower - PERCENT_MARGIN_POINTS) return step;
  if (previous < PERCENT_MAX && value >= upper + PERCENT_MARGIN_POINTS) return step;
  return previous;
}

/**
 * The traffic value to report for a measured value in bits per second, given the value reported
 * before. The result is `previous` when the measurement is not a finite number or stays within the
 * margin of the reported step, and `undefined` only when both are missing.
 */
export function stepTraffic(previous: number | undefined, measured: number): number | undefined {
  if (!Number.isFinite(measured)) return previous;
  const value = Math.max(0, measured);
  const step = trafficStep(value);
  const index = previous === undefined ? -1 : TRAFFIC_STEPS.indexOf(previous);
  if (previous === undefined || index < 0) return step;
  if (step === previous) return previous;
  const lower = previous;
  const upper = TRAFFIC_STEPS[index + 1];
  if (index > 0 && value <= lower * (1 - TRAFFIC_MARGIN_FRACTION)) return step;
  if (upper !== undefined && value >= upper * (1 + TRAFFIC_MARGIN_FRACTION)) return step;
  return previous;
}

/** The reported value of one field, given the value reported before and the measured value. */
export function stepActivityValue(
  field: ActivityValueField,
  previous: number | undefined,
  measured: number,
): number | undefined {
  return isPercentField(field) ? stepPercent(previous, measured) : stepTraffic(previous, measured);
}

/**
 * The stepped Activity_Values to report for measured values, given the values reported before.
 * A field absent from `measured` is absent from the result: the provider did not measure it.
 */
export function stepActivityValues(
  measured: ActivityValues,
  previous: ActivityValues | undefined,
): ActivityValues {
  const result: ActivityValues = {};
  for (const field of ACTIVITY_VALUE_FIELDS) {
    const value = measured[field];
    if (value === undefined) continue;
    const reported = stepActivityValue(field, previous?.[field], value);
    if (reported !== undefined) result[field] = reported;
  }
  return result;
}

/** The stepped Activity_Values of one measured item, given the values reported before for it. */
export function stepActivity(
  raw: RawActivity,
  previous: ActivityValues | undefined,
): ActivityValues {
  return stepActivityValues(raw.values, previous);
}

function isPercentStep(value: number): boolean {
  return (
    Number.isInteger(value) && value >= 0 && value <= PERCENT_MAX && value % PERCENT_STEP === 0
  );
}
