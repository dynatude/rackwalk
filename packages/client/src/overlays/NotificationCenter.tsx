// The Notification_Center (hall-view tasks.md, task 14.5; Requirement 3, criteria 12 and 13): the
// Critical notifications that the store adds from each State_Sync update (`criticalNotifications`,
// task 8.2), newest first. A notification names the Equipment_Kind, the entity, the Data_Hall, the
// Rack, and the recorded reason, or, for an update with more than 10 Equipment items turned
// Critical, the count and the affected Data_Halls (`notificationText`).
//
// The list sits in a polite `role="log"` region, so screen readers announce each new notification
// without moving focus. Each entry has a Dismiss button (`store.dismissNotification`).
import type { ItemKey } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import type { AppStore } from "../app/store.js";
import type { Notification } from "../health/notifications.js";
import { itemName, type NameOf } from "../health/reasons.js";
import { notificationText } from "./overlay-text.js";
import {
  BUTTON_STYLE,
  HEADING_STYLE,
  LIST_STYLE,
  MUTED_STYLE,
  NOTICE_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  textStyle,
} from "./styles.js";

export interface NotificationCenterProps {
  store: AppStore;
}

const HEADING_ID = "rw-notification-center-heading";

const ENTRY_STYLE: CSSProperties = {
  ...NOTICE_STYLE,
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: "8px",
};

const TAG_STYLE: CSSProperties = {
  ...textStyle("health-badge-critical-text"),
  borderRadius: "3px",
  padding: "0 4px",
  marginRight: "6px",
  fontWeight: 600,
};

/** The Notification_Center; see the file header. */
export function NotificationCenter({ store }: NotificationCenterProps): JSX.Element {
  const notifications = store.notifications.value;
  const state = store.displayed.value;
  void store.hallVersion.value;

  const namesFor = (notification: Notification): NameOf | undefined => {
    if (state === null || notification.kind !== "critical-equipment") return undefined;
    if (notification.dataHall.id !== state.dataHallId) return undefined;
    return (key: ItemKey) => itemName(state, key);
  };
  const newestFirst = [...notifications].reverse();

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        Notifications
      </h2>
      <div role="log" aria-live="polite" aria-relevant="additions">
        {newestFirst.length === 0 ? (
          <p style={MUTED_STYLE}>No notifications.</p>
        ) : (
          <ul style={LIST_STYLE}>
            {newestFirst.map((notification) => {
              const text = notificationText(notification, namesFor(notification));
              return (
                <li key={notification.id} style={ENTRY_STYLE}>
                  <p style={{ margin: 0 }}>
                    <span style={TAG_STYLE}>Critical</span>
                    {text}
                  </p>
                  <button
                    type="button"
                    style={BUTTON_STYLE}
                    aria-label={`Dismiss: ${text}`}
                    onClick={() => store.dismissNotification(notification.id)}
                  >
                    Dismiss
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
