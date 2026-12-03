// The kind-free quantity steps and the gauge layout (hall-polish design choice 6). Pure: no
// `three`, no DOM. This module names no kind and no field: the client part of each Extension
// registers the gauges, their fields, and their scales (Requirement 1, criterion 3).
//
// `stepOf` turns a `QuantityScale` and a field value into a step or "no value" (Requirement 4,
// criteria 1 to 3; Requirement 26, criterion 17). `layoutGauges` lays out the Quantity_Gauges of
// one face within the gauge area that it is given, which `face-furniture.ts` reserves from the
// Component_Area (task 7.1). A gauge without a value, or an activity gauge whose Activity_Values
// are stale, is an empty outline with a question mark (Requirement 4, criterion 3; Requirement 26,
// criterion 18).
import type { FieldValue, FieldValues, PanelFace } from "@rackwalk/contract";
import type {
  EquipmentAppearance,
  GaugeArea,
  QuantityGauge,
  QuantityScale,
  TrafficMark,
} from "./appearances.js";

/**
 * The step of a quantity: `step` of `steps` filled, from 0 to `steps`, or no value, which draws
 * as an empty outline with a question mark.
 */
export type Step =
  | { readonly kind: "step"; readonly step: number; readonly steps: number }
  | { readonly kind: "no-value" };

const NO_VALUE: Step = { kind: "no-value" };

/** Guards a floor against a quotient that lands a rounding error below a whole number. */
const FLOOR_EPSILON = 1e-9;

/** The largest whole exponent e with base^e <= value, for a finite value above 0. */
function floorLog(value: number, base: 2 | 10): number {
  let e = Math.floor(base === 2 ? Math.log2(value) : Math.log10(value));
  while (base ** (e + 1) <= value) e += 1;
  while (base ** e > value) e -= 1;
  return e;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** The number of steps of a scale, at least 0. */
export function stepsOf(scale: QuantityScale): number {
  switch (scale.kind) {
    case "pips-log2":
      return Math.max(0, Math.floor(scale.maxPips));
    case "log2-range":
      return Math.max(0, Math.floor(scale.steps));
    case "percent":
      return scale.stepPoints > 0 ? Math.floor(100 / scale.stepPoints) : 0;
    case "decade":
      return Math.max(0, Math.floor(scale.marks));
  }
}

function stepOfNumber(scale: QuantityScale, value: number, steps: number): number {
  switch (scale.kind) {
    case "pips-log2":
      // One pip at 1 and one more per doubling: 1 → 1, 2 → 2, 4 → 3, ..., 2^(maxPips − 1) → maxPips.
      return value < 1 ? 0 : clamp(floorLog(value, 2) + 1, 0, steps);
    case "log2-range": {
      if (value <= scale.min || value <= 0) return 0;
      if (value >= scale.max) return steps;
      const span = Math.log2(scale.max / scale.min);
      if (!(span > 0)) return 0;
      const step = Math.floor((steps * Math.log2(value / scale.min)) / span + FLOOR_EPSILON);
      return clamp(step, 0, steps);
    }
    case "percent":
      // Rounded down to a multiple of the step (Requirement 4, criterion 2).
      return scale.stepPoints > 0 ? clamp(Math.floor(value / scale.stepPoints), 0, steps) : 0;
    case "decade": {
      // The power of ten at or below the value places it on the marks; any value at or above
      // `min` shows at least one mark, so traffic reads apart from no traffic.
      if (value < scale.min || value <= 0 || steps === 0) return 0;
      const e = floorLog(value, 10);
      const e0 = floorLog(scale.min, 10);
      const e1 = scale.max > scale.min ? floorLog(scale.max, 10) : e0;
      if (e1 <= e0) return steps;
      const step = 1 + Math.floor(((steps - 1) * (e - e0)) / (e1 - e0) + FLOOR_EPSILON);
      return clamp(step, 1, steps);
    }
  }
}

/**
 * The step of `value` on `scale`. An absent value, a value that is not a finite number, and 0
 * where `zeroIsNoValue` holds give no value (Requirement 4, criterion 3).
 */
export function stepOf(
  scale: QuantityScale,
  value: FieldValue | undefined,
  zeroIsNoValue: boolean,
): Step {
  if (typeof value !== "number" || !Number.isFinite(value)) return NO_VALUE;
  if (value === 0 && zeroIsNoValue) return NO_VALUE;
  const steps = stepsOf(scale);
  return { kind: "step", step: stepOfNumber(scale, value, steps), steps };
}

/** A face-local rectangle, in metres. */
export interface GaugeRect {
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
}

/** One Quantity_Gauge as laid out on a face. */
export interface GaugeLayout {
  readonly gauge: QuantityGauge;
  /** The gauge's outline, within the gauge area. */
  readonly outline: GaugeRect;
  readonly step: Step;
  /**
   * The filled parts: for a bar, one rectangle from `u0` whose length is the step's share of the
   * outline; for pips, the lit pips. Empty for no value.
   */
  readonly fills: readonly GaugeRect[];
  /** For pips, the outline of every pip, lit or not; empty for a bar and for no value. */
  readonly cells: readonly GaugeRect[];
  /** The gauge has no value or stale Activity_Values: an empty outline with a question mark. */
  readonly questionMark: boolean;
}

/** The gap between two gauge rows, as a share of the row pitch. */
export const GAUGE_ROW_GAP = 0.25;
/** The gap between two pips, as a share of the pip pitch. */
export const PIP_GAP = 0.2;

function fieldValue(fields: FieldValues | undefined, field: string): FieldValue | undefined {
  return fields !== undefined && Object.hasOwn(fields, field) ? fields[field] : undefined;
}

function pipCells(outline: GaugeRect, steps: number): GaugeRect[] {
  const pitch = (outline.u1 - outline.u0) / steps;
  const width = pitch * (1 - PIP_GAP);
  const cells: GaugeRect[] = [];
  for (let i = 0; i < steps; i += 1) {
    const u0 = outline.u0 + i * pitch;
    cells.push({ u0, u1: u0 + width, v0: outline.v0, v1: outline.v1 });
  }
  return cells;
}

/**
 * The gauge area in which the Quantity_Gauges of `appearance` are drawn on `face`, or undefined
 * where none is drawn there: the appearance has gauges and a gauge area that lists the face and
 * has a positive width and height. `equipment-instances.ts` draws gauges only where this gives an
 * area, and the Legend lists only those gauges.
 */
export function drawnGaugeArea(
  appearance: Pick<EquipmentAppearance, "gauges" | "gaugeArea">,
  face: PanelFace,
): GaugeArea | undefined {
  const area = appearance.gaugeArea;
  if ((appearance.gauges?.length ?? 0) === 0 || area === undefined) return undefined;
  if (!area.faces.includes(face)) return undefined;
  const { u0, u1, v0, v1 } = area.rect;
  return u1 > u0 && v1 > v0 ? area : undefined;
}

/** Whether the Quantity_Gauges of `appearance` are drawn on some face (`drawnGaugeArea`). */
export function gaugesDrawn(
  appearance: Pick<EquipmentAppearance, "gauges" | "gaugeArea">,
): boolean {
  const faces = appearance.gaugeArea?.faces ?? [];
  return faces.some((face) => drawnGaugeArea(appearance, face) !== undefined);
}

/**
 * How `layoutGauges` arranges the gauges in their area: one row each from the top down (the
 * default, as in a traffic mark), or side by side from the left with `gap` metres between
 * neighbours, each as tall as the area, as on the lower line of the Name_Zone of a Face_Design
 * (hall-polish Requirement 29, criterion 5; `FaceDesignLayout.quantityGauges`).
 */
export type GaugeArrangement =
  | { readonly kind: "rows" }
  | { readonly kind: "side-by-side"; readonly gap: number };

const ROWS: GaugeArrangement = { kind: "rows" };

/**
 * Lays out the Quantity_Gauges of `appearance` within the gauge area `face`, by `arrangement`: one
 * row each in drawing order from the top (`v1`) down, each row spanning the area's width, or side
 * by side in drawing order from the left (`u0`), each spanning the area's height. A gauge whose
 * value in `fields` is absent, not a number, or 0 where the gauge counts 0 as no value, and an
 * activity gauge while `activityStale` holds, is an empty outline with a question mark.
 */
export function layoutGauges(
  appearance: Pick<EquipmentAppearance, "gauges">,
  fields: FieldValues | undefined,
  face: GaugeRect,
  activityStale: boolean,
  arrangement: GaugeArrangement = ROWS,
): GaugeLayout[] {
  const gauges = appearance.gauges ?? [];
  const width = face.u1 - face.u0;
  const height = face.v1 - face.v0;
  if (gauges.length === 0 || !(width > 0) || !(height > 0)) return [];
  const n = gauges.length;
  // Rows: n rows of height `row` and n − 1 gaps of `row * GAUGE_ROW_GAP` fill the height.
  // Side by side: n columns and n − 1 gaps of `gap` fill the width.
  const row = height / (n + (n - 1) * GAUGE_ROW_GAP);
  const gap = arrangement.kind === "side-by-side" ? Math.max(0, arrangement.gap) : 0;
  const column = (width - (n - 1) * gap) / n;
  if (arrangement.kind === "side-by-side" && !(column > 0)) return [];
  return gauges.map((gauge, i) => {
    let outline: GaugeRect;
    if (arrangement.kind === "side-by-side") {
      const u0 = face.u0 + i * (column + gap);
      outline = { u0, u1: u0 + column, v0: face.v0, v1: face.v1 };
    } else {
      const v1 = face.v1 - i * row * (1 + GAUGE_ROW_GAP);
      outline = { u0: face.u0, u1: face.u1, v0: v1 - row, v1 };
    }
    const outlineWidth = outline.u1 - outline.u0;
    const stale = activityStale && gauge.activity === true;
    const step = stale
      ? NO_VALUE
      : stepOf(gauge.scale, fieldValue(fields, gauge.field), gauge.zeroIsNoValue === true);
    if (step.kind === "no-value" || step.steps === 0) {
      return { gauge, outline, step, fills: [], cells: [], questionMark: step.kind === "no-value" };
    }
    if (gauge.form === "pips") {
      const cells = pipCells(outline, step.steps);
      return { gauge, outline, step, fills: cells.slice(0, step.step), cells, questionMark: false };
    }
    const fills =
      step.step === 0
        ? []
        : [{ ...outline, u1: outline.u0 + (outlineWidth * step.step) / step.steps }];
    return { gauge, outline, step, fills, cells: [], questionMark: false };
  });
}

const trafficGaugeMemo = new WeakMap<TrafficMark, readonly QuantityGauge[]>();

/**
 * The two rows of a traffic mark as Quantity_Gauges, inbound above outbound: pips on the mark's
 * scale, Activity_Values (Requirement 26, criteria 17 and 18). One list object per mark.
 */
export function trafficMarkGauges(mark: TrafficMark): readonly QuantityGauge[] {
  let gauges = trafficGaugeMemo.get(mark);
  if (gauges === undefined) {
    const row = (field: string, label: string): QuantityGauge => ({
      field,
      label,
      form: "pips",
      scale: mark.scale,
      activity: true,
    });
    gauges = [row(mark.inField, "In"), row(mark.outField, "Out")];
    trafficGaugeMemo.set(mark, gauges);
  }
  return gauges;
}

/**
 * Lays out a traffic mark within `rect` as `layoutGauges` lays out gauges: the inbound row above
 * the outbound row, each with one pip per step of the mark's scale. A row without a value, and both
 * rows while `activityStale` holds, are empty outlines.
 */
export function layoutTrafficMark(
  mark: TrafficMark,
  fields: FieldValues | undefined,
  rect: GaugeRect,
  activityStale: boolean,
): GaugeLayout[] {
  return layoutGauges({ gauges: trafficMarkGauges(mark) }, fields, rect, activityStale);
}
