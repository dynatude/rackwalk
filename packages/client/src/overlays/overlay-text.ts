// The texts of the Health_Summary, the Association_Panel, and the Notification_Center (hall-view
// tasks.md, task 14.5; Requirement 3, criteria 7, 12, 13, and 16; Requirement 5, criteria 7, 8,
// 24, and 28). Pure: no DOM, so node tests cover them; the overlays render them.
//
// Kind names are shown as `spokenKind` gives them, with underscores as spaces, the same text that
// the live region speaks. Notification reasons use `describeReason` of `health/reasons.ts`, the
// same reason text as the panels, with names from the displayed state where the notification's
// Data_Hall is the open one and the item keys otherwise.
import type { FieldValue, HealthState, ItemKey, KindName } from "@rackwalk/contract";
import { spokenKind } from "../a11y/announcements.js";
import { dataHallLabel, type Notification } from "../health/notifications.js";
import { describeReason, type NameOf } from "../health/reasons.js";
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

/**
 * The text of one notification (Req 3.12, 3.13). A per-Equipment notification names the
 * Equipment_Kind, the entity, the Data_Hall, the Rack, and the recorded reason; a grouped one
 * states the count and the affected Data_Halls. `nameOf` names the items of the reason; by
 * default each item is named by its key and an absent `determinedBy` by the entity name.
 */
export function notificationText(notification: Notification, nameOf?: NameOf): string {
  if (notification.kind === "critical-group") {
    const halls = notification.dataHalls.map(dataHallLabel);
    const where = halls.length === 1 ? "data hall" : "data halls";
    return `${notification.count} equipment items turned Critical in the ${where} ${halls.join(", ")}.`;
  }
  const determinedBy = (notification.reason.determinedBy ?? "") as ItemKey;
  const names: NameOf = (key) =>
    key === "" ? notification.entityName : nameOf === undefined ? key : nameOf(key);
  const reason = describeReason("Critical", determinedBy, notification.reason, names);
  return (
    `${kindLabel(notification.equipmentKind)} ${notification.entityName} turned Critical in ` +
    `${dataHallLabel(notification.dataHall)}, Rack ${notification.rack}. Reason: ${reason.text}`
  );
}
