// The texts of the Health_Summary, the Association_Panel, and the Notification_Center (hall-view
// tasks.md, task 14.5; Requirement 3, criteria 7, 12, 13, and 16; Requirement 5, criteria 7, 8,
// 24, and 28). Pure: no DOM, so node tests cover them; the overlays render them.
//
// Kind names are shown as `spokenKind` gives them, with underscores as spaces, the same text that
// the live region speaks.
//
// The notification body (hall-polish tasks.md, task 32.4; Requirement 11, criteria 8 to 10;
// decisions item 14): each per-item Critical notification shows the Health_State badge, the kind
// and name of the entity on one line, the name cut with an ellipsis where that line would exceed
// its width budget (`cutToOneLine`, `NAME_LINE_BUDGET`), the Short_Row_Name with the Zone_Label of
// its Row beside it (hall-polish Requirement 41, criterion 6), the Short_Rack_Name, and the Rack_Slot, the plain reason of `health/reasons.ts`, and the time since the notification
// arrived. Its details hold the Health_Rule identifier and the input Health_Signal values. The
// Notification_Center and the toasts render the same body. The Row and the Rack_Slot come from the
// displayed state of the open Data_Hall: the `critical-equipment` part carries the Rack only.
import type {
  ExtensionDeclarationPublic,
  FieldValue,
  HealthRuleId,
  HealthState,
  ItemKey,
  KindName,
} from "@rackwalk/contract";
import { spokenKind } from "../a11y/announcements.js";
import {
  type CriticalEquipmentNotification,
  dataHallLabel,
  type Notification,
} from "../health/notifications.js";
import { type NameOf, plainReason, type ReasonSignal } from "../health/reasons.js";
import { shortRackName, shortRowName } from "../render-model/short-names.js";
import { rowNameWithZone } from "../render-model/zone-label.js";
import type { SlotLocation } from "../selection/association-panel.js";

/** The label of a kind name. */
export function kindLabel(kind: KindName): string {
  return spokenKind(kind);
}

/** The accessible name of one Health_Summary count, such as "Host Server: 3 Critical". */
export function summaryCountLabel(kind: KindName, state: HealthState, count: number): string {
  return `${kindLabel(kind)}: ${count} ${state}`;
}

/** The Row, Rack, and Rack_Slots of an Equipment item, such as "Row r1, Rack r1-03, slots 4–5". */
export function locationText(location: SlotLocation): string {
  const last = location.firstSlot + location.slotSpan - 1;
  const slots =
    location.slotSpan <= 1 ? `slot ${location.firstSlot}` : `slots ${location.firstSlot}–${last}`;
  return `Row ${location.row}, Rack ${location.rack}, ${slots}`;
}

/** The text of a field value; "Not reported" where the item gives none. */
export function fieldValueText(value: FieldValue | undefined): string {
  if (value === undefined) return "Not reported";
  return Array.isArray(value) ? value.map(String).join(", ") : String(value);
}

// ---- One-line cuts ------------------------------------------------------------------------------

/** The width of a text in the units of a width budget. */
export type MeasureText = (text: string) => number;

/** The default measure: the number of characters (code points) of the text. */
export const CHARACTER_MEASURE: MeasureText = (text) => [...text].length;

/** The ellipsis that ends a cut text. */
export const ELLIPSIS = "…";

/**
 * The text, or, where its width under `measure` exceeds `budget`, its longest prefix (by code
 * points, with trailing white space dropped) that fits the budget together with `ELLIPSIS`, which
 * ends it. `measure` must not shrink as a text grows. Where not even the ellipsis fits, the
 * ellipsis alone.
 */
export function cutToOneLine(
  text: string,
  budget: number,
  measure: MeasureText = CHARACTER_MEASURE,
): string {
  if (measure(text) <= budget) return text;
  const points = [...text];
  const cut = (n: number) => `${points.slice(0, n).join("").trimEnd()}${ELLIPSIS}`;
  // The largest n below the length whose cut fits; 0 gives the ellipsis alone.
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(cut(mid)) <= budget) low = mid;
    else high = mid - 1;
  }
  return cut(low);
}

// ---- Notifications ------------------------------------------------------------------------------

/**
 * The width of the line that holds the kind and the name of the entity in a notification entry or
 * toast, after the Health_State badge, in characters of `CHARACTER_MEASURE` (Req 11.8).
 */
export const NAME_LINE_BUDGET = 36;

/** The time since a notification arrived, such as "just now", "5 min ago", "2 h ago", "3 days ago". */
export function timeSinceText(elapsedMs: number): string {
  const minutes = Math.floor(Math.max(0, elapsedMs) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** What a per-item notification's body and details are written from, besides the notification. */
export interface NotificationTextInput {
  /** The public declarations of the enabled Extensions, whose `healthRuleSummaries` are read. */
  declarations: readonly ExtensionDeclarationPublic[];
  /**
   * The Health_Rule of the recorded reason (`recordedRule`); the reason's own where absent. The
   * aggregated reason of an Equipment item carries none, so the caller resolves it.
   */
  rule?: HealthRuleId;
  /** The Row, Rack, and Rack_Slots of the Equipment item, where the open Data_Hall holds it. */
  location?: SlotLocation;
  /**
   * The Zone_Label of the Row of `location` (hall-polish Requirement 41, criterion 6), shown beside
   * the Short_Row_Name.
   */
  zoneLabel?: string;
  /** Names the items of the reason's inputs; each item is named by its key where absent. */
  nameOf?: NameOf;
  /** When the notification arrived and the time now, in epoch milliseconds. */
  arrivedAt: number;
  now: number;
  /** The measure and budget of the line with the kind and the name (`NAME_LINE_BUDGET`). */
  measure?: MeasureText;
  nameBudget?: number;
}

/** The body of a per-item Critical notification (Req 11.8, 11.10). */
export interface NotificationBody {
  /** The Health_State badge. */
  badge: "Critical";
  /** The kind of the entity, as its Equipment_Kind label. */
  kind: string;
  /** The entity name, cut with an ellipsis where the kind and name would take more than one line. */
  name: string;
  /** The whole entity name. */
  fullName: string;
  /** The Data_Hall, by its Region and Cloud_Connection names. */
  dataHall: string;
  /** The Short_Row_Name, where the open Data_Hall places the Equipment item. */
  row: string | undefined;
  /** The Zone_Label of the Row, where the open Data_Hall places the Equipment item. */
  zone: string | undefined;
  /** The Short_Rack_Name. */
  rack: string;
  /** The Rack_Slots, such as "slot 4" or "slots 4–5", where the open Data_Hall places the item. */
  slot: string | undefined;
  /** The plain reason (`plainReason`). */
  reason: string;
  /** The time since the notification arrived (`timeSinceText`). */
  age: string;
}

/** The details of a per-item Critical notification (Req 11.9). */
export interface NotificationDetails {
  /** The Health_Rule identifier, where one is recorded. */
  rule: HealthRuleId | undefined;
  /** The input Health_Signal values of the recorded reason, each with the item it was reported for. */
  inputs: ReasonSignal[];
}

function slotText(location: SlotLocation): string {
  const last = location.firstSlot + location.slotSpan - 1;
  return location.slotSpan <= 1
    ? `slot ${location.firstSlot}`
    : `slots ${location.firstSlot}–${last}`;
}

/** The body of a per-item Critical notification; see `NotificationBody`. */
export function notificationBody(
  notification: CriticalEquipmentNotification,
  input: NotificationTextInput,
): NotificationBody {
  const hall = notification.dataHall.id;
  const measure = input.measure ?? CHARACTER_MEASURE;
  const kind = kindLabel(notification.equipmentKind);
  const nameBudget = (input.nameBudget ?? NAME_LINE_BUDGET) - measure(`${kind} `);
  const location = input.location;
  return {
    badge: "Critical",
    kind,
    name: cutToOneLine(notification.entityName, nameBudget, measure),
    fullName: notification.entityName,
    dataHall: dataHallLabel(notification.dataHall),
    row: location === undefined ? undefined : shortRowName(location.row, hall),
    zone: location === undefined ? undefined : input.zoneLabel,
    rack: shortRackName(location?.rack ?? notification.rack, hall),
    slot: location === undefined ? undefined : slotText(location),
    reason: plainReason(notification.reason, input.declarations, input.rule),
    age: timeSinceText(input.now - input.arrivedAt),
  };
}

/**
 * The line that places the Equipment item: "Row r (Zone_Label), Rack k, slot n, Region
 * (Connection)" (Req 11.8; hall-polish Requirement 41, criterion 6).
 */
export function notificationPlaceText(body: NotificationBody): string {
  const row =
    body.row === undefined
      ? undefined
      : body.zone === undefined
        ? body.row
        : rowNameWithZone(body.row, body.zone);
  const parts = [
    ...(row === undefined ? [] : [`Row ${row}`]),
    `Rack ${body.rack}`,
    ...(body.slot === undefined ? [] : [body.slot]),
    body.dataHall,
  ];
  return parts.join(", ");
}

/** The details of a per-item Critical notification; see `NotificationDetails`. */
export function notificationDetails(
  notification: CriticalEquipmentNotification,
  input: Pick<NotificationTextInput, "rule" | "nameOf">,
): NotificationDetails {
  const nameOf = input.nameOf ?? ((key: ItemKey) => key);
  return {
    rule: input.rule ?? notification.reason.rule,
    inputs: notification.reason.inputs.map((signal) => ({
      itemKey: signal.itemKey,
      itemName: nameOf(signal.itemKey),
      signal: signal.signal,
      value: signal.value,
    })),
  };
}

/** The text of the Health_Rule line of the details. */
export function detailsRuleText(details: NotificationDetails): string {
  return details.rule === undefined ? "Health_Rule: not recorded" : `Health_Rule: ${details.rule}`;
}

/** The text of one input value of the details, such as "status = fault (web-01)". */
export function detailsInputText(input: ReasonSignal): string {
  return `${input.signal} = ${fieldValueText(input.value)} (${input.itemName})`;
}

/**
 * The text of one notification as one line, for its accessible names (Req 3.12, 3.13, 11.8). A
 * per-item notification gives its body: the badge, the kind and whole name, the place, the plain
 * reason, and the time since it arrived; a grouped one states the count and the affected
 * Data_Halls.
 */
export function notificationText(notification: Notification, input: NotificationTextInput): string {
  if (notification.kind === "critical-group") {
    const halls = notification.dataHalls.map(dataHallLabel);
    const where = halls.length === 1 ? "data hall" : "data halls";
    return `${notification.count} equipment items turned Critical in the ${where} ${halls.join(", ")}.`;
  }
  const body = notificationBody(notification, input);
  return (
    `${body.badge}: ${body.kind} ${body.fullName}. ${notificationPlaceText(body)}. ` +
    `${body.reason}. ${body.age}`
  );
}
