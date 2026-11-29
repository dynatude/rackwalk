// The Notification_Center (hall-view tasks.md, task 14.5; Requirement 3, criteria 12 and 13): the
// Critical notifications that the store adds from each State_Sync update (`criticalNotifications`,
// task 8.2), newest first. A notification names the Equipment_Kind, the entity, the Data_Hall, the
// Rack, and the recorded reason, or, for an update with more than 10 Equipment items turned
// Critical, the count and the affected Data_Halls (`notificationText`).
//
// Operations (vm-operations tasks.md, task 9.12; Requirement 5, criteria 5, 7, 10, 11, and 26;
// Requirement 6, criterion 8): with the operations controller, the Notification_Center also shows
// the notices of requests that the Rackwalk_Backend did not accept, the success, failure, and
// timeout notification of each Operation of the Session (`operationNotificationText`) with the
// provider's request identifier, and the list of every Operation of the Session
// (`operationListRows`).
//
// The notifications sit in a polite `role="log"` region, so screen readers announce each new
// notification without moving focus. Each entry has a Dismiss button.
import type { ItemKey } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import type { AppStore } from "../app/store.js";
import type { Notification } from "../health/notifications.js";
import { itemName, type NameOf } from "../health/reasons.js";
import {
  OPERATION_LIST_HEADING,
  operationListRows,
  requestIdText,
} from "../operations/notification-center-model.js";
import type { OperationsController } from "../operations/operations-controller.js";
import {
  type OperationNotification,
  operationNotificationText,
} from "../operations/operations-store.js";
import { notificationText } from "./overlay-text.js";
import type { OverlayTextStyleName } from "./palette.js";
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
  /** The Operation notifications and list; absent shows the hall notifications only. */
  operations?: OperationsController;
}

const HEADING_ID = "rw-notification-center-heading";
const LIST_HEADING_ID = "rw-operation-list-heading";

const ENTRY_STYLE: CSSProperties = {
  ...NOTICE_STYLE,
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: "8px",
};

function tagStyle(name: OverlayTextStyleName): CSSProperties {
  return {
    ...textStyle(name),
    borderRadius: "3px",
    padding: "0 4px",
    marginRight: "6px",
    fontWeight: 600,
  };
}

const OPERATION_TAGS: Readonly<
  Record<OperationNotification["kind"], { text: string; style: OverlayTextStyleName }>
> = {
  "operation-succeeded": { text: "Succeeded", style: "health-badge-healthy-text" },
  "operation-failed": { text: "Failed", style: "health-badge-critical-text" },
  "operation-timed-out": { text: "Timed out", style: "health-badge-degraded-text" },
};

interface Entry {
  key: string;
  tag: { text: string; style: OverlayTextStyleName };
  text: string;
  detail: string | null;
  dismiss(): void;
}

function EntryItem({ entry }: { entry: Entry }): JSX.Element {
  return (
    <li style={ENTRY_STYLE}>
      <p style={{ margin: 0 }}>
        <span style={tagStyle(entry.tag.style)}>{entry.tag.text}</span>
        {entry.text}
        {entry.detail === null ? null : (
          <>
            {" "}
            <span style={textStyle("notification-muted-text")}>{entry.detail}</span>
          </>
        )}
      </p>
      <button
        type="button"
        style={BUTTON_STYLE}
        aria-label={`Dismiss: ${entry.text}`}
        onClick={entry.dismiss}
      >
        Dismiss
      </button>
    </li>
  );
}

/** The Operation list of Req 5.11, newest first. */
function OperationList({ operations }: { operations: OperationsController }): JSX.Element {
  const rows = operationListRows(operations.operationsStore.state.value.operations);
  return (
    <section aria-labelledby={LIST_HEADING_ID}>
      <h3 id={LIST_HEADING_ID} style={HEADING_STYLE}>
        {OPERATION_LIST_HEADING}
      </h3>
      {rows.length === 0 ? (
        <p style={MUTED_STYLE}>No Operations submitted in this Session.</p>
      ) : (
        <ul style={LIST_STYLE}>
          {rows.map((row) => (
            <li key={row.id} style={NOTICE_STYLE} class="rw-operation-entry">
              <strong>{row.operation}</strong> on {row.target}: {row.status}
              <br />
              <span style={textStyle("notification-muted-text")}>
                Submitted {row.submitted} · Completed {row.completed}
                {row.note === null ? "" : ` · ${row.note}`}
                {row.requestId === null ? "" : ` · ${row.requestId}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The Notification_Center; see the file header. */
export function NotificationCenter({ store, operations }: NotificationCenterProps): JSX.Element {
  const notifications = store.notifications.value;
  const state = store.displayed.value;
  void store.hallVersion.value;

  const namesFor = (notification: Notification): NameOf | undefined => {
    if (state === null || notification.kind !== "critical-equipment") return undefined;
    if (notification.dataHall.id !== state.dataHallId) return undefined;
    return (key: ItemKey) => itemName(state, key);
  };

  const entries: Entry[] = [];
  if (operations !== undefined) {
    for (const notice of [...operations.notices.value].reverse()) {
      entries.push({
        key: notice.id,
        tag: { text: "Not started", style: "health-badge-critical-text" },
        text: notice.text,
        detail: null,
        dismiss: () => operations.dismissNotice(notice.id),
      });
    }
    const opNotifications = operations.operationsStore.state.value.notifications;
    for (const notification of [...opNotifications].reverse()) {
      entries.push({
        key: notification.id,
        tag: OPERATION_TAGS[notification.kind],
        text: operationNotificationText(notification),
        detail: requestIdText(notification.requestId),
        dismiss: () => operations.operationsStore.dismissNotification(notification.id),
      });
    }
  }
  for (const notification of [...notifications].reverse()) {
    entries.push({
      key: notification.id,
      tag: { text: "Critical", style: "health-badge-critical-text" },
      text: notificationText(notification, namesFor(notification)),
      detail: null,
      dismiss: () => store.dismissNotification(notification.id),
    });
  }

  return (
    <section class={OVERLAY_CLASS} style={PANEL_STYLE} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} style={HEADING_STYLE}>
        Notifications
      </h2>
      <div role="log" aria-live="polite" aria-relevant="additions">
        {entries.length === 0 ? (
          <p style={MUTED_STYLE}>No notifications.</p>
        ) : (
          <ul style={LIST_STYLE}>
            {entries.map((entry) => (
              <EntryItem key={entry.key} entry={entry} />
            ))}
          </ul>
        )}
      </div>
      {operations === undefined ? null : <OperationList operations={operations} />}
    </section>
  );
}
