// The Critical notification grouping (hall-view design.md, "Health summary, highlight, and
// notifications"; Property 12;
// Requirement 3, criteria 12 and 13; hall-model Choices to Confirm item 6). Pure: no DOM, no
// signals, no clock.
//
// `criticalNotifications` reads only the `critical-equipment` parts of one State_Sync update. Every
// client receives these parts whichever Data_Halls it has open (hall-model Requirement 8, criteria
// 13 and 14), while a `hall` part for a Data_Hall that is not open carries only its
// `data-hall-health` change, so the `hall` parts are never read here. An update with at most
// `CRITICAL_GROUP_LIMIT` (10) such parts gives one notification per part, in the order of the
// parts; an update with more gives one grouped notification with the count and the affected
// Data_Halls; an update with none gives no notification.
//
// Data_Hall names. Each notification names its Data_Hall by the Region name and the
// Cloud_Connection name that the Data_Hall list holds for it. The backend sends a
// `critical-equipment` part only for a Data_Hall of its own Data_Hall list, so a part whose
// Data_Hall the client's list lacks means that the client's list lags behind the backend, for
// example because the update's own `data-hall-list` part, which adds the Data_Hall, has not been
// applied yet. Such a part still gives its notification, because dropping it would hide an
// Equipment item that turned Critical; the notification names the Data_Hall by its identifier
// (`listed: false`) in place of the two names. A caller avoids this by passing the list after it
// has applied the update's `data-hall-list` part.
//
// Ids. Each notification has an id that is the same whenever the same update is given with the
// same `updateSequence`, so that the Notification_Center can key its rendering by it. Within one
// result the ids differ, because a per-Equipment id holds the index of its part. Two updates can
// hold the same parts, so a store that keeps the notifications of several updates passes a
// different `updateSequence` for each update (for example a counter that it increments per
// update) to keep the ids distinct across updates.
import type {
  ConnectionId,
  CriticalEquipmentPart,
  DataHallId,
  HealthReason,
  KindName,
  RackId,
  StateSyncUpdate,
} from "@rackwalk/contract";
import type { DataHallListState } from "../state/data-hall-list.js";

/** The most `critical-equipment` parts in one update that give one notification each (Req 3.12, 3.13). */
export const CRITICAL_GROUP_LIMIT = 10;

/**
 * How a notification names a Data_Hall: by the Region name and the Cloud_Connection name of its
 * entry in the Data_Hall list, or, for a Data_Hall that the list does not hold, by its identifier.
 */
export type DataHallName =
  | { id: DataHallId; listed: true; regionName: string; connectionName: string }
  | { id: DataHallId; listed: false };

/** The notification of one Equipment item that turned Critical (Req 3.12). */
export interface CriticalEquipmentNotification {
  kind: "critical-equipment";
  id: string;
  connectionId: ConnectionId;
  equipmentKind: KindName;
  /** The name of the entity that the Equipment item represents. */
  entityName: string;
  dataHall: DataHallName;
  rack: RackId;
  /** The recorded reason of the Critical Health_State, which the Notification_Center formats. */
  reason: HealthReason;
}

/**
 * The one notification that replaces the per-Equipment notifications of an update in which more
 * than `CRITICAL_GROUP_LIMIT` Equipment items turned Critical (Req 3.13).
 */
export interface CriticalGroupNotification {
  kind: "critical-group";
  id: string;
  connectionId: ConnectionId;
  /** The number of Equipment items that turned Critical in the update. */
  count: number;
  /** Each affected Data_Hall once, in the order in which the update first names it. */
  dataHalls: DataHallName[];
}

/** A notification of the Notification_Center. */
export type Notification = CriticalEquipmentNotification | CriticalGroupNotification;

/** The name of a Data_Hall as the Data_Hall list gives it, or its identifier when it is absent. */
export function dataHallName(list: DataHallListState, id: DataHallId): DataHallName {
  const summary = list.dataHalls.get(id);
  return summary === undefined
    ? { id, listed: false }
    : { id, listed: true, regionName: summary.regionName, connectionName: summary.connectionName };
}

/** The text that names a Data_Hall: "Region (Cloud_Connection)", or the identifier when unlisted. */
export function dataHallLabel(name: DataHallName): string {
  return name.listed ? `${name.regionName} (${name.connectionName})` : name.id;
}

/**
 * The Critical notifications of one State_Sync update (Req 3.12, 3.13): one per
 * `critical-equipment` part when the update holds at most `CRITICAL_GROUP_LIMIT` of them, and one
 * grouped notification when it holds more. Neither the update nor the list is changed.
 */
export function criticalNotifications(
  update: StateSyncUpdate,
  list: DataHallListState,
  updateSequence = 0,
): Notification[] {
  const parts = update.parts.filter(
    (part): part is CriticalEquipmentPart => part.kind === "critical-equipment",
  );
  if (parts.length === 0) {
    return [];
  }
  const prefix = `${updateSequence}:${update.connectionId}`;
  if (parts.length > CRITICAL_GROUP_LIMIT) {
    const halls = [...new Set(parts.map((part) => part.dataHall))];
    return [
      {
        kind: "critical-group",
        id: `critical-group:${prefix}`,
        connectionId: update.connectionId,
        count: parts.length,
        dataHalls: halls.map((id) => dataHallName(list, id)),
      },
    ];
  }
  return parts.map((part, index) => ({
    kind: "critical-equipment",
    id: `critical-equipment:${prefix}:${index}`,
    connectionId: update.connectionId,
    equipmentKind: part.equipmentKind,
    entityName: part.entityName,
    dataHall: dataHallName(list, part.dataHall),
    rack: part.rack,
    reason: part.reason,
  }));
}
