// The display text of the values that the Interactive_Mode panel and the tooltip show (hall-view
// tasks.md, task 14.3). Pure: no DOM, no `three`, and no locale, so the same value always gives the
// same text.
import type { FieldValue } from "@rackwalk/contract";
import type { SlotLocation } from "../selection/association-panel.js";

/** The text of a value that the item does not give. */
export const NOT_REPORTED_TEXT = "Not reported";

/** The text of a declared field's value: lists joined by commas, booleans as Yes or No. */
export function fieldValueText(value: FieldValue | undefined): string {
  if (value === undefined) return NOT_REPORTED_TEXT;
  if (Array.isArray(value)) return value.length === 0 ? "None" : value.map(String).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const;

/** A byte count in binary units, with at most one decimal: 17179869184 is "16 GiB". */
export function bytesText(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return NOT_REPORTED_TEXT;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

/** An epoch-millisecond time in UTC: "2026-11-25 14:03:07 UTC". */
export function timeText(epochMs: number | undefined): string {
  if (epochMs === undefined || !Number.isFinite(epochMs)) return NOT_REPORTED_TEXT;
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return NOT_REPORTED_TEXT;
  return `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

/** An elapsed time in whole seconds: "45 s", "2 min 5 s", "1 h 3 min" (vm-operations Req 5.2). */
export function elapsedText(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return `${minutes} min ${seconds} s`;
  return `${seconds} s`;
}

/** A utilization percentage from 0 to 100. */
export function percentText(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? NOT_REPORTED_TEXT : `${value}%`;
}

/** The Row, Rack, and Rack_Slots of an Equipment item, by their positions. */
export function locationText(location: SlotLocation | undefined): string {
  if (location === undefined) return "Not placed";
  const last = location.firstSlot + location.slotSpan - 1;
  const slots =
    location.slotSpan <= 1
      ? `Rack_Slot ${location.firstSlot}`
      : `Rack_Slots ${location.firstSlot} to ${last}`;
  return `Row ${location.rowPosition}, Rack ${location.rackPosition}, ${slots}`;
}
